import { spawnSync } from 'node:child_process';
import { createConnection } from 'node:net';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export function parseOptions(args) {
  const [mode, ...flags] = args;
  if (!['check', 'apply'].includes(mode)) throw Error('USE_CHECK_OR_APPLY');
  const options = { mode, api: 'api', port: '5900', compose: [] };
  const seen = new Set();
  for (const flag of flags) {
    const match = /^--(api|port|project-dir|file)=(.+)$/.exec(flag);
    if (!match || (seen.has(match[1]) && match[1] !== 'file')) throw Error('INVALID_ARGUMENT');
    const [, name, value] = match;
    seen.add(name);
    if (name === 'file') options.compose.push('-f', value);
    else if (name === 'project-dir') options.compose.push('--project-directory', value);
    else options[name] = value;
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(options.api)) throw Error('INVALID_API_SERVICE');
  if (!/^[1-9]\d{0,4}$/.test(options.port) || Number(options.port) > 65535) throw Error('INVALID_VNC_PORT');
  return options;
}

export function assertLoopbackListener(tcp4, tcp6, port) {
  const portHex = Number(port).toString(16).toUpperCase();
  const listeners = [tcp4, tcp6].flatMap(table => table.split('\n').slice(1).flatMap(line => {
    const [, local, , state] = line.trim().split(/\s+/);
    if (state !== '0A') return [];
    const [address, hex] = local.split(':');
    return Number.parseInt(hex, 16).toString(16).toUpperCase() === portHex ? [address] : [];
  }));
  if (!listeners.includes('0100007F')) throw Error('VNC_NOT_LISTENING_ON_127_0_0_1');
  if (listeners.some(address => !['0100007F', '00000000000000000000000001000000'].includes(address))) {
    throw Error('VNC_PORT_NOT_LOOPBACK_ONLY');
  }
}

export function checkRfb(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: Number(port) });
    let buffer = Buffer.alloc(0);
    let version;
    const finish = error => { socket.destroy(); if (error) reject(Error(error)); else resolve(); };
    socket.setTimeout(3000, () => finish('VNC_PROBE_TIMED_OUT'));
    socket.on('error', () => finish('VNC_NOT_REACHABLE'));
    socket.on('end', () => finish('VNC_PROBE_DISCONNECTED'));
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!version) {
        if (buffer.length < 12) return;
        version = buffer.subarray(0, 12).toString('ascii');
        if (!/^RFB 003\.00[378]\n$/.test(version)) return finish('VNC_PORT_IS_NOT_RAW_RFB');
        buffer = buffer.subarray(12);
        socket.write(version);
      }
      if (version === 'RFB 003.003\n') {
        if (buffer.length >= 4) finish(buffer.readUInt32BE() === 1 ? undefined : 'VNC_REQUIRES_UNSUPPORTED_AUTHENTICATION');
      } else if (buffer.length && buffer.length >= buffer[0] + 1) {
        finish(buffer.subarray(1, 1 + buffer[0]).includes(1) ? undefined : 'VNC_REQUIRES_UNSUPPORTED_AUTHENTICATION');
      }
    });
  });
}

export async function writeDesktopPort(client, bootstrap, port, { encryptValue, decryptValue }) {
  const key = 'BUYIN_PLUGIN_DESKTOP_VNC_PORT';
  const active = await client.query(`SELECT 1 FROM commerce.buyin_collection_runs
    WHERE status IN ('queued', 'running', 'importing') LIMIT 1`);
  if (active.rowCount) return 'WAIT_FOR_ACTIVE_BUYIN_COLLECTION';
  const { rows: [existing] } = await client.query('SELECT encrypted_value FROM commerce.runtime_configuration WHERE key=$1', [key]);
  const oldValue = existing ? decryptValue(key, existing.encrypted_value, bootstrap.configEncryptionKey).trim() : '';
  if (oldValue === port) return 'CONFIGURATION_ALREADY_SET';
  if (oldValue) return 'DIFFERENT_VNC_PORT_ALREADY_CONFIGURED';
  const updated = await client.query(`INSERT INTO commerce.runtime_configuration AS cfg (key, encrypted_value) VALUES ($1, $2)
    ON CONFLICT (key) DO UPDATE SET encrypted_value=EXCLUDED.encrypted_value, revision=cfg.revision+1, updated_at=now()
    WHERE cfg.encrypted_value=$3::jsonb`, [key, encryptValue(key, port, bootstrap.configEncryptionKey), existing?.encrypted_value ?? null]);
  return updated.rowCount === 1 ? 'POSTGRESQL_CONFIGURATION_SAVED' : 'VNC_CONFIGURATION_CHANGED_CONCURRENTLY';
}

