export interface ErrorClassification {
  isTimeout: boolean;
  isDisconnect: boolean;
  errorCode: 'TIMEOUT' | 'NETWORK_ERROR' | 'UI_INTERACTION_ERROR';
}

/**
 * Categorize exceptions to apply safe backoffs and error logs. Only genuine connectivity
 * failures are labeled NETWORK_ERROR — everything else (a disabled/missing button, a
 * selector that couldn't be matched, recovery running out of attempts) is a UI interaction
 * failure, not a network one, and was previously mislabeled as NETWORK_ERROR by default.
 */
export function classifyError(error: any): ErrorClassification {
  const message = error?.message || '';
  const isTimeout = message.includes('timeout') || message.includes('Timeout');
  const isDisconnect = message.includes('DISCONNECTED') || message.includes('ERR_INTERNET');

  let errorCode: ErrorClassification['errorCode'] = 'UI_INTERACTION_ERROR';
  if (isTimeout) errorCode = 'TIMEOUT';
  else if (isDisconnect) errorCode = 'NETWORK_ERROR';

  return { isTimeout, isDisconnect, errorCode };
}

export function getRetryDelay(isTimeout: boolean): number {
  // Same +/-20% jitter pattern already used for the between-prospect delay in
  // campaignRunner.ts — this delay previously fired at the exact same interval every time,
  // unlike that one, which is an unnecessarily detectable timing pattern to leave in a stack
  // whose whole purpose elsewhere is to look human.
  const base = isTimeout ? 8000 : 20000;
  return Math.round(base * (0.8 + Math.random() * 0.4));
}
