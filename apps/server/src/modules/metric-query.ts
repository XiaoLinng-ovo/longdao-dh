import { metricDefinitions, type MetricDefinition } from './metric-definitions.js';
import { HttpError } from '../infrastructure/http.js';
import { withTransaction } from '../infrastructure/postgres.js';
import type { PoolClient, QueryResultRow } from 'pg';

export type MetricAggregation = 'sum' | 'count';
export type MetricDimension = 'campaign_id' | 'product_id' | 'platform' | 'source_platform' | 'status' | 'task_type';

export type MetricMeasurePlan = {
  source: string;
  field: string;
  aggregation: MetricAggregation;
  filters?: Array<{ field: string; operator: 'eq' | 'in'; value: string | string[] }>;
  dimensions?: Partial<Record<MetricDimension, string>>;
  resultFilters?: Partial<Record<'campaignId' | 'productId' | 'connectionId', string>>;
};

export type MetricQueryPlan = {
  numerator: MetricMeasurePlan;
  denominator?: MetricMeasurePlan;
  scale?: number;
};

export type MetricQueryDefinition = MetricDefinition & {
  queryPlan: MetricQueryPlan;
};

export type MetricQueryContext = {
  workspaceId: string;
  from?: string;
  to?: string;
  groupBy?: MetricDimension[];
  connectionId?: string;
  productId?: string;
  campaignId?: string;
  limit?: number;
};

export type AggregationRow = {
  dimensions: Partial<Record<MetricDimension, string | null>>;
  value: number;
  minorValue: number | null;
};

export type AggregationResult = {
  metric: {
    key: string;
    name: string;
    formula: string;
    unit: string;
    aggregation: MetricAggregation;
    currency: string;
    timezone: string;
    source: string;
    attributionWindow: string;
    dedupRule: string;
    refundHandling: string;
    freshness: MetricDefinition['freshness'];
  };
  dimensions: MetricDimension[];
  rows: AggregationRow[];
  totalRow: AggregationRow;
  warnings: string[];
  generatedAt: string;
  query: {
    workspaceId: string;
    from: string | null;
    to: string | null;
    groupBy: MetricDimension[];
    connectionId: string | null;
    productId: string | null;
    campaignId: string | null;
  };
};

type SourceField = { expression: string; type: 'number' | 'text' | 'date' | 'uuid' };
type SourceTable = {
  from: string;
  workspaceExpression: string;
  timeField: string;
  fields: Record<string, SourceField>;
};

const sourceTables: Record<string, SourceTable> = {
  orders: {
    from: 'orders o',
    workspaceExpression: 'o.workspace_id',
    timeField: 'coalesce(o.ordered_at, o.created_at)',
    fields: {
      net_amount: { expression: 'greatest(o.amount - o.refund_amount, 0)', type: 'number' },
      order_id: { expression: 'o.id', type: 'uuid' },
      campaign_id: { expression: 'o.campaign_id', type: 'uuid' },
      product_id: { expression: 'o.product_id', type: 'uuid' },
      status: { expression: 'o.status', type: 'text' },
      platform: { expression: 'o.platform', type: 'text' },
      ordered_at: { expression: 'coalesce(o.ordered_at, o.created_at)', type: 'date' },
    },
  },
  campaigns: {
    from: 'campaigns c',
    workspaceExpression: 'c.workspace_id',
    timeField: 'c.created_at',
    fields: {
      spend: { expression: 'c.spend', type: 'number' },
      budget: { expression: 'coalesce(nullif(c.total_budget, 0), c.budget)', type: 'number' },
      campaign_id: { expression: 'c.id', type: 'uuid' },
      product_id: { expression: 'c.product_id', type: 'uuid' },
      status: { expression: 'c.status', type: 'text' },
      platform: { expression: 'c.platform_code', type: 'text' },
      created_at: { expression: 'c.created_at', type: 'date' },
    },
  },
  video_materials: {
    from: 'video_materials vm',
    workspaceExpression: 'vm.workspace_id',
    timeField: 'vm.created_at',
    fields: {
      material_id: { expression: 'vm.id', type: 'uuid' },
      views: { expression: 'vm.views', type: 'number' },
      product_id: { expression: 'vm.product_id', type: 'uuid' },
      source_platform: { expression: 'vm.source_platform', type: 'text' },
      review_status: { expression: 'vm.review_status', type: 'text' },
      created_at: { expression: 'vm.created_at', type: 'date' },
    },
  },
  generation_tasks: {
    from: 'generation_tasks gt',
    workspaceExpression: 'gt.workspace_id',
    timeField: 'gt.created_at',
    fields: {
      task_id: { expression: 'gt.id', type: 'uuid' },
      product_id: { expression: 'gt.product_id', type: 'uuid' },
      status: { expression: 'gt.status', type: 'text' },
      task_type: { expression: 'gt.task_type', type: 'text' },
      created_at: { expression: 'gt.created_at', type: 'date' },
    },
  },
};

