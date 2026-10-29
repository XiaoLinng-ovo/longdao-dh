# Local Redis on Windows

This development setup uses the community Windows port of Redis 7.4.9 from
`redis-windows/redis-windows`. It is not an official native Redis distribution
and should not be used as the production deployment guide.

## Installation

Download the `Redis-7.4.9-Windows-x64-msys2.zip` asset from the project's
GitHub release `7.4.9`, verify its SHA-256 digest, and extract it under
`.local/redis/bin/` in the repository root.

Expected executable:

```text
.local/redis/bin/Redis-7.4.9-Windows-x64-msys2/redis-server.exe
```

Verified archive SHA-256:

```text
98af6511ca35601cc8d8200a92318e00f9d2d5425a9f7f3e8f699d3bdd59dcf6
```

## Startup

Set these values in the root `.env`, preserving all other settings:

```dotenv
REDIS_URL=redis://127.0.0.1:6379/0
ENABLE_WORKERS=true
```

Start Redis before the backend:

```powershell
npm run dev:redis
npm run dev:server
```

The Redis command starts a hidden background process and waits for `PONG`.
Running it again reuses a reachable instance. It does not install a Windows
service or start automatically after reboot. Restart the backend after changing
its environment, then use the existing `npm run dev:web` frontend command.

`scripts/local-redis.conf` binds only to `127.0.0.1`, enables protected mode and
AOF persistence with a one-second flush interval, and uses `noeviction` for
BullMQ queues. There is no password because this is a loopback-only development
instance. Do not expose its port to the network.

Data is stored in `.local/redis/data/`; logs and the process record are in
`.local/runtime/redis.*`. Both locations are ignored by Git. Do not remove the
data directory during normal restarts.

## Verification and Shutdown

Use the bundled CLI from the repository root:

```powershell
& '.\.local\redis\bin\Redis-7.4.9-Windows-x64-msys2\redis-cli.exe' -h 127.0.0.1 -p 6379 PING
& '.\.local\redis\bin\Redis-7.4.9-Windows-x64-msys2\redis-cli.exe' -h 127.0.0.1 -p 6379 SHUTDOWN
```

Stop the backend before shutting down Redis. A successful health endpoint alone
does not prove workers are running; check BullMQ worker registrations for
`generation`, `outbox-dispatch`, `material-processing`, `campaign-sync`, and
`order-sync` as well.

With Redis and the backend running, verify Outbox publishing and consumption:

```powershell
node --env-file=.env --import tsx --test tests/outbox-queue.test.mts
```

This regression check uses synthetic event IDs and does not insert business rows.
