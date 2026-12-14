// The words and links for being invited before connecting Facebook or Instagram. Until Meta
// approves the app, the admin adds each person as a tester and the person accepts. Pure data.

import type { PlatformAccess, PlatformId } from './platformModel';

export type AccessPlatform = Extract<PlatformId, 'FACEBOOK' | 'INSTAGRAM'>;
export const isAccessPlatform = (id: PlatformId): id is AccessPlatform => id === 'FACEBOOK' || id === 'INSTAGRAM';

export interface AccessGuide {
  name: string;
  /** Opens the signed-in person's own profile. */
  ownProfile: string;
  inputLabel: string;
  placeholder: string;
  howToFind: string;
  accept: { href: string; how: string; fallback?: { label: string; href: string } };
  /** What the admin picks on Meta's Roles page. */
  role: string;
  idLabel: string;
}

export const ACCESS_GUIDE: Record<AccessPlatform, AccessGuide> = {
  FACEBOOK: {
    name: 'Facebook',
    ownProfile: 'https://www.facebook.com/me',
    inputLabel: 'Your Facebook profile link',
    placeholder: 'facebook.com/your.name',
    howToFind: 'Open your own profile (not your Page), then copy the address from the top of the browser.',
    accept: {
      href: 'https://www.facebook.com/settings/?tab=applications',
      how: 'On the page that opens, scroll to Requests and click Accept.',
      fallback: { label: 'Nothing there? Try this page', href: 'https://developers.facebook.com/settings/developer/requests/' },
    },
    role: 'Tester',
    idLabel: 'Facebook ID',
  },
  INSTAGRAM: {
    name: 'Instagram',
    ownProfile: 'https://www.instagram.com/accounts/edit/',
    inputLabel: 'Your Instagram username',
    placeholder: '@yourname',
    howToFind: 'Use the professional account you want to post from.',
    accept: {
      href: 'https://www.instagram.com/accounts/manage_access/',
      how: 'On the page that opens, choose Tester invites and click Accept.',
    },
    role: 'Instagram Tester',
    idLabel: 'Instagram username',
  },
};

/** What the platform card says at each stage. */
export function accessCard(status: PlatformAccess['status'], name: string): { text: string; button: string; waiting?: boolean; attention?: boolean } {
  switch (status) {
    case 'PENDING': return { text: 'Request sent. Your invitation is being prepared.', button: 'See progress', waiting: true };
    case 'INVITED': return { text: 'Your invitation is ready. Accept it, then connect.', button: 'Finish connecting', attention: true };
    case 'SENT_BACK': return { text: 'We couldn’t find your profile. Please check the link.', button: 'Fix my link', attention: true };
    default: return { text: 'Send your profile, accept the invitation, then connect.', button: `Connect ${name}` };
  }
}

/** A ready message the admin can send by WhatsApp or email once the invitation is out. */
export function inviteMessage(platform: AccessPlatform, personName: string, appUrl: string): string {
  const g = ACCESS_GUIDE[platform];
  const first = personName.trim().split(/\s+/)[0];
  return [
    `Hi${first ? ` ${first}` : ''}, your ${g.name} invitation is ready.`,
    `1. Accept it here: ${g.accept.href}`,
    `   ${g.accept.how}`,
    `2. Then open ${appUrl} and go to Posts > Platforms > ${g.name} > Finish connecting.`,
  ].join('\n');
}
