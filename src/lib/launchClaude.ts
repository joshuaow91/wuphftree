import { terminalBus } from './terminalBus'
import { settingsStore } from './settingsStore'

// Cached repo-map availability/path; refreshed on load and after (re)generation.
let mapInfo: { path: string; available: boolean } = { path: '', available: false }

export function refreshMapInfo(): void {
  void window.api.knowledge.mapInfo().then((i) => {
    mapInfo = i
  })
}
refreshMapInfo()

/** Build a selected agent's launch command, injecting the repo map when supported.
 *  `sessionId` pins a NEW bound session's id (so its binding is authoritative). */
export function agentCommand(
  providerId: 'claude' | 'codex',
  resumeId?: string,
  sessionId?: string
): Promise<string> {
  const inject = settingsStore.get()?.injectRepoMap !== false
  const mapFile = inject && mapInfo.available && mapInfo.path ? mapInfo.path : undefined
  return window.api.agent.command({ providerId, resumeId, sessionId, mapFile })
}

export async function launchClaude(opts: {
  providerId?: 'claude' | 'codex'
  cwd: string
  label?: string
  resumeId?: string
  /** Pin a new bound session's id (from startBoundSession) so it links to its binding. */
  sessionId?: string
}): Promise<void> {
  terminalBus.open({
    cwd: opts.cwd,
    providerId: opts.providerId ?? 'claude',
    sessionId: opts.resumeId ?? opts.sessionId,
    label: opts.label,
    initialCommand: await agentCommand(opts.providerId ?? 'claude', opts.resumeId, opts.sessionId)
  })
}
