// "Has this person already written to us?" — checked before every campaign follow-up, so a
// canned "thanks for connecting" message is never sent to someone who already replied.

import { nameTokens } from './outreachSafety';

export interface ConversationSnapshot {
  /** One entry per message LinkedIn rendered: true when it is styled as the other person's. */
  otherFlags: boolean[];
  /** Sender names shown on message groups in the thread. */
  senderNames: string[];
}

/** True when every name token of `expected` appears in `candidate` ("Asha Rao" ⊂ "Asha Rao 2nd"). */
export function sameFullName(candidate: string | null | undefined, expected: string | null | undefined): boolean {
  const want = nameTokens(expected);
  if (want.length < 2) return false; // a first name alone is too weak to act on
  const have = new Set(nameTokens(candidate));
  return want.every((t) => have.has(t));
}

/** The person wrote at least one message in this conversation. */
export function partnerHasWritten(snapshot: ConversationSnapshot, partnerName: string): boolean {
  if (snapshot.otherFlags.some(Boolean)) return true;
  return snapshot.senderNames.some((n) => sameFullName(n, partnerName));
}

/** Reads the open conversation (an element handle for the thread or overlay bubble). */
export async function readConversation(root: any): Promise<ConversationSnapshot> {
  return root.evaluate((r: HTMLElement) => {
    const items = Array.from(r.querySelectorAll('.msg-s-event-listitem')) as HTMLElement[];
    const names = Array.from(r.querySelectorAll('.msg-s-message-group__name, .msg-s-message-group__profile-link, .msg-s-event-listitem__name'))
      .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    return {
      otherFlags: items.map((el) => el.classList.contains('msg-s-event-listitem--other') || el.className.includes('--other')),
      senderNames: names,
    };
  });
}
