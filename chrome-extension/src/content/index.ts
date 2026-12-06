import {
  extractCommentData,
  extractMessageData,
  extractProfileData,
  startContextWatcher,
  type ContextMatch,
  type ContextType
} from './context-detector';
import { insertText } from './insert-text';
import { mountPanel, showPanelSessionExpired, unmountPanel, type GenerateResult, type PanelConfig } from './panel/panel';
import { sendMessage as send } from '../shared/messages';
import type { Settings } from '../shared/storage';

function featureFlagFor(type: ContextType, settings: Settings): boolean {
  switch (type) {
    case 'message':
      return settings.features.message;
    case 'comment':
      return settings.features.comment;
    case 'connectionNote':
      return settings.features.connectionNote;
    case 'postDraft':
      return settings.features.postDraft;
  }
}

function buildConfig(match: ContextMatch): PanelConfig {
  switch (match.type) {
    case 'message':
      return {
        contextLabel: 'Message Reply',
        onGenerate: async (): Promise<GenerateResult> => {
          const { senderName, conversationText, threadUrl } = extractMessageData(match.container);
          if (!conversationText) {
            return { ok: false, error: 'Could not read this conversation — open the thread and try again.' };
          }
          const result = await send<{ suggestedText: string; replyCategory: string }>({
            type: 'SUGGEST_INBOX_REPLY',
            senderName,
            conversationText,
            // Only a verified /messaging/thread/ URL of this conversation —
            // never the page URL (e.g. /feed/ behind a chat overlay), which
            // the web app would otherwise use as a send target.
            ...(threadUrl ? { linkedinUrl: threadUrl } : {})
          });
          if (!result.ok) return { ok: false, error: result.error, status: result.status };
          return {
            ok: true,
            text: result.data.suggestedText,
            badge: { label: result.data.replyCategory, tone: 'neutral' }
          };
        },
        onInsert: (text) => insertText(match.composeEl, text)
      };

    case 'comment': {
      const { commenterName, commentText } = extractCommentData(match.container);
      return {
        contextLabel: 'Comment Reply',
        onGenerate: async (): Promise<GenerateResult> => {
          if (!commentText) {
            return { ok: false, error: 'Could not read this comment — try again.' };
          }
          const result = await send<{ suggestedReply: string; sentiment: string; isHighValue: boolean }>({
            type: 'SUGGEST_COMMENT_REPLY',
            commenterName,
            commentText,
            postUrl: window.location.href
          });
          if (!result.ok) return { ok: false, error: result.error, status: result.status };
          const tone = result.data.sentiment === 'Positive' ? 'positive' : result.data.sentiment === 'Negative' ? 'negative' : 'neutral';
          const label = result.data.isHighValue ? `${result.data.sentiment} • High value` : result.data.sentiment;
          return { ok: true, text: result.data.suggestedReply, badge: { label, tone } };
        },
        onInsert: (text) => insertText(match.composeEl, text)
      };
    }

    case 'connectionNote': {
      const profile = extractProfileData();
      return {
        contextLabel: 'Connection Note',
        onGenerate: async (): Promise<GenerateResult> => {
          const result = await send<{ message: string }>({
            type: 'GENERATE_CONNECTION_NOTE',
            name: profile.name,
            title: profile.title,
            company: profile.company
          });
          if (!result.ok) return { ok: false, error: result.error, status: result.status };
          // Deliberately labeled "Template," not "AI" — this backend endpoint
          // is confirmed plain server-side string templating, not an LLM
          // call, and should never be presented as equally "smart" as the
          // message/comment features.
          return { ok: true, text: result.data.message, badge: { label: 'Template', tone: 'neutral' } };
        },
        onInsert: (text) => insertText(match.composeEl, text)
      };
    }

    case 'postDraft':
      return {
        contextLabel: 'New Post Draft',
        fields: [
          { name: 'topic', label: 'Topic or URL', placeholder: 'e.g. a link to an article, or a topic to write about' },
          { name: 'postType', label: 'Post type', placeholder: 'e.g. Thought leadership, Announcement, Story' },
          { name: 'extraInstructions', label: 'Extra instructions (optional)', multiline: true }
        ],
        onGenerate: async (fieldValues): Promise<GenerateResult> => {
          if (!fieldValues.topic || !fieldValues.postType) {
            return { ok: false, error: 'Topic and post type are both required.' };
          }
          const result = await send<{ content: string; imageUrl: string }>({
            type: 'GENERATE_POST',
            postType: fieldValues.postType,
            topic: fieldValues.topic,
            extraInstructions: fieldValues.extraInstructions || undefined
          });
          if (!result.ok) return { ok: false, error: result.error, status: result.status };
          return { ok: true, text: result.data.content };
        },
        onInsert: (text) => insertText(match.composeEl, text)
      };
  }
}

async function handleContextChange(match: ContextMatch | null): Promise<void> {
  if (!match) {
    unmountPanel();
    return;
  }

  const settingsResult = await send<Settings>({ type: 'GET_SETTINGS' });
  const settings = settingsResult.ok ? settingsResult.data : null;
  if (settings && !featureFlagFor(match.type, settings)) {
    unmountPanel();
    return;
  }

  mountPanel(match.composeEl, buildConfig(match));
}

startContextWatcher((match) => {
  void handleContextChange(match);
});

chrome.runtime.onMessage.addListener((message: { type: string }, sender) => {
  // Defensive belt-and-suspenders: plain onMessage listeners are already only
  // reachable from this extension's own contexts under MV3, but verify the
  // sender explicitly rather than relying on that implicitly.
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === 'SESSION_EXPIRED') {
    // Keep the panel open (if it is) so the user sees why the request failed.
    showPanelSessionExpired();
  } else if (message.type === 'SIGNED_OUT') {
    unmountPanel();
  }
});
