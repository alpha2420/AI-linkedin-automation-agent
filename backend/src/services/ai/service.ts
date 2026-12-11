import prisma from '../../db';
import { callGemini, isGeminiConfigured } from './client';
import {
  buildPostPrompt,
  buildInboxReplyPrompt,
  buildCommentReplyPrompt,
  buildThreadSummaryPrompt,
  buildProspectQualificationPrompt,
  MemoryContext,
  ProspectProfile
} from './prompts';

// Helper to strip null values from memory (since Prisma returns null and prompts expect undefined/null handle)
function cleanMemoryContext(memory: any): MemoryContext {
  if (!memory) return {};
  return Object.fromEntries(
    Object.entries(memory).map(([k, v]) => [k, v === null ? undefined : v])
  ) as MemoryContext;
}

// 1. Generate LinkedIn post
export async function generatePost(
  memory: MemoryContext,
  postType: string,
  topic: string,
  extraInstructions?: string
): Promise<string> {
  const { systemInstruction, prompt } = buildPostPrompt(memory, postType, topic, extraInstructions);

  if (isGeminiConfigured()) {
    try {
      return await callGemini(systemInstruction, prompt);
    } catch (e) {
      console.warn('[AI Service] Gemini API call failed. Falling back to mock generator.', e);
    }
  }

  return generateMockPost(memory, postType, topic);
}

// 2. Suggest message reply
export async function suggestInboxReply(
  memory: MemoryContext,
  senderName: string,
  conversationText: string,
  priorContext?: { summary?: string | null; qualificationStatus?: string | null }
): Promise<{ category: string; replyText: string; meetingIntentDetected: boolean }> {
  const { systemInstruction, prompt } = buildInboxReplyPrompt(memory, senderName, conversationText, priorContext);

  if (isGeminiConfigured()) {
    try {
      const response = await callGemini(systemInstruction, prompt);
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0].trim());
        if (parsed.category && parsed.replyText) {
          return { ...parsed, meetingIntentDetected: !!parsed.meetingIntentDetected };
        }
      }
    } catch (e) {
      console.warn('[AI Service] Gemini reply helper failed. Falling back to mock.', e);
    }
  }

  return generateMockInboxReply(memory, senderName, conversationText);
}

// 3. Suggest comment reply with lead assessment
export async function suggestCommentReply(
  memory: MemoryContext,
  commenterName: string,
  commentText: string
): Promise<{
  sentiment: string;
  replyText: string;
  isHighValue: boolean;
  company?: string | null;
  role?: string | null;
  explanation?: string | null;
}> {
  const { systemInstruction, prompt } = buildCommentReplyPrompt(memory, commenterName, commentText);

  if (isGeminiConfigured()) {
    try {
      const response = await callGemini(systemInstruction, prompt);
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0].trim());
        if (parsed.sentiment && parsed.replyText) {
          return {
            sentiment: parsed.sentiment,
            replyText: parsed.replyText,
            isHighValue: !!parsed.isHighValue,
            company: parsed.company || null,
            role: parsed.role || null,
            explanation: parsed.explanation || null
          };
        }
      }
    } catch (e) {
      console.warn('[AI Service] Gemini comment helper failed. Falling back to mock.', e);
    }
  }

  return generateMockCommentReply(memory, commenterName, commentText);
}

// 4. Summarize message thread and qualify lead
export async function generateThreadSummaryAndRecommendation(
  memory: MemoryContext,
  senderName: string,
  conversationText: string
): Promise<{
  summary: string;
  qualificationStatus: string;
  followUpAction: string;
  company?: string | null;
  industry?: string | null;
}> {
  const { systemInstruction, prompt } = buildThreadSummaryPrompt(memory, senderName, conversationText);

  if (isGeminiConfigured()) {
    try {
      const response = await callGemini(systemInstruction, prompt);
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0].trim());
        if (parsed.summary && parsed.qualificationStatus && parsed.followUpAction) {
          return {
            summary: parsed.summary,
            qualificationStatus: parsed.qualificationStatus,
            followUpAction: parsed.followUpAction,
            company: parsed.company || null,
            industry: parsed.industry || null
          };
        }
      }
    } catch (e) {
      console.warn('[AI Service] Gemini summary helper failed. Falling back to mock.', e);
    }
  }

  const isHighValue = conversationText.toLowerCase().includes('price') ||
                      conversationText.toLowerCase().includes('demo') ||
                      conversationText.toLowerCase().includes('buy');

  return {
    summary: `${senderName} is discussing interest in the products and startup capabilities.`,
    qualificationStatus: isHighValue ? 'Qualified' : 'Potential',
    followUpAction: `Offer to schedule a quick 10-minute demo session next Tuesday.`,
    company: 'Target Company',
    industry: 'Software & Technology'
  };
}

