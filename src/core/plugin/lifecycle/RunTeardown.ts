import { Component } from "obsidian";

export function registerRunTeardown(owner: Component, teardown: () => void): () => void {
  const run = owner.addChild(new Component());
  let released = false;
  run.register(() => {
    if (!released) teardown();
  });
  return () => {
    if (released) return;
    released = true;
    owner.removeChild(run);
  };
}
