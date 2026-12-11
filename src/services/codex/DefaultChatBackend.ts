import type { SystemSculptSettings } from '../../types';
import { hasHostCapability } from '../../platform/hostCapabilities';
import { detectLocalAgents } from './LocalAgentDetection';
import { isLocalAgentId, type TextExecutionBackend } from './LocalAgents';

type BackendSettings = Pick<SystemSculptSettings, 'textExecutionBackend' | 'textExecutionBackendExplicit' | 'licenseKey'>;

export async function resolveDefaultChatBackend(
  settings: BackendSettings,
  readBalance: () => Promise<{ includedCreditsEntitled?: boolean }>,
  workingDirectory?: string,
): Promise<TextExecutionBackend> {
  if (!hasHostCapability('local-cli')) return 'systemsculpt';
  const selected = settings.textExecutionBackend;
  if (settings.textExecutionBackendExplicit || isLocalAgentId(selected)) {
    return isLocalAgentId(selected) ? selected : 'systemsculpt';
  }
  if (settings.licenseKey?.trim()) {
    try {
      if ((await readBalance()).includedCreditsEntitled !== false) return 'systemsculpt';
    } catch {
      return 'systemsculpt';
    }
  }
  return (await detectLocalAgents({ workingDirectory })).preferred;
}
