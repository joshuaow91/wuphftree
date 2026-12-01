import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../../electron/main/git/CheckpointService', () => ({ checkpointService: {} }))
vi.mock('../../electron/main/settings/SettingsStore', () => ({
  getSettings: vi.fn(() => ({})),
  setSettings: vi.fn()
}))

import { codexChat } from '../../electron/main/chat/CodexChatSession'

const internal = codexChat as unknown as {
  connect(): Promise<void>
  request(method: string, params: Record<string, unknown>): Promise<unknown>
  sessions: Map<string, { chatId: string; threadId: string }>
  byThread: Map<string, { chatId: string; threadId: string }>
}

describe('Codex session deletion', () => {
  beforeEach(() => {
    vi.spyOn(internal, 'connect').mockResolvedValue()
    internal.sessions.clear()
    internal.byThread.clear()
  })

  it('uses the owning server and removes only the deleted chat after success', async () => {
    const request = vi.spyOn(internal, 'request').mockResolvedValue({})
    internal.sessions.set('target-chat', { chatId: 'target-chat', threadId: 'target' })
    internal.sessions.set('other-chat', { chatId: 'other-chat', threadId: 'other' })
    internal.byThread.set('target', { chatId: 'target-chat', threadId: 'target' })

    await codexChat.deleteThread('target')

    expect(request).toHaveBeenCalledWith('thread/delete', { threadId: 'target' })
    expect(internal.sessions.has('target-chat')).toBe(false)
    expect(internal.sessions.has('other-chat')).toBe(true)
    expect(internal.byThread.has('target')).toBe(false)
  })

  it('keeps the chat and surfaces the provider error when deletion fails', async () => {
    vi.spyOn(internal, 'request').mockRejectedValue(new Error('active writer in another app'))
    internal.sessions.set('target-chat', { chatId: 'target-chat', threadId: 'target' })

    await expect(codexChat.deleteThread('target')).rejects.toThrow('active writer in another app')
    expect(internal.sessions.has('target-chat')).toBe(true)
  })
})
