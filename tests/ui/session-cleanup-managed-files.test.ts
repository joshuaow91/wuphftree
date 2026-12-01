import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

import { isOnlyManagedRuntimeChange } from '../../electron/main/session/sessionCleanup'

describe('managed runtime cleanup changes', () => {
  it('ignores only WUPHFtree credential flips and hook blocks', () => {
    expect(
      isOnlyManagedRuntimeChange(
        '.env.local',
        'VITE_WORKOS_CLIENT_ID=dev\n# VITE_WORKOS_CLIENT_ID=prod\nKEEP=1',
        '# VITE_WORKOS_CLIENT_ID=dev\nVITE_WORKOS_CLIENT_ID=prod\nKEEP=1'
      )
    ).toBe(true)
    expect(
      isOnlyManagedRuntimeChange(
        'server/src/main/resources/application-development.properties',
        'example.values.workosApiKey=dev\n#example.values.workosApiKey=prod\nkeep=yes',
        '#example.values.workosApiKey=dev\nexample.values.workosApiKey=prod\nkeep=yes'
      )
    ).toBe(true)
    expect(
      isOnlyManagedRuntimeChange(
        '.husky/pre-commit',
        '#!/bin/sh\nnpm test\n',
        '#!/bin/sh\n# >>> wuphftree:vite-dev-proxy-guard >>>\nmanaged\n# <<< wuphftree:vite-dev-proxy-guard <<<\nnpm test\n'
      )
    ).toBe(true)
    expect(
      isOnlyManagedRuntimeChange(
        '.env.local',
        'VITE_WORKOS_CLIENT_ID=dev\nKEEP=1',
        '# VITE_WORKOS_CLIENT_ID=dev\nKEEP=changed'
      )
    ).toBe(false)
  })
})
