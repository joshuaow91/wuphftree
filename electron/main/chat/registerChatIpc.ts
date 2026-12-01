import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import type { ChatSendOptions, ChatPermissionDecision, CodexReviewTarget } from '@shared/types'
import {
  sendChatTurn,
  interruptChat,
  steerChat,
  endChat,
  respondPermission,
  outstandingPermissions,
  currentBackgroundTasks,
  setChatModel,
  setChatPermissionMode,
  claudeModels
} from './ChatSession'
import { codexChat } from './CodexChatSession'

const chatProviders = new Map<string, string>()

export function registerChatIpc(): void {
  ipcMain.handle(IPC.chat.models, (_e, providerId: string) =>
    providerId === 'codex' ? codexChat.models() : claudeModels()
  )
  ipcMain.handle(
    IPC.chat.compact,
    async (_e, chatId: string, providerId: string, sessionId: string) => {
      if (providerId === 'codex') await codexChat.compact(chatId, sessionId)
    }
  )
  ipcMain.handle(IPC.chat.clear, (_e, chatId: string, cwd: string, opts: ChatSendOptions) =>
    codexChat.clear(chatId, cwd, opts)
  )
  ipcMain.handle(IPC.chat.integrations, (_e, cwd: string, threadId?: string) =>
    codexChat.integrations(cwd, threadId)
  )
  ipcMain.on(
    IPC.chat.send,
    (_e, chatId: string, cwd: string, text: string, resumeId?: string, opts?: ChatSendOptions) => {
      const provider = opts?.providerId ?? chatProviders.get(chatId) ?? 'claude'
      chatProviders.set(chatId, provider)
      if (provider === 'codex') void codexChat.send(chatId, cwd, text, resumeId, opts)
      else void sendChatTurn(chatId, cwd, text, resumeId, opts)
    }
  )
  ipcMain.on(IPC.chat.interrupt, (_e, chatId: string) =>
    chatProviders.get(chatId) === 'codex' ? codexChat.interrupt(chatId) : interruptChat(chatId)
  )
  // invoke, not send: the renderer needs the answer. False means no live query to steer,
  // and the message has to be queued instead of quietly dropped.
  ipcMain.handle(IPC.chat.steer, (_e, chatId: string, text: string) =>
    chatProviders.get(chatId) === 'codex' ? codexChat.steer(chatId, text) : steerChat(chatId, text)
  )
  ipcMain.handle(IPC.chat.handoff, (_e, chatId: string) =>
    chatProviders.get(chatId) === 'codex' ? codexChat.handoff(chatId) : true
  )
  ipcMain.handle(IPC.chat.retryWriter, async (_e, chatId: string, threadId: string) => {
    chatProviders.set(chatId, 'codex')
    await codexChat.retryWriter(chatId, threadId)
  })
  ipcMain.on(IPC.chat.end, (_e, chatId: string) => {
    if (chatProviders.get(chatId) === 'codex') codexChat.end(chatId)
    else endChat(chatId)
    chatProviders.delete(chatId)
  })
  ipcMain.on(IPC.chat.setModel, (_e, chatId: string, model: string) => {
    if (chatProviders.get(chatId) === 'codex') void codexChat.setModel(chatId, model)
    else void setChatModel(chatId, model)
  })
  ipcMain.on(IPC.chat.setPermissionMode, (_e, chatId: string, mode: string) => {
    if (chatProviders.get(chatId) === 'codex') void codexChat.setPermissionMode(chatId, mode)
    else void setChatPermissionMode(chatId, mode)
  })
  ipcMain.on(
    IPC.chat.respondPermission,
    (_e, chatId: string, requestId: string, decision: ChatPermissionDecision) =>
      chatProviders.get(chatId) === 'codex'
        ? codexChat.respond(chatId, requestId, decision)
        : respondPermission(chatId, requestId, decision)
  )
  ipcMain.handle(IPC.chat.outstandingPermissions, (_e, chatId: string) =>
    chatProviders.get(chatId) === 'codex'
      ? codexChat.outstanding(chatId)
      : outstandingPermissions(chatId)
  )
  ipcMain.handle(IPC.chat.backgroundTasks, (_e, chatId: string) => currentBackgroundTasks(chatId))
  ipcMain.handle(IPC.chat.queueList, (_e, threadId: string) => codexChat.queueList(threadId))
  ipcMain.handle(IPC.chat.queueAdd, (_e, threadId: string, text: string) =>
    codexChat.queueAdd(threadId, text)
  )
  ipcMain.handle(IPC.chat.queueUpdate, (_e, threadId: string, id: string, text: string) =>
    codexChat.queueUpdate(threadId, id, text)
  )
  ipcMain.handle(IPC.chat.queueDelete, (_e, threadId: string, id: string) =>
    codexChat.queueDelete(threadId, id)
  )
  ipcMain.handle(IPC.chat.queueReorder, (_e, threadId: string, ids: string[]) =>
    codexChat.queueReorder(threadId, ids)
  )
  ipcMain.handle(IPC.chat.queueStart, async (_e, chatId: string, threadId: string, id?: string) => {
    await codexChat.subscribe(chatId, threadId)
    await codexChat.queueStart(threadId, id)
  })
  ipcMain.handle(
    IPC.chat.reviewStart,
    async (_e, chatId: string, threadId: string, target: CodexReviewTarget) => {
      await codexChat.subscribe(chatId, threadId)
      return codexChat.reviewStart(threadId, target)
    }
  )
  ipcMain.handle(
    IPC.chat.codexRequest,
    async (_e, method: string, params: Record<string, unknown>) => {
      const requestParams = { ...params }
      const chatId = typeof requestParams.chatId === 'string' ? requestParams.chatId : undefined
      delete requestParams.chatId
      if (chatId) requestParams.chatId = chatId
      return codexChat.capability(method, requestParams)
    }
  )
}
