import { createHash } from 'node:crypto'

/**
 * Truncated SHA-256 (hex) of an identifier; the clear value is never emitted.
 * Without a salt, well-known ids (e.g. e-mail addresses) can be found by brute force:
 * pass a secret `salt` when that matters.
 */
export function hashId(id: string, salt = '', length = 16): string {
  return createHash('sha256').update(salt + String(id), 'utf8').digest('hex').slice(0, length)
}
