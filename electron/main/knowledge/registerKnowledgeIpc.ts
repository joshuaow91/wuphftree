import { activeProvider } from '../agents/registry'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { readdir, readFile } from 'fs/promises'
import { join } from 'path'
import { app, ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import type { RepoKnowledge } from '@shared/types'
import { discoverRepos } from '../git/WorktreeService'
import { execFile } from 'child_process'
import { KNOWLEDGE_SEED } from './seed'

function storeFile(): string {
  return join(app.getPath('userData'), 'repo-knowledge.json')
}

function loadRaw(): RepoKnowledge[] {
  try {
    return JSON.parse(readFileSync(storeFile(), 'utf8')) as RepoKnowledge[]
  } catch {
    return []
  }
}

// Raw store, unresolved. Internal save operations use this.
function load(): RepoKnowledge[] {
  return loadRaw()
}

function seedEntries(): RepoKnowledge[] {
  return KNOWLEDGE_SEED.map((e) => ({ ...e, path: '', updatedAt: 0 }))
}

// The graph the UI sees: seeded on a fresh machine, with each repo's path and
// presence resolved against what's actually cloned here. Repos you don't have
// stay in the graph as ghost nodes (present:false) so the architecture is whole.
async function loadResolved(): Promise<RepoKnowledge[]> {
  const raw = loadRaw()
  const base = raw.length ? raw : seedEntries()
  const repos = await discoverRepos()
  const byName = new Map(repos.map((r) => [r.name, r] as const))
  const resolved: RepoKnowledge[] = base.map((e) => {
    const r = byName.get(e.name)
    return { ...e, path: r?.path ?? '', present: !!r }
  })
  // Any repo present on disk but not in the graph yet (a brand-new repo, or one
  // not in the seed) shows up as an undocumented node waiting to be generated.
  const known = new Set(base.map((e) => e.name))
  for (const r of repos) {
    if (known.has(r.name)) continue
    resolved.push({
      name: r.name,
      path: r.path,
      defaultBranch: r.defaultBranch,
      purpose: '',
      stack: '',
      keyPaths: [],
      related: [],
      summary: '',
      updatedAt: 0,
      present: true
    })
  }
  if (!raw.length) {
    save(resolved.map(({ present: _p, ...r }) => r))
  }
  // Claude's map only lists repos actually documented AND present.
  writeMapFile(resolved.filter((r) => r.present && r.purpose))
  return resolved
}

function save(graph: RepoKnowledge[]): void {
  writeFileSync(storeFile(), JSON.stringify(graph, null, 2))
}

function mapFile(): string {
  return join(app.getPath('userData'), 'repo-map.txt')
}

function buildMap(graph: RepoKnowledge[]): string {
  const lines = [
    'WORKSPACE REPO MAP (repos live under ~/Documents/Code)',
    '',
    'Use this to identify which repos a task touches even if the user did not name them.',
    'For full detail on any repo (key paths, deeper summary), call the repo_knowledge MCP tool.',
    ''
  ]
  for (const r of graph) {
    const rel = r.related.length ? ` | related: ${r.related.join(', ')}` : ''
    lines.push(`- ${r.name} [${r.stack}] — ${r.purpose}${rel}`)
  }
  return lines.join('\n')
}

function writeMapFile(graph: RepoKnowledge[]): void {
  try {
    if (graph.length) writeFileSync(mapFile(), buildMap(graph))
  } catch {
    /* ignore */
  }
}

// Gather lightweight context (no Claude tool use needed) for one repo.
async function gatherContext(path: string): Promise<string> {
  let entries: string[] = []
  try {
    entries = (await readdir(path, { withFileTypes: true }))
      .filter((e) => !e.name.startsWith('.'))
      .slice(0, 60)
      .map((e) => (e.isDirectory() ? e.name + '/' : e.name))
  } catch {
    /* ignore */
  }
  let manifest = ''
  for (const f of [
    'package.json',
    'go.mod',
    'build.gradle',
    'pom.xml',
    'Cargo.toml',
    'requirements.txt'
  ]) {
    if (existsSync(join(path, f))) {
      try {
        manifest = `${f}:\n${(await readFile(join(path, f), 'utf8')).slice(0, 1200)}`
        break
      } catch {
        /* ignore */
      }
    }
  }
  let readme = ''
  for (const f of ['README.md', 'readme.md', 'README']) {
    if (existsSync(join(path, f))) {
      try {
        readme = (await readFile(join(path, f), 'utf8')).slice(0, 2000)
        break
      } catch {
        /* ignore */
      }
    }
  }
  return `Top-level entries: ${entries.join(', ')}\n\n${manifest}\n\nREADME (excerpt):\n${readme}`
}

async function runClaude(prompt: string): Promise<string> {
  const out = await activeProvider().oneShot(prompt)
  return out
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim()
}

async function generate(repoPath: string): Promise<RepoKnowledge> {
  const repos = await discoverRepos()
  const repo = repos.find((r) => r.path === repoPath)
  if (!repo) throw new Error('Repo not found: ' + repoPath)
  const allNames = repos.map((r) => r.name)

  const ctx = await gatherContext(repoPath)
  const prompt =
    `You are documenting a code repository named "${repo.name}". Based only on the context below, ` +
    `output ONLY a JSON object (no prose, no code fences):\n` +
    `{"purpose":"one sentence","stack":"<short>","keyPaths":["important dir or file", "..."],"related":["names of other repos this integrates with"],"summary":"2-3 sentences"}\n` +
    `Rules for "stack": keep it SHORT — primary language + framework only, max ~3 tokens, ` +
    `use " · " as a separator, NO version numbers, NO build tools, NO parentheses. ` +
    `Examples: "Java · Spring Boot", "React/TS · Electron", "Python · LiveKit", "TypeScript · Node".\n` +
    `For "related": only list repos you are confident integrate with this one, from this set: ${allNames.join(', ')}\n\n` +
    `Context:\n${ctx}`

  const parsed = JSON.parse(await runClaude(prompt)) as Partial<RepoKnowledge>
  const entry: RepoKnowledge = {
    name: repo.name,
    path: repo.path,
    defaultBranch: repo.defaultBranch,
    purpose: parsed.purpose ?? '',
    stack: parsed.stack ?? '',
    keyPaths: parsed.keyPaths ?? [],
    related: (parsed.related ?? []).filter((r) => allNames.includes(r) && r !== repo.name),
    summary: parsed.summary ?? '',
    updatedAt: Date.now()
  }

  const graph = load()
  const idx = graph.findIndex((r) => r.path === repo.path)
  if (idx >= 0) graph[idx] = entry
  else graph.push(entry)
  save(graph)
  writeMapFile(graph)
  return entry
}

export function getKnowledge(): Promise<RepoKnowledge[]> {
  return loadResolved()
}

// Does a repo's source contain a pattern? (grep, skipping node_modules/.git.)
function grepHit(repoPath: string, pattern: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      'grep',
      [
        '-rliE',
        '--include=*.{ts,tsx,js,jsx,java,kt,py,go,rs,json,xml,properties,yml,yaml,env}',
        '--exclude-dir=node_modules',
        '--exclude-dir=.git',
        '--exclude-dir=build',
        '--exclude-dir=dist',
        '-m',
        '1',
        pattern,
        repoPath
      ],
      { timeout: 15000, maxBuffer: 1 << 20 },
      (_e, stdout) => resolve(!!stdout.trim())
    )
  })
}