async function inspectInsideApi(port, action) {
  const { access, readFile } = await import('node:fs/promises');
  const { loadRuntimeConfig, readBootstrap, encryptValue, decryptValue, withConfigClient } = await import('@longdao/runtime-config');
  const build = './apps/server/dist/modules';
  await access(`${build}/buyin-plugin-desktop.js`).catch(() => { throw Error('DEPLOY_NEW_API_IMAGE_FIRST'); });
  const { pluginBrowserEndpoint } = await import(`${build}/buyin-plugin-browser.js`);
  try { await loadRuntimeConfig(process.env.APP_PROJECT_ROOT || process.cwd(), process.env); }
  catch { throw Error('POSTGRESQL_RUNTIME_CONFIG_UNAVAILABLE'); }

  try {
    const response = await fetch(`http://127.0.0.1:${Number(process.env.RUNTIME_PORT || 4000)}/api/ready`, { redirect: 'error', signal: AbortSignal.timeout(7500) });
    await response.body?.cancel();
    if (!response.ok) throw Error();
  } catch { throw Error('API_NOT_READY'); }
  if (process.env.BUYIN_COLLECTOR_ENABLED?.trim().toLowerCase() !== 'true' || process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS?.trim().toLowerCase() !== 'true') {
    throw Error('PLUGIN_COLLECTION_MUST_BE_ENABLED');
  }
  try {
    const response = await fetch(`${pluginBrowserEndpoint()}/json/version`, { redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (!response.ok || !(await response.json())?.Browser) throw Error();
  } catch { throw Error('DEDICATED_CHROMIUM_CDP_UNAVAILABLE'); }

  const [tcp4, tcp6] = await Promise.all([readFile('/proc/net/tcp', 'utf8'), readFile('/proc/net/tcp6', 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  })]);
  assertLoopbackListener(tcp4, tcp6, port);
  await checkRfb(port);
  const key = 'BUYIN_PLUGIN_DESKTOP_VNC_PORT';
  const previous = process.env[key]?.trim();
  if (action === 'apply') {
    const root = process.env.APP_PROJECT_ROOT || process.cwd();
    const bootstrap = await readBootstrap(root);
    const plan = await withConfigClient(bootstrap, client => writeDesktopPort(client, bootstrap, port, { encryptValue, decryptValue }));
    if (!['POSTGRESQL_CONFIGURATION_SAVED', 'CONFIGURATION_ALREADY_SET'].includes(plan)) throw Error(plan);
    return plan;
  }
  if (action === 'ready' && previous !== port) throw Error('VNC_CONFIGURATION_NOT_SAVED');
  return 'PREFLIGHT_PASSED';
}

export async function deploy(options, { run = runDockerCompose, sleep = delay, log = console.log } = {}) {
  const { mode, api, port, compose } = options;
  const command = (args, settings) => run([...compose, ...args], settings);
  const running = command(['ps', '--status', 'running', '-q', api]).trim().split(/\s+/).filter(Boolean);
  if (running.length !== 1) throw Error('REQUIRES_EXACTLY_ONE_RUNNING_API_CONTAINER');
  // Run in the API network namespace and use its protected bootstrap without exporting values to the host.
  const inspect = action => command(['exec', '-T', api, 'node', '--input-type=module', '-', port, action], {
    input: `import { createConnection } from 'node:net';
${assertLoopbackListener.toString()}
${checkRfb.toString()}
${writeDesktopPort.toString()}
${inspectInsideApi.toString()}
try { console.log(await inspectInsideApi(process.argv[2], process.argv[3])); }
catch (error) { console.error(/^[A-Z][A-Z_]+$/.test(error?.message) ? error.message : 'CONTAINER_PREFLIGHT_FAILED'); process.exitCode = 1; }`,
  }).trim();
  log(inspect(mode));
  if (mode === 'check') return;
  log('Restarting only the existing API container. Keep this deployment in a maintenance window.');
  command(['restart', api], { timeout: 90_000 });
  for (let attempt = 0; attempt < 12; attempt++) {
    try { inspect('ready'); log('API and private Chromium/RFB checks passed. Verify the admin dialog on the production site.'); return; }
    catch (error) {
      if (attempt === 11) throw Error('POST_RESTART_VERIFICATION_FAILED: ' + error.message);
      await sleep(2500);
    }
  }
}

function runDockerCompose(args, { timeout = 40_000, input } = {}) {
  const result = spawnSync('docker', ['compose', ...args], { input, timeout, encoding: 'utf8', windowsHide: true });
  if (result.status === 0) return result.stdout ?? '';
  const message = result.stderr?.trim();
  if (input && /^[A-Z][A-Z_]+$/.test(message ?? '')) throw Error(message);
  throw Error(args.includes('restart') ? 'API_RESTART_FAILED' : args.includes('ps') ? 'COMPOSE_PROJECT_UNAVAILABLE' : 'API_CONTAINER_CHECK_FAILED');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await deploy(parseOptions(process.argv.slice(2))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
