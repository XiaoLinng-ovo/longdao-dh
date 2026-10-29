import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../.local/dysync/', import.meta.url));
const data = path.join(root, 'data');
const database = path.join(data, 'db');
await mkdir(database, { recursive: true });
await mkdir(path.join(root, 'logs'), { recursive: true });
for (const category of ['collect', 'favorite', 'uper', 'mix', 'series']) {
  await mkdir(path.join(root, 'downloads', category), { recursive: true });
}
const credentialsFile = path.join(root, 'admin-credentials.json');
let credentials;
try { credentials = JSON.parse(await readFile(credentialsFile, 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const existingDatabase = (await readdir(database)).some(name => /\.(sqlite|db)$/i.test(name));
if (!credentials) {
  if (existingDatabase) throw new Error('Database already exists; refusing to change its password automatically.');
  credentials = { url: 'http://127.0.0.1:10101', username: 'douyin', password: randomBytes(18).toString('hex') };
  await writeFile(credentialsFile, JSON.stringify(credentials, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
if (!existingDatabase) {
  await writeFile(path.join(data, 'pwd.txt'), credentials.password, { mode: 0o600 });
}
console.log(`Local directories ready. Login details: ${credentialsFile}`);
console.log('No Douyin login or downloads were started. Existing passwords were not reset.');
