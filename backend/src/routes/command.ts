import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import prisma from '../db';
import { callGemini } from '../services/ai/client';
import { generatePost } from '../services/ai/service';
import { toggleAutopilot, toggleAutoPost } from '../services/autopilot';
import { aiRateLimit, limitBodyStrings } from '../services/aiGuards';

const router = Router();

export const COMMAND_MAX_LENGTH = 4_000;

router.post('/', authenticateToken, limitBodyStrings({ command: COMMAND_MAX_LENGTH }), aiRateLimit(), async (req: AuthenticatedRequest, res: Response) => {
  const { command } = req.body;

  if (typeof command !== 'string' || !command.trim()) {
    return res.status(400).json({ error: 'Command text is required' });
  }

  try {
    // 1. Fetch memory context of user
    const memory = await prisma.aIMemory.findUnique({
      where: { userId: req.userId }
    }) || {};

    // 2. Query Gemini to parse action intent
    const systemInstruction = `You are a command parser assistant for a LinkedIn AI Co-Pilot app.
Analyze the user's command and classify it into one of these intents:
- GENERATE_POST (user wants to generate/write a post on a topic, e.g. "write a post about X")
- TOGGLE_AUTOPILOT (user wants to enable/disable autonomous co-pilot loop, e.g. "turn on autonomous replies", "stop autopilot")
- TOGGLE_AUTOPOST (user wants to enable/disable auto-posting to LinkedIn, e.g. "enable auto-posting", "disable posting")
- CHAT (user is just chatting or asking a question, e.g. "how does this work?", "hello"). If the user asks to search for or find leads/prospects, respond with a CHAT message explaining that lead sourcing isn't built yet and they should upload a CSV of leads under Connections instead — do not invent any names or profiles.

Return a raw JSON block matching this typescript definition:
{
  "intent": "GENERATE_POST" | "TOGGLE_AUTOPILOT" | "TOGGLE_AUTOPOST" | "CHAT",
  "parameters": {
    "topic": string (only for GENERATE_POST),
    "postType": "Thought Leadership" | "Storytelling" | "Product Launch" | "Carousel" | "Technical" (only for GENERATE_POST, default to "Thought Leadership" if unspecified),
    "extraInstructions": string (optional details for post),
    "enabled": boolean (only for TOGGLE_AUTOPILOT and TOGGLE_AUTOPOST),
    "intervalHours": number (optional interval for TOGGLE_AUTOPOST),
    "chatResponse": string (only for CHAT - answer their question about the app or greet them nicely based on memory if available)
  }
}

Do not include markdown tags like \`\`\`json. Return only raw json.`;

    const response = await callGemini(systemInstruction, command);

    // Parse JSON
    let parsed: any;
    try {
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      const cleanJson = jsonMatch ? jsonMatch[0].trim() : response.trim();
      parsed = JSON.parse(cleanJson);
    } catch (e) {
      // Fallback if parsing fails
      return res.json({
        type: 'chat',
        message: `I couldn't process that command format. Here is my chat response: "${response}"`
      });
    }

    const { intent, parameters } = parsed;

    // 3. Execute action
    if (intent === 'GENERATE_POST') {
      const { topic, postType = 'Thought Leadership', extraInstructions = '' } = parameters;
      if (!topic) {
        return res.json({ type: 'error', message: 'Command parsed as GENERATE_POST, but no topic was identified.' });
      }

      // Generate post
      const content = await generatePost(memory, postType, topic, extraInstructions);

      // Save as scheduled post draft
      const post = await prisma.scheduledPost.create({
        data: {
          userId: req.userId!,
          title: topic.slice(0, 30) || 'AI Command Draft',
          content,
          scheduledTime: new Date(Date.now() + 24 * 60 * 60 * 1000), // Default 24h later
          status: 'DRAFT'
        }
      });

      // Log action
      await prisma.analyticsLog.create({
        data: {
          userId: req.userId!,
          actionType: 'post_generated',
          details: JSON.stringify({ postType, topic, command })
        }
      });

      return res.json({
        type: 'post_created',
        message: `Successfully drafted a **${postType}** post about **"${topic}"**. It has been added to your draft list.`,
        data: post
      });
    }

    if (intent === 'TOGGLE_AUTOPILOT') {
      const { enabled } = parameters;
      if (typeof enabled !== 'boolean') {
        return res.json({ type: 'error', message: "I understood you want to toggle Co-Pilot, but couldn't tell if you meant on or off — try \"turn on autopilot\" or \"turn off autopilot\"." });
      }
      await toggleAutopilot(enabled, req.userId!);
      return res.json({
        type: 'autopilot_toggled',
        message: `Autonomous Co-Pilot loop has been turned **${enabled ? 'ON' : 'OFF'}**.`
      });
    }

    if (intent === 'TOGGLE_AUTOPOST') {
      const { enabled, intervalHours = 8 } = parameters;
      if (typeof enabled !== 'boolean') {
        return res.json({ type: 'error', message: "I understood you want to toggle LinkedIn auto-posting, but couldn't tell if you meant on or off — try \"turn on auto-posting\" or \"turn off auto-posting\"." });
      }
      await toggleAutoPost(enabled, intervalHours, req.userId!);
      return res.json({
        type: 'autopost_toggled',
        message: `LinkedIn Auto-Posting has been turned **${enabled ? 'ON' : 'OFF'}** (set to every ${intervalHours} hours).`
      });
    }

    // Default chat
    return res.json({
      type: 'chat',
      message: parameters?.chatResponse || 'I am ready to help. Please tell me to write posts or toggle autonomous mode.'
    });

  } catch (error: any) {
    console.error('Command Center error:', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Failed to process command' });
  }
});

export default router;
