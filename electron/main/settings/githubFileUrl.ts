import { relative, sep } from 'path'

export function githubFileUrl({
  remote,
  revision,
  root,
  file
}: {
  remote: string
  revision: string
  root: string
  file: string
}): string | null {
  const base = remote
    .trim()
    .replace(/^git@github\.com:/, 'https://github.com/')
    .replace(/^ssh:\/\/git@github\.com\//, 'https://github.com/')
    .replace(/\.git$/, '')
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(base) || !revision.trim()) return null
  const filePath = relative(root, file)
  if (!filePath || filePath === '..' || filePath.startsWith(`..${sep}`)) return null
  const encodedPath = filePath.split(sep).map(encodeURIComponent).join('/')
  return `${base}/blob/${encodeURIComponent(revision.trim())}/${encodedPath}`
}
