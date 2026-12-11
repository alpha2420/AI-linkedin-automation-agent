// The in-app guide: a built-in knowledge base about how to use the app, matched by keywords.
// Answers come only from this file, so the guide never invents features, and it works
// instantly with no AI cost. Keep answers short, in plain words, with a link to the page.

export interface HelpTopic {
  id: string;
  /** Words and phrases people use for this topic (lowercase). Phrases score higher. */
  keywords: string[];
  title: string;
  /** Short paragraphs or steps. Lines starting with "1." etc. render as steps. */
  answer: string[];
  /** Page to open from the answer ("settings/linkedin" style deep links are fine). */
  goTo?: { view: string; label: string };
  /** Follow-up questions to suggest after this answer. */
  next?: string[];
}

export const HELP_TOPICS: HelpTopic[] = [
  {
    id: 'start',
    keywords: ['start', 'begin', 'first', 'setup', 'set up', 'how to use', 'getting started', 'new here', 'what should i do', 'what to do', 'help', 'guide', 'steps', 'onboard'],
    title: 'Getting started',
    answer: [
      'Four steps get you running:',
      '1. Settings → LinkedIn account: connect your LinkedIn account (and a proxy if you have one).',
      '2. Settings → About you (AI): tell the AI who you are and what you offer, so its messages sound like you.',
      '3. Campaigns: upload a CSV of people or add single people, write the invite note, and start.',
      '4. Inbox: check replies and comments each day; the AI drafts an answer for you to edit and send.',
      'Home always shows what needs you next.',
    ],
    goTo: { view: 'settings/linkedin', label: 'Connect LinkedIn' },
    next: ['How do I connect LinkedIn?', 'How do I create a campaign?', 'What are the sending limits?'],
  },
  {
    id: 'connect-linkedin',
    keywords: ['connect linkedin', 'linkedin account', 'login', 'log in', 'sign in', 'signin', 'cookie', 'cookies', 'li_at', 'session', 'add account', 'link account', 'browser'],
    title: 'Connecting your LinkedIn account',
    answer: [
      'Go to Settings → LinkedIn account.',
      '1. Add your account and sign in inside the secure browser window shown there (or paste your LinkedIn cookies if you are asked to).',
      '2. Finish any LinkedIn security check yourself in that window.',
      '3. When the status turns green ("Connected"), campaigns and the Co-Pilot can work.',
      'If LinkedIn later logs you out, the app pauses everything and shows it on Home. Sign in again from the same page.',
    ],
    goTo: { view: 'settings/linkedin', label: 'Open LinkedIn settings' },
    next: ['Do I need a proxy?', 'My account says signed out', 'Is my account safe?'],
  },
  {
    id: 'proxy',
    keywords: ['proxy', 'ip', 'residential', 'location', 'vpn', 'country'],
    title: 'Proxy',
    answer: [
      'A proxy makes LinkedIn see your account coming from your own country and a home-like connection, instead of our server.',
      'Use a residential proxy in the same country you normally log in from, one per LinkedIn account. Add it in Settings → LinkedIn account, then check the status turns green.',
      'Without one, the account works, but a proxy lowers the risk of LinkedIn security checks.',
    ],
    goTo: { view: 'settings/linkedin', label: 'Add a proxy' },
    next: ['Is my account safe?', 'How do I connect LinkedIn?'],
  },
  {
    id: 'about-you',
    keywords: ['about you', 'profile', 'persona', 'ai knows', 'tone', 'voice', 'my offer', 'what i sell', 'company info', 'ai settings', 'personalize ai'],
    title: 'Teaching the AI about you',
    answer: [
      'Settings → About you (AI) is one form: who you are, your company, what you offer, who you want to reach and how you like to write.',
      'The meter shows how complete it is. The more you fill in, the more the invite notes, replies and posts sound like you.',
      'Press Save when the bar appears at the bottom.',
    ],
    goTo: { view: 'settings/profile', label: 'Open About you' },
    next: ['How do I create a campaign?', 'How do posts work?'],
  },
  {
    id: 'campaign-create',
    keywords: ['campaign', 'create campaign', 'new campaign', 'csv', 'upload', 'import', 'leads list', 'prospects', 'list of people', 'bulk', 'outreach'],
    title: 'Creating a campaign',
    answer: [
      'Go to Campaigns → New campaign.',
      '1. Upload a CSV with LinkedIn profile links (a name column helps).',
      '2. Choose: no note, your own note, or an AI note written for each person.',
      '3. Set the daily limit, working days and hours, optional warm-up (profile visit + like first) and follow-up messages.',
      '4. Start. The campaign sends at a human pace inside your working hours and shows each step live.',
    ],
    goTo: { view: 'connections', label: 'Open Campaigns' },
    next: ['Should I add a note?', 'What are the sending limits?', 'Why is my campaign waiting?'],
  },
  {
    id: 'single-invite',
    keywords: ['single invite', 'one person', 'single', 'individual', 'send invite', 'connection request', 'connect with', 'add person'],
    title: 'Inviting one person',
    answer: [
      'Campaigns → Single invites lets you add one person by name or profile link, edit the note, and send.',
      'It moves to "Sent" once LinkedIn confirms, and to "Accepted" when they accept.',
      'Single invites count toward the same daily and weekly limits as campaigns.',
    ],
    goTo: { view: 'connections', label: 'Open Campaigns' },
    next: ['Should I add a note?', 'What are the sending limits?'],
  },
  {
    id: 'note',
    keywords: ['note', 'with note', 'without note', 'message with invite', 'personal note', 'custom note', 'premium', 'free account', 'characters', '200', '300'],
    title: 'Invite notes',
    answer: [
      'Free LinkedIn accounts can add a note to only a few invites a month (about 3), up to 200 characters. Premium accounts can add one to every invite, up to 300.',
      'When the free notes run out, the app sends the invite without a note automatically and remembers it until the month ends, so nothing fails.',
      'Tip: a short, specific note (or none) usually gets accepted more than a long sales pitch.',
    ],
    goTo: { view: 'connections', label: 'Open Campaigns' },
    next: ['What are the sending limits?', 'How do follow-ups work?'],
  },
  {
    id: 'limits',
    keywords: ['limit', 'limits', 'how many', 'per day', 'per week', 'weekly', 'daily', 'safe', 'safety', 'new account', 'account warm up', 'slow', 'slowed', 'restriction', 'restricted', 'ban', 'banned', 'block', 'jail'],
    title: 'Sending limits and account safety',
    answer: [
      'LinkedIn restricts accounts that invite too fast, so every invite from your account (campaigns, single invites, Co-Pilot and lead finder) shares one budget:',
      '• Your daily limit (15 a day is a good default).',
      '• At most 100 invites in any 7 days.',
      '• New accounts warm up: up to 8 a day in week one, 12 a day in week two.',
      '• If fewer than 15% of recent invites are accepted, the pace is halved until targeting improves.',
      'Each campaign page shows "Sent today" and "This week" for your account. When a limit is reached, sending resumes by itself.',
    ],
    goTo: { view: 'connections', label: 'See campaign usage' },
    next: ['Why is my campaign waiting?', 'Is my account safe?'],
  },
  {
    id: 'waiting',
    keywords: ['waiting', 'campaign waiting', 'why is my campaign', 'campaign not', 'campaign is paused', 'not sending', 'stuck', 'paused', 'not working', 'nothing happens', 'stopped', 'why campaign', 'idle'],
    title: 'Why a campaign is waiting',
    answer: [
      'Open the campaign: the "Right now" box says exactly why. The usual reasons:',
      '• Outside your working hours or days.',
      '• Daily or weekly limit reached (it resumes by itself).',
      '• Too many invites still waiting for an answer.',
      '• An invite needs review: LinkedIn did not confirm it. Check it on LinkedIn, then mark it.',
      '• LinkedIn is signed out or asked for a security check: sign in again in Settings → LinkedIn account.',
    ],
    goTo: { view: 'connections', label: 'Open Campaigns' },
    next: ['What does "Needs review" mean?', 'My account says signed out'],
  },
  {
    id: 'review',
    keywords: ['needs review', 'review', 'unconfirmed', 'needs attention', 'attention', 'failed', 'error'],
    title: '"Needs review" and failed invites',
    answer: [
      '"Needs review" means Send was clicked but LinkedIn did not show "Pending" afterwards. The invite may or may not exist, so the app never resends it by itself.',
      'Open the person on LinkedIn: if it says Pending, mark it Sent; if not, send it again.',
      'Failed items show the reason. Most are a changed profile link or a temporary LinkedIn problem; you can retry them.',
    ],
    goTo: { view: 'connections', label: 'Open Campaigns' },
    next: ['Why is my campaign waiting?'],
  },
  {
    id: 'accepted',
    keywords: ['accepted', 'accept', 'acceptance', 'did they accept', 'pending', 'withdraw', 'connected'],
    title: 'Checking who accepted',
    answer: [
      'The app checks your sent invites on LinkedIn regularly and moves people to "Accepted" when they connect, then starts follow-ups if you turned them on.',
      'Invites left unanswered for about 3 weeks are marked expired, so your pending list stays healthy.',
      'Results shows your acceptance rate over time.',
    ],
    goTo: { view: 'analytics', label: 'Open Results' },
    next: ['How do follow-ups work?', 'What are the sending limits?'],
  },
  {
    id: 'followup',
    keywords: ['follow up', 'follow-up', 'followup', 'message after', 'sequence', 'second message', 'after accept'],
    title: 'Follow-up messages',
    answer: [
      'In the campaign settings, turn on follow-ups and write the message (or let the AI write it per person).',
      'A follow-up is sent only after the person accepts, once the number of days you chose has passed (3 by default).',
      'If they already wrote to you, no follow-up is sent: the campaign shows "Replied, follow-up skipped" and you continue the conversation in the Inbox.',
    ],
    goTo: { view: 'connections', label: 'Open Campaigns' },
    next: ['How does the Inbox work?'],
  },
  {
    id: 'warmup',
    keywords: ['warm up', 'warm-up', 'warmup', 'like their post', 'like their posts', 'before inviting', 'before the invite', 'profile visit', 'visit profile', 'acceptance rate', 'more accepts'],
    title: 'Warm-up before inviting',
    answer: [
      'Warm-up visits each person\'s profile and likes their latest post (only if it is from the last 30 days). The invite follows later, by default 24 hours, so your name already looks familiar.',
      'Turn it on in the campaign wizard (Message step) or with the "Turn on warm-up" button on the campaign page.',
      'Limits: visits count against the campaign\'s daily limit, and each LinkedIn account likes at most 25 posts a day. It never comments or messages.',
      'Each person shows what happened, for example "Visited, liked their post · invite after 12 Dec, 10:00".',
    ],
    goTo: { view: 'connections', label: 'Open Campaigns' },
    next: ['How do I create a campaign?', 'What are the sending limits?'],
  },
  {
    id: 'inbox',
    keywords: ['inbox', 'messages', 'message', 'reply', 'replies', 'chat', 'conversation', 'dm', 'answer'],
    title: 'The Inbox',
    answer: [
      'Inbox collects LinkedIn messages, comments on your posts and new leads in one place, each with an AI-drafted reply.',
      '1. Pick a conversation on the left.',
      '2. Edit the draft if you like, then Send. It is typed and sent from your LinkedIn account.',
      'Use the filters to see only what still needs a reply.',
    ],
    goTo: { view: 'inbox', label: 'Open Inbox' },
    next: ['How do comment replies work?', 'What does the Co-Pilot do?'],
  },
  {
    id: 'comments',
    keywords: ['comment', 'comments', 'post comments', 'reply to comment', 'check for new comments'],
    title: 'Replying to comments',
    answer: [
      'Inbox → Comments shows comments on your recent posts. Press "Check for new comments" to fetch the latest (the Co-Pilot also checks every couple of hours).',
      'Your reply is posted under that person\'s comment, not as a new comment on the post. If the comment can no longer be found, nothing is posted.',
    ],
    goTo: { view: 'inbox', label: 'Open Inbox' },
    next: ['How do posts work?'],
  },
  {
    id: 'posts',
    keywords: ['post', 'posts', 'content', 'write post', 'schedule', 'publish', 'calendar', 'auto post', 'autopost', 'views', 'impressions', 'post stats', 'post numbers'],
    title: 'Writing and scheduling posts',
    answer: [
      'Posts lets the AI draft a LinkedIn post from a topic and type. Edit it, then publish now or schedule it.',
      'Scheduled posts are published from your account at the set time; the list shows what was published.',
      'You can also let the Co-Pilot post automatically every few hours in Settings → Automation.',
      'Views, reactions and comments are read back from LinkedIn every few hours while the Co-Pilot runs, or now with "Refresh numbers" in All posts. A "–" means the numbers were not read yet.',
    ],
    goTo: { view: 'content', label: 'Open Posts' },
    next: ['What does the Co-Pilot do?', 'Can I post to Instagram and X too?'],
  },
  {
    id: 'platforms',
    keywords: ['instagram', 'facebook', 'telegram', 'discord', 'twitter', 'x account', 'other platforms', 'multiple platforms', 'many platforms', 'cross post', 'cross-post', 'everywhere', 'connect platform', 'connect linkedin', 'connect instagram', 'platform apps', 'not available yet', 'best time', 'best timing', 'when to post', 'to instagram', 'to facebook', 'and x', 'to telegram', 'to discord', 'on instagram', 'on facebook', 'on x '],
    title: 'Posting to several platforms',
    answer: [
      'Posts → Platforms: click Connect on LinkedIn, Instagram, Facebook or X, sign in and click Allow. Telegram: add our bot to your channel as an admin and type the channel. Discord: paste a channel webhook URL. Every step has an "Open" link.',
      'If a platform says "Not available yet", your admin sets it up once in Admin Console → Platform apps; then Connect works for everyone.',
      'When you create a post, the last step shows each platform\'s logo. Pick one or more; each gets its own check (length, media), an "Adapt for…" AI rewrite, and a preview.',
      'Choose Schedule to see suggested times per platform with the reason, or Publish now. Each platform then shows its own status: Scheduled, Live (with a link), or Failed with a Retry button.',
      'Instagram always needs an image or video. Video isn\'t supported on LinkedIn yet. Managed account calendars stay LinkedIn-only.',
    ],
    goTo: { view: 'content', label: 'Open Posts' },
    next: ['Writing and scheduling posts'],
  },
  {
    id: 'copilot',
    keywords: ['co-pilot', 'copilot', 'automation', 'automatic', 'active hours', 'sweep', 'jobs', 'background'],
    title: 'The Co-Pilot',
    answer: [
      'The Co-Pilot is the background helper. When it is on, during your active hours it:',
      '• drafts replies to new messages and comments,',
      '• accepts incoming invitations,',
      '• sends invites you approved,',
      '• and can publish posts on a schedule.',
      'Turn it on and set active hours in Settings → Automation. The job list there shows everything it did.',
    ],
    goTo: { view: 'settings/automation', label: 'Open Automation settings' },
    next: ['What are the sending limits?', 'How does the Inbox work?'],
  },
  {
    id: 'autopilot',
    keywords: ['autopilot', 'auto pilot', 'engage', 'engagement', 'like posts', 'like relevant posts', 'comment on posts', 'comment on other posts', 'comment on others',
      'old conversations', 'quiet conversations', 'dead conversations', 'old chats', 'follow up old chats', 're-engage', 'reengage', 'restart conversation'],
    title: 'Autopilot: posts and quiet conversations',
    answer: [
      'Autopilot does two things on your LinkedIn, during your active hours and within daily limits:',
      '• Engage with relevant posts: it reads your feed and the topics you choose, likes posts that match your business, and writes comments in your voice. Competitors are always skipped.',
      '• Bring back quiet conversations: it finds chats that went silent, checks each person\'s current role against who your customers are, and writes a personal message.',
      'Comments and messages wait in the Inbox for you (badges "On someone else\'s post" and "Re-engage") unless you choose Automatic. Fill in About you first: Autopilot uses it to decide what is relevant.',
      'Turn it on, set topics and limits in Settings → Autopilot. The activity list there shows what it did and why, including what it skipped.',
    ],
    goTo: { view: 'settings/engagement', label: 'Open Autopilot settings' },
    next: ['How does the Inbox work?', 'How does warm up work?'],
  },
  {
    id: 'results',
    keywords: ['results', 'analytics', 'stats', 'report', 'performance', 'acceptance rate', 'numbers', 'dashboard', 'digest'],
    title: 'Results',
    answer: [
      'Results shows invites sent, acceptances, acceptance rate, follow-ups and replies, with a 14-day trend and your best campaigns.',
      'An acceptance rate above 30% is good. Below 15%, try a tighter audience or a shorter note.',
    ],
    goTo: { view: 'analytics', label: 'Open Results' },
    next: ['What are the sending limits?'],
  },
  {
    id: 'home',
    keywords: ['home', 'today', 'overview', 'what needs me', 'to do', 'todo'],
    title: 'Home',
    answer: ['Home shows what needs you today: replies to send, invites to review, account problems, and a quick summary of how outreach is going. Start each day there.'],
    goTo: { view: 'dashboard', label: 'Open Home' },
    next: ['How does the Inbox work?'],
  },
  {
    id: 'signed-out',
    keywords: ['signed out', 'logged out', 'captcha', 'security check', 'verification', 'checkpoint', 'disconnected', 'red status'],
    title: 'LinkedIn signed out or asked for a check',
    answer: [
      'When LinkedIn logs you out or shows a security check, the app pauses all sending for that account so nothing risky happens.',
      'Go to Settings → LinkedIn account, open the browser window, sign in and finish the check yourself. Then resume your campaigns.',
    ],
    goTo: { view: 'settings/linkedin', label: 'Open LinkedIn settings' },
    next: ['Do I need a proxy?', 'Is my account safe?'],
  },
  {
    id: 'safe',
    keywords: ['is it safe', 'account safe', 'risk', 'detect', 'detected', 'linkedin catch', 'terms'],
    title: 'Keeping your account safe',
    answer: [
      'The app works like a careful person: human-like pauses, working hours, shared daily and weekly limits, warm-up for new accounts, and an automatic stop on any LinkedIn warning, sign-out or security check.',
      'You can lower the risk further: use a residential proxy, keep notes short and relevant, target people likely to accept, and do not run other automation tools on the same account.',
      'Note: LinkedIn\'s terms do not allow automation tools, so some risk always remains.',
    ],
    goTo: { view: 'settings/linkedin', label: 'Check account settings' },
    next: ['What are the sending limits?', 'Do I need a proxy?'],
  },
  {
    id: 'health',
    keywords: ['health check', 'health', 'is it working', 'test linkedin', 'check linkedin', 'broken', 'linkedin changed', 'diagnose'],
    title: 'LinkedIn health check',
    answer: [
      'Settings → LinkedIn account → LinkedIn health check opens the LinkedIn pages the app uses (feed, your profile, a prospect profile, messaging, invitations, your posts) and shows which buttons it can still find.',
      'It is read-only: nothing is clicked, typed or sent. Add a profile link of someone you are not connected to, so the Connect button is checked too.',
      'If something says "Not working", send the report to support.',
    ],
    goTo: { view: 'settings/linkedin', label: 'Run the health check' },
    next: ['Why is my campaign waiting?', 'Is my account safe?'],
  },
  {
    id: 'theme',
    keywords: ['dark mode', 'light mode', 'theme', 'colors', 'colour', 'color'],
    title: 'Light and dark mode',
    answer: ['Use the moon / sun button at the bottom of the menu on the left to switch between light and dark mode.'],
  },
];

