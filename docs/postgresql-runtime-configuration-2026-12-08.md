# PostgreSQL Runtime Configuration

## Effective Sources

Application startup no longer loads .env, .env.local or other Vite env files.
Platform/enterprise model connections, prompts, workspace settings and SMTP
administration retain their existing PostgreSQL tables and permission rules.
Former server environment settings live in commerce.runtime_configuration.
Each value uses AES-256-GCM with the configuration key as authenticated data.

The startup snapshot overwrites inherited application settings and removes
missing application keys. Existing synchronous consumers still read this
snapshot through process.env; this is compatibility plumbing, not an env-file
fallback. Changes to runtime_configuration take effect on service restart.
Do not hot-reload infrastructure credentials while paid jobs are executing.

## Necessary External Bootstrap

.local/bootstrap/connection.json is ignored by Git and protected with local
filesystem permissions. APP_BOOTSTRAP_FILE can select a separate protected
file for a deployment identity or an isolated test. The file holds the
PostgreSQL connection, runtime configuration encryption key, existing settings
master key and optional independent recovery/payment root key material.
Database credentials and encryption roots cannot be recovered from the same
database they are needed to connect to or decrypt. Back up this file separately
from database dumps, source artifacts and independent closure ledgers.

OS variables and deployment identity (process ports, release ID, executable
search path and immutable release root) are not business settings. Launchers
supply these separately. A launcher can disable workers, never enable them
against the database worker policy.

## Administration

- npm run config:list prints key names, revision and update time, never values.
- npm run config:set -- --key=NAME reads the value from standard input.
- Empty standard input is rejected unless --allow-empty is explicitly supplied.
- npm run config:import -- --from=- imports a JSON object from standard input.
- A trusted legacy file can be imported once using --from=<absolute-path>.
- Import preserves existing database values and refuses bootstrap conflicts.
- Restart the owning service after changing the startup snapshot.
- Existing web administration pages remain the preferred interface for model,
  prompt, SMTP and tenant-specific settings already stored in PostgreSQL.

Import is the only entry point that parses an explicitly supplied legacy env
file. The old .env file was retained, not deleted; normal services ignore it.
No web endpoint exposes or edits root keys or arbitrary process variables.

## Verification And Release Scope

Migration 0139 adds the configuration store and initialization marker. Local
configuration was imported explicitly and the source-development manager was
restarted. This does not publish or activate a production release. Production
artifacts now include their own immutable copy of the configuration reader.
Integration tests use disposable PostgreSQL databases and synthetic secrets.
