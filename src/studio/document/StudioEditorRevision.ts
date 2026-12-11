import { isStudioProseFieldPath, mergeStudioText } from './StudioTextMerge';

export class StudioEditorRevision {
  private readonly shown = new Map<string, string>();

  display(field: string, value: unknown): void {
    if (typeof value === 'string') this.shown.set(field, value); else this.shown.delete(field);
  }

  commit(field: string, typed: string, current: unknown): string {
    const shown = this.shown.get(field);
    this.shown.set(field, typed);
    if (!isStudioProseFieldPath(field.startsWith('config:') ? field.slice(7) : field)) return typed;
    if (shown === undefined || typeof current !== 'string' || current === shown || current === typed) return typed;
    return mergeStudioText(shown, typed, current) ?? typed;
  }
}
