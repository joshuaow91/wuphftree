import { join } from 'path'
import { existsSync } from 'fs'
import { execFile } from 'child_process'
import { app, BrowserWindow, ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import { setAgentTarget } from './BrowserController'
import { CONTROL_PORT, setActivitySink, setMermaidSink, startControlServer } from './controlServer'
import { activeProvider, providerById, providers } from '../agents/registry'
import { codexChat } from '../chat/CodexChatSession'
import { checkProviderUpdate, installProviderUpdate } from './providerUpdates'
import { readProviderUsage, consumeCodexReset } from './providerUsage'
import type { AgentProviderId, ProviderAuthStatus } from '@shared/types'

function runCli(
  cli: string,
  args: string[],
  timeout = 15_000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cli, args, { timeout }, (error, stdout, stderr) => {
      if (error) {
        const failure = error as Error & { stdout?: string; stderr?: string }
        failure.stdout = String(stdout || '')
        failure.stderr = String(stderr || '')
        reject(failure)
        return
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}

async function providerAuthStatus(providerId: AgentProviderId): Promise<ProviderAuthStatus> {
  const checkedAt = Date.now()
  try {
    if (providerId === 'claude') {
      const { stdout } = await runCli('claude', ['auth', 'status'])
      const parsed = JSON.parse(stdout) as {
        loggedIn?: boolean
        email?: string
        authMethod?: string
        subscriptionType?: string
      }
      const details = [parsed.email, parsed.subscriptionType, parsed.authMethod].filter(Boolean)
      return {
        providerId,
        authenticated: parsed.loggedIn === true,
        label: 'Claude',
        detail: details.join(' · ') || (parsed.loggedIn ? 'Signed in' : 'Sign-in required'),
        checkedAt
      }
    }

    const { stdout, stderr } = await runCli('codex', ['login', 'status'])
    const output = `${stdout}\n${stderr}`.trim()
    return {
      providerId,
      authenticated: /logged in/i.test(output),
      label: 'Codex',
      detail: output || 'Sign-in required',
      checkedAt
    }
  } catch (error) {
    const failure = error as Error & { stdout?: string; stderr?: string }
    const output = `${failure.stdout || ''}\n${failure.stderr || ''}`.trim()
    return {
      providerId,
      authenticated: false,
      label: providerId === 'claude' ? 'Claude' : 'Codex',
      detail: output || failure.message || 'Unable to check authentication',
      checkedAt
    }
  }
}

function mcpScriptPathExt(): string {
  return join(app.getAppPath(), 'mcp', 'agent-browser.mjs')
}

export function registerAgentIpc(getWindow: () => BrowserWindow | null): void {
  startControlServer()

  setActivitySink((activity) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(IPC.agent.activity, activity)
  })

  setMermaidSink((code) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(IPC.mermaid.render, code)
  })

  ipcMain.handle(IPC.agent.setTarget, (_e, webContentsId: number | null) => {
    setAgentTarget(webContentsId)
  })

  // Generate a Mermaid diagram by prompting the active agent's CLI.
  ipcMain.handle(IPC.mermaid.generate, async (_e, prompt: string): Promise<string> => {
    const full = `Create a Mermaid diagram for this request. Output ONLY valid Mermaid source — no explanation, no markdown code fences.\n\nRequest: ${prompt}`
    const out = await activeProvider().oneShot(full)
    return out
      .replace(/^\s*```(?:mermaid)?\s*/i, '')
      .replace(/\s*```\s*$/i, '')
      .trim()
  })

  ipcMain.handle(IPC.agent.info, () => {
    const p = activeProvider()
    return { id: p.id, label: p.label, cli: p.cli }
  })

  ipcMain.handle(IPC.agent.list, async () =>
    Promise.all(
      providers.map(async (p) => ({
        id: p.id,
        label: p.label,
        cli: p.cli,
        installed: (await p.isInstalled()).ok
      }))
    )
  )

  ipcMain.handle(
    IPC.agent.command,
    (
      _e,
      opts: {
        providerId?: string
        resumeId?: string
        sessionId?: string
        mapFile?: string
        prompt?: string
        plan?: boolean
      }
    ) => providerById(opts.providerId).buildCommand(opts)
  )

  ipcMain.handle(IPC.agent.createSession, (_e, providerId: string, cwd: string) => {
    if (providerId !== 'codex') throw new Error('Only Codex requires pre-creating a thread')
    return codexChat.createThread(cwd)
  })

  ipcMain.handle(
    IPC.agent.configurePlaywright,
    async (_e, requested: 'auto' | 'chrome' | 'brave') => {
      const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      const brave = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
      const browser = requested === 'auto' ? (existsSync(chrome) ? 'chrome' : 'brave') : requested
      if (browser === 'chrome' && !existsSync(chrome))
        return { ok: false, message: 'Google Chrome is not installed.' }
      if (browser === 'brave' && !existsSync(brave))
        return { ok: false, message: 'Brave Browser is not installed.' }
      const run = (args: string[]): Promise<void> =>
        new Promise((resolve, reject) =>
          execFile('codex', args, (error) => (error ? reject(error) : resolve()))
        )
      try {
        await run(['mcp', 'remove', 'playwright']).catch(() => {})
        const browserArgs =
          browser === 'chrome' ? ['--browser', 'chrome'] : ['--executable-path', brave]
        await run([
          'mcp',
          'add',
          'playwright',
          '--',
          'npx',
          '-y',
          '@playwright/mcp@latest',
          ...browserArgs
        ])
        return {
          ok: true,
          message: `Playwright MCP now uses ${browser === 'chrome' ? 'Chrome' : 'Brave'}.`
        }
      } catch (error) {
        return { ok: false, message: (error as Error).message }
      }
    }
  )

  ipcMain.handle(IPC.agent.loginMcp, async (_e, name: string) => {
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) return { ok: false, message: 'Invalid MCP server name.' }
    return new Promise<{ ok: boolean; message: string }>((resolve) => {
      execFile('codex', ['mcp', 'login', name], { timeout: 5 * 60_000 }, (error, stdout, stderr) =>
        resolve({
          ok: !error,
          message: error
            ? String(stderr || error.message).trim()
            : String(stdout || 'Signed in.').trim()
        })
      )
    })
  })

  ipcMain.handle(IPC.agent.authStatus, () =>
    Promise.all([providerAuthStatus('claude'), providerAuthStatus('codex')])
  )
  ipcMain.handle(IPC.agent.usage, (_e, id: AgentProviderId) => readProviderUsage(id))
  ipcMain.handle(IPC.agent.consumeCodexReset, () => consumeCodexReset())

  ipcMain.handle(IPC.agent.checkUpdate, (_e, id: AgentProviderId, force: boolean) =>
    checkProviderUpdate(id, force === true)
  )
  ipcMain.handle(IPC.agent.installUpdate, (_e, id: AgentProviderId) => installProviderUpdate(id))

  ipcMain.handle(IPC.agent.reauthenticate, async (_e, providerId: AgentProviderId) => {
    if (providerId !== 'claude' && providerId !== 'codex') {
      return { ok: false, message: 'Unknown provider.' }
    }
    const command = providerId === 'claude' ? ['auth', 'login'] : ['login']
    try {
      const { stdout, stderr } = await runCli(providerId, command, 10 * 60_000)
      return { ok: true, message: `${stdout}\n${stderr}`.trim() || 'Authentication complete.' }
    } catch (error) {
      const failure = error as Error & { stdout?: string; stderr?: string }
      return {
        ok: false,
        message: `${failure.stdout || ''}\n${failure.stderr || ''}`.trim() || failure.message
      }
    }
  })

  // Is the agent-browser MCP registered with the active agent?
  ipcMain.handle(IPC.agent.checkConnected, () => activeProvider().checkMcp())

  // Register the MCP server with the active agent.
  ipcMain.handle(IPC.agent.connectClaude, () =>
    activeProvider().registerMcp(mcpScriptPathExt(), `http://127.0.0.1:${CONTROL_PORT}`)
  )
}
