#!/usr/bin/env node
// Standalone MCP server (stdio): run a repo's build / tests / typecheck and return
// the RESULT, not a log.
//
// Why this exists, from 4,900 Bash calls of evidence: the agent ran a build, piped
// it to `tail` (169 times, against an explicit written rule), then grepped the tail
// for 'Tests +[0-9]+ passed' — 37 times in a single session. It was re-deriving
// pass/fail from human-readable text on every iteration and getting the exit code
// wrong along the way.
//
// So: never parse the pretty output. Ask each toolchain for machine output
// (vitest/jest/playwright JSON reporters, Gradle's JUnit XML) and hand back a small
// object. The full log always lands on disk for the times that isn't enough.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { execFile } from 'child_process'
import { readFile, writeFile, mkdir, readdir, stat } from 'fs/promises'
import { existsSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, basename, isAbsolute } from 'path'

const CODE_ROOT = process.env.WUPHFtree_CODE_ROOT || join(homedir(), 'Documents', 'Code')
const LOG_DIR = join(tmpdir(), 'wuphftree-verify')
const MAX_FAILURES = 25

// ---- repo resolution -------------------------------------------------------
// A bound session's cwd is the FEATURE dir (`.worktrees/<feature>/`), which is not a
// repo — its repos are the subdirectories. So `verify(repo: 'example_server')` has to
// look inside cwd before falling back to the code root, or every multi-repo session
// would have to spell out an absolute path.
async function resolveRepo(repo, cwd) {
  const tries = []
  if (repo && isAbsolute(repo)) tries.push(repo)
  if (repo) {
    tries.push(join(cwd, repo))
    tries.push(join(CODE_ROOT, repo))
  } else {
    tries.push(cwd)
  }
  for (const t of tries) if (existsSync(join(t, '.git'))) return t
  // cwd itself may be the repo even when a name was passed
  if (existsSync(join(cwd, '.git'))) return cwd
  const inside = []
  try {
    for (const d of await readdir(cwd)) {
      if (existsSync(join(cwd, d, '.git'))) inside.push(d)
    }
  } catch {}
  throw new Error(
    repo
      ? `No repo "${repo}" here. Tried ${tries.join(', ')}.` +
          (inside.length ? ` This feature holds: ${inside.join(', ')}.` : '')
      : `${cwd} is not a repo.` + (inside.length ? ` It holds: ${inside.join(', ')}.` : '')
  )
}

async function pkgScripts(dir) {
  try {
    return JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).scripts || {}
  } catch {
    return null
  }
}

function run(cmd, args, opts) {
  return new Promise((resolve) => {
    const started = Date.now()
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: stdout || '',
        stderr: stderr || '',
        ms: Date.now() - started,
        timedOut: !!(err && err.killed)
      })
    })
  })
}

