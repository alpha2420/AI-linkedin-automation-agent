export type CampaignState =
  | 'DRAFT'
  | 'VALIDATING'
  | 'READY'
  | 'RUNNING'
  | 'PAUSED'
  | 'WAITING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type ProspectState =
  | 'PENDING'
  | 'PROCESSING'
  | 'CONNECTED'
  | 'INVITED'
  | 'ACCEPTED'
  | 'IGNORED'
  | 'FAILED'
  | 'SKIPPED'
  | 'BLOCKED'
  | 'REVIEW_REQUIRED';

const VALID_CAMPAIGN_TRANSITIONS: Record<CampaignState, CampaignState[]> = {
  DRAFT: ['VALIDATING', 'CANCELLED'],
  VALIDATING: ['READY', 'FAILED', 'CANCELLED'],
  READY: ['RUNNING', 'CANCELLED'],
  RUNNING: ['PAUSED', 'WAITING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  PAUSED: ['RUNNING', 'CANCELLED'],
  WAITING: ['RUNNING', 'PAUSED', 'CANCELLED'],
  COMPLETED: [],
  FAILED: ['READY', 'CANCELLED'],
  CANCELLED: []
};

const VALID_PROSPECT_TRANSITIONS: Record<ProspectState, ProspectState[]> = {
  PENDING: ['PROCESSING', 'SKIPPED'],
  PROCESSING: ['CONNECTED', 'INVITED', 'FAILED', 'SKIPPED', 'BLOCKED', 'REVIEW_REQUIRED'],
  CONNECTED: [],
  INVITED: ['ACCEPTED', 'IGNORED', 'FAILED'],
  ACCEPTED: [],
  IGNORED: [],
  FAILED: ['PENDING'],
  SKIPPED: [],
  BLOCKED: ['PENDING'],
  REVIEW_REQUIRED: ['PENDING', 'INVITED', 'ACCEPTED']
};

/**
 * Validate campaign state transition
 */
export function isValidCampaignTransition(from: CampaignState, to: CampaignState): boolean {
  if (from === to) return true;
  const allowed = VALID_CAMPAIGN_TRANSITIONS[from];
  return allowed ? allowed.includes(to) : false;
}

/**
 * Validate prospect state transition
 */
export function isValidProspectTransition(from: ProspectState, to: ProspectState): boolean {
  if (from === to) return true;
  const allowed = VALID_PROSPECT_TRANSITIONS[from];
  return allowed ? allowed.includes(to) : false;
}

/**
 * Enforce campaign transition, throwing if invalid
 */
export function validateCampaignTransition(from: CampaignState, to: CampaignState) {
  if (!isValidCampaignTransition(from, to)) {
    throw new Error(`Invalid Campaign transition from ${from} to ${to}`);
  }
}

/**
 * Enforce prospect transition, throwing if invalid
 */
export function validateProspectTransition(from: ProspectState, to: ProspectState) {
  if (!isValidProspectTransition(from, to)) {
    throw new Error(`Invalid Prospect transition from ${from} to ${to}`);
  }
}
