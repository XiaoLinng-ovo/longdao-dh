import { readFileSync } from 'node:fs';
import { closeDatabase, withTransaction } from './apps/server/dist/infrastructure/postgres.js';
import { hashPassword, verifyPassword } from './apps/server/dist/infrastructure/password.js';

const email = process.argv[2]?.trim().toLowerCase();
const password = readFileSync(0, 'utf8').trim();
if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 24) {
  throw new Error('ADMIN_EMAIL_AND_GENERATED_PASSWORD_REQUIRED');
}

try {
  await withTransaction(async client => {
    const result = await client.query(`SELECT u.id, u.email, u.password_hash FROM users u
      JOIN platform_administrators pa ON pa.user_id=u.id
      WHERE u.id='30000000-0000-0000-0000-000000000001' FOR UPDATE OF u`);
    const admin = result.rows[0];
    if (!admin) throw new Error('INITIAL_ADMINISTRATOR_NOT_FOUND');
    if (admin.email === email && await verifyPassword(password, admin.password_hash)) return;
    if (admin.email !== 'admin@longdao.local' || admin.password_hash !== null) {
      throw new Error('INITIAL_ADMINISTRATOR_ALREADY_CONFIGURED');
    }
    await client.query('UPDATE users SET email=$1, password_hash=$2, updated_at=now() WHERE id=$3',
      [email, await hashPassword(password), admin.id]);
  });
  console.log(`Initial administrator ready: ${email}`);
} finally {
  await closeDatabase();
}
