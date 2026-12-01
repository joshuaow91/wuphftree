// The summary needs 320px while the conversation keeps a readable ~680px.
// Separate enter/exit widths prevent divider dragging near the cutoff from
// alternating between the rail and overlay on consecutive measurements.
export const SUMMARY_RAIL_ENTER_WIDTH = 1020
export const SUMMARY_RAIL_EXIT_WIDTH = 980

export interface SummaryPresentationState {
  rail: boolean
  pinned: boolean
  overlayOpen: boolean
}

export type SummaryPresentationAction =
  { type: 'resize'; width: number } | { type: 'toggle' } | { type: 'close' }

export const initialSummaryPresentation: SummaryPresentationState = {
  rail: false,
  pinned: false,
  overlayOpen: false
}

// Measure the pane that owns the chat, not the chat's content box. Rail mode adds
// right padding to the chat itself; observing that box made the padding cross the
// breakpoint, remove itself, and repeat while a narrow side workspace was open.
export function summaryMeasurementTarget(chatRoot: HTMLElement): HTMLElement {
  return chatRoot.parentElement ?? chatRoot
}

export function summaryPresentationReducer(
  state: SummaryPresentationState,
  action: SummaryPresentationAction
): SummaryPresentationState {
  if (action.type === 'toggle') {
    return state.rail
      ? { ...state, pinned: !state.pinned }
      : { ...state, overlayOpen: !state.overlayOpen }
  }
  if (action.type === 'close') {
    return state.rail ? { ...state, pinned: false } : { ...state, overlayOpen: false }
  }

  const rail = state.rail
    ? action.width >= SUMMARY_RAIL_EXIT_WIDTH
    : action.width >= SUMMARY_RAIL_ENTER_WIDTH
  if (rail === state.rail) return state
  return { ...state, rail, overlayOpen: false }
}

export function summaryIsVisible(state: SummaryPresentationState): boolean {
  return state.rail ? state.pinned : state.overlayOpen
}
