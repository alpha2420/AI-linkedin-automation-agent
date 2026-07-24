import { sendMessage } from '../shared/messages';
import { API_BASE_URL_DEV, API_BASE_URL_PROD } from '../shared/constants';
import type { Settings } from '../shared/storage';
import type { AIMemory, AuthUser } from '../shared/types';

const app = document.getElementById('app') as HTMLElement;

const MEMORY_FIELDS: Array<{ key: keyof AIMemory; label: string; multiline?: boolean }> = [
  { key: 'jobTitle', label: 'Job title' },
  { key: 'companyName', label: 'Company name' },
  { key: 'industry', label: 'Industry' },
  { key: 'location', label: 'Location' },
  { key: 'website', label: 'Website' },
  { key: 'companyDesc', label: 'Company description', multiline: true },
  { key: 'products', label: 'Products' },
  { key: 'services', label: 'Services' },
  { key: 'targetAudience', label: 'Target audience' },
  { key: 'brandVoice', label: 'Brand voice' },
  { key: 'writingStyle', label: 'Writing style' },
  { key: 'preferredTone', label: 'Preferred tone' },
  { key: 'preferredCTA', label: 'Preferred call to action' },
  { key: 'goals', label: 'Goals' },
  { key: 'avoidTopics', label: 'Topics to avoid' },
  { key: 'knowledgeBase', label: 'Knowledge base', multiline: true }
];

let user: AuthUser | null = null;
let memory: AIMemory | null = null;
let settings: Settings | null = null;

async function init(): Promise<void> {
  const [sessionResult, settingsResult] = await Promise.all([
    sendMessage<{ token: string | null; user: AuthUser | null }>({ type: 'GET_SESSION' }),
    sendMessage<Settings>({ type: 'GET_SETTINGS' })
  ]);
  user = sessionResult.ok ? sessionResult.data.user : null;
  settings = settingsResult.ok ? settingsResult.data : null;

  if (user) {
    const memoryResult = await sendMessage<AIMemory>({ type: 'GET_MEMORY' });
    memory = memoryResult.ok ? memoryResult.data : null;
  }

  render();
}

function render(): void {
  app.innerHTML = '';

  const heading = document.createElement('h1');
  heading.textContent = 'LinkedIn AI Assistant — Settings';
  app.appendChild(heading);

  const subtitle = document.createElement('p');
  subtitle.className = 'subtitle';
  subtitle.textContent = 'Backend connection and the persona used to personalize every AI draft.';
  app.appendChild(subtitle);

  app.appendChild(renderBackendCard());

  if (user && settings) {
    app.appendChild(renderPersonaCard());
  } else {
    const notice = document.createElement('p');
    notice.className = 'not-signed-in';
    notice.textContent = 'Sign in from the extension popup to edit your persona.';
    app.appendChild(notice);
  }
}

function renderBackendCard(): HTMLElement {
  const section = document.createElement('section');

  const h2 = document.createElement('h2');
  h2.textContent = 'Backend';
  section.appendChild(h2);

  const card = document.createElement('div');
  card.className = 'card';

  const field = document.createElement('div');
  field.className = 'field';
  const label = document.createElement('label');
  label.textContent = 'API target';
  const select = document.createElement('select');

  const options: Array<{ value: string; label: string }> = [
    { value: API_BASE_URL_PROD, label: `Production (${API_BASE_URL_PROD})` },
    { value: API_BASE_URL_DEV, label: `Development (${API_BASE_URL_DEV})` }
  ];
  for (const opt of options) {
    const optionEl = document.createElement('option');
    optionEl.value = opt.value;
    optionEl.textContent = opt.label;
    select.appendChild(optionEl);
  }
  select.value = settings?.apiBaseUrl ?? API_BASE_URL_PROD;

  field.appendChild(label);
  field.appendChild(select);
  card.appendChild(field);

  const status = document.createElement('div');
  status.className = 'status';

  select.addEventListener('change', () => {
    void (async () => {
      if (!settings) return;
      settings = { ...settings, apiBaseUrl: select.value };
      await sendMessage({ type: 'SET_SETTINGS', settings });
      status.textContent = 'Saved.';
      status.className = 'status status--success';
    })();
  });

  card.appendChild(status);
  section.appendChild(card);
  return section;
}

function renderPersonaCard(): HTMLElement {
  const section = document.createElement('section');

  const h2 = document.createElement('h2');
  h2.textContent = 'Persona (used in every AI draft)';
  section.appendChild(h2);

  const card = document.createElement('div');
  card.className = 'card';

  const inputs: Partial<Record<keyof AIMemory, HTMLInputElement | HTMLTextAreaElement>> = {};

  const grid = document.createElement('div');
  grid.className = 'grid-2';

  for (const fieldDef of MEMORY_FIELDS) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    if (fieldDef.multiline) wrap.style.gridColumn = '1 / -1';

    const label = document.createElement('label');
    label.textContent = fieldDef.label;
    wrap.appendChild(label);

    const input = fieldDef.multiline ? document.createElement('textarea') : document.createElement('input');
    if (!fieldDef.multiline) (input as HTMLInputElement).type = 'text';
    input.value = (memory?.[fieldDef.key] as string | undefined) ?? '';
    wrap.appendChild(input);

    inputs[fieldDef.key] = input;
    grid.appendChild(wrap);
  }

  card.appendChild(grid);

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.textContent = 'Save persona';
  card.appendChild(saveBtn);

  const status = document.createElement('div');
  status.className = 'status';
  card.appendChild(status);

  saveBtn.addEventListener('click', () => {
    void (async () => {
      const values: Partial<AIMemory> = {};
      for (const fieldDef of MEMORY_FIELDS) {
        const el = inputs[fieldDef.key];
        if (el) values[fieldDef.key] = el.value as never;
      }
      saveBtn.disabled = true;
      const result = await sendMessage<AIMemory>({ type: 'PUT_MEMORY', memory: values });
      saveBtn.disabled = false;
      if (result.ok) {
        memory = result.data;
        status.textContent = 'Saved.';
        status.className = 'status status--success';
      } else {
        status.textContent = result.error;
        status.className = 'status status--error';
      }
    })();
  });

  section.appendChild(card);
  return section;
}

void init();
