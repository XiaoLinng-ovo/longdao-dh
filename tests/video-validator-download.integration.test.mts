import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { billingTestDatabase } from './billing-test-database.mts';
import { buildApp } from '../apps/server/src/app.ts';
import { query } from '../apps/server/src/infrastructure/postgres.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { claimDownloadJob, ingestDownloadBuffer } from '../apps/server/src/modules/video-download-service.ts';

test('validator failure creates no task; recovering environment creates, verifies and restores a download', { skip: !process.env.DATABASE_URL, timeout: 120000 }, async () => {
  const dispose = await billingTestDatabase();
  const app = buildApp(); app.log.level = 'silent';
  const workspaceId = randomUUID(), organizationId = randomUUID(), userId = randomUUID(), productId = randomUUID(), sourceId = randomUUID();
  const storage = getObjectStorage();
  const originalProbe = process.env.FFPROBE_PATH;
  try {
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [organizationId, 'Validator test']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspaceId, organizationId, 'Validator test']);
    await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [userId, userId+'@test.invalid', 'Validator test']);
    await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [userId, workspaceId]);
    await query('INSERT INTO products(id,workspace_id,title) VALUES($1,$2,$3)', [productId, workspaceId, 'Validator fixture product']);
    await query("INSERT INTO video_materials(id,workspace_id,product_id,title,review_status,metadata) VALUES($1,$2,$3,$4,'pending',$5::jsonb)",
      [sourceId, workspaceId, productId, 'Validator fixture source', JSON.stringify({ downloadStatus:'link_only', sourceUrl:'https://www.douyin.com/video/1234567890123456789' })]);
    const { token } = await createSession(userId, workspaceId);
    const headers = { authorization: 'Bearer '+token };
    const payload = { requestKey: randomUUID(), sourceIds: [sourceId], productIds: [productId] };
    process.env.FFPROBE_PATH = 'D:/longdao-missing-probe-fixture/ffprobe.exe';
    const unavailable = await app.inject({ method:'POST', url:'/api/v1/video-downloads', headers, payload });
    assert.equal(unavailable.statusCode, 503, unavailable.body);
    assert.equal(unavailable.json().error.code, 'VIDEO_VALIDATOR_UNAVAILABLE');
    assert.match(unavailable.json().error.message, /ffprobe.exe.*FFMPEG_PATH/);
    assert.equal((await query('SELECT count(*)::int AS count FROM video_download_batches'))!.rows[0].count, 0);
    if (originalProbe === undefined) delete process.env.FFPROBE_PATH; else process.env.FFPROBE_PATH = originalProbe;
    const created = await app.inject({ method:'POST', url:'/api/v1/video-downloads', headers, payload });
    assert.equal(created.statusCode, 201, created.body);
    const batch = created.json().data;
    const duplicate = await app.inject({ method:'POST', url:'/api/v1/video-downloads', headers, payload });
    assert.equal(duplicate.json().data.id, batch.id);
    const job = await claimDownloadJob('browser', workspaceId); assert.ok(job);
    const bytes = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-v','error','-f','lavfi','-i','color=c=green:s=64x64:r=12:d=1',
      '-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'], { windowsHide:true, timeout:30000 });
    const materialId = await ingestDownloadBuffer(job, bytes);
    const status = await app.inject({ method:'GET', url:'/api/v1/video-downloads/'+batch.id, headers });
    assert.equal(status.statusCode, 200);
    assert.equal(status.json().data.ready, true);
    assert.equal(status.json().data.jobs[0].materialId, materialId);
    const material = (await query<{ bucket:string; object_key:string; checksum:string; metadata:Record<string,unknown> }>('SELECT a.bucket,a.object_key,a.checksum,v.metadata FROM assets a JOIN video_materials v ON v.asset_id=a.id WHERE v.id=$1', [materialId]))!.rows[0];
    const stored = await storage.readObject(material.bucket, material.object_key, 1024*1024);
    assert.equal(createHash('sha256').update(stored).digest('hex'), material.checksum);
    assert.equal(material.metadata.mediaValidated, true);
    const active = await app.inject({ method:'GET', url:'/api/v1/video-downloads/active', headers });
    assert.equal(active.json().data.id, batch.id);
    const unauthenticated = await app.inject({ method:'GET', url:'/api/v1/video-downloads/'+batch.id });
    assert.equal(unauthenticated.statusCode, 401);
  } finally {
    if (originalProbe === undefined) delete process.env.FFPROBE_PATH; else process.env.FFPROBE_PATH = originalProbe;
    const objects = await query<{ bucket:string; object_key:string }>('SELECT bucket,object_key FROM assets WHERE workspace_id=$1', [workspaceId]);
    for (const object of objects?.rows ?? []) await storage.deleteObject(object.bucket, object.object_key);
    await app.close();
    await dispose();
  }
});
