import { billingRequest } from './billing-api';

export type ShotRetryPlan = {
  reusableShots: number; regenerateShots: number; resumeShots: number; downloadShots: number; newShots: number; legacySnapshot: boolean; localProcessingOnly?: boolean;
  shots: Array<{variantIndex:number;shotIndex:number;providerJobId:string|null;action:'reuse'|'resume'|'download'|'regenerate'|'submit';reason?:string}>;
};
export const generationShotRetry = {
  plan: (id:string)=>billingRequest<ShotRetryPlan & {operationId:string}>('generation-tasks/'+encodeURIComponent(id)+'/retry-plan',{}),
  commit: (id:string,operationId:string)=>billingRequest('generation-tasks/'+encodeURIComponent(id)+'/retry',{retryOperationId:operationId}),
};
