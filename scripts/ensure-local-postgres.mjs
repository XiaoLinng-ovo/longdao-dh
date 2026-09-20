import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { loadLocalEnv } from './load-local-env.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
await loadLocalEnv(rootDir);

const DEFAULT_DATABASE_URL =
  'postgresql://postgres:1qaz%21QAZ@127.0.0.1:5432/longdao_commerce';
const connectionString = process.env.DATABASE_URL || DEFAULT_DATABASE_URL;

function required(value, label) {
  if (!value) throw new Error(`${label} is required.`);
  return value;
}

function parsePostgresConnectionUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(
      `DATABASE_URL 不是合法 URL：${redactConnectionString(value)}。请检查根目录 .env。`,
    );
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(
      `DATABASE_URL 必须以 postgres:// 或 postgresql:// 开头，当前为 ${url.protocol}//。`,
    );
  }

  const database = url.pathname.replace(/^\//u, '') || 'postgres';
  const hostname = url.hostname || '127.0.0.1';
  const port = url.port ? Number(url.port) : 5432;
  const username = url.username ? decodeURIComponent(url.username) : 'postgres';
  const password = url.password ? decodeURIComponent(url.password) : '';
  const display = `${url.protocol}//${username || 'postgres'}:******@${hostname}:${port}/${database}`;

  return {
    database: required(decodeURIComponent(database), 'database'),
    hostname: required(hostname, 'hostname'),
    port,
    username: required(username, 'username'),
    password,
    display,
    connectionString: value,
  };
}

function redactConnectionString(value) {
  if (!value) return '<empty>';
  try {
    const url = new URL(value);
    if (url.protocol === 'postgres:' || url.protocol === 'postgresql:') {
      const username = url.username || 'postgres';
      const database = url.pathname.replace(/^\//u, '') || 'postgres';
      return `${url.protocol}//${username}:******@${url.hostname || '127.0.0.1'}:${url.port || 5432}/${database}`;
    }
  } catch {
    // fall through to blanket redaction
  }

  try {
    return value.replace(/:[^:@/]+@/u, ':******@');
  } catch {
    return '<unable to redact connection string>';
  }
}

function loadPg() {
  const require = createRequire(import.meta.url);
  const candidates = [
    join(rootDir, 'node_modules', 'pg', 'lib', 'index.js'),
    join(rootDir, 'apps', 'server', 'node_modules', 'pg', 'lib', 'index.js'),
  ];

  const errors = [];
  try {
    return require('pg');
  } catch (error) {
    errors.push(error.message);
  }

  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (error) {
      errors.push(`${candidate}: ${error.message}`);
    }
  }

  console.error(
    [
      '未找到 PostgreSQL 客户端依赖 pg。',
      '请先安装项目依赖：npm install',
      '如果依赖仍在 apps/server workspace 内，请确认 npm workspaces 已正确 hoist pg。',
      ...errors,
    ].join('\n'),
  );
  process.exit(1);
}

function printNoPasswordGuidance() {
  if (process.env.LOCAL_PG_NO_PASSWORD !== '1') return;

  console.log(`
🔓 LOCAL_PG_NO_PASSWORD=1
本脚本不会修改 PostgreSQL 认证配置，只输出本地开发建议。

如果确实要把 127.0.0.1/32 本地连接改为 trust（仅限本机开发，不建议用于正式环境）：
- 找到 PostgreSQL 数据目录下的 pg_hba.conf。Windows 常见示例：
  C:\\Program Files\\PostgreSQL\\17\\data\\pg_hba.conf
- 将 127.0.0.1/32 行的 METHOD 从 scram-sha-256（或 md5）改为 trust。
- 重启 PostgreSQL 服务，例如：
  Restart-Service postgresql-x64-17
- 然后把根目录 .env 中 DATABASE_URL 改为无密码形式，例如：
  postgresql://postgres@127.0.0.1:5432/longdao_commerce

继续使用密码也同样适用于本地开发，当前 .env 中的 1qaz!QAZ 已验证可连接。
修改认证策略有风险；正式环境必须保持带密码和更严格的 pg_hba.conf 配置。
`);
}