export const STARTER_QUESTIONS = [
  'How do I get started?',
  'How do I create a campaign?',
  'What are the sending limits?',
  'How does the Inbox work?',
];

/** Lowercase, punctuation removed, single spaces. */
export function normalize(s: string): string {
  return ` ${(s || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim()} `;
}

/** Best-matching topic for a question, or null when nothing fits well. */
export function findTopic(question: string, topics: HelpTopic[] = HELP_TOPICS): HelpTopic | null {
  const q = normalize(question);
  if (!q.trim()) return null;
  let best: HelpTopic | null = null;
  let bestScore = 0;
  for (const t of topics) {
    let score = 0;
    for (const k of t.keywords) {
      // Match at the start of a word, so "start" also matches "started" and "note" "notes".
      const key = normalize(k).trimEnd();
      if (!q.includes(key)) continue;
      // Phrases are more specific than single words.
      score += key.trim().includes(' ') ? 3 : 1;
    }
    if (score > bestScore) {
      best = t;
      bestScore = score;
    }
  }
  return best;
}

export const FALLBACK_ANSWER = [
  'I am not sure about that one. I can help with: connecting LinkedIn, campaigns and single invites, notes, sending limits, the Inbox, comments, posts, the Co-Pilot and Results.',
  'Try one of the questions below, or ask in a few words, for example "why is my campaign waiting".',
];

export const GREETING = [
  'Hi! I am your guide. Ask me anything about using the app: where to go, what to do, or why something is happening.',
];
