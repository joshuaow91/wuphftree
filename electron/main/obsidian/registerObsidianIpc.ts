import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import {
  createNote,
  deleteNote,
  listNotes,
  readNote,
  readTheme,
  renameNote,
  saveNote
} from './notesStore'

export function registerObsidianIpc(): void {
  ipcMain.handle(IPC.obsidian.listNotes, () => listNotes())
  ipcMain.handle(IPC.obsidian.readNote, (_e, rel: string) => readNote(rel))
  ipcMain.handle(IPC.obsidian.saveNote, (_e, rel: string, content: string) =>
    saveNote(rel, content)
  )
  ipcMain.handle(IPC.obsidian.createNote, (_e, name: string) => createNote(name))
  ipcMain.handle(IPC.obsidian.deleteNote, (_e, rel: string) => deleteNote(rel))
  ipcMain.handle(IPC.obsidian.renameNote, (_e, rel: string, name: string) => renameNote(rel, name))
  ipcMain.handle(IPC.obsidian.theme, () => readTheme())
}
