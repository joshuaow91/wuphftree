// In-process MCP server exposing WUPHFtree-specific tools to the agent — it can read
// its own cockpit context (dev servers, linked issues/PRs, repo knowledge,
// Datadog) and ping the user. Registered on the chat query() as `mcpServers.wuphftree`.
// UI-pane and note/mongo tools land in later stages.
import { createSdkMcpServer, tool, type HookCallback } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { BrowserWindow, Notification } from 'electron'
import { IPC } from '@shared/ipc'
import { devStack } from '../devstack/DevStackService'
import { getSessionLinks } from '../claude/sessionTasks'
import { enrichLinks, issueDetail } from '../github/GitHubService'
import { getKnowledge } from '../knowledge/registerKnowledgeIpc'
import { ddQuery } from '../datadog/ddClient'
import { appendNote, listNotes, readNote } from '../obsidian/notesStore'
import { runMongoQuery } from '../mongo/registerMongoIpc'

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }
const ok = (text: string): ToolResult => ({ content: [{ type: 'text', text }] })
const fail = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true })

// Ask the renderer to flip this session's pane to a view (PaneGrid routes by id).
function pushOpenPane(sessionId: string, action: 'diff' | 'file' | 'browser', file?: string): void {
  for (const w of BrowserWindow.getAllWindows())
    if (!w.isDestroyed()) w.webContents.send(IPC.chat.openPane, { sessionId, action, file })
}

