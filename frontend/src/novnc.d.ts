// @novnc/novnc ships no TypeScript declarations — this is a minimal ambient module covering
// just the RFB API surface BrowserLiveView.tsx actually uses.
declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string, options?: Record<string, unknown>);
    scaleViewport: boolean;
    resizeSession: boolean;
    disconnect(): void;
  }
}
