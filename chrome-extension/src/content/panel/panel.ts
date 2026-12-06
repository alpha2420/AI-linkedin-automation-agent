import panelCss from './panel.css';
import type { InsertResult } from '../insert-text';
import { PANEL_HOST_ATTRIBUTE } from '../../shared/constants';

const SESSION_EXPIRED_MESSAGE =
  'Your session has expired. Sign in again from the LinkedIn AI Assistant toolbar icon, then try again.';

// Panel CSS is bundled as an inline string (esbuild `text` loader) rather
// than loaded via a <link> to a chrome-extension:// URL, so nothing here
// needs to be declared under manifest `web_accessible_resources` — the
// content script's DOM stays fully self-contained. Rendered inside a Shadow
// DOM host so LinkedIn's own CSS can never leak in or be affected by ours.

export type BadgeTone = 'neutral' | 'positive' | 'negative' | 'warning';

export interface PanelBadge {
  label: string;
  tone: BadgeTone;
}

export interface PanelField {
  name: string;
  label: string;
  placeholder?: string;
  multiline?: boolean;
}

export interface GenerateResult {
  ok: boolean;
  text?: string;
  badge?: PanelBadge;
  error?: string;
  /** HTTP-ish status of a failed call; 401 means "sign in again". */
  status?: number;
}

export interface PanelConfig {
  contextLabel: string;
  /** Fields collected from the user before the first generate call — used
   *  only by the post-draft context (topic / extra instructions), which
   *  needs input rather than "personalize this incoming text". */
  fields?: PanelField[];
  onGenerate: (fieldValues: Record<string, string>) => Promise<GenerateResult>;
  onInsert: (text: string) => Promise<InsertResult>;
}

interface PanelState {
  expanded: boolean;
  fieldValues: Record<string, string>;
  fieldsSubmitted: boolean;
  loading: boolean;
  draftText: string | null;
  badge: PanelBadge | null;
  status: { kind: 'info' | 'error' | 'warning'; message: string } | null;
}

let hostEl: HTMLElement | null = null;
let shadowRoot: ShadowRoot | null = null;
let currentAnchor: HTMLElement | null = null;
let currentConfig: PanelConfig | null = null;
let state: PanelState = freshState();
/** Bumped on every mount/unmount so an in-flight generate/insert that
 *  resolves after the panel was closed or re-anchored doesn't render into
 *  the wrong panel. */
let mountGeneration = 0;
let removeScrollResizeListeners: (() => void) | null = null;

function freshState(): PanelState {
  return {
    expanded: false,
    fieldValues: {},
    fieldsSubmitted: false,
    loading: false,
    draftText: null,
    badge: null,
    status: null
  };
}

export function unmountPanel(): void {
  removeScrollResizeListeners?.();
  removeScrollResizeListeners = null;
  hostEl?.remove();
  hostEl = null;
  shadowRoot = null;
  currentAnchor = null;
  currentConfig = null;
  state = freshState();
  mountGeneration++;
}

export function isMountedFor(anchorEl: HTMLElement): boolean {
  return currentAnchor === anchorEl;
}

/** Called when the background reports the session expired: show a clear
 *  "sign in again" message in the open panel instead of silently closing it. */
export function showPanelSessionExpired(): void {
  if (!shadowRoot || !currentConfig) return;
  if (!state.expanded) {
    // Just the collapsed pill — nothing in flight to explain; close it.
    unmountPanel();
    return;
  }
  state.loading = false;
  state.draftText = null;
  state.status = { kind: 'error', message: SESSION_EXPIRED_MESSAGE };
  render(currentConfig);
}

export function mountPanel(anchorEl: HTMLElement, config: PanelConfig): void {
  if (currentAnchor === anchorEl) return;
  unmountPanel();
  currentAnchor = anchorEl;
  currentConfig = config;
  state = freshState();

  hostEl = document.createElement('div');
  hostEl.setAttribute(PANEL_HOST_ATTRIBUTE, 'true');
  document.body.appendChild(hostEl);
  shadowRoot = hostEl.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = panelCss;
  shadowRoot.appendChild(style);

  render(config);
  // Registered exactly once per mount and removed in unmountPanel().
  const onScrollOrResize = (): void => reposition();
  window.addEventListener('scroll', onScrollOrResize, true);
  window.addEventListener('resize', onScrollOrResize);
  removeScrollResizeListeners = () => {
    window.removeEventListener('scroll', onScrollOrResize, true);
    window.removeEventListener('resize', onScrollOrResize);
  };
}

function reposition(): void {
  if (!currentAnchor || !shadowRoot) return;
  const pill = shadowRoot.querySelector<HTMLElement>('.pill');
  const panel = shadowRoot.querySelector<HTMLElement>('.panel');
  const rect = currentAnchor.getBoundingClientRect();
  const top = Math.max(8, rect.top - 44);
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - 60);
  if (pill) {
    pill.style.top = `${top}px`;
    pill.style.left = `${left}px`;
  }
  if (panel) {
    panel.style.top = `${top}px`;
    panel.style.left = `${Math.min(left, window.innerWidth - 356)}px`;
  }
}

function badgeClass(tone: BadgeTone): string {
  return `panel__badge panel__badge--${tone}`;
}

