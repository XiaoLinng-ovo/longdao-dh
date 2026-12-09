import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, join } from 'node:path';
// @ts-expect-error The local JavaScript env loader is intentionally untyped.
import { loadLocalEnv } from './load-local-env.mjs';
import { closeDatabase } from '../apps/server/src/infrastructure/postgres.js';
import { inspectVideoFile, MAX_VIDEO_BYTES } from '../apps/server/src/infrastructure/video-ingest.js';
import { loadArchiveCatalogue, syncProductVideoArchive } from '../apps/server/src/modules/product-video-archive.js';

await loadLocalEnv();

type Args = {
  workspace: string;
  root: string;
  downloaderRoot: string;
  python: string;
  products: string[];
  limit?: number;
  download: boolean;
  upload: boolean;
  user?: string;
  confirmRights: boolean;
};

type BridgeResult = {
  ok?: boolean;
  type?: string;
  aweme_id?: string;
  title?: string;
  file_path?: string;
  file_size?: number;
  error?: string;
};

const option = (name: string) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};
const repeated = (name: string) => process.argv.flatMap((value, index) => value === name && process.argv[index + 1] ? [process.argv[index + 1]!] : []);
const required = (name: string) => option(name) ?? (() => { throw new Error(`缺少 ${name}`); })();
const positiveInt = (value: string | undefined, name: string) => {
  if (value === undefined) return undefined;
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new Error(`${name} 必须是正整数`);
  return result;
};

function parseArgs(): Args {
  const workspace = required('--workspace');
  if (!/^[0-9a-f-]{36}$/i.test(workspace)) throw new Error('--workspace 必须是 UUID');
  const upload = process.argv.includes('--upload');
  const download = process.argv.includes('--download');
  const confirmRights = process.argv.includes('--confirm-rights');
  if ((download || upload) && !confirmRights) throw new Error('下载或上传前必须添加 --confirm-rights');
  const user = option('--user');
  if (upload && (!user || !/^[0-9a-f-]{36}$/i.test(user))) throw new Error('--upload 需要有效的 --user UUID');
  return {
    workspace,
    root: resolve(option('--root') ?? `incoming/product-videos/${workspace}`),
    downloaderRoot: resolve(option('--downloader-root') ?? '.local/douyin-downloader-upstream'),
    python: option('--python') ?? process.env.PYTHON ?? (existsSync(resolve('.local/douyin-downloader-upstream/.venv/Scripts/python.exe')) ? resolve('.local/douyin-downloader-upstream/.venv/Scripts/python.exe') : 'python'),
    products: repeated('--product'),
    limit: positiveInt(option('--limit'), '--limit'),
    download,
    upload,
    user,
    confirmRights,
  };
}

function archiveChild(root: string, ...parts: string[]) {
  const target = resolve(root, ...parts);
  const child = relative(resolve(root), target);
  if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('归档路径必须在目标目录内');
  return target;
}

