import { execFile } from 'child_process'
import { promisify } from 'util'
import { copyFile, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { homedir } from 'os'
import { pbkdf2Sync, createDecipheriv, createHash } from 'crypto'
import { session } from 'electron'
import { cookieImportWhereClause, cookieUrlScheme } from './browserIdentity'

const exec = promisify(execFile)

// Import auth cookies from a Chromium browser into WUPHFtree's persistent session, so a
// site whose sign-in is gated behind a bot check (Cloudflare Turnstile on WorkOS)
// can be entered by logging in once in Brave — where the check passes — then
// carrying that session into WUPHFtree's embedded browser. macOS only (Keychain +
// Chromium's v10 AES-128-CBC cookie encryption).

export type BrowserCookieSource = 'brave' | 'chrome'

const SOURCES: Record<BrowserCookieSource, { cookies: string; keychain: string }> = {
  brave: {
    cookies: 'Library/Application Support/BraveSoftware/Brave-Browser/Default/Cookies',
    keychain: 'Brave Safe Storage'
  },
  chrome: {
    cookies: 'Library/Application Support/Google/Chrome/Default/Cookies',
    keychain: 'Chrome Safe Storage'
  }
}

interface Row {
  host_key: string
  name: string
  ev: string // hex(encrypted_value)
  path: string
  is_secure: number
  is_httponly: number
  expires_utc: number
  samesite: number
}

// The AES key is PBKDF2 of the browser's Safe Storage password kept in the macOS
// Keychain (this triggers a one-time Keychain permission prompt).
async function deriveKey(keychain: string): Promise<Buffer> {
  const { stdout } = await exec('security', ['find-generic-password', '-w', '-s', keychain])
  return pbkdf2Sync(stdout.trim(), 'saltysalt', 1003, 16, 'sha1')
}

function decrypt(encHex: string, key: Buffer, hostKey: string): string | null {
  const enc = Buffer.from(encHex, 'hex')
  if (enc.subarray(0, 3).toString() !== 'v10') return null // only v10/CBC on this build
  try {
    const d = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20))
    let out = Buffer.concat([d.update(enc.subarray(3)), d.final()])
    // Recent Chromium prepends a 32-byte SHA256(host_key) to the plaintext.
    const hash = createHash('sha256').update(hostKey).digest()
    if (out.length >= 32 && out.subarray(0, 32).equals(hash)) out = out.subarray(32)
    return out.toString('utf8')
  } catch {
    return null
  }
}

export async function importBrowserSession(
  source: BrowserCookieSource,
  currentUrl?: string
): Promise<{
  set: number
  hosts: string[]
  authCookies: string[]
}> {
  const config = SOURCES[source]
  if (!config) throw new Error(`Unsupported browser cookie source: ${String(source)}`)
  const dir = await mkdtemp(join(tmpdir(), `wuphftree-${source}-`))
  const dbCopy = join(dir, 'Cookies') // copy so a running browser's lock doesn't block us
  try {
    await copyFile(join(homedir(), config.cookies), dbCopy)
    const where = cookieImportWhereClause(currentUrl)
    const sql = `SELECT host_key, name, hex(encrypted_value) AS ev, path, is_secure, is_httponly, expires_utc, samesite FROM cookies WHERE ${where};`
    const { stdout } = await exec('/usr/bin/sqlite3', ['-json', dbCopy, sql])
    const rows: Row[] = stdout.trim() ? JSON.parse(stdout) : []
    const key = await deriveKey(config.keychain)
    const sess = session.fromPartition('persist:harness')
    const hosts = new Set<string>()
    let set = 0
    for (const r of rows) {
      const value = decrypt(r.ev, key, r.host_key)
      if (value == null) continue
      const urlHost = r.host_key.replace(/^\./, '')
      // Local workspaces use subdomains such as wt-3.localhost over HTTP.
      // Marking those imported cookies Secure makes Electron reject them.
      const scheme = cookieUrlScheme(r.host_key, r.is_secure === 1)
      const https = scheme === 'https'
      const path = r.path || '/'
      let sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict' =
        r.samesite === 2
          ? 'strict'
          : r.samesite === 1
            ? 'lax'
            : r.samesite === 0
              ? 'no_restriction'
              : 'unspecified'
      // SameSite=None requires Secure; downgrade if we couldn't keep it secure.
      if (sameSite === 'no_restriction' && !https) sameSite = 'lax'
      try {
        await sess.cookies.set({
          url: `${scheme}://${urlHost}${path}`,
          name: r.name,
          value,
          domain: r.host_key.startsWith('.') ? r.host_key : undefined,
          path,
          secure: https,
          httpOnly: r.is_httponly === 1,
          expirationDate:
            r.expires_utc && r.expires_utc !== 0 ? r.expires_utc / 1e6 - 11644473600 : undefined,
          sameSite
        })
        hosts.add(r.host_key)
        set++
      } catch {
        /* __Host-/__Secure- prefixed or malformed cookies get rejected — skip. */
      }
    }
    // Read back what actually made it into WUPHFtree's session for the auth domains —
    // reveals whether the real session cookie was set or silently rejected.
    const all = await sess.cookies.get({})
    const authCookies = all
      .filter((c) => /workos|authkit|example/i.test(c.domain ?? ''))
      .map((c) => `${c.domain} ${c.name}`)
      .sort()
    return { set, hosts: [...hosts].sort(), authCookies }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
