SET search_path TO commerce, public;

-- Enrich the two seed products with real board metrics so server-mode product
-- cards and analytics stop showing zeros.
UPDATE products
SET metadata = metadata || '{"gmv":4820000,"growth":23.5,"conversionRate":8.6,"sales":28640,"price":129,"settlement":980000,"commissionRate":0.18,"score":92.4}'::jsonb,
    updated_at = now()
WHERE id = '60000000-0000-0000-0000-000000000001';

UPDATE products
SET metadata = metadata || '{"gmv":3150000,"growth":17.2,"conversionRate":6.8,"sales":18210,"price":299,"settlement":640000,"commissionRate":0.15,"score":86.7}'::jsonb,
    updated_at = now()
WHERE id = '60000000-0000-0000-0000-000000000002';

-- Video assets (status ready, never soft-deleted) backing the seeded materials.
INSERT INTO assets (id, workspace_id, storage_provider, bucket, object_key, asset_type, mime_type, byte_size, duration_seconds, status)
VALUES
  ('70000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 's3', 'longdao-media', 'demo/videos/blush-selection.mp4', 'video', 'video/mp4', 18874368, 42, 'ready'),
  ('70000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', 's3', 'longdao-media', 'demo/videos/commute-makeup.mp4', 'video', 'video/mp4', 15728640, 35, 'ready'),
  ('70000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000001', 's3', 'longdao-media', 'demo/videos/dual-serum.mp4', 'video', 'video/mp4', 24641536, 55, 'ready'),
  ('70000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000001', 's3', 'longdao-media', 'demo/videos/sun-umbrella.mp4', 'video', 'video/mp4', 27787264, 62, 'ready'),
  ('70000000-0000-0000-0000-000000000005', '20000000-0000-0000-0000-000000000001', 's3', 'longdao-media', 'demo/videos/coffee-three-ways.mp4', 'video', 'video/mp4', 21543219, 48, 'ready')
ON CONFLICT (id) DO NOTHING;

-- Approved video materials linked to the two seeded products.
INSERT INTO video_materials (id, workspace_id, product_id, asset_id, title, source_platform, creator_name, review_status, views, conversion_rate, duration_seconds)
VALUES
  ('80000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000001', '黄皮腮红怎么选？这块真的显白', '抖音', '小敏的美妆日记', 'approved', 3800000, 8.9, 42),
  ('80000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000002', '通勤妆容五分钟搞定', '抖音', 'Luna老师', 'approved', 2100000, 7.6, 35),
  ('80000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000003', '双抗精华空瓶分享', '快手', '护肤阿姨', 'approved', 760000, 5.2, 55),
  ('80000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000002', '70000000-0000-0000-0000-000000000004', '防晒伞测评：真的能降温吗', '小红书', '户外研究所', 'approved', 1800000, 6.4, 62),
  ('80000000-0000-0000-0000-000000000005', '20000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000002', '70000000-0000-0000-0000-000000000005', '一杯咖啡的三种喝法', '抖音', '咖啡实验室', 'approved', 960000, 5.9, 48)
ON CONFLICT (id) DO NOTHING;
