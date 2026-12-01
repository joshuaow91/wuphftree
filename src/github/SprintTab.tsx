import { useEffect, useState } from 'react'
import { IssuesBoard } from './IssuesBoard'

export function SprintTab(): JSX.Element {
  const [login, setLogin] = useState<string | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    void window.api.github
      .stats()
      .then((stats) => setLogin(stats.login))
      .catch((cause: Error) => setError(cause.message))
  }, [])

  if (error) return <div className="gh-state gh-error">{error}</div>
  if (!login) return <div className="gh-state">Loading your board…</div>

  return (
    <div className="sprint-workspace">
      <div className="sprint-heading">
        <div>
          <h2>Technology pipeline</h2>
          <p>Plan and update work across Example repositories.</p>
        </div>
      </div>
      <IssuesBoard
        owner="example-org"
        assignee={login}
        onOpenItem={(repo, number, _title, url) =>
          void window.api.system.openExternal(url ?? `https://github.com/${repo}/issues/${number}`)
        }
      />
    </div>
  )
}
