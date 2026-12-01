type Json = Record<string, unknown>

/** Read stored items without resuming the thread or requesting full-history hydration. */
export async function codexHistory(
  request: (method: string, params: Json) => Promise<unknown>,
  threadId: string
): Promise<Json[]> {
  const entries: Json[] = []
  let method = 'thread/items/list'
  let cursor: string | null = null
  const seen = new Set<string>()
  for (;;) {
    let page: Json
    try {
      page = (await request(method, {
        threadId,
        cursor,
        limit: 100,
        sortDirection: 'asc',
        ...(method === 'thread/turns/list' ? { itemsView: 'full' } : {})
      })) as Json
    } catch (error) {
      // Some older thread stores support turn pagination but not item pagination.
      if (
        method === 'thread/items/list' &&
        !cursor &&
        /unsupported|not supported|method not found|unknown method/i.test(String(error))
      ) {
        method = 'thread/turns/list'
        continue
      }
      throw error
    }
    if (!Array.isArray(page.data)) throw new Error(`Invalid ${method} history response`)
    for (const entry of page.data as Json[]) {
      if (method === 'thread/items/list') entries.push(entry)
      else {
        if (!Array.isArray(entry.items)) throw new Error('Turn history omitted full items')
        entries.push(...entry.items.map((item) => ({ turnId: entry.id, item })))
      }
    }
    cursor = typeof page.nextCursor === 'string' ? page.nextCursor : null
    if (!cursor) break
    if (cursor && seen.has(cursor)) throw new Error('Codex history pagination repeated a cursor')
    if (cursor) seen.add(cursor)
  }
  return entries
}
