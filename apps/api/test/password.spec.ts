import { scrypt, scryptSync } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword, verifyPassword } from '../src/password.js';

vi.mock('node:crypto', async (importOriginal) => {
  const crypto = await importOriginal<typeof import('node:crypto')>();
  return { ...crypto, scrypt: vi.fn(crypto.scrypt) };
});

const password = 'Example-passphrase-42';
const salt = Buffer.alloc(16, 7);
const options = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
let referenceHash: string;

beforeAll(() => {
  const digest = scryptSync(password, salt, 32, options);
  referenceHash = `scrypt$v=1$N=131072,r=8,p=1$${salt.toString('base64url')}$${digest.toString('base64url')}`;
}, 30000);

describe('password hashing', () => {
  it('creates a hash in the specified format using the stated scrypt parameters', async () => {
    const encoded = await hashPassword(password);
    const parts = encoded.split('$');

    expect(parts).toHaveLength(5);
    expect(parts.slice(0, 3)).toEqual(['scrypt', 'v=1', 'N=131072,r=8,p=1']);
    expect(parts[3]).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(parts[4]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const generatedSalt = Buffer.from(parts[3], 'base64url');
    expect(generatedSalt).toHaveLength(16);
    expect(Buffer.from(parts[4], 'base64url')).toEqual(
      scryptSync(password, generatedSalt, 32, options),
    );
  }, 30000);

  it('uses a fresh salt for the same password', async () => {
    const first = await hashPassword(password);
    const second = await hashPassword(password);

    expect(first.split('$')[3]).not.toBe(second.split('$')[3]);
  }, 30000);

  it('verifies a valid hash and rejects an incorrect password', async () => {
    await expect(verifyPassword(password, referenceHash)).resolves.toBe(true);
    await expect(verifyPassword('Different-passphrase-42', referenceHash)).resolves.toBe(false);
  }, 30000);

  it.each([
    ['eleven Unicode characters', '😀'.repeat(11)],
    ['more than 1024 UTF-8 bytes', `${'😀'.repeat(256)}a`],
    ['unpaired high surrogates', '\uD800'.repeat(12)],
    ['unpaired low surrogates', '\uDC00'.repeat(12)],
  ])('rejects %s before running scrypt', async (_label, invalidPassword) => {
    vi.mocked(scrypt).mockClear();

    await expect(hashPassword(invalidPassword)).rejects.toThrow();
    await expect(verifyPassword(invalidPassword, referenceHash)).resolves.toBe(false);
    expect(scrypt).not.toHaveBeenCalled();
  });

  it.each([
    ['12 Unicode characters', '😀'.repeat(12)],
    ['1024 UTF-8 bytes', '😀'.repeat(256)],
  ])('accepts %s without truncating it', async (_label, boundaryPassword) => {
    const encoded = await hashPassword(boundaryPassword);
    await expect(verifyPassword(boundaryPassword, encoded)).resolves.toBe(true);
    await expect(verifyPassword(`${boundaryPassword.slice(0, -2)}😁`, encoded)).resolves.toBe(false);
  }, 30000);

  it.each([
    ['unknown algorithm', (hash: string) => hash.replace('scrypt$', 'other$')],
    ['unknown version', (hash: string) => hash.replace('v=1$', 'v=2$')],
    ['unsupported parameters', (hash: string) => hash.replace('N=131072', 'N=262144')],
    ['padded salt', (hash: string) => hash.replace(`$${salt.toString('base64url')}$`, `$${salt.toString('base64url')}=$`)],
    ['invalid salt', (hash: string) => hash.replace(`$${salt.toString('base64url')}$`, '$!!!!!!!!!!!!!!!!!!!!!!$')],
    ['noncanonical salt', (hash: string) => hash.replace(`$${salt.toString('base64url')}$`, `$${salt.toString('base64url').slice(0, -1)}x$`)],
    ['short digest', (hash: string) => hash.slice(0, -1)],
    ['trailing newline', (hash: string) => `${hash}\n`],
    ['extra field', (hash: string) => `${hash}$extra`],
  ])('rejects %s without running scrypt', async (_label, mutate) => {
    vi.mocked(scrypt).mockClear();

    await expect(verifyPassword(password, mutate(referenceHash))).resolves.toBe(false);
    expect(scrypt).not.toHaveBeenCalled();
  });
});
