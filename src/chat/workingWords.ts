// Whimsical stand-ins for the generic "Working", like the Claude terminal's rotating
// verbs.
//
// ONLY the generic fallback is replaced. When the agent is reasoning the line still says
// "Thinking", and while a tool runs it still says "Bash" or "WebSearch" — those are real
// information, and trading them for a joke would make the pane cuter and less useful.
// "Working" is the one state that already told you nothing.
//
// Gerunds only, so it reads the same as the states it stands in for. A few are
// dealership-flavoured on purpose — this app only ever runs at Example.
export const WORKING_WORDS: readonly string[] = [
  'Churning',
  'Percolating',
  'Noodling',
  'Simmering',
  'Marinating',
  'Tinkering',
  'Puttering',
  'Whirring',
  'Cogitating',
  'Ruminating',
  'Untangling',
  'Wrangling',
  'Spelunking',
  'Yak-shaving',
  'Bikeshedding',
  'Reticulating splines',
  'Consulting the DMS',
  'Negotiating with git',
  'Herding worktrees',
  'Rummaging',
  'Chewing',
  'Brewing',
  'Fermenting',
  'Kneading',
  'Whittling',
  'Tumbling',
  'Rearranging the sock drawer',
  'Waiting on the dealership',
  'Bribing the linter',
  'Doing the needful'
]

/** How long each word holds before the next one. Long enough to read, short enough to
 *  notice on a slow turn — and derived from elapsed time, so it needs no timer of its
 *  own and cannot flicker on an unrelated re-render. */
const HOLD_S = 12

/**
 * Pick the word for this moment. `seed` keeps two panes from marching in lockstep, and
 * the index advances with elapsed seconds so the same turn always shows the same word at
 * the same second — a re-render never reshuffles it.
 */
export function workingWord(elapsedS: number, seed: number): string {
  const i = Math.floor(elapsedS / HOLD_S) + seed
  return WORKING_WORDS[((i % WORKING_WORDS.length) + WORKING_WORDS.length) % WORKING_WORDS.length]
}
