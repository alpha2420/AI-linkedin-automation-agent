// AI calls for the engagement autopilot: post relevance, outbound comment, re-engagement fit and
// message. Every output is parsed defensively and screened before anyone can act on it. There is
// deliberately no mock fallback: without AI the autopilot does nothing.

import { callGemini } from './client';
import type { MemoryContext } from './prompts';
import {
  buildOutboundCommentPrompt, buildReengageFitPrompt, buildReengageMessagePrompt, buildRelevancePrompt,
  type PersonForAi, type PostForScoring,
} from './engagementPrompts';
import { guardAutoReply } from '../linkedin/outreachSafety';
import type { Relevance } from '../engagement/rules';

export type AiCall = (system: string, prompt: string) => Promise<string>;
const defaultCall: AiCall = (s, p) => callGemini(s, p, { maxOutputTokens: 4096 });

export const RELEVANCE_BATCH_SIZE = 10;

/** First JSON object in a model response (handles ```json fences and chatter around it). */
export function extractJson(response: string): any | null {
  const text = String(response || '').replace(/```(?:json)?/gi, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

function clampScore(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
}

/** Scores posts in batches of ≤10. Posts the model skipped or garbled get score 0 ("not scored"). */
export async function scorePostRelevance(
  memory: MemoryContext,
  competitors: string[],
  posts: PostForScoring[],
  opts: { call?: AiCall; maxCalls?: number } = {},
): Promise<Map<string, Relevance>> {
  const call = opts.call ?? defaultCall;
  const out = new Map<string, Relevance>();
  const maxCalls = opts.maxCalls ?? 4;
  for (let i = 0, calls = 0; i < posts.length && calls < maxCalls; i += RELEVANCE_BATCH_SIZE, calls++) {
    const batch = posts.slice(i, i + RELEVANCE_BATCH_SIZE);
    const { systemInstruction, prompt } = buildRelevancePrompt(memory, competitors, batch);
    let parsed: any = null;
    try { parsed = extractJson(await call(systemInstruction, prompt)); } catch (e: any) { console.warn('[EngagementAI] scoring failed:', e?.message); }
    const results: any[] = Array.isArray(parsed?.results) ? parsed.results : Array.isArray(parsed) ? parsed : [];
    const ids = new Set(batch.map((p) => p.id));
    for (const r of results) {
      const id = String(r?.id ?? '');
      if (!ids.has(id) || out.has(id)) continue;
      out.set(id, {
        score: clampScore(r.score),
        reason: String(r.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
        topicMatch: r.topicMatch && r.topicMatch !== 'null' ? String(r.topicMatch).slice(0, 80) : null,
        isCompetitor: r.isCompetitor === true,
        avoidTopicHit: r.avoidTopicHit === true,
        worthComment: r.worthComment === true,
      });
    }
  }
  return out;
}

const PITCH_PATTERNS = [/\bbook a (call|demo|meeting)\b/i, /\bdm me\b/i, /\bcheck out\b/i, /\bsign up\b/i, /\bfree trial\b/i, /\bour (product|platform|tool|service)s?\b/i, /\bvisit (our|my)\b/i];
const HASHTAG = /(^|\s)#[\p{L}\d_]+/u;
const MENTION = /(^|\s)@[\p{L}\d_]+/u;

/** Why a drafted comment may not be posted (empty = ok). */
export function commentProblems(comment: string, memory: MemoryContext): string[] {
  const guard = guardAutoReply(comment, { schedulingLink: null, knowledgeBase: memory.knowledgeBase ?? null, maxLength: 600 });
  const reasons = [...guard.reasons];
  if (PITCH_PATTERNS.some((p) => p.test(comment))) reasons.push('pitch');
  if (HASHTAG.test(comment)) reasons.push('hashtag');
  if (MENTION.test(comment)) reasons.push('mention');
  return reasons;
}

/** Why a drafted re-engagement message may not be sent (empty = ok). */
export function messageProblems(message: string, memory: MemoryContext): string[] {
  return guardAutoReply(message, { schedulingLink: memory.schedulingLink ?? null, knowledgeBase: memory.knowledgeBase ?? null, maxLength: 600 }).reasons;
}

async function draftWithOneRetry(
  build: (problem?: string) => { systemInstruction: string; prompt: string },
  field: 'comment' | 'message',
  check: (text: string) => string[],
  call: AiCall,
): Promise<{ text: string | null; problems: string[] }> {
  let problems: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const { systemInstruction, prompt } = build(attempt ? problems.join(', ') : undefined);
    let text = '';
    try { text = String(extractJson(await call(systemInstruction, prompt))?.[field] ?? '').trim(); } catch (e: any) { problems = ['ai_error']; continue; }
    problems = text ? check(text) : ['empty_reply'];
    if (!problems.length) return { text, problems };
  }
  return { text: null, problems };
}

/** Drafts a comment; regenerates once if it fails the checks; null text = "draft failed checks". */
export async function writeOutboundComment(memory: MemoryContext, post: { authorName: string; authorHeadline: string | null; text: string }, opts: { call?: AiCall } = {}) {
  return draftWithOneRetry((p) => buildOutboundCommentPrompt(memory, post, p), 'comment', (t) => commentProblems(t, memory), opts.call ?? defaultCall);
}

export async function assessReengagementFit(memory: MemoryContext, person: PersonForAi, conversation: string, lastActivity: string | null, opts: { call?: AiCall } = {}) {
  const { systemInstruction, prompt } = buildReengageFitPrompt(memory, person, conversation, lastActivity);
  const parsed = extractJson(await (opts.call ?? defaultCall)(systemInstruction, prompt));
  if (!parsed || typeof parsed.fit !== 'boolean') return null;
  return {
    fit: parsed.fit,
    score: clampScore(parsed.score),
    reason: String(parsed.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
    declined: parsed.declined === true,
  };
}

export async function writeReengagementMessage(memory: MemoryContext, person: PersonForAi, conversation: string, lastActivity: string | null, opts: { call?: AiCall } = {}) {
  return draftWithOneRetry((p) => buildReengageMessagePrompt(memory, person, conversation, lastActivity, p), 'message', (t) => messageProblems(t, memory), opts.call ?? defaultCall);
}
