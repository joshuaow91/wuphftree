import type { FeatureTarget } from './featureActions'

export function readyWebApps(f: FeatureTarget): { repo: string; url: string }[] {
  const server = f.entries.find((entry) => entry.repo === 'example_server')
  if (server && !server.servingReady) return []
  return f.entries
    .filter(
      (entry) =>
        (entry.repo === 'example_dashboard' || entry.repo === 'example_form') &&
        entry.servingPort != null &&
        entry.servingReady
    )
    .map((entry) => ({
      repo: entry.repo,
      url: entry.servingUrl ?? `http://localhost:${entry.servingPort}`
    }))
}
