import { logOutreachEvent } from './logger';

/**
 * Structured evidence record for a single execution step.
 * Every field corresponds to a pre-condition check, action, or post-condition check
 * so that reading the Timeline entry alone is sufficient to diagnose exactly what
 * failed and why — without needing to correlate multiple separate log events.
 */
export interface StepResult {
  stepNumber: number;
  stepName: string;
  /** true = step's post-condition was verified; false = step failed */
  passed: boolean;
  /** true = step intentionally not executed (e.g. no-note path skipping ADD_NOTE) */
  skipped: boolean;
  skipReason?: string;
  /** Whether a DOM evaluate() call succeeded (false → dom_eval_failed) */
  domCaptured: boolean;
  /** True when page.evaluate() itself timed out or threw */
  domEvalFailed: boolean;
  /** Browser URL at the time this step ran */
  currentUrl: string;
  /** Human-readable description of the DOM element we expected */
  expectedElement?: string;
  /** Was the expected element present in the DOM? */
  elementFound?: boolean;
  /** Was it in the viewport and not hidden? */
  elementVisible?: boolean;
  /** Was it interactive (not disabled, not opacity:0)? */
  elementEnabled?: boolean;
  /** Did we actually fire the click/type/navigate? */
  actionExecuted?: boolean;
  /** Short label describing the DOM state observed after the action */
  postActionState?: string;
  /** Error message if passed=false */
  error?: string;
  timestamp: string;
  /** Arbitrary step-specific key/value pairs appended to the log line */
  details?: Record<string, any>;
}

export interface StepContext {
  userId: string;
  campaignId: string;
  prospectId: string;
  prospectName: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal formatter
// ─────────────────────────────────────────────────────────────────────────────

function formatStepLine(result: StepResult): string {
  const numStr = String(result.stepNumber).padStart(2, '0');
  const status = result.skipped ? 'SKIP' : result.passed ? 'PASS' : 'FAIL';
  const extras: string[] = [];

  if (result.skipped && result.skipReason) {
    extras.push(`reason="${result.skipReason}"`);
  } else {
    if (result.domCaptured !== undefined) extras.push(`DOM_CAPTURED=${result.domCaptured}`);
    if (result.domEvalFailed)            extras.push(`DOM_EVAL_FAILED=true`);
    if (result.expectedElement)          extras.push(`EXPECTED_ELEMENT="${result.expectedElement}"`);
    if (result.elementFound    !== undefined) extras.push(`ELEMENT_FOUND=${result.elementFound}`);
    if (result.elementVisible  !== undefined) extras.push(`ELEMENT_VISIBLE=${result.elementVisible}`);
    if (result.elementEnabled  !== undefined) extras.push(`ELEMENT_ENABLED=${result.elementEnabled}`);
    if (result.actionExecuted  !== undefined) extras.push(`ACTION_EXECUTED=${result.actionExecuted}`);
    if (result.postActionState) extras.push(`POST_STATE=${result.postActionState}`);
    if (result.currentUrl)      extras.push(`URL="${result.currentUrl}"`);
  }

  if (result.error) extras.push(`error="${result.error}"`);

  if (result.details) {
    for (const [k, v] of Object.entries(result.details)) {
      if (v !== null && v !== undefined) {
        extras.push(`${k}=${typeof v === 'string' ? JSON.stringify(v) : v}`);
      }
    }
  }

  return `[${numStr}] ${result.stepName}  ${status}${extras.length ? '  ' + extras.join('  ') : ''}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Emit one EXEC_STEP outreach event for a completed step.
 * Swallows logging errors so a log failure never aborts an ongoing campaign action.
 */
export async function logStep(ctx: StepContext, result: StepResult): Promise<void> {
  await logOutreachEvent(
    ctx.userId, ctx.campaignId, ctx.prospectId,
    'EXEC_STEP',
    formatStepLine(result)
  ).catch(() => {});
}

/**
 * Emit a single EXEC_SUMMARY event when the prospect run finishes.
 * Contains the full numbered step list and the final outcome in one Timeline entry.
 */
export async function logFinalSummary(
  ctx: StepContext,
  steps: StepResult[],
  finalStatus: 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'BLOCKED',
  failureReason?: string
): Promise<void> {
  if (steps.length === 0) return;
  const lines = steps.map(formatStepLine);
  const failedStep = steps.find(s => !s.passed && !s.skipped);
  const parts = [
    `PROSPECT: ${ctx.prospectName}`,
    ...lines,
    `FINAL_STATUS=${finalStatus}`,
    ...(failedStep
      ? [`FAILURE_STEP=[${String(failedStep.stepNumber).padStart(2, '0')}] ${failedStep.stepName}`]
      : []),
    ...(failureReason ? [`FAILURE_REASON=${failureReason}`] : []),
  ];
  await logOutreachEvent(
    ctx.userId, ctx.campaignId, ctx.prospectId,
    'EXEC_SUMMARY',
    parts.join('\n')
  ).catch(() => {});
}

/**
 * Safely retrieve the browser page's current URL without throwing.
 */
export function safeGetUrl(page: any): string {
  try { return page?.url() ?? ''; } catch { return ''; }
}

/**
 * Construct a StepResult with sensible defaults; caller overrides only what it knows.
 */
export function makeStepResult(
  stepNumber: number,
  stepName: string,
  overrides: Partial<Omit<StepResult, 'stepNumber' | 'stepName' | 'timestamp'>> = {}
): StepResult {
  return {
    stepNumber,
    stepName,
    passed: false,
    skipped: false,
    domCaptured: false,
    domEvalFailed: false,
    currentUrl: '',
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

/**
 * Construct a SKIPPED StepResult (counts as passed — not a failure).
 * Use for steps that are intentionally not executed on a given code path
 * (e.g. ADD_NOTE when no message is configured, or all steps after an instant send).
 */
export function createSkipResult(
  stepNumber: number,
  stepName: string,
  reason: string
): StepResult {
  return makeStepResult(stepNumber, stepName, {
    skipped: true,
    passed: true,
    skipReason: reason,
    domCaptured: false,
  });
}
