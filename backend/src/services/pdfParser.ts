const { PDFParse } = require('pdf-parse');
import { callGemini } from './ai/client';
import prisma from '../db';

export interface DraftPost {
  title: string;
  content: string;
  imageUrl: string | null;
  /** 'image' for regular image posts, 'document' for LinkedIn carousel PDF posts. */
  mediaType: 'image' | 'document' | null;
  scheduledTime: Date;
  source: 'deterministic' | 'ai';
}

// Matches a line that is only a "Day N" / "Post N" marker, optionally followed by ':' or '-'
const DAY_MARKER_RE = /^\s*(?:day|post)\s*(\d+)\s*[:\-]?\s*$/im;

/** Deterministically split raw PDF text into posts using "Day N" / "Post N" markers, if present. */
function splitByDayMarkers(rawText: string): Array<{ title: string; content: string }> | null {
  const lines = rawText.split(/\r?\n/);
  const markerIndices: Array<{ line: number; label: string }> = [];

  lines.forEach((line, i) => {
    const m = line.match(DAY_MARKER_RE);
    if (m) {
      const isDay = /day/i.test(line);
      markerIndices.push({ line: i, label: `${isDay ? 'Day' : 'Post'} ${m[1]}` });
    }
  });

  if (markerIndices.length < 2) return null;

  const posts: Array<{ title: string; content: string }> = [];
  for (let i = 0; i < markerIndices.length; i++) {
    const start = markerIndices[i].line + 1;
    const end = i + 1 < markerIndices.length ? markerIndices[i + 1].line : lines.length;
    const content = lines.slice(start, end).join('\n').trim();
    if (content) {
      posts.push({ title: markerIndices[i].label, content });
    }
  }

  return posts.length >= 2 ? posts : null;
}

