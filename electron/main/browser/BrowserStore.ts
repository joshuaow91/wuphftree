import { readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type { BrowserDownloadEntry, BrowserHistoryEntry } from '@shared/types'

let hist: BrowserHistoryEntry[] | null = null

function file(): string {
  return join(app.getPath('userData'), 'browser-history.json')
}
function load(): BrowserHistoryEntry[] {
  if (hist) return hist
  try {
    hist = JSON.parse(readFileSync(file(), 'utf8')) as BrowserHistoryEntry[]
  } catch {
    hist = []
  }
  return hist
}
let saveTimer: NodeJS.Timeout | null = null
function save(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      writeFileSync(file(), JSON.stringify(load().slice(0, 3000)))
    } catch {
      /* ignore */
    }
  }, 1000)
}

export function recordVisit(url: string, title: string): void {
  if (!url || url === 'about:blank' || url.startsWith('chrome') || url.startsWith('devtools'))
    return
  const h = load()
  const e = h.find((x) => x.url === url)
  if (e) {
    e.visits++
    e.last = Date.now()
    if (title) e.title = title
  } else {
    h.push({ url, title: title || url, visits: 1, last: Date.now() })
  }
  save()
}

export function suggest(query: string, limit = 8): BrowserHistoryEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return load()
    .filter((e) => e.url.toLowerCase().includes(q) || e.title.toLowerCase().includes(q))
    .sort((a, b) => b.visits - a.visits || b.last - a.last)
    .slice(0, limit)
}

export function history(query = ''): BrowserHistoryEntry[] {
  const q = query.trim().toLowerCase()
  return load()
    .filter(
      (entry) => !q || entry.url.toLowerCase().includes(q) || entry.title.toLowerCase().includes(q)
    )
    .sort((a, b) => b.last - a.last)
}

export function removeHistory(url: string): void {
  hist = load().filter((entry) => entry.url !== url)
  save()
}

export function clearHistory(): void {
  hist = []
  save()
}

let downloadRows: BrowserDownloadEntry[] | null = null

function downloadsFile(): string {
  return join(app.getPath('userData'), 'browser-downloads.json')
}

function loadDownloads(): BrowserDownloadEntry[] {
  if (downloadRows) return downloadRows
  try {
    downloadRows = JSON.parse(readFileSync(downloadsFile(), 'utf8')) as BrowserDownloadEntry[]
  } catch {
    downloadRows = []
  }
  return downloadRows
}

function saveDownloads(): void {
  try {
    const target = downloadsFile()
    const temporary = `${target}.tmp`
    writeFileSync(temporary, JSON.stringify(loadDownloads().slice(0, 500)))
    renameSync(temporary, target)
  } catch {
    /* ignore */
  }
}

export function downloads(): BrowserDownloadEntry[] {
  return [...loadDownloads()]
}

export function addDownload(entry: BrowserDownloadEntry): void {
  loadDownloads().unshift(entry)
  flushDownloads()
}

let downloadSaveTimer: NodeJS.Timeout | null = null

function flushDownloads(): void {
  if (downloadSaveTimer) clearTimeout(downloadSaveTimer)
  downloadSaveTimer = null
  saveDownloads()
}

function scheduleDownloadsSave(): void {
  if (downloadSaveTimer) return
  downloadSaveTimer = setTimeout(flushDownloads, 500)
}

export function updateDownload(
  id: string,
  patch: Partial<BrowserDownloadEntry>,
  flush = false
): void {
  const entry = loadDownloads().find((row) => row.id === id)
  if (!entry) return
  Object.assign(entry, patch)
  if (flush) flushDownloads()
  else scheduleDownloadsSave()
}

export function clearDownloads(): void {
  downloadRows = []
  flushDownloads()
}
