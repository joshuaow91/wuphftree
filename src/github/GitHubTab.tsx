import { useState } from 'react'
import { IssuesTab } from './IssuesTab'
import { StatsDockPanel } from './StatsDockPanel'
import { MyPRsDockPanel } from '../panes/MyPRsDockPanel'
import { SprintTab } from './SprintTab'
import { Icon } from '../components/Icon'

type GitHubView = 'prs' | 'issues' | 'sprint' | 'analytics'

const VIEWS: { id: GitHubView; label: string; icon: string }[] = [
  { id: 'prs', label: 'Pull requests', icon: 'pr' },
  { id: 'issues', label: 'Issues', icon: 'issue' },
  { id: 'sprint', label: 'Sprint board', icon: 'kanban' },
  { id: 'analytics', label: 'Analytics', icon: 'chart' }
]

export function GitHubTab(): JSX.Element {
  const [view, setView] = useState<GitHubView>('prs')
  return (
    <div className="github-hub">
      <header className="github-hub-header">
        <h1>GitHub</h1>
        <nav aria-label="GitHub sections">
          {VIEWS.map((item) => (
            <button
              key={item.id}
              className={view === item.id ? 'active' : ''}
              onClick={() => setView(item.id)}
            >
              <Icon name={item.icon} size={14} />
              {item.label}
            </button>
          ))}
        </nav>
      </header>
      <div className="github-hub-body">
        {view === 'prs' && <MyPRsDockPanel />}
        {view === 'issues' && <IssuesTab />}
        {view === 'sprint' && <SprintTab />}
        {view === 'analytics' && <StatsDockPanel />}
      </div>
    </div>
  )
}