// Gradle needs the JDK its build declares; example_server is 25 while the other Java
// repos are still 11, and a mismatch fails in a way that reads like a code error.
async function gradleEnv(dir) {
  let version = '17'
  try {
    const g = await readFile(join(dir, 'build.gradle'), 'utf8')
    const m =
      g.match(/JavaLanguageVersion\.of\((\d+)\)/) || g.match(/sourceCompatibility\s*=\s*['"]?(\d+)/)
    if (m) version = m[1]
  } catch {}
  const r = await run('/usr/libexec/java_home', ['-v', version])
  const home = r.code === 0 ? r.stdout.trim() : null
  return { ...process.env, ...(home ? { JAVA_HOME: home } : {}), GRADLE_OPTS: '-Xmx4g' }
}

// ---- parsers: machine output only, never the pretty log --------------------

function parseTsc(out) {
  const fails = []
  for (const line of out.split('\n')) {
    const m = line.match(/^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.*)$/)
    if (m) fails.push({ file: m[1], line: +m[2], code: m[4], message: m[5].trim() })
  }
  return fails
}

// A failure message is the assertion plus the first frame in YOUR code. Frames
// inside node_modules describe the test runner's own call stack and never once
// helped anyone fix a test.
function trimTrace(msg) {
  const lines = (msg || '').split('\n')
  const out = []
  for (const l of lines) {
    if (/\bnode_modules\b|node:internal|<anonymous>/.test(l)) continue
    out.push(l.trimEnd())
    if (out.length >= 4) break
  }
  return out.join('\n').trim()
}

function parseVitestJson(json) {
  const fails = []
  for (const r of json.testResults || []) {
    for (const a of r.assertionResults || []) {
      if (a.status === 'failed')
        fails.push({
          file: r.name && basename(r.name),
          test: [...(a.ancestorTitles || []), a.title].join(' › '),
          message: trimTrace((a.failureMessages || []).join('\n'))
        })
    }
  }
  return {
    fails,
    total: json.numTotalTests ?? 0,
    passed: json.numPassedTests ?? 0,
    failed: json.numFailedTests ?? 0
  }
}

// Gradle writes JUnit XML per module — the only reliable place to learn WHICH test
// failed. Scanning the console for '> Task :x FAILED' tells you a module broke and
// nothing more, which is exactly the dead end the greps kept hitting.
async function collectJUnit(dir, since) {
  const fails = []
  let total = 0,
    failed = 0
  async function walk(d, depth = 0) {
    if (depth > 6) return
    let entries = []
    try {
      entries = await readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (['node_modules', '.git', '.gradle'].includes(e.name)) continue
        await walk(p, depth + 1)
      } else if (e.name.startsWith('TEST-') && e.name.endsWith('.xml')) {
        try {
          if ((await stat(p)).mtimeMs < since) continue
          const xml = await readFile(p, 'utf8')
          const suite = xml.match(/tests="(\d+)"[^>]*failures="(\d+)"[^>]*errors="(\d+)"/)
          if (suite) {
            total += +suite[1]
            failed += +suite[2] + +suite[3]
          }
          for (const m of xml.matchAll(
            /<testcase name="([^"]+)" classname="([^"]+)"[^>]*>\s*<(failure|error)[^>]*message="([^"]*)"/g
          ))
            fails.push({
              test: `${m[2]}.${m[1]}`,
              message: m[4].replace(/&#10;|&quot;/g, ' ').slice(0, 300)
            })
        } catch {}
      }
    }
  }
  await walk(dir)
  return { fails, total, failed }
}

