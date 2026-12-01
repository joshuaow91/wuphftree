import { StrictMode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  useSessionPaneState,
  workspaceStorageKey,
  workspaceView,
  workspaceTab,
  browserTabs
} from '../../src/panes/useSessionPaneState'
import { BrowserTabStore } from '../../src/panes/BrowserTabStore'

beforeEach(() => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value)
    }),
    removeItem: (key: string) => data.delete(key)
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const pane = { paneId: 3, sessionId: 'session-a', providerId: 'codex' }
function useWorkspace(panes = [pane]) {
  return {
    view: useSessionPaneState(panes, 'view', workspaceView),
    tabs: useSessionPaneState(panes, 'tabs', z.array(workspaceTab)),
    browsers: useSessionPaneState(panes, 'browsers', browserTabs),
    active: useSessionPaneState(panes, 'activeBrowser', z.number())
  }
}

it('restores visibility, ordered tabs and URLs after unmount with different runtime pane IDs', () => {
  const first = renderHook(() => useWorkspace(), { wrapper: StrictMode })
  act(() => {
    first.result.current.view[1]({ 3: 'browser' })
    first.result.current.tabs[1]({ 3: ['files', 'browser:2', 'git', 'browser:5'] })
    first.result.current.browsers[1]({
      3: [
        { id: 2, url: 'http://wt-1.localhost:7420/report', title: 'Report' },
        { id: 5, url: 'https://example.com/docs', title: 'Docs' }
      ]
    })
    first.result.current.active[1]({ 3: 5 })
  })
  first.unmount()
  const second = renderHook(() => useWorkspace([{ ...pane, paneId: 99 }]), { wrapper: StrictMode })
  expect(second.result.current.view[0][99]).toBe('browser')
  expect(second.result.current.tabs[0][99]).toEqual(['files', 'browser:2', 'git', 'browser:5'])
  const store = new BrowserTabStore()
  store.restore(99, second.result.current.browsers[0][99], second.result.current.active[0][99])
  expect(store.getActive(99)).toBe(5)
  expect(store.getTabs(99)[0].url).toBe('http://wt-1.localhost:7420/report')
  expect(store.add(99, 'https://example.com/new')).toBe(6)
})

it('does not confuse sessions or providers when pane IDs are reused or a callback finishes late', () => {
  const hook = renderHook(({ panes }) => useWorkspace(panes), { initialProps: { panes: [pane] } })
  const oldSetter = hook.result.current.view[1]
  act(() => oldSetter({ 3: 'git' }))
  hook.rerender({ panes: [{ ...pane, sessionId: 'session-b' }] })
  expect(hook.result.current.view[0][3]).toBeUndefined()
  act(() => {
    hook.result.current.view[1]({ 3: 'files' })
    oldSetter({ 3: 'browser' })
  })
  expect(hook.result.current.view[0][3]).toBe('files')
  hook.rerender({ panes: [{ ...pane, providerId: 'claude' }] })
  expect(hook.result.current.view[0][3]).toBeUndefined()
  hook.rerender({ panes: [pane] })
  expect(hook.result.current.view[0][3]).toBe('browser')
})

it('preserves explicit closing and removal, while wake/focus events leave the workspace alone', () => {
  const first = renderHook(() => useWorkspace())
  act(() => {
    first.result.current.view[1]({ 3: 'files' })
    first.result.current.tabs[1]({ 3: ['git', 'files'] })
    first.result.current.tabs[1]((current) => ({
      ...current,
      3: current[3].filter((tab) => tab !== 'git')
    }))
    first.result.current.view[1]({ 3: 'session' })
    window.dispatchEvent(new Event('blur'))
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  first.unmount()
  const second = renderHook(() => useWorkspace())
  expect(second.result.current.view[0][3]).toBe('session')
  expect(second.result.current.tabs[0][3]).toEqual(['files'])
})

it('ignores malformed saved data and keeps in-memory state usable when storage is full', () => {
  localStorage.setItem(workspaceStorageKey(pane, 'view')!, '{invalid')
  localStorage.setItem(
    workspaceStorageKey(pane, 'browsers')!,
    JSON.stringify([{ id: 'wrong', url: 1 }])
  )
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const hook = renderHook(() => useWorkspace())
  expect(hook.result.current.view[0][3]).toBeUndefined()
  expect(hook.result.current.browsers[0][3]).toBeUndefined()
  vi.mocked(localStorage.setItem).mockImplementation(() => {
    throw new Error('quota')
  })
  act(() => hook.result.current.view[1]({ 3: 'files' }))
  expect(hook.result.current.view[0][3]).toBe('files')
  expect(warn).toHaveBeenCalled()
})
