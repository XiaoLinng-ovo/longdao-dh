import type { FastifyInstance } from 'fastify';

type JsonObject = Record<string, unknown>;

type SecurityRequirement = Record<string, string[]>;
type OpenApiParameter = JsonObject;
type OpenApiOperation = JsonObject;
type OpenApiPathItem = Record<string, OpenApiOperation>;

const openApiPath = '/api/v1/openapi.json';
const sessionSecurity: SecurityRequirement[] = [{ sessionCookie: [] }, { bearerAuth: [] }];
const publicSecurity: SecurityRequirement[] = [];

const workspaceParameter: OpenApiParameter = {
  name: 'X-Workspace-Id',
  in: 'header',
  required: false,
  description: 'Workspace context header for clients that cannot use the server session cookie. Server session workspace is preferred when available.',
  schema: { type: 'string', format: 'uuid' },
};

const idempotencyParameter: OpenApiParameter = {
  name: 'Idempotency-Key',
  in: 'header',
  required: false,
  description: 'Idempotency key for /api/v1 write operations. Reusing the same key replays the previous response; using the same key with a different payload returns IDEMPOTENCY_CONFLICT.',
  schema: { type: 'string', minLength: 8, maxLength: 255 },
};

const pageParameter: OpenApiParameter = {
  name: 'page',
  in: 'query',
  required: false,
  schema: { type: 'integer', minimum: 1, maximum: 100000, default: 1 },
};

const pageSizeParameter: OpenApiParameter = {
  name: 'pageSize',
  in: 'query',
  required: false,
  schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
};

