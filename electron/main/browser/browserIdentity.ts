const AUTH_HOST_PATTERNS = ['%localhost%', '%workos%', '%authkit%', '%example%']

export function cookieImportWhereClause(currentUrl?: string): string {
  const conditions = AUTH_HOST_PATTERNS.map((pattern) => `host_key LIKE '${pattern}'`)
  if (currentUrl) {
    try {
      const hostname = new URL(currentUrl).hostname.toLowerCase()
      if (hostname) {
        // Chromium cookie domains are either the exact host or a dot-prefixed
        // parent domain. This includes both without guessing the public suffix.
        conditions.push(
          `'${hostname}' = ltrim(lower(host_key), '.')`,
          `'${hostname}' LIKE '%.' || ltrim(lower(host_key), '.')`
        )
      }
    } catch {
      // Keep the known authentication domains when the current page has no URL.
    }
  }
  return conditions.join(' OR ')
}

export function chromeUserAgent(chromeVersion: string): string {
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`
}

export function cookieUrlScheme(hostKey: string, secure: boolean): 'http' | 'https' {
  const hostname = hostKey.replace(/^\./, '').toLowerCase()
  const isLocalhost = hostname === 'localhost' || hostname.endsWith('.localhost')
  return secure && !isLocalhost ? 'https' : 'http'
}
