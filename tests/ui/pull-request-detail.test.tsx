import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PullRequestDetail } from '../../src/github/PullRequestDetail'

const mermaidRun = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), run: mermaidRun } }))

vi.mock('../../src/diff/DiffView', () => ({
  DiffView: ({ text, loading }: { text: string; loading: boolean }) => (
    <pre>{loading ? 'Loading diff…' : text}</pre>
  )
}))

describe('PullRequestDetail', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        github: {
          prDiff: vi.fn().mockResolvedValue('diff --git a/a.ts b/a.ts'),
          addComment: vi.fn().mockResolvedValue(undefined),
          editPr: vi.fn().mockResolvedValue(undefined),
          setPrState: vi.fn().mockResolvedValue(undefined),
          repoAssignees: vi.fn().mockResolvedValue(['greptile-apps', 'akaneria'])
        },
        system: { openExternal: vi.fn() }
      }
    })
  })

  afterEach(cleanup)

  it('shows real PR detail and switches to the inline code view', async () => {
    render(
      <PullRequestDetail
        pr={{
          number: 7,
          title: 'Polish PR view',
          state: 'OPEN',
          isDraft: false,
          headRefName: 'feature/pr',
          baseRefName: 'main',
          reviewDecision: null,
          checksState: 'SUCCESS',
          checks: [],
          author: 'example-user',
          updatedAt: '2026-08-29T10:00:00Z',
          url: 'https://github.com/example-org/example-wuphftree/pull/7',
          repo: 'example-org/example-wuphftree',
          body: '## Summary\nSafe <script>bad()</script>',
          reviewers: ['greptile-apps'],
          comments: [{ author: 'reviewer', body: 'Looks good', createdAt: '2026-08-29T10:05:00Z' }]
        }}
        review={{ confidence: 5, summary: 'Safe to merge', threads: [] }}
      />
    )

    expect(screen.getByRole('button', { name: /greptile-apps/ })).toBeTruthy()
    expect(screen.getByText('Greptile score 5/5')).toBeTruthy()
    expect(screen.getByText('Looks good')).toBeTruthy()
    expect(document.querySelector('script')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Code' }))
    await waitFor(() => expect(screen.getByText('diff --git a/a.ts b/a.ts')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Code' }).getAttribute('aria-selected')).toBe('true')
  })

  it('collapses sections and exposes real edit, reviewer, and status actions', async () => {
    render(
      <PullRequestDetail
        pr={{
          number: 7,
          title: 'Polish PR view',
          state: 'OPEN',
          isDraft: false,
          headRefName: 'feature/pr',
          reviewDecision: null,
          checksState: 'SUCCESS',
          checks: [],
          author: 'example-user',
          updatedAt: '2026-08-29T10:00:00Z',
          url: 'https://github.com/example-org/example-wuphftree/pull/7',
          repo: 'example-org/example-wuphftree',
          body: '## Summary',
          reviewers: ['greptile-apps']
        }}
      />
    )

    const description = screen.getByText('Description').closest('details')!
    fireEvent.click(screen.getByText('Description'))
    expect(description.open).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Pull request title' }), {
      target: { value: 'Updated title' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(window.api.github.editPr).toHaveBeenCalledWith('example-org/example-wuphftree', 7, {
        title: 'Updated title'
      })
    )

    fireEvent.click(screen.getByRole('button', { name: /greptile-apps/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /akaneria/ })).toBeTruthy())
    fireEvent.pointerDown(document.body)
    await waitFor(() => expect(screen.queryByRole('button', { name: /akaneria/ })).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: /Reviewers: greptile-apps/ }))
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /greptile-apps/ }).length).toBe(2)
    )
    fireEvent.click(screen.getAllByRole('button', { name: /greptile-apps/ })[1])
    await waitFor(() =>
      expect(window.api.github.editPr).toHaveBeenCalledWith('example-org/example-wuphftree', 7, {
        removeReviewer: 'greptile-apps'
      })
    )

    fireEvent.click(screen.getByRole('button', { name: /Ready for review/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }))
    await waitFor(() =>
      expect(window.api.github.setPrState).toHaveBeenCalledWith('example-org/example-wuphftree', 7, 'draft')
    )
  })

  it('renders Mermaid and keeps structured description content', async () => {
    render(
      <PullRequestDetail
        pr={{
          number: 7,
          title: 'Diagram',
          state: 'OPEN',
          isDraft: false,
          headRefName: 'feature/pr',
          reviewDecision: null,
          checksState: 'SUCCESS',
          checks: [],
          author: 'example-user',
          updatedAt: '2026-08-29T10:00:00Z',
          url: 'https://github.com/example-org/example-wuphftree/pull/7',
          repo: 'example-org/example-wuphftree',
          body: '```mermaid\nflowchart LR\nA --> B\n```\n\n<details><summary>Files</summary>\n\n| File | Change |\n| --- | --- |\n| a.ts | Updated |\n\n</details>'
        }}
      />
    )

    await waitFor(() => expect(mermaidRun).toHaveBeenCalled())
    expect(document.querySelector('.mermaid')?.textContent).toContain('flowchart LR')
    expect(document.querySelector('.prx-markdown details')).toBeTruthy()
    expect(document.querySelector('.prx-markdown table')).toBeTruthy()
  })
})
