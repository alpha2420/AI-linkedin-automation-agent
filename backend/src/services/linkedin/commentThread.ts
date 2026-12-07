// Find one specific comment on a LinkedIn post and open ITS reply box, so a reply is threaded
// under the person's comment instead of being posted as a new top-level comment on the post.
// If the comment can't be found, nothing is typed or posted.

export interface CommentCandidate { author: string; text: string }

/** Lowercase letters/digits only, single spaces. */
export function normalizeForMatch(s: string): string {
  return (s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function nameMatches(author: string, name: string): boolean {
  const a = normalizeForMatch(author);
  const n = normalizeForMatch(name);
  if (!a || !n) return false;
  if (a === n || a.startsWith(`${n} `)) return true; // "asha rao" vs "asha rao 2nd ..."
  const want = n.split(' ');
  const have = new Set(a.split(' '));
  return want.length >= 2 && want.every((t) => have.has(t));
}

function textMatches(candidate: string, wanted: string): boolean {
  const c = normalizeForMatch(candidate);
  const w = normalizeForMatch(wanted);
  if (!c || !w) return false;
  const probe = w.slice(0, 60);
  // LinkedIn truncates long comments ("…see more"), so compare whichever side is shorter.
  return c.includes(probe) || w.includes(c.slice(0, 60));
}

/**
 * Index of the comment to reply to, or -1. The author must match. If several comments are by
 * the same person, the text must match too; a single comment by that person is accepted even
 * when the text can't be compared (e.g. it was edited).
 */
export function pickComment(candidates: CommentCandidate[], name: string, text: string): number {
  const byName = candidates.map((c, i) => ({ c, i })).filter(({ c }) => nameMatches(c.author, name));
  if (!byName.length) return -1;
  const both = byName.filter(({ c }) => textMatches(c.text, text));
  if (both.length) return both[0].i;
  return byName.length === 1 ? byName[0].i : -1;
}

const MARK = 'data-ai-target-comment';
export const REPLY_EDITOR_SELECTOR = '[data-ai-reply-editor="1"]';
export const REPLY_SUBMIT_SELECTOR = '[data-ai-reply-submit="1"]';

/** Reads every comment currently rendered on the post page. */
async function readComments(page: any): Promise<CommentCandidate[]> {
  return page.evaluate((mark: string) => {
    document.querySelectorAll(`[${mark}]`).forEach((el) => el.removeAttribute(mark));
    const items = Array.from(document.querySelectorAll('article.comments-comment-entity, article.comments-comment-item, article[data-id^="urn:li:comment"]')) as HTMLElement[];
    return items.map((el, i) => {
      el.setAttribute(mark, String(i));
      const author = el.querySelector('.comments-comment-meta__description-title, .comments-post-meta__name-text, [class*="comment-meta__description-title"], [class*="post-meta__name"]');
      const body = el.querySelector('.comments-comment-item__main-content, .comments-comment-entity__content, [class*="comment-item__main-content"], .update-components-text');
      return { author: (author?.textContent || '').trim(), text: (body?.textContent || '').trim() };
    });
  }, MARK);
}

async function loadMoreComments(page: any): Promise<boolean> {
  return page.evaluate(() => {
    const btn = (Array.from(document.querySelectorAll('button')) as HTMLElement[]).find((b) => {
      const t = (b.textContent || '').trim().toLowerCase();
      return b.className.includes('load-more-comments') || t === 'load more comments' || t.startsWith('load more comments') || t === 'show more comments';
    });
    if (!btn) return false;
    btn.scrollIntoView({ block: 'center' });
    btn.click();
    return true;
  });
}

/**
 * Opens the reply box under the matching comment and marks its editor and submit button.
 * Returns false (having typed nothing) when the comment isn't on the page.
 */
export async function openReplyBox(page: any, commenterName: string, commentText: string, wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<boolean> {
  let index = -1;
  for (let round = 0; round < 6; round++) {
    index = pickComment(await readComments(page), commenterName, commentText);
    if (index >= 0) break;
    if (!(await loadMoreComments(page))) break;
    await wait(1500 + Math.random() * 800);
  }
  if (index < 0) return false;

  const clicked = await page.evaluate((mark: string, idx: number) => {
    const article = document.querySelector(`[${mark}="${idx}"]`) as HTMLElement | null;
    if (!article) return false;
    article.scrollIntoView({ block: 'center' });
    // The reply button must belong to THIS comment, not to a nested reply inside it.
    const own = (Array.from(article.querySelectorAll('button')) as HTMLElement[]).filter((b) => b.closest('article') === article);
    const reply = own.find((b) => {
      const t = (b.textContent || '').trim().toLowerCase();
      const label = (b.getAttribute('aria-label') || '').toLowerCase();
      return t === 'reply' || label.startsWith('reply') || b.className.includes('reply-action');
    });
    if (!reply) return false;
    reply.click();
    return true;
  }, MARK, index);
  if (!clicked) return false;

  // The reply editor opens inside (or right after) the comment.
  for (let i = 0; i < 20; i++) {
    await wait(250);
    const ready = await page.evaluate((mark: string, idx: number) => {
      const article = document.querySelector(`[${mark}="${idx}"]`) as HTMLElement | null;
      if (!article) return false;
      const scope = article.parentElement || article;
      const editors = Array.from(scope.querySelectorAll('[contenteditable="true"]')) as HTMLElement[];
      const editor = editors.find((e) => article.contains(e)) || editors[0];
      if (!editor) return false;
      document.querySelectorAll('[data-ai-reply-editor],[data-ai-reply-submit]').forEach((el) => {
        el.removeAttribute('data-ai-reply-editor');
        el.removeAttribute('data-ai-reply-submit');
      });
      editor.setAttribute('data-ai-reply-editor', '1');
      return true;
    }, MARK, index);
    if (ready) return true;
  }
  return false;
}

/** Marks the submit button of the box holding the reply editor; false if none is found. */
export async function markReplySubmit(page: any): Promise<boolean> {
  return page.evaluate(() => {
    const editor = document.querySelector('[data-ai-reply-editor="1"]');
    if (!editor) return false;
    // Walk up from the editor to the nearest container that has a submit button. The comment's
    // own "Reply" link (the one that opened this box) lives in its social bar: never that one.
    let box: Element | null = editor.parentElement;
    for (let depth = 0; box && depth < 8; depth++, box = box.parentElement) {
      const btn = (Array.from(box.querySelectorAll('button')) as HTMLElement[]).find((b) => {
        if (b.hasAttribute('disabled') || b.getAttribute('aria-disabled') === 'true') return false;
        const cls = b.className || '';
        if (cls.includes('reply-action') || cls.includes('social-bar') || b.closest('[class*="social-bar"]')) return false;
        const t = (b.textContent || '').trim();
        return cls.includes('submit-button') || t === 'Reply' || t === 'Post' || t === 'Comment';
      });
      if (btn) {
        btn.setAttribute('data-ai-reply-submit', '1');
        return true;
      }
    }
    return false;
  });
}
