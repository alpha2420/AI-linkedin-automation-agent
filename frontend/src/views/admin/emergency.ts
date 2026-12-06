export const EMERGENCY_CONFIRM_WORD = 'STOP';
export const EMERGENCY_REASON_MIN = 3;

export interface EmergencyValidation { ready: boolean; reasonError: string; confirmError: string }

/** The emergency stop needs a written reason and the exact word STOP (case-sensitive). */
export function validateEmergencyStop(reason: string, typed: string): EmergencyValidation {
  const reasonError = reason.trim().length >= EMERGENCY_REASON_MIN ? '' : 'Write a short reason for the audit log.';
  const confirmError = typed.trim() === EMERGENCY_CONFIRM_WORD ? '' : `Type ${EMERGENCY_CONFIRM_WORD} in capital letters to confirm.`;
  return { ready: !reasonError && !confirmError, reasonError, confirmError };
}