const queryPlans: Record<string, MetricQueryPlan> = {
  overall_roi: {
    numerator: {
      source: 'orders',
      field: 'net_amount',
      aggregation: 'sum',
      filters: [{ field: 'status', operator: 'in', value: ['paid', 'partial_refund', 'refunded'] }],
      dimensions: { campaign_id: 'campaign_id', product_id: 'product_id', platform: 'platform' },
      resultFilters: { campaignId: 'campaign_id', productId: 'product_id' },
    },
    denominator: {
      source: 'campaigns',
      field: 'spend',
      aggregation: 'sum',
      dimensions: { campaign_id: 'campaign_id', product_id: 'product_id', platform: 'platform', status: 'status' },
      resultFilters: { campaignId: 'campaign_id', productId: 'product_id' },
    },
  },
  content_conversion_rate: {
    numerator: {
      source: 'orders',
      field: 'order_id',
      aggregation: 'count',
      filters: [{ field: 'status', operator: 'in', value: ['paid', 'partial_refund'] }],
      dimensions: { campaign_id: 'campaign_id', product_id: 'product_id', platform: 'platform' },
      resultFilters: { campaignId: 'campaign_id', productId: 'product_id' },
    },
    denominator: {
      source: 'video_materials',
      field: 'views',
      aggregation: 'sum',
      dimensions: { product_id: 'product_id', source_platform: 'source_platform' },
      resultFilters: { productId: 'product_id' },
    },
    scale: 100,
  },
  budget_usage_rate: {
    numerator: {
      source: 'campaigns',
      field: 'spend',
      aggregation: 'sum',
      dimensions: { campaign_id: 'campaign_id', product_id: 'product_id', platform: 'platform', status: 'status' },
      resultFilters: { campaignId: 'campaign_id', productId: 'product_id' },
    },
    denominator: {
      source: 'campaigns',
      field: 'budget',
      aggregation: 'sum',
      dimensions: { campaign_id: 'campaign_id', product_id: 'product_id', platform: 'platform', status: 'status' },
      resultFilters: { campaignId: 'campaign_id', productId: 'product_id' },
    },
    scale: 100,
  },
  material_output_efficiency: {
    numerator: {
      source: 'video_materials',
      field: 'material_id',
      aggregation: 'count',
      filters: [{ field: 'review_status', operator: 'eq', value: 'approved' }],
      dimensions: { product_id: 'product_id', source_platform: 'source_platform' },
      resultFilters: { productId: 'product_id' },
    },
    denominator: {
      source: 'generation_tasks',
      field: 'task_id',
      aggregation: 'count',
      filters: [{ field: 'status', operator: 'eq', value: 'succeeded' }],
      dimensions: { product_id: 'product_id', task_type: 'task_type' },
      resultFilters: { productId: 'product_id' },
    },
  },
};

export const metricQueryDefinitions: MetricQueryDefinition[] = metricDefinitions
  .filter((definition) => Boolean(queryPlans[definition.key]))
  .map((definition) => ({ ...definition, queryPlan: queryPlans[definition.key] }));

const definitionMap = new Map(metricQueryDefinitions.map((definition) => [definition.key, definition]));

export function listMetricQueryDefinitions(): MetricQueryDefinition[] {
  return metricQueryDefinitions;
}

export function getMetricQueryDefinition(key: string): MetricQueryDefinition | null {
  return definitionMap.get(key) ?? null;
}

type NormalizedMetricContext = {
  workspaceId: string;
  from?: string;
  to?: string;
  groupBy: MetricDimension[];
  connectionId?: string;
  productId?: string;
  campaignId?: string;
  limit: number;
};

type MeasureRow = {
  dimensions: Partial<Record<MetricDimension, string | null>>;
  value: number;
};

