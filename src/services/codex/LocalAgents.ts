export const LOCAL_AGENTS = { codex: 'Codex', claude: 'Claude Code' } as const;
export type LocalAgentId = keyof typeof LOCAL_AGENTS;
export type TextExecutionBackend = 'systemsculpt' | LocalAgentId;
export class LocalAgentUsageLimitError extends Error {}
export function isLocalAgentId(value: unknown): value is LocalAgentId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LOCAL_AGENTS, value);
}
