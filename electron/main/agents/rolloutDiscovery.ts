import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

export function codexSource(source: unknown): {
  parentSessionId: string | null
  agentPath: string | null
  agentNickname: string | null
  ephemeral: boolean
} {
  const value = typeof source === 'object' && source ? (source as Record<string, unknown>) : null
  const subagent = value?.subagent as Record<string, unknown> | undefined
  const spawn = subagent?.thread_spawn as Record<string, unknown> | undefined
  return {
    parentSessionId: typeof spawn?.parent_thread_id === 'string' ? spawn.parent_thread_id : null,
    agentPath: typeof spawn?.agent_path === 'string' ? spawn.agent_path : null,
    agentNickname: typeof spawn?.agent_nickname === 'string' ? spawn.agent_nickname : null,
    ephemeral: source === 'exec'
  }
}

export async function listRollouts(roots: readonly string[]): Promise<string[]> {
  const files: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 5) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path, depth + 1)
      else if (entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl')) files.push(path)
    }
  }
  for (const root of roots) await walk(root, 0)
  return files
}
