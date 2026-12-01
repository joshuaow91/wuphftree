// Obsidian vault note operations, shared by the IPC layer (registerObsidianIpc)
// and the in-process wuphftree MCP tools.
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { basename, dirname, join, relative } from 'path'
import type { ObsidianNote, ObsidianTheme } from '@shared/types'
import { getSettings } from '../settings/SettingsStore'

const SKIP_DIRS = new Set(['.obsidian', '.trash', '.git', 'node_modules'])
export const NO_VAULT = 'NO_VAULT'

export function vaultDir(): string {
  const v = getSettings().obsidianVault
  if (!v) throw new Error(NO_VAULT)
  return v
}

function safeJoin(root: string, rel: string): string {
  const full = join(root, rel)
  if (!full.startsWith(root)) throw new Error('Path outside vault')
  return full
}

async function walk(dir: string, root: string, out: ObsidianNote[]): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) await walk(join(dir, e.name), root, out)
    } else if (e.name.endsWith('.md')) {
      const full = join(dir, e.name)
      let mtime = 0
      try {
        mtime = (await stat(full)).mtimeMs
      } catch {
        /* ignore */
      }
      out.push({
        path: relative(root, full),
        title: basename(e.name, '.md'),
        folder: relative(root, dir),
        mtime
      })
    }
  }
}

export async function listNotes(): Promise<ObsidianNote[]> {
  const root = vaultDir()
  const out: ObsidianNote[] = []
  await walk(root, root, out)
  out.sort((a, b) => b.mtime - a.mtime)
  return out
}

export function readNote(rel: string): Promise<string> {
  return readFile(safeJoin(vaultDir(), rel), 'utf8')
}

export function saveNote(rel: string, content: string): Promise<void> {
  return writeFile(safeJoin(vaultDir(), rel), content, 'utf8')
}

// Create a new note; returns its vault-relative path (deduped).
export async function createNote(name: string): Promise<string> {
  const root = vaultDir()
  const safe = (name || 'Untitled').replace(/[/\\:*?"<>|]/g, '-').trim() || 'Untitled'
  let rel = `${safe}.md`
  let n = 1
  while (existsSync(join(root, rel))) rel = `${safe} ${++n}.md`
  const full = safeJoin(root, rel)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, `# ${safe}\n\n`, 'utf8')
  return rel
}

export function deleteNote(rel: string): Promise<void> {
  return rm(safeJoin(vaultDir(), rel))
}

export async function renameNote(rel: string, newName: string): Promise<string> {
  const root = vaultDir()
  const safe = (newName || 'Untitled').replace(/[/\\:*?"<>|]/g, '-').trim() || 'Untitled'
  const oldFull = safeJoin(root, rel)
  const dir = dirname(oldFull)
  let next = relative(root, join(dir, `${safe}.md`))
  let n = 1
  while (existsSync(join(root, next)) && join(root, next) !== oldFull)
    next = relative(root, join(dir, `${safe} ${++n}.md`))
  if (join(root, next) !== oldFull) await rename(oldFull, safeJoin(root, next))
  return next
}

export async function readTheme(): Promise<ObsidianTheme> {
  const root = vaultDir()
  let name: string | null = null
  let scheme: 'dark' | 'light' = 'dark'
  try {
    const appearance = JSON.parse(
      await readFile(join(root, '.obsidian', 'appearance.json'), 'utf8')
    ) as { cssTheme?: string; baseColorScheme?: string }
    name = appearance.cssTheme || null
    if (appearance.baseColorScheme === 'light' || appearance.baseColorScheme === 'dark')
      scheme = appearance.baseColorScheme
  } catch {
    /* no appearance config */
  }
  let css = ''
  if (name) {
    try {
      css = await readFile(join(root, '.obsidian', 'themes', name, 'theme.css'), 'utf8')
    } catch {
      /* theme file missing */
    }
  }
  return { name, scheme, css }
}

// Append text to a note, creating it if missing. Returns the vault-relative path.
export async function appendNote(rel: string, text: string): Promise<string> {
  const root = vaultDir()
  const full = safeJoin(root, rel.endsWith('.md') ? rel : `${rel}.md`)
  let existing = ''
  try {
    existing = await readFile(full, 'utf8')
  } catch {
    await mkdir(dirname(full), { recursive: true })
  }
  const next = existing ? `${existing.replace(/\s*$/, '')}\n\n${text}\n` : `${text}\n`
  await writeFile(full, next, 'utf8')
  return relative(root, full)
}