type MeasureResult = {
  rows: MeasureRow[];
  total: number;
};

type SqlQuery = {
  text: string;
  values: unknown[];
};

const aggregationSet = new Set<MetricAggregation>(['sum', 'count']);
const dimensionSet = new Set<MetricDimension>(['campaign_id', 'product_id', 'platform', 'source_platform', 'status', 'task_type']);
const resultFilterKeys = ['campaignId', 'productId', 'connectionId'] as const;
const uuidPattern = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;

function metricNotFound(key: string): HttpError {
  return new HttpError(404, 'METRIC_NOT_FOUND', `Metric definition not found: ${key}`);
}

function metricQueryInvalid(message: string): HttpError {
  return new HttpError(400, 'METRIC_QUERY_INVALID', message);
}

function hasOwn<T extends object>(value: T, key: PropertyKey): key is keyof T {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function resolveSourceTable(name: string): SourceTable {
  if (!hasOwn(sourceTables, name)) throw metricQueryInvalid(`Unknown metric source table: ${name}`);
  return sourceTables[name];
}

function resolveField(table: SourceTable, name: string): SourceField {
  if (!hasOwn(table.fields, name)) throw metricQueryInvalid(`Unknown metric field mapping: ${name}`);
  return table.fields[name];
}

function resolveAggregation(value: string): MetricAggregation {
  if (!aggregationSet.has(value as MetricAggregation)) throw metricQueryInvalid(`Unsupported metric aggregation: ${value}`);
  return value as MetricAggregation;
}

function resolveDimension(value: string): MetricDimension {
  if (!dimensionSet.has(value as MetricDimension)) throw metricQueryInvalid(`Unsupported metric dimension: ${value}`);
  return value as MetricDimension;
}

function sqlCast(type: SourceField['type']): string {
  if (type === 'number') return 'numeric';
  if (type === 'uuid') return 'uuid';
  if (type === 'date') return 'timestamptz';
  return 'text';
}

function asFiniteNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function normalizeWorkspaceId(value: string): string {
  if (typeof value !== 'string' || !uuidPattern.test(value.trim())) {
    throw metricQueryInvalid('workspaceId must be a valid UUID');
  }
  return value.trim();
}

function normalizeOptionalUuid(value: string | undefined, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !uuidPattern.test(value.trim())) throw metricQueryInvalid(`${label} must be a valid UUID`);
  return value.trim();
}

