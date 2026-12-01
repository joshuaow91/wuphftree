#!/usr/bin/env node
// Make the dev app introduce itself as WUPHFtree instead of Electron.
//
// Unpackaged runs live inside node_modules/electron/dist/Electron.app, and macOS
// takes the Dock title, ⌘Tab entry and the bold app menu from that bundle -- its
// Info.plist and its executable name. app.setName('WUPHFtree') in the main process is
// too late to change any of them, which is why the app still read "Electron".
//
// So rename the bundle itself: Electron.app -> WUPHFtree.app, the executable inside it,
// the three CFBundle* keys, and electron's path.txt (which is how electron-vite
// finds the binary). Editing a signed bundle invalidates its ad-hoc signature, so
// re-sign afterwards or macOS kills the app on launch.
//
// npm install replaces node_modules/electron wholesale, so this runs from
// postinstall. It is idempotent and never fails the install -- a broken rename
// should cost you the pretty name, not your ability to build.

import { execFileSync } from 'child_process'
import { existsSync, renameSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const APP_NAME = 'WUPHFtree'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = join(root, 'node_modules', 'electron', 'dist')
const pathFile = join(root, 'node_modules', 'electron', 'path.txt')

const plistBuddy = (plist, cmd) => execFileSync('/usr/libexec/PlistBuddy', ['-c', cmd, plist])

function main() {
  if (process.platform !== 'darwin') return // bundle naming is a macOS concern
  if (!existsSync(distDir)) {
    console.warn(`[brand] ${distDir} missing -- skipping rename`)
    return
  }

  const branded = join(distDir, `${APP_NAME}.app`)
  const stock = join(distDir, 'Electron.app')

  if (existsSync(stock)) {
    // A stock bundle means electron just extracted a fresh one. That happens on
    // every install, because electron's isInstalled() compares path.txt against
    // its own canonical Electron.app path and our rewrite never matches. The
    // fresh copy is the current version, so a leftover WUPHFtree.app is stale -- drop
    // it rather than keep running an old binary after a version bump.
    if (existsSync(branded)) rmSync(branded, { recursive: true, force: true })
    // Rename the executable before the bundle so the paths below stay valid.
    const stockBin = join(stock, 'Contents', 'MacOS', 'Electron')
    if (existsSync(stockBin)) renameSync(stockBin, join(stock, 'Contents', 'MacOS', APP_NAME))
    renameSync(stock, branded)
  } else if (!existsSync(branded)) {
    console.warn('[brand] neither Electron.app nor WUPHFtree.app found -- skipping rename')
    return
  }

  const plist = join(branded, 'Contents', 'Info.plist')
  for (const key of ['CFBundleName', 'CFBundleDisplayName', 'CFBundleExecutable']) {
    plistBuddy(plist, `Set :${key} ${APP_NAME}`)
  }
  try {
    plistBuddy(plist, 'Set :NSMicrophoneUsageDescription WUPHFtree uses the microphone for dictation.')
  } catch {
    plistBuddy(
      plist,
      'Add :NSMicrophoneUsageDescription string WUPHFtree uses the microphone for dictation.'
    )
  }

  // electron's index.js reads this to locate the binary; electron-vite then spawns it.
  writeFileSync(pathFile, `${APP_NAME}.app/Contents/MacOS/${APP_NAME}`)

  // Ad-hoc re-sign: the edits above break the signature Electron ships with.
  execFileSync('codesign', ['--force', '--sign', '-', branded], { stdio: 'ignore' })

  console.log(`[brand] dev app renamed to ${APP_NAME}.app`)
}

try {
  main()
} catch (err) {
  console.warn(`[brand] skipped: ${err instanceof Error ? err.message : String(err)}`)
}
