import { admitStudioProjectText, validateStudioProjectDocument } from "../StudioProjectAdmission";
import type { DataAdapter } from "obsidian";
import { parseStudioProject, serializeStudioProject } from "../schema";
import type { StudioProjectV1 } from "../types";
import { reconcileStudioProject, type StudioProjectReconciliation } from "../StudioProjectReconciliation";
import { cloneStudioProjectSnapshot } from "../StudioProjectSnapshots";
import { resolveStudioEntry, type StudioEntryResolution } from "../StudioEntry";
import { deriveStudioAssetsDir, deriveStudioPolicyPath } from "../paths";
import { RETIRED_STUDIO_NODE_KINDS } from "../StudioGraphMigrations";
import { sha256HexFromArrayBuffer } from "../../utils/sha256";
import { entitiesToProject, projectToEntities, type StudioProjectEntities } from "./StudioProjectEntities";
import {
  cloneStudioClock, emptyStudioClock, mergeStudioExternalEntities, mergeStudioTombstones, newestStudioClockStamp,
  pruneStudioClock, readStudioMergeBlock, recordStudioChanges, studioMergeBlock,
  type StudioDocumentClockState, type StudioHybridClock, type StudioPendingBase,
} from "./StudioDocumentClock";
import { studioDocumentFileStamp, writeStudioDocumentAtomically } from "./StudioDocumentAtomicWrite";

type Accepted = {
  source: string;
  text: string;
  project: StudioProjectV1;
  entities: StudioProjectEntities;
  clock: StudioDocumentClockState;
  at: string;
  pending: Map<string, StudioPendingBase>;
  legacy: boolean;
  documentState: boolean;
  rewrite: boolean;
  readOnlyReason?: string;
  fileStamp?: string;
};
const accepted = new WeakMap<object, Map<string, Accepted>>();
const revisions = new WeakMap<object, Map<string, Map<string, string>>>();
const tails = new WeakMap<object, Map<string, Promise<unknown>>>();
const MAX_REVISIONS = 16, MAX_REVISION_CHARS = 4_000_000;
export type StudioDocumentEdit = {entityId: string; kind?: "set" | "create" | "delete" | "restore"; path?: string[]; value?: unknown; remove?: boolean};
export type StudioDocumentReconciliation = StudioProjectReconciliation & {source: string; readOnlyReason?: string};
export type StudioDocumentEditResult = StudioDocumentReconciliation & {revision: string};
export type StudioLegacyOriginalCopy = Readonly<{projectPath: string; copyPath: string; retiredNodes: readonly Readonly<{title: string; kind: string}>[]}>;
const LEGACY_ORIGINAL_SUFFIX = "-v1-original.json";
const DOCUMENT_STATE_ORIGINAL_SUFFIX = "-document-state-original.json";
const RESERVED_KEYS = ["__proto__", "constructor", "prototype"];
class StudioWriteRace extends Error {}
class StudioOriginalCopyError extends Error {}

function hasAmbiguousStudioEndpoints(project: StudioProjectV1): boolean {
  const ids = new Set(project.graph.nodes.map(node => node.id));
  return project.graph.edges.some(edge => ids.has(`${edge.fromNodeId}.${edge.fromPortId}`) || ids.has(`${edge.toNodeId}.${edge.toPortId}`));
}

export function readStudioProjectFile(raw: string, projectPath: string): {record: Record<string, unknown>; project: StudioProjectV1} {
  const { record, project } = admitStudioProjectText(raw, { projectPath });
  project.permissionsRef = {...project.permissionsRef, policyPath: deriveStudioPolicyPath(projectPath)};
  return { record, project };
}

/**
 * An agent revision: the SHA-256 of the canonical document text.
 * @internal Unit-tested directly.
 */
export async function studioDocumentRevision(text: string): Promise<string> {
  return sha256HexFromArrayBuffer(new TextEncoder().encode(text).buffer);
}

