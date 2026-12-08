import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { saveRuntimeConfig, type Bootstrap } from '@longdao/runtime-config';

export async function runtimeConfigFixture(databaseUrl: string) {
  const directory = await mkdtemp(join(tmpdir(), 'pg-runtime-fixture-'));
  const file = join(directory, 'bootstrap.json');
  const bootstrap: Bootstrap = {version:1, configEncryptionKey:randomBytes(32).toString('hex'),
    values:{DATABASE_URL:databaseUrl, SETTINGS_ENCRYPTION_KEY:randomBytes(32).toString('hex')}};
  await writeFile(file, JSON.stringify(bootstrap), {mode:0o600});
  await saveRuntimeConfig(bootstrap, {ENABLE_WORKERS:'false',ENABLE_VIDEO_DOWNLOADS:'false',
    ACCOUNT_CLOSURE_ENABLED:'false',ACCOUNT_LIFECYCLE_WORKER_ENABLED:'false',LOCAL_STORAGE_AUTO_START:'false'});
  return { bootstrap, file, directory, dispose: () => rm(directory,{recursive:true,force:true}) };
}
