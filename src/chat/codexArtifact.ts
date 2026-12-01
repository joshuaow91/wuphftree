import type { ChatArtifact, CodexThreadItem } from '@shared/types'

export function artifactFromCodexMcpItem(item: CodexThreadItem): ChatArtifact | null {
  if (item.type !== 'mcpToolCall') return null
  const raw = item as Record<string, unknown>
  const tool = String(raw.tool ?? '')
  const args = (raw.arguments ?? {}) as Record<string, unknown>
  if (
    !tool.endsWith('present_artifact') ||
    typeof args.uri !== 'string' ||
    typeof args.title !== 'string'
  )
    return null
  return {
    id: item.id,
    title: args.title,
    uri: args.uri,
    kind: String(args.kind ?? 'file') as ChatArtifact['kind'],
    description: typeof args.description === 'string' ? args.description : undefined,
    mimeType: typeof args.mimeType === 'string' ? args.mimeType : undefined
  }
}
