// "About you" (AI memory) form: field definitions and pure helpers.

export type ProfileKey =
  | 'jobTitle' | 'companyName' | 'industry' | 'location' | 'website' | 'companyDesc' | 'products' | 'services'
  | 'targetAudience' | 'preferredTone' | 'brandVoice' | 'writingStyle' | 'goals' | 'preferredCTA' | 'schedulingLink'
  | 'avoidTopics' | 'knowledgeBase';

export type Profile = Record<ProfileKey, string>;

export interface ProfileField {
  key: ProfileKey;
  label: string;
  placeholder: string;
  hint?: string;
  rows?: number;
  /** Counted in the "how well does the AI know you" meter. */
  core?: boolean;
  wide?: boolean;
}

export interface ProfileSection { id: string; title: string; description: string; fields: ProfileField[] }

export const FIELD_MAX = 5_000;
export const KNOWLEDGE_MAX = 100_000;

export const PROFILE_SECTIONS: ProfileSection[] = [
  {
    id: 'you', title: 'You and your business', description: 'Used in every invite, reply and post so the AI speaks as you.',
    fields: [
      { key: 'jobTitle', label: 'Your job title', placeholder: 'Founder & CEO', core: true },
      { key: 'companyName', label: 'Company', placeholder: 'Go4Database', core: true },
      { key: 'industry', label: 'Industry', placeholder: 'B2B data services', core: true },
      { key: 'location', label: 'Location', placeholder: 'Mumbai, India' },
      { key: 'website', label: 'Website', placeholder: 'https://example.com', wide: true },
      { key: 'companyDesc', label: 'What your company does', placeholder: 'One or two sentences a customer would understand.', rows: 3, wide: true, core: true },
      { key: 'products', label: 'Products', placeholder: 'Email verification, B2B contact lists' },
      { key: 'services', label: 'Services', placeholder: 'Data cleaning, list building' },
    ],
  },
  {
    id: 'audience', title: 'Who you want to reach', description: 'Helps the AI judge leads and choose what to say.',
    fields: [
      { key: 'targetAudience', label: 'Ideal customer', placeholder: 'Sales and marketing heads at mid-size Indian companies', rows: 2, wide: true, core: true },
      { key: 'goals', label: 'What you want from LinkedIn', placeholder: 'Book demo calls, build trust, get referrals', wide: true, core: true },
      { key: 'preferredCTA', label: 'Main call to action', placeholder: 'Book a free 15-minute call', core: true },
      { key: 'schedulingLink', label: 'Meeting link', placeholder: 'https://calendly.com/you/intro', hint: 'Added to a reply when someone asks to meet.' },
    ],
  },
  {
    id: 'voice', title: 'How you sound', description: 'The style for posts, notes and replies.',
    fields: [
      { key: 'preferredTone', label: 'Tone', placeholder: 'Friendly, helpful, never pushy', core: true },
      { key: 'brandVoice', label: 'Brand voice', placeholder: 'A practical expert who explains simply' },
      { key: 'writingStyle', label: 'Writing style', placeholder: 'Short sentences. Plain words. One idea per paragraph.', rows: 2, wide: true },
      { key: 'avoidTopics', label: 'Never mention', placeholder: 'Politics, competitor names, exact pricing', wide: true },
    ],
  },
];

export const ALL_KEYS: ProfileKey[] = [...PROFILE_SECTIONS.flatMap((s) => s.fields.map((f) => f.key)), 'knowledgeBase'];

export function toProfile(memory: Partial<Record<string, unknown>> | null | undefined): Profile {
  const out = {} as Profile;
  for (const k of ALL_KEYS) {
    const v = memory?.[k];
    out[k] = typeof v === 'string' ? v : '';
  }
  return out;
}

export function changedKeys(a: Profile, b: Profile): ProfileKey[] {
  return ALL_KEYS.filter((k) => a[k] !== b[k]);
}

/** Share (0–100) of the core fields filled in, plus the knowledge base as one more item. */
export function completeness(p: Profile): { percent: number; missing: ProfileField[] } {
  const core = PROFILE_SECTIONS.flatMap((s) => s.fields.filter((f) => f.core));
  const missing = core.filter((f) => !p[f.key].trim());
  const filled = core.length - missing.length + (p.knowledgeBase.trim() ? 1 : 0);
  return { percent: Math.round((filled / (core.length + 1)) * 100), missing };
}

/** First problem that would make the server reject the save, or null. */
export function profileError(p: Profile): string | null {
  for (const s of PROFILE_SECTIONS) {
    for (const f of s.fields) if (p[f.key].length > FIELD_MAX) return `${f.label} is too long (max ${FIELD_MAX.toLocaleString()} characters).`;
  }
  if (p.knowledgeBase.length > KNOWLEDGE_MAX) return `Background notes are too long (max ${KNOWLEDGE_MAX.toLocaleString()} characters).`;
  return null;
}

/** "example.com" → "https://example.com" for the two link fields; everything else is trimmed. */
export function cleanProfile(p: Profile): Profile {
  const out = { ...p };
  for (const k of ALL_KEYS) if (k !== 'knowledgeBase') out[k] = out[k].trim();
  for (const k of ['website', 'schedulingLink'] as const) {
    if (out[k] && !/^https?:\/\//i.test(out[k])) out[k] = `https://${out[k]}`;
  }
  return out;
}
