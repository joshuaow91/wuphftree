import { readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'

// The user's own MCP servers live in ~/.claude.json (the "User MCPs" the claude CLI
// lists) — NOT in ~/.claude/settings.json. The Agent SDK's `settingSources` only reads
// the settings.json family, so chat sessions never see them; and passing `mcpServers`
// to query() REPLACES rather than merges, so a session that only passes WUPHFtree's own
// server ends up with just that one. We read ~/.claude.json ourselves and merge the
// user-scoped servers (plus any scoped to this cwd) so chat reaches parity with the
// terminal, which loads the same file.
//
// The entries are already in the SDK's shape: stdio {command,args,env}, http/sse
// {type,url,headers}. http servers that use OAuth (e.g. datadog) still surface as
// "needs authentication" — the SDK cannot reuse the CLI's stored token — exactly as
// they do in the CLI. Never throws: a missing or malformed file yields no servers.
interface ClaudeJson {
  mcpServers?: Record<string, McpServerConfig>
  projects?: Record<string, { mcpServers?: Record<string, McpServerConfig> }>
}

export function loadUserMcpServers(cwd: string): Record<string, McpServerConfig> {
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), '.claude.json'), 'utf8')) as ClaudeJson
    const merged: Record<string, McpServerConfig> = {
      ...(cfg.mcpServers ?? {}),
      // Project-scoped servers for this working directory override user-scoped ones.
      ...(cfg.projects?.[cwd]?.mcpServers ?? {})
    }
    // Keep only entries that look like a real server config, so a stray/disabled key
    // can't hand the SDK something it will choke on.
    for (const [name, s] of Object.entries(merged)) {
      const ok = s && typeof s === 'object' && ('command' in s || 'url' in s || 'type' in s)
      if (!ok) delete merged[name]
    }
    return merged
  } catch {
    return {}
  }
}
