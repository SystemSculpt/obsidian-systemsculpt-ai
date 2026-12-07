import type { App } from 'obsidian';

const mutations = new WeakMap<object, Promise<void>>();

export function withVaultFileMutation<T>(app: App, operation: () => Promise<T>): Promise<T> {
  const owner = app.vault.adapter ?? app.vault;
  const pending = (mutations.get(owner) ?? Promise.resolve()).then(operation);
  const settled = pending.then(() => undefined, () => undefined);
  mutations.set(owner, settled);
  void settled.then(() => {
    if (mutations.get(owner) === settled) mutations.delete(owner);
  });
  return pending;
}