// 5. Qualify a scraped LinkedIn profile as a lead worth connecting with
export async function qualifyProspect(
  memory: MemoryContext,
  profile: ProspectProfile
): Promise<{ isGoodLead: boolean; reason: string; suggestedConnectMessage: string }> {
  const { systemInstruction, prompt } = buildProspectQualificationPrompt(memory, profile);

  if (isGeminiConfigured()) {
    try {
      const response = await callGemini(systemInstruction, prompt);
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0].trim());
        if (typeof parsed.isGoodLead === 'boolean' && parsed.reason && parsed.suggestedConnectMessage) {
          return {
            isGoodLead: parsed.isGoodLead,
            reason: parsed.reason,
            suggestedConnectMessage: parsed.suggestedConnectMessage
          };
        }
      }
    } catch (e) {
      console.warn('[AI Service] Gemini prospect qualification failed. Falling back to mock.', e);
    }
  }

  return generateMockProspectQualification(memory, profile);
}

// ==========================================
// MOCK GENERATOR FALLBACKS
// ==========================================

function generateMockPost(memory: MemoryContext, postType: string, topic: string): string {
  const company = memory.companyName || 'Go4Database';
  const cta = memory.preferredCTA || 'Book a Demo';

  const hook = `Struggling to connect with the right decision makers at ${topic || 'your target accounts'}? Here's what we learned at ${company} this week.`;
  
  const points = [
    `1. Quality over Quantity: Mass outreach is dead. Personalizing your approach by targeting precise personas yields a 4x higher response rate.`,
    `2. Context-Driven Messaging: Don't just say 'hi'. Reference a recent post, shared connection, or industry event to bridge the gap.`,
    `3. The Power of Clean Data: 22% of B2B contact info decays annually. Running campaigns on stale datasets wastes your team's time and hurts domain authority.`
  ];

  const callToAction = `Want to accelerate your pipeline? Let us handle the data. ${cta} at our website.`;

  if (postType === 'Carousel') {
    return `[Slide 1: The Secret to High-Converting Outreach]
Did you know that 80% of outreach campaigns fail due to poor targeting? Let's fix that.

[Slide 2: Step 1 - Define the ICP]
Before writing a single message, map out who actually buys. Who experiences the pain?

[Slide 3: Step 2 - Use Fresh Databases]
At ${company}, we ensure decision-maker datasets are accurate and verified.

[Slide 4: Action Step]
Stop spraying and praying. Ready to scale? ${callToAction}`;
  }

  if (postType === 'Storytelling') {
    return `Two years ago, we sent 1,000 cold emails.
The result? 0 responses and a blacklisted domain.

It was a painful lesson. We realized we were treating relationships like simple numbers.

We changed our entire strategy:
• Cleaned our lead data completely
• Focused only on key decision makers
• Crafted highly relevant, tailored messages

Fast forward to today: our conversion rate has tripled. 

The takeaway? Take the time to build a solid data foundation before you click 'Send'. 

What’s your outreach strategy looking like this quarter? Let's discuss.`;
  }

  return `${hook}\n\n${points.join('\n\n')}\n\n${callToAction}`;
}

