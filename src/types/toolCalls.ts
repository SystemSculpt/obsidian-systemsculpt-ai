import type { AgentApprovalDecision, NativeToolMetadata } from '../chat/ChatConversation';


type ToolCallState = 
  | 'executing'
  | 'completed'
  | 'failed';

export interface ToolCallRequest {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface ToolCallResult {
  success: boolean;
  data?: unknown;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface ToolCall {
  id: string;
  messageId: string;
  
  request: ToolCallRequest;
  
  state: ToolCallState;
  timestamp: number;
  
  executionStartedAt?: number;
  executionCompletedAt?: number;
  
  result?: ToolCallResult;

  executedOn?: 'server';
  native?: NativeToolMetadata;
  approvalDecision?: AgentApprovalDecision;
  approvalScope?: 'session';
}
