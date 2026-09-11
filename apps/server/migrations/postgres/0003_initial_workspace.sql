SET search_path TO commerce, public;

INSERT INTO organizations (id, name)
VALUES ('10000000-0000-0000-0000-000000000001', '龙道智能商业')
ON CONFLICT (id) DO NOTHING;

INSERT INTO workspaces (id, organization_id, name, timezone)
VALUES ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '默认运营空间', 'Asia/Shanghai')
ON CONFLICT (id) DO NOTHING;

INSERT INTO users (id, email, display_name, password_hash)
VALUES ('30000000-0000-0000-0000-000000000001', 'admin@longdao.local', '平台管理员', 'sha256$5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8')
ON CONFLICT (id) DO UPDATE SET password_hash = EXCLUDED.password_hash, display_name = EXCLUDED.display_name;

INSERT INTO memberships (id, user_id, workspace_id, role)
VALUES ('40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'platform_admin')
ON CONFLICT (id) DO NOTHING;

INSERT INTO brands (id, name, metadata)
VALUES ('50000000-0000-0000-0000-000000000001', '龙道精选', '{"source":"initial-seed"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO workspace_brands (workspace_id, brand_id)
VALUES ('20000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001')
ON CONFLICT DO NOTHING;

INSERT INTO products (id, workspace_id, brand_id, title, category_path, metadata)
VALUES
  ('60000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '龙道智能精选商品', ARRAY['美妆','面部护理','护肤套装'], '{"price":129,"source":"initial-seed"}'::jsonb),
  ('60000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-000000000001', '智能生活热销好物', ARRAY['家居','生活电器'], '{"price":299,"source":"initial-seed"}'::jsonb)
ON CONFLICT (id) DO NOTHING;
