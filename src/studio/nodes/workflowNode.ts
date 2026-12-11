import type { StudioNodeDefinition } from '../types';

export const workflowNode: StudioNodeDefinition = {
  kind: 'studio.workflow', version: '1.0.0', hiddenFromInsertMenu: true,
  requiredHostCapabilities: [], capabilityClass: 'local_cpu', cachePolicy: 'never',
  inputPorts: [{ id: 'context', type: 'json', required: false }], outputPorts: [{ id: 'json', type: 'json' }],
  configDefaults: {},
  configSchema: { fields: [], allowUnknownKeys: true },
  async execute() {
    return { outputs: {} };
  },
};
