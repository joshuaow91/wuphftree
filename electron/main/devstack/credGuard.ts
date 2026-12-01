import { execFileSync } from 'child_process'
import { readFileSync, writeFileSync, existsSync, chmodSync } from 'fs'
import { join, dirname, isAbsolute } from 'path'

// Baked-in credential protection: whenever the dev-stack launches a repo whose
// config it swaps between DEV/PROD, it also (idempotently) installs a pre-commit
// guard into that repo. The guard blocks a commit ONLY when the PROD credential
// block is left uncommented (active) — so a server left running against prod
// can't leak creds, while a legit edit (new var, PROD still commented) still
// commits. Installed automatically, so every harness user is covered without a
// per-repo PR. Correctly targets the husky hook when a repo uses husky.

const MARKER = 'wuphftree:prod-cred-guard'

const TARGETS: Record<string, { file: string; keys: string }> = {
  example_server: {
    file: 'server/src/main/resources/application-development.properties',
    keys: 'example[.]values[.]workos(ClientId|ApiKey|OrganizationId)|example[.]mongo[.]connection-string'
  },
  example_dashboard: { file: '.env.local', keys: 'VITE_WORKOS_CLIENT_ID' }
}

function guardBlock(file: string, keys: string): string {
  return [
    `# >>> ${MARKER} >>>`,
    `# Refuse to commit ${file} with a PROD credential block left uncommented.`,
    `# Installed automatically by wuphftree. Bypass: git commit --no-verify`,
    `if ! git diff --cached --quiet -- "${file}"; then`,
    `  if ! git show ":${file}" 2>/dev/null | awk '`,
    `    /^[[:space:]]*#/ { u=toupper($0); if(u~/PROD/)sec="prod"; else if(u~/DEVELOPMENT/||u~/LOCAL DEV/)sec="dev"; next }`,
    `    { if(sec=="prod" && $0~/${keys}/){ split($0,a,"="); print "     - " a[1]; bad=1 } }`,
    `    END{ exit bad?1:0 }`,
    `  '; then`,
    `    echo ""`,
    `    echo "  ✋ Commit blocked: ${file} has a PROD credential uncommented (active)."`,
    `    echo "     Stop the dev server (or comment the PROD block) and re-commit."`,
    `    echo "     Bypass: git commit --no-verify"`,
    `    echo ""`,
    `    exit 1`,
    `  fi`,
    `fi`,
    `# <<< ${MARKER} <<<`
  ].join('\n')
}

// The pre-commit file git will actually run for this repo, honouring
// core.hooksPath and husky (whose committed hook lives at .husky/pre-commit,
// not the .husky/_ wrapper git points at).
function resolveHookFile(cwd: string): string {
  let hooksDir = ''
  try {
    hooksDir = execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd,
      encoding: 'utf8'
    }).trim()
  } catch {
    /* unset */
  }
  if (!hooksDir) {
    hooksDir = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
      cwd,
      encoding: 'utf8'
    }).trim()
  }
  if (!isAbsolute(hooksDir)) hooksDir = join(cwd, hooksDir)
  if (/\.husky[/\\]_[/\\]?$/.test(hooksDir)) return join(dirname(hooksDir), 'pre-commit')
  return join(hooksDir, 'pre-commit')
}

// The reverse proxy replaced the old runtime vite.config /api patch, but a worktree
// launched under the earlier approach may still carry that `wuphftree-dev-proxy` tweak on
// disk. This guard keeps that leftover from ever being committed.
const VITE_MARKER = 'wuphftree:vite-dev-proxy-guard'
const VITE_REPOS = new Set(['example_dashboard', 'example_form'])

// A pre-commit block that quietly UN-stages a vite.config carrying the harness's
// dev-proxy tweak, so the local `wuphftree-dev-proxy` change can never be committed. It
// never blocks the commit — it just drops that one file from it.
function viteGuardBlock(): string {
  return [
    `# >>> ${VITE_MARKER} >>>`,
    `# Drop the harness's local dev-proxy vite.config tweak from any commit.`,
    `# Installed automatically by wuphftree.`,
    `for f in vite.config.ts vite.config.js vite.config.mjs; do`,
    `  if git diff --cached --name-only | grep -qx "$f" && git show ":$f" 2>/dev/null | grep -q "wuphftree-dev-proxy"; then`,
    `    git restore --staged -- "$f" 2>/dev/null || git reset -q HEAD -- "$f"`,
    `    echo "  ↩ dropped the local WUPHFtree dev-proxy $f tweak from this commit (not committed)."`,
    `  fi`,
    `done`,
    `# <<< ${VITE_MARKER} <<<`
  ].join('\n')
}

export function ensureCredGuard(repo: string, cwd: string): void {
  // Blocks to install into this repo's pre-commit hook: the PROD-cred guard (repos
  // whose config we swap) and the vite dev-proxy guard (repos with a patched Vite
  // dashboard). Both are idempotent via their own markers.
  const blocks: { marker: string; block: string }[] = []
  const t = TARGETS[repo]
  if (t) blocks.push({ marker: MARKER, block: guardBlock(t.file, t.keys) })
  if (VITE_REPOS.has(repo)) blocks.push({ marker: VITE_MARKER, block: viteGuardBlock() })
  if (!blocks.length) return
  try {
    const hookFile = resolveHookFile(cwd)
    let content = existsSync(hookFile) ? readFileSync(hookFile, 'utf8') : ''
    if (!content.trim()) content = '#!/bin/sh\n'
    if (!content.endsWith('\n')) content += '\n'
    let changed = false
    for (const b of blocks) {
      if (content.includes(b.marker)) continue // already installed
      const lines = content.split('\n')
      const at = lines[0].startsWith('#!') ? 1 : 0 // keep the shebang first
      lines.splice(at, 0, '', b.block, '')
      content = lines.join('\n')
      changed = true
    }
    if (!changed) return
    writeFileSync(hookFile, content)
    chmodSync(hookFile, 0o755)
  } catch {
    /* best effort — never block a launch on hook install */
  }
}
