// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ run: vi.fn(), realpath: vi.fn(), access: vi.fn() }))
vi.mock('node:child_process', () => ({
  execFile: Object.assign(() => {}, { [Symbol.for('nodejs.util.promisify.custom')]: mocks.run })
}))
vi.mock('node:fs/promises', () => ({ realpath: mocks.realpath, access: mocks.access }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  vi.resetModules()
})

describe('provider updates', () => {
  it('compares stable versions numerically without offering downgrades or misreading prereleases', async () => {
    const { newerVersion } = await import('../../electron/main/agent/providerUpdates')
    expect(newerVersion('0.159.2', '0.99.1')).toBe(true)
    expect(newerVersion('0.159.2', '0.159.2')).toBe(false)
    expect(newerVersion('0.159.2', '0.160.0')).toBe(false)
    expect(newerVersion('0.159.2', '0.160.0-alpha.1')).toBe(false)
  })

  it('uses the installation owner and refuses unrecognized binaries', async () => {
    const { updateCommand } = await import('../../electron/main/agent/providerUpdates')
    expect(
      updateCommand('codex', '/u/.codex/packages/standalone/releases/0.1/bin/codex')?.[1]
    ).toEqual(['update'])
    expect(updateCommand('claude', '/u/.local/share/claude/versions/2.1.1')?.[1]).toEqual([
      'install',
      'latest'
    ])
    expect(updateCommand('claude', '/opt/homebrew/Caskroom/claude-code/2/bin/claude')).toEqual([
      '/opt/homebrew/bin/brew',
      ['upgrade', '--cask', 'claude-code']
    ])
    expect(updateCommand('codex', '/opt/node/lib/node_modules/@openai/codex/bin/codex.js')).toEqual(
      [
        '/opt/node/bin/npm',
        ['install', '--global', '--prefix', '/opt/node', '@openai/codex@latest']
      ]
    )
    expect(updateCommand('codex', '/Applications/ChatGPT.app/codex')).toBeNull()
  })

  it('deduplicates and caches checks, allows refresh, and exposes failures', async () => {
    mocks.access.mockResolvedValue(undefined)
    mocks.realpath.mockResolvedValue('/u/.codex/packages/standalone/releases/0.153.4/bin/codex')
    mocks.run.mockResolvedValue({ stdout: 'codex-cli 0.153.4' })
    const fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ tag_name: 'rust-v0.159.2' }) })
    vi.stubGlobal('fetch', fetch)
    const { checkProviderUpdate } = await import('../../electron/main/agent/providerUpdates')
    const results = await Promise.all([checkProviderUpdate('codex'), checkProviderUpdate('codex')])
    expect(results[0].updateAvailable).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
    await checkProviderUpdate('codex')
    expect(fetch).toHaveBeenCalledTimes(1)
    fetch.mockRejectedValue(new Error('offline'))
    expect((await checkProviderUpdate('codex', true)).error).toBe('offline')
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(checkProviderUpdate('shell' as never)).rejects.toThrow('Unknown provider')
  })

  it('locks installation, releases the lock after failure, and verifies the new executable', async () => {
    mocks.access.mockResolvedValue(undefined)
    mocks.realpath.mockResolvedValue('/u/.codex/packages/standalone/releases/0.153.4/bin/codex')
    let fail!: (error: Error) => void
    mocks.run.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject
        })
    )
    const { installProviderUpdate } = await import('../../electron/main/agent/providerUpdates')
    const first = installProviderUpdate('codex')
    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1))
    await expect(installProviderUpdate('codex')).rejects.toThrow('already running')
    fail(new Error('download failed'))
    await expect(first).rejects.toThrow('download failed')
    mocks.run.mockResolvedValue({ stdout: 'codex-cli 0.159.2' })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ tag_name: 'rust-v0.159.2' }) })
    )
    expect((await installProviderUpdate('codex')).updateAvailable).toBe(false)
  })
})
