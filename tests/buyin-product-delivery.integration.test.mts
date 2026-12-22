import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, access, rm, copyFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import Fastify from 'fastify';
import { billingTestDatabase } from './billing-test-database.mts';
import { query, withTransaction } from '../apps/server/src/infrastructure/postgres.ts';
import { getObjectStorage } from '../apps/server/src/infrastructure/storage.ts';
import { renderProductVideo } from '../apps/server/src/infrastructure/media-renderer.ts';
import { createSession } from '../apps/server/src/infrastructure/session.ts';
import { commitBuyinProduct, recordSkippedBuyinProduct } from '../apps/server/src/modules/buyin-product-delivery.ts';
import { archiveCollectedPluginVideos } from '../apps/server/src/modules/product-video-archive.ts';
import { createBuyinCollectionRun, executeBuyinCollectionRun, pauseBuyinCollectionRun, recoverInterruptedBuyinCollectionRuns, resumeBuyinCollectionRun, cancelBuyinCollectionRun, dispatchDueBuyinCollectionSchedules } from '../apps/server/src/modules/buyin-collection.ts';
import { registerBuyinCollectionRoutes } from '../apps/server/src/modules/buyin-collections.ts';
import { registerBuyinBrowserLoginRoutes, buyinBrowserLogins } from '../apps/server/src/modules/buyin-browser-login.ts';
import { config, bundle, rankingConfig, rankingBundle } from './buyin-product-delivery.test.mts';

