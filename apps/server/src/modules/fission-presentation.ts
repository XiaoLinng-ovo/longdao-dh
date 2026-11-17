import { isRecordLike } from '../workers/generation-output.js';

// Operators receive creation results; raw reference evidence remains available to administrators.
export function presentGeneration<T extends Record<string, any>>(row: T, role: string, taskParameters = row.parameters): T {
  if (role === 'platform_admin' || !isRecordLike(taskParameters) || taskParameters.workflowVersion !== 2) return row;
  const parameters = isRecordLike(row.parameters) ? row.parameters : {};
  const reference = row.type === 'frame-analysis' || taskParameters.transcribeAudio === true;
  return { ...row, parameters: {
    workflowVersion: 2,
    count: parameters.count,
    durationSeconds: parameters.durationSeconds,
    ...(!reference && parameters.aiStructuredOutput ? { aiStructuredOutput: parameters.aiStructuredOutput } : {}),
  }, ...('providerResult' in row ? { providerResult: null } : {}) };
}
