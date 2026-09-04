export const PASSWORD_HASH_ALGORITHM = 'pbkdf2-sha256';
export const PASSWORD_HASH_ITERATIONS = 120_000;
const PASSWORD_HASH_BITS = 256;
const SALT_BYTES = 16;
const encoder = new TextEncoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  const length = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) {
    difference |= (index < left.length ? left[index] : 0) ^ (index < right.length ? right[index] : 0);
  }
  return difference === 0;
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password) as unknown as BufferSource,
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as unknown as BufferSource, iterations },
    key,
    PASSWORD_HASH_BITS,
  );
  return new Uint8Array(bits);
}

/**
 * Stores the algorithm parameters with the derived key so the format can be
 * upgraded without losing the ability to verify existing passwords.
 */
export async function hashPassword(password: string): Promise<string> {
  if (!password || password.length > 1024) {
    throw new Error('Password must be between 1 and 1024 characters.');
  }

  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const derivedKey = await derive(password, salt, PASSWORD_HASH_ITERATIONS);
  return [
    PASSWORD_HASH_ALGORITHM,
    PASSWORD_HASH_ITERATIONS,
    bytesToBase64(salt),
    bytesToBase64(derivedKey),
  ].join('$');
}

export async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  try {
    const [algorithm, iterationsText, encodedSalt, encodedKey] = encodedHash.split('$');
    const iterations = Number(iterationsText);
    if (
      algorithm !== PASSWORD_HASH_ALGORITHM ||
      !Number.isSafeInteger(iterations) ||
      iterations < 10_000 ||
      iterations > 2_000_000 ||
      !encodedSalt ||
      !encodedKey
    ) {
      return false;
    }

    const expected = base64ToBytes(encodedKey);
    const actual = await derive(password, base64ToBytes(encodedSalt), iterations);
    return constantTimeEqual(actual, expected);
  } catch {
    return false;
  }
}


