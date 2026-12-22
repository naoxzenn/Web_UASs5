import { randomBytes } from 'node:crypto';

export function toSlug(input: string, withRandomSuffix = true): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  if (!withRandomSuffix) {
    return base || 'item';
  }

  const suffix = randomBytes(3).toString('hex');
  return `${base || 'item'}-${suffix}`;
}
