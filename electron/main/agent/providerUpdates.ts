import { execFile } from 'node:child_process'
import { access, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import type { AgentProviderId, ProviderUpdateStatus } from '@shared/types'

const run = promisify(execFile)
const cache = new Map<AgentProviderId, ProviderUpdateStatus>()
const checking = new Map<AgentProviderId, Promise<ProviderUpdateStatus>>()
const installing = new Set<AgentProviderId>()
const packages = { codex: '@openai/codex', claude: '@anthropic-ai/claude-code' }

function validateProvider(id: AgentProviderId): void {
  if (id !== 'codex' && id !== 'claude') throw new Error('Unknown provider')
}

export function newerVersion(latest: string, installed: string): boolean {
  // Compare numeric components, not strings (0.159 is newer than 0.99).
  const a = latest.match(/^(\d+)\.(\d+)\.(\d+)$/)
  const b = installed.match(/^(\d+)\.(\d+)\.(\d+)$/)
  if (!a || !b) return false
  for (let i = 1; i <= 3; i++) {
    if (+a[i] !== +b[i]) return +a[i] > +b[i]
  }
  return false
}

async function executable(id: AgentProviderId): Promise<string> {
  for (const dir of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    const path = join(dir, id)
    try {
      await access(path, constants.X_OK)
      return await realpath(path)
    } catch {
      /* Continue through PATH, just like process spawn. */
    }
  }
  throw new Error(`${id} is not installed on WUPHFtree's PATH`)
}

export function updateCommand(id: AgentProviderId, path: string): [string, string[]] | null {
  if (path.includes('/Caskroom/')) {
    const cask = path.match(/\/Caskroom\/([^/]+)\//)?.[1]
    if (
      cask === (id === 'codex' ? 'codex' : 'claude-code') ||
      (id === 'claude' && cask === 'claude-code@latest')
    )
      return [path.split('/Caskroom/')[0] + '/bin/brew', ['upgrade', '--cask', cask]]
    return null
  }
  const marker = `/lib/node_modules/${packages[id]}/`
  if (path.includes(marker)) {
    const prefix = path.split(marker)[0]
    return [
      join(prefix, 'bin/npm'),
      ['install', '--global', '--prefix', prefix, `${packages[id]}@latest`]
    ]
  }
  if (id === 'codex' && path.includes('/packages/standalone/releases/')) return [path, ['update']]
  if (id === 'claude' && path.includes('/claude/versions/')) return [path, ['install', 'latest']]
  return null
}

export async function checkProviderUpdate(
  id: AgentProviderId,
  force = false
): Promise<ProviderUpdateStatus> {
  validateProvider(id)
  const pending = checking.get(id)
  if (pending) return pending
  const previous = cache.get(id)
  if (
    !force &&
    previous &&
    Date.now() - previous.checkedAt < (previous.error ? 60_000 : 6 * 60 * 60_000)
  )
    return previous
  const check = (async () => {
    const result: ProviderUpdateStatus = {
      providerId: id,
      checkedAt: Date.now(),
      updateAvailable: false,
      canUpdate: false
    }
    try {
      result.executable = await executable(id)
      result.canUpdate = !!updateCommand(id, result.executable)
      const { stdout } = await run(result.executable, ['--version'], { timeout: 15_000 })
      result.installedVersion = stdout.match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0]
      if (!result.installedVersion) throw new Error('Could not read installed version')
      const cask = result.executable.match(/\/Caskroom\/([^/]+)\//)?.[1]
      const response = await fetch(
        cask && result.canUpdate
          ? `https://formulae.brew.sh/api/cask/${cask}.json`
          : id === 'codex'
            ? 'https://releases.openai.com/codex/channels/latest'
            : 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest',
        { signal: AbortSignal.timeout(15_000) }
      )
      if (!response.ok) throw new Error(`Update check failed: HTTP ${response.status}`)
      const data = (await response.json()) as { version?: string; tag_name?: string }
      const latest = !cask && id === 'codex' ? data.tag_name?.replace(/^rust-v/, '') : data.version
      if (!latest || !/^\d+\.\d+\.\d+$/.test(latest)) throw new Error('Invalid release version')
      result.latestVersion = latest
      result.updateAvailable = newerVersion(latest, result.installedVersion)
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error)
    }
    cache.set(id, result)
    return result
  })()
  checking.set(id, check)
  try {
    return await check
  } finally {
    checking.delete(id)
  }
}

export async function installProviderUpdate(id: AgentProviderId): Promise<ProviderUpdateStatus> {
  validateProvider(id)
  if (installing.has(id)) throw new Error('An update is already running')
  installing.add(id)
  try {
    const path = await executable(id)
    const command = updateCommand(id, path)
    if (!command)
      throw new Error('Unrecognized installation. Update it using its original installer.')
    await run(command[0], command[1], {
      timeout: 10 * 60_000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, CODEX_NON_INTERACTIVE: '1', CI: '1' }
    })
    // A background check may have started before the installer replaced the binary.
    await checking.get(id)
    return await checkProviderUpdate(id, true)
  } finally {
    installing.delete(id)
  }
}
