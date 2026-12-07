import { isRecord } from '../../utils/jsonRecord';

export type CodexClientRequestKind = 'commandExecution' | 'fileChange' | 'permissions' | 'question';

export function codexClientRequestKind(method: string): CodexClientRequestKind | undefined {
  switch (method) {
    case 'item/commandExecution/requestApproval': return 'commandExecution';
    case 'item/fileChange/requestApproval': return 'fileChange';
    case 'item/permissions/requestApproval': return 'permissions';
    case 'item/tool/requestUserInput': return 'question';
    default: return undefined;
  }
}

export type CodexClientDecision = {
  action: 'accept' | 'acceptForSession' | 'decline' | 'cancel';
  answers?: Record<string, readonly string[]>;
  omitNullPermissions?: boolean;
};

export function codexClientResponse(kind: CodexClientRequestKind, params: Record<string, unknown>, decision: CodexClientDecision): unknown {
  const approved = decision.action === 'accept' || decision.action === 'acceptForSession';
  if (kind === 'question') {
    return { answers: Object.fromEntries(Object.entries(approved ? decision.answers ?? {} : {}).map(([id, answers]) => [id, { answers }])) };
  }
  if (kind === 'permissions') {
    const permissions = approved && isRecord(params.permissions) ? params.permissions : {};
    return {
      permissions: decision.omitNullPermissions ? Object.fromEntries(Object.entries(permissions).filter(([, value]) => value !== null)) : permissions,
      scope: decision.action === 'acceptForSession' ? 'session' : 'turn',
    };
  }
  return { decision: decision.action };
}
