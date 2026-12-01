import { readFileSync, writeFileSync, existsSync } from 'fs'
import { join } from 'path'

// The dev-stack can launch a repo against either WorkOS/Mongo environment
// without you hand-editing committed config. The credentials aren't hardcoded
// here — the repo's own files already carry both a DEV block and a PROD block
// (one commented). At launch we flip which is active by editing the file IN
// PLACE (the file Vite/Spring actually reads, so env precedence can't bite),
// and restore the original when the stack stops:
//
//   example_server    → server/src/main/resources/application-development.properties
//   example_dashboard → .env.local
//
// Committing the swapped file is guarded in each repo by a pre-commit hook that
// refuses a commit whose PROD credential block is left uncommented — so leaving
// a server running while an agent commits can't leak prod creds, while a legit
// edit (e.g. adding a new var, PROD still commented) still goes through.

export type WorkosEnv = 'dev' | 'prod'
export type MongoEnv = 'dev' | 'prod'
export interface DevEnvChoice {
  profile?: 'dev' | 'prod'
  workos?: WorkosEnv
  mongo?: MongoEnv
}

// Split a config file into its DEV and PROD sections by the comment headers, then
// pull a key's value from each — tolerant of whether either line is commented, so
// it's correct regardless of local edits.
function sectioned(text: string, keyRe: RegExp): { dev?: string; prod?: string } {
  let section: 'dev' | 'prod' | null = null
  const out: { dev?: string; prod?: string } = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('#')) {
      if (/\bPROD\b/i.test(line)) section = 'prod'
      else if (/DEVELOPMENT|local dev/i.test(line)) section = 'dev'
    }
    const m = keyRe.exec(line.replace(/^#\s*/, ''))
    if (m && section) out[section] = m[1].trim()
  }
  return out
}

export interface WorkosApplied {
  env: Record<string, string>
  /** Undo any file changes when the stack stops. */
  restore?: () => void
}

// A dotted/kebab property key used literally inside a RegExp.
function escapeKey(k: string): string {
  return k.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')
}

export function applyDevEnv(repo: string, cwd: string, choice: DevEnvChoice): WorkosApplied {
  const { workos, mongo } = choice
  if (repo === 'example_server') {
    // Edit application-development.properties in place — uncomment the chosen
    // environment's lines, comment the others — then restore on stop. This is the
    // file bootRun reads, so it can't miss on Spring property precedence.
    const rel = 'server/src/main/resources/application-development.properties'
    const file = join(cwd, rel)
    if (!existsSync(file)) throw new Error(`Can't find ${file} to set server credentials`)
    const original = readFileSync(file, 'utf8')
    let lines = original.split('\n')

    // For a property key with a DEV value and a PROD value (one commented), make
    // the wanted env active and comment the other. An optional key the file doesn't
    // have at all (a branch from before it existed) is left alone.
    const setKey = (key: string, which: WorkosEnv | MongoEnv, optional = false): void => {
      const vals = sectioned(original, new RegExp(`${escapeKey(key)}\\s*=\\s*(.+)`))
      const want = vals[which]
      if (!want && optional && !vals.dev && !vals.prod) return
      if (!want)
        throw new Error(`No ${which} value for ${key} in application-development.properties`)
      lines = lines.map((line) => {
        const m = new RegExp(`^\\s*#?\\s*(${escapeKey(key)})\\s*=\\s*(\\S.*)$`).exec(line)
        if (!m) return line
        return m[2].trim() === want ? `${key}=${want}` : `#${key}=${m[2].trim()}`
      })
    }

    if (workos) {
      setKey('example.values.workosClientId', workos)
      setKey('example.values.workosApiKey', workos)
      setKey('example.values.workosOrganizationId', workos)
      // Customer MCP (ChatGPT/Claude): its sign-in server, organization and token-checking app
      // differ per WorkOS environment. Its addresses (resource, widget) don't, so they aren't switched.
      for (const key of [
        'example.customer-mcp.issuer',
        'example.customer-mcp.organization-id',
        'example.customer-mcp.client-id',
        'example.customer-mcp.client-secret',
      ])
        setKey(key, workos, true)
    }
    if (mongo) setKey('example.mongo.connection-string', mongo)

    writeFileSync(file, lines.join('\n'))
    const restore = (): void => {
      try {
        writeFileSync(file, original)
      } catch {
        /* best effort */
      }
    }
    return { env: {}, restore }
  }

  if (repo === 'example_dashboard' && workos) {
    // Edit the committed .env.local exactly as you would by hand — uncomment the
    // chosen environment's client id, comment the other — then restore it on stop.
    // This is the file Vite actually reads, so it can't miss on env precedence.
    const rel = '.env.local'
    const file = join(cwd, rel)
    if (!existsSync(file)) throw new Error(`Can't find ${file} to set the WorkOS client id`)
    const original = readFileSync(file, 'utf8')
    const vals = sectioned(original, /VITE_WORKOS_CLIENT_ID\s*=\s*(.+)/)
    const wantId = vals[workos]
    if (!wantId) throw new Error(`No ${workos} VITE_WORKOS_CLIENT_ID in .env.local`)
    const lines = original.split('\n').map((line) => {
      const m = /VITE_WORKOS_CLIENT_ID\s*=\s*(\S+)/.exec(line.replace(/^#\s*/, ''))
      if (!m) return line // not a client-id line — leave untouched
      return m[1] === wantId ? `VITE_WORKOS_CLIENT_ID=${m[1]}` : `# VITE_WORKOS_CLIENT_ID=${m[1]}`
    })
    writeFileSync(file, lines.join('\n'))
    const restore = (): void => {
      try {
        writeFileSync(file, original)
      } catch {
        /* best effort */
      }
    }
    return { env: {}, restore }
  }

  return { env: {} }
}
