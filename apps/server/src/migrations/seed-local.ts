import { loadRootEnv } from '../infrastructure/load-env.js';
import { createHash } from 'node:crypto';
import { closeDatabase, query, withTransaction } from '../infrastructure/postgres.js';

await loadRootEnv();

const organizationId = '10000000-0000-0000-0000-000000000001';
const workspace1Id = '20000000-0000-0000-0000-000000000001';
const workspace2Id = '20000000-0000-0000-0000-000000000002';
const adminUserId = '30000000-0000-0000-0000-000000000001';
const brandId = '50000000-0000-0000-0000-000000000001';

const passwordHash = `sha256$${createHash('sha256').update('admin123').digest('hex')}`;

const products = [
  { id: '60000000-0000-0000-0000-000000000001', title: '龙道智能精选商品', categoryPath: ['美妆', '面部护理', '护肤套装'], metadata: { gmv: 4820000, growth: 23.5, conversionRate: 8.6, sales: 28640, price: 129, settlement: 980000, commissionRate: 0.18, score: 92.4, source: 'local-seed' } },
  { id: '60000000-0000-0000-0000-000000000002', title: '智能生活热销好物', categoryPath: ['家居', '生活电器'], metadata: { gmv: 3150000, growth: 17.2, conversionRate: 6.8, sales: 18210, price: 299, settlement: 640000, commissionRate: 0.15, score: 86.7, source: 'local-seed' } },
  { id: '60000000-0000-0000-0000-000000000003', title: '控油蓬松洗发水', categoryPath: ['美妆', '洗护', '洗发水'], metadata: { gmv: 1980000, growth: 31.8, conversionRate: 9.1, sales: 12650, price: 79, settlement: 398000, commissionRate: 0.2, score: 90.2, source: 'local-seed' } },
  { id: '60000000-0000-0000-0000-000000000004', title: '轻音高速吹风机', categoryPath: ['家电', '个护电器', '吹风机'], metadata: { gmv: 6240000, growth: 42.6, conversionRate: 11.3, sales: 21600, price: 459, settlement: 1320000, commissionRate: 0.16, score: 95.1, source: 'local-seed' } },
  { id: '60000000-0000-0000-0000-000000000005', title: '便携挂烫机', categoryPath: ['家电', '生活电器', '挂烫机'], metadata: { gmv: 1420000, growth: 12.4, conversionRate: 5.9, sales: 9300, price: 169, settlement: 298000, commissionRate: 0.18, score: 82.5, source: 'local-seed' } },
  { id: '60000000-0000-0000-0000-000000000006', title: '高倍防晒霜', categoryPath: ['美妆', '防晒'], metadata: { gmv: 2720000, growth: 27.9, conversionRate: 10.2, sales: 15820, price: 128, settlement: 560000, commissionRate: 0.19, score: 91.8, source: 'local-seed' } },
  { id: '60000000-0000-0000-0000-000000000007', title: '玻尿酸补水面膜', categoryPath: ['美妆', '面膜'], metadata: { gmv: 1830000, growth: 19.6, conversionRate: 7.8, sales: 20400, price: 89, settlement: 372000, commissionRate: 0.18, score: 88.3, source: 'local-seed' } },
  { id: '60000000-0000-0000-0000-000000000008', title: '智能保温杯', categoryPath: ['家居', '杯壶'], metadata: { gmv: 960000, growth: 8.7, conversionRate: 4.6, sales: 7800, price: 139, settlement: 186000, commissionRate: 0.15, score: 78.9, source: 'local-seed' } },
  { id: '60000000-0000-0000-0000-000000000009', title: '无线除螨仪', categoryPath: ['家电', '清洁电器', '除螨仪'], metadata: { gmv: 2380000, growth: 36.2, conversionRate: 8.9, sales: 11900, price: 299, settlement: 546000, commissionRate: 0.17, score: 87.4, source: 'local-seed' } },
  { id: '60000000-0000-0000-0000-000000000010', title: '冻干咖啡礼盒', categoryPath: ['食品', '冲饮', '咖啡'], metadata: { gmv: 1210000, growth: 15.3, conversionRate: 6.2, sales: 15400, price: 109, settlement: 258000, commissionRate: 0.2, score: 84.6, source: 'local-seed' } },
];

