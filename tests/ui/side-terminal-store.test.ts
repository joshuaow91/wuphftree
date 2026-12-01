import { describe, expect, it, vi } from 'vitest'
import { SideTerminalStore } from '../../src/panes/SideTerminalStore'

describe('side workspace terminal lifecycle', () => {
  it('reuses one terminal for repeated opens and kills it when closed', async () => {
    const store = new SideTerminalStore()
    const create = vi.fn().mockResolvedValue('terminal-1')
    const kill = vi.fn()

    await expect(store.open(7, create, kill)).resolves.toBe('terminal-1')
    await expect(store.open(7, create, kill)).resolves.toBe('terminal-1')
    expect(create).toHaveBeenCalledOnce()

    store.close(7, kill)
    expect(kill).toHaveBeenCalledWith('terminal-1')
    expect(store.get(7)).toBeUndefined()
  })

  it('kills a terminal that finishes opening after its pane was removed', async () => {
    const store = new SideTerminalStore()
    const kill = vi.fn()
    let finish!: (id: string) => void
    const opening = store.open(9, () => new Promise((resolve) => (finish = resolve)), kill)

    await Promise.resolve()
    store.disposeMissing(new Set(), kill)
    finish('terminal-late')

    await expect(opening).resolves.toBeUndefined()
    expect(kill).toHaveBeenCalledWith('terminal-late')
  })

  it('allows a retry after terminal creation fails', async () => {
    const store = new SideTerminalStore()
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error('spawn failed'))
      .mockResolvedValueOnce('terminal-2')

    await expect(store.open(4, create, vi.fn())).rejects.toThrow('spawn failed')
    await expect(store.open(4, create, vi.fn())).resolves.toBe('terminal-2')
  })
})