function generateMockInboxReply(memory: MemoryContext, senderName: string, conversationText: string) {
  let category = 'Networking';
  let replyText = '';

  const lowerText = conversationText.toLowerCase();
  if (lowerText.includes('price') || lowerText.includes('buy') || lowerText.includes('demo') || lowerText.includes('cost') || lowerText.includes('product')) {
    category = 'Sales';
    replyText = `Hi ${senderName}, thanks for reaching out! I'd be happy to share details about what we do at ${memory.companyName || 'Go4Database'}. Would you be open to a quick 10-minute call next week to discuss? You can book a slot here: ${memory.preferredCTA || 'Book a Demo'}.`;
  } else if (lowerText.includes('job') || lowerText.includes('career') || lowerText.includes('hiring') || lowerText.includes('resume')) {
    category = 'Job Opportunity';
    replyText = `Hi ${senderName}, thanks for getting in touch. I appreciate your interest in ${memory.companyName || 'Go4Database'}. We are always on the lookout for talented folks. Let me share this with our recruiting team, and I'll get back to you if there's a strong fit!`;
  } else if (lowerText.includes('collab') || lowerText.includes('partnership') || lowerText.includes('connect')) {
    category = 'Networking';
    replyText = `Hi ${senderName}, great to connect with you! I always love expanding my network with other professionals in the industry. Let's definitely keep in touch here.`;
  } else if (lowerText.includes('crypto') || lowerText.includes('seo service') || lowerText.includes('backlink') || lowerText.includes('cheap leads')) {
    category = 'Spam';
    replyText = `Hi ${senderName}, thanks for reaching out, but we aren't currently looking for these services. Best of luck!`;
  } else {
    replyText = `Hi ${senderName}, thanks for messaging. That sounds interesting! Let's schedule a brief time to sync up. Let me know what days work best for you.`;
  }

  const meetingIntentDetected = /\b(meet|meeting|call|hop on a|schedule a|jump on a|chat live|talk live)\b/.test(lowerText);
  if (meetingIntentDetected && memory.schedulingLink && memory.schedulingLink.trim()) {
    replyText += ` Here's my scheduling link if it's easier: ${memory.schedulingLink.trim()}`;
  }

  return { category, replyText, meetingIntentDetected };
}

function generateMockCommentReply(memory: MemoryContext, commenterName: string, commentText: string) {
  let sentiment = 'Positive';
  let replyText = '';
  let isHighValue = false;
  let explanation = 'Shows polite engagement.';

  const lowerComment = commentText.toLowerCase();
  if (lowerComment.includes('?') || lowerComment.includes('how') || lowerComment.includes('why')) {
    sentiment = 'Question';
    replyText = `Thanks for asking, ${commenterName}! In our experience, starting with clean targeting parameters solves about 90% of outreach conversion issues. Let me know if you want to swap details!`;
    if (lowerComment.includes('pricing') || lowerComment.includes('demo') || lowerComment.includes('product')) {
      isHighValue = true;
      explanation = 'Asks direct questions about product or demo scheduling.';
    }
  } else if (lowerComment.includes('disagree') || lowerComment.includes('wrong') || lowerComment.includes('spam')) {
    sentiment = 'Negative';
    replyText = `Appreciate the perspective, ${commenterName}. There are definitely multiple angles to look at this, and we believe custom personalization is key.`;
  } else if (lowerComment.includes('great') || lowerComment.includes('awesome') || lowerComment.includes('agree') || lowerComment.includes('love')) {
    sentiment = 'Positive';
    replyText = `Thanks ${commenterName}, spot on! Appreciate you taking the time to share your feedback.`;
    if (lowerComment.includes('need this') || lowerComment.includes('interested')) {
      isHighValue = true;
      explanation = 'Expresses direct interest in the topic/solution.';
    }
  } else {
    sentiment = 'Neutral';
    replyText = `Thanks for sharing your thoughts, ${commenterName}! Very interesting point.`;
  }

  return {
    sentiment,
    replyText,
    isHighValue,
    company: 'Lead Company',
    role: 'Decision Maker',
    explanation
  };
}

function generateMockProspectQualification(memory: MemoryContext, profile: ProspectProfile) {
  const haystack = `${profile.headline || ''} ${profile.currentTitle || ''} ${profile.currentCompany || ''} ${profile.aboutText || ''}`.toLowerCase();
  const icpTerms = `${memory.targetAudience || ''} ${memory.industry || ''}`
    .toLowerCase()
    .split(/[,\s]+/)
    .filter((t) => t.length > 3);

  const hasSignal = icpTerms.length > 0 && icpTerms.some((term) => haystack.includes(term));
  const hasAnyProfileData = haystack.trim().length > 0;
  const isGoodLead = hasSignal || (!icpTerms.length && hasAnyProfileData);

  return {
    isGoodLead,
    reason: hasSignal
      ? `Profile mentions terms matching the configured target audience/industry.`
      : hasAnyProfileData
        ? `No clear overlap with the configured target audience found in the scraped profile.`
        : `Not enough profile data was scraped to make a confident judgment.`,
    suggestedConnectMessage: `Hi ${profile.name.split(' ')[0]}, saw ${profile.sourceContext || 'your engagement with my post'} — would love to connect!`
  };
}
