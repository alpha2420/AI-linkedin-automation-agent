// One OAuthProvider per platform (Strategy). The connect service drives every provider the same
// way: authorizeUrl → (user approves) → exchange(code) → connection drafts to save.

import type { Credentials, PublicConfig } from '../types';
import type { ResolvedApp, PlatformAppId } from '../platformApps';
import type { ConnectErrorCode, OAuthPlatform } from './urls';

/** A connection to save: label shown to the user, encrypted creds, public config. */
export interface ConnectionDraft {
  label: string;
  creds: Credentials;
  config: PublicConfig;
  /** config key that identifies the account on the platform, used to update instead of duplicate. */
  identityKey: string;
}

export interface AuthorizeParams { redirectUri: string; state: string; codeChallenge?: string }
export interface ExchangeParams { code: string; redirectUri: string; codeVerifier?: string }

export interface OAuthProvider {
  platform: OAuthPlatform;
  app: PlatformAppId;
  usesPkce: boolean;
  authorizeUrl(app: ResolvedApp, params: AuthorizeParams): string;
  exchange(app: ResolvedApp, params: ExchangeParams): Promise<ConnectionDraft[]>;
}

/** A failure the user should see as a friendly code on the Platforms tab. */
export class ConnectFlowError extends Error {
  constructor(public readonly code: ConnectErrorCode, message: string) { super(message); }
}

/** Credentials that expire carry `expiresAt` (ISO) inside creds; refreshers renew them. */
export const EXPIRES_AT = 'expiresAt';
