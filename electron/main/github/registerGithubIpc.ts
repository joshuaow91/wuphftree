import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import type { SessionRef } from '@shared/types'
import type { GhIssueEdit } from '@shared/types'
import {
  addIssueComment,
  editIssue,
  editPullRequest,
  getPullRequest,
  enrichLinks,
  fetchAsset,
  issueDetail,
  refTitle,
  listIssues,
  listMergedHeads,
  listMyPRs,
  listMyPRsAll,
  listProjects,
  listReviewPRs,
  projectItems,
  prDiff,
  prGreptileReview,
  prProjectStatus,
  prsInRange,
  prFiles,
  rateLimit,
  weeklyStats,
  resolveGreptileThread,
  deferGreptileThread,
  setProjectItemField,
  repoAssignees,
  repoLabels,
  repoMilestones,
  setIssueState,
  setPullRequestState,
  myIssuesByStatus
} from './GitHubService'
import { githubStats } from './GitHubStatsService'

export function registerGithubIpc(): void {
  ipcMain.handle(
    IPC.github.issues,
    (_e, repo: string, state?: string, search?: string, limit?: number, assignee?: string) =>
      listIssues(repo, state, search, limit, assignee)
  )
  ipcMain.handle(IPC.github.issueDetail, (_e, repo: string, number: number) =>
    issueDetail(repo, number)
  )
  ipcMain.handle(IPC.github.refTitle, (_e, repo: string, number: number) => refTitle(repo, number))
  ipcMain.handle(IPC.github.addComment, (_e, repo: string, number: number, body: string) =>
    addIssueComment(repo, number, body)
  )
  ipcMain.handle(
    IPC.github.setIssueState,
    (_e, repo: string, number: number, action: 'close' | 'reopen') =>
      setIssueState(repo, number, action)
  )
  ipcMain.handle(IPC.github.fetchAsset, (_e, url: string) => fetchAsset(url))
  ipcMain.handle(IPC.github.rateLimit, () => rateLimit())
  ipcMain.handle(IPC.github.weeklyStats, () => weeklyStats())
  // Returns synchronously from cache — the refresh it may kick off is deliberately
  // not awaited, so opening the panel never blocks on a ~1min cold fetch.
  ipcMain.handle(IPC.github.stats, (_e, force?: boolean) => githubStats(force))
  ipcMain.handle(IPC.github.repoLabels, (_e, repo: string) => repoLabels(repo))
  ipcMain.handle(IPC.github.repoAssignees, (_e, repo: string) => repoAssignees(repo))
  ipcMain.handle(IPC.github.repoMilestones, (_e, repo: string) => repoMilestones(repo))
  ipcMain.handle(IPC.github.editIssue, (_e, repo: string, number: number, patch: GhIssueEdit) =>
    editIssue(repo, number, patch)
  )
  ipcMain.handle(IPC.github.myPRs, (_e, repo: string) => listMyPRs(repo))
  ipcMain.handle(IPC.github.myPRsAll, (_e, force?: boolean) => listMyPRsAll(force))
  ipcMain.handle(IPC.github.pr, (_e, repo: string, number: number) => getPullRequest(repo, number))
  ipcMain.handle(IPC.github.mergedHeads, () => listMergedHeads())
  ipcMain.handle(IPC.github.reviewPRs, () => listReviewPRs())
  ipcMain.handle(IPC.github.myIssuesByStatus, (_e, repo: string) => myIssuesByStatus(repo))
  ipcMain.handle(IPC.github.listProjects, (_e, owner: string) => listProjects(owner))
  ipcMain.handle(IPC.github.projectItems, (_e, owner: string, number: number, force?: boolean) =>
    projectItems(owner, number, force)
  )
  ipcMain.handle(
    IPC.github.setProjectField,
    (_e, projectId: string, itemId: string, fieldId: string, optionId: string) =>
      setProjectItemField(projectId, itemId, fieldId, optionId)
  )
  ipcMain.handle(IPC.github.prStatus, (_e, repo: string, number: number, kind: 'issue' | 'pr') =>
    prProjectStatus(repo, number, kind)
  )
  ipcMain.handle(IPC.github.prGreptile, (_e, repo: string, number: number) =>
    prGreptileReview(repo, number)
  )
  ipcMain.handle(IPC.github.prDiff, (_e, repo: string, number: number) => prDiff(repo, number))
  ipcMain.handle(
    IPC.github.editPr,
    (
      _e,
      repo: string,
      number: number,
      patch: { title?: string; body?: string; addReviewer?: string; removeReviewer?: string }
    ) => editPullRequest(repo, number, patch)
  )
  ipcMain.handle(
    IPC.github.setPrState,
    (_e, repo: string, number: number, state: 'draft' | 'ready' | 'closed' | 'open') =>
      setPullRequestState(repo, number, state)
  )
  ipcMain.handle(IPC.github.resolveThread, (_e, threadId: string) =>
    resolveGreptileThread(threadId)
  )
  ipcMain.handle(
    IPC.github.deferThread,
    (_e, repo: string, prNumber: number, threadId: string, replyToId: number | null) =>
      deferGreptileThread(repo, prNumber, threadId, replyToId)
  )
  ipcMain.handle(IPC.github.enrichLinks, (_e, refs: SessionRef[]) => enrichLinks(refs))
  ipcMain.handle(IPC.github.prsInRange, (_e, repo: string, base: string, head: string) =>
    prsInRange(repo, base, head)
  )
  ipcMain.handle(IPC.github.prFiles, (_e, repo: string, number: number) => prFiles(repo, number))
}
