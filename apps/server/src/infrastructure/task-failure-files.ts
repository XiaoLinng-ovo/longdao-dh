import { mkdir, readdir, stat, appendFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { sanitizeFailureRecord, type TaskFailureRecord } from './task-failure-record.js';

export class TaskFailureFiles {
  private pending: Promise<void> = Promise.resolve();
  constructor(private options: { directory: string; maxFileBytes: number; maxTotalBytes: number; retentionDays: number }) {}

  append(record: TaskFailureRecord): Promise<void> {
    const work = this.pending.then(() => this.write(record));
    this.pending = work.catch(() => undefined);
    return work;
  }

  private async write(record: TaskFailureRecord) {
    const { directory, maxFileBytes, maxTotalBytes, retentionDays } = this.options;
    await mkdir(directory, { recursive: true });
    const names = (await readdir(directory)).filter(name => /^task-failures-\d{4}-\d{2}-\d{2}-\d{6}\.log$/.test(name)).sort();
    const files = await Promise.all(names.map(async name => ({ name, ...await stat(join(directory, name)) })));
    const line = JSON.stringify(sanitizeFailureRecord(record)) + '\n';
    const bytes = Buffer.byteLength(line);
    if (bytes > maxFileBytes || bytes > maxTotalBytes) throw new Error('TASK_FAILURE_LOG_RECORD_TOO_LARGE');
    const prefix = `task-failures-${new Date().toISOString().slice(0, 10)}-`;
    const today = files.filter(file => file.name.startsWith(prefix));
    const latest = today.at(-1);
    let name = latest && latest.size + bytes <= maxFileBytes ? latest.name
      : `${prefix}${String(latest ? Number(latest.name.slice(-10, -4)) + 1 : 1).padStart(6, '0')}.log`;
    let total = files.reduce((sum, file) => sum + file.size, 0);
    const cutoff = Date.now() - retentionDays * 86_400_000;
    for (const file of files) {
      if (file.mtimeMs >= cutoff && total + bytes <= maxTotalBytes) continue;
      await unlink(join(directory, file.name));
      total -= file.size;
      if (file.name === name) name = `${prefix}${String(Number(file.name.slice(-10, -4)) + 1).padStart(6, '0')}.log`;
    }
    await appendFile(join(directory, name), line, { encoding: 'utf8', mode: 0o600, flush: true });
  }
}
