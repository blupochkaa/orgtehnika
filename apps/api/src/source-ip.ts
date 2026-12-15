import { isIP } from 'node:net';
import { BadRequestException } from '@nestjs/common';

function normalizeIp(address: string): string | undefined {
  const family = isIP(address);
  if (family === 4) {
    return address;
  }
  if (family !== 6 || address.includes('%')) {
    return undefined;
  }
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!mapped) {
    return canonical;
  }
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

function invalidSource(): BadRequestException {
  return new BadRequestException({
    code: 'VALIDATION_ERROR',
    message: 'Не удалось определить адрес источника запроса.',
  });
}

export function getSourceIp(
  remoteAddress: string | undefined,
  forwardedFor: string | undefined,
  trustedProxies: readonly string[],
): string {
  const trusted = new Set<string>();
  for (const proxy of trustedProxies) {
    const normalized = normalizeIp(proxy);
    if (!normalized) {
      throw new Error('Invalid trusted proxy configuration');
    }
    trusted.add(normalized);
  }

  const remote = remoteAddress ? normalizeIp(remoteAddress) : undefined;
  if (!remote) {
    throw invalidSource();
  }
  if (!trusted.has(remote)) {
    return remote;
  }
  if (!forwardedFor) {
    throw invalidSource();
  }

  const chain = forwardedFor.split(',').map((address) => normalizeIp(address.trim()));
  if (chain.some((address) => !address)) {
    throw invalidSource();
  }
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const address = chain[i];
    if (address && !trusted.has(address)) {
      return address;
    }
  }
  throw invalidSource();
}
