// OAuth `state` for platform connect flows, and PKCE helpers.
// The state is a short-lived JWT this server signs for one user + one provider. For PKCE (X),
// the code verifier rides inside the state ENCRYPTED (secretBox), so the flow stays stateless
// (no Redis/DB row) while the verifier is never visible in the URL.

import { createHash, randomBytes } from 'crypto';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '../../../routes/auth';
import { decryptSecret, encryptSecret } from '../../secretBox';

const PURPOSE = 'platform_connect_state';
const TYPE = 'oauth_state';
const STATE_TTL = '10m';

function audience(provider: string): string {
  return `platform-connect:${provider}`;
}

export interface ConnectState { userId: string; provider: string; verifier?: string }

export function signConnectState(state: ConnectState): string {
  const nonce = randomBytes(12).toString('base64url');
  const payload: Record<string, string> = { userId: state.userId, purpose: PURPOSE, typ: TYPE, n: nonce };
  if (state.verifier) payload.v = encryptSecret(state.verifier, `pkce:${nonce}`);
  return jwt.sign(payload, JWT_SECRET, { algorithm: 'HS256', expiresIn: STATE_TTL, audience: audience(state.provider) });
}

export class StateError extends Error {}

/** Verifies a state minted for `provider`; throws StateError when invalid, expired or for another provider. */
export function verifyConnectState(token: string, provider: string): ConnectState {
  let decoded: any;
  try {
    decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'], audience: audience(provider) });
  } catch {
    throw new StateError('The connection link expired or is invalid. Start again from the Platforms tab.');
  }
  if (decoded?.purpose !== PURPOSE || decoded?.typ !== TYPE || typeof decoded.userId !== 'string' || !decoded.userId) {
    throw new StateError('This link was not issued for connecting a platform.');
  }
  let verifier: string | undefined;
  if (typeof decoded.v === 'string') {
    const plain = decryptSecret(decoded.v, `pkce:${decoded.n}`);
    if (!plain) throw new StateError('The connection link could not be read. Start again from the Platforms tab.');
    verifier = plain;
  }
  return { userId: decoded.userId, provider, ...(verifier ? { verifier } : {}) };
}

/** RFC 7636 code verifier: 43–128 chars from the unreserved set. */
export function createCodeVerifier(): string {
  return randomBytes(48).toString('base64url'); // 64 chars
}

export function codeChallengeS256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}
