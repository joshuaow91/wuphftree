import { useEffect, useMemo, useRef, useState } from 'react'
import { useAsync } from '../lib/useAsync'
import { settingsStore, useSettings } from '../lib/settingsStore'
import { Icon } from '../components/Icon'
import { WysiwygEditor } from './WysiwygEditor'
import { confirmDialog } from '../components/Confirm'
import { WorkspaceTab } from '../components/WorkspaceTab'

export function ObsidianTab({ onClose }: { onClose?: () => void }) {
  const settings = useSettings()
  const vault = settings?.obsidianVault
  const notes = useAsync(
    () => (vault ? window.api.obsidian.listNotes() : Promise.resolve([])),
    [vault]
  )
  const list = notes.data ?? []

  // Tabs keep a stable, user-controlled order — listNotes() re-sorts by mtime,
  // which would otherwise jump the note you're editing to the front. A manual
  // order is persisted per vault; new notes append, drag-and-drop reorders.
  const orderKey = `harness:obsTabOrder:${vault ?? ''}`
  const [order, setOrder] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(orderKey) || '[]')
    } catch {
      return []
    }
  })
  const persistOrder = (o: string[]): void => {
    setOrder(o)
    try {
      localStorage.setItem(orderKey, JSON.stringify(o))
    } catch {
      /* ignore */
    }
  }
  const ordered = useMemo(() => {
    const byPath = new Map(list.map((n) => [n.path, n]))
    const seen = new Set<string>()
    const out: typeof list = []
    for (const p of order) {
      const n = byPath.get(p)
      if (n) {
        out.push(n)
        seen.add(p)
      }
    }
    for (const n of list) if (!seen.has(n.path)) out.push(n)
    return out
  }, [list, order])
  // Keep the saved order in sync as notes come and go (append new, drop deleted).
  useEffect(() => {
    const paths = list.map((n) => n.path)
    const merged = [
      ...order.filter((p) => paths.includes(p)),
      ...paths.filter((p) => !order.includes(p))
    ]
    if (merged.length !== order.length || merged.some((p, i) => p !== order[i]))
      persistOrder(merged)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list])
  const [sel, setSel] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [ready, setReady] = useState(false)
  const [flash, setFlash] = useState(false)
  const [naming, setNaming] = useState(false)
  const [dragged, setDragged] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  // Which tab is being renamed (its path), and the working title.
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameVal, setRenameVal] = useState('')
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dragHover = useRef<string | null>(null)

  useEffect(() => {
    if (ordered.length === 0) {
      if (sel) setSel(null)
    } else if (!sel || !ordered.some((note) => note.path === sel)) {
      setSel(ordered[0].path)
    }
  }, [ordered, sel])

  useEffect(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    setReady(false)
    if (sel)
      void window.api.obsidian.readNote(sel).then((c) => {
        setContent(c)
        setReady(true)
      })
    else setContent('')
  }, [sel])

  const onEdit = (v: string): void => {
    setContent(v)
    if (saveTimer.current) clearTimeout(saveTimer.current)
    const path = sel
    saveTimer.current = setTimeout(() => {
      if (path)
        void window.api.obsidian.saveNote(path, v).then(() => {
          setFlash(true)
          setTimeout(() => setFlash(false), 1400)
          notes.reload()
        })
    }, 700)
  }

  const createNamed = async (): Promise<void> => {
    const name = newName.trim() || 'Untitled'
    const path = await window.api.obsidian.createNote(name)
    setNaming(false)
    setNewName('')
    await notes.reload()
    setSel(path)
  }
  const cancelNaming = (): void => {
    setNaming(false)
    setNewName('')
  }
  const startRename = (n: { path: string; title: string }): void => {
    setRenaming(n.path)
    setRenameVal(n.title)
  }
  const commitRename = async (path: string): Promise<void> => {
    const name = renameVal.trim()
    setRenaming(null)
    if (!name) return
    const newPath = await window.api.obsidian.renameNote(path, name)
    persistOrder(order.map((p) => (p === path ? newPath : p))) // keep its tab position
    await notes.reload()
    if (sel === path) setSel(newPath)
  }
  const deleteNote = async (n: { path: string; title: string }): Promise<void> => {
    const ok = await confirmDialog({
      title: `Delete the note “${n.title}”?`,
      detail: 'This permanently deletes the note file. This cannot be undone.',
      confirmLabel: 'Delete note',
      danger: true
    })
    if (!ok) return
    if (sel === n.path) setSel(ordered.find((note) => note.path !== n.path)?.path ?? null)
    await window.api.obsidian.deleteNote(n.path)
    await notes.reload()
  }

  const moveNote = (target: string): void => {
    if (!dragged || dragged === target || dragHover.current === target) return
    dragHover.current = target
    const current = ordered.map((note) => note.path)
    const from = current.indexOf(dragged)
    const to = current.indexOf(target)
    if (from < 0 || to < 0) return
    const next = [...current]
    next.splice(to, 0, next.splice(from, 1)[0])
    persistOrder(next)
  }

  const chooseVault = async (): Promise<void> => {
    const p = await window.api.system.pickDirectory()
    if (p) await settingsStore.update({ obsidianVault: p })
  }

  if (!vault) {
    return (
      <div className="placeholder">
        {onClose && (
          <button
            type="button"
            className="obs-collapse obs-collapse-empty"
            title="Close Notes"
            aria-label="Close Notes"
            onClick={onClose}
          >
            <Icon name="forward" size={15} />
          </button>
        )}
        <div className="ph-emoji">📓</div>
        <div className="ph-title">Choose your Obsidian vault</div>
        <div className="ph-sub">Pick the vault folder to read and edit your notes here.</div>
        <button className="tbtn" onClick={chooseVault}>
          Choose vault…
        </button>
      </div>
    )
  }

  return (
    <div className="obs-tab obs-single">
      <div className="obs-toolbar">
        {onClose && (
          <button
            type="button"
            className="obs-collapse"
            title="Close Notes"
            aria-label="Close Notes"
            onClick={onClose}
          >
            <Icon name="forward" size={15} />
          </button>
        )}
        <div className="pane-side-workspace-tabs obs-workspace-tabs">
          {ordered.map((note) =>
            renaming === note.path ? (
              <div
                className={`workspace-tab obs-note-rename${note.path === sel ? ' is-active' : ''}`}
                key={note.path}
              >
                <input
                  autoFocus
                  value={renameVal}
                  aria-label={`Rename ${note.title}`}
                  onChange={(event) => setRenameVal(event.target.value)}
                  onBlur={() => void commitRename(note.path)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void commitRename(note.path)
                    else if (event.key === 'Escape') setRenaming(null)
                  }}
                />
              </div>
            ) : (
              <WorkspaceTab
                key={note.path}
                className="obs-note-workspace-tab"
                active={note.path === sel}
                title={`${note.folder ? `${note.folder}/` : ''}${note.title}`}
                closeLabel={`Delete ${note.title}`}
                draggable
                onSelect={() => setSel(note.path)}
                onDoubleClick={() => startRename(note)}
                onClose={() => void deleteNote(note)}
                onDragStart={(event) => {
                  dragHover.current = null
                  setDragged(note.path)
                  event.dataTransfer.effectAllowed = 'move'
                }}
                onDragOver={(event) => {
                  event.preventDefault()
                  if (dragged === note.path) dragHover.current = null
                  moveNote(note.path)
                }}
                onDragEnd={() => {
                  dragHover.current = null
                  setDragged(null)
                }}
                onDrop={(event) => {
                  event.preventDefault()
                  dragHover.current = null
                  setDragged(null)
                }}
                icon={<Icon name="notebookPen" size={14} />}
              >
                {note.title}
              </WorkspaceTab>
            )
          )}
          {naming ? (
            <div className="workspace-tab is-active obs-note-rename">
              <input
                autoFocus
                placeholder="Note name…"
                aria-label="New note name"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void createNamed()
                  else if (event.key === 'Escape') cancelNaming()
                }}
              />
            </div>
          ) : (
            <button
              className="pane-side-workspace-add"
              title="New note"
              aria-label="New note"
              onClick={() => setNaming(true)}
            >
              <Icon name="plus" size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="obs-view">
        {flash && <div className="obs-flash">Saved</div>}
        {sel && ready ? (
          <div className="obs-editor">
            <WysiwygEditor key={sel} doc={content} onChange={onEdit} />
          </div>
        ) : (
          <div className="side-term-hint" style={{ padding: 24 }}>
            {sel ? 'Loading…' : 'Select a note, or press ＋ to create one.'}
          </div>
        )}
      </div>
    </div>
  )
}
