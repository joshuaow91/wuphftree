import { describe, expect, it } from 'vitest'
import { BrowserTabStore } from '../../src/panes/BrowserTabStore'

describe('BrowserTabStore', () => {
  it('reuses the synchronous placeholder across repeated preview requests', () => {
    const store = new BrowserTabStore()
    const first = store.ensure(7)
    const repeated = store.ensure(7)

    expect(first).toBe(0)
    expect(repeated).toBe(first)
    expect(store.getTabs(7)).toHaveLength(1)

    store.update(7, first, { url: 'http://wt-7.localhost:7420', title: 'Dashboard' })
    expect(store.getTabs(7)).toEqual([
      { id: 0, url: 'http://wt-7.localhost:7420', title: 'Dashboard' }
    ])
  })

  it('retains the placeholder when preview resolution fails', () => {
    const store = new BrowserTabStore()
    const id = store.ensure(9)
    store.update(9, id, { error: 'No dev server running.' })

    expect(store.getActive(9)).toBe(id)
    expect(store.getTabs(9)).toEqual([
      { id, url: 'about:blank', title: 'New tab', error: 'No dev server running.' }
    ])
  })

  it('navigates the retained active page from another site to the resolved preview URL', () => {
    const store = new BrowserTabStore()
    const id = store.add(11, 'https://github.com')
    const retained = store.ensure(11)

    expect(retained).toBe(id)
    store.update(11, retained, {
      url: 'http://wt-11.localhost:7420',
      title: 'http://wt-11.localhost:7420',
      error: undefined
    })
    expect(store.getTabs(11)).toEqual([
      {
        id,
        url: 'http://wt-11.localhost:7420',
        title: 'http://wt-11.localhost:7420',
        error: undefined
      }
    ])
  })
})
