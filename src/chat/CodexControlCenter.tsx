import { useEffect, useState } from 'react'
import {
  Activity,
  ChevronRight,
  CircleGauge,
  Flag,
  Plug,
  Radio,
  RotateCcw,
  Search,
  TerminalSquare,
  X
} from 'lucide-react'
import { StructuredValue } from './StructuredValue'

type Tab = 'thread' | 'integrations' | 'runtime' | 'remote'

const pretty = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export function CodexControlCenter({
  chatId,
  threadId,
  cwd,
  onClose,
  onDraft
}: {
  chatId: string
  threadId: string
  cwd: string
  onClose: () => void
  onDraft: (text: string) => void
}): JSX.Element {
  const [tab, setTab] = useState<Tab>('thread')
  const [goal, setGoal] = useState('')
  const [query, setQuery] = useState('')
  const [beforeTurnId, setBeforeTurnId] = useState('')
  const [sectionName, setSectionName] = useState('')
  const [sectionId, setSectionId] = useState('')
  const [plugin, setPlugin] = useState('')
  const [mcp, setMcp] = useState('')
  const [mcpTool, setMcpTool] = useState('')
  const [mcpPayload, setMcpPayload] = useState('{}')
  const [mcpResource, setMcpResource] = useState('')
  const [shellCommand, setShellCommand] = useState('')
  const [processId, setProcessId] = useState('')
  const [marketplace, setMarketplace] = useState('')
  const [environmentId, setEnvironmentId] = useState('')
  const [environmentUrl, setEnvironmentUrl] = useState('')
  const [remoteClientId, setRemoteClientId] = useState('')
  const [output, setOutput] = useState<unknown>(null)
  const [permissionProfiles, setPermissionProfiles] = useState<
    Array<{ id: string; name?: string; description?: string }>
  >([])
  const [busy, setBusy] = useState(false)

  const call = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    setBusy(true)
    try {
      const value = await window.api.chat.codexRequest(method, { ...params, chatId })
      setOutput(value)
      return value
    } catch (error) {
      setOutput({ error: error instanceof Error ? error.message : String(error) })
      return undefined
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const tabs: { id: Tab; label: string; icon: typeof Flag }[] = [
    { id: 'thread', label: 'Thread', icon: Flag },
    { id: 'integrations', label: 'Tools', icon: Plug },
    { id: 'runtime', label: 'Runtime', icon: CircleGauge },
    { id: 'remote', label: 'Remote', icon: Radio }
  ]

  return (
    <section className="codex-center codex-control-dock" aria-label="Codex controls">
      <header>
        <div>
          <Activity size={17} />
          <strong>Codex controls</strong>
        </div>
        <button onClick={onClose} aria-label="Close">
          <X size={17} />
        </button>
      </header>
      <nav aria-label="Codex control sections" role="tablist">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            autoFocus={id === 'thread'}
            className={tab === id ? 'on' : ''}
            role="tab"
            aria-selected={tab === id}
            onClick={() => {
              setTab(id)
              setOutput(null)
            }}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </nav>
      <div className="codex-center-body">
        {tab === 'thread' && (
          <>
            <h3>Goal</h3>
            <div className="codex-center-inline">
              <input
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="What should this thread keep pursuing?"
              />
              <button
                disabled={!goal.trim() || busy}
                onClick={() =>
                  void call('thread/goal/set', {
                    threadId,
                    objective: goal.trim(),
                    status: 'active'
                  })
                }
              >
                Set
              </button>
            </div>
            <div className="codex-center-actions">
              <button onClick={() => void call('thread/goal/get', { threadId })}>View goal</button>
              <button onClick={() => void call('thread/goal/clear', { threadId })}>
                Clear goal
              </button>
            </div>
            <h3>Find in this thread</h3>
            <div className="codex-center-inline">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search messages and activity"
              />
              <button
                disabled={!query.trim() || busy}
                onClick={() =>
                  void call('thread/searchOccurrences', {
                    threadId,
                    searchTerm: query.trim(),
                    limit: 50
                  })
                }
              >
                <Search size={15} />
                Find
              </button>
            </div>
            <h3>History</h3>
            <div className="codex-center-list">
              <button onClick={() => void call('threadSection/list', {})}>
                <Flag size={16} />
                <span>
                  <b>Codex sections</b>
                  <small>Inspect native thread organization from other clients</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button
                onClick={() =>
                  void call('thread/items/list', { threadId, limit: 100, sortDirection: 'desc' })
                }
              >
                <RotateCcw size={16} />
                <span>
                  <b>Inspect turn history</b>
                  <small>Find the exact turn boundary before changing history</small>
                </span>
                <ChevronRight size={15} />
              </button>
            </div>
            <div className="codex-center-inline codex-center-history">
              <input
                value={beforeTurnId}
                onChange={(event) => setBeforeTurnId(event.target.value)}
                placeholder="Turn ID to remove, including everything after it"
              />
              <button
                disabled={!beforeTurnId.trim() || busy}
                onClick={() =>
                  void call('thread/revert', {
                    threadId,
                    beforeTurnId: beforeTurnId.trim()
                  })
                }
              >
                Revert history
              </button>
            </div>
            <h3>Section</h3>
            <div className="codex-center-inline">
              <input
                value={sectionName}
                onChange={(event) => setSectionName(event.target.value)}
                placeholder="Section name"
              />
              <button
                disabled={!sectionName.trim() || busy}
                onClick={() => void call('threadSection/create', { name: sectionName.trim() })}
              >
                Create
              </button>
            </div>
            <div className="codex-center-inline codex-center-history">
              <input
                value={sectionId}
                onChange={(event) => setSectionId(event.target.value)}
                placeholder="Section ID"
              />
              <button
                disabled={!sectionId.trim() || busy}
                onClick={() =>
                  void call('thread/section/move', {
                    threadId,
                    sectionId: sectionId.trim()
                  })
                }
              >
                Move thread
              </button>
              <button
                disabled={!sectionId.trim() || busy}
                onClick={() => void call('threadSection/delete', { sectionId: sectionId.trim() })}
              >
                Delete
              </button>
            </div>
          </>
        )}
        {tab === 'integrations' && (
          <>
            <h3>Find or install a plugin</h3>
            <div className="codex-center-inline">
              <input
                value={plugin}
                onChange={(event) => setPlugin(event.target.value)}
                placeholder="Plugin name"
              />
              <button
                disabled={!plugin.trim() || busy}
                onClick={() =>
                  void call('plugin/search', {
                    searchTerm: plugin.trim(),
                    cwds: [cwd],
                    limit: 30
                  })
                }
              >
                Search
              </button>
              <button
                disabled={!plugin.trim() || busy}
                onClick={() =>
                  void call('plugin/install', {
                    pluginName: plugin.trim(),
                    installAttemptId: crypto.randomUUID()
                  })
                }
              >
                Install
              </button>
              <button
                disabled={!plugin.trim() || busy}
                onClick={() => void call('plugin/uninstall', { pluginId: plugin.trim() })}
              >
                Remove
              </button>
            </div>
            <h3>Installed and available</h3>
            <div className="codex-center-list">
              <button onClick={() => void call('plugin/installed', {})}>
                <Plug size={16} />
                <span>
                  <b>Plugins</b>
                  <small>Installed bundles and updates</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('plugin/share/list', {})}>
                <Plug size={16} />
                <span>
                  <b>Shared plugins</b>
                  <small>Team plugin workspaces and targets</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('skills/list', { cwds: [cwd], forceReload: true })}>
                <Flag size={16} />
                <span>
                  <b>Skills</b>
                  <small>Enabled skills and dependency status</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('hooks/list', { cwds: [cwd] })}>
                <Flag size={16} />
                <span>
                  <b>Hooks</b>
                  <small>Project and user hook configuration</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('app/installed', {})}>
                <Plug size={16} />
                <span>
                  <b>Apps</b>
                  <small>Installed app tools and connections</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('mcpServerStatus/list', {})}>
                <Activity size={16} />
                <span>
                  <b>MCP servers</b>
                  <small>Startup, auth, and connection health</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('config/mcpServer/reload', {})}>
                <RotateCcw size={16} />
                <span>
                  <b>Reload MCP</b>
                  <small>Restart configured servers</small>
                </span>
                <ChevronRight size={15} />
              </button>
            </div>
            <h3>Reconnect an MCP server</h3>
            <div className="codex-center-inline">
              <input
                value={mcp}
                onChange={(event) => setMcp(event.target.value)}
                placeholder="Server name"
              />
              <button
                disabled={!mcp.trim() || busy}
                onClick={() => void call('mcpServer/oauth/login', { name: mcp.trim(), threadId })}
              >
                Authenticate
              </button>
            </div>
            <div className="codex-center-inline codex-center-history">
              <input
                value={mcpResource}
                onChange={(event) => setMcpResource(event.target.value)}
                placeholder="Resource URI"
              />
              <button
                disabled={!mcp.trim() || !mcpResource.trim() || busy}
                onClick={() =>
                  void call('mcpServer/resource/read', {
                    server: mcp.trim(),
                    uri: mcpResource.trim()
                  })
                }
              >
                Read resource
              </button>
            </div>
            <div className="codex-center-inline codex-center-history">
              <input
                value={mcpTool}
                onChange={(event) => setMcpTool(event.target.value)}
                placeholder="Tool name"
              />
              <input
                value={mcpPayload}
                onChange={(event) => setMcpPayload(event.target.value)}
                placeholder="JSON arguments"
              />
              <button
                disabled={!mcp.trim() || !mcpTool.trim() || busy}
                onClick={() => {
                  try {
                    void call('mcpServer/tool/call', {
                      server: mcp.trim(),
                      tool: mcpTool.trim(),
                      arguments: JSON.parse(mcpPayload || '{}')
                    })
                  } catch {
                    setOutput({ error: 'Tool arguments must be valid JSON.' })
                  }
                }}
              >
                Call tool
              </button>
            </div>
            <h3>Marketplace</h3>
            <div className="codex-center-inline">
              <input
                value={marketplace}
                onChange={(event) => setMarketplace(event.target.value)}
                placeholder="Marketplace URL or installed name"
              />
              <button
                disabled={!marketplace.trim() || busy}
                onClick={() => void call('marketplace/add', { source: marketplace.trim() })}
              >
                Add
              </button>
              <button
                disabled={!marketplace.trim() || busy}
                onClick={() =>
                  void call('marketplace/upgrade', { marketplaceName: marketplace.trim() })
                }
              >
                Update
              </button>
              <button
                disabled={!marketplace.trim() || busy}
                onClick={() =>
                  void call('marketplace/remove', { marketplaceName: marketplace.trim() })
                }
              >
                Remove
              </button>
            </div>
          </>
        )}
        {tab === 'runtime' && (
          <>
            <h3>Response style</h3>
            <div className="codex-center-actions">
              {['friendly', 'pragmatic', 'none'].map((personality) => (
                <button
                  key={personality}
                  onClick={() =>
                    void call('thread/settings/update', {
                      threadId,
                      personality: personality === 'none' ? null : personality
                    })
                  }
                >
                  {personality[0].toUpperCase() + personality.slice(1)}
                </button>
              ))}
            </div>
            <h3>Reasoning summary</h3>
            <div className="codex-center-actions">
              {[
                ['auto', 'Auto'],
                ['concise', 'Concise'],
                ['detailed', 'Detailed'],
                ['none', 'Hidden']
              ].map(([summary, label]) => (
                <button
                  key={summary}
                  onClick={() =>
                    void call('thread/settings/update', {
                      threadId,
                      summary
                    })
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <h3>Thread shell command</h3>
            <p className="codex-center-warning">
              Runs unsandboxed in the thread shell. Review the command before starting it.
            </p>
            <div className="codex-center-inline">
              <input
                value={shellCommand}
                onChange={(event) => setShellCommand(event.target.value)}
                placeholder="Command"
              />
              <button
                disabled={!shellCommand.trim() || busy}
                onClick={() =>
                  void call('thread/shellCommand', {
                    threadId,
                    command: shellCommand.trim()
                  })
                }
              >
                Run
              </button>
            </div>
            <div className="codex-center-list">
              <button
                onClick={() =>
                  void call('account/login/start', {
                    type: 'chatgpt',
                    codexStreamlinedLogin: true,
                    useHostedLoginSuccessPage: true
                  })
                }
              >
                <Plug size={16} />
                <span>
                  <b>Reconnect ChatGPT</b>
                  <small>Start the native Codex sign-in recovery flow</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('account/read', { refreshToken: true })}>
                <RotateCcw size={16} />
                <span>
                  <b>Refresh account</b>
                  <small>Refresh authentication and account state</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('account/workspaceMessages/read', {})}>
                <Activity size={16} />
                <span>
                  <b>Workspace messages</b>
                  <small>Organization and account notices</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('account/rateLimits/read')}>
                <CircleGauge size={16} />
                <span>
                  <b>Usage and rate limits</b>
                  <small>Current windows and reset credits</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('account/usage/read', {})}>
                <CircleGauge size={16} />
                <span>
                  <b>Account usage</b>
                  <small>Token usage and credit consumption</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('modelProvider/capabilities/read', {})}>
                <CircleGauge size={16} />
                <span>
                  <b>Provider capabilities</b>
                  <small>Supported modalities and model features</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button
                onClick={() =>
                  void call('permissionProfile/list', { cwd }).then((value) => {
                    const data = (value as { data?: unknown[] } | undefined)?.data
                    if (!Array.isArray(data)) return
                    setPermissionProfiles(
                      data.flatMap((profile) => {
                        if (!profile || typeof profile !== 'object') return []
                        const item = profile as Record<string, unknown>
                        if (typeof item.id !== 'string') return []
                        return [
                          {
                            id: item.id,
                            name: typeof item.name === 'string' ? item.name : undefined,
                            description:
                              typeof item.description === 'string' ? item.description : undefined
                          }
                        ]
                      })
                    )
                  })
                }
              >
                <Flag size={16} />
                <span>
                  <b>Permission profiles</b>
                  <small>Named sandbox and approval policies</small>
                </span>
                <ChevronRight size={15} />
              </button>
              {permissionProfiles.map((profile) => (
                <button
                  key={profile.id}
                  onClick={() =>
                    void call('thread/settings/update', {
                      threadId,
                      permissions: profile.id
                    })
                  }
                >
                  <Flag size={16} />
                  <span>
                    <b>{profile.name || profile.id}</b>
                    <small>{profile.description || 'Use this named permission profile'}</small>
                  </span>
                  <ChevronRight size={15} />
                </button>
              ))}
              <button onClick={() => void call('thread/backgroundTerminals/list', { threadId })}>
                <TerminalSquare size={16} />
                <span>
                  <b>Background terminals</b>
                  <small>Processes owned by this thread</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('thread/backgroundTerminals/clean', { threadId })}>
                <RotateCcw size={16} />
                <span>
                  <b>Clean finished terminals</b>
                  <small>Remove completed background processes</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('server/diagnostics', {})}>
                <Activity size={16} />
                <span>
                  <b>Diagnostics</b>
                  <small>App Server processes, gauges, and warnings</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('experimentalFeature/list', {})}>
                <Flag size={16} />
                <span>
                  <b>Experimental features</b>
                  <small>Available feature flags and stages</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('configRequirements/read')}>
                <Flag size={16} />
                <span>
                  <b>Configuration requirements</b>
                  <small>Missing or organization-required settings</small>
                </span>
                <ChevronRight size={15} />
              </button>
            </div>
            <div className="codex-center-inline codex-center-history">
              <input
                value={processId}
                onChange={(event) => setProcessId(event.target.value)}
                placeholder="Background process ID"
              />
              <button
                disabled={!processId.trim() || busy}
                onClick={() =>
                  void call('thread/backgroundTerminals/terminate', {
                    threadId,
                    processId: processId.trim()
                  })
                }
              >
                Terminate
              </button>
            </div>
          </>
        )}
        {tab === 'remote' && (
          <>
            <div className="codex-center-actions">
              <button onClick={() => void call('remoteControl/enable', {})}>
                Enable remote control
              </button>
              <button onClick={() => void call('remoteControl/disable', {})}>Disable</button>
            </div>
            <div className="codex-center-inline codex-center-history">
              <input
                value={remoteClientId}
                onChange={(event) => setRemoteClientId(event.target.value)}
                placeholder="Remote client ID"
              />
              <button
                disabled={!environmentId.trim() || !remoteClientId.trim() || busy}
                onClick={() =>
                  void call('remoteControl/client/revoke', {
                    environmentId: environmentId.trim(),
                    clientId: remoteClientId.trim()
                  })
                }
              >
                Revoke client
              </button>
            </div>
            <div className="codex-center-list">
              <button onClick={() => void call('remoteControl/status/read')}>
                <Radio size={16} />
                <span>
                  <b>Remote-control status</b>
                  <small>Connection and availability</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('remoteControl/pairing/start', {})}>
                <Radio size={16} />
                <span>
                  <b>Pair a client</b>
                  <small>Create a new pairing code</small>
                </span>
                <ChevronRight size={15} />
              </button>
              <button onClick={() => void call('remoteControl/client/list', { limit: 100 })}>
                <Radio size={16} />
                <span>
                  <b>Connected clients</b>
                  <small>Review and revoke remote clients</small>
                </span>
                <ChevronRight size={15} />
              </button>
            </div>
            <h3>Remote environment</h3>
            <div className="codex-center-inline">
              <input
                value={environmentId}
                onChange={(event) => setEnvironmentId(event.target.value)}
                placeholder="Environment ID"
              />
              <input
                value={environmentUrl}
                onChange={(event) => setEnvironmentUrl(event.target.value)}
                placeholder="Execution server WebSocket URL"
              />
            </div>
            <div className="codex-center-actions">
              <button
                disabled={!environmentId.trim() || !environmentUrl.trim() || busy}
                onClick={() =>
                  void call('environment/add', {
                    environmentId: environmentId.trim(),
                    execServerUrl: environmentUrl.trim()
                  })
                }
              >
                Connect
              </button>
              <button
                disabled={!environmentId.trim() || busy}
                onClick={() =>
                  void call('environment/status', { environmentId: environmentId.trim() })
                }
              >
                Status
              </button>
              <button
                disabled={!environmentId.trim() || busy}
                onClick={() =>
                  void call('environment/info', { environmentId: environmentId.trim() })
                }
              >
                Info
              </button>
            </div>
          </>
        )}
        {output != null && (
          <div className="codex-center-result">
            <div>
              <span>Result</span>
              <button
                onClick={() => {
                  window.api.system.writeClipboard(pretty(output)).catch(() => {})
                }}
              >
                Copy
              </button>
            </div>
            <StructuredValue value={output} />
            <button
              className="codex-center-draft"
              onClick={() => {
                onDraft(`Use this Codex capability result:\n\n${pretty(output)}`)
                onClose()
              }}
            >
              Send to composer
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
