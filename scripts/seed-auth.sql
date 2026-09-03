-- Development-only seed for the authentication data foundation.
-- This file intentionally creates no users and stores no passwords or secrets.

BEGIN TRANSACTION;

INSERT OR IGNORE INTO organizations (id, name, status)
VALUES ('org_demo', '演示组织', 'active');

INSERT OR IGNORE INTO roles (id, code, name, scope) VALUES
  ('role_platform_admin', 'platform_admin', '平台管理员', 'platform'),
  ('role_operation_owner', 'operation_owner', '运营负责人', 'organization'),
  ('role_operator', 'operator', '运营专员', 'organization'),
  ('role_media_buyer', 'media_buyer', '投手', 'organization'),
  ('role_finance', 'finance', '财务', 'organization'),
  ('role_reviewer', 'reviewer', '审核员', 'organization');

INSERT OR IGNORE INTO permissions (id, code, name, resource, action) VALUES
  ('perm_user_manage', 'user:manage', '管理用户', 'user', 'manage'),
  ('perm_role_manage', 'role:manage', '管理角色', 'role', 'manage'),
  ('perm_product_read', 'product:read', '查看商品', 'product', 'read'),
  ('perm_product_select', 'product:select', '选择商品', 'product', 'select'),
  ('perm_video_read', 'video:read', '查看视频', 'video', 'read'),
  ('perm_video_favorite', 'video:favorite', '收藏视频', 'video', 'favorite'),
  ('perm_script_read', 'script:read', '查看脚本', 'script', 'read'),
  ('perm_script_edit', 'script:edit', '编辑脚本', 'script', 'edit'),
  ('perm_script_review', 'script:review', '审核脚本', 'script', 'review'),
  ('perm_campaign_create', 'campaign:create', '创建投放计划', 'campaign', 'create'),
  ('perm_campaign_launch', 'campaign:launch', '启动投放计划', 'campaign', 'launch'),
  ('perm_campaign_pause', 'campaign:pause', '暂停投放计划', 'campaign', 'pause'),
  ('perm_finance_read', 'finance:read', '查看财务数据', 'finance', 'read'),
  ('perm_audit_read', 'audit:read', '查看审计日志', 'audit', 'read');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role_platform_admin', id FROM permissions;

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role_operation_owner', id FROM permissions
WHERE code IN (
  'product:read', 'product:select', 'video:read', 'video:favorite',
  'script:read', 'script:edit', 'script:review', 'campaign:create',
  'campaign:launch', 'campaign:pause', 'audit:read'
);

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role_operator', id FROM permissions
WHERE code IN (
  'product:read', 'product:select', 'video:read', 'video:favorite',
  'script:read', 'script:edit'
);

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role_media_buyer', id FROM permissions
WHERE code IN (
  'product:read', 'video:read', 'campaign:create',
  'campaign:launch', 'campaign:pause'
);

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role_finance', id FROM permissions
WHERE code IN ('finance:read', 'audit:read');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
SELECT 'role_reviewer', id FROM permissions
WHERE code IN ('script:read', 'script:review', 'audit:read');

COMMIT;
