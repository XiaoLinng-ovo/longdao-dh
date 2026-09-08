-- Phase 1-05B compensation migration for local D1 databases where 0002 was
-- applied before the assignment tables were added to its source file.
-- This migration is additive and intentionally does not modify legacy tables.

PRAGMA foreign_keys = ON;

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