function normalizeInstant(value: string | undefined, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw metricQueryInvalid(`${label} must be an ISO date or timestamp`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw metricQueryInvalid(`${label} must be an ISO date or timestamp`);
  return parsed.toISOString();
}

function normalizeGroupBy(values: MetricDimension[] | undefined): MetricDimension[] {
  if (values === undefined) return [];
  if (!Array.isArray(values)) throw metricQueryInvalid('groupBy must be an array');
  if (values.length > dimensionSet.size) throw metricQueryInvalid('groupBy contains too many dimensions');
  const dimensions = values.map((value) => resolveDimension(value));
  if (new Set(dimensions).size !== dimensions.length) throw metricQueryInvalid('groupBy contains duplicate dimensions');
  return dimensions;
}

function normalizeLimit(value: number | undefined): number {
  if (value === undefined) return 500;
  if (!Number.isInteger(value) || value < 1 || value > 1000) throw metricQueryInvalid('limit must be an integer between 1 and 1000');
  return value;
}

function normalizeContext(context: MetricQueryContext): NormalizedMetricContext {
  if (!context || typeof context !== 'object') throw metricQueryInvalid('metric query context is required');
  const from = normalizeInstant(context.from, 'from');
  const to = normalizeInstant(context.to, 'to');
  if (from && to && new Date(from) >= new Date(to)) throw metricQueryInvalid('from must be earlier than to');
  return {
    workspaceId: normalizeWorkspaceId(context.workspaceId),
    from,
    to,
    groupBy: normalizeGroupBy(context.groupBy),
    connectionId: normalizeOptionalUuid(context.connectionId, 'connectionId'),
    productId: normalizeOptionalUuid(context.productId, 'productId'),
    campaignId: normalizeOptionalUuid(context.campaignId, 'campaignId'),
    limit: normalizeLimit(context.limit),
  };
}

function assertMeasurePlan(measure: MetricMeasurePlan | undefined, label: string): asserts measure is MetricMeasurePlan {
  if (!measure || typeof measure !== 'object') throw metricQueryInvalid(`${label} query plan is required`);
  const table = resolveSourceTable(measure.source);
  const field = resolveField(table, measure.field);
  const aggregation = resolveAggregation(measure.aggregation);
  if (aggregation === 'sum' && field.type !== 'number') throw metricQueryInvalid(`${label} sum aggregation requires a numeric field`);

  for (const filter of measure.filters ?? []) {
    const filterField = resolveField(table, filter.field);
    if (filter.operator !== 'eq' && filter.operator !== 'in') throw metricQueryInvalid(`${label} has an unsupported filter operator`);
    if (filter.operator === 'eq' && Array.isArray(filter.value)) throw metricQueryInvalid(`${label} eq filter cannot use an array`);
    if (filter.operator === 'in' && !Array.isArray(filter.value)) throw metricQueryInvalid(`${label} in filter must use an array`);
    if (filterField.type !== 'text' && Array.isArray(filter.value) && !filter.value.length) {
      throw metricQueryInvalid(`${label} in filter cannot be empty`);
    }
  }

  for (const [dimension, mappedField] of Object.entries(measure.dimensions ?? {})) {
    resolveDimension(dimension);
    resolveField(table, mappedField as string);
  }
  for (const [filterKey, mappedField] of Object.entries(measure.resultFilters ?? {})) {
    if (!resultFilterKeys.includes(filterKey as (typeof resultFilterKeys)[number])) {
      throw metricQueryInvalid(`${label} has an unsupported result filter: ${filterKey}`);
    }
    resolveField(table, mappedField as string);
  }
}

function assertQueryPlan(definition: MetricQueryDefinition) {
  assertMeasurePlan(definition.queryPlan.numerator, 'numerator');
  if (definition.queryPlan.denominator) assertMeasurePlan(definition.queryPlan.denominator, 'denominator');
  if (definition.queryPlan.scale !== undefined && (!Number.isFinite(definition.queryPlan.scale) || definition.queryPlan.scale < 0)) {
    throw metricQueryInvalid('metric scale must be a non-negative number');
  }
}

function buildMeasureSql(plan: MetricMeasurePlan, context: NormalizedMetricContext, groupBy: MetricDimension[]): SqlQuery {
  const table = resolveSourceTable(plan.source);
  const field = resolveField(table, plan.field);
  const aggregation = resolveAggregation(plan.aggregation);
  const values: unknown[] = [context.workspaceId];
  const addParameter = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };
  const conditions = [`${table.workspaceExpression} = $1::uuid`];

  const dimensionSelects = groupBy.map((dimension, index) => {
    const mappedField = plan.dimensions?.[dimension];
    if (!mappedField) throw metricQueryInvalid(`Metric does not support group dimension: ${dimension}`);
    return `${resolveField(table, mappedField).expression}::text AS d${index}`;
  });

  for (const filter of plan.filters ?? []) {
    const filterField = resolveField(table, filter.field);
    if (filter.operator === 'eq') {
      conditions.push(`${filterField.expression} = ${addParameter(filter.value)}::${sqlCast(filterField.type)}`);
    } else {
      const filterValues = filter.value as string[];
      if (!filterValues.length) {
        conditions.push('false');
      } else {
        conditions.push(`${filterField.expression} = ANY(${addParameter(filterValues)}::${sqlCast(filterField.type)}[])`);
      }
    }
  }

  for (const filterKey of resultFilterKeys) {
    const filterValue = context[filterKey];
    if (!filterValue) continue;
    const mappedField = plan.resultFilters?.[filterKey];
    if (!mappedField) throw metricQueryInvalid(`Metric does not support query filter: ${filterKey}`);
    const filterField = resolveField(table, mappedField);
    conditions.push(`${filterField.expression} = ${addParameter(filterValue)}::${sqlCast(filterField.type)}`);
  }

  if (context.from) conditions.push(`${table.timeField} >= ${addParameter(context.from)}::timestamptz`);
  if (context.to) conditions.push(`${table.timeField} < ${addParameter(context.to)}::timestamptz`);

  const aggregate = aggregation === 'sum'
    ? `coalesce(sum(${field.expression}), 0)::text AS value`
    : `count(${field.expression})::text AS value`;
  const groupBySql = groupBy.length ? ` GROUP BY ${groupBy.map((_, index) => index + 1).join(', ')}` : '';
  const select = [...dimensionSelects, aggregate].join(', ');

  return {
    text: `SELECT ${select} FROM ${table.from} WHERE ${conditions.join(' AND ')}${groupBySql}`,
    values,
  };
}

