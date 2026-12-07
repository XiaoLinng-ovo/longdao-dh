import { billingRequest } from './billing-api';

export const creativeRecoveryApi = {
  plan: (id: string) => billingRequest<{ requestIds: string[] }>('generation-tasks/' + encodeURIComponent(id) + '/creative-recovery-plan', {}),
  acknowledge: (id: string, requestIds: string[]) => billingRequest('generation-tasks/' + encodeURIComponent(id) + '/creative-recovery', { requestIds, confirmPossibleCharge: true }),
};
