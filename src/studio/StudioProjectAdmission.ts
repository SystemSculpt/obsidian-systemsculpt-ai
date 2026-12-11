import { StudioGraphCompiler } from "./StudioGraphCompiler";
import { builtInStudioNodeRegistry } from "./StudioBuiltInNodes";
import { assertValidStudioProjectAgentDocumentStructure } from "./StudioProjectAgentDocumentValidation";
import { readAndMigrateStudioProject, type StudioProjectParseContext } from "./schema";
import type { StudioProjectV1 } from "./types";

export function admitStudioProjectText(raw: string, context?: StudioProjectParseContext): {
  record: Record<string, unknown>;
  project: StudioProjectV1;
} {
  const record: unknown = JSON.parse(raw);
  assertValidStudioProjectAgentDocumentStructure(record);
  const project = readAndMigrateStudioProject(record, context);
  project.graph.layout = { mode: "manual" };
  validateStudioProjectDocument(project);
  return { record: record as Record<string, unknown>, project };
}

export function validateStudioProjectDocument(project: StudioProjectV1): void {
  new StudioGraphCompiler().compile(project, builtInStudioNodeRegistry, { validation: "document" });
}
