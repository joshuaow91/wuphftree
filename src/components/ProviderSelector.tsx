import type { AgentProviderId } from '@shared/types'
import { AgentLogo } from '../app/BrandLogos'
import { Icon } from './Icon'

export function ProviderSelector({
  value,
  onChange
}: {
  value: AgentProviderId
  onChange: (value: AgentProviderId) => void
}): JSX.Element {
  return (
    <div className="nsp-providers">
      {(['claude', 'codex'] as const).map((id) => (
        <button
          type="button"
          key={id}
          className={`nsp-provider${value === id ? ' on' : ''}`}
          onClick={() => onChange(id)}
        >
          <span className="nsp-provider-logo">
            <AgentLogo providerId={id} size={17} />
          </span>
          <span>
            <strong>{id === 'claude' ? 'Claude Code' : 'Codex'}</strong>
            <small>{id === 'claude' ? 'Anthropic' : 'OpenAI'}</small>
          </span>
          <span className="nsp-provider-check">
            <Icon name="check" size={11} />
          </span>
        </button>
      ))}
    </div>
  )
}