function printConnectionFailureHint(error, connection) {
  const code = error?.code;
  const message = String(error?.message ?? error);

  console.error(`❌ PostgreSQL 连接不可用：${connection.display}`);
  console.error(`错误：${message.replaceAll(connection.password, '******')}`);
  console.error('');

  if (code === 'ECONNREFUSED' || message.includes('ECONNREFUSED')) {
    console.error(
      [
        '可能 PostgreSQL 服务尚未启动。',
        'Windows 本地可尝试：',
        '  1. 服务启动：Get-Service *postgres* | Start-Service',
        '  2. 使用 pg_ctl 启动：pg_ctl -D "C:\\Program Files\\PostgreSQL\\17\\data" start',
        '  3. 若未安装：winget install PostgreSQL.PostgreSQL',
        '  4. 安装后确认 127.0.0.1:5432 监听并重新运行本脚本。',
      ].join('\n'),
    );
  } else if (code === '28P01' || message.includes('password authentication failed')) {
    console.error(
      [
        'PostgreSQL 可访问，但用户名/密码校验失败。',
        '请检查根目录 .env 中 DATABASE_URL 的 postgres 密码是否为 1qaz!QAZ。',
        '如果仅想本地无密码开发，设置 LOCAL_PG_NO_PASSWORD=1 可查看说明，但不要降低正式环境安全策略。',
      ].join('\n'),
    );
  } else if (code === '3D000' || message.includes('database') && message.includes('does not exist')) {
    console.error(
      [
        '已连接到 PostgreSQL，但目标数据库不存在。',
        '可执行：createdb -h 127.0.0.1 -p 5432 -U postgres longdao_commerce',
        '或先启动 PostgreSQL 管理工具手动创建 longdao_commerce。',
      ].join('\n'),
    );
  } else {
    console.error(
      [
        '无法完成 SELECT 1 检测。',
        '请确认 PostgreSQL 已启动、监听 127.0.0.1:5432，且 .env 中 DATABASE_URL 正确。',
        '详细步骤见 docs/local-postgres-quickstart.md。',
      ].join('\n'),
    );
  }
}

async function main() {
  printNoPasswordGuidance();

  let connection;
  try {
    connection = parsePostgresConnectionUrl(connectionString);
  } catch (error) {
    console.error(`❌ ${error.message}`);
    process.exit(1);
  }

  const pg = loadPg();
  const client = new pg.Client({
    connectionString: connection.connectionString,
    connectionTimeoutMillis: 5000,
  });

  let connected = false;
  try {
    await client.connect();
    connected = true;
    await client.query('SELECT 1');
    console.log(`✅ PostgreSQL 连接成功：${connection.display}`);
    console.log(`   主机：${connection.hostname}:${connection.port}`);
    console.log(`   数据库：${connection.database}`);
    console.log(`   用户：${connection.username}`);

    if (connection.username === 'postgres') {
      console.log('');
      console.log('📋 可选本地状态检查（用户为 postgres）：');
      try {
        const databaseResult = await client.query(
          `SELECT datname
             FROM pg_database
            WHERE datistemplate = false
            ORDER BY datname`,
        );
        const databases = databaseResult.rows.map((row) => row.datname);
        console.log(`   数据库列表：${databases.length > 0 ? databases.join(', ') : '(未查询到)'}`);
      } catch (error) {
        console.warn(`   数据库列表查询失败：${String(error?.message ?? error)}`);
      }

      try {
        const tableResult = await client.query(
          `SELECT current_schema() AS schema_name,
                  count(*)::int AS table_count
             FROM information_schema.tables
            WHERE table_schema = current_schema()`,
        );
        const row = tableResult.rows[0];
        if (row) {
          console.log(`   当前 schema（${row.schema_name}）表数量：${row.table_count}`);
        }
      } catch (error) {
        console.warn(`   当前 schema 表数量查询失败：${String(error?.message ?? error)}`);
      }
    }

    console.log('');
    console.log('后续步骤：');
    console.log('  npm run db:migrate:server');
    console.log('  npm run db:seed:server');
  } catch (error) {
    printConnectionFailureHint(error, connection);
    process.exitCode = 1;
  } finally {
    if (connected) {
      await client.end().catch(() => {});
    }
  }
}

await main();

