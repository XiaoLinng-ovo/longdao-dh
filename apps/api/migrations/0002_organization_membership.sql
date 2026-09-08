-- Phase 1-05B: organization, company membership, project scope, and workspace metadata.
-- This is an additive migration. The legacy organizations/users.organization_id,
-- user_roles, and sessions.organization_id columns remain for compatibility.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'archived')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_groups_status
  ON groups(status);

CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'archived')),
  project_isolation_enabled INTEGER NOT NULL DEFAULT 0 CHECK (project_isolation_enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_companies_status
  ON companies(status);

CREATE TABLE IF NOT EXISTS group_companies (
  group_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT pk_group_companies PRIMARY KEY (group_id, company_id),
  CONSTRAINT fk_group_companies_group
    FOREIGN KEY (group_id) REFERENCES groups(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_group_companies_company
    FOREIGN KEY (company_id) REFERENCES companies(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_group_companies_company_id
  ON group_companies(company_id);

CREATE INDEX IF NOT EXISTS idx_group_companies_group_id
  ON group_companies(group_id);

CREATE TABLE IF NOT EXISTS user_company_memberships (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'suspended', 'left', 'revoked')),
  invited_at TEXT,
  joined_at TEXT,
  left_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT uq_user_company_memberships_user_company UNIQUE (user_id, company_id),
  CONSTRAINT fk_user_company_memberships_user
    FOREIGN KEY (user_id) REFERENCES users(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_user_company_memberships_company
    FOREIGN KEY (company_id) REFERENCES companies(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_user_company_memberships_user_status
  ON user_company_memberships(user_id, status);

CREATE INDEX IF NOT EXISTS idx_user_company_memberships_company_status
  ON user_company_memberships(company_id, status);

CREATE TABLE IF NOT EXISTS user_group_memberships (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT uq_user_group_memberships_user_group UNIQUE (user_id, group_id),
  CONSTRAINT fk_user_group_memberships_user
    FOREIGN KEY (user_id) REFERENCES users(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_user_group_memberships_group
    FOREIGN KEY (group_id) REFERENCES groups(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_user_group_memberships_user_status
  ON user_group_memberships(user_id, status);

CREATE INDEX IF NOT EXISTS idx_user_group_memberships_group_status
  ON user_group_memberships(group_id, status);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'archived')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT uq_projects_company_code UNIQUE (company_id, code),
  CONSTRAINT fk_projects_company
    FOREIGN KEY (company_id) REFERENCES companies(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_projects_company_status
  ON projects(company_id, status);

-- SQLite cannot alter an existing CHECK constraint in place. Rebuild roles and
-- its two direct child tables while preserving all historical rows. The child
-- tables are renamed first so the old role table can be removed without
-- violating foreign-key enforcement in local D1.
ALTER TABLE user_roles RENAME TO user_roles_legacy;
ALTER TABLE role_permissions RENAME TO role_permissions_legacy;
ALTER TABLE roles RENAME TO roles_legacy;

CREATE TABLE roles (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('platform', 'organization', 'group', 'company', 'project')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'archived')),
  is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
  group_id TEXT,
  company_id TEXT,
  project_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT chk_roles_scope_owner CHECK (
    (scope IN ('platform', 'organization') AND group_id IS NULL AND company_id IS NULL AND project_id IS NULL)
    OR (scope = 'group' AND group_id IS NOT NULL AND company_id IS NULL AND project_id IS NULL)
    OR (scope = 'company' AND company_id IS NOT NULL AND group_id IS NULL AND project_id IS NULL)
    OR (scope = 'project' AND project_id IS NOT NULL AND company_id IS NOT NULL AND group_id IS NULL)
    OR (scope = 'project' AND project_id IS NULL AND company_id IS NULL AND group_id IS NULL)
  ),
  CONSTRAINT fk_roles_group
    FOREIGN KEY (group_id) REFERENCES groups(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_roles_company
    FOREIGN KEY (company_id) REFERENCES companies(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_roles_project
    FOREIGN KEY (project_id) REFERENCES projects(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

INSERT INTO roles (id, code, name, scope, status, is_system, created_at)
SELECT id, code, name, scope, 'active', 0, created_at
FROM roles_legacy;

CREATE TABLE user_roles (
  user_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT pk_user_roles PRIMARY KEY (user_id, role_id, organization_id),
  CONSTRAINT fk_user_roles_user
    FOREIGN KEY (user_id) REFERENCES users(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_user_roles_role
    FOREIGN KEY (role_id) REFERENCES roles(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_user_roles_organization
    FOREIGN KEY (organization_id) REFERENCES organizations(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

INSERT INTO user_roles (user_id, role_id, organization_id, created_at)
SELECT user_id, role_id, organization_id, created_at
FROM user_roles_legacy;

CREATE TABLE role_permissions (
  role_id TEXT NOT NULL,
  permission_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT pk_role_permissions PRIMARY KEY (role_id, permission_id),
  CONSTRAINT fk_role_permissions_role
    FOREIGN KEY (role_id) REFERENCES roles(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_role_permissions_permission
    FOREIGN KEY (permission_id) REFERENCES permissions(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

INSERT INTO role_permissions (role_id, permission_id, created_at)
SELECT role_id, permission_id, created_at
FROM role_permissions_legacy;

DROP TABLE user_roles_legacy;
DROP TABLE role_permissions_legacy;
DROP TABLE roles_legacy;

CREATE INDEX IF NOT EXISTS idx_roles_scope ON roles(scope);
CREATE INDEX IF NOT EXISTS idx_roles_status ON roles(status);
CREATE INDEX IF NOT EXISTS idx_roles_group_id ON roles(group_id);
CREATE INDEX IF NOT EXISTS idx_roles_company_id ON roles(company_id);
CREATE INDEX IF NOT EXISTS idx_roles_project_id ON roles(project_id);
CREATE INDEX IF NOT EXISTS idx_user_roles_organization_id ON user_roles(organization_id);
CREATE INDEX IF NOT EXISTS idx_user_roles_role_id ON user_roles(role_id);
CREATE INDEX IF NOT EXISTS idx_role_permissions_permission_id ON role_permissions(permission_id);

CREATE TABLE IF NOT EXISTS membership_roles (
  id TEXT PRIMARY KEY NOT NULL,
  membership_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  project_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT fk_membership_roles_membership
    FOREIGN KEY (membership_id) REFERENCES user_company_memberships(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_membership_roles_role
    FOREIGN KEY (role_id) REFERENCES roles(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_membership_roles_project
    FOREIGN KEY (project_id) REFERENCES projects(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_membership_roles_assignment
  ON membership_roles(membership_id, role_id, COALESCE(project_id, ''));

CREATE INDEX IF NOT EXISTS idx_membership_roles_role_id
  ON membership_roles(role_id);

CREATE INDEX IF NOT EXISTS idx_membership_roles_project_id
  ON membership_roles(project_id);

CREATE TABLE IF NOT EXISTS group_membership_roles (
  group_membership_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT pk_group_membership_roles PRIMARY KEY (group_membership_id, role_id),
  CONSTRAINT fk_group_membership_roles_membership
    FOREIGN KEY (group_membership_id) REFERENCES user_group_memberships(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_group_membership_roles_role
    FOREIGN KEY (role_id) REFERENCES roles(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_group_membership_roles_role_id
  ON group_membership_roles(role_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_platform_code
  ON roles(code)
  WHERE scope = 'platform';

CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_organization_code
  ON roles(code)
  WHERE scope = 'organization';

CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_group_code
  ON roles(group_id, code)
  WHERE scope = 'group' AND group_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_company_code
  ON roles(company_id, code)
  WHERE scope = 'company' AND company_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_roles_project_code
  ON roles(project_id, code)
  WHERE scope = 'project' AND project_id IS NOT NULL;
ALTER TABLE sessions ADD COLUMN active_workspace_type TEXT
  CHECK (active_workspace_type IS NULL OR active_workspace_type IN ('platform', 'group', 'company', 'project'));

ALTER TABLE sessions ADD COLUMN active_group_id TEXT
  REFERENCES groups(id) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE sessions ADD COLUMN active_company_id TEXT
  REFERENCES companies(id) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE sessions ADD COLUMN active_membership_id TEXT
  REFERENCES user_company_memberships(id) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE sessions ADD COLUMN active_project_id TEXT
  REFERENCES projects(id) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_sessions_active_group_id
  ON sessions(active_group_id);

CREATE INDEX IF NOT EXISTS idx_sessions_active_company_id
  ON sessions(active_company_id);

CREATE INDEX IF NOT EXISTS idx_sessions_active_membership_id
  ON sessions(active_membership_id);

CREATE INDEX IF NOT EXISTS idx_sessions_active_project_id
  ON sessions(active_project_id);

CREATE INDEX IF NOT EXISTS idx_sessions_active_workspace
  ON sessions(active_workspace_type, active_group_id, active_company_id, active_project_id);

CREATE TRIGGER IF NOT EXISTS trg_sessions_workspace_consistency_insert
BEFORE INSERT ON sessions
FOR EACH ROW
WHEN NEW.active_workspace_type IS NOT NULL
  AND NOT (
    (NEW.active_workspace_type = 'platform'
      AND NEW.active_group_id IS NULL AND NEW.active_company_id IS NULL
      AND NEW.active_membership_id IS NULL AND NEW.active_project_id IS NULL)
    OR (NEW.active_workspace_type = 'group'
      AND NEW.active_group_id IS NOT NULL AND NEW.active_company_id IS NULL
      AND NEW.active_membership_id IS NULL AND NEW.active_project_id IS NULL)
    OR (NEW.active_workspace_type = 'company'
      AND NEW.active_group_id IS NULL AND NEW.active_company_id IS NOT NULL
      AND NEW.active_membership_id IS NOT NULL AND NEW.active_project_id IS NULL)
    OR (NEW.active_workspace_type = 'project'
      AND NEW.active_group_id IS NULL AND NEW.active_company_id IS NOT NULL
      AND NEW.active_membership_id IS NOT NULL AND NEW.active_project_id IS NOT NULL)
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid session workspace consistency');
END;

CREATE TRIGGER IF NOT EXISTS trg_sessions_workspace_consistency_update
BEFORE UPDATE OF active_workspace_type, active_group_id, active_company_id, active_membership_id, active_project_id ON sessions
FOR EACH ROW
WHEN NEW.active_workspace_type IS NOT NULL
  AND NOT (
    (NEW.active_workspace_type = 'platform'
      AND NEW.active_group_id IS NULL AND NEW.active_company_id IS NULL
      AND NEW.active_membership_id IS NULL AND NEW.active_project_id IS NULL)
    OR (NEW.active_workspace_type = 'group'
      AND NEW.active_group_id IS NOT NULL AND NEW.active_company_id IS NULL
      AND NEW.active_membership_id IS NULL AND NEW.active_project_id IS NULL)
    OR (NEW.active_workspace_type = 'company'
      AND NEW.active_group_id IS NULL AND NEW.active_company_id IS NOT NULL
      AND NEW.active_membership_id IS NOT NULL AND NEW.active_project_id IS NULL)
    OR (NEW.active_workspace_type = 'project'
      AND NEW.active_group_id IS NULL AND NEW.active_company_id IS NOT NULL
      AND NEW.active_membership_id IS NOT NULL AND NEW.active_project_id IS NOT NULL)
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid session workspace consistency');
END;