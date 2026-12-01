import { describe, expect, it, vi } from 'vitest'
import { codexHistory } from '../../electron/main/chat/codexHistory'

describe('paginated Codex history', () => {
  it('reads every item page in chronological order with turn IDs intact', async () => {
    const a = { turnId: 'a', item: { id: '1' } }
    const b = { turnId: 'b', item: { id: '2' } }
    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: [a], nextCursor: 'next' })
      .mockResolvedValueOnce({ data: [b], nextCursor: null })
    expect(await codexHistory(request, 'thread')).toEqual([a, b])
    expect(request).toHaveBeenLastCalledWith('thread/items/list', {
      threadId: 'thread',
      cursor: 'next',
      limit: 100,
      sortDirection: 'asc'
    })
  })
  it('falls back only to paginated full turns when item pagination is unsupported', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error('item pagination not supported'))
      .mockResolvedValueOnce({ data: [{ id: 'a', items: [{ id: '1' }] }], nextCursor: 'next' })
      .mockResolvedValueOnce({ data: [{ id: 'b', items: [{ id: '2' }] }], nextCursor: null })
    expect(await codexHistory(request, 'thread')).toEqual([
      { turnId: 'a', item: { id: '1' } },
      { turnId: 'b', item: { id: '2' } }
    ])
    expect(request.mock.calls.map((call) => call[0])).toEqual([
      'thread/items/list',
      'thread/turns/list',
      'thread/turns/list'
    ])
    expect(request.mock.calls[2][1]).toMatchObject({ cursor: 'next', itemsView: 'full' })
  })
  it('surfaces errors rather than returning incomplete history or using full hydration', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ item: { id: '1' } }], nextCursor: 'next' })
      .mockRejectedValueOnce(new Error('connection lost'))
    await expect(codexHistory(request, 'thread')).rejects.toThrow('connection lost')
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('accepts empty history and rejects malformed pages', async () => {
    expect(
      await codexHistory(vi.fn().mockResolvedValue({ data: [], nextCursor: null }), 'thread')
    ).toEqual([])
    await expect(codexHistory(vi.fn().mockResolvedValue({}), 'thread')).rejects.toThrow('Invalid')
  })
  it('rejects repeated cursors instead of looping forever', async () => {
    await expect(
      codexHistory(vi.fn().mockResolvedValue({ data: [], nextCursor: 'same' }), 'thread')
    ).rejects.toThrow('repeated a cursor')
  })
})
