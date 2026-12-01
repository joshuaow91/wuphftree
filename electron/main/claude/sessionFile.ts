import { existsSync, readdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export const CLAUDE_PROJECTS_DIR = join(homedir(), '.claude', 'projects')

/** Locate a top-level Claude transcript without reading every JSONL. */
export function findClaudeSessionFile(sessionId: string): string | null {
  try {
    for (const slug of readdirSync(CLAUDE_PROJECTS_DIR)) {
      const file = join(CLAUDE_PROJECTS_DIR, slug, `${sessionId}.jsonl`)
      if (existsSync(file)) return file
    }
  } catch {
    /* ~/.claude/projects missing or unreadable */
  }
  return null
}
