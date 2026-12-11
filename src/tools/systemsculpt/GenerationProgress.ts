
export type GenerationProgress = Readonly<{
  startedAt: number;
  status?: string;
  typicalDurationMs?: number;
  step?: string;
}>;

const running = new Map<string, GenerationProgress>();
const holders = new Map<string, number>();

export function generationKey(tool: string, args: Readonly<Record<string, unknown>>): string | null {
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if ((tool === "generate_image" || tool === "generate_video") && prompt) return `${tool}\n${prompt}`;
  const path = typeof args.path === "string" ? args.path.trim() : "";
  if (tool === "studio_run_workflow" && path) return `${tool}\n${path}\n${typeof args.node_id === "string" ? args.node_id.trim() : ""}`;
  return null;
}

export function beginGeneration(key: string | null, now = Date.now()): () => void {
  if (!key) return () => undefined;
  if (!running.has(key)) running.set(key, { startedAt: now });
  holders.set(key, (holders.get(key) ?? 0) + 1);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const left = (holders.get(key) ?? 1) - 1;
    if (left > 0) { holders.set(key, left); return; }
    holders.delete(key);
    running.delete(key);
  };
}

export function updateGeneration(key: string | null, patch: Partial<Omit<GenerationProgress, "startedAt">>): void {
  const current = key ? running.get(key) : undefined;
  if (key && current) running.set(key, { ...current, ...patch });
}

export function generationProgress(key: string | null): GenerationProgress | undefined {
  return key ? running.get(key) : undefined;
}
