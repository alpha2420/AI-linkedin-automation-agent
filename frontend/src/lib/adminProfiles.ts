export function parseProfiles(text: string) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length > 1000) throw new Error('Import up to 1,000 profiles at a time.');
  return lines.map((line, index) => {
    const [rawUrl, firstName = '', lastName = ''] = line.split(',').map(part => part.trim());
    let url: URL;
    try { url = new URL(rawUrl); } catch { throw new Error(`Line ${index + 1} needs a complete LinkedIn profile URL.`); }
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !['linkedin.com', 'www.linkedin.com'].includes(url.hostname.toLowerCase()) || !/^\/in\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
      throw new Error(`Line ${index + 1} is not a LinkedIn person profile URL.`);
    }
    return { linkedinUrl: `${url.origin}${url.pathname}`, firstName, lastName, fullName: [firstName, lastName].filter(Boolean).join(' '), source: 'Admin setup profile URLs' };
  });
}
