import { useCallback, useRef, useState } from 'react'

// Modals unmount instantly in React, which kills any CSS exit animation. This
// hook holds a "closing" flag so the overlay can play its exit animation, then
// calls the real onClose once it's finished. Route every dismiss (backdrop click,
// Esc, ✕) through `close` and add the `modal-exit` class while `closing`.
export function useModalClose(
  onClose: () => void,
  ms = 180
): { closing: boolean; close: () => void } {
  const [closing, setClosing] = useState(false)
  const fired = useRef(false)
  const close = useCallback(() => {
    if (fired.current) return
    fired.current = true
    setClosing(true)
    setTimeout(onClose, ms)
  }, [onClose, ms])
  return { closing, close }
}
