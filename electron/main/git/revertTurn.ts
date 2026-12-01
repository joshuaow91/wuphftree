export interface TurnPatch {
  repo: string
  path: string
}

type GitRunner = (repo: string, args: string[]) => Promise<{ ok: boolean; out: string }>

export async function applyCheckedReversePatches(
  patches: TurnPatch[],
  runGit: GitRunner
): Promise<{ ok: boolean; error?: string }> {
  for (const patch of patches) {
    const check = await runGit(patch.repo, ['apply', '--reverse', '--check', patch.path])
    if (!check.ok)
      return {
        ok: false,
        error: check.out || 'These files changed after the turn and cannot be undone safely.'
      }
  }
  for (const patch of patches) {
    const applied = await runGit(patch.repo, ['apply', '--reverse', patch.path])
    if (!applied.ok) {
      const appliedCount = patches.indexOf(patch)
      const rollbackErrors: string[] = []
      for (const prior of patches.slice(0, appliedCount).reverse()) {
        const rolledBack = await runGit(prior.repo, ['apply', prior.path])
        if (!rolledBack.ok) rollbackErrors.push(rolledBack.out || prior.repo)
      }
      return {
        ok: false,
        error: rollbackErrors.length
          ? `${applied.out || 'Undo failed.'} Automatic recovery also failed: ${rollbackErrors.join('; ')}`
          : applied.out || 'Undo failed. No files were changed.'
      }
    }
  }
  return { ok: true }
}
