import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const commit = '50a8676ce2f0c0a28b9bd131323ea1f94fe7c1aa';
const root = path.resolve(fileURLToPath(new URL('../.local/dysync/source/', import.meta.url)));
const headers = { 'User-Agent': 'Longdao-Dysync-Local-Setup' };
async function get(url) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(45000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response;
}
function blobHash(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}
const tree = await (await get(`https://api.github.com/repos/jianzhichu/dysync.net/git/trees/${commit}?recursive=1`)).json();
if (tree.truncated) throw new Error('GitHub returned a truncated source tree');
const files = tree.tree.filter(item => item.type === 'blob'
  && (/\.(cs|csproj)$/.test(item.path) || /^(app\/|lib\/|mp3\/)/.test(item.path)
    || /^(LICENSE$|README\.md$|appsettings.*|\.config\/)/.test(item.path))
  && !/^(tests\/)|timestamp-|^app\/logo\.png$/.test(item.path));
let completed = 0;
async function worker() {
  for (;;) {
    const item = files.shift();
    if (!item) return;
    const target = path.resolve(root, item.path);
    if (!target.startsWith(root + path.sep) || !/^100(644|755)$/.test(item.mode)) throw new Error('Invalid source entry');
    let existing;
    try { existing = await readFile(target); } catch {}
    if (existing && blobHash(existing) === item.sha) { completed++; continue; }
    if (existing) throw new Error(`Local source is modified; refusing to overwrite: ${target}`);
    for (let attempt = 0; ; attempt++) {
      try {
        const bytes = Buffer.from(await (await get(`https://raw.githubusercontent.com/jianzhichu/dysync.net/${commit}/${item.path}`)).arrayBuffer());
        if (blobHash(bytes) !== item.sha) throw new Error(`Source checksum mismatch: ${item.path}`);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
        completed++;
        if (completed % 25 === 0) console.log(`Verified ${completed} source files`);
        break;
      } catch (error) {
        if (attempt >= 3) throw error;
        await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
await writeFile(path.join(root, 'UPSTREAM-COMMIT'), commit + '\n');
console.log(`Downloaded and verified ${completed} files into ${root}`);