function render(config: PanelConfig): void {
  if (!shadowRoot) return;

  const existingStyle = shadowRoot.querySelector('style');
  shadowRoot.innerHTML = '';
  if (existingStyle) shadowRoot.appendChild(existingStyle);

  if (!state.expanded) {
    const pill = document.createElement('button');
    pill.className = 'pill';
    pill.type = 'button';
    pill.textContent = `✨ AI ${config.contextLabel}`;
    pill.addEventListener('click', () => {
      state.expanded = true;
      render(config);
      if (!config.fields || config.fields.length === 0) {
        void runGenerate(config);
      }
    });
    shadowRoot.appendChild(pill);
    reposition();
    return;
  }

  const panel = document.createElement('div');
  panel.className = 'panel';

  const header = document.createElement('div');
  header.className = 'panel__header';

  const titleWrap = document.createElement('div');
  titleWrap.style.display = 'flex';
  titleWrap.style.alignItems = 'center';
  titleWrap.style.gap = '6px';

  const title = document.createElement('span');
  title.className = 'panel__title';
  title.textContent = config.contextLabel;
  titleWrap.appendChild(title);

  if (state.badge) {
    const badge = document.createElement('span');
    badge.className = badgeClass(state.badge.tone);
    badge.textContent = state.badge.label;
    titleWrap.appendChild(badge);
  }

  header.appendChild(titleWrap);

  const closeBtn = document.createElement('button');
  closeBtn.className = 'panel__close';
  closeBtn.type = 'button';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => unmountPanel());
  header.appendChild(closeBtn);

  panel.appendChild(header);

  const body = document.createElement('div');
  body.className = 'panel__body';

  const needsFieldForm = config.fields && config.fields.length > 0 && !state.fieldsSubmitted;

  if (needsFieldForm) {
    for (const field of config.fields ?? []) {
      const wrap = document.createElement('div');
      wrap.className = 'panel__field';
      const label = document.createElement('label');
      label.textContent = field.label;
      wrap.appendChild(label);
      const input: HTMLInputElement | HTMLTextAreaElement = field.multiline
        ? document.createElement('textarea')
        : document.createElement('input');
      if (!field.multiline) (input as HTMLInputElement).type = 'text';
      input.placeholder = field.placeholder ?? '';
      input.value = state.fieldValues[field.name] ?? '';
      input.addEventListener('input', () => {
        state.fieldValues[field.name] = input.value;
      });
      wrap.appendChild(input);
      body.appendChild(wrap);
    }

    const draftBtn = document.createElement('button');
    draftBtn.className = 'panel__button panel__button--primary';
    draftBtn.type = 'button';
    draftBtn.textContent = 'Draft with AI';
    draftBtn.addEventListener('click', () => {
      state.fieldsSubmitted = true;
      render(config);
      void runGenerate(config);
    });
    body.appendChild(draftBtn);
  } else if (state.loading) {
    const status = document.createElement('div');
    status.className = 'panel__status';
    status.textContent = 'Drafting with AI…';
    body.appendChild(status);
  } else if (state.draftText !== null) {
    const textarea = document.createElement('textarea');
    textarea.className = 'panel__draft';
    textarea.value = state.draftText;
    textarea.addEventListener('input', () => {
      state.draftText = textarea.value;
    });
    body.appendChild(textarea);

    if (state.status) {
      const status = document.createElement('div');
      status.className = `panel__status panel__status--${state.status.kind === 'info' ? 'warning' : state.status.kind}`;
      status.textContent = state.status.message;
      body.appendChild(status);
    }

    const actions = document.createElement('div');
    actions.className = 'panel__actions';

    const regenBtn = document.createElement('button');
    regenBtn.className = 'panel__button panel__button--secondary';
    regenBtn.type = 'button';
    regenBtn.textContent = 'Regenerate';
    regenBtn.addEventListener('click', () => void runGenerate(config));
    actions.appendChild(regenBtn);

    const insertBtn = document.createElement('button');
    insertBtn.className = 'panel__button panel__button--primary';
    insertBtn.type = 'button';
    insertBtn.textContent = 'Insert';
    insertBtn.addEventListener('click', () => void runInsert(config));
    actions.appendChild(insertBtn);

    body.appendChild(actions);
  } else if (state.status) {
    const status = document.createElement('div');
    status.className = 'panel__status panel__status--error';
    status.textContent = state.status.message;
    body.appendChild(status);

    const retryBtn = document.createElement('button');
    retryBtn.className = 'panel__button panel__button--primary';
    retryBtn.type = 'button';
    retryBtn.textContent = 'Try again';
    retryBtn.addEventListener('click', () => void runGenerate(config));
    body.appendChild(retryBtn);
  }

  panel.appendChild(body);
  shadowRoot.appendChild(panel);
  reposition();
}

async function runGenerate(config: PanelConfig): Promise<void> {
  const generation = mountGeneration;
  state.loading = true;
  state.status = null;
  render(config);

  const result = await config.onGenerate({ ...state.fieldValues });
  if (generation !== mountGeneration) return;

  state.loading = false;
  if (result.ok && result.text) {
    state.draftText = result.text;
    state.badge = result.badge ?? null;
    state.status = null;
  } else {
    state.draftText = null;
    const message =
      result.status === 401 ? SESSION_EXPIRED_MESSAGE : result.error ?? 'Something went wrong generating a draft.';
    state.status = { kind: 'error', message };
  }
  render(config);
}

async function runInsert(config: PanelConfig): Promise<void> {
  if (state.draftText === null) return;
  const generation = mountGeneration;
  const result = await config.onInsert(state.draftText);
  if (generation !== mountGeneration) return;
  if (result.success) {
    unmountPanel();
    return;
  }
  state.status = { kind: 'warning', message: result.warning ?? 'Insert may not have completed correctly.' };
  render(config);
}
