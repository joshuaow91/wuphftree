// Routes text into a session's chat composer from a pane that is NOT its chat —
// same shape and same reason as pickBus (an element picked in the Browser preview).
//
// The Git view used to be a drawer inside ChatPane, so "Address all N" could call an
// onInject prop. It is a pane now, and a companion Git pane can even live in a
// different column, so the prompt has to travel by session id or the review actions
// become dead buttons.

import { createKeyedBus } from './keyedBus'

export const injectBus = createKeyedBus<string>()
