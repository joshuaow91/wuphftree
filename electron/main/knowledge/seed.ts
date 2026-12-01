import type { RepoKnowledge } from '@shared/types'

// Start with the user's own repositories. Generate their documentation in Knowledge.
export const KNOWLEDGE_SEED: Omit<RepoKnowledge, 'path' | 'updatedAt'>[] = []
