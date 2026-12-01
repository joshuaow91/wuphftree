// The composer's context attachments. Today everything is folded into the turn's
// prompt text (the agent reads paths / references), so these are a renderer-side
// model — but typing them lets each render as its own pill and fold in the right
// shape. A future multimodal path can special-case `image` at the send boundary.
export type Attachment =
  | { kind: 'file'; path: string }
  | { kind: 'image'; path: string }
  | { kind: 'pr'; repo: string; number: number; title: string; url: string }
  | { kind: 'issue'; repo: string; number: number; title: string; url: string }

// Stable identity for dedup (don't attach the same file/PR twice).
export function attachmentKey(a: Attachment): string {
  switch (a.kind) {
    case 'file':
    case 'image':
      return `${a.kind}:${a.path}`
    case 'pr':
    case 'issue':
      return `${a.kind}:${a.repo}#${a.number}`
  }
}

// Parse a GitHub PR/issue URL into a ref (owner/repo, number, kind). Used to
// turn a pasted link into a pr/issue attachment.
export function parseGitHubRef(
  text: string
): { repo: string; number: number; kind: 'pr' | 'issue' } | null {
  const m = /github\.com\/([^/\s]+)\/([^/\s]+)\/(pull|issues)\/(\d+)/.exec(text)
  if (!m) return null
  return {
    repo: `${m[1]}/${m[2]}`,
    number: parseInt(m[4], 10),
    kind: m[3] === 'pull' ? 'pr' : 'issue'
  }
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic)$/i

// Classify a filesystem path into a file/image attachment.
export function pathToAttachment(path: string): Attachment {
  return { kind: IMAGE_EXT.test(path) ? 'image' : 'file', path }
}

// The last path segment, for pill labels.
export function attachmentLabel(a: Attachment): string {
  switch (a.kind) {
    case 'file':
    case 'image':
      return a.path.split('/').pop() || a.path
    case 'pr':
    case 'issue':
      // Starts as the `#<number>` placeholder, then the resolved title.
      return a.title
  }
}

// Fold attachments into the outgoing prompt text: files/images as a "read these"
// path list (unchanged wire format), PR/issue as a titled reference block.
export function foldAttachments(text: string, atts: Attachment[]): string {
  if (!atts.length) return text
  const paths = atts
    .filter(
      (a): a is Extract<Attachment, { kind: 'file' | 'image' }> =>
        a.kind === 'file' || a.kind === 'image'
    )
    .map((a) => a.path)
  const refs = atts.filter(
    (a): a is Extract<Attachment, { kind: 'pr' | 'issue' }> => a.kind === 'pr' || a.kind === 'issue'
  )
  const parts: string[] = []
  if (paths.length) parts.push(`Attached files (read these):\n${paths.join('\n')}`)
  if (refs.length)
    parts.push(
      refs
        .map((r) => `${r.kind === 'pr' ? 'PR' : 'Issue'} #${r.number} — ${r.title}\n${r.url}`)
        .join('\n\n')
    )
  const suffix = parts.join('\n\n')
  return text ? `${text}\n\n${suffix}` : suffix
}