// Determine connections deterministically by scanning code, instead of trusting
// the model's guess. A -> B means A calls/depends on B.
// Add optional integration names and source patterns for your own repositories.
const INTEGRATIONS: Record<string, string> = {}
const SERVER_MARKERS = 'api\\.example|localhost:8080|VITE_API_BASE|/api/v2|example_server'

async function detectConnections(): Promise<Record<string, string[]>> {
  const repos = await discoverRepos()
  const names = new Set(repos.map((r) => r.name))
  const pathOf = new Map(repos.map((r) => [r.name, r.path]))
  const out: Record<string, Set<string>> = {}
  const add = (a: string, b: string): void => {
    if (a !== b && names.has(b)) (out[a] ??= new Set()).add(b)
  }

  // example_server -> each integration it references
  const server = pathOf.get('example_server')
  if (server) {
    await Promise.all(
      Object.entries(INTEGRATIONS).map(async ([repo, kw]) => {
        if (names.has(repo) && (await grepHit(server, kw))) add('example_server', repo)
      })
    )
  }
  // everything else -> example_server if it calls the API; dashboard -> the MCP
  await Promise.all(
    repos
      .filter((r) => r.name !== 'example_server' && !(r.name in INTEGRATIONS))
      .map(async (r) => {
        if (r.name === 'wuphftree') return
        if (await grepHit(r.path, SERVER_MARKERS)) add(r.name, 'example_server')
        if (r.name === 'example_dashboard' && (await grepHit(r.path, 'dashboard_mcp|/mcp')))
          add(r.name, 'dashboard_mcp_server')
      })
  )
  // infra provisions the server (no reliable code marker)
  if (names.has('example_infra')) add('example_infra', 'example_server')

  const result: Record<string, string[]> = {}
  for (const [k, v] of Object.entries(out)) result[k] = [...v]
  return result
}

// Apply detected connections to the store (overwrites related for scanned repos).
async function applyDetected(): Promise<RepoKnowledge[]> {
  const detected = await detectConnections()
  const graph = load()
  for (const r of graph) if (detected[r.name]) r.related = detected[r.name]
  save(graph)
  return loadResolved()
}

// Edit a repo's outbound connections by hand (the generated ones are sometimes
// wrong), persist, and rewrite the map so Claude sees the corrected graph.
function setRelated(repoPath: string, related: string[]): RepoKnowledge[] {
  const graph = load()
  const entry = graph.find((r) => r.path === repoPath)
  if (entry) {
    entry.related = [...new Set(related)].filter((n) => n && n !== entry.name)
    save(graph)
    writeMapFile(graph)
  }
  return graph
}

export function registerKnowledgeIpc(): void {
  ipcMain.handle(IPC.knowledge.get, () => loadResolved())
  ipcMain.handle(IPC.knowledge.detectConnections, () => applyDetected())
  ipcMain.handle(IPC.knowledge.setRelated, (_e, repoPath: string, related: string[]) =>
    setRelated(repoPath, related)
  )
  ipcMain.handle(IPC.knowledge.generate, (_e, repoPath: string) => generate(repoPath))
  ipcMain.handle(IPC.knowledge.mapInfo, (): { path: string; available: boolean } => {
    const graph = load()
    if (graph.length) writeMapFile(graph)
    return { path: mapFile(), available: graph.length > 0 }
  })
}