export class StudioProjectDocument {
  private readonly cache: Map<string, Accepted>;
  private readonly clock: StudioHybridClock;
  private readonly onLegacyOriginalCopied?: (copy: StudioLegacyOriginalCopy) => void;
  private readonly onMergeNotice?: (projectPath: string, message: string) => void;
  constructor(private readonly adapter: DataAdapter, private readonly path: string, options: {
    clock: StudioHybridClock;
    onLegacyOriginalCopied?: (copy: StudioLegacyOriginalCopy) => void;
    onMergeNotice?: (projectPath: string, message: string) => void;
  }) {
    let cache = accepted.get(adapter); if (!cache) {cache = new Map(); accepted.set(adapter, cache);} this.cache = cache;
    this.clock = options.clock;
    this.onLegacyOriginalCopied = options.onLegacyOriginalCopied;
    this.onMergeNotice = options.onMergeNotice;
  }
  async forget(): Promise<void> {
    await this.exclusive(async () => {
      this.cache.delete(this.path);
      revisions.get(this.adapter)?.delete(this.path);
    });
  }
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    let paths = tails.get(this.adapter); if (!paths) {paths = new Map(); tails.set(this.adapter, paths);}
    const queues = paths;
    const run = async (): Promise<T> => {
      let key = this.path;
      try { key = (await this.entry()).path; } catch {}
      const task = (queues.get(key) || Promise.resolve()).catch(() => undefined).then(async () => {
        for (let attempt = 0; ; attempt++) {
          try { return await operation(); } catch (error) { if (!(error instanceof StudioWriteRace) || attempt >= 7) throw error; }
        }
      });
      queues.set(key, task);
      return task.finally(() => {if (queues.get(key) === task) queues.delete(key);});
    };
    return run();
  }
  private revisions(): Map<string, string> {
    let paths = revisions.get(this.adapter); if (!paths) {paths = new Map(); revisions.set(this.adapter, paths);}
    let texts = paths.get(this.path); if (!texts) {texts = new Map(); paths.set(this.path, texts);}
    return texts;
  }
  private async handOut(text: string): Promise<string> {
    const revision = await studioDocumentRevision(text), texts = this.revisions();
    texts.delete(revision); texts.set(revision, text);
    let chars = 0;
    for (const kept of texts.values()) chars += kept.length;
    for (const [oldest, kept] of texts) {
      if (texts.size <= 1 || (texts.size <= MAX_REVISIONS && chars <= MAX_REVISION_CHARS)) break;
      texts.delete(oldest); chars -= kept.length;
    }
    return revision;
  }
  private revisionText(revision: string): string | undefined {
    const texts = this.revisions(), text = texts.get(revision);
    if (text !== undefined) { texts.delete(revision); texts.set(revision, text); }
    return text;
  }
  getReadOnlyReason(): string | undefined { return this.cache.get(this.path)?.readOnlyReason; }
  assertWritable(): void {
    const reason = this.getReadOnlyReason();
    if (reason) throw new Error(reason);
  }
  private async entry(): Promise<StudioEntryResolution> {
    const value = this.cache.get(this.path);
    if (value?.fileStamp && await studioDocumentFileStamp(this.adapter, this.path) === value.fileStamp) return {path: this.path, raw: value.source};
    return resolveStudioEntry(this.adapter, this.path);
  }
  private async publish(entry: StudioEntryResolution, value: Accepted, published: Accepted): Promise<boolean> {
    const next = published.source;
    if (next !== entry.raw) {
      try {
        if (value.legacy && !await this.keepOriginal(entry, LEGACY_ORIGINAL_SUFFIX)) return false;
        if (value.documentState && !await this.keepOriginal(entry, DOCUMENT_STATE_ORIGINAL_SUFFIX)) return false;
      } catch (error) {
        if (!value.legacy) throw error;
        value.readOnlyReason = `This project is open read-only because Studio couldn't save an original copy in ${deriveStudioAssetsDir(this.path)}/legacy. The project file is unchanged. Make that folder writable, then choose Try again.`;
        throw new StudioOriginalCopyError(value.readOnlyReason);
      }
    }
    const written = await writeStudioDocumentAtomically(this.adapter, entry.path, entry.raw, next, entry.raw === value.source ? value.fileStamp : undefined);
    if (!written) return false;
    published.fileStamp = entry.entryRaw === undefined ? written.fileStamp ?? undefined : undefined;
    return true;
  }
  private async keepOriginal(entry: StudioEntryResolution, suffix: string): Promise<boolean> {
    const original = await this.adapter.readBinary(entry.path), bytes = new Uint8Array(original);
    if (await this.adapter.read(entry.path) !== entry.raw) return false;
    const folder = `${deriveStudioAssetsDir(this.path)}/legacy`;
    if (await this.adapter.exists(folder)) {
      for (const file of (await this.adapter.list(folder)).files) {
        if (!file.endsWith(suffix)) continue;
        if (suffix === DOCUMENT_STATE_ORIGINAL_SUFFIX) return true;
        const kept = new Uint8Array(await this.adapter.readBinary(file));
        if (kept.length === bytes.length && kept.every((byte, index) => byte === bytes[index])) return true;
      }
    }
    await this.ensureFolder(folder);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    let copyPath = `${folder}/${stamp}${suffix}`;
    for (let index = 2; await this.adapter.exists(copyPath); index++) copyPath = `${folder}/${stamp}-${index}${suffix}`;
    await this.adapter.writeBinary(copyPath, original);
    const retiredNodes = suffix === LEGACY_ORIGINAL_SUFFIX
      ? parseStudioProject(entry.raw).graph.nodes.filter(node => RETIRED_STUDIO_NODE_KINDS.has(node.kind)).map(node => ({title: node.title.trim() || node.kind, kind: node.kind}))
      : [];
    this.onLegacyOriginalCopied?.({projectPath: this.path, copyPath, retiredNodes});
    return true;
  }
  private async ensureFolder(folder: string): Promise<void> {
    let current = "";
    for (const part of folder.split("/")) { current = current ? `${current}/${part}` : part; if (!await this.adapter.exists(current)) { try { await this.adapter.mkdir(current); } catch (error) { if (!await this.adapter.exists(current)) throw error; } } }
  }
  private async bytes(project: StudioProjectV1, text: string, clock: StudioDocumentClockState, at: string): Promise<string> {
    return serializeStudioProject(project, studioMergeBlock(clock, at, await studioDocumentRevision(text)));
  }
  private async successor(from: Accepted, project: StudioProjectV1, text: string): Promise<Accepted> {
    const entities = projectToEntities(project), clock = cloneStudioClock(from.clock), now = () => this.clock.now();
    const pending = new Map(from.pending);
    recordStudioChanges(clock, from.entities, entities, now, pending);
    pruneStudioClock(clock, new Set(Object.keys(entities)), this.clock.wallNow());
    const at = now();
    return {source: await this.bytes(project, text, clock, at), text, project, entities, clock, at, pending, legacy: false, documentState: false, rewrite: false};
  }
  private canonical(template: StudioProjectV1, content: StudioProjectV1): {project: StudioProjectV1; text: string} {
    return this.validatedContent(template, parseStudioProject(serializeStudioProject(content)));
  }
  private normalizedContent(template: StudioProjectV1, content: StudioProjectV1): {project: StudioProjectV1; text: string} {
    return hasAmbiguousStudioEndpoints(content) ? this.canonical(template, content) : this.validatedContent(template, content);
  }
  private validatedContent(template: StudioProjectV1, content: StudioProjectV1): {project: StudioProjectV1; text: string} {
    const project = {...template, name: content.name, graph: content.graph, diagram: content.diagram};
    validateStudioProjectDocument(project);
    return {project, text: serializeStudioProject(project)};
  }
  private async import(raw: string): Promise<Accepted> {
    const previous = this.cache.get(this.path);
    if (previous && previous.source === raw) return previous;
    const {record, project: candidate} = readStudioProjectFile(raw, this.path);
    if (previous && previous.project.projectId !== candidate.projectId) throw new Error("The edited file belongs to another Studio project.");
    const legacy = String(record.schema ?? "").trim() !== "studio.project.v2";
    const documentState = !legacy && Object.prototype.hasOwnProperty.call(record, "document");
    const block = legacy ? null : readStudioMergeBlock(record.merge);
    if (block) { this.clock.observe(block.at); this.clock.observe(newestStudioClockStamp(block)); }
    const incoming = projectToEntities(candidate);
    const notices: string[] = [];
    let clock: StudioDocumentClockState, merged: StudioProjectEntities | null = null, rewrite = false;
    let pending = new Map<string, StudioPendingBase>();
    if (!previous) {
      clock = block ? cloneStudioClock(block) : emptyStudioClock();
    } else if (block ? block.at === previous.at : !documentState) {
      clock = cloneStudioClock(previous.clock);
      pending = previous.pending;
      recordStudioChanges(clock, previous.entities, incoming, () => this.clock.now(), pending);
    } else {
      clock = cloneStudioClock(previous.clock);
      if (block) clock.deleted = mergeStudioTombstones(clock.deleted, block.deleted);
      const merge = mergeStudioExternalEntities({
        local: previous.entities, incoming, clock, tombstones: clock.deleted,
        writer: block ? {kind: "stamped", stamps: block.stamps, at: block.at} : {kind: "undated"},
        pending: previous.pending, now: () => this.clock.now(),
      });
      merged = merge.entities;
      if (!block && merge.kept) {
        notices.push(`SystemSculpt 6.10 on another device changed this project. Studio kept ${merge.kept === 1 ? "1 change" : `${merge.kept} changes`} made on this device; update SystemSculpt on every device.`);
      }
      if (merged && merge.dropped) notices.push(`Studio left out ${merge.dropped === 1 ? "1 deleted item" : `${merge.dropped} deleted items`} that an older copy of this file still contained. Use Undo to bring back a deletion.`);
    }
    let result = candidate;
    if (merged) {
      try { result = this.normalizedContent(candidate, entitiesToProject(merged, candidate)).project; rewrite = true; }
      catch {
        clock = block ? cloneStudioClock(block) : cloneStudioClock(previous!.clock);
        notices.push("Studio could not combine this device's changes with a copy of this file from elsewhere and kept the file's version.");
      }
    }
    const {project, text} = legacy || hasAmbiguousStudioEndpoints(result)
      ? this.canonical(candidate, result)
      : {project: result, text: serializeStudioProject(result)};
    const entities = projectToEntities(project);
    pruneStudioClock(clock, new Set(Object.keys(entities)), this.clock.wallNow());
    if (previous && block && block.at !== previous.at) {
      rewrite ||= JSON.stringify(studioMergeBlock(clock, block.at, block.canvas)) !== JSON.stringify(studioMergeBlock(block, block.at, block.canvas));
    }
    const next: Accepted = {source: raw, text, project, entities, clock, at: block?.at ?? "", pending, rewrite, legacy, documentState};
    this.cache.set(this.path, next);
    for (const notice of notices) this.onMergeNotice?.(this.path, notice);
    return next;
  }
  private async republish(entry: StudioEntryResolution, value: Accepted): Promise<Accepted> {
    const at = this.clock.now();
    const next: Accepted = {...value, source: await this.bytes(value.project, value.text, value.clock, at), at, legacy: false, documentState: false, rewrite: false, readOnlyReason: undefined, fileStamp: undefined};
    if (!await this.publish(entry, value, next)) throw new StudioWriteRace("Studio file changed during reconciliation; the edit remains pending.");
    this.cache.set(this.path, next);
    return next;
  }
  private async refreshLocked(): Promise<{value: Accepted; conflicts: string[]}> {
    const entry = await this.entry();
    let value: Accepted;
    try { value = await this.import(entry.raw); }
    catch (error) {
      const previous = this.cache.get(this.path);
      if (!previous) throw new Error(`Studio couldn't read this project file: ${error instanceof Error ? error.message : String(error)}`);
      return {value: previous, conflicts: ["Studio is waiting for a complete valid file edit. Your open document remains intact."]};
    }
    if (value.legacy || value.rewrite) {
      try { value = await this.republish(entry, value); }
      catch (error) {
        if (!(error instanceof StudioOriginalCopyError)) throw error;
      }
    }
    return {value, conflicts: []};
  }
  async refresh(): Promise<StudioDocumentReconciliation> {
    return this.exclusive(async () => {
      const {value, conflicts} = await this.refreshLocked();
      return {project: cloneStudioProjectSnapshot(value.project), conflicts, source: value.source, readOnlyReason: value.readOnlyReason};
    });
  }
  async assertIdentity(id?: string): Promise<void> {
    const value = this.cache.get(this.path) || (await this.exclusive(() => this.refreshLocked())).value;
    this.assertWritable();
    if (id !== undefined && value.project.projectId !== id) throw new Error("Studio project identity mismatch.");
  }
  async source(): Promise<string> {
    return this.cache.get(this.path)?.source ?? this.exclusive(async () => (await this.refreshLocked()).value.source);
  }
  async read(): Promise<StudioProjectReconciliation & {revision: string}> {
    return this.exclusive(async () => {
      const {value, conflicts} = await this.refreshLocked();
      return {project: cloneStudioProjectSnapshot(value.project), conflicts, revision: await this.handOut(value.text)};
    });
  }
  async save(project: StudioProjectV1, options?: {onBeforeProjectWrite?: (raw: string) => void; baseProject?: StudioProjectV1}): Promise<StudioProjectReconciliation> {
    return this.exclusive(async () => {
      const entry = await this.entry();
      const current = await this.import(entry.raw);
      this.assertWritable();
      const base = options?.baseProject;
      const merged = !base || serializeStudioProject(base) === current.text
        ? {project, conflicts: [] as string[]}
        : reconcileStudioProject(base, project, current.project);
      const {project: saved, text} = this.canonical(current.project, merged.project);
      const next = await this.successor(current, saved, text);
      options?.onBeforeProjectWrite?.(next.source);
      if (!await this.publish(entry, current, next)) throw new StudioWriteRace("Another writer changed the Studio file; your edit is still pending and will be rebased on retry.");
      this.cache.set(this.path, next);
      return {project: cloneStudioProjectSnapshot(saved), conflicts: merged.conflicts};
    });
  }
  async edit(revision: string, edits: StudioDocumentEdit[]): Promise<StudioDocumentEditResult> {
    return this.exclusive(async () => {
      const entry = await this.entry();
      const current = await this.import(entry.raw);
      this.assertWritable();
      const latest = revision === await studioDocumentRevision(current.text);
      const basisText = latest ? current.text : this.revisionText(revision);
      if (basisText === undefined) throw new Error("This Studio revision is no longer available. Read the document again and retry.");
      const basis = latest ? current.project : parseStudioProject(basisText);
      if (!Array.isArray(edits) || edits.length > 1000) throw new Error("Provide at most 1,000 scoped edits.");
      const before = projectToEntities(basis);
      const after = applyStudioDocumentEdits(before, edits, current.clock.deleted);
      const candidate = entitiesToProject(after, current.project);
      let content = candidate;
      if (!latest) {
        const merged = reconcileStudioProject(basis, candidate, current.project);
        if (merged.conflicts.length) throw new Error(`Studio changed ${merged.conflicts.join(", ")} after this revision. Read the document again and retry.`);
        content = merged.project;
      }
      const {project, text} = latest
        ? this.normalizedContent(current.project, content)
        : this.canonical(current.project, content);
      const next = await this.successor(current, project, text);
      if (!await this.publish(entry, current, next)) throw new StudioWriteRace("Studio file changed during the edit; retry with the same revision and edits.");
      this.cache.set(this.path, next);
      return {project: cloneStudioProjectSnapshot(project), conflicts: [], source: next.source, revision: await this.handOut(text)};
    });
  }
}

