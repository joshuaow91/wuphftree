import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chromeUserAgent,
  cookieImportWhereClause,
  cookieUrlScheme
} from '../electron/main/browser/browserIdentity.ts'

test('imports cookies for the current host and its parent cookie domains', () => {
  const where = cookieImportWhereClause('https://app.example.com/account')
  assert.match(where, /'app\.example\.com' = ltrim/)
  assert.match(where, /'app\.example\.com' LIKE '%\.' \|\| ltrim/)
  assert.match(where, /host_key LIKE '%workos%'/)
})

test('ignores an invalid current URL without dropping known auth domains', () => {
  const where = cookieImportWhereClause('not a url')
  assert.doesNotMatch(where, /not a url/)
  assert.match(where, /host_key LIKE '%authkit%'/)
})

test('advertises the Chromium version bundled with Electron', () => {
  assert.equal(
    chromeUserAgent('142.0.7444.52'),
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.52 Safari/537.36'
  )
})

test('keeps localhost subdomain cookies usable over HTTP', () => {
  assert.equal(cookieUrlScheme('localhost', true), 'http')
  assert.equal(cookieUrlScheme('.wt-3.localhost', true), 'http')
  assert.equal(cookieUrlScheme('.auth.example.com', true), 'https')
  assert.equal(cookieUrlScheme('.example.com', false), 'http')
})
