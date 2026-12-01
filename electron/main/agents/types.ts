import type {
  AgentProviderId,
  ClaudeProject,
  SessionRef,
  SessionShipped,
  SessionTask
} from '@shared/types'

// One interface for everything agent-specific, so the harness works with any
// coding agent (Claude Code, Codex, future). Generic surfaces don't use this.
export interface AgentProvider {
  id: AgentProviderId
  label: string
  /** CLI binary name. */
  cli: string
  /** Filesystem paths to watch for live sidebar updates. */
  watchPaths(): string[]
  /** Maximum directory depth below watchPaths. Codex rollouts use year/month/day. */
  watchDepth?: number
  isInstalled(): Promise<{ ok: boolean; version: string }>

  /** Sidebar data: projects → sessions. */
  getProjects(): Promise<ClaudeProject[]>
  deleteSession(slug: string, sessionId: string): Promise<void>
  sessionTasks(sessionId: string): Promise<SessionTask[]>
  sessionLinks(sessionId: string): Promise<SessionRef[]>
  /** PRs this session OPENED, with their live GitHub state. Optional: it reads
   *  `pr-link` entries, which are a Claude Code transcript format — an agent that
   *  doesn't record them simply has no shipped history rather than a wrong one. */
  sessionShipped?(sessionId: string): Promise<SessionShipped>
  sessionPlan(sessionId: string): Promise<string>
  /** Backing markdown/transcript file for Reveal in Finder. */
  sessionPlanPath?(sessionId: string): Promise<string | null>

  /** Terminal command to start/resume the agent (optional repo-map, initial prompt, plan mode). */
  buildCommand(opts: {
    resumeId?: string
    /** Pin a NEW session's id (bound sessions) instead of a random one. */
    sessionId?: string
    mapFile?: string
    prompt?: string
    plan?: boolean
  }): string
  /** One-shot non-interactive prompt (used for Mermaid/AI helpers). */
  oneShot(prompt: string): Promise<string>

  registerMcp(scriptPath: string, controlUrl: string): Promise<{ ok: boolean; message: string }>
  checkMcp(): Promise<boolean>
}
