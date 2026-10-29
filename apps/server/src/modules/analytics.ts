import type { FastifyInstance } from 'fastify';
import { query } from '../infrastructure/postgres.js';
import { ok, fail } from '../types.js';
import { getSessionUser } from '../infrastructure/session.js';
import { metricDefinitions, metricFreshness } from './metric-definitions.js';
import { buildCampaignPerformance, summarizeCampaignPerformance, type CampaignPerformanceRow, refundRate } from './commerce-metrics.js';
import { getWorkspaceSetting } from './settings/service.js';
import { loadSelectionVideoContext } from './video-selection-context.js';
import { VIDEO_MATERIAL_AVAILABLE_SQL } from './material-availability.js';

type AnalyticsQuery = { period?: '7d' | '30d'; productId?: string };

function daysFor(period: string | undefined) {
  return period === '30d' ? 30 : 7;
}

function asNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function percentage(numerator: number, baseline: number): number {
  if (baseline <= 0) return 0;
  return clamp(Math.round((numerator / baseline) * 100), 0, 100);
}

const channelPalette = ['#fe2c55', '#ff8a00', '#2563eb', '#00b853', '#7c3aed', '#0891b2'];

function channelColor(index: number): string {
  return channelPalette[index % channelPalette.length];
}

export async function registerAnalyticsRoutes(app: FastifyInstance) {
  app.get('/api/v1/analytics/overview', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user?.workspaceId) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');

    const { period, productId } = (request.query ?? {}) as AnalyticsQuery;
    const days = daysFor(period);
    const pid = productId?.trim() ? (await loadSelectionVideoContext(user.workspaceId, [productId.trim()]))[0].productId : null;
    const general = await getWorkspaceSetting(user.workspaceId, 'general');

    const campaign = await query<{ spend: string; gmv: string; count: string; updatedAt: string | null }>(
      `SELECT coalesce(sum(spend),0)::text AS spend, coalesce(sum(gmv),0)::text AS gmv, count(*)::text AS count,
              max(updated_at)::text AS "updatedAt"
         FROM campaigns WHERE workspace_id=$1 AND created_at >= now() - ($2::int || ' days')::interval
        AND ($3::uuid IS NULL OR product_id=$3)`,
      [user.workspaceId, days, pid],
    );
    const row = campaign?.rows[0];
    const spend = asNumber(row?.spend);
    const gmv = asNumber(row?.gmv);
    const campaignCount = asNumber(row?.count);

    const roi = spend > 0 ? Number((gmv / spend).toFixed(3)) : 0;
    const freshness = metricFreshness(row?.updatedAt);

    return ok(request, {
      workspaceId: user.workspaceId,
      periodStart: days === 30 ? '30d' : '7d',
      periodEnd: 'now',
      currency: 'CNY',
      timezone: general.timezone,
      freshness,
      attributionWindow: '点击 7 天、曝光 1 天',
      metrics: {
        gmv: { value: gmv, unit: 'CNY' },
        spend: { value: spend, unit: 'CNY' },
        roi: { value: roi },
        campaignCount: { value: campaignCount, unit: 'count' },
      },
      generatedAt: new Date().toISOString(),
    });
  });

  app.get('/api/v1/analytics/metric-definitions', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user?.workspaceId) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');
    return ok(request, {
      workspaceId: user.workspaceId,
      timezone: 'Asia/Shanghai',
      currency: 'CNY',
      definitions: metricDefinitions,
      generatedAt: new Date().toISOString(),
    });
  });

  app.get('/api/v1/analytics/finance', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user?.workspaceId) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');
    const result = await query<{ id: string; name: string; budget: string; spend: string; gmv: string; status: string }>(
      `SELECT id, name, budget::text AS budget, spend::text AS spend, gmv::text AS gmv, status
         FROM campaigns WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100`,
      [user.workspaceId],
    );
    const items = (result?.rows ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      budget: asNumber(item.budget),
      spend: asNumber(item.spend),
      gmv: asNumber(item.gmv),
      roi: asNumber(item.spend) > 0 ? Number((asNumber(item.gmv) / asNumber(item.spend)).toFixed(3)) : 0,
      status: item.status,
    }));
    const summary = {
      budget: items.reduce((sum, item) => sum + item.budget, 0),
      spend: items.reduce((sum, item) => sum + item.spend, 0),
      gmv: items.reduce((sum, item) => sum + item.gmv, 0),
      roi: (() => { const s = items.reduce((sum, item) => sum + item.spend, 0); const g = items.reduce((sum, item) => sum + item.gmv, 0); return s > 0 ? Number((g / s).toFixed(3)) : 0; })(),
    };
    return ok(request, { summary, items });
  });

  app.get('/api/v1/analytics/report', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user?.workspaceId) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');

    const { period, productId } = (request.query ?? {}) as AnalyticsQuery;
    const days = daysFor(period);
    const pid = productId?.trim() ? (await loadSelectionVideoContext(user.workspaceId, [productId.trim()]))[0].productId : null;
    const general = await getWorkspaceSetting(user.workspaceId, 'general');

    const [campaignResult, productResult, materialResult, channelResult, trendResult, orderResult, budgetResult, efficiencyResult, trafficResult, viewsResult, metaResult] = await Promise.all([
      query<{ spend: string; gmv: string; count: string; targetRoi: string; converted: string }>(
        `SELECT coalesce(sum(spend),0)::text AS spend, coalesce(sum(gmv),0)::text AS gmv, count(*)::text AS count,
                coalesce(avg(nullif(target_roi,0)),0)::text AS "targetRoi",
                count(*) FILTER (WHERE gmv > 0)::text AS converted
           FROM campaigns WHERE workspace_id=$1 AND created_at >= now() - ($2::int || ' days')::interval
          AND ($3::uuid IS NULL OR product_id=$3)`,
        [user.workspaceId, days, pid],
      ),
      query<{ count: string }>(
        `SELECT count(*)::text AS count FROM products WHERE workspace_id=$1 AND status='active' AND ($2::uuid IS NULL OR id=$2)`,
        [user.workspaceId, pid],
      ),
      query<{ approved: string; total: string }>(
        `SELECT count(*) FILTER (WHERE ${VIDEO_MATERIAL_AVAILABLE_SQL})::text AS approved,
                count(*)::text AS total
           FROM video_materials vm
           LEFT JOIN assets a ON a.id=vm.asset_id AND a.workspace_id=vm.workspace_id
          WHERE vm.workspace_id=$1 AND ($2::uuid IS NULL OR vm.product_id=$2)`,
        [user.workspaceId, pid],
      ),
      query<{ platform: string; views: string }>(
        `SELECT coalesce(vm.source_platform,'其他') AS platform, coalesce(sum(vm.views),0)::text AS views
           FROM video_materials vm
           JOIN assets a ON a.id=vm.asset_id AND a.workspace_id=vm.workspace_id
          WHERE vm.workspace_id=$1 AND ${VIDEO_MATERIAL_AVAILABLE_SQL} AND ($2::uuid IS NULL OR vm.product_id=$2)
          GROUP BY coalesce(vm.source_platform,'其他') ORDER BY sum(vm.views) DESC`,
        [user.workspaceId, pid],
      ),
      query<{ day: string; spend: string; gmv: string }>(
        `SELECT d::date AS day, coalesce(sum(c.spend),0)::text AS spend, coalesce(sum(c.gmv),0)::text AS gmv
           FROM generate_series((now() - ($2::int || ' days')::interval)::date, now()::date, '1 day'::interval) d
           LEFT JOIN campaigns c ON c.workspace_id=$1 AND c.created_at::date = d::date AND ($3::uuid IS NULL OR c.product_id=$3)
          GROUP BY d ORDER BY d`,
        [user.workspaceId, days, pid],
      ),
      query<{ orders: string; grossGmv: string; netGmv: string; refundAmount: string }>(
        `SELECT count(*)::text AS orders,
                coalesce(sum(amount),0)::text AS "grossGmv",
                coalesce(sum(greatest(amount - refund_amount,0)),0)::text AS "netGmv",
                coalesce(sum(refund_amount),0)::text AS "refundAmount"
           FROM orders
          WHERE workspace_id=$1
            AND coalesce(ordered_at, created_at) >= now() - ($2::int || ' days')::interval
            AND ($3::uuid IS NULL OR product_id=$3)`,
        [user.workspaceId, days, pid],
      ),
      // 预算使用率 = 已消耗 / 总预算
      query<{ budget: string; spend: string }>(
        `SELECT coalesce(sum(coalesce(nullif(total_budget,0), budget)),0)::text AS budget,
                coalesce(sum(spend),0)::text AS spend
           FROM campaigns WHERE workspace_id=$1 AND created_at >= now() - ($2::int || ' days')::interval
          AND ($3::uuid IS NULL OR product_id=$3)`,
        [user.workspaceId, days, pid],
      ),
      // 素材产出效率 = 有效素材数 / 生成任务数
      query<{ approved: string; tasks: string }>(
        `SELECT (SELECT count(*) FROM video_materials vm
                  JOIN assets a ON a.id=vm.asset_id AND a.workspace_id=vm.workspace_id
                  WHERE vm.workspace_id=$1 AND ${VIDEO_MATERIAL_AVAILABLE_SQL} AND vm.created_at >= now() - ($2::int || ' days')::interval
                    AND ($3::uuid IS NULL OR vm.product_id=$3))::text AS approved,
                (SELECT count(*) FROM generation_tasks gt
                  WHERE gt.workspace_id=$1 AND gt.status='succeeded' AND gt.created_at >= now() - ($2::int || ' days')::interval
                    AND ($3::uuid IS NULL OR gt.product_id=$3))::text AS tasks`,
        [user.workspaceId, days, pid],
      ),
      // 流量漏斗：曝光 -> 点击 -> 成交，来自平台回传的 campaign_metrics。
      // 缺少平台回传时保持空漏斗，不伪造流量数字。
      query<{ impressions: string; clicks: string; conversions: string }>(
        `SELECT coalesce(sum(coalesce((cm.metrics->>'impressions')::numeric,0)),0)::text AS impressions,
                coalesce(sum(coalesce((cm.metrics->>'clicks')::numeric,0)),0)::text AS clicks,
                coalesce(sum(coalesce((cm.metrics->>'conversions')::numeric,0)),0)::text AS conversions
           FROM campaign_metrics cm
           JOIN campaigns c ON c.id = cm.campaign_id AND c.workspace_id = cm.workspace_id
          WHERE cm.workspace_id=$1 AND cm.period_end >= (now() - ($2::int || ' days')::interval)::date
            AND ($3::uuid IS NULL OR c.product_id=$3)`,
        [user.workspaceId, days, pid],
      ),
      query<{ views: string }>(
        `SELECT coalesce(sum(vm.views),0)::text AS views
           FROM video_materials vm
           JOIN assets a ON a.id=vm.asset_id AND a.workspace_id=vm.workspace_id
          WHERE vm.workspace_id=$1 AND ${VIDEO_MATERIAL_AVAILABLE_SQL} AND ($2::uuid IS NULL OR vm.product_id=$2)`,
        [user.workspaceId, pid],
      ),
      query<{ campaignUpdatedAt: string | null; orderUpdatedAt: string | null; materialUpdatedAt: string | null; generationUpdatedAt: string | null }>(
        `SELECT (SELECT max(updated_at)::text FROM campaigns
                  WHERE workspace_id=$1 AND created_at >= now() - ($2::int || ' days')::interval
                    AND ($3::uuid IS NULL OR product_id=$3)) AS "campaignUpdatedAt",
                (SELECT max(updated_at)::text FROM orders
                  WHERE workspace_id=$1 AND coalesce(ordered_at, created_at) >= now() - ($2::int || ' days')::interval
                    AND ($3::uuid IS NULL OR product_id=$3)) AS "orderUpdatedAt",
                (SELECT max(updated_at)::text FROM video_materials
                  WHERE workspace_id=$1 AND ($3::uuid IS NULL OR product_id=$3)) AS "materialUpdatedAt",
                (SELECT max(updated_at)::text FROM generation_tasks
                  WHERE workspace_id=$1 AND created_at >= now() - ($2::int || ' days')::interval
                    AND ($3::uuid IS NULL OR product_id=$3)) AS "generationUpdatedAt"`,
        [user.workspaceId, days, pid],
      ),
    ]);

    const campaignRow = campaignResult?.rows[0];
    const spend = asNumber(campaignRow?.spend);
    const storedGmv = asNumber(campaignRow?.gmv);
    const targetRoi = asNumber(campaignRow?.targetRoi);
    const converted = asNumber(campaignRow?.converted);

    const orderRow = orderResult?.rows[0];
    const orders = asNumber(orderRow?.orders);
    const grossGmv = asNumber(orderRow?.grossGmv);
    const netGmv = asNumber(orderRow?.netGmv);
    const refundAmount = asNumber(orderRow?.refundAmount);
    const gmv = grossGmv > 0 ? netGmv : storedGmv;
    const roi = spend > 0 ? Number((gmv / spend).toFixed(3)) : 0;

    const totalBudget = asNumber(budgetResult?.rows[0]?.budget);
    const totalSpend = asNumber(budgetResult?.rows[0]?.spend);
    const budgetUsageRate = totalBudget > 0 ? percentage(totalSpend, totalBudget) : 0;

    const approvedMaterialCount = asNumber(efficiencyResult?.rows[0]?.approved);
    const succeededTaskCount = asNumber(efficiencyResult?.rows[0]?.tasks);
    const materialOutputEfficiency = succeededTaskCount > 0
      ? Number((approvedMaterialCount / succeededTaskCount).toFixed(3))
      : 0;

    // 内容转化率 = 成交订单 / 视频点击；视频点击取平台回传，缺失时回退素材播放量并明确标注口径。
    const videoViews = asNumber(viewsResult?.rows[0]?.views);
    const trafficImpressions = asNumber(trafficResult?.rows[0]?.impressions);
    const trafficClicks = asNumber(trafficResult?.rows[0]?.clicks);
    const trafficConversions = asNumber(trafficResult?.rows[0]?.conversions);
    const clickBaseline = trafficClicks > 0 ? trafficClicks : videoViews;
    const contentConversionRate = clickBaseline > 0 ? Number(((orders / clickBaseline) * 100).toFixed(2)) : 0;

    const productCount = asNumber(productResult?.rows[0]?.count);
    const materialCount = asNumber(materialResult?.rows[0]?.approved);
    const unavailableCount = Math.max(0, asNumber(materialResult?.rows[0]?.total) - materialCount);

    // Content lifecycle funnel: every stage is expressed relative to the source
    // pool so the card stays comparable even for sparse seed data.
    const baseline = Math.max(1, productCount);
    const contentFunnel = [
      { label: '选品池', value: productCount > 0 ? 100 : 0, color: '#fe2c55' },
      { label: '视频匹配', value: percentage(materialCount, baseline), color: '#ff8a00' },
      { label: '裂变生成', value: percentage(succeededTaskCount, baseline), color: '#2563eb' },
      { label: '成交', value: percentage(converted, baseline), color: '#00b853' },
    ];

    const channelRows = (channelResult?.rows ?? []).map((row) => ({ platform: row.platform, views: asNumber(row.views) }));
    const totalViews = channelRows.reduce((sum, row) => sum + row.views, 0);
    const channelContribution = channelRows.map((row, index) => ({
      label: row.platform,
      value: totalViews > 0 ? percentage(row.views, totalViews) : 0,
      color: channelColor(index),
    }));

    // Only emit an ROI trend when at least two days produced a positive ROI,
    // otherwise the frontend renders an explicit empty state.
    const daily = (trendResult?.rows ?? []).map((row) => {
      const daySpend = asNumber(row.spend);
      const dayGmv = asNumber(row.gmv);
      return { label: String(row.day).slice(5).replace('-', '/'), roi: daySpend > 0 ? Number((dayGmv / daySpend).toFixed(3)) : 0 };
    });
    const positive = daily.filter((point) => point.roi > 0);
    const maxRoi = Math.max(1, ...positive.map((point) => point.roi));
    const roiTrend = positive.length >= 2
      ? [{ label: 'ROI', color: '#fe2c55', points: positive.map((point) => ({ label: point.label, value: clamp(Math.round((point.roi / maxRoi) * 100), 0, 100) })) }]
      : [];

    // Rule-based suggestions derived from the persisted counters.
    const suggestions: Array<{ id: string; title: string; description: string; severity: 'info' | 'warning' | 'critical'; applied: boolean }> = [];
    if (unavailableCount > 0) {
      suggestions.push({
        id: 's-unavailable-materials', title: `检查 ${unavailableCount} 条未就绪素材`,
        description: '部分素材尚未完成视频文件入库，请检查下载状态或重新上传后使用。', severity: 'warning', applied: false,
      });
    }
    if (spend === 0 && gmv === 0) {
      suggestions.push({
        id: 's-bootstrap-campaign', title: '启动首个投放计划',
        description: '当前周期尚无消耗与成交归因，使用已入库素材投放后即可形成分析闭环。', severity: 'info', applied: false,
      });
    }
    if (gmv > 0 && targetRoi > 0 && roi < targetRoi) {
      suggestions.push({
        id: 's-roi-under-target', title: 'ROI 低于目标',
        description: `当前平均 ROI ${roi.toFixed(2)} 低于目标 ${targetRoi.toFixed(2)}，建议收缩低效渠道预算。`, severity: 'critical', applied: false,
      });
    }
    const topChannel = channelContribution[0];
    if (topChannel && topChannel.value >= 60) {
      suggestions.push({
        id: 's-channel-concentration', title: '渠道集中度过高',
        description: `${topChannel.label} 贡献 ${topChannel.value}% 播放量，建议拓展次高渠道以平衡风险。`, severity: 'warning', applied: false,
      });
    }

    // 设计文档 6.5：所有指标必须注明数据周期、来源、更新时间和是否实时。
    const metaRow = metaResult?.rows[0];
    const generatedAtDate = new Date();
    const generatedAt = generatedAtDate.toISOString();
    const periodLabel = days === 30 ? '近30天' : '近7天';
    const campaignUpdatedAt = metaRow?.campaignUpdatedAt ?? null;
    const orderUpdatedAt = metaRow?.orderUpdatedAt ?? null;
    const materialUpdatedAt = metaRow?.materialUpdatedAt ?? null;
    const generationUpdatedAt = metaRow?.generationUpdatedAt ?? null;
    const latest = (...values: Array<string | null>): string | null => {
      const valid = values.filter((value): value is string => Boolean(value));
      if (!valid.length) return null;
      return valid.reduce((acc, value) => (new Date(value) > new Date(acc) ? value : acc));
    };
    const buildMeta = (key: string, name: string, formula: string, unit: string, source: string, updatedAt: string | null) => {
      const freshness = metricFreshness(updatedAt, generatedAtDate);
      return { key, name, formula, unit, period: periodLabel, source, updatedAt, freshness, realtime: freshness === 'realtime' };
    };
    const metricMeta = {
      overallRoi: buildMeta('overall_roi', '整体 ROI', '归因 GMV / 广告消耗', 'ratio', grossGmv > 0 ? 'orders + campaigns.spend' : 'campaigns.spend + campaigns.gmv', latest(orderUpdatedAt, campaignUpdatedAt)),
      contentConversionRate: buildMeta('content_conversion_rate', '内容转化率', '成交订单 / 视频点击', 'percent', trafficClicks > 0 ? 'orders + campaign_metrics.clicks' : 'orders + video_materials.views', trafficClicks > 0 ? latest(orderUpdatedAt, campaignUpdatedAt) : latest(orderUpdatedAt, materialUpdatedAt)),
      budgetUsageRate: buildMeta('budget_usage_rate', '预算使用率', '已消耗 / 总预算', 'percent', 'campaigns.spend + campaigns.total_budget', campaignUpdatedAt),
      materialOutputEfficiency: buildMeta('material_output_efficiency', '素材产出效率', '有效素材数 / 生成任务数', 'ratio', 'video_materials + generation_tasks', latest(materialUpdatedAt, generationUpdatedAt)),
    };

    return ok(request, {
      meta: { period: periodLabel, periodStart: `now() - ${days} days`, periodEnd: 'now()', timezone: 'Asia/Shanghai', currency: 'CNY', generatedAt, metrics: metricMeta },
      summary: {
        gmv, orders, spend, roi, refundRate: refundRate(refundAmount, grossGmv),
        contentConversionRate, budgetUsageRate, materialOutputEfficiency,
        budget: totalBudget, approvedMaterials: approvedMaterialCount, generationTasks: succeededTaskCount,
      },
      contentFunnel,
      trafficFunnel: trafficImpressions > 0 || trafficClicks > 0
        ? [
            { label: '曝光', value: 100, color: '#fe2c55' },
            { label: '点击', value: percentage(trafficClicks, trafficImpressions), color: '#ff8a00' },
            { label: '成交', value: percentage(trafficConversions, trafficImpressions), color: '#00b853' },
          ]
        : [],
      roiTrend,
      channelContribution,
      suggestions: suggestions.slice(0, 3),
    });
  });

  app.get('/api/v1/analytics/campaign-performance', async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user?.workspaceId) return fail(request, reply, 401, 'UNAUTHENTICATED', 'Authentication required');

    const result = await query<CampaignPerformanceRow & { id: string; name: string; status: string; stored_gmv: string; net_gmv: string; refund_amount: string; updated_at: string }>(
      `WITH order_stats AS (
         SELECT campaign_id,
                count(*) FILTER (WHERE status IN ('paid','partial_refund','refunded'))::text AS orders,
                coalesce(sum(CASE WHEN status IN ('paid','partial_refund','refunded')
                             THEN greatest(amount - refund_amount, 0) ELSE 0 END), 0)::text AS net_gmv,
                coalesce(sum(refund_amount) FILTER (WHERE status IN ('refunded','partial_refund')), 0)::text AS refund_amount,
                max(updated_at)::text AS updated_at
           FROM orders
          WHERE workspace_id=$1
          GROUP BY campaign_id
       )
       SELECT c.id, c.name, c.status,
              c.spend::text AS spend,
              c.gmv::text AS stored_gmv,
              coalesce(os.orders,'0') AS orders,
              coalesce(os.net_gmv,'0') AS net_gmv,
              coalesce(os.refund_amount,'0') AS refund_amount,
              coalesce(os.updated_at, c.updated_at::text) AS updated_at
         FROM campaigns c
         LEFT JOIN order_stats os ON os.campaign_id = c.id
        WHERE c.workspace_id=$1
        ORDER BY c.created_at DESC, c.id DESC`,
      [user.workspaceId],
    );

    const items = (result?.rows ?? []).map((row) => buildCampaignPerformance({
      id: row.id,
      name: row.name,
      status: row.status,
      spend: row.spend,
      storedGmv: row.stored_gmv,
      orders: row.orders,
      netGmv: row.net_gmv,
      refundAmount: row.refund_amount,
      updatedAt: row.updated_at,
    }));
    const general = await getWorkspaceSetting(user.workspaceId, 'general');

    return ok(request, {
      workspaceId: user.workspaceId,
      currency: 'CNY',
      timezone: general.timezone,
      generatedAt: new Date().toISOString(),
      summary: summarizeCampaignPerformance(items),
      items,
    });
  });
}
