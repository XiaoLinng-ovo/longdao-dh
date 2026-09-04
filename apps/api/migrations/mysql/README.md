# MySQL migrations

This directory contains the independent migration history for the formal MySQL database. The historical D1 migrations in the parent directory are retained and are not reused by this runner.

- Files use the sortable `NNNN_description.sql` naming convention.
- `scripts/migrate-mysql.mjs` records applied versions in `schema_migrations`.
- Migrations are applied in filename order and are intended to be safe to re-run where the SQL uses `IF NOT EXISTS`.
- The runner requires `DB_HOST`, `DB_USER`, and `DB_PASSWORD`; `DB_NAME` defaults to `smart_commerce` and `DB_PORT` defaults to `3306`.
- The runner uses the optional Node.js `mysql2` driver when it is available. It does not run in Cloudflare Workers and does not configure a production connection by itself.

The current migration contains only the Phase 1 authentication tables. Future product, video, campaign, and other business migrations must be added here as new numbered files rather than modifying applied migrations.
