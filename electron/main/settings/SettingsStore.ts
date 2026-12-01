import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { app } from 'electron'
import type { AppSettings } from '@shared/types'

function defaults(): AppSettings {
  const code = join(homedir(), 'Documents', 'Code')
  return {
    agent: 'claude',
    defaultSessionDir: existsSync(code) ? code : homedir(),
    approvedFilePaths: [],
    approvedDirectoryPaths: [],
    themeName: 'Catppuccin Mocha',
    uiFontSize: 13,
    codeFontSize: 12,
    fontSmoothing: true,
    playwrightBrowser: 'auto',
    browserDownloadPath: app.getPath('downloads'),
    browserAskWhereToSave: false,
    // Preserve the browser-agent capabilities WUPHFtree already provided. Users can
    // disable the elevated CDP functions from Browser settings.
    browserFullCdpAccess: true,
    browserAllowedSites: [],
    browserBlockedSites: [],
    sessionTitles: {},
    chatModel: '',
    chatEffort: '',
    chatPermissionMode: 'auto',
    codexChatModel: '',
    codexChatEffort: '',
    codexServiceTier: '',
    codexPermissionMode: 'default',
    followUpQueueMode: 'steer',
    chatSessionModes: {},
    chatSessionPlanModes: {},
    chatSlashCommands: [],
    chatContext: {},
    scheduledSessionIds: [],
    ddApiKey: '',
    ddAppKey: '',
    ddSite: 'datadoghq.com',
    obsidianVault: '',
    mongoUri: '',
    mongoConnections: [],
    injectRepoMap: true,
    autoUpdateRepos: 'off',
    autoCleanupWorktrees: 'off',
    lastWorktreeCleanupAt: 0,
    notifyPrReview: true,
    notifyPrMerged: true,
    notifySessionResponse: true,
    notifySound: 'wuphftree',
    appOpacity: 0.9,
    workosEnv: 'dev',
    mongoEnv: 'dev',
    petEnabled: false,
    petAvatar: 'cocker'
  }
}

function file(): string {
  return join(app.getPath('userData'), 'settings.json')
}

let cache: AppSettings | null = null

export function getSettings(): AppSettings {
  if (cache) return cache
  try {
    const base = defaults()
    const stored = JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>
    const allowed = new Set(Object.keys(base))
    const supported = Object.fromEntries(Object.entries(stored).filter(([key]) => allowed.has(key)))
    cache = { ...base, ...supported } as AppSettings
    // Rewrite once when removed settings are present. This clears stale values,
    // including plaintext authenticator secrets, instead of merely hiding them.
    if (Object.keys(stored).some((key) => !allowed.has(key))) {
      writeFileSync(file(), JSON.stringify(cache, null, 2))
    }
    if (cache.agent !== 'claude' && cache.agent !== 'codex') cache.agent = 'claude'
  } catch {
    cache = defaults()
  }
  return cache
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...getSettings(), ...patch }
  // Ignore a non-existent directory rather than persisting something unusable.
  if (patch.defaultSessionDir && !existsSync(patch.defaultSessionDir)) {
    next.defaultSessionDir = getSettings().defaultSessionDir
  }
  cache = next
  mkdirSync(dirname(file()), { recursive: true })
  writeFileSync(file(), JSON.stringify(next, null, 2))
  for (const listener of listeners) listener(next)
  return next
}

const listeners = new Set<(settings: AppSettings) => void>()

export function onSettingsChanged(listener: (settings: AppSettings) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