function rowDimensions(groupBy: MetricDimension[], row: QueryResultRow): Partial<Record<MetricDimension, string | null>> {
  return Object.fromEntries(groupBy.map((dimension, index) => [dimension, row[`d${index}`] == null ? null : String(row[`d${index}`])]));
}

async function executeMeasure(client: PoolClient, plan: MetricMeasurePlan, context: NormalizedMetricContext): Promise<MeasureResult> {
  for (const dimension of context.groupBy) {
    if (!plan.dimensions?.[dimension]) throw metricQueryInvalid(`Metric does not support group dimension: ${dimension}`);
  }
  const sql = buildMeasureSql(plan, context, context.groupBy);
  const result = await client.query<QueryResultRow>(sql.text, sql.values);
  const rows = result.rows.map((row) => ({ dimensions: rowDimensions(context.groupBy, row), value: asFiniteNumber(row.value) }));
  return { rows, total: rows.reduce((sum, row) => sum + row.value, 0) };
}

function dimensionRowKey(dimensions: Partial<Record<MetricDimension, string | null>>, groupBy: MetricDimension[]): string {
  return JSON.stringify(groupBy.map((dimension) => dimensions[dimension] ?? null));
}

function roundMetric(value: number): number {
  return Number(value.toFixed(6));
}

function metricValue(numerator: number, denominator: number | undefined, scale: number | undefined): number {
  if (denominator === undefined) return roundMetric(numerator);
  if (denominator === 0) return 0;
  return roundMetric((numerator / denominator) * (scale ?? 1));
}

function minorMetricValue(value: number, unit: string): number | null {
  return unit === 'CNY' ? Math.round(value * 100) : null;
}

function combineMeasureRows(
  numerator: MeasureResult,
  denominator: MeasureResult | undefined,
  groupBy: MetricDimension[],
  scale: number | undefined,
  unit: string,
): AggregationRow[] {
  if (!groupBy.length) {
    const value = metricValue(numerator.total, denominator?.total, scale);
    return [{ dimensions: {}, value, minorValue: minorMetricValue(value, unit) }];
  }

  const numeratorByKey = new Map(numerator.rows.map((row) => [dimensionRowKey(row.dimensions, groupBy), row]));
  const denominatorByKey = new Map((denominator?.rows ?? []).map((row) => [dimensionRowKey(row.dimensions, groupBy), row]));
  const keys = [...new Set([...numeratorByKey.keys(), ...denominatorByKey.keys()])];
  return keys.map((key) => {
    const numeratorRow = numeratorByKey.get(key);
    const denominatorRow = denominatorByKey.get(key);
    const dimensions = numeratorRow?.dimensions ?? denominatorRow?.dimensions ?? {};
    const denominatorValue = denominator ? (denominatorRow?.value ?? 0) : undefined;
    const value = metricValue(numeratorRow?.value ?? 0, denominatorValue, scale);
    return { dimensions, value, minorValue: minorMetricValue(value, unit) };
  });
}

async function queryMetricDefinitionWithClient(
  definition: MetricQueryDefinition,
  context: MetricQueryContext,
  client: PoolClient,
): Promise<AggregationResult> {
  assertQueryPlan(definition);
  const normalized = normalizeContext(context);
  const numerator = await executeMeasure(client, definition.queryPlan.numerator, normalized);
  const denominator = definition.queryPlan.denominator
    ? await executeMeasure(client, definition.queryPlan.denominator, normalized)
    : undefined;

  const rows = combineMeasureRows(numerator, denominator, normalized.groupBy, definition.queryPlan.scale, definition.unit)
    .sort((left, right) => dimensionRowKey(left.dimensions, normalized.groupBy).localeCompare(dimensionRowKey(right.dimensions, normalized.groupBy)))
    .slice(0, normalized.limit);
  const totalValue = metricValue(numerator.total, denominator?.total, definition.queryPlan.scale);

  return {
    metric: {
      key: definition.key,
      name: definition.name,
      formula: definition.formula,
      unit: definition.unit,
      aggregation: definition.queryPlan.numerator.aggregation,
      currency: definition.currency,
      timezone: definition.timezone,
      source: definition.source,
      attributionWindow: definition.attributionWindow,
      dedupRule: definition.dedupRule,
      refundHandling: definition.refundHandling,
      freshness: definition.freshness,
    },
    dimensions: normalized.groupBy,
    rows,
    totalRow: { dimensions: {}, value: totalValue, minorValue: minorMetricValue(totalValue, definition.unit) },
    warnings: denominator !== undefined && denominator.total === 0 ? ['聚合分母为 0，比率值按 0 返回'] : [],
    generatedAt: new Date().toISOString(),
    query: {
      workspaceId: normalized.workspaceId,
      from: normalized.from ?? null,
      to: normalized.to ?? null,
      groupBy: normalized.groupBy,
      connectionId: normalized.connectionId ?? null,
      productId: normalized.productId ?? null,
      campaignId: normalized.campaignId ?? null,
    },
  };
}

