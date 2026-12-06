import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import prisma from '../db';
import { aiRateLimit, limitBodyStrings } from '../services/aiGuards';

const router = Router();

// Get user memory
router.get('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    let memory = await prisma.aIMemory.findUnique({
      where: { userId: req.userId }
    });

    // If no memory settings exist, seed empty/default options
    if (!memory) {
      memory = await prisma.aIMemory.create({
        data: {
          userId: req.userId!,
          companyName: '',
          industry: '',
          jobTitle: '',
          location: '',
          companyDesc: '',
          products: '',
          services: '',
          targetAudience: '',
          website: '',
          brandVoice: '',
          goals: '',
          writingStyle: '',
          preferredCTA: '',
          preferredTone: '',
          avoidTopics: '',
          knowledgeBase: '',
          schedulingLink: ''
        }
      });
    }

    return res.json(memory);
  } catch (error) {
    console.error('Fetch AI memory error:', error);
    return res.status(500).json({ error: 'Internal server error fetching memory' });
  }
});

// Every memory field is injected into AI prompts on every generation, so bound their size.
const MEMORY_FIELD_MAX = 5_000;
export const MEMORY_KNOWLEDGE_BASE_MAX = 100_000;
const MEMORY_LIMITS: Record<string, number> = {
  jobTitle: MEMORY_FIELD_MAX, companyName: MEMORY_FIELD_MAX, industry: MEMORY_FIELD_MAX, location: MEMORY_FIELD_MAX,
  companyDesc: MEMORY_FIELD_MAX, products: MEMORY_FIELD_MAX, services: MEMORY_FIELD_MAX, targetAudience: MEMORY_FIELD_MAX,
  website: MEMORY_FIELD_MAX, brandVoice: MEMORY_FIELD_MAX, goals: MEMORY_FIELD_MAX, writingStyle: MEMORY_FIELD_MAX,
  preferredCTA: MEMORY_FIELD_MAX, preferredTone: MEMORY_FIELD_MAX, avoidTopics: MEMORY_FIELD_MAX, schedulingLink: MEMORY_FIELD_MAX,
  knowledgeBase: MEMORY_KNOWLEDGE_BASE_MAX
};

// Update user memory
router.put('/', authenticateToken, limitBodyStrings(MEMORY_LIMITS), async (req: AuthenticatedRequest, res: Response) => {
  const {
    jobTitle,
    companyName,
    industry,
    location,
    companyDesc,
    products,
    services,
    targetAudience,
    website,
    brandVoice,
    goals,
    writingStyle,
    preferredCTA,
    preferredTone,
    avoidTopics,
    knowledgeBase,
    schedulingLink
  } = req.body;

  try {
    const memory = await prisma.aIMemory.upsert({
      where: { userId: req.userId },
      update: {
        jobTitle,
        companyName,
        industry,
        location,
        companyDesc,
        products,
        services,
        targetAudience,
        website,
        brandVoice,
        goals,
        writingStyle,
        preferredCTA,
        preferredTone,
        avoidTopics,
        knowledgeBase,
        schedulingLink
      },
      create: {
        userId: req.userId!,
        jobTitle,
        companyName,
        industry,
        location,
        companyDesc,
        products,
        services,
        targetAudience,
        website,
        brandVoice,
        goals,
        writingStyle,
        preferredCTA,
        preferredTone,
        avoidTopics,
        knowledgeBase,
        schedulingLink
      }
    });

    return res.json(memory);
  } catch (error) {
    console.error('Update AI memory error:', error);
    return res.status(500).json({ error: 'Internal server error updating memory' });
  }
});

// POST /api/memory/digest — AI reads knowledge base and extracts key facts
router.post('/digest', authenticateToken, limitBodyStrings({ knowledgeBase: MEMORY_KNOWLEDGE_BASE_MAX }), aiRateLimit(), async (req: AuthenticatedRequest, res: Response) => {
  const { knowledgeBase } = req.body;
  if (typeof knowledgeBase !== 'string' || !knowledgeBase.trim()) {
    return res.status(400).json({ error: 'No knowledge base text provided.' });
  }

  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (!GEMINI_API_KEY) {
    // Fallback: extract non-empty lines as facts
    const facts = knowledgeBase.split('\n')
      .map((l: string) => l.replace(/^[-*•]\s*/, '').trim())
      .filter((l: string) => l.length > 15)
      .slice(0, 8);
    return res.json({ facts });
  }

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`;
    const response = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [{
            text: `Read the following knowledge base document about a person. Extract the 6-8 most important, specific facts that would help an AI assistant represent this person authentically on LinkedIn. Return ONLY a JSON array of short fact strings (no explanation, no extra text).\n\nKnowledge Base:\n${knowledgeBase.trim()}\n\nReturn format: ["fact 1", "fact 2", ...]`
          }]
        }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 500 }
      })
    });

    const data: any = await response.json();
    const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
    const jsonMatch = raw.match(/\[[\s\S]*\]/);
    const facts = jsonMatch ? JSON.parse(jsonMatch[0]) : [];
    return res.json({ facts });
  } catch (err) {
    console.error('Digest error:', err instanceof Error ? err.message.replace(/key=[^&\s]+/g, 'key=***') : 'unknown error');
    const facts = knowledgeBase.split('\n')
      .map((l: string) => l.replace(/^[-*•]\s*/, '').trim())
      .filter((l: string) => l.length > 15)
      .slice(0, 8);
    return res.json({ facts });
  }
});

export default router;
