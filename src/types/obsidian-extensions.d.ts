
import 'obsidian';

declare global {
  interface Element {
    createEl<K extends keyof HTMLElementTagNameMap>(tag: K, options?: string | Partial<Record<string, unknown>>): HTMLElementTagNameMap[K];
    addClass(cls: string): this;
    removeClass(cls: string): this;
    setAttr(attr: string, value: string): this;
    createDiv(opts?: string | Partial<Record<string, unknown>>): HTMLDivElement;
    createSpan(opts?: string | Partial<Record<string, unknown>>): HTMLSpanElement;
    empty(): this;
    toggleClass(cls: string, force?: boolean): this;
  }

  namespace NodeJS {
    interface Timeout {
      ref?(): void;
      unref?(): void;
    }
  }
}

export type TimerHandle = ReturnType<typeof setTimeout>;

export {};