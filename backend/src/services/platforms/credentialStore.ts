// Reading saved connection credentials (kept separate so connections.ts and the OAuth token
// refresher can both use it without importing each other).

import { decryptSecret } from '../secretBox';
import type { Credentials } from './types';

/** Decrypted credentials for publishing. Throws when JWT_SECRET changed since saving. */
export function readCredentials(row: { id: string; secret: string }): Credentials {
  const plain = decryptSecret(row.secret, row.id);
  if (plain === null) throw new Error('Saved credentials can no longer be read (the server key changed). Reconnect this platform.');
  return JSON.parse(plain);
}
