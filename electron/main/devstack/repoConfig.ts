import { existsSync, readFileSync, readdirSync } from 'fs'
import { basename, join } from 'path'
import type { DevService } from '@shared/types'
import { codeRoot } from '../git/WorktreeService'

interface WuphftreeConfig {
  version: number
  service?: {
    port: number
    browserUrl?: string
    env?: Record<string, string>
  }
  commands: DevService['commands']
  preview?: DevService['preview']
}

const CONFIG = join('.wuphftree', 'config.json')

export function readRepoService(repoPath: string): DevService | undefined {
  const path = join(repoPath, CONFIG)
  if (!existsSync(path)) return undefined
  let value: WuphftreeConfig
  try {
    value = JSON.parse(readFileSync(path, 'utf8')) as WuphftreeConfig
  } catch (error) {
    throw new Error(`Invalid ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (value.version !== 1) throw new Error(`${path}: unsupported version ${String(value.version)}`)
  if (!value.commands?.dev?.trim()) throw new Error(`${path}: commands.dev is required`)
  if (!Number.isInteger(value.service?.port) || (value.service?.port ?? 0) < 1)
    throw new Error(`${path}: service.port must be a positive integer`)
  return {
    repo: basename(repoPath),
    command: value.commands.dev.trim(),
    port: value.service!.port,
    browserUrl: value.service?.browserUrl,
    env: value.service?.env,
    commands: value.commands,
    preview: value.preview
  }
}

export function configuredRepoServices(): DevService[] {
  let names: string[] = []
  try {
    names = readdirSync(codeRoot())
  } catch {
    return []
  }
  const found: DevService[] = []
  for (const name of names) {
    try {
      const service = readRepoService(join(codeRoot(), name))
      if (service) found.push(service)
    } catch (error) {
      console.error(`[wuphftree config] ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return found
}

function envFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {}
  const values: Record<string, string> = {}
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) continue
    values[line.slice(0, eq).trim()] = line
      .slice(eq + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2')
  }
  return values
}

export function previewSuffix(service: DevService, cwd: string, mode: 'dev' | 'prod'): string {
  const preview = service.preview
  if (!preview) return ''
  const vars = {
    ...envFile(join(cwd, '.env')),
    ...envFile(join(cwd, mode === 'prod' ? '.env.production' : '.env.development')),
    ...service.env,
    ...process.env
  }
  const params = new URLSearchParams()
  for (const [key, template] of Object.entries(preview.query ?? {})) {
    const value = template.replace(
      /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (_, name: string) => vars[name] ?? ''
    )
    if (value) params.set(key, value)
  }
  const path = preview.path?.startsWith('/') ? preview.path : `/${preview.path ?? ''}`
  const query = params.toString()
  return `${path === '/' ? '' : path}${query ? `?${query}` : ''}`
}