test('per-product delivery is atomic, idempotent, sequential and administrator-only', { skip: !process.env.DATABASE_URL, timeout: 150_000 }, async (t) => {
  const dispose = await billingTestDatabase();
  const oldEnv = { ...process.env };
  const directory = await mkdtemp(join(tmpdir(), 'buyin-delivery-'));
  let activeExecution: Promise<void> | undefined;
  const app = Fastify();
  try {
    delete process.env.REDIS_URL;
    delete process.env.BUYIN_RUNTIME_ROOT;
    process.env.BUYIN_COLLECTOR_ENABLED = 'true';
    process.env.BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN = 'false';
    process.env.BUYIN_COLLECTOR_ROOT = resolve('tests/fixtures/buyin');
    process.env.BUYIN_COLLECTOR_RUNS_DIR = directory;
    process.env.BUYIN_COLLECTOR_PYTHON = 'py';
    process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'false';
    delete process.env.BUYIN_COLLECTOR_HEADLESS;
    delete process.env.BUYIN_COLLECTOR_CDP_URL;
    const workspace = randomUUID(), org = randomUUID();
    await query('INSERT INTO organizations(id,name) VALUES($1,$2)', [org, 'Collector tests']);
    await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Collector tests']);
    const makeRun = async (status = 'running', selectedConfig = config) => {
      const id = randomUUID();
      await query("INSERT INTO buyin_collection_runs(id,workspace_id,trigger_source,status,config) VALUES($1,$2,'manual',$3,$4::jsonb)", [id, workspace, status, JSON.stringify(selectedConfig)]);
      return id;
    };
    const readRun = async (id: string) => (await query('SELECT * FROM buyin_collection_runs WHERE id=$1', [id]))!.rows[0];
    const assertMetadataOnly = async (id: string) => {
      const run = await readRun(id);
      assert.equal(run.status, 'partial', JSON.stringify(run));
      assert.match(run.error_message, /BUYIN_COLLECTOR_PLUGIN_DOWNLOADS/);
    };
    const receiptCount = async (id: string) => Number((await query('SELECT count(*) FROM buyin_collection_receipts WHERE run_id=$1', [id]))!.rows[0].count);
    await t.test('both periods roll back together and replay does not duplicate progress', async () => {
      const id = await makeRun();
      const broken = bundle(); broken.periods[1].videos[0]['视频链接'] = 'https://invalid.invalid';
      await assert.rejects(commitBuyinProduct(id, workspace, config, broken), /mismatch/);
      assert.equal((await query('SELECT count(*)::int AS count FROM products WHERE workspace_id=$1', [workspace]))!.rows[0].count, 0);
      assert.equal(await receiptCount(id), 0);
      await commitBuyinProduct(id, workspace, config, bundle());
      assert.equal(await receiptCount(id), 1);
      assert.equal((await readRun(id)).import_summary.committedProducts, 1);
      assert.equal((await commitBuyinProduct(id, workspace, config, bundle())).duplicate, true);
      assert.equal(await receiptCount(id), 1);
      const changed = bundle(); changed.periods[0].product['商品标题'] = 'Changed';
      await assert.rejects(commitBuyinProduct(id, workspace, config, changed), /PAYLOAD_CHANGED/);
      const periods = (await query("SELECT metadata->'csvPeriods' AS periods FROM video_materials WHERE workspace_id=$1", [workspace]))!.rows[0].periods;
      assert.deepEqual(Object.keys(periods).sort(), ['近30天', '近7天'].sort());
      await query("UPDATE buyin_collection_runs SET status='succeeded' WHERE id=$1", [id]);
    });
    await t.test('second product begins only after first metadata is committed and visible', async () => {
      const id = await makeRun('queued');
      const out = join(directory, workspace, id);
      await mkdir(out, { recursive: true });
      await writeFile(join(out, 'hold-second'), '');
      activeExecution = executeBuyinCollectionRun(id);
      let observed = false;
      for (let n = 0; n < 150; n++) {
        try { await access(join(out, 'second-started')); observed = true; break; } catch {}
        if ((await readRun(id)).status === 'paused') break;
        await new Promise((done) => setTimeout(done, 100));
      }
      assert.ok(observed, JSON.stringify(await readRun(id)));
      assert.equal(await receiptCount(id), 1);
      assert.equal((await readRun(id)).import_summary.committedProducts, 1);
      const saved = await query("SELECT id FROM products WHERE workspace_id=$1 AND metadata->>'productId'='1'", [workspace]);
      assert.equal(saved!.rowCount, 1);
      await writeFile(join(out, 'allow-second'), '');
      await activeExecution;
      await assertMetadataOnly(id);
      assert.equal(await receiptCount(id), 2);
      assert.deepEqual(JSON.parse(await readFile(join(out, 'committed.json'), 'utf8')), ['1', '2']);
      // Previously imported data is never removed by an incremental limited collection.
      assert.equal((await query("SELECT count(*)::int AS count FROM products WHERE workspace_id=$1 AND metadata->>'productId'='123456'", [workspace]))!.rows[0].count, 1);
    });
    await t.test('a failed database import stops before the next product', async () => {
      const id = await makeRun('queued');
      const out = join(directory, workspace, id);
      await mkdir(out, { recursive: true });
      await writeFile(join(out, 'fail-first'), '');
      await writeFile(join(out, 'hold-second'), '');
      activeExecution = executeBuyinCollectionRun(id);
      await activeExecution;
      assert.equal((await readRun(id)).status, 'paused');
      assert.equal(await receiptCount(id), 0);
      await assert.rejects(access(join(out, 'second-started')));
      await cancelBuyinCollectionRun(workspace, id);
    });
    await t.test('collector uses the leased web-login browser instead of the server desktop profile', async () => {
      const original = buyinBrowserLogins.acquire;
      const id = await makeRun('queued');
      let released = false;
      process.env.BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN = 'true';
      process.env.BUYIN_COLLECTOR_CDP_URL = 'http://127.0.0.1:1';
      buyinBrowserLogins.acquire = (workspaceId, actorId) => {
        assert.equal(workspaceId, workspace);
        return { endpoint: 'http://127.0.0.1:45678', release: () => { released = true; } };
      };
      try {
        await executeBuyinCollectionRun(id);
        await assertMetadataOnly(id);
        assert.equal(await readFile(join(directory, workspace, id, 'browser-endpoint.txt'), 'utf8'), 'http://127.0.0.1:45678');
        assert.equal(released, true);
        assert.equal(await receiptCount(id), 2);
      } finally {
        buyinBrowserLogins.acquire = original;
        process.env.BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN = 'false';
        delete process.env.BUYIN_COLLECTOR_CDP_URL;
      }
    });
    await t.test('a lost acknowledgement replays the exact pending bundle without double counting', async () => {
      const id = await makeRun();
      const first = bundle('1');
      await commitBuyinProduct(id, workspace, config, first);
      await query("UPDATE buyin_collection_runs SET status='queued' WHERE id=$1", [id]);
      const out = join(directory, workspace, id);
      await mkdir(out, { recursive: true });
      await writeFile(join(out, 'pending.json'), JSON.stringify(first));
      activeExecution = executeBuyinCollectionRun(id);
      await activeExecution;
      await assertMetadataOnly(id);
      assert.equal(await receiptCount(id), 2);
      assert.equal((await readRun(id)).import_summary.committedProducts, 2);
    });
    await t.test('pause terminates collection and resume retains committed products without duplicates', async () => {
      const id = await makeRun('queued');
      const out = join(directory, workspace, id);
      await mkdir(out, { recursive: true });
      await writeFile(join(out, 'hold-second'), '');
      activeExecution = executeBuyinCollectionRun(id);
      let reachedSecond = false;
      for (let n = 0; n < 100; n++) {
        try { await access(join(out, 'second-started')); reachedSecond = true; break; } catch {}
        await new Promise(done => setTimeout(done, 50));
      }
      assert.equal(reachedSecond, true);
      assert.equal((await pauseBuyinCollectionRun(workspace, id))?.status, 'paused');
      assert.equal(await receiptCount(id), 1);
      await writeFile(join(out, 'allow-second'), '');
      await resumeBuyinCollectionRun(workspace, id);
      activeExecution = executeBuyinCollectionRun(id);
      await activeExecution;
      await assertMetadataOnly(id);
      assert.equal(await receiptCount(id), 2);
      assert.deepEqual(JSON.parse(await readFile(join(out, 'committed.json'), 'utf8')), ['1', '2']);
    });
    await t.test('missing deployment files and unwritable output fail before queueing or resuming', async () => {
      const previousRoot = process.env.BUYIN_COLLECTOR_ROOT;
      const previousProject = process.env.APP_PROJECT_ROOT;
      const previousRuns = process.env.BUYIN_COLLECTOR_RUNS_DIR;
      const id = await makeRun('paused');
      try {
        process.env.BUYIN_COLLECTOR_ROOT = join(directory, 'missing-source');
        await assert.rejects(createBuyinCollectionRun(workspace, null, config), /FILES_UNAVAILABLE/);
        await assert.rejects(resumeBuyinCollectionRun(workspace, id), /FILES_UNAVAILABLE/);
        assert.equal((await readRun(id)).status, 'paused');
        process.env.BUYIN_COLLECTOR_ROOT = previousRoot;
        process.env.APP_PROJECT_ROOT = join(directory, 'missing-runtime-scripts');
        await assert.rejects(createBuyinCollectionRun(workspace, null, config), /FILES_UNAVAILABLE/);
        if (previousProject === undefined) delete process.env.APP_PROJECT_ROOT; else process.env.APP_PROJECT_ROOT = previousProject;
        const blocked = join(directory, 'not-a-directory');
        await writeFile(blocked, 'blocked');
        process.env.BUYIN_COLLECTOR_RUNS_DIR = blocked;
        await assert.rejects(createBuyinCollectionRun(workspace, null, config), /OUTPUT_NOT_WRITABLE/);
        await assert.rejects(resumeBuyinCollectionRun(workspace, id), /OUTPUT_NOT_WRITABLE/);
        assert.equal((await readRun(id)).status, 'paused');
      } finally {
        process.env.BUYIN_COLLECTOR_ROOT = previousRoot;
        process.env.BUYIN_COLLECTOR_RUNS_DIR = previousRuns;
        if (previousProject === undefined) delete process.env.APP_PROJECT_ROOT; else process.env.APP_PROJECT_ROOT = previousProject;
        await cancelBuyinCollectionRun(workspace, id);
      }
    });
    await t.test('a missing Python executable pauses with diagnostic instead of hanging', async () => {
      const previousPython = process.env.BUYIN_COLLECTOR_PYTHON;
      const id = await makeRun('queued');
      try {
        process.env.BUYIN_COLLECTOR_PYTHON = join(directory, 'missing-python');
        await executeBuyinCollectionRun(id);
        const run = await readRun(id);
        assert.equal(run.status, 'paused');
        assert.match(run.error_message, /ENOENT/);
        assert.equal(await receiptCount(id), 0);
      } finally {
        process.env.BUYIN_COLLECTOR_PYTHON = previousPython;
        await cancelBuyinCollectionRun(workspace, id);
      }
    });
    await t.test('an isolated release supplies its own bridge and relative collector source', async () => {
      const previousSource = process.env.BUYIN_COLLECTOR_ROOT;
      const previousProject = process.env.APP_PROJECT_ROOT;
      const runtime = join(directory, 'release');
      await mkdir(join(runtime, 'scripts'), { recursive: true });
      await mkdir(join(runtime, 'source'), { recursive: true });
      await copyFile(resolve('scripts/buyin-single-product-collector.py'), join(runtime, 'scripts/buyin-single-product-collector.py'));
      await copyFile(resolve('scripts/buyin_memory.py'), join(runtime, 'scripts/buyin_memory.py'));
      await copyFile(resolve('tests/fixtures/buyin/buyin_hot_video.py'), join(runtime, 'source/buyin_hot_video.py'));
      const id = await makeRun('queued');
      try {
        process.env.APP_PROJECT_ROOT = join(directory, 'absent-original-checkout');
        process.env.BUYIN_RUNTIME_ROOT = runtime;
        process.env.BUYIN_COLLECTOR_ROOT = './source';
        await executeBuyinCollectionRun(id);
        await assertMetadataOnly(id);
        assert.equal(await receiptCount(id), 2);
      } finally {
        delete process.env.BUYIN_RUNTIME_ROOT;
        process.env.BUYIN_COLLECTOR_ROOT = previousSource;
        if (previousProject === undefined) delete process.env.APP_PROJECT_ROOT; else process.env.APP_PROJECT_ROOT = previousProject;
      }
    });
    await t.test('confirmed zero-video metadata can be committed without inventing video rows', async () => {
      const id = await makeRun();
      const empty = bundle('3');
      for (const period of empty.periods) { period.videos = []; period.totalVideos = 0; }
      await commitBuyinProduct(id, workspace, config, empty);
      assert.equal(await receiptCount(id), 1);
      assert.equal((await readRun(id)).import_summary.committedVideos, 0);
      await query("UPDATE buyin_collection_runs SET status='succeeded' WHERE id=$1", [id]);
    });
    await t.test('skip acknowledgements are durable, idempotent, bounded and cannot overwrite committed products', async () => {
      const id = await makeRun();
      const skipped = {type: 'skipped', productId: '1', attempts: 3, timeRange: '3', reason: 'product metrics missing'};
      await assert.rejects(recordSkippedBuyinProduct(id, workspace, config, {...skipped, attempts: 2}), /INVALID_SKIP/);
      await recordSkippedBuyinProduct(id, workspace, config, skipped);
      assert.equal((await recordSkippedBuyinProduct(id, workspace, config, skipped)).duplicate, true);
      assert.equal((await readRun(id)).import_summary.skippedCount, 1);
      await assert.rejects(commitBuyinProduct(id, workspace, config, bundle('1')), /ALREADY_SKIPPED/);
      await commitBuyinProduct(id, workspace, config, bundle('2'));
      await assert.rejects(recordSkippedBuyinProduct(id, workspace, config, {...skipped, productId: '2'}), /ALREADY_COMMITTED/);
      await assert.rejects(recordSkippedBuyinProduct(id, workspace, config, {...skipped, productId: '3'}), /LIMIT_EXCEEDED/);
      await query("UPDATE buyin_collection_runs SET status='partial' WHERE id=$1", [id]);
    });
    await t.test('three incomplete attempts skip the first product, commit the next and finish partial; restart keeps both checkpoints', async () => {
      const id = await makeRun('queued');
      process.env.BUYIN_FIXTURE_INCOMPLETE_FIRST = '1';
      try {
        await executeBuyinCollectionRun(id);
        const run = await readRun(id);
        assert.equal(run.status, 'partial', JSON.stringify(run));
        assert.equal(run.import_summary.skippedCount, 1);
        assert.equal(run.import_summary.skippedProducts[0].productId, '1');
        assert.equal(run.import_summary.skippedProducts[0].attempts, 3);
        assert.equal(await receiptCount(id), 1);
        assert.match(run.error_message, /三次/);
        assert.match(run.error_message, /商品 1.*近7天/);
        const out = join(directory, workspace, id);
        assert.deepEqual(JSON.parse(await readFile(join(out, 'skipped.json'), 'utf8')), ['1']);
        assert.deepEqual(JSON.parse(await readFile(join(out, 'committed.json'), 'utf8')), ['2']);
        await query("UPDATE buyin_collection_runs SET status='queued' WHERE id=$1", [id]);
        await executeBuyinCollectionRun(id);
        assert.equal((await readRun(id)).status, 'partial');
        assert.equal(await receiptCount(id), 1);
        assert.equal((await readRun(id)).import_summary.skippedCount, 1);
      } finally { delete process.env.BUYIN_FIXTURE_INCOMPLETE_FIRST; }
    });
    await t.test('all products skipped is partial with zero receipts, never a full success', async () => {
      const id = await makeRun('queued', {...config, productsPerTarget: 1});
      process.env.BUYIN_FIXTURE_INCOMPLETE_FIRST = '1';
      try {
        await executeBuyinCollectionRun(id);
        const run = await readRun(id);
        assert.equal(run.status, 'partial', JSON.stringify(run));
        assert.equal(run.import_summary.skippedCount, 1);
        assert.equal(await receiptCount(id), 0);
      } finally { delete process.env.BUYIN_FIXTURE_INCOMPLETE_FIRST; }
    });
    await t.test('a verified video is uploaded while the next product is still collecting', async (t) => {
      const id = await makeRun('queued');
      const out = join(directory, workspace, id);
      const actorId = randomUUID();
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [actorId, actorId + '@test.invalid', 'Plugin operator']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [actorId, workspace]);
      await query('UPDATE buyin_collection_runs SET requested_by=$2 WHERE id=$1', [id, actorId]);
      await mkdir(out, { recursive: true });
      const media = await renderProductVideo({ scenes: [{ headline: 'Plugin upload fixture', subline: '', bullets: [], publishCopy: '' }],
        options: { seconds: 3, fps: 12, width: 360, height: 640 } });
      await writeFile(join(out, 'sample.mp4'), media.buffer);
      await writeFile(join(out, 'hold-second'), '');
      const storage = getObjectStorage();
      const objects = new Map<string, Buffer>();
      const ensure = t.mock.method(storage, 'ensureBucket', async () => 'fixture');
      const put = t.mock.method(storage, 'putObject', async ({ objectKey, body }: Parameters<typeof storage.putObject>[0]) => {
        const buffer = Buffer.from(body);
        objects.set(objectKey, buffer);
        return { bucket: 'fixture', objectKey, byteSize: buffer.length };
      });
      const head = t.mock.method(storage, 'headObject', async (_bucket: string, key: string) => objects.has(key));
      const check = t.mock.method(storage, 'checkObject', async (_bucket: string, key: string) => objects.has(key));
      const read = t.mock.method(storage, 'readObject', async (_bucket: string, key: string) => objects.get(key)!);
      const remove = t.mock.method(storage, 'deleteObject', async (_bucket: string, key: string) => objects.delete(key));
      process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'true';
      process.env.BUYIN_COLLECTOR_VIDEO_ARCHIVE_CONFIRMED_RIGHTS = 'true';
      process.env.BUYIN_COLLECTOR_CDP_URL = 'http://127.0.0.1:1';
      try {
        activeExecution = executeBuyinCollectionRun(id);
        let run = await readRun(id);
        for (let n = 0; n < 80 && run.import_summary?.pluginReady !== 1 && ['queued', 'running'].includes(run.status); n++) {
          await new Promise((done) => setTimeout(done, 100));
          run = await readRun(id);
        }
        assert.equal(run.status, 'running', JSON.stringify(run));
        assert.equal(run.import_summary.pluginReady, 1, JSON.stringify(run));
        assert.equal(await receiptCount(id), 1);
        await access(join(out, 'second-started'));
        assert.equal([...objects.keys()].filter(key => key.endsWith('.mp4')).length, 1);
        await writeFile(join(out, 'allow-second'), '');
        await activeExecution;
        const result = await readRun(id);
        assert.equal(result.status, 'succeeded', JSON.stringify(result));
        assert.equal(result.import_summary.pluginReady, 2, 'both products can use the same source video ID');
        const downloads = (await readFile(join(out, 'repair-attempts.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(downloads, [{ productId: '1', ids: ['7690847101840456063'] }],
          'the same source video shared by both ranking periods is downloaded once');
      } finally {
        await writeFile(join(out, 'allow-second'), '');
        await activeExecution;
        for (const mock of [ensure, put, head, check, read, remove]) mock.mock.restore();
        process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'false';
        delete process.env.BUYIN_COLLECTOR_CDP_URL;
      }
    });
    await t.test('two uploads run concurrently and finish out of order with intact source bindings', async (t) => {
      const workspace = randomUUID();
      await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Distinct video payload tests']);
      const pluginConfig = { ...config, productsPerTarget: 1, videosPerProduct: 2 };
      const id = randomUUID();
      await query("INSERT INTO buyin_collection_runs(id,workspace_id,trigger_source,status,config) VALUES($1,$2,'manual','queued',$3::jsonb)",
        [id, workspace, JSON.stringify(pluginConfig)]);
      const out = join(directory, workspace, id);
      const videoIds = ['7690847101840456063', '7690847101840456064'];
      const actorId = randomUUID();
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [actorId, actorId + '@test.invalid', 'Plugin operator']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [actorId, workspace]);
      await query('UPDATE buyin_collection_runs SET requested_by=$2 WHERE id=$1', [id, actorId]);
      await mkdir(out, { recursive: true });
      const payloads = new Map<string, Buffer>();
      const checksums = new Map<string, string>();
      for (const videoId of videoIds) {
        const media = await renderProductVideo({ scenes: [{ headline: `Video ${videoId}`, subline: videoId, bullets: [], publishCopy: '' }],
          options: { seconds: 3, fps: 12, width: 360, height: 640 } });
        payloads.set(videoId, media.buffer);
        checksums.set(videoId, createHash('sha256').update(media.buffer).digest('hex'));
        await writeFile(join(out, `sample-${videoId}.mp4`), media.buffer);
      }
      assert.notEqual(checksums.get(videoIds[0]!), checksums.get(videoIds[1]!), 'the fixture files must have distinct content');
      await writeFile(join(out, 'two-videos'), '');
      await writeFile(join(out, 'hold-second-download'), '');
      const storage = getObjectStorage();
      const objects = new Map<string, Buffer>();
      const firstUploadStarted = Promise.withResolvers<void>();
      const finishFirstUpload = Promise.withResolvers<void>();
      const uploadedPayloads: Buffer[] = [];
      let videoPuts = 0;
      t.mock.method(storage, 'ensureBucket', async () => 'fixture');
      t.mock.method(storage, 'putObject', async ({ objectKey, body }: Parameters<typeof storage.putObject>[0]) => {
        const buffer = Buffer.from(body);
        if (objectKey.endsWith('.mp4')) uploadedPayloads.push(buffer);
        if (objectKey.endsWith('.mp4') && ++videoPuts === 1) {
          firstUploadStarted.resolve();
          await finishFirstUpload.promise;
        }
        objects.set(objectKey, buffer);
        return { bucket: 'fixture', objectKey, byteSize: buffer.length };
      });
      t.mock.method(storage, 'headObject', async (_bucket: string, key: string) => objects.has(key));
      t.mock.method(storage, 'checkObject', async (_bucket: string, key: string) => objects.has(key));
      t.mock.method(storage, 'readObject', async (_bucket: string, key: string) => objects.get(key)!);
      t.mock.method(storage, 'deleteObject', async (_bucket: string, key: string) => objects.delete(key));
      const waitFor = async (file: string) => {
        for (let n = 0; n < 120; n++) {
          if (await access(join(out, file)).then(() => true, () => false)) return;
          await new Promise(done => setTimeout(done, 50));
        }
        assert.fail(`${file} was not written: ${JSON.stringify(await readRun(id))}`);
      };
      const readMaterials = async () => (await query(`SELECT v.id,v.product_id,v.asset_id,v.metadata,
        p.metadata AS product_metadata,a.object_key,a.checksum AS asset_checksum,a.status AS asset_status,
        a.metadata AS asset_metadata,a.byte_size
        FROM video_materials v JOIN products p ON p.id=v.product_id AND p.workspace_id=v.workspace_id
        LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
        WHERE v.workspace_id=$1 AND v.metadata->>'collectionRunId'=$2
        ORDER BY v.metadata->>'sourceVideoId'`, [workspace, id]))!.rows;
      process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'true';
      process.env.BUYIN_COLLECTOR_VIDEO_ARCHIVE_CONFIRMED_RIGHTS = 'true';
      process.env.BUYIN_COLLECTOR_CDP_URL = 'http://127.0.0.1:1';
      try {
        activeExecution = executeBuyinCollectionRun(id);
        await waitFor('second-download-waiting');
        await Promise.race([firstUploadStarted.promise, new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error('first upload did not start before second download')), 6000);
          firstUploadStarted.promise.finally(() => clearTimeout(timer));
        })]);
        assert.equal(await receiptCount(id), 1);
        assert.deepEqual(uploadedPayloads, [payloads.get(videoIds[0]!)], 'the first upload contains the first video');
        const before = await readMaterials();
        assert.equal(before.length, 2);
        assert.deepEqual(before.map(row => row.metadata.sourceVideoId), videoIds);
        assert.ok(before.every(row => row.asset_id === null), 'uploading bytes does not publish incomplete assets');
        await assert.rejects(access(join(out, 'plugin-videos', '7690847101840456064.mp4')), { code: 'ENOENT' });
        const failures: string[] = [];
        for (const invalid of [
          { productId: '2' },
          { runId: randomUUID() },
          { workspaceId: randomUUID() },
        ]) {
          assert.equal(await archiveCollectedPluginVideos({ workspaceId: workspace, userId: actorId,
            runDirectory: out, productId: '1', videoIds: [videoIds[0]!], runId: id,
            onFailure: (_videoId, reason) => failures.push(reason), ...invalid }), 1);
        }
        assert.equal(failures.length, 3);
        assert.ok(failures.every(reason => reason === '未找到唯一的原素材记录'));
        assert.equal(videoPuts, 1, 'mismatched notifications never start another upload');
        assert.deepEqual(await readMaterials(), before, 'mismatched notifications preserve the original records');
        await writeFile(join(out, 'allow-second-download'), '');
        await waitFor('second-download-verified');
        for (const videoId of videoIds) {
          assert.deepEqual(await readFile(join(out, 'plugin-videos', `${videoId}.mp4`)), payloads.get(videoId));
        }
        for (let n = 0; n < 120 && (await readRun(id)).import_summary.pluginReady !== 1; n++) {
          await new Promise(done => setTimeout(done, 50));
        }
        const concurrent = await readMaterials();
        assert.equal(concurrent[0]!.asset_id, null, 'first upload remains blocked');
        assert.ok(concurrent[1]!.asset_id, 'second upload finishes independently of the first');
        assert.equal(concurrent[1]!.asset_checksum, checksums.get(videoIds[1]!));
        assert.equal((await readRun(id)).import_summary.pluginReady, 1, 'only the second video is counted');
        assert.equal(videoPuts, 2);
        const pausing = pauseBuyinCollectionRun(workspace, id);
        for (let n = 0; n < 120 && (await readRun(id)).status !== 'paused'; n++) {
          await new Promise(done => setTimeout(done, 50));
        }
        assert.equal((await readRun(id)).status, 'paused');
        finishFirstUpload.resolve();
        await pausing;
        assert.equal((await readRun(id)).import_summary.pluginReady, 2, 'the in-flight upload is counted after pausing');
        const paused = await readMaterials();
        assert.ok(paused[0]!.asset_id);
        assert.equal(paused[0]!.asset_checksum, checksums.get(videoIds[0]!));
        assert.equal(paused[1]!.asset_id, concurrent[1]!.asset_id, 'the earlier completed second video retains its asset');
        assert.equal(videoPuts, 2);
        await resumeBuyinCollectionRun(workspace, id, actorId);
        activeExecution = executeBuyinCollectionRun(id);
        await activeExecution;
        const result = await readRun(id);
        assert.equal(result.status, 'succeeded', JSON.stringify(result));
        assert.equal(result.import_summary.committedVideos, 2);
        assert.equal(result.import_summary.pluginReady, 2);
        assert.equal(videoPuts, 2, 'resume reuses both uploaded videos');
        assert.deepEqual(uploadedPayloads, videoIds.map(videoId => payloads.get(videoId)), 'upload byte order matches video order');
        assert.equal(await receiptCount(id), 1, 'resume preserves the original product receipt');
        const after = await readMaterials();
        assert.equal(after.length, 2, 'duplicate notifications never create extra materials');
        assert.deepEqual(after.map(row => row.id), before.map(row => row.id), 'uploads enrich the original material rows');
        assert.equal(new Set(after.map(row => row.asset_id)).size, 2, 'different videos have different assets');
        assert.equal([...objects.keys()].filter(key => key.endsWith('.mp4')).length, 2);
        assert.equal([...objects.keys()].filter(key => key.endsWith('.jpg')).length, 2);
        for (const [index, row] of after.entries()) {
          const videoId = videoIds[index]!;
          assert.equal(row.metadata.sourceProductId, '1');
          assert.equal(row.metadata.sourceVideoId, videoId);
          assert.equal(row.metadata.collectionRunId, id);
          assert.equal(row.product_metadata.rawCollection.productId, '1');
          assert.equal(row.metadata.productArchive.productId, row.product_id);
          assert.equal(row.asset_metadata.productArchive.productId, row.product_id);
          assert.ok(row.object_key.startsWith(`${workspace}/products/${row.product_id}/videos/`));
          assert.equal(row.metadata.mediaValidated, true);
          assert.equal(row.metadata.downloadStatus, 'downloaded');
          assert.equal(row.asset_status, 'ready');
          assert.equal(row.metadata.checksum, checksums.get(videoId));
          assert.equal(row.asset_checksum, checksums.get(videoId));
          assert.equal(Number(row.byte_size), payloads.get(videoId)!.length);
          assert.deepEqual(objects.get(row.object_key), payloads.get(videoId), 'stored bytes belong to the expected video');
          assert.deepEqual(row.metadata.csvPeriods, before[index]!.metadata.csvPeriods);
          assert.deepEqual(Object.keys(row.metadata.csvPeriods).sort(), ['近30天', '近7天'].sort());
          assert.deepEqual(row.product_metadata.csvPeriods, before[index]!.product_metadata.csvPeriods);
        }
        const attempts = (await readFile(join(out, 'repair-attempts.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(attempts, [{ productId: '1', ids: videoIds }], 'resume reuses the second local download');
        t.diagnostic('Second video completed while first upload was blocked; out-of-order completion, pause and resume retained two original materials, two assets and exactly two MP4 PUTs.');
      } finally {
        finishFirstUpload.resolve();
        await writeFile(join(out, 'allow-second-download'), '');
        await activeExecution;
        process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'false';
        delete process.env.BUYIN_COLLECTOR_CDP_URL;
      }
    });
    await t.test('upload slots are bounded and failures are isolated, cleaned up and retried from local files', async (t) => {
      const workspace = randomUUID(), id = randomUUID(), actorId = randomUUID();
      const pluginConfig = { ...config, productsPerTarget: 1, videosPerProduct: 4 };
      await query('INSERT INTO workspaces(id,organization_id,name) VALUES($1,$2,$3)', [workspace, org, 'Upload fault tests']);
      await query('INSERT INTO users(id,email,display_name) VALUES($1,$2,$3)', [actorId, actorId + '@test.invalid', 'Plugin operator']);
      await query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'platform_admin')", [actorId, workspace]);
      await query("INSERT INTO buyin_collection_runs(id,workspace_id,requested_by,trigger_source,status,config) VALUES($1,$2,$3,'manual','queued',$4::jsonb)",
        [id, workspace, actorId, JSON.stringify(pluginConfig)]);
      const out = join(directory, workspace, id);
      const videoIds = ['7690847101840456063', '7690847101840456064', '7690847101840456065', '7690847101840456066'];
      const [slow, healthy, coverFailure, corrupt] = videoIds;
      await mkdir(out, { recursive: true });
      await writeFile(join(out, 'video-ids.json'), JSON.stringify(videoIds));
      const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
      const digests = new Map<string, string>();
      for (const videoId of videoIds) {
        const { buffer } = await renderProductVideo({ scenes: [{ headline: `Video ${videoId}`, subline: videoId, bullets: [], publishCopy: '' }],
          options: { seconds: 3, fps: 12, width: 360, height: 640 } });
        digests.set(digest(buffer), videoId);
        await writeFile(join(out, `sample-${videoId}.mp4`), buffer);
      }
      assert.equal(digests.size, videoIds.length);
      const storage = getObjectStorage();
      const objects = new Map<string, Buffer>();
      const videoByKey = new Map<string, string>();
      const attempts = new Map<string, number>();
      const finishHealthy = Promise.withResolvers<void>();
      const finishLateResponse = Promise.withResolvers<void>();
      let slowSignal: AbortSignal | undefined;
      let lateReturned = false;
      let corruptReadback = true;
      const keyFor = (key: string) => key.replace(/\.jpg$/, '.mp4');
      t.mock.method(storage, 'ensureBucket', async () => storage.defaultBucket);
      t.mock.method(storage, 'putObject', async ({ objectKey, body, signal }: Parameters<typeof storage.putObject>[0]) => {
        const buffer = Buffer.from(body);
        const receipt = { bucket: storage.defaultBucket, objectKey, byteSize: buffer.length };
        if (objectKey.endsWith('.mp4')) {
          const videoId = digests.get(digest(buffer))!;
          assert.ok(videoId);
          videoByKey.set(objectKey, videoId);
          attempts.set(videoId, (attempts.get(videoId) ?? 0) + 1);
          if (videoId === slow && attempts.get(videoId) === 1) {
            slowSignal = signal;
            // Model a PUT that stored bytes but whose response never arrives before the deadline.
            objects.set(objectKey, buffer);
            await finishLateResponse.promise;
            lateReturned = true;
            return receipt;
          }
          if (videoId === healthy) await finishHealthy.promise;
        } else if (videoByKey.get(keyFor(objectKey)) === coverFailure && attempts.get(coverFailure!) === 1) {
          objects.set(objectKey, buffer);
          throw new Error('fixture poster PUT failed');
        }
        signal?.throwIfAborted();
        objects.set(objectKey, buffer);
        return receipt;
      });
      t.mock.method(storage, 'headObject', async (_bucket: string, key: string) => objects.has(key));
      t.mock.method(storage, 'checkObject', async (_bucket: string, key: string) => objects.has(key));
      t.mock.method(storage, 'readObject', async (_bucket: string, key: string) =>
        corruptReadback && videoByKey.get(key) === corrupt ? Buffer.from('corrupted') : objects.get(key)!);
      t.mock.method(storage, 'deleteObject', async (bucket: string, key: string) => {
        assert.equal(bucket, storage.defaultBucket);
        return objects.delete(key);
      });
      const readMaterials = async () => (await query(`SELECT v.id,v.asset_id,v.metadata->>'sourceVideoId' AS video_id,
        a.checksum,a.object_key FROM video_materials v LEFT JOIN assets a ON a.id=v.asset_id AND a.workspace_id=v.workspace_id
        WHERE v.workspace_id=$1 AND v.metadata->>'collectionRunId'=$2 ORDER BY video_id`, [workspace, id]))!.rows;
      const waitUntil = async (message: string, condition: () => Promise<boolean>) => {
        for (let n = 0; n < 160; n++) {
          if (await condition()) return;
          await new Promise(done => setTimeout(done, 50));
        }
        assert.fail(message + ': ' + JSON.stringify(await readRun(id)));
      };
      process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'true';
      process.env.BUYIN_COLLECTOR_VIDEO_ARCHIVE_CONFIRMED_RIGHTS = 'true';
      process.env.BUYIN_COLLECTOR_CDP_URL = 'http://127.0.0.1:1';
      const previousTimeout = process.env.BUYIN_COLLECTOR_UPLOAD_TIMEOUT_MS;
      process.env.BUYIN_COLLECTOR_UPLOAD_TIMEOUT_MS = '6000';
      try {
        activeExecution = executeBuyinCollectionRun(id);
        await waitUntil('all files staged with both upload slots occupied', async () => Boolean(slowSignal) && attempts.has(healthy!) &&
          await access(join(out, 'plugin-videos', `${corrupt}.mp4`)).then(() => true, () => false));
        assert.equal(attempts.size, 2, 'a third upload cannot start with both slots occupied');
        const before = await readMaterials();
        assert.equal(before.length, 4);
        assert.ok(before.every(row => row.asset_id === null));
        finishHealthy.resolve();
        await waitUntil('healthy video completed and queued videos started', async () =>
          Boolean((await readMaterials())[1]?.asset_id) && attempts.has(coverFailure!) && attempts.has(corrupt!));
        assert.equal(slowSignal?.aborted, false, 'the other slot kept working while the first PUT was blocked');
        await activeExecution;
        assert.equal(slowSignal?.aborted, true, 'the storage request receives a cancellation signal');
        const partial = await readRun(id);
        assert.equal(partial.status, 'partial', JSON.stringify(partial));
        assert.equal(partial.import_summary.pluginReady, 3);
        assert.match(partial.log_excerpt, /对象存储上传或校验超时（6000ms）/);
        assert.match(partial.log_excerpt, /fixture poster PUT failed/);
        assert.match(partial.log_excerpt, /视频上传校验和不一致/);
        assert.equal(attempts.get(slow!), 2);
        assert.equal(attempts.get(healthy!), 1);
        assert.equal(attempts.get(coverFailure!), 2);
        assert.equal(attempts.get(corrupt!), 3);
        const after = await readMaterials();
        assert.deepEqual(after.map(row => row.id), before.map(row => row.id));
        assert.ok(after.slice(0, 3).every(row => row.asset_id));
        assert.equal(after[3]!.asset_id, null, 'corrupt data is never linked to a material');
        assert.equal(objects.size, 6, 'failed attempts leave neither the video nor its poster in storage');
        assert.equal((await query('SELECT count(*)::int AS count FROM assets WHERE workspace_id=$1', [workspace]))!.rows[0].count, 6);
        finishLateResponse.resolve();
        await waitUntil('late response returned', async () => lateReturned);
        assert.deepEqual(await readMaterials(), after, 'late upload completion cannot publish another asset');
        assert.equal(objects.size, 6, 'late upload completion cannot start a poster upload');
        corruptReadback = false;
        // Re-enter via the same checkpoint; every file is already on disk.
        await query("UPDATE buyin_collection_runs SET status='paused' WHERE id=$1", [id]);
        await resumeBuyinCollectionRun(workspace, id, actorId);
        activeExecution = executeBuyinCollectionRun(id);
        await activeExecution;
        const resumed = await readRun(id);
        assert.equal(resumed.status, 'succeeded', JSON.stringify(resumed));
        assert.equal(resumed.import_summary.pluginReady, 4);
        assert.deepEqual(videoIds.map(videoId => attempts.get(videoId)), [2, 1, 2, 4]);
        assert.equal(await receiptCount(id), 1);
        assert.equal(objects.size, 8);
        const success = await readMaterials();
        assert.deepEqual(success.map(row => row.id), before.map(row => row.id));
        assert.deepEqual(success.slice(0, 3), after.slice(0, 3));
        assert.equal(new Set(success.map(row => row.asset_id)).size, 4);
        for (const row of success) {
          assert.ok(row.asset_id);
          assert.equal(digests.get(row.checksum), row.video_id);
          assert.equal(digest(objects.get(row.object_key)!), row.checksum);
        }
        const downloadCalls = (await readFile(join(out, 'repair-attempts.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(downloadCalls, [{ productId: '1', ids: videoIds }], 'storage failures never reopen the product to redownload files');
      } finally {
        finishHealthy.resolve();
        finishLateResponse.resolve();
        await activeExecution;
        process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'false';
        delete process.env.BUYIN_COLLECTOR_CDP_URL;
        if (previousTimeout === undefined) delete process.env.BUYIN_COLLECTOR_UPLOAD_TIMEOUT_MS;
        else process.env.BUYIN_COLLECTOR_UPLOAD_TIMEOUT_MS = previousTimeout;
      }
    });
    await t.test('plugin resume counts existing media and requests only genuinely missing IDs', async (t) => {
      const pluginConfig = { ...config, productsPerTarget: 1, videosPerProduct: 3 };
      const id = await makeRun('running', pluginConfig);
      const productId = '567890';
      const [readyId, missingId, unavailableId] = ['7690847101840456063', '7690847101840456064', '7690847101840456065'];
      const data = bundle(productId);
      for (const period of data.periods) {
        period.totalVideos = 3;
        period.videos = [readyId, missingId, unavailableId].map(videoId => ({ ...period.videos[0], '视频ID': videoId }));
      }
      await commitBuyinProduct(id, workspace, pluginConfig, data);
      const before = (await query('SELECT * FROM buyin_collection_receipts WHERE run_id=$1', [id]))!.rows;
      for (const [videoId, key] of [[readyId, 'exists'], [unavailableId, 'denied']]) {
        await query(`WITH a AS (INSERT INTO assets(workspace_id,bucket,object_key,asset_type,mime_type,byte_size,status)
          VALUES($1,'fixture',$2,'video','video/mp4',123,'ready') RETURNING id)
          UPDATE video_materials SET asset_id=a.id FROM a WHERE workspace_id=$1
          AND metadata->>'sourceProductId'=$3 AND metadata->>'sourceVideoId'=$4`, [workspace, `${id}/${key}`, productId, videoId]);
      }
      const storage = t.mock.method(getObjectStorage(), 'checkObject', async (_bucket: string, key: string) => {
        if (key.endsWith('/exists')) return true;
        throw new Error('Fixture storage access denied');
      });
      const out = join(directory, workspace, id);
      await mkdir(out, { recursive: true });
      const selected = [{ product_id: productId, promotion_id: productId }];
      await writeFile(join(out, 'index.json'), JSON.stringify(Object.fromEntries(config.timeRanges.map(period => [period, selected]))));
      await writeFile(join(out, 'committed.json'), JSON.stringify([productId]));
      await writeFile(join(out, 'repair-attempts-only'), '');
      await query("UPDATE buyin_collection_runs SET status='paused',output_directory=$2 WHERE id=$1", [id, out]);
      const actorId = randomUUID();
      await query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)', [actorId, actorId + '@test.invalid', 'Plugin operator', 'test']);
      process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'true';
      process.env.BUYIN_COLLECTOR_VIDEO_ARCHIVE_CONFIRMED_RIGHTS = 'true';
      process.env.BUYIN_COLLECTOR_CDP_URL = 'http://127.0.0.1:1'; // The offline fixture does not connect to Chrome.
      try {
        await resumeBuyinCollectionRun(workspace, id, actorId);
        await executeBuyinCollectionRun(id);
        const result = await readRun(id);
        assert.equal(result.status, 'partial', result.error_message);
        assert.equal(result.import_summary.committedVideos, 3);
        assert.equal(result.import_summary.pluginReady, 1);
        assert.match(result.error_message, /2 条商品视频/);
        assert.match(result.log_excerpt, /Fixture storage access denied/);
        assert.deepEqual((await query('SELECT * FROM buyin_collection_receipts WHERE run_id=$1', [id]))!.rows, before);
        const attempts = (await readFile(join(out, 'repair-attempts.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(attempts, [{ productId, ids: [missingId] }, { productId, ids: [missingId] }],
          'the still-missing video is attempted in both selected windows');
      } finally {
        storage.mock.restore();
        process.env.BUYIN_COLLECTOR_PLUGIN_DOWNLOADS = 'false';
        delete process.env.BUYIN_COLLECTOR_CDP_URL;
      }
    });
    await t.test('startup pauses interrupted runs and legacy runs cannot resume', async () => {
      const legacy = { ...config, industries: '4,7,13', subcategories: 'all', deliveryMode: undefined };
      const id = await makeRun('running', legacy);
      await recoverInterruptedBuyinCollectionRuns();
      assert.equal((await readRun(id)).status, 'paused');
      assert.match((await readRun(id)).error_message, /服务重启/);
      await assert.rejects(resumeBuyinCollectionRun(workspace, id), /LEGACY_RUN/);
      assert.equal(await receiptCount(id), 0);
      await cancelBuyinCollectionRun(workspace, id);
      assert.equal((await readRun(id)).status, 'cancelled');
      await query("INSERT INTO buyin_collection_schedules(workspace_id,enabled,config,next_run_at) VALUES($1,true,$2::jsonb,now()-interval '1 hour')", [workspace, JSON.stringify(legacy)]);
      assert.equal((await dispatchDueBuyinCollectionSchedules()).queued, 0);
      assert.equal((await query('SELECT enabled FROM buyin_collection_schedules WHERE workspace_id=$1', [workspace]))!.rows[0].enabled, false);
    });
    await t.test('overlapping rankings commit independently with separate limits and checkpoints', async () => {
      const id = await makeRun('running', rankingConfig);
      const weekOnly = rankingBundle('90001', '3');
      const weekOverlap = rankingBundle('90002', '3');
      const monthOverlap = rankingBundle('90002', '4');
      const monthOnly = rankingBundle('90003', '4');
      await commitBuyinProduct(id, workspace, rankingConfig, weekOnly);
      await commitBuyinProduct(id, workspace, rankingConfig, weekOverlap);
      await assert.rejects(commitBuyinProduct(id, workspace, rankingConfig, rankingBundle('90003', '3')), /PRODUCT_LIMIT_EXCEEDED/);
      await commitBuyinProduct(id, workspace, rankingConfig, monthOverlap);
      await commitBuyinProduct(id, workspace, rankingConfig, monthOnly);
      assert.equal((await commitBuyinProduct(id, workspace, rankingConfig, monthOverlap)).duplicate, true);
      await assert.rejects(commitBuyinProduct(id, workspace, rankingConfig, rankingBundle('90001', '4')), /PRODUCT_LIMIT_EXCEEDED/);
      assert.equal(await receiptCount(id), 4);
      assert.equal((await readRun(id)).import_summary.committedProducts, 4);
      const rows = await query<{ productId: string; periods: Record<string, unknown> }>(`SELECT metadata->>'productId' AS "productId", metadata->'csvPeriods' AS periods
        FROM products WHERE workspace_id=$1 AND metadata->>'productId' IN ('90001','90002','90003')`, [workspace]);
      assert.deepEqual(Object.fromEntries(rows!.rows.map(row => [row.productId, Object.keys(row.periods).sort()])), {
        '90001': ['近7天'], '90002': ['近30天', '近7天'], '90003': ['近30天'],
      });
      await query("UPDATE buyin_collection_runs SET status='succeeded' WHERE id=$1", [id]);

      const skippedRun = await makeRun('running', rankingConfig);
      const skip = { type: 'skipped', productId: '90004', attempts: 3, rankingPeriod: '3', timeRange: '3', reason: 'product metrics missing' };
      await recordSkippedBuyinProduct(skippedRun, workspace, rankingConfig, skip);
      assert.equal((await recordSkippedBuyinProduct(skippedRun, workspace, rankingConfig, skip)).duplicate, true);
      await assert.rejects(commitBuyinProduct(skippedRun, workspace, rankingConfig, rankingBundle('90004', '3')), /ALREADY_SKIPPED/);
      await commitBuyinProduct(skippedRun, workspace, rankingConfig, rankingBundle('90004', '4'));
      await commitBuyinProduct(skippedRun, workspace, rankingConfig, rankingBundle('90005', '3'));
      await assert.rejects(commitBuyinProduct(skippedRun, workspace, rankingConfig, rankingBundle('90006', '3')), /PRODUCT_LIMIT_EXCEEDED/);
      assert.equal(await receiptCount(skippedRun), 2);
      await query("UPDATE buyin_collection_runs SET status='succeeded' WHERE id=$1", [skippedRun]);
    });
    await t.test('only platform administrators can read or control collector state', async () => {
      await registerBuyinCollectionRoutes(app);
      await registerBuyinBrowserLoginRoutes(app);
      const userId = randomUUID();
      await withTransaction(async (db) => {
        await db.query('INSERT INTO users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)', [userId, userId + '@test.invalid', 'Tester', 'test']);
        await db.query("INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,'brand_operator')", [userId, workspace]);
      });
      const session = await createSession(userId, workspace);
      const headers = { authorization: 'Bearer ' + session.token };
      for (const role of ['brand_operator', 'agency_operator', 'tenant_admin'] as const) {
        await query('UPDATE memberships SET role=$1 WHERE user_id=$2 AND workspace_id=$3', [role, userId, workspace]);
        for (const [method, url, payload] of [
          ['GET', '/api/v1/buyin-collections/categories', undefined],
          ['GET', '/api/v1/buyin-browser-login', undefined],
          ['POST', '/api/v1/buyin-browser-login', {}],
          ['POST', '/api/v1/buyin-browser-login/command', { id: randomUUID(), type: 'refresh' }],
          ['DELETE', '/api/v1/buyin-browser-login?id=' + randomUUID(), undefined],
          ['GET', '/api/v1/buyin-collections/status', undefined],
          ['GET', '/api/v1/buyin-collections/runs', undefined],
          ['POST', '/api/v1/buyin-collections/runs', { config }],
          ['POST', '/api/v1/buyin-collections/runs/' + randomUUID() + '/pause', {}],
          ['POST', '/api/v1/buyin-collections/runs/' + randomUUID() + '/resume', {}],
          ['POST', '/api/v1/buyin-collections/runs/' + randomUUID() + '/cancel', {}],
          ['PUT', '/api/v1/buyin-collections/schedule', { enabled: true, config }],
        ] as const) {
          const response = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
          assert.equal(response.statusCode, 403, `${role} ${method} ${url}: ${response.body}`);
        }
      }
      await query('INSERT INTO platform_administrators(user_id) VALUES($1)', [userId]);
      await query("UPDATE memberships SET role='platform_admin' WHERE user_id=$1 AND workspace_id=$2", [userId, workspace]);
      const status = await app.inject({ method: 'GET', url: '/api/v1/buyin-collections/status', headers });
      assert.equal(status.statusCode, 200, status.body);
      assert.equal(status.json().data.canManage, true);
      const login = await app.inject({ method: 'GET', url: '/api/v1/buyin-browser-login', headers });
      assert.equal(login.statusCode, 200, login.body);
      assert.equal(login.json().data.status, 'disconnected');
      assert.equal(login.headers['cache-control'], 'private, no-store');
      const runs = await app.inject({ method: 'GET', url: '/api/v1/buyin-collections/runs', headers });
      assert.equal(runs.statusCode, 200, runs.body);
      const categories = await app.inject({ method: 'GET', url: '/api/v1/buyin-collections/categories', headers });
      assert.equal(categories.statusCode, 200, categories.body);
      assert.ok(categories.json().data.items.length > 30);
      const previousSource = process.env.BUYIN_COLLECTOR_ROOT;
      try {
        process.env.BUYIN_COLLECTOR_ROOT = join(directory, 'missing-source');
        const missingScripts = await app.inject({ method: 'POST', url: '/api/v1/buyin-collections/runs', headers, payload: { config } });
        assert.equal(missingScripts.statusCode, 503, missingScripts.body);
        assert.equal(missingScripts.json().code ?? missingScripts.json().error?.code, 'BUYIN_COLLECTOR_FILES_UNAVAILABLE');
      } finally { process.env.BUYIN_COLLECTOR_ROOT = previousSource; }
      process.env.BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN = 'true';
      const needsLogin = await app.inject({ method: 'POST', url: '/api/v1/buyin-collections/runs', headers, payload: { config } });
      assert.equal(needsLogin.statusCode, 409, needsLogin.body);
      assert.equal(needsLogin.json().code ?? needsLogin.json().error?.code, 'BUYIN_BROWSER_LOGIN_REQUIRED');
      process.env.BUYIN_COLLECTOR_REQUIRE_WEB_LOGIN = 'false';
      for (const invalid of [
        {},
        { industries: 'all', subcategories: 'all' },
        { industries: '4,7', subcategories: config.subcategories },
        { industries: '7', subcategories: config.subcategories },
      ]) {
        const response = await app.inject({ method: 'POST', url: '/api/v1/buyin-collections/runs', headers, payload: { config: invalid } });
        assert.equal(response.statusCode, 400, response.body);
      }
      await query("UPDATE buyin_collection_schedules SET enabled=true,config=$2::jsonb,updated_by=$3,next_run_at=now()-interval '1 hour' WHERE workspace_id=$1", [workspace, JSON.stringify(config), userId]);
      await query("UPDATE memberships SET role='tenant_admin' WHERE user_id=$1 AND workspace_id=$2", [userId, workspace]);
      assert.equal((await dispatchDueBuyinCollectionSchedules()).queued, 0, 'workspace role changes must also revoke scheduled collection access');
      assert.equal((await query('SELECT enabled FROM buyin_collection_schedules WHERE workspace_id=$1', [workspace]))!.rows[0].enabled, false);
      await query("UPDATE memberships SET role='platform_admin' WHERE user_id=$1 AND workspace_id=$2", [userId, workspace]);
      await query("UPDATE buyin_collection_schedules SET enabled=true,next_run_at=now()-interval '1 hour' WHERE workspace_id=$1", [workspace]);
      await query('DELETE FROM platform_administrators WHERE user_id=$1', [userId]);
      assert.equal((await dispatchDueBuyinCollectionSchedules()).queued, 0, 'demoted administrators must not retain scheduled collection access');
      assert.equal((await query('SELECT enabled FROM buyin_collection_schedules WHERE workspace_id=$1', [workspace]))!.rows[0].enabled, false);
    });
  } finally {
    await activeExecution;
    await app.close();
    process.env = oldEnv;
    await dispose();
    const target = resolve(directory);
    assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes('buyin-delivery-'));
    await rm(target, { recursive: true, force: true });
  }
});
