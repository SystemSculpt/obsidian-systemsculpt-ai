import { requireApiVersion, type App } from "obsidian";

const DEVICE_KEY = "systemsculpt-studio-device";
const devices = new WeakMap<object, StudioDevice>();

export type StudioDevice = Readonly<{ id: string; persistent: boolean }>;

export function studioDevice(app: App): StudioDevice {
  const known = devices.get(app);
  if (known) return known;
  let id = "", persistent = false;
  try {
    if (requireApiVersion("1.8.7")) {
      const stored: unknown = app.loadLocalStorage(DEVICE_KEY);
      if (typeof stored === "string" && /^[0-9a-f]{12}$/.test(stored)) { id = stored; persistent = true; }
    }
  } catch { /* empty */ }
  if (!id) {
    id = Array.from({length: 12}, () => Math.floor(Math.random() * 16).toString(16)).join("");
    try { if (requireApiVersion("1.8.7")) { app.saveLocalStorage(DEVICE_KEY, id); persistent = true; } } catch { /* empty */ }
  }
  const device = { id, persistent };
  devices.set(app, device);
  return device;
}
