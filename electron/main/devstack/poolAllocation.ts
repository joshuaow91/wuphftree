export interface PoolAssignment<T> {
  /** Unique reservation identity, such as branch or branch::web-role. */
  owner: string
  /** The running/startup identity used to decide whether this reservation can yield. */
  activityOwner?: string
  value: T
}

export interface PoolAllocation<T> {
  value: T
  /** Activity owner whose complete allocation should be released before reuse. */
  reclaimOwner?: string
}

/** Small FIFO lock for allocation read-modify-write sections. */
export class AllocationLock {
  private tail: Promise<void> = Promise.resolve()

  async run<T>(task: () => Promise<T>): Promise<T> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous
    try {
      return await task()
    } finally {
      release()
    }
  }
}

/**
 * Pick a value from a fixed, pre-registered pool. Free values win. When the pool is
 * full, reuse the oldest recorded assignment whose owner has no running dev stack.
 * Returning null is deliberate: callers must report exhaustion instead of inventing
 * an unregistered hostname or random port.
 */
export function allocateFromPool<T>(
  values: readonly T[],
  assignments: readonly PoolAssignment<T>[],
  owner: string,
  activeOwners: ReadonlySet<string>
): PoolAllocation<T> | null {
  const valid = new Set(values)
  const owned = assignments.find((assignment) => assignment.owner === owner)
  if (owned && valid.has(owned.value)) return { value: owned.value }

  const taken = new Set(assignments.map((assignment) => assignment.value))
  const free = values.find((value) => !taken.has(value))
  if (free !== undefined) return { value: free }

  const reclaim = assignments.find(
    (assignment) =>
      assignment.owner !== owner &&
      valid.has(assignment.value) &&
      !activeOwners.has(assignment.activityOwner ?? assignment.owner)
  )
  return reclaim
    ? { value: reclaim.value, reclaimOwner: reclaim.activityOwner ?? reclaim.owner }
    : null
}
