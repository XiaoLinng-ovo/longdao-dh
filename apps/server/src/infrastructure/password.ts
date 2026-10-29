import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 },
    (error, key) => error ? reject(error) : resolve(key)));
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${(await derive(password, salt)).toString('hex')}`;
}
export async function verifyPassword(password: string, stored: string | null) {
  if (!stored) return false;
  const [algorithm, salt, digest, extra] = stored.split('$');
  if (algorithm === 'sha256' && /^[a-f0-9]{64}$/.test(salt ?? '') && digest === undefined) {
    return timingSafeEqual(Buffer.from(salt, 'hex'), createHash('sha256').update(password).digest());
  }
  if (algorithm !== 'scrypt' || !/^[a-f0-9]{32}$/.test(salt ?? '') || !/^[a-f0-9]{128}$/.test(digest ?? '') || extra !== undefined) return false;
  return timingSafeEqual(await derive(password, salt), Buffer.from(digest, 'hex'));
}