function applyStudioDocumentEdits(before: StudioProjectEntities, edits: StudioDocumentEdit[], tombstones: Record<string, string>): StudioProjectEntities {
  const after = JSON.parse(JSON.stringify(before)) as StudioProjectEntities;
  for (const edit of edits) {
    if (!edit || typeof edit.entityId !== "string" || RESERVED_KEYS.includes(edit.entityId)) throw new Error("Invalid Studio entity ID.");
    if (edit.kind === "delete") { if (edit.entityId === "project") throw new Error("Cannot delete project identity."); delete after[edit.entityId]; continue; }
    if (edit.kind === "create" || edit.kind === "restore") {
      if (edit.kind === "create" && (before[edit.entityId] || tombstones[edit.entityId] !== undefined)) throw new Error("This entity ID is already used; choose a new ID or explicitly restore it.");
      if (after[edit.entityId]) throw new Error("An entity with this ID already exists.");
      if (!edit.value || typeof edit.value !== "object" || Array.isArray(edit.value)) throw new Error(`Provide an entity object${edit.entityId.startsWith("edge:") ? `, for an edge {"value":"${edit.entityId.slice(5)}"}` : ""}.`);
      after[edit.entityId] = JSON.parse(JSON.stringify(edit.value));
      continue;
    }
    if (edit.kind && edit.kind !== "set") throw new Error("Unknown Studio edit kind.");
    if (!Array.isArray(edit.path) || !edit.path.every(key => typeof key === "string")) throw new Error("Provide a field path.");
    if (!after[edit.entityId] || !edit.path.length || edit.path.some(key => RESERVED_KEYS.includes(key))) throw new Error("Invalid Studio entity field edit.");
    let target: Record<string, unknown> = after[edit.entityId];
    for (const key of edit.path.slice(0, -1)) {
      const child = target[key];
      if (!child || typeof child !== "object" || Array.isArray(child)) throw new Error("Field path must address an existing object.");
      target = child as Record<string, unknown>;
    }
    const key = edit.path[edit.path.length - 1];
    if (edit.remove) delete target[key]; else target[key] = edit.value;
  }
  return after;
}
