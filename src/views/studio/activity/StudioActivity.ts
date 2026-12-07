import type {
  StudioNodeRunDisplayState,
  StudioRunLifecycleStatus,
} from "../StudioRunPresentationState";

export type StudioActivityPhase =
  | "idle"
  | "queued"
  | "active"
  | "waiting"
  | "done"
  | "cached"
  | "failed"
  | "stopped";

export type StudioEdgeActivityPhase = "idle" | "surging" | "delivered" | "failed";

export type StudioPortActivityPhase = "emitting" | "receiving";

export type StudioNodeActivity = Readonly<{
  phase: StudioActivityPhase;
  label: string;
  detail: string;
  progress: number | null;
}>;

/** @internal Tests assert against this value. */
export const IDLE_NODE_ACTIVITY: StudioNodeActivity = Object.freeze({
  phase: "idle",
  label: "Idle",
  detail: "",
  progress: null,
});

const PHASE_LABELS: Record<StudioActivityPhase, string> = {
  idle: "Idle",
  queued: "Queued",
  active: "Running",
  waiting: "Waiting",
  done: "Done",
  cached: "Cached",
  failed: "Failed",
  stopped: "Stopped",
};

export function activityLabel(phase: StudioActivityPhase): string {
  return PHASE_LABELS[phase];
}

export function isLiveActivityPhase(phase: StudioActivityPhase): boolean {
  return phase === "active" || phase === "waiting";
}

export function isSettledActivityPhase(phase: StudioActivityPhase): boolean {
  return phase === "done" || phase === "cached" || phase === "failed" || phase === "stopped";
}

export function isQuietActivityPhase(phase: StudioActivityPhase): boolean {
  return phase === "idle" || phase === "done" || phase === "cached";
}

export function createNodeActivity(
  phase: StudioActivityPhase,
  options?: { label?: string; detail?: string; progress?: number | null }
): StudioNodeActivity {
  const progress = options?.progress;
  return {
    phase,
    label: options?.label ?? activityLabel(phase),
    detail: String(options?.detail ?? "").trim(),
    progress:
      typeof progress === "number" && Number.isFinite(progress)
        ? Math.min(1, Math.max(0, progress))
        : null,
  };
}

export function nodeActivityFromRunState(
  state: StudioNodeRunDisplayState,
  run: StudioRunLifecycleStatus
): StudioNodeActivity {
  const message = String(state.message || "").trim();
  switch (state.status) {
    case "pending":
      return run === "running" ? createNodeActivity("queued") : IDLE_NODE_ACTIVITY;
    case "running":
      return run === "running"
        ? createNodeActivity("active", { detail: message, progress: state.progress ?? null })
        : createNodeActivity("stopped", { label: "Interrupted", detail: message });
    case "cached":
      return createNodeActivity("cached", { detail: message === "Cache hit" || message === "Cache ready" ? "" : message });
    case "succeeded":
      return createNodeActivity("done", { detail: message === "Completed" ? "" : message });
    case "failed":
      return createNodeActivity("failed", { detail: message });
    case "idle":
    default:
      return IDLE_NODE_ACTIVITY;
  }
}

export type StudioAgentRunActivitySource = Readonly<{
  status: "queued" | "running" | "waiting" | "completed" | "failed" | "stopped" | "interrupted";
  currentActivity: string;
  error?: string;
}>;

export function activityPhaseFromAgentRunStatus(
  status: StudioAgentRunActivitySource["status"]
): StudioActivityPhase {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "active";
    case "waiting":
      return "waiting";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "stopped":
    case "interrupted":
    default:
      return "stopped";
  }
}

export function nodeActivityFromAgentRun(run: StudioAgentRunActivitySource, stale = false): StudioNodeActivity {
  if (stale) return createNodeActivity("stopped", { label: "Stale" });
  const phase = activityPhaseFromAgentRunStatus(run.status);
  const detail = String(run.error || run.currentActivity || "").trim();
  return createNodeActivity(phase, {
    label: run.status === "interrupted" ? "Interrupted" : undefined,
    detail: detail === activityLabel(phase) ? "" : detail,
  });
}

export function activityPhaseFromWorkflowStepStatus(
  status: "pending" | "running" | "completed" | "blocked" | "skipped"
): StudioActivityPhase {
  switch (status) {
    case "running":
      return "active";
    case "completed":
      return "done";
    case "blocked":
      return "waiting";
    case "skipped":
      return "stopped";
    case "pending":
    default:
      return "queued";
  }
}

export function activityPhaseFromWorkflowStatus(
  status: "active" | "waiting" | "needs_input" | "completed" | "stopped"
): StudioActivityPhase {
  switch (status) {
    case "active":
      return "active";
    case "waiting":
    case "needs_input":
      return "waiting";
    case "completed":
      return "done";
    case "stopped":
    default:
      return "stopped";
  }
}

export function edgeActivityFromSource(
  source: StudioActivityPhase,
  run: StudioRunLifecycleStatus
): StudioEdgeActivityPhase {
  if (isLiveActivityPhase(source)) return "surging";
  if (source === "failed") return "failed";
  if ((source === "done" || source === "cached") && run !== "idle") return "delivered";
  return "idle";
}