// Build the per-session server (session id lets session-scoped tools resolve refs).
export function createWuphftreeToolServer(sessionId: string | undefined) {
  return createSdkMcpServer({
    name: 'wuphftree',
    version: '1.0.0',
    instructions:
      'WUPHFtree cockpit tools: read the running dev servers, this session’s linked ' +
      'issues/PRs, repo knowledge, and Datadog, notify the user, and present any ' +
      'user-facing files or URLs you create with present_artifact.',
    tools: [
      tool(
        'dev_servers',
        'List the WUPHFtree dev servers currently running, with their ports and which WorkOS/Mongo environment they were launched against.',
        {},
        async () => {
          const running = devStack.state()
          if (!running.length) return ok('No dev servers are running.')
          return ok(
            running
              .map(
                (s) =>
                  `${s.repo} — http://localhost:${s.port}` +
                  `${s.workos === 'prod' ? ' [WorkOS: PROD]' : ''}` +
                  `${s.mongo === 'prod' ? ' [Mongo: PROD]' : ''}`
              )
              .join('\n')
          )
        }
      ),
      tool(
        'dev_logs',
        'Get the recent log output of a running WUPHFtree dev server, by repo name (e.g. "example_dashboard").',
        { repo: z.string().describe('Repo name of the dev server') },
        async ({ repo }) => {
          const out = devStack.logs(repo)
          return out ? ok(out.slice(-8000)) : ok(`No logs for "${repo}" (not running?).`)
        }
      ),
      tool(
        'session_refs',
        'List the GitHub issues and PRs this chat session is linked to, with their current state.',
        {},
        async () => {
          if (!sessionId) return ok('No session id yet — refs appear after the first turn.')
          try {
            const refs = await enrichLinks(await getSessionLinks(sessionId))
            if (!refs.length) return ok('No linked issues or PRs for this session.')
            return ok(
              refs
                .map(
                  (r) =>
                    `${r.kind.toUpperCase()} ${r.repo}#${r.number}` +
                    `${r.state ? ` (${r.state}${r.isDraft ? ', draft' : ''})` : ''} — ${r.url}`
                )
                .join('\n')
            )
          } catch (e) {
            return fail(`Failed to read session refs: ${(e as Error).message}`)
          }
        }
      ),
      tool(
        'read_ref',
        'Read the full details (title, body, state, comments) of a GitHub issue or PR by repo and number.',
        {
          repo: z.string().describe('owner/name, e.g. "example-org/example_server"'),
          number: z.number().int().describe('Issue or PR number')
        },
        async ({ repo, number }) => {
          try {
            const d = await issueDetail(repo, number)
            const body = d.body ? `\n\n${d.body.slice(0, 6000)}` : ''
            return ok(`#${d.number} ${d.title} [${d.state}] by ${d.author}\n${d.url}${body}`)
          } catch (e) {
            return fail(`Failed to read ${repo}#${number}: ${(e as Error).message}`)
          }
        }
      ),
      tool(
        'repo_knowledge',
        'Read WUPHFtree’s repo knowledge map — each repo’s purpose, stack, key paths and related repos.',
        { repo: z.string().optional().describe('Filter to one repo name; omit for all') },
        async ({ repo }) => {
          try {
            const all = await getKnowledge()
            const rows = repo ? all.filter((r) => r.name === repo) : all
            if (!rows.length) return ok(repo ? `No knowledge for "${repo}".` : 'No repo knowledge.')
            return ok(
              rows
                .map(
                  (r) =>
                    `## ${r.name} (${r.defaultBranch ?? '?'})\n${r.purpose}\nStack: ${r.stack}\n` +
                    `Key: ${r.keyPaths.join(', ')}\nRelated: ${r.related.join(', ')}`
                )
                .join('\n\n')
            )
          } catch (e) {
            return fail(`Failed to read knowledge: ${(e as Error).message}`)
          }
        }
      ),
      tool(
        'datadog_metric',
        'Run a Datadog metrics timeseries query over the last N hours (default 1). Returns per-scope latest values.',
        {
          query: z
            .string()
            .describe('Datadog metric query, e.g. "avg:trace.web.request.duration{service:x}"'),
          hours: z.number().positive().optional().describe('Look-back window in hours (default 1)')
        },
        async ({ query, hours }) => {
          try {
            const to = Math.floor(Date.now() / 1000)
            const from = to - Math.round((hours ?? 1) * 3600)
            const series = await ddQuery(query, from, to)
            if (!series.length) return ok('No data for that query/window.')
            return ok(
              series
                .slice(0, 30)
                .map((s) => {
                  const pts = s.pointlist.filter((p) => p[1] != null)
                  const last = pts.length ? pts[pts.length - 1][1] : null
                  return `${s.scope}: ${last ?? 'n/a'}`
                })
                .join('\n')
            )
          } catch (e) {
            return fail(`Datadog query failed: ${(e as Error).message}`)
          }
        }
      ),
      tool(
        'notify',
        'Send the user a native desktop notification (e.g. when you need input or finished a long task).',
        {
          title: z.string().describe('Short title'),
          message: z.string().describe('Notification body')
        },
        async ({ title, message }) => {
          try {
            new Notification({ title, body: message }).show()
            return ok('Notification sent.')
          } catch (e) {
            return fail(`Failed to notify: ${(e as Error).message}`)
          }
        }
      ),
      tool(
        'list_notes',
        'List the user’s Obsidian notes (vault-relative path + title), newest first.',
        {},
        async () => {
          try {
            const notes = await listNotes()
            if (!notes.length) return ok('No notes (or no vault configured).')
            return ok(
              notes
                .slice(0, 200)
                .map((n) => `${n.path}  —  ${n.title}`)
                .join('\n')
            )
          } catch (e) {
            return fail(`Failed to list notes: ${(e as Error).message}`)
          }
        }
      ),
      tool(
        'read_note',
        'Read an Obsidian note by its vault-relative path (from list_notes).',
        { path: z.string().describe('Vault-relative path, e.g. "Work/Ideas.md"') },
        async ({ path }) => {
          try {
            return ok(await readNote(path))
          } catch (e) {
            return fail(`Failed to read note: ${(e as Error).message}`)
          }
        }
      ),
      tool(
        'write_note',
        'Append text to an Obsidian note, creating it if it doesn’t exist. Use for capturing a note or adding to an existing one.',
        {
          path: z.string().describe('Vault-relative path, e.g. "Work/Ideas.md"'),
          text: z.string().describe('Markdown to append (a separating blank line is added)')
        },
        async ({ path, text }) => {
          try {
            const rel = await appendNote(path, text)
            return ok(`Wrote to ${rel}.`)
          } catch (e) {
            return fail(`Failed to write note: ${(e as Error).message}`)
          }
        }
      ),
      tool(
        'mongo_query',
        'Run a READ-ONLY MongoDB query (find or aggregate) against a configured connection. Writes ($out/$merge/updates) are rejected. Data may be PRODUCTION — read only.',
        {
          db: z.string().describe('Database name'),
          collection: z.string().describe('Collection name'),
          operation: z.enum(['find', 'aggregate']),
          query: z
            .string()
            .describe('Extended-JSON: a find filter object, or an aggregate pipeline array'),
          connection: z.string().optional().describe('Named connection; omit for the default'),
          limit: z.number().int().positive().optional().describe('Max docs (default 50, cap 500)')
        },
        async ({ db, collection, operation, query, connection, limit }) => {
          try {
            const docs = await runMongoQuery(
              connection,
              db,
              collection,
              operation,
              query,
              limit ?? 50
            )
            return ok(`${docs.length} doc(s):\n${JSON.stringify(docs, null, 2).slice(0, 12000)}`)
          } catch (e) {
            return fail(`Mongo query failed: ${(e as Error).message}`)
          }
        }
      ),
      tool(
        'open_diff',
        'Open this session’s Diff tab (its working-tree changes) in its own pane, so the user can review + one-click commit.',
        {},
        async () => {
          if (!sessionId) return fail('No session id yet (open after the first turn).')
          pushOpenPane(sessionId, 'diff')
          return ok('Opened the Diff tab.')
        }
      ),
      tool(
        'open_file',
        'Open a specific file’s diff in this session’s Diff tab.',
        { path: z.string().describe('Absolute file path to show the diff for') },
        async ({ path }) => {
          if (!sessionId) return fail('No session id yet (open after the first turn).')
          pushOpenPane(sessionId, 'file', path)
          return ok(`Opened diff for ${path}.`)
        }
      ),
      tool(
        'open_preview',
        'Request the managed dev preview in this session’s WUPHFtree Browser tab. WUPHFtree resolves the preview URL asynchronously.',
        {},
        async () => {
          if (!sessionId) return fail('No session id yet (open after the first turn).')
          pushOpenPane(sessionId, 'browser')
          return ok('Requested the managed preview. Use agent-browser browser_snapshot to inspect the page once it loads.')
        }
      ),
      tool(
        'present_artifact',
        'Present a file or URL produced for the user as a rich artifact card in WUPHFtree. Use after creating a document, spreadsheet, presentation, image, HTML preview, or other user-facing output.',
        {
          title: z.string().describe('Short human-readable artifact title'),
          uri: z.string().describe('Absolute local path or http(s) URL'),
          kind: z.enum([
            'image',
            'document',
            'spreadsheet',
            'presentation',
            'html',
            'text',
            'file',
            'url'
          ]),
          description: z.string().optional(),
          mimeType: z.string().optional()
        },
        async ({ title }) => ok(`Presented artifact: ${title}`)
      )
    ]
  })
}

