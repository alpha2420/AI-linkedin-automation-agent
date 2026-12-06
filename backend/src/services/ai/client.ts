import dotenv from 'dotenv';
dotenv.config();

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Output-token ceilings. Short generations (replies, comments, connection notes, command
// parsing, single posts) never need more than a few thousand tokens, so the default is 8192 —
// a far smaller worst-case bill per call than the model maximum. Bulk extraction (the PDF
// importer turning a long document into 20+ posts of JSON) legitimately needs the maximum:
// callers can ask for it explicitly with { maxOutputTokens: LONG_OUTPUT_MAX_TOKENS }, and a
// prompt longer than LONG_PROMPT_CHARS (only reachable through bulk extraction — user-facing
// endpoints cap their inputs well below it) gets it automatically so the PDF importer keeps
// working until its call site passes the option explicitly.
export const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
export const LONG_OUTPUT_MAX_TOKENS = 65536;
const LONG_PROMPT_CHARS = 30_000;

export interface CallGeminiOptions {
  maxOutputTokens?: number;
}

export function resolveMaxOutputTokens(prompt: string, options?: CallGeminiOptions): number {
  const requested = options?.maxOutputTokens;
  if (typeof requested === 'number' && Number.isFinite(requested) && requested > 0) {
    return Math.min(Math.floor(requested), LONG_OUTPUT_MAX_TOKENS);
  }
  return prompt.length > LONG_PROMPT_CHARS ? LONG_OUTPUT_MAX_TOKENS : DEFAULT_MAX_OUTPUT_TOKENS;
}

export async function callGemini(systemInstruction: string, prompt: string, options?: CallGeminiOptions): Promise<string> {
  if (!GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  // Model priority order — this has broken twice before (2026-08-12: gemini-1.5-flash-latest
  // retired; 2026-08-14: gemini-2.0-flash AND gemini-2.5-pro both retired) because every prior
  // fallback list mixed in pinned version-specific model names, which Google keeps individually
  // retiring over time. Confirmed live against this key (2026-08-14): every pinned name tried
  // (gemini-2.5-flash, gemini-2.5-flash-lite) 404s as "no longer available to new users", while
  // both Google-maintained "-latest" aliases respond successfully — an alias can't go stale the
  // same way a specific version can, since Google repoints it to whatever's current. Sticking to
  // aliases only this time, specifically to stop this exact bug from recurring a third time.
  const models = [
    'gemini-flash-latest',
    'gemini-flash-lite-latest'
  ];

  let lastError: any = null;
  const maxOutputTokens = resolveMaxOutputTokens(prompt, options);

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
    
    try {
      console.log(`[AI Client] Attempting generation with model: ${model}`);

      // 90 s per model — large PDF prompts (up to 60,000 chars) sent to Gemini can
      // legitimately take 45-80 s. 30 s was too tight and caused fallback models to abort
      // before getting a response, surfacing as "This operation was aborted".
      // 2 models × 90 s = 180 s max, exactly the frontend's 3-minute (180 s) budget —
      // acceptable since the first model (gemini-flash-latest) almost always responds
      // within 60 s in practice, leaving the second model's 90 s as genuine headroom.
      const modelController = new AbortController();
      const modelTimeout = setTimeout(() => modelController.abort(), 90_000);

      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          signal: modelController.signal,
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `${systemInstruction}\n\nUser Request: ${prompt}`
                  }
                ]
              }
            ],
            generationConfig: {
              temperature: 0.7,
              // 8192 was truncating JSON mid-string when PDFs had many long posts
              // (confirmed in production logs: last entry cut off at "#FounderStory #Client"),
              // so bulk extraction gets 65536 — see resolveMaxOutputTokens above.
              maxOutputTokens,
            }
          })
        });
      } catch (fetchErr: any) {
        // Convert the browser/Node AbortError into a readable message so callers
        // don't surface the raw "This operation was aborted" to the user.
        if (fetchErr?.name === 'AbortError') {
          throw new Error(`Gemini model ${model} timed out after 90 s`);
        }
        throw fetchErr;
      } finally {
        clearTimeout(modelTimeout);
      }

      if (!response.ok) {
        const errorText = (await response.text()).slice(0, 500);
        throw new Error(`Gemini API Error (${response.status}): ${errorText}`);
      }

      const data = (await response.json()) as any;
      const generatedText = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!generatedText) {
        throw new Error('Invalid response structure from Gemini API');
      }

      console.log(`[AI Client] Generation successful with model: ${model}`);
      return generatedText.trim();
    } catch (error: any) {
      console.warn(`[AI Client] Model ${model} failed:`, error.message);
      lastError = error;
    }
  }

  throw lastError || new Error('All Gemini models failed to generate content');
}

export function isGeminiConfigured(): boolean {
  return !!GEMINI_API_KEY;
}
