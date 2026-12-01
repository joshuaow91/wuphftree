import { terminalBus } from '../lib/terminalBus'

// Open a Claude plan-mode session pointed at a GitHub issue. Shared by the Issues
// tab and the dock's detail modal so the "Investigate & plan" prompt stays
// identical wherever it's launched from.
export async function investigateIssue(
  repo: string,
  number: number,
  title: string,
  cwd: string,
  settings: { mongoUri?: string; ddApiKey?: string } | null | undefined
): Promise<void> {
  const extras: string[] = []
  if (settings?.mongoUri)
    extras.push(
      `A READ-ONLY MongoDB connection string is available for querying data — never write: ${settings.mongoUri}.`
    )
  if (settings?.ddApiKey)
    extras.push('The datadog-mcp MCP tools are available for logs, metrics, traces and RUM.')
  const prompt =
    `Investigate GitHub issue #${number} in ${repo} (https://github.com/${repo}/issues/${number}): ` +
    `"${title.replace(/"/g, '')}". ` +
    `Run \`gh issue view ${number} -R ${repo}\` to read the full description and comments, ` +
    `explore the relevant code, then produce a concrete implementation plan. ${extras.join(' ')}`.trim()
  const command = await window.api.agent.command({ prompt, plan: true })
  terminalBus.open({ cwd, initialCommand: command, label: `plan #${number}` })
}