const assets = [
  { id: '70000000-0000-0000-0000-000000000001', objectKey: 'demo/videos/blush-selection.mp4', mimeType: 'video/mp4', byteSize: 18874368, durationSeconds: 42 },
  { id: '70000000-0000-0000-0000-000000000002', objectKey: 'demo/videos/commute-makeup.mp4', mimeType: 'video/mp4', byteSize: 15728640, durationSeconds: 35 },
  { id: '70000000-0000-0000-0000-000000000003', objectKey: 'demo/videos/dual-serum.mp4', mimeType: 'video/mp4', byteSize: 24641536, durationSeconds: 55 },
  { id: '70000000-0000-0000-0000-000000000004', objectKey: 'demo/videos/sun-umbrella.mp4', mimeType: 'video/mp4', byteSize: 27787264, durationSeconds: 62 },
  { id: '70000000-0000-0000-0000-000000000005', objectKey: 'demo/videos/coffee-three-ways.mp4', mimeType: 'video/mp4', byteSize: 21543219, durationSeconds: 48 },
];

const videoMaterials = [
  { id: '80000000-0000-0000-0000-000000000001', productId: '60000000-0000-0000-0000-000000000001', assetId: '70000000-0000-0000-0000-000000000001', title: '黄皮腮红怎么选？这块真的显白', sourcePlatform: '抖音', creatorName: '小敏的美妆日记', views: 3800000, conversionRate: 8.9, durationSeconds: 42 },
  { id: '80000000-0000-0000-0000-000000000002', productId: '60000000-0000-0000-0000-000000000001', assetId: '70000000-0000-0000-0000-000000000002', title: '通勤妆容五分钟搞定', sourcePlatform: '抖音', creatorName: 'Luna老师', views: 2100000, conversionRate: 7.6, durationSeconds: 35 },
  { id: '80000000-0000-0000-0000-000000000003', productId: '60000000-0000-0000-0000-000000000001', assetId: '70000000-0000-0000-0000-000000000003', title: '双抗精华空瓶分享', sourcePlatform: '快手', creatorName: '护肤阿姨', views: 760000, conversionRate: 5.2, durationSeconds: 55 },
  { id: '80000000-0000-0000-0000-000000000004', productId: '60000000-0000-0000-0000-000000000002', assetId: '70000000-0000-0000-0000-000000000004', title: '防晒伞测评：真的能降温吗', sourcePlatform: '小红书', creatorName: '户外研究所', views: 1800000, conversionRate: 6.4, durationSeconds: 62 },
  { id: '80000000-0000-0000-0000-000000000005', productId: '60000000-0000-0000-0000-000000000002', assetId: '70000000-0000-0000-0000-000000000005', title: '一杯咖啡的三种喝法', sourcePlatform: '抖音', creatorName: '咖啡实验室', views: 960000, conversionRate: 5.9, durationSeconds: 48 },
];

const campaignActiveId = '90000000-0000-0000-0000-000000000001';
const campaignDraft1Id = '90000000-0000-0000-0000-000000000002';
const campaignDraft2Id = '90000000-0000-0000-0000-000000000003';
const adAccountId = 'c0000000-0000-0000-0000-000000000001';
const generationTaskId = 'a0000000-0000-0000-0000-000000000001';
const generationTaskIdempotencyKey = 'local-seed-generation-task-001';

const campaigns = [
  {
    id: campaignActiveId,
    productId: '60000000-0000-0000-0000-000000000001',
    videoId: '80000000-0000-0000-0000-000000000001',
    name: '本地种子-精华投放计划',
    status: 'active',
    budget: 120000,
    totalBudget: 120000,
    targetRoi: 2.4,
    startAt: new Date(Date.now() - 86400000).toISOString(),
    endAt: new Date(Date.now() + 30 * 86400000).toISOString(),
    metadata: { source: 'local-seed', objective: 'roi' },
  },
  {
    id: campaignDraft1Id,
    productId: '60000000-0000-0000-0000-000000000002',
    videoId: '80000000-0000-0000-0000-000000000004',
    name: '本地种子-防晒伞测评投放草稿',
    status: 'draft',
    budget: 30000,
    totalBudget: 30000,
    targetRoi: 1.8,
    startAt: null,
    endAt: null,
    metadata: { source: 'local-seed', objective: 'content_test' },
  },
  {
    id: campaignDraft2Id,
    productId: '60000000-0000-0000-0000-000000000003',
    videoId: null,
    name: '本地种子-洗护新品测款草稿',
    status: 'draft',
    budget: 20000,
    totalBudget: 20000,
    targetRoi: 1.5,
    startAt: null,
    endAt: null,
    metadata: { source: 'local-seed', objective: 'product_test' },
  },
];

