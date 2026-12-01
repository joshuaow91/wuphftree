import { copyFile, mkdir, readdir, readFile, realpath, stat, writeFile } from 'fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import { homedir, tmpdir } from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell } from 'electron'
import { githubFileUrl } from './githubFileUrl'
import { IMAGE_EXTENSIONS, readImageDataUrl, readPreviewDataUrl } from './imageDataUrl'

const pexec = promisify(execFile)

// Heavy/uninteresting dirs to skip when walking a non-git cwd for @-mentions.
const WALK_IGNORE = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.next',
  '.cache',
  'coverage',
  '.venv',
  '__pycache__',
  'target',
  '.idea',
  '.gradle'
])

// Bounded, iterative file walk (fallback when cwd isn't a git repo). Skips hidden
// entries and the ignore set; caps output so an umbrella dir can't blow up.
async function walkFiles(root: string, max = 4000): Promise<string[]> {
  const out: string[] = []
  const stack: { dir: string; rel: string }[] = [{ dir: root, rel: '' }]
  while (stack.length && out.length < max) {
    const { dir, rel } = stack.pop()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (out.length >= max) break
      if (e.name.startsWith('.')) continue
      const relPath = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!WALK_IGNORE.has(e.name)) stack.push({ dir: join(dir, e.name), rel: relPath })
      } else if (e.isFile()) {
        out.push(relPath)
      }
    }
  }
  return out.sort()
}
import { IPC } from '@shared/ipc'
import type { AppSettings } from '@shared/types'
import { getSettings, setSettings } from './SettingsStore'