// A result that says only "failed" sends the agent straight back to the shell to
// find out why — the exact loop this tool exists to end. If nothing parsed, carry
// the tail of the log so there is always a reason in the result.
function withReason(res, out) {
  if (!res.ok && !(res.failures || []).length && !res.errorTail)
    res.errorTail = out
      .replace(/\u001b\[[0-9;]*m/g, '')
      .trim()
      .split('\n')
      .slice(-15)
      .join('\n')
  return res
}

// Deps missing is not a build failure, and reporting it as one costs a debugging
// detour. Worktrees hit this constantly: a fresh one has no node_modules yet.
function notInstalled(dir, name, kind) {
  return {
    repo: name,
    kind,
    ok: false,
    exitCode: null,
    error: 'dependencies not installed',
    fix: `npm install in ${dir}`,
    note: 'This is a setup gap, not a code failure — nothing was verified.'
  }
}

async function logTo(name, body) {
  await mkdir(LOG_DIR, { recursive: true })
  const p = join(LOG_DIR, `${name}-${Date.now()}.log`)
  await writeFile(p, body)
  return p
}

// ---- the runs --------------------------------------------------------------

async function verify({ repo, kind, filter, cwd }) {
  const dir = await resolveRepo(repo, cwd || process.cwd())
  const name = basename(dir)
  const scripts = await pkgScripts(dir)
  const isGradle = existsSync(join(dir, 'gradlew'))
  const started = Date.now()

  if (isGradle) {
    const env = await gradleEnv(dir)
    const task = kind === 'build' ? 'build' : kind === 'typecheck' ? 'compileJava' : 'test'
    const args = [task, '--no-daemon', '--console=plain']
    if (filter && task === 'test') args.push('--tests', filter)
    const r = await run('./gradlew', args, { cwd: dir, env, timeout: 30 * 60_000 })
    const log = await logTo(`${name}-${task}`, r.stdout + r.stderr)
    const junit =
      task === 'test' || task === 'build'
        ? await collectJUnit(dir, started)
        : { fails: [], total: 0, failed: 0 }
    const failedTasks = [...(r.stdout + r.stderr).matchAll(/^> Task (\S+) FAILED$/gm)].map(
      (m) => m[1]
    )
    return {
      repo: name,
      kind: task,
      command: `./gradlew ${args.join(' ')}`,
      javaHome: env.JAVA_HOME,
      ok: r.code === 0,
      exitCode: r.code,
      durationSec: Math.round(r.ms / 1000),
      tests: junit.total ? { total: junit.total, failed: junit.failed } : undefined,
      failedTasks: failedTasks.length ? failedTasks : undefined,
      failures: junit.fails.slice(0, MAX_FAILURES),
      truncatedFailures: Math.max(0, junit.fails.length - MAX_FAILURES) || undefined,
      log
    }
  }

  if (!scripts) throw new Error(`${dir} has neither gradlew nor package.json — nothing to verify.`)

  if (kind === 'typecheck') {
    let cmd, args
    if (scripts.typecheck) {
      cmd = 'npm'
      args = ['run', 'typecheck']
    } else {
      const local = join(dir, 'node_modules', '.bin', 'tsc')
      if (!existsSync(local)) return notInstalled(dir, name, 'typecheck')
      // A project-references setup ("references" in tsconfig) has to be built, not
      // checked file-by-file — plain --noEmit refuses with TS6310. --pretty false
      // keeps the output ANSI-free so the error parser sees real text.
      let refs = false
      try {
        refs = /"references"\s*:/.test(await readFile(join(dir, 'tsconfig.json'), 'utf8'))
      } catch {}
      cmd = local
      args = refs ? ['-b', '--pretty', 'false'] : ['--noEmit', '--pretty', 'false']
    }
    const r = await run(cmd, args, { cwd: dir, timeout: 15 * 60_000 })
    const out = r.stdout + r.stderr
    const fails = parseTsc(out)
    return withReason(
      {
        repo: name,
        kind: 'typecheck',
        command: `${basename(cmd)} ${args.join(' ')}`,
        ok: r.code === 0,
        exitCode: r.code,
        durationSec: Math.round(r.ms / 1000),
        errorCount: fails.length,
        failures: fails.slice(0, MAX_FAILURES),
        truncatedFailures: Math.max(0, fails.length - MAX_FAILURES) || undefined,
        log: await logTo(`${name}-typecheck`, out)
      },
      out
    )
  }

  if (kind === 'build') {
    if (!existsSync(join(dir, 'node_modules'))) return notInstalled(dir, name, 'build')
    const r = await run('npm', ['run', 'build'], { cwd: dir, timeout: 20 * 60_000 })
    const out = r.stdout + r.stderr
    // A vite/tsc build reports errors the same way tsc does; anything else is only
    // meaningful as pass/fail plus the tail of the log.
    const fails = parseTsc(out)
    return withReason(
      {
        repo: name,
        kind: 'build',
        command: 'npm run build',
        ok: r.code === 0,
        exitCode: r.code,
        durationSec: Math.round(r.ms / 1000),
        failures: fails.slice(0, MAX_FAILURES),
        errorTail: r.code === 0 ? undefined : out.trim().split('\n').slice(-15).join('\n'),
        log: await logTo(`${name}-build`, out)
      },
      out
    )
  }

  // tests: ask the runner for JSON rather than reading its table
  if (!existsSync(join(dir, 'node_modules')))
    return notInstalled(dir, name, kind === 'e2e' ? 'e2e' : 'test')
  const runner = /vitest/.test(scripts.test || '')
    ? 'vitest'
    : /jest/.test(scripts.test || '')
      ? 'jest'
      : null
  const e2e = kind === 'e2e'
  const outFile = join(LOG_DIR, `${name}-${Date.now()}.json`)
  await mkdir(LOG_DIR, { recursive: true })
  let args, label
  if (e2e) {
    args = ['playwright', 'test', `--reporter=json`]
    label = 'npx playwright test'
  } else if (runner === 'vitest') {
    args = ['vitest', 'run', '--reporter=json', `--outputFile=${outFile}`]
    label = 'vitest run'
  } else if (runner === 'jest') {
    args = ['jest', '--json', `--outputFile=${outFile}`]
    label = 'jest'
  } else {
    const r = await run('npm', ['test'], { cwd: dir, timeout: 30 * 60_000 })
    const out = r.stdout + r.stderr
    return withReason(
      {
        repo: name,
        kind: 'test',
        command: 'npm test',
        ok: r.code === 0,
        exitCode: r.code,
        durationSec: Math.round(r.ms / 1000),
        log: await logTo(`${name}-test`, out)
      },
      out
    )
  }
  if (filter) args.push(e2e ? '-g' : '-t', filter)
  const r = await run('npx', args, { cwd: dir, timeout: 30 * 60_000 })
  const out = r.stdout + r.stderr
  let parsed = { fails: [], total: 0, passed: 0, failed: 0 }
  try {
    const raw = e2e ? out.slice(out.indexOf('{')) : await readFile(outFile, 'utf8')
    parsed = parseVitestJson(JSON.parse(raw))
  } catch {}
  return withReason(
    {
      repo: name,
      kind: e2e ? 'e2e' : 'test',
      command: label,
      ok: r.code === 0,
      exitCode: r.code,
      durationSec: Math.round(r.ms / 1000),
      tests: { total: parsed.total, passed: parsed.passed, failed: parsed.failed },
      failures: parsed.fails.slice(0, MAX_FAILURES),
      truncatedFailures: Math.max(0, parsed.fails.length - MAX_FAILURES) || undefined,
      log: await logTo(`${name}-${e2e ? 'e2e' : 'test'}`, out)
    },
    out
  )
}

const server = new McpServer({ name: 'verify', version: '0.1.0' })

server.tool(
  'verify',
  "Run a repo's build, tests, typecheck or e2e and return the RESULT (pass/fail, exit code, the failing tests) instead of a log. Use this INSTEAD OF running npm/gradle through Bash and grepping the output — it reads the toolchain's machine output, so it cannot misreport a pass. The full log path is returned for the rare case you need it.",
  {
    repo: z
      .string()
      .optional()
      .describe(
        'Repo folder name (e.g. example_server). Omit if the cwd is the repo. In a multi-repo feature the name is resolved inside the feature dir.'
      ),
    kind: z.enum(['test', 'build', 'typecheck', 'e2e']).describe('What to run'),
    filter: z.string().optional().describe('Only tests matching this name/pattern'),
    cwd: z
      .string()
      .optional()
      .describe('Directory to resolve `repo` against; defaults to the server cwd')
  },
  async (a) => {
    try {
      const r = await verify(a)
      return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }
    } catch (e) {
      return { content: [{ type: 'text', text: `verify failed: ${e.message}` }], isError: true }
    }
  }
)