/** Falls back to Gemini-based extraction for PDFs without detectable Day/Post markers. */
async function extractPostsViaAI(rawText: string): Promise<Array<{ title: string; content: string }>> {
  const prompt = `
  You are an expert content manager. Analyze the following text extracted from a PDF document and extract/generate a list of distinct, ready-to-publish LinkedIn posts.

  Text from PDF:
  """
  ${rawText.slice(0, 60000)}
  """

  Guidelines:
  1. Identify separate posts or partition the content into standalone thought-leadership pieces, technical tips, or stories suitable for LinkedIn.
  2. For each post, generate a short catchy Title and the full Post Content.
  3. Return ONLY a valid JSON array of objects with the keys "title" and "content". Do not include markdown code block formatting, backticks, or other commentary.

  Example Response:
  [
    {"title": "Catchy Title 1", "content": "Full body text of post 1..."},
    {"title": "Catchy Title 2", "content": "Full body text of post 2..."}
  ]
  `;

  const aiResponse = await callGemini(
    "You are a structured content extractor that returns raw JSON arrays.",
    prompt
  );

  // Gemini frequently wraps its JSON in markdown fences or adds preamble/postamble text.
  // Strategy: try three progressively more permissive extraction approaches before giving up.
  let posts: Array<{ title: string; content: string }> | null = null;

  // 1. Direct parse — works when Gemini obeys the prompt and returns bare JSON.
  try {
    posts = JSON.parse(aiResponse.trim());
  } catch { /* fall through */ }

  // 2. Strip any markdown code fence (```json ... ``` or ``` ... ```) then parse.
  if (!posts) {
    try {
      const stripped = aiResponse
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```\s*$/, '')
        .trim();
      posts = JSON.parse(stripped);
    } catch { /* fall through */ }
  }

  // 3. Find the first [...] block anywhere in the response and parse just that.
  //    Handles cases where Gemini adds an explanation before or after the array.
  if (!posts) {
    try {
      const match = aiResponse.match(/\[[\s\S]*\]/);
      if (match) {
        posts = JSON.parse(match[0]);
      }
    } catch { /* fall through */ }
  }

  if (!posts) {
    console.error('[PDF Parser] Failed to parse AI JSON response:', aiResponse);
    throw new Error('AI failed to structure the PDF content into valid JSON posts.');
  }

  if (!Array.isArray(posts) || posts.length === 0) {
    throw new Error('No posts could be extracted from the PDF.');
  }

  return posts;
}


export interface ExtractedPosts {
  posts: Array<{ title: string; content: string }>;
  source: DraftPost['source'];
}

/**
 * Extracts individual LinkedIn posts from a PDF (deterministically via "Day N"/"Post N"
 * markers when present, otherwise via Gemini) — text extraction and splitting only, no
 * scheduling or images. Split out from the old extractPdfDraft specifically so the caller
 * can learn the real post count BEFORE deciding how many uploaded images to actually save to
 * disk, instead of writing every image up front and leaving the extras (whenever more images
 * are uploaded than there turn out to be posts) permanently orphaned on disk.
 */
export async function extractPostsFromPdf(pdfBuffer: Buffer): Promise<ExtractedPosts> {
  // 1. Extract text from PDF
  let rawText = '';
  try {
    const parser = new PDFParse({ data: pdfBuffer });
    try {
      const textResult = await parser.getText();
      rawText = textResult.text || '';
    } finally {
      // Always run, even if getText() throws — otherwise a failed parse leaks the parser.
      if (typeof parser.destroy === 'function') {
        await parser.destroy();
      }
    }
  } catch (err: any) {
    console.error('[PDF Parser] Parsing failed:', err.message);
    throw new Error('Failed to parse PDF binary content. Make sure it is a valid PDF document.');
  }

  if (!rawText || !rawText.trim()) {
    throw new Error('The PDF document appears to be empty or contains no extractable text.');
  }

  // 2. Split into posts: deterministic Day/Post markers first, AI extraction as fallback
  const deterministic = splitByDayMarkers(rawText);
  const posts = deterministic || await extractPostsViaAI(rawText);
  const source: DraftPost['source'] = deterministic ? 'deterministic' : 'ai';

  return { posts, source };
}

/** Computes each post's schedule + media attachment (one post per day starting at startDateTime),
 * given already-extracted posts and an already-length-matched mediaItems array. */
export function buildDraftPosts(
  extracted: ExtractedPosts,
  mediaItems: Array<{ url: string; mediaType: 'image' | 'document' }> | string[] | undefined,
  startDateTime: Date
): DraftPost[] {
  return extracted.posts.map((post, i) => {
    const scheduledTime = new Date(startDateTime);
    scheduledTime.setDate(startDateTime.getDate() + i);

    // Support both the new { url, mediaType } shape and the old string[] shape
    // (old shape used by any callers that haven't been updated yet).
    const mediaItem = mediaItems && mediaItems[i]
      ? (typeof mediaItems[i] === 'string'
          ? { url: mediaItems[i] as string, mediaType: 'image' as const }
          : mediaItems[i] as { url: string; mediaType: 'image' | 'document' })
      : null;

    return {
      title: post.title || `PDF Post ${i + 1}`,
      content: post.content,
      imageUrl: mediaItem ? mediaItem.url : null,
      mediaType: mediaItem ? mediaItem.mediaType : null,
      scheduledTime,
      source: extracted.source
    };
  });
}

/** Bulk-creates already-decided (possibly user-edited) draft posts as SCHEDULED posts. */
export async function commitScheduledPosts(
  userId: string,
  posts: Array<{ title: string; content: string; imageUrl?: string | null; scheduledTime: Date | string }>,
  linkedInAccountId?: string,
  options: { status?: string; reviewStatus?: string } = {}
): Promise<number> {
  for (const post of posts) {
    await prisma.scheduledPost.create({
      data: {
        userId,
        linkedInAccountId: linkedInAccountId || null,
        title: post.title,
        content: post.content,
        imageUrl: post.imageUrl || null,
        scheduledTime: new Date(post.scheduledTime),
        status: options.status || 'SCHEDULED',
        reviewStatus: options.reviewStatus || 'APPROVED'
      }
    });
  }

  return posts.length;
}
