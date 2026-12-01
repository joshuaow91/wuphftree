/** Structural equality for small IPC snapshots made only of JSON data. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
