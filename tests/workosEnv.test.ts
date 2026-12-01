import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyDevEnv } from '../electron/main/devstack/workosEnv.ts'

const REL = 'server/src/main/resources/application-development.properties'

function serverWith(properties: string): { cwd: string; read: () => string } {
  const cwd = mkdtempSync(join(tmpdir(), 'workos-env-'))
  mkdirSync(join(cwd, 'server/src/main/resources'), { recursive: true })
  writeFileSync(join(cwd, REL), properties)
  return { cwd, read: () => readFileSync(join(cwd, REL), 'utf8') }
}

const WORKOS = [
  '# WorkOS AuthKit DEVELOPMENT environment credentials.',
  'example.values.workosClientId=client_dev',
  'example.values.workosApiKey=sk_dev',
  'example.values.workosOrganizationId=org_dev',
]
const WORKOS_PROD = [
  '# PROD WorkOS environment credentials',
  '#example.values.workosClientId=client_prod',
  '#example.values.workosApiKey=sk_prod',
  '#example.values.workosOrganizationId=org_prod',
]

test('switches the customer MCP sign-in settings with the WorkOS environment', () => {
  const server = serverWith(
    [
      ...WORKOS,
      'example.customer-mcp.issuer=https://dev.authkit.app',
      'example.customer-mcp.client-secret=dev-secret',
      ...WORKOS_PROD,
      '#example.customer-mcp.issuer=https://auth.example.com',
      '#example.customer-mcp.client-secret=prod-secret',
    ].join('\n'),
  )

  const applied = applyDevEnv('example_server', server.cwd, { workos: 'prod' })

  const text = server.read()
  assert.match(text, /^example\.customer-mcp\.issuer=https:\/\/auth\.example\.com$/m)
  assert.match(text, /^#example\.customer-mcp\.issuer=https:\/\/dev\.authkit\.app$/m)
  assert.match(text, /^example\.customer-mcp\.client-secret=prod-secret$/m)
  assert.match(text, /^example\.values\.workosClientId=client_prod$/m)
  applied.restore?.()
})

test('launches a branch whose properties have no customer MCP settings', () => {
  const server = serverWith([...WORKOS, ...WORKOS_PROD].join('\n'))

  applyDevEnv('example_server', server.cwd, { workos: 'prod' })

  assert.match(server.read(), /^example\.values\.workosApiKey=sk_prod$/m)
  assert.doesNotMatch(server.read(), /customer-mcp/)
})
