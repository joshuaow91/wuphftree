class ResizeObserverMock {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class CSSStyleSheetMock {
  replaceSync(): void {}
}

globalThis.ResizeObserver ??= ResizeObserverMock as typeof ResizeObserver
globalThis.CSSStyleSheet ??= CSSStyleSheetMock as typeof CSSStyleSheet
if (!CSSStyleSheet.prototype.replaceSync) CSSStyleSheet.prototype.replaceSync = () => undefined
