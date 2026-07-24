// Mirrors the verified backend response/request shapes from
// backend/src/routes/{auth,memory,inbox,comment,connections,generator}.ts.
// These are read-only client-side types — no backend code is imported or modified.

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  aiMemory: AIMemory | null;
  linkedinAccessToken?: string | null;
  linkedinConnected?: boolean;
  linkedinSandbox?: boolean;
}

export interface LoginResponse {
  token: string;
  user: AuthUser;
}

export interface AIMemory {
  id?: string;
  userId?: string;
  jobTitle: string;
  companyName: string;
  industry: string;
  location: string;
  companyDesc: string;
  products: string;
  services: string;
  targetAudience: string;
  website: string;
  brandVoice: string;
  goals: string;
  writingStyle: string;
  preferredCTA: string;
  preferredTone: string;
  avoidTopics: string;
  knowledgeBase: string;
  updatedAt?: string;
}

export interface SuggestedReply {
  id: string;
  userId: string;
  linkedinUrl?: string | null;
  senderName: string;
  conversationText: string;
  replyCategory: string;
  suggestedText: string;
  status: string;
  createdAt: string;
  conversationStatus: string;
  qualificationStatus: string;
  summary?: string | null;
  followUpAction?: string | null;
  company?: string | null;
  industry?: string | null;
}

export interface CommentSuggestion {
  id: string;
  userId: string;
  postUrl?: string | null;
  commenterName: string;
  commentText: string;
  sentiment: string;
  suggestedReply: string;
  status: string;
  createdAt: string;
  isHighValue: boolean;
  company?: string | null;
  role?: string | null;
  explanation?: string | null;
}

export interface ConnectionRequest {
  id: string;
  userId: string;
  name: string;
  title?: string | null;
  company?: string | null;
  message: string;
  status: string;
  createdAt: string;
  linkedinUrl?: string | null;
  lastVerifiedAt?: string | null;
  acceptedAt?: string | null;
}

export interface PostGenerateResult {
  content: string;
  imageUrl: string;
}

export interface ApiErrorBody {
  error: string;
}

/** Every background API call resolves to this shape — never throws across the
 *  chrome.runtime message boundary, so content scripts never need try/catch
 *  gymnastics on every call. */
export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };
