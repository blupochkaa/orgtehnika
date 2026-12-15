// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const session = { id: 'user-id', username: 'admin', roles: ['Администратор'] };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function setInput(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('Input value setter is unavailable');
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('frontend authentication', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function submitLogin(): Promise<void> {
    const username = container.querySelector<HTMLInputElement>('input[autocomplete="username"]');
    const password = container.querySelector<HTMLInputElement>('input[type="password"]');
    const form = username?.closest('form');
    expect(username).not.toBeNull();
    expect(password).not.toBeNull();
    expect(form).not.toBeNull();
    if (!username || !password || !form) throw new Error('Login form is missing');
    await act(async () => {
      setInput(username, 'admin');
      setInput(password, 'correct-test-password');
    });
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  }

  it('does not request or show equipment before the session is confirmed', async () => {
    let resolveSession: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => new Promise((resolve) => {
      resolveSession = resolve;
    }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/equipment');
    expect(container.textContent).not.toContain('Список оргтехники');
    await act(async () => resolveSession?.(json({ code: 'UNAUTHENTICATED' }, 401)));
  });

  it('obtains CSRF before login, rotates it after login and confirms the session', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }))
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'authenticated-token' }))
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    await submitLogin();

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/session', '/api/auth/csrf', '/api/auth/login',
      '/api/auth/csrf', '/api/auth/session', '/api/equipment',
    ]);
    expect(fetchMock.mock.calls[2][1]).toMatchObject({
      method: 'POST', credentials: 'same-origin',
      headers: expect.objectContaining({ 'X-CSRF-Token': 'anonymous-token' }),
      body: JSON.stringify({ username: 'admin', password: 'correct-test-password' }),
    });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ credentials: 'same-origin' });
    expect(container.textContent).toContain('Оборудование не найдено');
  });

  it('restores a session and logs out using its CSRF token', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'session-token' }))
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ csrfToken: 'new-anonymous-token' }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain('Оборудование не найдено');
    const logout = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Выйти');
    expect(logout).toBeDefined();
    if (!logout) throw new Error('Logout button is missing');
    await act(async () => logout.click());
    expect(fetchMock.mock.calls[3][0]).toBe('/api/auth/logout');
    expect(fetchMock.mock.calls[3][1]).toMatchObject({
      method: 'POST', credentials: 'same-origin',
      headers: expect.objectContaining({ 'X-CSRF-Token': 'session-token' }),
    });
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });

  it('shows invalid credentials without displaying equipment', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }))
      .mockResolvedValueOnce(json({ code: 'INVALID_CREDENTIALS', message: 'Неверный логин или пароль.' }, 401));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    await submitLogin();
    expect(container.textContent).toContain('Неверный логин или пароль.');
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/equipment');
  });

  it('displays the server error when the login attempt limit is reached', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }))
      .mockResolvedValueOnce(json({ code: 'TOO_MANY_ATTEMPTS', message: 'Слишком много попыток входа.' }, 429));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    await submitLogin();
    expect(container.textContent).toContain('Слишком много попыток входа.');
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/equipment');
  });

  it('offers retry when session validation fails after successful login', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }))
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'session-token' }))
      .mockResolvedValueOnce(json({ code: 'DATABASE_UNAVAILABLE', message: 'База данных недоступна.' }, 503));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    await submitLogin();
    expect(container.textContent).toContain('База данных недоступна.');
    expect(container.textContent).toContain('Повторить');
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/equipment');
  });

  it('offers retry when a new anonymous session cannot be obtained after logout', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'session-token' }))
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const logout = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Выйти');
    if (!logout) throw new Error('Logout button is missing');
    await act(async () => logout.click());
    expect(container.textContent).toContain('Не удалось связаться с сервером');
    expect(container.textContent).toContain('Повторить');
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });

  it('keeps the session visible when logout is rejected', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'session-token' }))
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ code: 'CSRF_REJECTED', message: 'Не удалось подтвердить запрос.' }, 403))
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'refreshed-token' }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const logout = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Выйти');
    if (!logout) throw new Error('Logout button is missing');
    await act(async () => logout.click());
    expect(container.textContent).toContain('Не удалось подтвердить запрос.');
    expect(container.textContent).toContain('Оборудование не найдено');
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });

  it('returns to login if logout is rejected because the session expired', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'expired-token' }))
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ code: 'CSRF_REJECTED', message: 'Токен недействителен.' }, 403))
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const logout = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Выйти');
    if (!logout) throw new Error('Logout button is missing');
    await act(async () => logout.click());
    expect(container.textContent).toContain('Сессия истекла');
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });

  it('hides the list if access is revoked on an equipment request', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'session-token' }))
      .mockResolvedValueOnce(json({ code: 'FORBIDDEN', message: 'Доступ запрещён.' }, 403));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain('Доступ запрещён');
    expect(container.querySelector('input[type="search"]')).toBeNull();
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });

  it('hides equipment when the session expires during a list request', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'session-token' }))
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain('Сессия истекла');
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });

  it('removes previously loaded equipment when a later request reports an expired session', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'session-token' }))
      .mockResolvedValueOnce(json({ items: [{
        inventoryNumber: 'PR-001', name: 'Принтер', type: 'ПК', status: 'AVAILABLE',
        technicalState: 'FUNCTIONAL', currentLocation: null,
      }] }))
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain('PR-001');
    const search = container.querySelector<HTMLInputElement>('input[type="search"]');
    const form = search?.closest('form');
    if (!form) throw new Error('Search form is missing');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(container.textContent).toContain('Сессия истекла');
    expect(container.textContent).not.toContain('PR-001');
    expect(container.querySelector('input[type="search"]')).toBeNull();
  });

  it('shows access denied and never displays equipment for a forbidden session', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ code: 'FORBIDDEN', message: 'Доступ запрещён.' }, 403));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain('Доступ запрещён');
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/equipment');
  });

  it('shows a connection error rather than displaying protected content', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain('Не удалось связаться с сервером');
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });
});
