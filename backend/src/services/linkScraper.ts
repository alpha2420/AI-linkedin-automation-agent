import * as cheerio from 'cheerio';
import { safeFetch } from './urlSafety';

export interface ScrapeResult {
  title: string;
  description: string;
  textContent: string;
  url: string;
}

/**
 * Fetches HTML from a URL and extracts readable text, headers, and descriptions
 */
export async function scrapeUrl(url: string): Promise<ScrapeResult> {
  let cleanUrl = url.trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    cleanUrl = 'https://' + cleanUrl;
  }

  try {
    // safeFetch (not the raw fetch()) resolves the host and rejects private/internal/
    // cloud-metadata addresses — including on every redirect hop — before making any request.
    // Without it, this was a straightforward SSRF: any authenticated user could make this
    // server fetch arbitrary internal network resources via the AI post generator's
    // "topic looks like a URL" path.
    const { response, finalUrl } = await safeFetch(cleanUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5'
      }
    });
    cleanUrl = finalUrl;

    if (!response.ok) {
      throw new Error(`HTTP Error ${response.status}: ${response.statusText}`);
    }

    const html = await response.text();
    const $ = cheerio.load(html);

    // Remove noisy tags
    $('script, style, iframe, noscript, footer, nav, header, aside, svg, .sidebar, .footer, .header').remove();

    const pageTitle = $('title').text().trim() || $('h1').first().text().trim() || 'Scraped Article';
    const description = $('meta[name="description"]').attr('content')?.trim() || 
                        $('meta[property="og:description"]').attr('content')?.trim() || '';

    // Collect headers and paragraph texts
    const textPieces: string[] = [];
    $('h1, h2, h3, p').each((_, el) => {
      const text = $(el).text().trim();
      if (text.length > 20) {
        textPieces.push(text);
      }
    });

    const textContent = textPieces.join('\n\n');

    return {
      title: pageTitle,
      description,
      textContent: textContent.slice(0, 15000), // Limit payload size
      url: cleanUrl
    };
  } catch (err: any) {
    console.error(`[Scraper] Failed to scrape ${url}:`, err.message);
    throw new Error(`Failed to retrieve page content from ${url}. Make sure the URL is public and valid.`);
  }
}
