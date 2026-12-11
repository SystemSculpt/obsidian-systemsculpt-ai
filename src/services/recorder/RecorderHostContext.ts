export interface RecorderHostContext {
  host: HTMLElement;
  hostDocument: Document;
  hostWindow: Window;
}

export function resolveRecorderHostContext(configuredHost?: HTMLElement | null): RecorderHostContext {
  const host = configuredHost ?? window.activeDocument?.body ?? document.body;
  const hostDocument = host.ownerDocument;
  const hostWindow = hostDocument.defaultView ?? window;
  return { host, hostDocument, hostWindow };
}