export async function queryMetricDefinition(
  key: string,
  context: MetricQueryContext,
  client?: PoolClient,
): Promise<AggregationResult> {
  const definition = getMetricQueryDefinition(key);
  if (!definition) throw metricNotFound(key);
  if (client) return queryMetricDefinitionWithClient(definition, context, client);
  return withTransaction(async (transaction) => {
    await transaction.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return queryMetricDefinitionWithClient(definition, context, transaction);
  });
}

export function queryMetric(key: string, context: MetricQueryContext, client?: PoolClient): Promise<AggregationResult> {
  return queryMetricDefinition(key, context, client);
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readDimensionArray(value: unknown): MetricDimension[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw metricQueryInvalid('saved view groupBy must be an array');
  return value.map((item) => resolveDimension(String(item)));
}

function readMetricLimit(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const limit = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw metricQueryInvalid("saved view limit must be an integer between 1 and 1000");
  return limit;
}

function readPeriodRange(config: SavedMetricViewConfig): { from?: string; to?: string } {
  const period = readString(config.period);
  if (!period) return {};
  const days = period === '7d' ? 7 : period === '30d' ? 30 : undefined;
  if (!days) throw metricQueryInvalid('saved view period must be 7d or 30d');
  const to = new Date();
  const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}


export type SavedMetricViewConfig = Record<string, unknown>;

export type ExecuteSavedMetricViewInput = {
  workspaceId: string;
  config: SavedMetricViewConfig;
  chartViewType?: string;
  client?: PoolClient;
};

export function validateSavedMetricViewConfig(
  config: SavedMetricViewConfig,
  chartViewType?: string,
): { metricKey?: string; context: Omit<MetricQueryContext, 'workspaceId'> } {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw metricQueryInvalid('saved view config must be an object');
  if ((config.metric !== undefined && typeof config.metric !== 'string') || (config.metricKey !== undefined && typeof config.metricKey !== 'string')) {
    throw metricQueryInvalid('saved view metric must be a string');
  }
  const metricKey = readString(config.metric) ?? readString(config.metricKey);
  if (!metricKey) {
    if (chartViewType === 'metric') throw metricQueryInvalid('metric chart view requires config.metric');
    return { context: {} };
  }
  if (config.metric !== undefined && config.metricKey !== undefined && config.metric !== config.metricKey) {
    throw metricQueryInvalid('saved view metric and metricKey must match');
  }
  if (!getMetricQueryDefinition(metricKey)) throw metricNotFound(metricKey);

  const groupBy = readDimensionArray(config.groupBy ?? config.dimension);
  const limit = readMetricLimit(config.limit);
  const periodRange = readPeriodRange(config);
  return {
    metricKey,
    context: {
      from: readString(config.from ?? config.periodStart) ?? periodRange.from,
      to: readString(config.to ?? config.periodEnd) ?? periodRange.to,
      groupBy,
      connectionId: readString(config.connectionId),
      productId: readString(config.productId ?? config.product),
      campaignId: readString(config.campaignId),
      limit,
    },
  };
}

export async function executeSavedMetricView(input: ExecuteSavedMetricViewInput): Promise<AggregationResult> {
  const parsed = validateSavedMetricViewConfig(input.config, input.chartViewType);
  if (!parsed.metricKey) throw metricQueryInvalid('saved view config.metric is required');
  return queryMetricDefinition(parsed.metricKey, { workspaceId: input.workspaceId, ...parsed.context }, input.client);
}