export function registerSettingsIpc(getWindow: () => BrowserWindow | null): void {
  const codeRoot = resolve(homedir(), 'Documents', 'Code')
  const approvedRoots = new Set(getSettings().approvedDirectoryPaths ?? [])
  const approvedFiles = new Set(getSettings().approvedFilePaths ?? [])
  const isWithin = (root: string, path: string): boolean => {
    const rel = relative(root, path)
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
  }
  const persistApprovals = (): void => {
    setSettings({
      approvedFilePaths: [...approvedFiles],
      approvedDirectoryPaths: [...approvedRoots]
    })
  }
  const ensureApproved = async (path: string): Promise<boolean> => {
    if (
      isWithin(codeRoot, path) ||
      approvedFiles.has(path) ||
      [...approvedRoots].some((root) => isWithin(root, path))
    ) {
      return true
    }
    const win = getWindow()
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: ['Cancel', 'Open file'],
      defaultId: 0,
      cancelId: 0,
      message: `Allow WUPHFtree to display ${path.slice(path.lastIndexOf(sep) + 1)}?`,
      detail: path
    }
    const result = win
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options)
    if (result.response !== 1) return false
    approvedFiles.add(path)
    persistApprovals()
    return true
  }
  ipcMain.handle(IPC.settings.get, (): AppSettings => getSettings())
  ipcMain.handle(IPC.settings.set, (_e, patch: Partial<AppSettings>): AppSettings => {
    const safePatch = { ...patch }
    delete safePatch.approvedFilePaths
    delete safePatch.approvedDirectoryPaths
    return setSettings(safePatch)
  })

  ipcMain.handle(
    IPC.system.pickDirectory,
    async (_e, defaultPath?: string): Promise<string | null> => {
      const win = getWindow()
      const opts: Electron.OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        defaultPath
      }
      const result = win
        ? await dialog.showOpenDialog(win, opts)
        : await dialog.showOpenDialog(opts)
      if (result.canceled || result.filePaths.length === 0) return null
      const selected = await realpath(result.filePaths[0])
      approvedRoots.add(selected)
      persistApprovals()
      return selected
    }
  )

  ipcMain.handle(IPC.system.pickFiles, async (_e, imagesOnly?: boolean): Promise<string[]> => {
    const win = getWindow()
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile', 'multiSelections'],
      ...(imagesOnly
        ? {
            filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }]
          }
        : {})
    }
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (result.canceled) return []
    for (const path of result.filePaths) approvedFiles.add(await realpath(path))
    persistApprovals()
    return result.filePaths
  })

  // Persist a pasted/clipboard image (data URL) to a temp file so it can be
  // attached as a path the agent reads — mirrors picked/dropped image files.
  ipcMain.handle(IPC.system.saveTempImage, async (_e, dataUrl: string): Promise<string | null> => {
    const m = /^data:image\/(png|jpe?g|gif|webp|bmp|avif);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
    if (!m) return null
    // Reject oversized before decoding (base64 is ~1.34× the byte size).
    if (m[2].length > 28 * 1024 * 1024) return null
    const buf = Buffer.from(m[2], 'base64')
    if (buf.length > 20 * 1024 * 1024) return null
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1]
    try {
      const dir = join(tmpdir(), 'wuphftree-pastes')
      await mkdir(dir, { recursive: true })
      const name = `paste-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
      const path = join(dir, name)
      await writeFile(path, buf)
      approvedFiles.add(path)
      persistApprovals()
      return path
    } catch {
      return null
    }
  })

  // List repo-relative file paths under a cwd for @-mention autocomplete: tracked
  // + untracked-but-not-ignored, so it respects .gitignore. Empty if not a git repo.
  ipcMain.handle(IPC.system.listFiles, async (_e, cwd: string): Promise<string[]> => {
    try {
      const { stdout } = await pexec(
        'git',
        ['-C', cwd, 'ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate'],
        { maxBuffer: 16 * 1024 * 1024 }
      )
      const files = stdout.split('\n').filter(Boolean)
      if (files.length) return files.slice(0, 8000)
    } catch {
      // Not a git repo (e.g. an umbrella cwd) — fall through to a plain walk.
    }
    return walkFiles(cwd)
  })

  ipcMain.handle(
    IPC.system.readTextFile,
    async (_e, _root: string, path: string): Promise<string | null> => {
      try {
        const resolvedPath = await realpath(path)
        if (!(await ensureApproved(resolvedPath))) return null
        const s = await stat(resolvedPath)
        if (!s.isFile() || s.size > 2 * 1024 * 1024) return null
        const value = await readFile(resolvedPath, 'utf8')
        return value.includes('\u0000') ? null : value
      } catch {
        return null
      }
    }
  )

  ipcMain.handle(IPC.system.openPathDefault, async (_e, path: string): Promise<void> => {
    const resolvedPath = await realpath(path).catch(() => null)
    if (!resolvedPath || !(await ensureApproved(resolvedPath))) return
    await shell.openPath(resolvedPath)
  })

  ipcMain.handle(IPC.system.appIcon, async (_e, appName: string): Promise<string | null> => {
    const iconNames: Record<string, string> = {
      'Visual Studio Code': 'Code.icns',
      Cursor: 'Cursor.icns',
      'Default app': 'Finder.icns',
      Terminal: 'Terminal.icns',
      Ghostty: 'Ghostty.icns',
      Xcode: 'Xcode.icns',
      'IntelliJ IDEA': 'idea.icns',
      PyCharm: 'pycharm.icns'
    }
    const iconName = iconNames[appName]
    if (!iconName) return null
    const candidates = [
      ...(appName === 'Default app' ? ['/System/Library/CoreServices/Finder.app'] : []),
      `/Applications/${appName}.app`,
      join(homedir(), 'Applications', `${appName}.app`),
      ...(appName === 'Terminal' ? ['/System/Applications/Utilities/Terminal.app'] : [])
    ]
    for (const candidate of candidates) {
      try {
        const bundledIcon = await nativeImage.createThumbnailFromPath(
          join(candidate, 'Contents/Resources', iconName),
          { width: 32, height: 32 }
        )
        if (!bundledIcon.isEmpty()) return bundledIcon.toDataURL()
        const icon = await app.getFileIcon(candidate, { size: 'small' })
        if (!icon.isEmpty()) return icon.toDataURL()
      } catch {
        // Try the per-user Applications folder next.
      }
    }
    return null
  })

  ipcMain.handle(IPC.system.saveFileAs, async (_e, path: string): Promise<string | null> => {
    const resolvedPath = await realpath(path).catch(() => null)
    if (!resolvedPath || !(await ensureApproved(resolvedPath))) return null
    const win = getWindow()
    const result = win
      ? await dialog.showSaveDialog(win, { defaultPath: basename(resolvedPath) })
      : await dialog.showSaveDialog({ defaultPath: basename(resolvedPath) })
    if (result.canceled || !result.filePath) return null
    await copyFile(resolvedPath, result.filePath)
    return result.filePath
  })

  ipcMain.handle(IPC.system.openFileOnGitHub, async (_e, path: string): Promise<void> => {
    const resolvedPath = await realpath(path).catch(() => null)
    if (!resolvedPath || !(await ensureApproved(resolvedPath))) return
    try {
      const { stdout: rootOut } = await pexec('git', [
        '-C',
        dirname(resolvedPath),
        'rev-parse',
        '--show-toplevel'
      ])
      const root = rootOut.trim()
      const [{ stdout: remoteOut }, { stdout: branchOut }] = await Promise.all([
        pexec('git', ['-C', root, 'remote', 'get-url', 'origin']),
        pexec('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'])
      ])
      const branch = branchOut.trim()
      const revision =
        branch === 'HEAD'
          ? (await pexec('git', ['-C', root, 'rev-parse', 'HEAD'])).stdout.trim()
          : branch
      const url = githubFileUrl({ remote: remoteOut, revision, root, file: resolvedPath })
      if (url) await shell.openExternal(url)
    } catch {
      // A file outside a GitHub-backed repository has no remote destination.
    }
  })

  // Codex image-tool results render inline without an approval dialog. This path
  // still accepts only supported image extensions and files capped at 12 MB;
  // reading text or opening any local file continues through ensureApproved.
  ipcMain.handle(IPC.system.readFileDataUrl, (_e, path: string) => readImageDataUrl(path))
  ipcMain.handle(IPC.system.readPreviewDataUrl, (_e, path: string) => readPreviewDataUrl(path))
}
