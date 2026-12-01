import type { FileTreeIconConfig } from '@pierre/trees'

export const PIERRE_TREE_ICONS: FileTreeIconConfig = {
  set: 'complete',
  colored: true,
  spriteSheet: `<svg data-icon-sprite aria-hidden="true" width="0" height="0">
    <symbol id="file-tree-java" viewBox="0 0 16 16">
      <rect x="1" y="1" width="14" height="14" rx="4" fill="#e76f51" opacity=".22" />
      <path fill="#e76f51" d="M9.8 3.5h1.6v5.8c0 2.2-1.2 3.3-3.4 3.3-2 0-3.2-1-3.4-2.8h1.7c.2.9.7 1.3 1.7 1.3 1.2 0 1.8-.6 1.8-1.9z" />
    </symbol>
  </svg>`,
  byFileExtension: { java: 'file-tree-java' }
}
