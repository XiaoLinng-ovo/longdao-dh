import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buyinRuntimePath } from './project-root.js';
import { MAX_VIDEO_BYTES } from './video-ingest.js';

export class BuyinMediaEnvironmentError extends Error {}

const python = () => process.env.BUYIN_COLLECTOR_PYTHON?.trim() || (process.platform === 'win32' ? 'py' : 'python3');
async function invoke(input?: Record<string, string>): Promise<{ok: boolean; bytes?: number; code?: string}> {
  return new Promise((resolve, reject) => {
    const child = spawn(python(), [buyinRuntimePath('scripts', 'buyin-video-download.py'), ...(!input ? ['--check'] : [])],
      {windowsHide: true, shell: false, env: {...process.env, PYTHONUTF8: '1'}});
    let output = '', failed = false;
    const timer = setTimeout(() => {failed = true; child.kill();}, 135_000);
    child.stderr.resume();
    child.stdin.on('error', () => undefined);
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 8192) {failed = true; child.kill();}
    });
    child.on('error', () => {clearTimeout(timer); reject(new BuyinMediaEnvironmentError('原视频 Python 下载器无法启动'));});
    child.on('close', code => {
      clearTimeout(timer);
      if (failed) return reject(new Error('原视频 Python 下载超时或返回异常'));
      let result;
      try {result = JSON.parse(output.trim());}
      catch {return reject(new BuyinMediaEnvironmentError('原视频 Python 下载器返回异常，请检查部署文件和 Python 依赖'));}
      if (code !== 0 || result.ok !== true) {
        if (result.code === 'MEDIA_DEPENDENCY_MISSING' || !input) return reject(new BuyinMediaEnvironmentError('原视频 Python 下载依赖不完整，请安装 scripts/buyin-video-requirements.txt'));
        return reject(new Error(result.code === 'MEDIA_PRIVATE_ADDRESS'
          ? '原视频 CDN 解析为非公网地址，请检查服务器 DNS；受信任 Fake-IP 网络需显式开启兼容配置'
          : '原视频 Python 下载失败：' + (/^MEDIA_[A-Z0-9_]+$/.test(result.code) ? result.code : 'MEDIA_DOWNLOAD_FAILED')));
      }
      resolve(result);
    });
    child.stdin.end(input ? JSON.stringify(input) : undefined);
  });
}

let ready: {key: string; until: number} | undefined;
export async function verifyBuyinPythonMedia() {
  const key = python() + ':' + buyinRuntimePath();
  if (ready?.key === key && ready.until > Date.now()) return;
  await invoke();
  ready = {key, until: Date.now() + 60_000};
}

export async function downloadBuyinPythonMedia(url: string, referer: string, agent: string): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'longdao-video-download-'));
  const output = join(directory, 'original.mp4');
  try {
    const result = await invoke({url, referer, agent, output});
    if (!result.bytes || result.bytes > MAX_VIDEO_BYTES) throw new Error('原视频文件大小不合法');
    const bytes = await readFile(output);
    if (bytes.length !== result.bytes) throw new Error('原视频文件不完整');
    return bytes;
  } finally {await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});}
}
