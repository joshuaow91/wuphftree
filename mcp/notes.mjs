#!/usr/bin/env node
// Standalone MCP server (stdio): durable, per-FILE knowledge that outlives a session.
//
// Keys are <repo>/<path relative to the repo root>, NOT absolute paths — the same file
// lives at a different absolute path in every worktree, and a note that does not
// survive a worktree is a note nobody will ever read again.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { readFile, writeFile, mkdir } from 'fs/promises'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join, dirname, relative, resolve, basename } from 'path'

const STORE = join(homedir(), '.claude', 'file-notes.json')

function repoRootOf(p) {
  let d = existsSync(p) && p.endsWith('/') ? p : dirname(resolve(p))
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(d, '.git'))) return d
    const up = dirname(d)
    if (up === d) break
    d = up
  }
  return null
}

/** <repo>/<relative path> — stable across every worktree of that repo. */
export function keyFor(absPath) {
  const root = repoRootOf(absPath)
  if (!root) return null
  return `${basename(root)}/${relative(root, resolve(absPath))}`
}

async function load() {
  try {
    return JSON.parse(await readFile(STORE, 'utf8'))
  } catch {
    return {}
  }
}

async function save(db) {
  await mkdir(dirname(STORE), { recursive: true })
  await writeFile(STORE, JSON.stringify(db, null, 2))
}

const text = (o) => ({
  content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 2) }]
})

const server = new McpServer({ name: 'notes', version: '0.1.0' })

server.tool(
  'note_file',
  'Record what you learned about a file so the NEXT session does not rediscover it. Write the things that cost you time to work out: what this file is for, the constraint that is not obvious from reading it, the gotcha that bit you. Not a summary of the code — the code is already there. Keyed per repo+path, so it survives worktrees.',
  {
    path: z.string().describe('Absolute path to the file'),
    note: z.string().describe('What a future session should know before touching this file'),
    replace: z.boolean().optional().describe('Replace the existing note instead of appending')
  },
  async ({ path, note, replace }) => {
    const key = keyFor(path)
    if (!key) return text(`Not inside a git repo: ${path}`)
    const db = await load()
    const prev = db[key]
    const entry = {
      note: prev && !replace ? `${prev.note}\n— ${note}` : note,
      updated: new Date().toISOString().slice(0, 10),
      writes: (prev?.writes || 0) + 1
    }
    db[key] = entry
    await save(db)
    return text({ saved: key, note: entry.note })
  }
)

server.tool(
  'file_notes',
  'What is already known about a file (or every file under a path prefix). Cheaper than rediscovering it.',
  {
    path: z
      .string()
      .describe('Absolute file path, or a repo name / prefix like "example_dashboard/src/pages"')
  },
  async ({ path }) => {
    const db = await load()
    const key = keyFor(path)
    if (key && db[key]) return text({ [key]: db[key] })
    const prefix = key || path
    const hits = Object.fromEntries(Object.entries(db).filter(([k]) => k.startsWith(prefix)))
    return text(Object.keys(hits).length ? hits : `No notes yet for ${prefix}.`)
  }
)

await server.connect(new StdioServerTransport())
