/**
 * 把本机 Chrome 的登录态导入到工作目录的独立 profile，避免重新扫码。
 *
 * Chrome 运行时 Cookies 文件是独占锁定的，所以运行前必须先完全退出 Chrome。
 * 本脚本只读取原始 profile，不做任何修改。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../src/config.mjs';

const SRC_USER_DATA = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  'Google',
  'Chrome',
  'User Data'
);

const DST = path.join(ROOT, '.chrome-profile-live');

// 必需：Cookies 决定登录态，Local State 提供 DPAPI 加密密钥
const REQUIRED = ['Local State', path.join('Default', 'Network', 'Cookies')];
// 可选：缺了不影响登录，尽力而为
const OPTIONAL = [
  path.join('Default', 'Preferences'),
  path.join('Default', 'Local Storage'),
  path.join('Default', 'Session Storage'),
];

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, entry.name);
    const d = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) copyFile(s, d);
  }
}

if (!fs.existsSync(SRC_USER_DATA)) {
  console.error(`找不到 Chrome 用户数据目录: ${SRC_USER_DATA}`);
  process.exit(1);
}

console.log(`源 profile: ${SRC_USER_DATA}`);
console.log(`目标目录:   ${DST}`);
console.log('');

let failed = false;

for (const rel of REQUIRED) {
  const from = path.join(SRC_USER_DATA, rel);
  const to = path.join(DST, rel);
  if (!fs.existsSync(from)) {
    console.error(`[缺失] ${rel}`);
    failed = true;
    continue;
  }
  try {
    copyFile(from, to);
    console.log(`[完成] ${rel} (${fs.statSync(to).size.toLocaleString()} bytes)`);
  } catch (err) {
    console.error(`[失败] ${rel} -> ${err.code || err.message}`);
    if (String(err.code) === 'EBUSY' || /being used by another process/i.test(err.message)) {
      console.error('       原因：Chrome 正在运行并锁定该文件。请完全退出 Chrome（含后台进程）后重试。');
    }
    failed = true;
  }
}

for (const rel of OPTIONAL) {
  const from = path.join(SRC_USER_DATA, rel);
  const to = path.join(DST, rel);
  if (!fs.existsSync(from)) continue;
  try {
    const st = fs.statSync(from);
    if (st.isDirectory()) copyDir(from, to);
    else copyFile(from, to);
    console.log(`[完成] ${rel} (可选)`);
  } catch (err) {
    console.warn(`[跳过] ${rel} (可选) -> ${err.code || err.message}`);
  }
}

console.log('');

if (failed) {
  console.error('导入未完成。请完全退出 Chrome 后重新运行：npm run import-chrome');
  process.exit(1);
}

console.log('导入完成。后续用 BUYIN_PROFILE_DIR 指向该 profile 即可复用登录态：');
console.log(`  $env:BUYIN_PROFILE_DIR="${DST}"`);
