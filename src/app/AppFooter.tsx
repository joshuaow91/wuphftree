import { useFlatSessions } from '../sidebar/useFlatSessions'
import { useRepos } from '../sidebar/useRepos'
import { previewBus } from '../lib/previewBus'
import { SessionFooter } from '../panes/SessionFooter'
import { ProviderStatusBar } from './ProviderStatusBar'

export function AppFooter({ sessionId }: { sessionId: string | null }): JSX.Element {
  const sessions = useFlatSessions()
  const { repos } = useRepos()
  const session = sessionId ? sessions.find((candidate) => candidate.sessionId === sessionId) : null

  return (
    <footer className="app-footer">
      <ProviderStatusBar />
      {session && (
        <SessionFooter
          sessionId={session.sessionId}
          providerId={session.providerId}
          cwd={session.cwd}
          repos={repos}
          onPreview={(url) => previewBus.openInSession(session.sessionId, url)}
        />
      )}
    </footer>
  )
}
