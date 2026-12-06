import { sendMessage } from '../shared/messages';
import type { Settings } from '../shared/storage';
import type { AuthUser } from '../shared/types';

const app = document.getElementById('app') as HTMLElement;

interface ViewState {
  loading: boolean;
  user: AuthUser | null;
  settings: Settings | null;
  loginError: string | null;
  loggingIn: boolean;
}

let state: ViewState = { loading: true, user: null, settings: null, loginError: null, loggingIn: false };

async function loadState(): Promise<void> {
  const [sessionResult, settingsResult] = await Promise.all([
    sendMessage<{ token: string | null; user: AuthUser | null }>({ type: 'GET_SESSION' }),
    sendMessage<Settings>({ type: 'GET_SETTINGS' })
  ]);
  state.user = sessionResult.ok ? sessionResult.data.user : null;
  state.settings = settingsResult.ok ? settingsResult.data : null;
  state.loading = false;
  render();
}

function render(): void {
  app.innerHTML = '';

  if (state.loading) {
    app.textContent = 'Loading…';
    return;
  }

  if (!state.user) {
    renderLoginView();
    return;
  }

  renderLoggedInView(state.user);
}

function renderLoginView(): void {
  const heading = document.createElement('h1');
  heading.textContent = 'Sign in';
  app.appendChild(heading);

  // Without this, there was no way to tell from the popup which backend a
  // login attempt was about to hit — a wrong-target login and a wrong-password
  // login produce the identical "Invalid email or password" response, which
  // was genuinely confusing to debug.
  const targetNotice = document.createElement('div');
  targetNotice.className = 'target-notice';
  const targetLabel = document.createElement('span');
  targetLabel.textContent = `Signing in to: ${state.settings?.apiBaseUrl ?? 'unknown'}`;
  const changeLink = document.createElement('button');
  changeLink.type = 'button';
  changeLink.className = 'footer-link';
  changeLink.textContent = 'Change';
  changeLink.addEventListener('click', () => chrome.runtime.openOptionsPage());
  targetNotice.appendChild(targetLabel);
  targetNotice.appendChild(changeLink);
  app.appendChild(targetNotice);

  if (state.loginError) {
    const error = document.createElement('div');
    error.className = 'error';
    error.textContent = state.loginError;
    app.appendChild(error);
  }

  const form = document.createElement('form');

  const emailField = fieldWithInput('Email', 'email', 'email');
  const passwordField = fieldWithInput('Password', 'password', 'password');
  form.appendChild(emailField.wrap);
  form.appendChild(passwordField.wrap);

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = state.loggingIn ? 'Signing in…' : 'Sign in';
  submit.disabled = state.loggingIn;
  form.appendChild(submit);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void handleLogin(emailField.input.value, passwordField.input.value);
  });

  app.appendChild(form);
}

function fieldWithInput(
  label: string,
  name: string,
  type: string
): { wrap: HTMLDivElement; input: HTMLInputElement } {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const labelEl = document.createElement('label');
  labelEl.textContent = label;
  labelEl.htmlFor = name;
  const input = document.createElement('input');
  input.type = type;
  input.id = name;
  input.name = name;
  input.required = true;
  wrap.appendChild(labelEl);
  wrap.appendChild(input);
  return { wrap, input };
}

async function handleLogin(email: string, password: string): Promise<void> {
  state.loggingIn = true;
  state.loginError = null;
  render();

  const result = await sendMessage<{ token: string; user: AuthUser }>({ type: 'LOGIN', email, password });
  state.loggingIn = false;

  if (!result.ok) {
    state.loginError = result.error;
    render();
    return;
  }

  state.user = result.data.user;
  render();
}

function renderLoggedInView(user: AuthUser): void {
  const statusRow = document.createElement('div');
  statusRow.className = 'status-row';
  const email = document.createElement('span');
  email.className = 'email';
  email.textContent = user.email;
  statusRow.appendChild(email);

  const logoutBtn = document.createElement('button');
  logoutBtn.className = 'secondary';
  logoutBtn.style.width = 'auto';
  logoutBtn.style.padding = '4px 10px';
  logoutBtn.style.marginTop = '0';
  logoutBtn.textContent = 'Sign out';
  logoutBtn.addEventListener('click', () => void handleLogout());
  statusRow.appendChild(logoutBtn);

  app.appendChild(statusRow);

  const heading = document.createElement('h1');
  heading.textContent = 'Assist features';
  app.appendChild(heading);

  if (state.settings) {
    renderFeatureToggles(state.settings);
  }

  const optionsBtn = document.createElement('button');
  optionsBtn.className = 'footer-link';
  optionsBtn.type = 'button';
  optionsBtn.textContent = 'Persona & backend settings →';
  optionsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());
  app.appendChild(optionsBtn);
}

function renderFeatureToggles(settings: Settings): void {
  const items: Array<{ key: keyof Settings['features']; label: string }> = [
    { key: 'message', label: 'Message replies' },
    { key: 'comment', label: 'Comment replies' },
    { key: 'connectionNote', label: 'Connection notes (template)' },
    { key: 'postDraft', label: 'Post drafts' }
  ];

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'toggle-row';
    const label = document.createElement('label');
    label.textContent = item.label;
    label.htmlFor = `toggle-${item.key}`;
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = `toggle-${item.key}`;
    checkbox.checked = settings.features[item.key];
    checkbox.addEventListener('change', () => void handleToggle(item.key, checkbox.checked));
    row.appendChild(label);
    row.appendChild(checkbox);
    app.appendChild(row);
  }
}

async function handleToggle(key: keyof Settings['features'], value: boolean): Promise<void> {
  if (!state.settings) return;
  state.settings = { ...state.settings, features: { ...state.settings.features, [key]: value } };
  await sendMessage({ type: 'SET_SETTINGS', settings: state.settings });
}

async function handleLogout(): Promise<void> {
  await sendMessage({ type: 'LOGOUT' });
  state.user = null;
  render();
}

chrome.runtime.onMessage.addListener((message: { type: string }, sender) => {
  // Defensive belt-and-suspenders: plain onMessage listeners are already only
  // reachable from this extension's own contexts under MV3, but verify the
  // sender explicitly rather than relying on that implicitly.
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === 'SESSION_EXPIRED' || message.type === 'SIGNED_OUT') {
    state.user = null;
    state.loginError =
      message.type === 'SESSION_EXPIRED' ? 'Your session has expired — please sign in again.' : null;
    render();
  }
});

void loadState();
