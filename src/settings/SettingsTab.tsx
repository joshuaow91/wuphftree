import { useState } from 'react'
import { followUpQueueModes, settingsStore, useSettings } from '../lib/settingsStore'
import { DatadogSettings } from './DatadogSettings'
import { MongoSettings } from './MongoSettings'
import { AutoUpdateSettings } from './AutoUpdateSettings'
import { WorktreeSettings } from './WorktreeSettings'
import { RateLimitMeter } from './RateLimitMeter'
import { AgentPicker } from './AgentPicker'
import { SetupModal } from '../app/SetupModal'
import { PETS } from '../pet/sprites'
import { PetPreview } from '../pet/PetPreview'
import type { NotifySound } from '@shared/types'

const SOUNDS: readonly (readonly [NotifySound, string])[] = [
  ['wuphftree', 'WUPHFtree'],
  ['system', 'System'],
  ['none', 'Off']
] as const

export function SettingsTab() {
  const settings = useSettings()
  const dir = settings?.defaultSessionDir ?? ''

  const chooseDir = async (): Promise<void> => {
    const picked = await window.api.system.pickDirectory(dir || window.api.system.homeDir)
    if (picked) await settingsStore.update({ defaultSessionDir: picked })
  }

  const [setupOpen, setSetupOpen] = useState(false)
  const [playwrightMessage, setPlaywrightMessage] = useState('')
  return (
    <div className="settings">
      <h1 className="settings-title">Settings</h1>

      <section className="settings-section">
        <div className="settings-label">Setup &amp; requirements</div>
        <div className="settings-row">
          <span className="settings-hint">
            Check CLIs, tokens and integrations the harness needs.
          </span>
          <button className="tbtn" onClick={() => setSetupOpen(true)}>
            Open
          </button>
        </div>
      </section>

      <AgentPicker />

      <section className="settings-section">
        <div className="settings-label">Typography</div>
        <label className="settings-number-row">
          <span>
            UI font size
            <small>Base size used throughout the WUPHFtree interface</small>
          </span>
          <span className="settings-number-control">
            <input
              type="number"
              min={11}
              max={20}
              value={settings?.uiFontSize ?? 13}
              onChange={(event) =>
                void settingsStore.update({
                  uiFontSize: Math.min(20, Math.max(11, Number(event.target.value) || 13))
                })
              }
            />
            px
          </span>
        </label>
        <label className="settings-number-row">
          <span>
            Code font size
            <small>Size used for code in chats, files, and diffs</small>
          </span>
          <span className="settings-number-control">
            <input
              type="number"
              min={10}
              max={20}
              value={settings?.codeFontSize ?? 12}
              onChange={(event) =>
                void settingsStore.update({
                  codeFontSize: Math.min(20, Math.max(10, Number(event.target.value) || 12))
                })
              }
            />
            px
          </span>
        </label>
        <label className="settings-toggle settings-font-smoothing">
          <span>
            Font smoothing
            <small>Use macOS-optimized font anti-aliasing</small>
          </span>
          <input
            type="checkbox"
            checked={settings?.fontSmoothing !== false}
            onChange={(event) => void settingsStore.update({ fontSmoothing: event.target.checked })}
          />
        </label>
      </section>

      <section className="settings-section">
        <div className="settings-label">Default directory for new agent sessions</div>
        <div className="settings-row">
          <code className="settings-path">{dir || '…'}</code>
          <button className="tbtn" onClick={chooseDir}>
            Choose…
          </button>
        </div>
        <p className="settings-hint">
          Used by “New Terminal” and the “new claude / shell” actions when no specific repo or
          session directory is given. Sessions launched from a repo, worktree, or existing session
          still use that location.
        </p>
      </section>

      <section className="settings-section">
        <div className="settings-label">Playwright MCP browser</div>
        <div className="settings-row">
          <div className="settings-seg">
            {(['auto', 'chrome', 'brave'] as const).map((browser) => (
              <button
                key={browser}
                className={`settings-seg-btn${(settings?.playwrightBrowser ?? 'auto') === browser ? ' on' : ''}`}
                onClick={async () => {
                  await settingsStore.update({ playwrightBrowser: browser })
                  const result = await window.api.agent.configurePlaywright(browser)
                  setPlaywrightMessage(result.message)
                }}
              >
                {browser === 'auto' ? 'Auto' : browser === 'chrome' ? 'Chrome' : 'Brave'}
              </button>
            ))}
          </div>
        </div>
        <p className="settings-hint">
          Auto prefers Chrome and falls back to Brave. This updates Codex’s Playwright MCP command,
          so coworkers do not need the same browser installed.
          {playwrightMessage && (
            <>
              <br />
              {playwrightMessage}
            </>
          )}
        </p>
      </section>

      <section className="settings-section">
        <div className="settings-label">Agent sessions</div>
        <div className="settings-number-row">
          <span>
            Follow-up behavior
            <small>Choose how Codex handles messages sent while it is working</small>
          </span>
          <span className="settings-seg">
            {followUpQueueModes.map((mode) => (
              <button
                type="button"
                key={mode}
                className={`settings-seg-btn${(settings?.followUpQueueMode ?? 'steer') === mode ? ' on' : ''}`}
                onClick={() => void settingsStore.update({ followUpQueueMode: mode })}
              >
                {mode === 'steer' ? 'Steer' : 'Queue'}
              </button>
            ))}
          </span>
        </div>
        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings?.injectRepoMap ?? true}
            onChange={(e) => void settingsStore.update({ injectRepoMap: e.target.checked })}
          />
          Inject the repo knowledge map into new Claude and Codex sessions
        </label>
        <p className="settings-hint">
          WUPHFtree adds the workspace repo map from the Knowledge tab to the agent’s initial
          instructions, so it can identify which repos a task touches without you naming them. Only
          applies once you’ve generated the map.
        </p>
      </section>

      <section className="settings-section">
        <div className="settings-label">Notifications</div>
        {(
          [
            ['notifyPrReview', 'A PR requests my review'],
            ['notifyPrMerged', 'One of my PRs is merged'],
            ['notifySessionResponse', 'A Claude session finishes and needs a response']
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="settings-toggle">
            <input
              type="checkbox"
              checked={settings?.[key] !== false}
              onChange={(e) => void settingsStore.update({ [key]: e.target.checked })}
            />
            {label}
          </label>
        ))}
        <div className="settings-label" style={{ marginTop: 12 }}>
          Sound
        </div>
        <div className="settings-seg">
          {SOUNDS.map(([value, label]) => (
            <button
              key={value}
              className={`settings-seg-btn${(settings?.notifySound ?? 'wuphftree') === value ? ' on' : ''}`}
              onClick={() => {
                void settingsStore.update({ notifySound: value })
                // Hear the choice you just made instead of waiting for a real PR.
                if (value === 'wuphftree') void window.api.system.playNotifySound()
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="settings-hint">
          Native macOS notifications. Sessions that need a response also get a ring in the sidebar.
          WUPHFtree plays the same “faahhhhhh” sound as cmux, System uses the macOS default alert.
        </p>
      </section>

      <section className="settings-section">
        <div className="settings-label">Desktop pet</div>
        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings?.petEnabled ?? false}
            onChange={(e) => void settingsStore.update({ petEnabled: e.target.checked })}
          />
          Let a little pixel pet roam the app
        </label>
        <div className="pet-picker">
          {PETS.map((p) => (
            <button
              key={p.id}
              className={`pet-choice${(settings?.petAvatar ?? 'cocker') === p.id ? ' on' : ''}`}
              title={p.name}
              onClick={() => void settingsStore.update({ petAvatar: p.id, petEnabled: true })}
            >
              <PetPreview sprite={p} />
              <span>{p.name}</span>
            </button>
          ))}
        </div>
        <p className="settings-hint">
          It wanders over any part of the app, steers clear of your cursor, and hops toward wherever
          you click. Never intercepts input.
        </p>
      </section>

      <RateLimitMeter />

      <AutoUpdateSettings />

      <WorktreeSettings />

      <DatadogSettings />

      <MongoSettings />

      {setupOpen && <SetupModal onClose={() => setSetupOpen(false)} />}
    </div>
  )
}
