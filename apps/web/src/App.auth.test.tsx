// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const session = { id: 'user-id', username: 'admin', roles: ['Администратор'] };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function sessionResponse(body: typeof session = session, csrf = 'session-token'): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
  });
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

  it('opens registration, creates a location and registers equipment with CSRF', async () => {
    const room = { id: '550e8400-e29b-41d4-a716-446655440000', name: '101' };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [], warehouses: [] }))
      .mockResolvedValueOnce(json(room, 201))
      .mockResolvedValueOnce(json({ rooms: [room], warehouses: [] }))
      .mockResolvedValueOnce(json({ id: 'equipment-id' }, 201))
      .mockResolvedValueOnce(json({ items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    expect(open).toBeDefined();
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(container.textContent).toContain('Нет активных кабинетов и складов');
    const locationName = container.querySelector<HTMLInputElement>('#new-location-name');
    if (!locationName) throw new Error('Location name is missing');
    await act(async () => setInput(locationName, '101'));
    const create = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Создать кабинет');
    if (!create) throw new Error('Create location button is missing');
    await act(async () => create.click());
    expect(fetchMock.mock.calls[3][1]).toMatchObject({
      method: 'POST', credentials: 'same-origin',
      headers: expect.objectContaining({ 'X-CSRF-Token': 'session-token' }),
      body: JSON.stringify({ name: '101' }),
    });
    const inventory = container.querySelector<HTMLInputElement>('#registration-inventory');
    const name = container.querySelector<HTMLInputElement>('#registration-name');
    const type = container.querySelector<HTMLInputElement>('#registration-type');
    const location = container.querySelector<HTMLSelectElement>('#registration-location');
    if (!inventory || !name || !type || !location) throw new Error('Registration fields are missing');
    await act(async () => {
      setInput(inventory, 'PR-002');
      setInput(name, 'Принтер');
      setInput(type, 'Принтер');
      location.value = `room:${room.id}`;
      location.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const form = inventory.closest('form');
    if (!form) throw new Error('Registration form is missing');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(fetchMock.mock.calls[5][0]).toBe('/api/equipment');
    expect(fetchMock.mock.calls[5][1]).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({ 'X-CSRF-Token': 'session-token' }),
      body: JSON.stringify({ inventoryNumber: 'PR-002', name: 'Принтер', type: 'Принтер', cabinetId: room.id }),
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(fetchMock.mock.calls[6][0]).toBe('/api/equipment');
  });

  it('does not show registration for an accountant', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse({ ...session, roles: ['Бухгалтер'] }))
      .mockResolvedValueOnce(json({ items: [] })));
    await act(async () => root.render(<App />));
    expect(container.textContent).not.toContain('Добавить оборудование');
  });

  it('registers equipment on a warehouse and reloads the current search', async () => {
    const warehouse = { id: '550e8400-e29b-41d4-a716-446655440000', name: 'Основной' };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [], warehouses: [warehouse] }))
      .mockResolvedValueOnce(json({ id: 'equipment-id' }, 201))
      .mockResolvedValueOnce(json({ items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const search = container.querySelector<HTMLInputElement>('#equipment-search');
    if (!search) throw new Error('Search is missing');
    await act(async () => setInput(search, 'PR'));
    const searchForm = search.closest('form');
    if (!searchForm) throw new Error('Search form is missing');
    await act(async () => searchForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    const inventory = container.querySelector<HTMLInputElement>('#registration-inventory');
    const name = container.querySelector<HTMLInputElement>('#registration-name');
    const type = container.querySelector<HTMLInputElement>('#registration-type');
    const location = container.querySelector<HTMLSelectElement>('#registration-location');
    if (!inventory || !name || !type || !location) throw new Error('Registration fields are missing');
    await act(async () => {
      setInput(inventory, 'PR-002');
      setInput(name, 'Принтер');
      setInput(type, 'Принтер');
      location.value = `warehouse:${warehouse.id}`;
      location.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const form = inventory.closest('form');
    if (!form) throw new Error('Registration form is missing');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(fetchMock.mock.calls[4][1]).toMatchObject({
      body: JSON.stringify({ inventoryNumber: 'PR-002', name: 'Принтер', type: 'Принтер', warehouseId: warehouse.id }),
    });
    expect(fetchMock.mock.calls[5][0]).toBe('/api/equipment?search=PR');
    expect(container.textContent).toContain('Оборудование зарегистрировано.');
  });

  it('preserves form data and shows the duplicate inventory error', async () => {
    const room = { id: '550e8400-e29b-41d4-a716-446655440000', name: '101' };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [room], warehouses: [] }))
      .mockResolvedValueOnce(json({ code: 'DUPLICATE_INVENTORY_NUMBER', message: 'Такой номер уже существует.' }, 409));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    const inventory = container.querySelector<HTMLInputElement>('#registration-inventory');
    const name = container.querySelector<HTMLInputElement>('#registration-name');
    const type = container.querySelector<HTMLInputElement>('#registration-type');
    const location = container.querySelector<HTMLSelectElement>('#registration-location');
    if (!inventory || !name || !type || !location) throw new Error('Registration fields are missing');
    await act(async () => {
      setInput(inventory, 'PR-002');
      setInput(name, 'Принтер');
      setInput(type, 'Принтер');
      location.value = `room:${room.id}`;
      location.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const form = inventory.closest('form');
    if (!form) throw new Error('Registration form is missing');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(container.textContent).toContain('Такой номер уже существует.');
    expect(inventory.value).toBe('PR-002');
    expect(name.value).toBe('Принтер');
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('reports an uncertain creation result after losing the connection', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [], warehouses: [] }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch')));
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    const locationName = container.querySelector<HTMLInputElement>('#new-location-name');
    if (!locationName) throw new Error('Location name is missing');
    await act(async () => setInput(locationName, '101'));
    const create = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Создать кабинет');
    if (!create) throw new Error('Create location button is missing');
    await act(async () => create.click());
    expect(container.textContent).toContain('Проверьте список мест перед повторной отправкой');
    expect(locationName.value).toBe('101');
  });

  it('returns to login when a CSRF rejection is caused by an expired session', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [], warehouses: [] }))
      .mockResolvedValueOnce(json({ code: 'CSRF_REJECTED', message: 'Ошибка CSRF.' }, 403))
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED', message: 'Сессия истекла.' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    const locationName = container.querySelector<HTMLInputElement>('#new-location-name');
    const create = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Создать кабинет');
    if (!locationName || !create) throw new Error('Location creation fields are missing');
    await act(async () => setInput(locationName, '101'));
    await act(async () => create.click());
    expect(fetchMock.mock.calls[4]?.[0]).toBe('/api/auth/session');
    expect(container.textContent).toContain('Сессия истекла. Войдите снова.');
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('does not submit as another user when a second tab changes the session during CSRF recovery', async () => {
    const otherSession = { ...session, id: 'other-user-id', username: 'other' };
    let activeSession = session;
    let sessionRequests = 0;
    let postRequests = 0;
    let createdByOther = false;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/auth/session') {
        sessionRequests += 1;
        const checked = activeSession;
        const response = new Response(JSON.stringify(checked), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': checked.id === session.id ? 'token-a' : 'token-b' },
        });
        if (sessionRequests === 2) activeSession = otherSession;
        return response;
      }
      if (path === '/api/auth/csrf') {
        return json({ csrfToken: activeSession.id === session.id ? 'token-a' : 'token-b' });
      }
      if (path === '/api/equipment') return json({ items: [] });
      if (path === '/api/equipment-registration-locations') return json({ rooms: [], warehouses: [] });
      if (path === '/api/equipment-registration-locations/rooms') {
        postRequests += 1;
        const requestToken = new Headers(init?.headers).get('X-CSRF-Token');
        if (postRequests > 1 && activeSession.id === otherSession.id && requestToken === 'token-b') {
          createdByOther = true;
          return json({ id: 'room-id', name: '101' }, 201);
        }
        return json({ code: 'CSRF_REJECTED', message: 'Ошибка CSRF.' }, 403);
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    const locationName = container.querySelector<HTMLInputElement>('#new-location-name');
    const create = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Создать кабинет');
    if (!locationName || !create) throw new Error('Location creation fields are missing');
    await act(async () => setInput(locationName, '101'));
    await act(async () => create.click());
    await act(async () => create.click());
    expect(createdByOther).toBe(false);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain('Сессия или права доступа изменились');
  });

  it('refreshes CSRF for an active session without repeating the failed operation', async () => {
    const room = { id: '550e8400-e29b-41d4-a716-446655440000', name: '101' };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse(session, 'old-token'))
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [], warehouses: [] }))
      .mockResolvedValueOnce(json({ code: 'CSRF_REJECTED', message: 'Ошибка CSRF.' }, 403))
      .mockResolvedValueOnce(sessionResponse(session, 'new-token'))
      .mockResolvedValueOnce(json(room, 201))
      .mockResolvedValueOnce(json({ rooms: [room], warehouses: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    const locationName = container.querySelector<HTMLInputElement>('#new-location-name');
    const create = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Создать кабинет');
    if (!locationName || !create) throw new Error('Location creation fields are missing');
    await act(async () => setInput(locationName, '101'));
    await act(async () => create.click());
    expect(fetchMock.mock.calls.slice(3).map(([url]) => url)).toEqual([
      '/api/equipment-registration-locations/rooms', '/api/auth/session',
    ]);
    expect(locationName.value).toBe('101');
    await act(async () => create.click());
    expect(fetchMock.mock.calls[5][1]).toMatchObject({
      headers: expect.objectContaining({ 'X-CSRF-Token': 'new-token' }),
    });
    const cancel = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Отмена');
    if (!cancel) throw new Error('Cancel button is missing');
    await act(async () => cancel.click());
    const logout = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Выйти');
    if (!logout) throw new Error('Logout button is missing');
    await act(async () => logout.click());
    expect(fetchMock.mock.calls[7][1]).toMatchObject({
      headers: expect.objectContaining({ 'X-CSRF-Token': 'new-token' }),
    });
  });

  it('hides protected data if roles change while recovering from CSRF rejection', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse(session, 'old-token'))
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [], warehouses: [] }))
      .mockResolvedValueOnce(json({ code: 'CSRF_REJECTED', message: 'Ошибка CSRF.' }, 403))
      .mockResolvedValueOnce(sessionResponse({ ...session, roles: ['Сотрудник'] }, 'new-token')));
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    const locationName = container.querySelector<HTMLInputElement>('#new-location-name');
    const create = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Создать кабинет');
    if (!locationName || !create) throw new Error('Location creation fields are missing');
    await act(async () => setInput(locationName, '101'));
    await act(async () => create.click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('[aria-label="Список оргтехники"]')).toBeNull();
    expect(container.textContent).toContain('Повторить');
  });

  it('retains form data if session verification fails after CSRF rejection', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse(session, 'old-token'))
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [], warehouses: [] }))
      .mockResolvedValueOnce(json({ code: 'CSRF_REJECTED', message: 'Ошибка CSRF.' }, 403))
      .mockResolvedValueOnce(json({ code: 'DATABASE_UNAVAILABLE', message: 'База данных недоступна.' }, 503));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    const locationName = container.querySelector<HTMLInputElement>('#new-location-name');
    const create = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Создать кабинет');
    if (!locationName || !create) throw new Error('Location creation fields are missing');
    await act(async () => setInput(locationName, '101'));
    await act(async () => create.click());
    expect(locationName.value).toBe('101');
    expect(container.textContent).toContain('Не удалось проверить сессию');
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('reloads locations after an uncertain creation without losing form fields', async () => {
    const room = { id: '550e8400-e29b-41d4-a716-446655440000', name: '101' };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [], warehouses: [] }))
      .mockRejectedValueOnce(new TypeError('Connection lost'))
      .mockResolvedValueOnce(json({ rooms: [room], warehouses: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    await act(async () => open.click());
    const inventory = container.querySelector<HTMLInputElement>('#registration-inventory');
    const locationName = container.querySelector<HTMLInputElement>('#new-location-name');
    const create = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Создать кабинет');
    if (!inventory || !locationName || !create) throw new Error('Registration fields are missing');
    await act(async () => { setInput(inventory, 'PR-002'); setInput(locationName, '101'); });
    await act(async () => create.click());
    const refresh = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Обновить список мест');
    expect(refresh).toBeDefined();
    if (!refresh) throw new Error('Location refresh button is missing');
    await act(async () => refresh.click());
    expect(inventory.value).toBe('PR-002');
    expect(locationName.value).toBe('101');
    expect(container.querySelector<HTMLSelectElement>('#registration-location')?.textContent).toContain('101');
    expect(fetchMock.mock.calls[4][0]).toBe('/api/equipment-registration-locations');
  });

  it('keeps keyboard focus in the dialog and restores it on close', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ rooms: [], warehouses: [] })));
    await act(async () => root.render(<App />));
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Добавить оборудование');
    if (!open) throw new Error('Registration button is missing');
    open.focus();
    await act(async () => open.click());
    const first = container.querySelector<HTMLInputElement>('#registration-inventory');
    const cancel = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Отмена');
    if (!first || !cancel) throw new Error('Registration fields are missing');
    expect(document.activeElement).toBe(first);
    const logout = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Выйти');
    if (!logout) throw new Error('Logout button is missing');
    logout.focus();
    expect(container.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true);
    cancel.focus();
    await act(async () => cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(first);
    first.focus();
    await act(async () => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(cancel);
    await act(async () => cancel.click());
    expect(document.activeElement).toBe(open);
  });

  it('obtains CSRF before login, rotates it after login and confirms the session', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }))
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(sessionResponse(session, 'authenticated-token'))
      .mockResolvedValueOnce(json({ items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    await submitLogin();

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/session', '/api/auth/csrf', '/api/auth/login',
      '/api/auth/session', '/api/equipment',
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
      .mockResolvedValueOnce(sessionResponse())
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
    expect(fetchMock.mock.calls[2][0]).toBe('/api/auth/logout');
    expect(fetchMock.mock.calls[2][1]).toMatchObject({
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
      .mockResolvedValueOnce(json({ code: 'DATABASE_UNAVAILABLE', message: 'База данных недоступна.' }, 503));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    await submitLogin();
    expect(container.textContent).toContain('База данных недоступна.');
    expect(container.textContent).toContain('Повторить');
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/equipment');
  });

  it('does not show protected data when the verified session has no CSRF token', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(json(session));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain('Не удалось связаться с сервером');
    expect(container.textContent).toContain('Повторить');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/session']);
  });

  it('offers retry when a new anonymous session cannot be obtained after logout', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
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
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ code: 'CSRF_REJECTED', message: 'Не удалось подтвердить запрос.' }, 403))
      .mockResolvedValueOnce(sessionResponse(session, 'refreshed-token'));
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
      .mockResolvedValueOnce(sessionResponse(session, 'expired-token'))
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
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ code: 'FORBIDDEN', message: 'Доступ запрещён.' }, 403));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain('Доступ запрещён');
    expect(container.querySelector('input[type="search"]')).toBeNull();
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });

  it('hides equipment when the session expires during a list request', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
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
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [{
        id: '44444444-4444-4444-8444-444444444444', inventoryNumber: 'PR-001', name: 'Принтер', type: 'ПК', status: 'AVAILABLE',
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
