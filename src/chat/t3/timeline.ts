// Vendored from pingdotgg/t3code (MIT) — apps/web/src/session-logic.ts and
// apps/web/src/types.ts — adapted for WUPHFtree: Effect Schema branded types collapsed
// to plain strings, and the `attachments`/orchestration coupling dropped. The
// model is deliberately kept field-compatible with t3's MessagesTimeline so its
// renderer (vendored in Phase 2) can consume our TimelineEntry[] unchanged.
//
// Copyright (c) 2026 T3 Tools Inc. Licensed under MIT. See src/chat/t3/LICENSE.

export type MessageId = string
export type TurnId = string

export type OrchestrationMessageRole = 'user' | 'assistant' | 'system'

// t3's OrchestrationMessage: a message is flat text grouped by turn — tool calls
// and file changes are NOT nested here, they live in the work log below.
export interface ChatMessage {
  id: MessageId
  role: OrchestrationMessageRole
  text: string
  turnId: TurnId | null
  /** Native provider turn id, separate from WUPHFtree's local `turn-N` grouping key. */
  providerTurnId?: string
  streaming: boolean
  createdAt: string
  updatedAt: string
  /** Local file paths attached to a user message, rendered inline. */
  attachments?: string[]
}

export type WorkLogToolLifecycleStatus =
  'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

// One unit of "work" in a turn — a tool call, a thought, a file change, an error.
export interface WorkLogEntry {
  id: string
  createdAt: string
  turnId?: TurnId | null
  label: string
  detail?: string
  command?: string
  rawCommand?: string
  changedFiles?: ReadonlyArray<string>
  tone: 'thinking' | 'tool' | 'info' | 'error'
  toolTitle?: string
  toolData?: unknown
  toolLifecycleStatus?: WorkLogToolLifecycleStatus
  /** The parent Agent tool_use id when this work is from a subagent — for nesting. */
  parentToolUseId?: string | null
}

export interface ProposedPlan {
  id: string
  createdAt: string
  text: string
}

export type TimelineEntry =
  | { id: string; kind: 'message'; createdAt: string; message: ChatMessage }
  | { id: string; kind: 'proposed-plan'; createdAt: string; proposedPlan: ProposedPlan }
  | { id: string; kind: 'work'; createdAt: string; entry: WorkLogEntry }

// Verbatim from t3 (trivial): fold the three streams into one timeline ordered by
// creation time. Kept as its own function so the vendored MessagesTimeline and any
// tests share exactly the ordering semantics t3 uses.
export function deriveTimelineEntries(
  messages: ReadonlyArray<ChatMessage>,
  proposedPlans: ReadonlyArray<ProposedPlan>,
  workEntries: ReadonlyArray<WorkLogEntry>
): TimelineEntry[] {
  const messageRows: TimelineEntry[] = messages.map((message) => ({
    id: message.id,
    kind: 'message',
    createdAt: message.createdAt,
    message
  }))
  const proposedPlanRows: TimelineEntry[] = proposedPlans.map((proposedPlan) => ({
    id: proposedPlan.id,
    kind: 'proposed-plan',
    createdAt: proposedPlan.createdAt,
    proposedPlan
  }))
  const workRows: TimelineEntry[] = workEntries.map((entry) => ({
    id: entry.id,
    kind: 'work',
    createdAt: entry.createdAt,
    entry
  }))
  return [...messageRows, ...proposedPlanRows, ...workRows].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt)
  )
}
