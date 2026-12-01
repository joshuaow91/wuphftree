import { useState } from 'react'
import { AppWindow, Server, Sparkles, X } from 'lucide-react'
import type { McpServerBrief } from '@shared/types'

// Maps the SDK's status string to a severity tone for the dot.
function tone(status: string): 'ok' | 'err' | 'warn' | 'off' {
  const s = status.toLowerCase()
  if (s === 'connected') return 'ok'
  if (s === 'failed' || s === 'error') return 'err'
  if (s === 'disabled') return 'off'
  return 'warn' // needs-auth | pending | anything unknown
}

// MCP server status, surfaced by the client "/mcp" command. Read-only — the
// connection state as of the session's init message.
export function McpStatus({
  servers,
  skills,
  apps,
  onClose
}: {
  servers: McpServerBrief[]
  skills?: { name: string; description: string; path: string; enabled: boolean }[]
  apps?: { id: string; name: string; enabled: boolean; callable: boolean }[]
  onClose: () => void
}) {
  const [loginMessage, setLoginMessage] = useState('')
  return (
    <div className="mcp-wrap">
      <div className="mcp">
        <div className="mcp-head">
          <Server size={13} />
          <span className="mcp-title">MCP servers</span>
          <span className="mcp-count">{servers.length}</span>
          <button type="button" className="mcp-close" title="Close" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
        {servers.length === 0 ? (
          <div className="mcp-empty">No MCP servers configured for this session.</div>
        ) : (
          <ul className="mcp-list">
            {servers.map((s) => (
              <li key={s.name} className={`mcp-item is-${tone(s.status)}`}>
                <span className="mcp-dot" aria-hidden />
                <span className="mcp-name">{s.name}</span>
                <span className="mcp-status">{s.status}</span>
                {s.status === 'needs-auth' && (
                  <button
                    type="button"
                    className="tbtn"
                    onClick={async () => {
                      setLoginMessage(`Opening ${s.name} sign-in…`)
                      const result = await window.api.agent.loginMcp(s.name)
                      setLoginMessage(result.message)
                    }}
                  >
                    Sign in
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {loginMessage && <div className="mcp-empty">{loginMessage}</div>}
        {skills && (
          <>
            <div className="mcp-head">
              <Sparkles size={13} />
              <span className="mcp-title">Skills</span>
              <span className="mcp-count">{skills.length}</span>
            </div>
            {skills.length === 0 ? (
              <div className="mcp-empty">No Codex skills found for this workspace.</div>
            ) : (
              <ul className="mcp-list">
                {skills.map((skill) => (
                  <li key={skill.path} className={`mcp-item is-${skill.enabled ? 'ok' : 'off'}`}>
                    <span className="mcp-dot" aria-hidden />
                    <span className="mcp-name" title={skill.description}>
                      {skill.name}
                    </span>
                    <span className="mcp-status">{skill.enabled ? 'enabled' : 'disabled'}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {apps && (
          <>
            <div className="mcp-head">
              <AppWindow size={13} />
              <span className="mcp-title">Apps</span>
              <span className="mcp-count">{apps.length}</span>
            </div>
            {apps.length === 0 ? (
              <div className="mcp-empty">No Codex apps installed.</div>
            ) : (
              <ul className="mcp-list">
                {apps.map((app) => (
                  <li
                    key={app.id}
                    className={`mcp-item is-${app.callable ? 'ok' : app.enabled ? 'warn' : 'off'}`}
                  >
                    <span className="mcp-dot" aria-hidden />
                    <span className="mcp-name">{app.name}</span>
                    <span className="mcp-status">
                      {app.callable ? 'callable' : app.enabled ? 'unavailable' : 'disabled'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  )
}
