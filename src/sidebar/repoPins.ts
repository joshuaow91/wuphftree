const PIN_KEY = 'harness:pinnedRepos'

export function loadRepoPins(): string[] {
  try {
    const saved = localStorage.getItem(PIN_KEY)
    if (saved) return JSON.parse(saved) as string[]
  } catch {
    /* use defaults */
  }
  return []
}

export function toggledRepoPins(pins: string[], name: string): string[] {
  const next = pins.includes(name) ? pins.filter((repo) => repo !== name) : [...pins, name]
  try {
    localStorage.setItem(PIN_KEY, JSON.stringify(next))
  } catch {
    /* in-memory pins still work */
  }
  return next
}
