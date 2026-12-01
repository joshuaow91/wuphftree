import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import test from 'node:test'

const root = fileURLToPath(new URL('../', import.meta.url))

test('public copy excludes private company metadata and isolates application data', () => {
  const forbidden = [
    ['blink', '-ai'].join(''),
    ['blink', 'ai.com'].join(''),
    ['blink', '_server'].join(''),
    ['/Users/', 'joshuaow/'].join(''),
    ['workflow', '-harness'].join('')
  ]
  function inspect(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (['.git', 'node_modules', 'out', 'dist'].includes(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) inspect(path)
      else if (entry.isFile()) {
        const text = readFileSync(path).toString('utf8')
        for (const value of forbidden) assert.ok(!text.includes(value), `${path}: ${value}`)
      }
    }
  }
  inspect(root)
  const main = readFileSync(join(root, 'electron/main/index.ts'), 'utf8')
  assert.ok(main.includes("app.setName('WUPHFtree')"))
  assert.ok(main.includes("app.setPath('userData', join(app.getPath('appData'), 'wuphftree'))"))
  assert.ok(main.includes('inheritLoginPath()'))
  assert.ok(!existsSync(join(root, 'build/icon.png')))
  assert.ok(!main.includes('setDockIcon'))
  const seed = readFileSync(join(root, 'electron/main/knowledge/seed.ts'), 'utf8')
  assert.match(seed, /KNOWLEDGE_SEED:.*= \[\]/)
})
