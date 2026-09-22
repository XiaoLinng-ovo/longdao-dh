import type { FastifyInstance } from 'fastify';
import { ok } from '../types.js';
import { workspaceUser } from '../infrastructure/http.js';

type ApiContract = {
  group: string;
  prefix: string;
  version: string;
  authMode: 'session' | 'session-workspace' | 'session-workspace-admin' | 'public-session';
  mainResources: string[];
  errorCodes: string[];
};

const apiContracts = [
  {
    group: 'auth',
    prefix: '/api/auth',
    version: 'v0',
    authMode: 'session',
    mainResources: ['login', 'me', 'logout'],
    errorCodes: ['INVALID_LOGIN', 'INVALID_CREDENTIALS', 'UNAUTHENTICATED', 'WORKSPACE_ACCESS_DENIED'],
  },
  {
    group: 'workspaces',
    prefix: '/api/v1/workspaces',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['workspaces'],
    errorCodes: ['UNAUTHENTICATED'],
  },
  {
    group: 'catalog',
    prefix: '/api/v1/products',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['products'],
    errorCodes: ['UNAUTHENTICATED', 'WORKSPACE_REQUIRED', 'INVALID_TITLE', 'INVALID_REQUEST', 'DATABASE_NOT_CONFIGURED'],
  },
  {
    group: 'catalog-extended',
    prefix: '/api/v1',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['categories', 'channels', 'creators', 'selection-snapshots'],
    errorCodes: ['PARENT_CATEGORY_NOT_FOUND', 'INVALID_PRODUCT_IDS', 'SELECTION_SNAPSHOT_NOT_FOUND'],
  },
  {
    group: 'assets',
    prefix: '/api/v1/assets',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['assets', 'upload-urls', 'download-urls'],
    errorCodes: ['INVALID_ASSET_REQUEST', 'ASSET_NOT_FOUND', 'STORAGE_UNAVAILABLE'],
  },
  {
    group: 'video-materials',
    prefix: '/api/v1/video-materials',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['video-materials', 'material-metrics'],
    errorCodes: ['ASSET_NOT_FOUND', 'PRODUCT_NOT_FOUND', 'VIDEO_MATERIAL_NOT_FOUND', 'REJECT_REASON_REQUIRED', 'INVALID_TRANSITION', 'INVALID_METRICS'],
  },
  {
    group: 'generation-tasks',
    prefix: '/api/v1/generation-tasks',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['generation-tasks'],
    errorCodes: ['IDEMPOTENCY_CONFLICT', 'PRODUCT_NOT_FOUND', 'ASSET_NOT_FOUND', 'VIDEO_NOT_AVAILABLE', 'VIDEO_PRODUCT_MISMATCH', 'TASK_NOT_FOUND', 'INVALID_TRANSITION', 'OUTPUT_ASSET_REQUIRED', 'ERROR_CODE_REQUIRED', 'AI_PROVIDER_NOT_CONFIGURED', 'GENERATION_OUTPUT_PERSIST_FAILED', 'TASK_NOT_SUCCEEDED'],
  },
  {
    group: 'campaigns',
    prefix: '/api/v1/campaigns',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['campaigns', 'budgets', 'campaign-metrics'],
    errorCodes: ['PRODUCT_NOT_FOUND', 'VIDEO_NOT_AVAILABLE', 'INVALID_DATE_RANGE', 'CAMPAIGN_NOT_FOUND', 'INVALID_TRANSITION', 'REJECT_REASON_REQUIRED', 'INVALID_METRICS'],
  },
  {
    group: 'workflows',
    prefix: '/api/v1',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['workflows', 'workflow-steps'],
    errorCodes: ['PRODUCT_NOT_FOUND', 'VIDEO_NOT_FOUND', 'CAMPAIGN_NOT_FOUND', 'WORKFLOW_NOT_FOUND', 'INVALID_TRANSITION', 'WORKFLOW_HAS_NO_PENDING_STEPS', 'WORKFLOW_STEP_NOT_FOUND'],
  },
  {
    group: 'analytics',
    prefix: '/api/v1/analytics',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['overview', 'finance', 'report', 'campaign-performance', 'views', 'export', 'ai-cost'],
    errorCodes: ['UNAUTHENTICATED'],
  },
  {
    group: 'prompts',
    prefix: '/api/v1/prompts',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['prompts', 'prompt-versions'],
    errorCodes: ['PROMPT_NOT_FOUND'],
  },
  {
    group: 'reviews',
    prefix: '/api/v1/reviews',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['reviews'],
    errorCodes: [],
  },
  {
    group: 'orders-attribution',
    prefix: '/api/v1',
    version: 'v1',
    authMode: 'session-workspace',
    mainResources: ['orders', 'attribution-records', 'campaign-orders', 'campaign-attributions'],
    errorCodes: ['PRODUCT_NOT_FOUND', 'CAMPAIGN_NOT_FOUND', 'ORDER_NOT_FOUND', 'INVALID_METADATA', 'VIDEO_MATERIAL_NOT_FOUND', 'REFUND_AMOUNT_REQUIRED', 'REFUND_AMOUNT_EXCEEDS_ORDER'],
  },
  {
    group: 'rbac',
    prefix: '/api/v1',
    version: 'v1',
    authMode: 'session-workspace-admin',
    mainResources: ['roles', 'role-bindings', 'audit-logs'],
    errorCodes: ['ROLE_CODE_EXISTS', 'WORKSPACE_NOT_FOUND', 'MEMBERSHIP_NOT_FOUND', 'ROLE_NOT_FOUND', 'ROLE_NOT_ACTIVE', 'INVALID_ROLE_SCOPE', 'ROLE_BINDING_EXISTS'],
  },
  {
    group: 'system',
    prefix: '/api/v1/system',
    version: 'v1',
    authMode: 'session-workspace-admin',
    mainResources: ['queues', 'outbox', 'contracts'],
    errorCodes: ['QUEUE_UNAVAILABLE', 'DATABASE_NOT_CONFIGURED', 'DATABASE_UNAVAILABLE'],
  },
  {
    group: 'settings',
    prefix: '/api/v1/settings',
    version: 'v1',
    authMode: 'session-workspace-admin',
    mainResources: ['general', 'data-sources', 'api-credentials', 'business-rules', 'security', 'tests'],
    errorCodes: ['INVALID_SETTINGS_SECTION', 'SETTINGS_TEST_FAILED', 'DATABASE_NOT_CONFIGURED'],
  },
  {
    group: 'health',
    prefix: '/api/health',
    version: 'v0',
    authMode: 'public-session',
    mainResources: ['health'],
    errorCodes: [],
  },
] as const satisfies readonly ApiContract[];

export async function registerContractRoutes(app: FastifyInstance) {
  app.get('/api/v1/system/contracts', async (request) => {
    await workspaceUser(request, ['platform_admin']);
    return ok(request, {
      contracts: apiContracts.map((contract) => ({
        group: contract.group,
        prefix: contract.prefix,
        version: contract.version,
        authMode: contract.authMode,
        mainResources: contract.mainResources,
        errorCodes: contract.errorCodes,
      })),
    });
  });
}

