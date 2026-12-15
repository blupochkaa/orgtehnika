import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const parameters = 'N=131072,r=8,p=1';
const options = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

function isValidPassword(password: string): boolean {
  return Buffer.byteLength(password, 'utf8') <= 1024
    && Array.from(password).length >= 12
    && Buffer.from(password, 'utf8').toString('utf8') === password;
}

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, options, (error, key) => {
      if (error) {
        reject(error);
      } else {
        resolve(key);
      }
    });
  });
}

function decodeBase64Url(value: string, byteLength: number): Buffer | undefined {
  if (value.length !== Math.ceil(byteLength * 8 / 6) || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return undefined;
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== byteLength || decoded.toString('base64url') !== value) {
    return undefined;
  }
  return decoded;
}

export async function hashPassword(password: string): Promise<string> {
  if (!isValidPassword(password)) {
    throw new RangeError('Password does not meet requirements');
  }

  const salt = randomBytes(16);
  const key = await deriveKey(password, salt);
  return `scrypt$v=1$${parameters}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  if (!isValidPassword(password)) {
    return false;
  }

  const parts = encoded.split('$');
  if (parts.length !== 5 || parts[0] !== 'scrypt' || parts[1] !== 'v=1' || parts[2] !== parameters) {
    return false;
  }
  const salt = decodeBase64Url(parts[3], 16);
  const expected = decodeBase64Url(parts[4], 32);
  if (!salt || !expected) {
    return false;
  }

  const actual = await deriveKey(password, salt);
  return timingSafeEqual(actual, expected);
}
