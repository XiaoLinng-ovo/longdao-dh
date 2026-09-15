export type AiProviderTaskType = string;

export type AiGenerateInput = {
  workspaceId: string;
  taskId: string;
  taskType: string;
  provider: string;
  model: string;
  inputReferences: Record<string, unknown>;
  parameters: Record<string, unknown>;
  promptVersion?: string;
};

export type AiGenerateResult = {
  status: 'succeeded' | 'failed';
  outputReferences?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  costAmountNumber?: number;
  costCurrency?: string;
  providerRequestId?: string;
  rawResponse?: unknown;
};

export type AiProvider = {
  name: string;
  capabilities: {
    taskTypes: AiProviderTaskType[];
  };
  generate(inputs: AiGenerateInput): Promise<AiGenerateResult>;
};
