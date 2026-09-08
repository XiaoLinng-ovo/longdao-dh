-- Phase 1-05B: organization, company membership, project scope, and workspace metadata.
-- This is an additive migration. The legacy organizations/users.organization_id,
-- user_roles, and sessions.organization_id columns remain for compatibility.
-- DDL is applied only after this version is recorded by scripts/migrate-mysql.mjs.

CREATE TABLE IF NOT EXISTS `groups` (
  id VARCHAR(64) NOT NULL,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(255) NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_groups_code (code),
  KEY idx_groups_status (status),
  CONSTRAINT chk_groups_status CHECK (status IN ('active', 'suspended', 'archived'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS companies (
  id VARCHAR(64) NOT NULL,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(255) NOT NULL,
  status VARCHAR(16) NOT NULL,
  project_isolation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_companies_code (code),
  KEY idx_companies_status (status),
  CONSTRAINT chk_companies_status CHECK (status IN ('active', 'suspended', 'archived'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS group_companies (
  group_id VARCHAR(64) NOT NULL,
  company_id VARCHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (group_id, company_id),
  UNIQUE KEY uq_group_companies_company_id (company_id),
  KEY idx_group_companies_group_id (group_id),
  CONSTRAINT fk_group_companies_group FOREIGN KEY (group_id) REFERENCES `groups` (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_group_companies_company FOREIGN KEY (company_id) REFERENCES companies (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_company_memberships (
  id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  company_id VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL,
  invited_at DATETIME(3) NULL,
  joined_at DATETIME(3) NULL,
  left_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_company_memberships_user_company (user_id, company_id),
  KEY idx_user_company_memberships_user_status (user_id, status),
  KEY idx_user_company_memberships_company_status (company_id, status),
  CONSTRAINT fk_user_company_memberships_user FOREIGN KEY (user_id) REFERENCES users (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_user_company_memberships_company FOREIGN KEY (company_id) REFERENCES companies (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_user_company_memberships_status CHECK (status IN ('invited', 'active', 'suspended', 'left', 'revoked'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_group_memberships (
  id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  group_id VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_group_memberships_user_group (user_id, group_id),
  KEY idx_user_group_memberships_user_status (user_id, status),
  KEY idx_user_group_memberships_group_status (group_id, status),
  CONSTRAINT fk_user_group_memberships_user FOREIGN KEY (user_id) REFERENCES users (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_user_group_memberships_group FOREIGN KEY (group_id) REFERENCES `groups` (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_user_group_memberships_status CHECK (status IN ('active', 'suspended', 'revoked'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS projects (
  id VARCHAR(64) NOT NULL,
  company_id VARCHAR(64) NOT NULL,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(255) NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_projects_company_code (company_id, code),
  KEY idx_projects_company_status (company_id, status),
  CONSTRAINT fk_projects_company FOREIGN KEY (company_id) REFERENCES companies (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_projects_status CHECK (status IN ('active', 'suspended', 'archived'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Expand the historical global role table without deleting existing rows.
ALTER TABLE roles
  DROP CHECK chk_roles_scope,
  DROP INDEX uq_roles_code,
  ADD COLUMN status VARCHAR(16) NOT NULL DEFAULT 'active' AFTER scope,
  ADD COLUMN is_system BOOLEAN NOT NULL DEFAULT FALSE AFTER status,
  ADD COLUMN group_id VARCHAR(64) NULL AFTER is_system,
  ADD COLUMN company_id VARCHAR(64) NULL AFTER group_id,
  ADD COLUMN project_id VARCHAR(64) NULL AFTER company_id,
  ADD COLUMN role_scope_owner_key VARCHAR(64)
    GENERATED ALWAYS AS (
      CASE
        WHEN scope IN ('platform', 'organization') THEN ''
        WHEN scope = 'group' THEN group_id
        WHEN scope = 'company' THEN company_id
        WHEN scope = 'project' THEN COALESCE(project_id, '')
        ELSE NULL
      END
    ) STORED AFTER project_id,
  ADD KEY idx_roles_status (status),
  ADD KEY idx_roles_group_id (group_id),
  ADD KEY idx_roles_company_id (company_id),
  ADD KEY idx_roles_project_id (project_id),
  ADD CONSTRAINT fk_roles_group FOREIGN KEY (group_id) REFERENCES `groups` (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT fk_roles_company FOREIGN KEY (company_id) REFERENCES companies (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT fk_roles_project FOREIGN KEY (project_id) REFERENCES projects (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT chk_roles_status CHECK (status IN ('active', 'disabled', 'archived')),
  ADD CONSTRAINT chk_roles_scope CHECK (
    scope IN ('platform', 'organization', 'group', 'company', 'project')
    AND (
      (scope IN ('platform', 'organization') AND group_id IS NULL AND company_id IS NULL AND project_id IS NULL)
      OR (scope = 'group' AND group_id IS NOT NULL AND company_id IS NULL AND project_id IS NULL)
      OR (scope = 'company' AND company_id IS NOT NULL AND group_id IS NULL AND project_id IS NULL)
      OR (scope = 'project' AND project_id IS NOT NULL AND company_id IS NOT NULL AND group_id IS NULL)
      OR (scope = 'project' AND project_id IS NULL AND company_id IS NULL AND group_id IS NULL)
    )
  );

ALTER TABLE roles
  ADD UNIQUE KEY uq_roles_scope_owner_code (scope, role_scope_owner_key, code);

CREATE TABLE IF NOT EXISTS membership_roles (
  membership_id VARCHAR(64) NOT NULL,
  role_id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NULL,
  assignment_project_key VARCHAR(64)
    GENERATED ALWAYS AS (COALESCE(project_id, '')) STORED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (membership_id, role_id, assignment_project_key),
  KEY idx_membership_roles_role_id (role_id),
  KEY idx_membership_roles_project_id (project_id),
  CONSTRAINT fk_membership_roles_membership FOREIGN KEY (membership_id)
    REFERENCES user_company_memberships (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_membership_roles_role FOREIGN KEY (role_id) REFERENCES roles (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_membership_roles_project FOREIGN KEY (project_id) REFERENCES projects (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS group_membership_roles (
  group_membership_id VARCHAR(64) NOT NULL,
  role_id VARCHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (group_membership_id, role_id),
  KEY idx_group_membership_roles_role_id (role_id),
  CONSTRAINT fk_group_membership_roles_membership FOREIGN KEY (group_membership_id)
    REFERENCES user_group_memberships (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_group_membership_roles_role FOREIGN KEY (role_id) REFERENCES roles (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE sessions
  ADD COLUMN active_workspace_type VARCHAR(16) NULL AFTER organization_id,
  ADD COLUMN active_group_id VARCHAR(64) NULL AFTER active_workspace_type,
  ADD COLUMN active_company_id VARCHAR(64) NULL AFTER active_group_id,
  ADD COLUMN active_membership_id VARCHAR(64) NULL AFTER active_company_id,
  ADD COLUMN active_project_id VARCHAR(64) NULL AFTER active_membership_id,
  ADD KEY idx_sessions_active_group_id (active_group_id),
  ADD KEY idx_sessions_active_company_id (active_company_id),
  ADD KEY idx_sessions_active_membership_id (active_membership_id),
  ADD KEY idx_sessions_active_project_id (active_project_id),
  ADD KEY idx_sessions_active_workspace (active_workspace_type, active_group_id, active_company_id, active_project_id),
  ADD CONSTRAINT fk_sessions_active_group FOREIGN KEY (active_group_id) REFERENCES `groups` (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT fk_sessions_active_company FOREIGN KEY (active_company_id) REFERENCES companies (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT fk_sessions_active_membership FOREIGN KEY (active_membership_id)
    REFERENCES user_company_memberships (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT fk_sessions_active_project FOREIGN KEY (active_project_id) REFERENCES projects (id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT chk_sessions_workspace_type CHECK (
    active_workspace_type IS NULL
    OR active_workspace_type IN ('platform', 'group', 'company', 'project')
  ),
  ADD CONSTRAINT chk_sessions_workspace_consistency CHECK (
    active_workspace_type IS NULL
    OR (
      active_workspace_type = 'platform'
      AND active_group_id IS NULL AND active_company_id IS NULL
      AND active_membership_id IS NULL AND active_project_id IS NULL
    )
    OR (
      active_workspace_type = 'group'
      AND active_group_id IS NOT NULL AND active_company_id IS NULL
      AND active_membership_id IS NULL AND active_project_id IS NULL
    )
    OR (
      active_workspace_type = 'company'
      AND active_group_id IS NULL AND active_company_id IS NOT NULL
      AND active_membership_id IS NOT NULL AND active_project_id IS NULL
    )
    OR (
      active_workspace_type = 'project'
      AND active_group_id IS NULL AND active_company_id IS NOT NULL
      AND active_membership_id IS NOT NULL AND active_project_id IS NOT NULL
    )
  );