// 45% of every Bash call in the transcripts (2,255 of 4,919) began with a `cd`,
// because the shell forgets its directory between calls. Worse, a bound session's cwd
// is the FEATURE dir, which is not a repo at all — `git status` there fails outright,
// so every command had to navigate into a repo subdirectory first.
server.tool(
  'run_in',
  'Run a shell command inside a repo, without a `cd`. Resolves the repo the way `verify` does, so a repo NAME works from a multi-repo feature dir (whose own cwd is not a repo — `git status` there fails). Returns the exit code and both streams.',
  {
    repo: z.string().optional().describe('Repo folder name; omit to use the cwd itself'),
    command: z.string().describe('The command to run'),
    cwd: z
      .string()
      .optional()
      .describe('Directory to resolve `repo` against; defaults to the server cwd'),
    timeoutSec: z.number().optional().describe('Default 120')
  },
  async ({ repo, command, cwd, timeoutSec }) => {
    try {
      const dir = await resolveRepo(repo, cwd || process.cwd())
      const r = await run(process.env.SHELL || '/bin/zsh', ['-c', command], {
        cwd: dir,
        timeout: (timeoutSec || 120) * 1000
      })
      const clip = (s) => (s.length > 60_000 ? `${s.slice(0, 60_000)}\n… truncated` : s)
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                repo: basename(dir),
                dir,
                command,
                ok: r.code === 0,
                exitCode: r.code,
                durationSec: Math.round(r.ms / 1000),
                stdout: clip(r.stdout),
                stderr: clip(r.stderr)
              },
              null,
              2
            )
          }
        ]
      }
    } catch (e) {
      return { content: [{ type: 'text', text: `run_in failed: ${e.message}` }], isError: true }
    }
  }
)

await server.connect(new StdioServerTransport())
