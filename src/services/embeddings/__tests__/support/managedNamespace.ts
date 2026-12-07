export function managedNamespace(dimensions: number, generationId = "semantic-v1", indexSchemaVersion = 3): string {
  return `systemsculpt:managed:${generationId}:v${indexSchemaVersion}:${dimensions}`;
}