async function atomicWrite(path: string, content: string | Buffer) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function runBridge(args: Args, url: string, staging: string): Promise<BridgeResult> {
  const script = resolve('scripts/douyin-downloader-bridge.py');
  return new Promise((resolveResult, reject) => {
    const child = spawn(args.python, [script, '--downloader-root', args.downloaderRoot, '--url', url, '--output-dir', staging], {
      windowsHide: true,
    });
    let output = '';
    let error = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('上游下载超时（180 秒）'));
    }, 180_000);
    child.stdout.on('data', (chunk: Buffer) => { output = (output + chunk.toString()).slice(-1_000_000); });
    child.stderr.on('data', (chunk: Buffer) => { error = (error + chunk.toString()).slice(-8_000); });
    child.on('error', (cause) => { clearTimeout(timer); reject(new Error(`无法启动 Python 下载器：${cause.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const line = output.split(/\r?\n/u).reverse().find((value) => value.startsWith('__DOUYIN_RESULT__'));
      if (!line) {
        reject(new Error(`下载器没有返回结果（退出码 ${code}）：${error || output.slice(-1000)}`));
        return;
      }
      try {
        const result = JSON.parse(line.slice('__DOUYIN_RESULT__'.length)) as BridgeResult;
        if (!result.ok && !result.error) result.error = `下载器退出码 ${code}`;
        resolveResult(result);
      } catch (cause) {
        reject(new Error(`下载器结果不是有效 JSON：${cause instanceof Error ? cause.message : String(cause)}`));
      }
    });
  });
}

async function isRegularFile(path: string) {
  try {
    const info = await lstat(path);
    return info.isFile() && !info.isSymbolicLink() && info.size > 0 && info.size <= MAX_VIDEO_BYTES;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function main() {
  const args = parseArgs();
  const products = await loadArchiveCatalogue(args.workspace);
  const selected = args.products.length ? products.filter((product) => args.products.includes(product.sourceProductId)) : products;
  if (args.products.length && args.products.length !== new Set(selected.map((product) => product.sourceProductId)).size) throw new Error('指定的商品 ID 不在当前采集结果中');
  const total = selected.reduce((sum, product) => sum + product.videos.length, 0);
  await mkdir(args.root, { recursive: true });
  const stagingRoot = resolve(args.root, '..', `.douyin-staging-${randomUUID()}`);
  const statuses: Array<Record<string, unknown>> = [];
  let attempted = 0;
  let downloaded = 0;
  let existing = 0;
  let missing = 0;
  let failed = 0;

  try {
    for (const product of selected) {
      const productFolder = archiveChild(args.root, product.sourceProductId);
      await mkdir(productFolder, { recursive: true });
      for (const video of product.videos) {
        const target = archiveChild(args.root, product.sourceProductId, `${video.videoId}.mp4`);
        const state: Record<string, unknown> = {
          productId: product.sourceProductId,
          videoId: video.videoId,
          sourceId: video.sourceId,
          file: relative(args.root, target).replaceAll('\\', '/'),
          status: 'missing',
        };
        statuses.push(state);
        if (await isRegularFile(target)) {
          state.status = 'existing';
          existing++;
          continue;
        }
        if (!args.download || (args.limit !== undefined && attempted >= args.limit)) {
          state.status = args.limit !== undefined && attempted >= args.limit ? 'deferred' : 'pending';
          missing++;
          continue;
        }
        attempted++;
        const staging = archiveChild(stagingRoot, video.videoId);
        await mkdir(staging, { recursive: true });
        try {
          if (!video.sourceUrl) throw new Error('该视频未保存下载链接；新采集请使用插件下载后按视频 ID 导入');
          const result = await runBridge(args, video.sourceUrl, staging);
          if (!result.ok) throw new Error(result.error || '下载器未生成视频');
          if (result.type !== 'video' || result.aweme_id !== video.videoId || !result.file_path) {
            throw new Error(`下载结果与视频 ID 不一致：返回 ${result.aweme_id || '空'}，期望 ${video.videoId}`);
          }
          const source = resolve(result.file_path);
          const stagingRelative = relative(staging, source);
          if (!stagingRelative || stagingRelative.startsWith('..') || isAbsolute(stagingRelative)) throw new Error('下载器返回的文件不在暂存目录内');
          if (!await isRegularFile(source)) throw new Error('下载器没有生成有效的本地普通文件');
          const inspected = await inspectVideoFile(await readFile(source));
          await atomicWrite(target, inspected.buffer);
          state.status = 'downloaded';
          state.title = result.title;
          state.durationSeconds = inspected.durationSeconds;
          state.byteSize = inspected.byteSize;
          downloaded++;
        } catch (error) {
          state.status = 'failed';
          state.error = error instanceof Error ? error.message : String(error);
          failed++;
        } finally {
          await rm(staging, { recursive: true, force: true });
        }
        console.log(`${attempted}/${args.limit ?? total} ${product.sourceProductId}/${video.videoId}: ${String(state.status)}${state.error ? ` - ${state.error}` : ''}`);
      }
    }
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }

  const manifest = {
    format: 'douyin-downloader-bridge-v1',
    updatedAt: new Date().toISOString(),
    workspaceId: args.workspace,
    downloaderRoot: args.downloaderRoot,
    products: selected.map((product) => ({ sourceProductId: product.sourceProductId, title: product.title, videoCount: product.videos.length })),
    summary: { products: selected.length, videos: total, attempted, downloaded, existing, missing, failed },
    statuses,
  };
  await atomicWrite(join(args.root, 'douyin-download-manifest.json'), JSON.stringify(manifest, null, 2));

  const archive = await syncProductVideoArchive({
    workspaceId: args.workspace,
    root: args.root,
    localRoot: args.root,
    upload: args.upload,
    userId: args.user,
    productIds: args.products,
    onProgress: console.log,
  });
  console.log(JSON.stringify({ bridge: manifest.summary, archive: archive.summary, root: args.root }, null, 2));
  if (failed || archive.summary.failed) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
