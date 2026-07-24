import { Router, Response } from 'express';
import { authenticateToken, AuthenticatedRequest } from './auth';
import { generatePost } from '../services/ai/service';
import { scrapeUrl } from '../services/linkScraper';
import { callGemini } from '../services/ai/client';
import prisma from '../db';

const router = Router();

// Wikipedia / Web Search Endpoint
router.get('/search', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { query } = req.query;
  if (!query) {
    return res.status(400).json({ error: 'Query parameter is required' });
  }

  try {
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query as string)}&utf8=&format=json&origin=*`;
    const response = await fetch(searchUrl);
    
    if (!response.ok) {
      throw new Error(`Wikipedia API error: ${response.status}`);
    }

    const data = await response.json();
    const results = (data.query?.search || []).map((item: any) => ({
      title: item.title,
      snippet: item.snippet.replace(/<\/?[^>]+(>|$)/g, ""), // strip HTML tags
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(item.title)}`
    }));

    return res.json(results);
  } catch (error: any) {
    console.error('Search error:', error);
    return res.status(500).json({ error: error.message || 'Failed to search web articles' });
  }
});

// Generate LinkedIn Post
router.post('/generate', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { postType, topic, extraInstructions } = req.body;

  if (!postType || !topic) {
    return res.status(400).json({ error: 'postType and topic are required' });
  }

  try {
    const memory = await prisma.aIMemory.findUnique({
      where: { userId: req.userId }
    }) || {};

    let generationTopic = topic;
    let scrapeDetails = '';

    // Check if the topic is a web link
    const isUrl = /^https?:\/\/[^\s$.?#].[^\s]*$/i.test(topic.trim()) || 
                  /^[a-zA-Z0-9-]+\.[a-zA-Z0-9-]{2,}\/[^\s]*$/i.test(topic.trim());

    if (isUrl) {
      console.log(`[Generator] URL detected. Scraping content from: ${topic}`);
      try {
        const scrapeResult = await scrapeUrl(topic);
        generationTopic = `web article "${scrapeResult.title}" (URL: ${scrapeResult.url})`;
        scrapeDetails = `
        Below is the scraped content from the article:
        Title: ${scrapeResult.title}
        Description: ${scrapeResult.description}
        Content:
        ${scrapeResult.textContent.slice(0, 10000)}
        `;
      } catch (err: any) {
        console.warn(`[Generator] Scraping failed, fallback to raw URL string:`, err.message);
      }
    }

    // Combine topic and scraped details
    const fullTopicContext = scrapeDetails 
      ? `${generationTopic}\n\nAdditional Context:\n${scrapeDetails}`
      : generationTopic;

    // Generate content
    const content = await generatePost(memory, postType, fullTopicContext, extraInstructions);

    // Generate AI Image Prompt via Gemini
    console.log('[Generator] Generating AI visual image prompt...');
    const imagePromptText = await callGemini(
      "You are a visual design assistant. Generate a single detailed prompt for an AI image generator.",
      `Write a highly specific, professional prompt in English to generate a social media graphic or photograph representing the following LinkedIn post content.
      
      Post:
      """
      ${content.slice(0, 1000)}
      """
      
      The prompt should describe a single scene, background elements, professional objects, color schemes, and specify a modern vector graphic or high-quality business flat illustration style. Do not include any labels, text inside the image, backticks, or intro/outro. Output the raw prompt text only.`
    );

    const cleanPrompt = imagePromptText.trim().replace(/['"“”]/g, '').slice(0, 180);
    const imageUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(cleanPrompt)}?width=1024&height=1024&nologo=true`;

    // Log action
    await prisma.analyticsLog.create({
      data: {
        userId: req.userId!,
        actionType: 'post_generated',
        details: JSON.stringify({ postType, topic, hasUrl: isUrl })
      }
    });

    return res.json({ content, imageUrl });
  } catch (error: any) {
    console.error('Post generation error:', error);
    return res.status(500).json({ error: error.message || 'Failed to generate post' });
  }
});

export default router;