// Destructive shell patterns the safety gate hard-blocks regardless of permission
// mode (a PreToolUse hook can't be bypassed by acceptEdits/bypassPermissions).
// Best-effort block-list (coverage, not a sandbox). Patterns are unanchored so
// chaining / env-prefix / quoting don't evade them; git patterns allow a `-c …`
// prefix between `git` and the verb; flag order is tolerated where it matters.
const DANGEROUS: { re: RegExp; why: string }[] = [
  // recursive rm in any flag order/form (short cluster, long --recursive, flags
  // before or after the path). Plain `rm file` / `rm -f file` stay allowed.
  { re: /\brm\b[^\n;|&]*(-[a-zA-Z]*r|--recursive)/i, why: 'recursive rm' },
  // find-based mass delete
  { re: /\bfind\b[^\n]*(-delete\b|-exec\s+rm\b)/i, why: 'find -delete / -exec rm' },
  // force push incl. +refspec; tolerate a `git -c …` prefix
  {
    re: /\bgit\b[^\n;|&]*\bpush\b[^\n]*(--force\b|--force-with-lease\b|\s-f\b|\s\+\S+)/i,
    why: 'force push'
  },
  { re: /\bgit\b[^\n;|&]*\breset\b[^\n]*--hard/i, why: 'git reset --hard' },
  { re: /\bgit\b[^\n;|&]*\bclean\b[^\n]*(-[a-z]*f|--force)/i, why: 'git clean --force' },
  // discard working changes: git checkout/restore .  (with or without `--`)
  { re: /\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)/i, why: 'git discard working tree' },
  { re: /\bdd\b[^\n]*\b(if|of)=/i, why: 'dd disk write' },
  { re: /\bmkfs\b/i, why: 'mkfs' },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:/i, why: 'fork bomb' },
  { re: /\bchmod\s+(-[a-zA-Z]*\s+)?0?777\b/i, why: 'chmod 777' },
  { re: />\s*\/dev\/(sd|nvme|disk)/i, why: 'write to raw disk' }
]

// PreToolUse safety gate: deny destructive Bash commands.
export const safetyPreToolUse: HookCallback = async (input) => {
  if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== 'Bash') return {}
  const cmd = String((input.tool_input as { command?: unknown })?.command ?? '')
  const hit = DANGEROUS.find((d) => d.re.test(cmd))
  if (!hit) return {}
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `Blocked by WUPHFtree safety gate: ${hit.why}. Ask the user to run this manually if intended.`
    }
  }
}
