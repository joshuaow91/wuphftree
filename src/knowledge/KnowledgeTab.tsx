import { useMemo, useState } from 'react'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'
import type { RepoKnowledge } from '@shared/types'
import { KnowledgeGraph3D } from './KnowledgeGraph3D'
import { useAsync } from '../lib/useAsync'
import { refreshMapInfo } from '../lib/launchClaude'
import { alertDialog } from '../components/Confirm'

// Tidy verbose stacks from older cards (strip parentheticals).
function cleanStack(s: string): string {
  return s.replace(/\s*\([^)]*\)/g, '').trim()
}

export function KnowledgeTab() {
  const know = useAsync(() => window.api.knowledge.get(), [])
  const graph = useMemo(() => know.data ?? [], [know.data])
  const [busy, setBusy] = useState<string | null>(null)
  const [selected, setSelected] = useState<RepoKnowledge | null>(null)
  const [howOpen, setHowOpen] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const undocumented = graph.filter((r) => r.present && !r.purpose)

  const generateOne = async (path: string): Promise<void> => {
    setBusy(path)
    try {
      await window.api.knowledge.generate(path)
      await window.api.knowledge.detectConnections()
      know.reload()
      refreshMapInfo()
    } catch (e) {
      void alertDialog(`Could not generate:\n${(e as Error).message}`)
    } finally {
      setBusy(null)
    }
  }

  const detectConnections = async (): Promise<void> => {
    setDetecting(true)
    try {
      await window.api.knowledge.detectConnections()
      know.reload()
      refreshMapInfo()
    } catch (e) {
      void alertDialog(`Could not detect connections:\n${(e as Error).message}`)
    } finally {
      setDetecting(false)
    }
  }

  return (
    <div className="kg3d">
      <KnowledgeGraph3D graph={graph} onSelect={setSelected} selected={selected} />

      <div className="kg3d-head">
        <div>
          <div className="kg3d-title">Repo knowledge</div>
          <div className="kg3d-sub">{graph.length} mapped · drag to orbit · click a node</div>
        </div>
        <button className="kg3d-help" title="How this works" onClick={() => setHowOpen((v) => !v)}>
          <Icon name="help" size={15} />
        </button>
        <button
          className="tbtn"
          onClick={detectConnections}
          disabled={detecting || !!busy}
          title="Re-scan every repo's code and rebuild the connections from real cross-references (imports, API calls). Overwrites guessed edges."
        >
          {detecting ? 'Scanning…' : 'Detect connections'}
        </button>
      </div>

      {howOpen && (
        <div className="kg3d-how">
          <div className="kg3d-how-head">
            <span>How this works</span>
            <IconButton icon="close" size="xs" variant="ghost" onClick={() => setHowOpen(false)} />
          </div>
          <p>
            Each node is a repo; each edge is a real dependency — a client calling{' '}
            <code>example_server</code>, the server calling a DMS integration, infra provisioning it.
            It&apos;s a hub-and-spoke: the clients and MCP fan into <code>example_server</code>, which
            fans out to every DMS/voice integration.
          </p>
          <p>
            <strong>Why it exists:</strong> normally every Claude session re-discovers what a repo
            is — grepping, reading manifests, walking directories — burning hundreds to thousands of
            tokens each time. This graph is generated once per repo and cached, then exposed through
            the <code>repo_knowledge</code> MCP tool, so a session makes{' '}
            <strong>one cheap call</strong> to learn what a repo is and what it connects to.
          </p>
          <p>
            <strong>Keeping it current:</strong> the app ships a seeded graph, so a fresh machine
            starts correct. A repo you add to your code dir shows up faint, waiting to document —
            click <strong>Generate</strong> on it (or a node) to build its card from the repo&apos;s
            README + manifest + structure. <strong>Detect connections</strong> re-scans every
            repo&apos;s code and rebuilds the edges from real cross-references, so they never rely
            on a guess.
          </p>
        </div>
      )}

      {graph.length === 0 && (
        <div className="kg3d-empty">
          Nothing mapped yet — generate a repo from the panel to start the graph.
        </div>
      )}

      {undocumented.length > 0 && (
        <div className="kg3d-todo">
          <div className="kg3d-todo-head">
            {undocumented.length} repo{undocumented.length === 1 ? '' : 's'} to document
          </div>
          {undocumented.map((r) => (
            <div key={r.path} className="kg3d-todo-row">
              <span className="kg3d-todo-name">{r.name}</span>
              <button
                className="kg3d-todo-gen"
                disabled={busy === r.path}
                onClick={() => generateOne(r.path)}
              >
                {busy === r.path ? 'Mapping…' : 'Generate'}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Stack legend */}
      <div className="kg3d-legend">
        {[
          ['Java / Spring', 28],
          ['React / TS', 200],
          ['Node', 140],
          ['Data', 270],
          ['Electron', 190]
        ].map(([label, hue]) => (
          <span key={label as string} className="kg3d-leg">
            <i style={{ background: `hsl(${hue}, 85%, 62%)` }} />
            {label}
          </span>
        ))}
      </div>

      {/* Selected repo detail — a floating glass panel */}
      {selected && (
        <div className="kg3d-detail">
          <div className="kg3d-detail-head">
            <span className="kg3d-detail-name">{selected.name}</span>
            {selected.stack && <span className="kg-chip">{cleanStack(selected.stack)}</span>}
            {selected.present === false && <span className="kg3d-ghost">not cloned</span>}
            <button
              className="btn btn-icon btn-xs btn-ghost"
              title="Regenerate"
              disabled={busy === selected.path || selected.present === false}
              onClick={() => generateOne(selected.path)}
            >
              {busy === selected.path ? '…' : <Icon name="refresh" size={13} />}
            </button>
            <IconButton
              icon="close"
              size="xs"
              variant="ghost"
              title="Close"
              onClick={() => setSelected(null)}
            />
          </div>
          {selected.purpose ? (
            <>
              <div className="kg3d-purpose">{selected.purpose}</div>
              <div className="kg3d-summary">{selected.summary}</div>
            </>
          ) : selected.present === false ? (
            <div className="kg3d-summary">Not on this machine.</div>
          ) : (
            <div className="kg3d-undoc">
              Not documented yet.
              <button
                className="kg3d-todo-gen"
                disabled={busy === selected.path}
                onClick={() => generateOne(selected.path)}
              >
                {busy === selected.path ? 'Mapping…' : 'Generate'}
              </button>
            </div>
          )}
          {selected.related.length > 0 && (
            <div className="kg3d-related">
              <span className="kg3d-related-label">Connects to</span>
              <div className="kg3d-rels">
                {selected.related.map((r) => {
                  const t = graph.find((g) => g.name === r)
                  return (
                    <button
                      key={r}
                      className="kg3d-rel"
                      onClick={() => t && setSelected(t)}
                      disabled={!t}
                    >
                      {r}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
