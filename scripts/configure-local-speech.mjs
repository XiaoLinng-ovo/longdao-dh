import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { loadLocalEnv } from './load-local-env.mjs';
await loadLocalEnv();
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const token = (await readFile(resolve('.local/speech-gateway/gateway-token.key'), 'utf8')).trim();
const ready = await fetch('http://127.0.0.1:8001/ready', { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(5000) });
const status = await ready.json();
if (!ready.ok || !status.ready || typeof status.transcription_model !== 'string' || !status.transcription_model.startsWith('faster-whisper-')) throw new Error('Speech gateway must be ready before configuring platform');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: '-c search_path=commerce,public' });
const client = await pool.connect();
try {
  const requestedWorkspace = process.argv[2];
  const workspaces = await client.query('SELECT id FROM workspaces WHERE ($1::uuid IS NULL OR id=$1::uuid) ORDER BY created_at', [requestedWorkspace ?? null]);
  if (workspaces.rows.length !== 1) throw new Error('Specify the workspace UUID: found ' + workspaces.rows.length + ' workspaces');
  const workspaceId = workspaces.rows[0].id;
  const previous = await client.query("SELECT values->'providers'->'fission_audio' AS speech FROM workspace_settings WHERE workspace_id=$1 AND section='api-credentials'", [workspaceId]);
  const backup = resolve('.local/speech-gateway/platform-settings-before-' + Date.now() + '.json');
  await writeFile(backup, JSON.stringify({ workspaceId, fission_audio: previous.rows[0]?.speech ?? null }, null, 2));
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['local-speech:' + workspaceId]);
  const existing = await client.query("SELECT id FROM ai_model_configs WHERE workspace_id=$1 AND name='本地语音网关' AND deleted_at IS NULL FOR UPDATE", [workspaceId]);
  const connection = existing.rows.length
    ? await client.query("UPDATE ai_model_configs SET base_url='http://127.0.0.1:8001/v1',api_key=$2,model='kokoro-zh',enabled=true,updated_at=now() WHERE id=$1 RETURNING id", [existing.rows[0].id, token])
    : await client.query("INSERT INTO ai_model_configs(id,workspace_id,name,base_url,api_key,model,enabled,is_default) VALUES($1,$2,'本地语音网关','http://127.0.0.1:8001/v1',$3,'kokoro-zh',true,false) RETURNING id", [randomUUID(), workspaceId, token]);
  const settings = { enabled: true, publicConfig: { configId: connection.rows[0].id, transcriptionModel: status.transcription_model, speechModel: 'kokoro-zh', voice: 'zf_001' } };
  await client.query("INSERT INTO workspace_settings(workspace_id,section,values) VALUES($1,'api-credentials',$2::jsonb) ON CONFLICT(workspace_id,section) DO UPDATE SET values=jsonb_set(workspace_settings.values,'{providers}',COALESCE(workspace_settings.values->'providers','{}'::jsonb)||$3::jsonb),updated_at=now()", [workspaceId, JSON.stringify({ providers: { fission_audio: settings } }), JSON.stringify({ fission_audio: settings })]);
  await client.query('COMMIT');
  console.log(JSON.stringify({ configured: true, workspaceId, baseUrl: 'http://127.0.0.1:8001/v1', ...settings.publicConfig, backup }, null, 2));
} catch (error) { await client.query('ROLLBACK'); throw error; }
finally { client.release(); await pool.end(); }
