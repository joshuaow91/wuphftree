import type { PickedElement } from '@shared/types'
import { createKeyedBus } from './keyedBus'

// Routes an element picked in a session's Browser preview to that same session's
// chat composer. Keyed by sessionId so a split's two sessions stay independent.

export const pickBus = createKeyedBus<PickedElement>()