const outboxEvents = [
  {
    id: 'b0000000-0000-0000-0000-000000000001',
    topic: 'campaign.lifecycle',
    eventType: 'campaign.launched',
    idempotencyKey: 'local-seed-outbox-campaign-launched-001',
    payload: { campaignId: campaignActiveId, workspaceId: workspace1Id, source: 'local-seed' },
  },
  {
    id: 'b0000000-0000-0000-0000-000000000002',
    topic: 'generation.task',
    eventType: 'generation.task.queued',
    idempotencyKey: 'local-seed-outbox-generation-queued-001',
    payload: { generationTaskId, workspaceId: workspace1Id, source: 'local-seed' },
  },
  {
    id: 'b0000000-0000-0000-0000-000000000003',
    topic: 'catalog.product',
    eventType: 'catalog.product.updated',
    idempotencyKey: 'local-seed-outbox-product-updated-001',
    payload: { productId: '60000000-0000-0000-0000-000000000001', workspaceId: workspace1Id, source: 'local-seed' },
  },
];

async function seed() {
  await withTransaction(async (client) => {
    await client.query('SET LOCAL search_path TO commerce, public');

    await client.query(
      `INSERT INTO organizations (id, name)
       VALUES ($1, '龙道智能商业')
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
      [organizationId],
    );

    await client.query(
      `INSERT INTO workspaces (id, organization_id, name, timezone)
       VALUES
         ('${workspace1Id}', $1, '默认运营空间', 'Asia/Shanghai'),
         ('${workspace2Id}', $1, '第二运营空间', 'Asia/Shanghai')
       ON CONFLICT (id) DO UPDATE SET
         organization_id = EXCLUDED.organization_id,
         name = EXCLUDED.name,
         timezone = EXCLUDED.timezone,
         updated_at = now()`,
      [organizationId],
    );

    const adminResult = await client.query<{ id: string }>(
      `INSERT INTO users (id, email, display_name, password_hash)
       VALUES ('${adminUserId}', 'admin@longdao.local', '平台管理员', $1)
       ON CONFLICT (email) DO UPDATE SET
         password_hash = EXCLUDED.password_hash,
         display_name = EXCLUDED.display_name,
         updated_at = now()
       RETURNING id`,
      [passwordHash],
    );
    const seededAdminUserId = adminResult.rows[0]?.id;

    await client.query(
      `INSERT INTO memberships (id, user_id, workspace_id, role)
       VALUES
         ('40000000-0000-0000-0000-000000000001', $1, '${workspace1Id}', 'platform_admin'),
         ('40000000-0000-0000-0000-000000000002', $1, '${workspace2Id}', 'platform_admin')
       ON CONFLICT (user_id, workspace_id) DO UPDATE SET role = EXCLUDED.role`,
      [seededAdminUserId],
    );

    await client.query(
      `INSERT INTO brands (id, name, metadata)
       VALUES ('${brandId}', '龙道精选', '{"source":"local-seed"}'::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         metadata = EXCLUDED.metadata,
         updated_at = now()`,
    );

    await client.query(
      `INSERT INTO workspace_brands (workspace_id, brand_id)
       VALUES ('${workspace1Id}', '${brandId}')
       ON CONFLICT DO NOTHING`,
    );

    const sourcePlatform = await client.query<{ id: string }>(
      `INSERT INTO source_platforms (code, name, status, capabilities)
       VALUES ('douyin', '抖音', 'active', '{"syncProducts":true,"syncMaterials":true,"campaigns":true,"metrics":true,"oauth":true}'::jsonb)
       ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, status=EXCLUDED.status, capabilities=EXCLUDED.capabilities
       RETURNING id`,
    );
    await client.query(
      `INSERT INTO ad_accounts (id, workspace_id, platform, external_account_id, display_name, status, metadata)
       VALUES ($1, '${workspace1Id}', 'douyin', 'mock-advertiser-1', '本地演示抖音账户', 'active', '{"source":"local-seed"}'::jsonb)
       ON CONFLICT (workspace_id, platform, external_account_id)
       DO UPDATE SET display_name=EXCLUDED.display_name, status='active', metadata=EXCLUDED.metadata, updated_at=now()`,
      [adAccountId],
    );
    await client.query(
      `INSERT INTO platform_connections (workspace_id, source_platform_id, platform_code, display_name, status, auth_state, metadata)
       VALUES ('${workspace1Id}', $1, 'douyin', '本地演示抖音连接', 'active', 'authorized', '{"source":"local-seed"}'::jsonb)
       ON CONFLICT (workspace_id, platform_code, display_name)
       DO UPDATE SET status='active', auth_state='authorized', metadata=EXCLUDED.metadata, updated_at=now()`,
      [sourcePlatform.rows[0].id],
    );

    for (const product of products) {
      await client.query(
        `INSERT INTO products
          (id, workspace_id, brand_id, external_platform, external_id, title, category_path, metadata, status)
         VALUES
          ($1, '${workspace1Id}', '${brandId}', 'local-seed', $2, $3, $4::text[], $5::jsonb, 'active')
         ON CONFLICT (id) DO UPDATE SET
           workspace_id = EXCLUDED.workspace_id,
           brand_id = EXCLUDED.brand_id,
           external_platform = EXCLUDED.external_platform,
           external_id = EXCLUDED.external_id,
           title = EXCLUDED.title,
           category_path = EXCLUDED.category_path,
           metadata = EXCLUDED.metadata,
           status = EXCLUDED.status,
           updated_at = now()`,
        [product.id, `seed-product-${product.id.slice(-3)}`, product.title, product.categoryPath, JSON.stringify(product.metadata)],
      );
    }

    for (const asset of assets) {
      await client.query(
        `INSERT INTO assets
          (id, workspace_id, storage_provider, bucket, object_key, asset_type, mime_type, byte_size, duration_seconds, status)
         VALUES
          ($1, '${workspace1Id}', 's3', 'longdao-media', $2, 'video', $3, $4, $5, 'ready')
         ON CONFLICT (id) DO UPDATE SET
           workspace_id = EXCLUDED.workspace_id,
           storage_provider = EXCLUDED.storage_provider,
           bucket = EXCLUDED.bucket,
           object_key = EXCLUDED.object_key,
           asset_type = EXCLUDED.asset_type,
           mime_type = EXCLUDED.mime_type,
           byte_size = EXCLUDED.byte_size,
           duration_seconds = EXCLUDED.duration_seconds,
           status = EXCLUDED.status,
           deleted_at = NULL,
           updated_at = now()`,
        [asset.id, asset.objectKey, asset.mimeType, asset.byteSize, asset.durationSeconds],
      );
    }

    for (const material of videoMaterials) {
      await client.query(
        `INSERT INTO video_materials
          (id, workspace_id, product_id, asset_id, title, source_platform, creator_name, review_status, views, conversion_rate, duration_seconds)
         VALUES
          ($1, '${workspace1Id}', $2, $3, $4, $5, $6, 'approved', $7, $8, $9)
         ON CONFLICT (id) DO UPDATE SET
           workspace_id = EXCLUDED.workspace_id,
           product_id = EXCLUDED.product_id,
           asset_id = EXCLUDED.asset_id,
           title = EXCLUDED.title,
           source_platform = EXCLUDED.source_platform,
           creator_name = EXCLUDED.creator_name,
           review_status = EXCLUDED.review_status,
           views = EXCLUDED.views,
           conversion_rate = EXCLUDED.conversion_rate,
           duration_seconds = EXCLUDED.duration_seconds,
           updated_at = now()`,
        [material.id, material.productId, material.assetId, material.title, material.sourcePlatform, material.creatorName, material.views, material.conversionRate, material.durationSeconds],
      );
    }

    await client.query(
      `UPDATE campaigns
          SET status = 'completed', updated_at = now()
        WHERE workspace_id = '${workspace1Id}'
          AND id NOT IN ('${campaignActiveId}', '${campaignDraft1Id}', '${campaignDraft2Id}')`,
    );

    for (const campaign of campaigns) {
      await client.query(
        `INSERT INTO campaigns
          (id, workspace_id, product_id, video_id, name, status, budget, total_budget, target_roi, start_at, end_at, created_by, metadata)
         VALUES
          ($1, '${workspace1Id}', $2, $3, $4, $5, $6, $7, $8, $9, $10, '${adminUserId}', $11::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           workspace_id = EXCLUDED.workspace_id,
           product_id = EXCLUDED.product_id,
           video_id = EXCLUDED.video_id,
           name = EXCLUDED.name,
           status = EXCLUDED.status,
           budget = EXCLUDED.budget,
           total_budget = EXCLUDED.total_budget,
           target_roi = EXCLUDED.target_roi,
           start_at = EXCLUDED.start_at,
           end_at = EXCLUDED.end_at,
           created_by = EXCLUDED.created_by,
           metadata = EXCLUDED.metadata,
           updated_at = now()`,
        [
          campaign.id,
          campaign.productId,
          campaign.videoId,
          campaign.name,
          campaign.status,
          campaign.budget,
          campaign.totalBudget,
          campaign.targetRoi,
          campaign.startAt,
          campaign.endAt,
          JSON.stringify(campaign.metadata),
        ],
      );
    }

    await client.query(
      `UPDATE generation_tasks
          SET status = 'cancelled',
              updated_at = now(),
              error_code = 'local-seed-reset',
              error_message = 'Cancelled by local seed to preserve one deterministic queued task'
        WHERE workspace_id = '${workspace1Id}'
          AND status = 'queued'
          AND id <> '${generationTaskId}'`,
    );

    await client.query(
      `INSERT INTO generation_tasks
        (id, workspace_id, product_id, video_id, input_asset_id, output_asset_id, task_type, status, provider, model, prompt_version, parameters, idempotency_key, progress, created_by)
       VALUES
        ('${generationTaskId}', '${workspace1Id}', '60000000-0000-0000-0000-000000000001', NULL, '70000000-0000-0000-0000-000000000001', NULL,
         'seed-local-generation', 'queued', 'local-seed', 'demo-model-v1', 'local-v1',
         '{"source":"local-seed"}'::jsonb, '${generationTaskIdempotencyKey}', 0, '${adminUserId}')
       ON CONFLICT (workspace_id, idempotency_key) DO UPDATE SET
         product_id = EXCLUDED.product_id,
         video_id = EXCLUDED.video_id,
         input_asset_id = EXCLUDED.input_asset_id,
         output_asset_id = EXCLUDED.output_asset_id,
         task_type = EXCLUDED.task_type,
         status = EXCLUDED.status,
         provider = EXCLUDED.provider,
         model = EXCLUDED.model,
         prompt_version = EXCLUDED.prompt_version,
         parameters = EXCLUDED.parameters,
         progress = EXCLUDED.progress,
         created_by = EXCLUDED.created_by,
         error_code = NULL,
         error_message = NULL,
         updated_at = now()`,
    );

    for (const event of outboxEvents) {
      await client.query(
        `INSERT INTO outbox_events
          (id, workspace_id, topic, event_type, payload, status, attempts, dispatch_key, idempotency_key)
         VALUES
          ($1, '${workspace1Id}', $2, $3, $4::jsonb, 'pending', 0, 'local-seed', $5)
         ON CONFLICT (workspace_id, topic, idempotency_key) DO UPDATE SET
           event_type = EXCLUDED.event_type,
           payload = EXCLUDED.payload,
           status = EXCLUDED.status,
           attempts = EXCLUDED.attempts,
           dispatch_key = EXCLUDED.dispatch_key,
           last_error = NULL,
           available_at = EXCLUDED.available_at,
           published_at = NULL`,
        [event.id, event.topic, event.eventType, JSON.stringify(event.payload), event.idempotencyKey],
      );
    }
  });

  const counts = await query<{ key: string; count: string }>(
    `SELECT key, count::text
       FROM (
         SELECT 'workspaces' AS key, count(*) AS count FROM workspaces WHERE id IN ('${workspace1Id}', '${workspace2Id}')
         UNION ALL SELECT 'memberships', count(*) FROM memberships WHERE user_id = '${adminUserId}' AND workspace_id IN ('${workspace1Id}', '${workspace2Id}') AND role = 'platform_admin'
         UNION ALL SELECT 'products', count(*) FROM products WHERE workspace_id = '${workspace1Id}' AND status = 'active'
         UNION ALL SELECT 'ready_assets', count(*) FROM assets WHERE workspace_id = '${workspace1Id}' AND status = 'ready' AND deleted_at IS NULL
         UNION ALL SELECT 'approved_videos', count(*) FROM video_materials WHERE workspace_id = '${workspace1Id}' AND review_status = 'approved'
         UNION ALL SELECT 'campaign_drafts', count(*) FROM campaigns WHERE workspace_id = '${workspace1Id}' AND status = 'draft'
         UNION ALL SELECT 'campaign_active', count(*) FROM campaigns WHERE workspace_id = '${workspace1Id}' AND status = 'active'
         UNION ALL SELECT 'generation_queued', count(*) FROM generation_tasks WHERE workspace_id = '${workspace1Id}' AND status = 'queued'
         UNION ALL SELECT 'outbox_pending', count(*) FROM outbox_events WHERE workspace_id = '${workspace1Id}' AND status = 'pending'
       ) counts`,
  );

  console.log('Local seed complete.');
  for (const row of counts?.rows ?? []) {
    console.log(`${row.key}=${row.count}`);
  }
}

seed().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(closeDatabase);