function operationId(method: string, path: string) {
  const cleaned = path
    .replace(/[{}]/g, '')
    .replace(/[^\w]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${method}_${cleaned || 'root'}`;
}

function tagForPath(path: string) {
  if (path.includes('/products')) return 'Catalog';
  if (path.includes('/campaigns')) return 'Campaigns';
  if (path.includes('/platform-connections')) return 'Platform Connections';
  if (path.includes('/workspaces')) return 'Workspaces';
  if (path.startsWith('/api/v1/assets')) return 'Assets';
  if (path.includes('/generation-tasks')) return 'Generation Tasks';
  if (path.includes('/video-materials')) return 'Video Materials';
  if (path.includes('/workflows')) return 'Workflows';
  if (path.includes('/reviews')) return 'Reviews';
  if (path.includes('/analytics')) return 'Analytics';
  if (path.includes('/rbac') || path.includes('/audit-logs')) return 'RBAC';
  if (path.includes('/system')) return 'System';
  if (path.startsWith('/api/auth')) return 'Auth';
  return 'API';
}

function toOpenApiPath(fastifyPath: string) {
  return fastifyPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function parseFastifyRoutes(app: FastifyInstance) {
  const routeText = app.printRoutes();
  const discovered: Array<{ method: string; path: string }> = [];

  for (const rawLine of routeText.split('\n')) {
    const line = rawLine.replace(/[│├└─]/g, '').trim();
    const match = line.match(/^(.+?)\s+\(([^()]+)\)\s*$/);
    if (!match || !match[1].startsWith('/')) continue;

    const path = match[1].trim();
    for (const methodToken of match[2].split(',')) {
      const method = methodToken.trim().toLowerCase();
      if (!/^(get|post|put|patch|delete|head|options)$/.test(method)) continue;
      discovered.push({ method, path });
    }
  }

  return discovered;
}

function pathParameters(path: string): OpenApiParameter[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

function genericOperation(method: string, path: string): OpenApiOperation {
  const isWrite = ['post', 'put', 'patch', 'delete'].includes(method);
  const isV1 = path.startsWith('/api/v1/');
  const parameters: OpenApiParameter[] = [...pathParameters(path)];

  if (method === 'get' && !path.includes('{')) {
    parameters.push(pageParameter, pageSizeParameter);
  }

  if (isWrite) parameters.push(idempotencyParameter);
  if (isV1 && !path.startsWith('/api/v1/openapi.json')) parameters.push(workspaceParameter);

  return {
    tags: [tagForPath(path)],
    summary: `${method.toUpperCase()} ${path}`,
    operationId: operationId(method, path),
    parameters,
    responses: {
      [method === 'post' ? '201' : '200']: {
        description: method === 'delete' ? 'Resource deleted' : 'Successful response',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiEnvelope' },
          },
        },
      },
    },
    security: isV1 ? sessionSecurity : publicSecurity,
  };
}

function listProductsGet(): OpenApiOperation {
  return {
    tags: ['Catalog'],
    summary: 'List products in the current workspace',
    operationId: 'get_api_v1_products',
    parameters: [pageParameter, pageSizeParameter, workspaceParameter],
    responses: {
      '200': {
        description: 'Paginated product list',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiEnvelope' },
          },
        },
      },
    },
    security: sessionSecurity,
  };
}

function createProductPost(): OpenApiOperation {
  return {
    tags: ['Catalog'],
    summary: 'Create a product',
    operationId: 'post_api_v1_products',
    parameters: [idempotencyParameter, workspaceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['title'],
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 200 },
              brandId: { type: 'string', format: 'uuid' },
              categoryPath: { type: 'array', items: { type: 'string' } },
              metadata: { type: 'object', additionalProperties: true },
            },
          },
        },
      },
    },
    responses: {
      '201': {
        description: 'Created product envelope',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiEnvelope' },
          },
        },
      },
    },
    security: sessionSecurity,
  };
}

function listCampaignsGet(): OpenApiOperation {
  return {
    tags: ['Campaigns'],
    summary: 'List campaigns in the current workspace',
    operationId: 'get_api_v1_campaigns',
    parameters: [pageParameter, pageSizeParameter, workspaceParameter],
    responses: {
      '200': {
        description: 'Paginated campaign list',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiEnvelope' },
          },
        },
      },
    },
    security: sessionSecurity,
  };
}

function createCampaignPost(): OpenApiOperation {
  return {
    tags: ['Campaigns'],
    summary: 'Create a campaign',
    operationId: 'post_api_v1_campaigns',
    parameters: [idempotencyParameter, workspaceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['productId', 'name', 'dailyBudget'],
            properties: {
              productId: { type: 'string', format: 'uuid' },
              videoId: { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] },
              name: { type: 'string', minLength: 1, maxLength: 200 },
              dailyBudget: { type: 'number', minimum: 0 },
              totalBudget: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] },
              targetRoi: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] },
              startAt: { type: 'string', format: 'date-time' },
              endAt: { type: 'string', format: 'date-time' },
            },
          },
        },
      },
    },
    responses: {
      '201': {
        description: 'Created campaign envelope',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiEnvelope' },
          },
        },
      },
    },
    security: sessionSecurity,
  };
}

function listPlatformConnectionsGet(): OpenApiOperation {
  return {
    tags: ['Platform Connections'],
    summary: 'List platform connections for the current workspace',
    operationId: 'get_api_v1_platform_connections',
    parameters: [workspaceParameter],
    responses: {
      '200': {
        description: 'Platform connection list',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiEnvelope' },
          },
        },
      },
    },
    security: sessionSecurity,
  };
}

function createPlatformConnectionPost(): OpenApiOperation {
  return {
    tags: ['Platform Connections'],
    summary: 'Create a platform connection',
    operationId: 'post_api_v1_platform_connections',
    parameters: [idempotencyParameter, workspaceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              sourcePlatformId: { type: 'string', format: 'uuid' },
              platformCode: { type: 'string', minLength: 1 },
            },
          },
        },
      },
    },
    responses: {
      '201': {
        description: 'Created platform connection envelope',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiEnvelope' },
          },
        },
      },
    },
    security: sessionSecurity,
  };
}

function selectWorkspacePost(): OpenApiOperation {
  return {
    tags: ['Workspaces'],
    summary: 'Select a workspace for the current session',
    operationId: 'post_api_v1_workspaces_id_select',
    parameters: [
      {
        name: 'id',
        in: 'path',
        required: true,
        description: 'Workspace ID',
        schema: { type: 'string', format: 'uuid' },
      },
      idempotencyParameter,
      workspaceParameter,
    ],
    responses: {
      '200': {
        description: 'Selected workspace envelope',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiEnvelope' },
          },
        },
      },
    },
    security: sessionSecurity,
  };
}

function createAssetUploadUrlPost(): OpenApiOperation {
  return {
    tags: ['Assets'],
    summary: 'Create a temporary asset upload URL',
    operationId: 'post_api_v1_assets_upload_url',
    parameters: [idempotencyParameter, workspaceParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['fileName', 'contentType'],
            properties: {
              fileName: { type: 'string', minLength: 1, maxLength: 512 },
              contentType: { type: 'string', minLength: 1, maxLength: 255 },
              byteSize: { type: 'integer', minimum: 1 },
            },
          },
        },
      },
    },
    responses: {
      '200': {
        description: 'Upload URL envelope',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiEnvelope' },
          },
        },
      },
    },
    security: sessionSecurity,
  };
}

function corePaths(): Record<string, OpenApiPathItem> {
  return {
    '/api/v1/products': {
      get: listProductsGet(),
      post: createProductPost(),
    },
    '/api/v1/campaigns': {
      get: listCampaignsGet(),
      post: createCampaignPost(),
    },
    '/api/v1/platform-connections': {
      get: listPlatformConnectionsGet(),
      post: createPlatformConnectionPost(),
    },
    '/api/v1/workspaces/{id}/select': {
      post: selectWorkspacePost(),
    },
    '/api/v1/assets/upload-url': {
      post: createAssetUploadUrlPost(),
    },
  };
}

function mergePaths(
  dynamicPaths: Record<string, OpenApiPathItem>,
  staticPaths: Record<string, OpenApiPathItem>,
) {
  const merged: Record<string, OpenApiPathItem> = { ...dynamicPaths };
  for (const [path, pathItem] of Object.entries(staticPaths)) {
    merged[path] = { ...merged[path], ...pathItem };
  }
  return merged;
}

function buildOpenApiDocument(app: FastifyInstance): JsonObject {
  const discoveredRoutes = parseFastifyRoutes(app);
  const dynamicPaths: Record<string, OpenApiPathItem> = {};

  for (const route of discoveredRoutes) {
    const path = toOpenApiPath(route.path);
    if (path === openApiPath) continue;
    const existingPath = dynamicPaths[path] ?? {};
    existingPath[route.method] = genericOperation(route.method, path);
    dynamicPaths[path] = existingPath;
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'LongDAO Smart Commerce API',
      version: 'v1',
      description: 'Discoverable API contract generated by the running Fastify server. Representative core endpoints include Catalog, Campaigns, Platform Connections, Workspace selection, and Assets upload URL.',
    },
    servers: [
      {
        url: 'http://127.0.0.1:8787',
        description: 'Local server default',
      },
    ],
    tags: [
      { name: 'Catalog', description: 'Product and disclosure resources' },
      { name: 'Campaigns', description: 'Campaign lifecycle and budgets' },
      { name: 'Platform Connections', description: 'Third-party platform adapter connections' },
      { name: 'Workspaces', description: 'Workspace membership and session selection' },
      { name: 'Assets', description: 'Asset lifecycle and temporary upload URLs' },
      { name: 'Generation Tasks', description: 'AI generation task lifecycle' },
      { name: 'Video Materials', description: 'Video material review and metrics' },
      { name: 'Workflows', description: 'Workflow and step lifecycle' },
      { name: 'Reviews', description: 'Review endpoints' },
      { name: 'Analytics', description: 'Analytics overview and reports' },
      { name: 'RBAC', description: 'Roles, bindings, and audit logs' },
      { name: 'System', description: 'System queue, outbox, and contract endpoints' },
      { name: 'Auth', description: 'Authentication and session endpoints' },
      { name: 'API', description: 'Other API routes discovered from Fastify' },
    ],
    paths: mergePaths(dynamicPaths, corePaths()),
    components: {
      securitySchemes: {
        sessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'ld_session',
          description: 'HttpOnly session cookie issued by /api/auth/login.',
        },
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'session token',
          description: 'Alternative session token accepted by the server as Authorization: Bearer <token>.',
        },
        workspaceHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'X-Workspace-Id',
          description: 'Workspace context header for clients that cannot use session cookie/workspace switching.',
        },
      },
      parameters: {
        WorkspaceHeader: workspaceParameter,
        IdempotencyKey: idempotencyParameter,
      },
      headers: {
        IdempotencyKey: {
          description: 'Idempotency key header for write operations.',
          schema: { type: 'string', minLength: 8, maxLength: 255 },
        },
        WorkspaceHeader: {
          description: 'Workspace context header.',
          schema: { type: 'string', format: 'uuid' },
        },
      },
      schemas: {
        ApiEnvelope: {
          type: 'object',
          additionalProperties: true,
          required: ['data', 'error', 'requestId'],
          properties: {
            data: { nullable: true },
            error: {
              nullable: true,
              type: 'object',
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                details: { type: 'object', additionalProperties: true, nullable: true },
              },
            },
            requestId: { type: 'string' },
          },
        },
      },
    },
    'x-fastify-route-count': discoveredRoutes.length,
    'x-openapi-source': 'Fastify printRoutes + static core schema for representative endpoints',
  };
}

export async function registerOpenApiRoutes(app: FastifyInstance) {
  app.get(openApiPath, async () => buildOpenApiDocument(app));
}

