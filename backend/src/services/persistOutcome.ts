/**
 * Shared retry wrapper for the "the real LinkedIn action already succeeded, now record that
 * fact in the DB" write that follows every send/connect/reply action in this codebase.
 *
 * Confirmed bug pattern this exists to close: a real send (connection invite, message reply,
 * comment reply, prospect connect) succeeds on LinkedIn, but the follow-up Prisma write that
 * records the new status fails — most realistically from transient SQLite lock contention
 * (this file's callers, the queue worker, the campaign runner, and the autopilot sweep can all
 * be writing to the same SQLite file around the same moment). When that write's failure was
 * previously indistinguishable from "the send itself failed," callers re-threw it, which got
 * the record mismarked FAILED — and FAILED was not blocked by the resend guards in
 * routes/automation.ts, so a human (or an autopilot sweep re-querying for APPROVED rows) could
 * trigger a second real send to the same person.
 *
 * persistWithRetry re-attempts the write a few times (riding out the transient-lock case, the
 * realistic trigger), and on total exhaustion logs one loud, greppable line instead of staying
 * silent or getting swallowed, then rethrows so the caller can decide how to degrade — see each
 * call site for why none of them should re-throw further into whatever would mark the record
 * FAILED after a real send already happened.
 */
export async function persistWithRetry<T>(
  fn: () => Promise<T>,
  opts: { attempts?: number; backoffMs?: number; context: string }
): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const baseBackoffMs = opts.backoffMs ?? 200;
  const { context } = opts;

  let lastError: any;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      if (attempt < attempts) {
        const jitter = Math.random() * 100;
        const delay = baseBackoffMs + jitter;
        console.warn(
          `[persistWithRetry] Attempt ${attempt}/${attempts} failed (${context}): ${err?.message || err}. Retrying in ~${Math.round(delay)}ms...`
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  // Exhausted every attempt. Never swallow this silently — a human needs to know the real
  // action happened but the DB doesn't reflect it yet, so they can fix the record by hand
  // instead of it drifting out of sync forever with no trail pointing at it.
  console.error(
    `[RECONCILIATION NEEDED] ${context} — DB write failed after ${attempts} attempts. Last error: ${lastError?.message || lastError}`
  );
  throw lastError;
}
