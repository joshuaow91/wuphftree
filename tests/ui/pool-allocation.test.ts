import { describe, expect, it, vi } from 'vitest'
import { allocateFromPool, AllocationLock } from '../../electron/main/devstack/poolAllocation'
import { DevStackService } from '../../electron/main/devstack/DevStackService'

describe('fixed dev-stack pool allocation', () => {
  it('uses the first free registered slot', () => {
    expect(
      allocateFromPool(
        ['wt-1', 'wt-2', 'wt-3'],
        [{ owner: 'feature/one', value: 'wt-1' }],
        'feature/new',
        new Set(['feature/one'])
      )
    ).toEqual({ value: 'wt-2' })
  })

  it('reuses an inactive owner instead of generating a fallback', () => {
    expect(
      allocateFromPool(
        ['wt-1', 'wt-2'],
        [
          { owner: 'feature/old', value: 'wt-1' },
          { owner: 'feature/live', value: 'wt-2' }
        ],
        'feature/new',
        new Set(['feature/live'])
      )
    ).toEqual({ value: 'wt-1', reclaimOwner: 'feature/old' })
  })

  it('never evicts an active owner or returns an unregistered value', () => {
    expect(
      allocateFromPool(
        [5174, 5175],
        [
          { owner: 'feature/one', value: 5174 },
          { owner: 'feature/two', value: 5175 }
        ],
        'feature/new',
        new Set(['feature/one', 'feature/two'])
      )
    ).toBeNull()
  })

  it('replaces a persisted fallback with a valid pool value', () => {
    expect(
      allocateFromPool(
        ['wt-1'],
        [{ owner: 'feature/new', value: 'feature-new-dashweb' }],
        'feature/new',
        new Set()
      )
    ).toEqual({ value: 'wt-1' })
  })

  it('gives dashboard and form on the same branch different hostnames', () => {
    expect(
      allocateFromPool(
        ['wt-1', 'wt-2'],
        [
          {
            owner: 'feature/shared::dashWeb',
            activityOwner: 'feature/shared',
            value: 'wt-1'
          }
        ],
        'feature/shared::formWeb',
        new Set(['feature/shared'])
      )
    ).toEqual({ value: 'wt-2' })
  })

  it('serializes concurrent reservation read-modify-write operations', async () => {
    const lock = new AllocationLock()
    const reserved: number[] = []
    const reserve = (owner: string): Promise<number> =>
      lock.run(async () => {
        const allocation = allocateFromPool(
          [5174, 5175],
          reserved.map((value, index) => ({ owner: `owner-${index}`, value })),
          owner,
          new Set()
        )
        await Promise.resolve()
        if (!allocation) throw new Error('unexpected exhaustion')
        reserved.push(allocation.value)
        return allocation.value
      })

    await expect(Promise.all([reserve('feature/one'), reserve('feature/two')])).resolves.toEqual([
      5174, 5175
    ])
  })

  it('keeps a restarting branch active before removing its previous stack', async () => {
    const service = new DevStackService() as unknown as {
      activate(repo: string, cwd: string): Promise<void>
      serviceFor: ReturnType<typeof vi.fn>
      branchFor: ReturnType<typeof vi.fn>
      stop: ReturnType<typeof vi.fn>
      activeBranches(): Set<string>
    }
    let resolveBranch!: (branch: string) => void
    const branch = new Promise<string>((resolve) => {
      resolveBranch = resolve
    })
    service.serviceFor = vi.fn(() => ({ repo: 'example_dashboard', command: 'npm run dev' }))
    service.branchFor = vi.fn(() => branch)
    service.stop = vi.fn(() => {
      expect(service.activeBranches()).toContain('feature/restarting')
      throw new Error('stop reached')
    })

    const activation = service.activate('example_dashboard', '/tmp/restarting')
    await Promise.resolve()
    expect(service.stop).not.toHaveBeenCalled()

    resolveBranch('feature/restarting')
    await expect(activation).rejects.toThrow('stop reached')
    expect(service.stop).toHaveBeenCalledOnce()
    expect(service.activeBranches()).not.toContain('feature/restarting')
  })

  it('does not finish stopping a stack until its listening port is closed', async () => {
    const service = new DevStackService() as unknown as {
      running: Map<string, unknown>
      freePort: ReturnType<typeof vi.fn>
      forget: ReturnType<typeof vi.fn>
      stop(cwd: string): Promise<void>
    }
    let closePort!: () => void
    service.freePort = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          closePort = resolve
        })
    )
    service.forget = vi.fn()
    service.running.set('/tmp/worktree', {
      service: { repo: 'example_server' },
      cwd: '/tmp/worktree',
      branch: 'feature/test',
      ports: { api: 8081 },
      port: 8081,
      url: 'http://localhost:8081',
      proc: {},
      log: '',
      startedAt: Date.now(),
      ready: true
    })

    const stopping = service.stop('/tmp/worktree')
    await Promise.resolve()
    expect(service.forget).not.toHaveBeenCalled()

    closePort()
    await stopping
    expect(service.freePort).toHaveBeenCalledWith(8081)
    expect(service.forget).toHaveBeenCalledWith('/tmp/worktree')
  })

  it('does not kill a reused port when the listener is outside the recorded worktree', async () => {
    const service = new DevStackService() as unknown as {
      loadRecords: () => Map<string, unknown>
      listenerPids: ReturnType<typeof vi.fn>
      belongsTo: ReturnType<typeof vi.fn>
      freePort: ReturnType<typeof vi.fn>
      forget: ReturnType<typeof vi.fn>
      reapStale(): Promise<void>
    }
    service.loadRecords = () =>
      new Map([
        [
          '/tmp/old-worktree',
          {
            repo: 'example_server',
            cwd: '/tmp/old-worktree',
            branch: 'feature/old',
            port: 8082,
            pid: 100,
            startedAt: 1
          }
        ]
      ])
    service.listenerPids = vi.fn(async () => [200])
    service.belongsTo = vi.fn(async () => false)
    service.freePort = vi.fn()
    service.forget = vi.fn()

    await service.reapStale()

    expect(service.freePort).not.toHaveBeenCalled()
    expect(service.forget).toHaveBeenCalledWith('/tmp/old-worktree')
  })
})
