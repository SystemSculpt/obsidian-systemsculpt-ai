import type { StudioProjectV1 } from "../../../studio/types";
import { isManagedOutputPlaceholderNode } from "../../../studio/StudioManagedOutputNodes";
import type { StudioRunPresentationState } from "../StudioRunPresentationState";
import type { StudioNodeActivity } from "./StudioActivity";
import { StudioActivityDomApplier, type StudioActivityDomTargets } from "./StudioActivityDomApplier";
import {
  EMPTY_ACTIVITY_SNAPSHOT,
  projectStudioActivity,
  type StudioActivityAgentRun,
  type StudioActivitySnapshot,
} from "./StudioActivityProjector";

export type StudioActivityRunSource = Readonly<{
  list: (projectId: string) => ReadonlyArray<StudioActivityAgentRun>;
  subscribe: (listener: (projectId: string) => void) => () => void;
  isStale: (runId: string) => boolean;
}>;

export type StudioActivityControllerHost = Readonly<{
  getProject: () => StudioProjectV1 | null;
  presentation: Pick<StudioRunPresentationState, "getProgress" | "getNodeState">;
  targets: () => StudioActivityDomTargets;
}>;

export class StudioActivityController {
  private snapshot: StudioActivitySnapshot = EMPTY_ACTIVITY_SNAPSHOT;
  private readonly applier: StudioActivityDomApplier;
  private runs: StudioActivityRunSource | null = null;
  private detachRuns: (() => void) | null = null;
  private visible = true;

  constructor(private readonly host: StudioActivityControllerHost) {
    this.applier = new StudioActivityDomApplier(host.targets);
  }

  bind(runs: StudioActivityRunSource): void {
    this.detachRuns?.();
    this.detachRuns = null;
    this.runs = runs;
    this.subscribeRuns();
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.detachRuns?.();
    this.detachRuns = null;
    this.subscribeRuns();
  }

  private subscribeRuns(): void {
    if (!this.visible || !this.runs) return;
    this.detachRuns = this.runs.subscribe((projectId) => {
      if (this.host.getProject()?.projectId === projectId) this.refresh();
    });
  }

  dispose(): void {
    this.detachRuns?.();
    this.detachRuns = null;
    this.runs = null;
  }

  reset(): void {
    this.snapshot = EMPTY_ACTIVITY_SNAPSHOT;
    this.applier.reset();
  }

  getNodeActivity(nodeId: string): StudioNodeActivity | undefined {
    return this.snapshot.nodes.get(nodeId);
  }

  project(): StudioActivitySnapshot {
    const project = this.host.getProject();
    if (!project) {
      this.snapshot = EMPTY_ACTIVITY_SNAPSHOT;
      return this.snapshot;
    }
    const placeholders = new Set(project.graph.nodes.filter(isManagedOutputPlaceholderNode).map(node => node.id));
    this.snapshot = projectStudioActivity({
      graph: project.graph,
      runStatus: this.host.presentation.getProgress().status,
      getNodeRunState: (nodeId) => this.host.presentation.getNodeState(nodeId),
      agentRuns: this.runs?.list(project.projectId) ?? [],
      isPlaceholder: (nodeId) => placeholders.has(nodeId),
      isStaleAgentRun: (runId) => this.runs?.isStale(runId) ?? false,
    });
    return this.snapshot;
  }

  apply(): void {
    this.applier.apply(this.snapshot);
  }

  refresh(): void {
    if (!this.visible) return;
    this.project();
    this.apply();
  }
}
