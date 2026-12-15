// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { IssueRequest } from './issue-request-store';

const storage = vi.hoisted(() => ({ request: null as IssueRequest | null }));
vi.mock('./issue-request-store', () => ({
  readIssueRequest: async () => storage.request,
  reserveIssueRequest: async (request: IssueRequest) => {
    storage.request ??= request;
    return storage.request;
  },
  completeIssueRequest: async (_equipmentId: string, requestId: string) => {
    if (storage.request?.requestId !== requestId) throw new Error('Missing issue request');
    storage.request = null;
  },
}));

const equipmentId = '44444444-4444-4444-8444-444444444444';
const employeeId = '11111111-1111-4111-8111-111111111111';
const session = { id: 'user-id', username: 'admin', roles: ['Администратор'] };
const equipment = {
  id: equipmentId, inventoryNumber: 'PR-001', name: 'Принтер', type: 'Принтер',
  status: 'AVAILABLE', technicalState: 'FUNCTIONAL', currentLocation: 'Кабинет: 101',
  registeredAt: '2026-12-15T10:00:00.000Z',
};
const employee = { id: employeeId, surname: 'Иванов', firstName: 'Иван', patronymic: null };

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function sessionResponse(body = session): Response {
  return json(body, 200, { 'X-CSRF-Token': 'session-token' });
}

function button(container: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((item) => item.textContent === label);
  if (!found) throw new Error(`Button not found: ${label}`);
  return found;
}

describe('equipment issue', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    storage.request = null;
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

  async function openCard(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>) {
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<App />));
    await act(async () => button(container, 'PR-001').click());
  }

  function initialRequests(detail = equipment) {
    return vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(json({ items: [equipment] }))
      .mockResolvedValueOnce(json({ ...detail, operations: [] }));
  }

  async function openForm() {
    await act(async () => button(container, 'Выдать сотруднику').click());
  }

  async function fillAndSubmit() {
    const select = container.querySelector<HTMLSelectElement>('#issue-employee');
    const date = container.querySelector<HTMLInputElement>('#issue-return-at');
    if (!select || !date) throw new Error('Issue fields are missing');
    await act(async () => {
      select.value = employeeId;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(date, '2099-01-01T12:30');
      date.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const form = date.closest('form');
    if (!form) throw new Error('Issue form is missing');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  }

  it('issues to a selected employee with CSRF and reloads the card and history', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ equipmentId, operationId: 'operation-id', status: 'ISSUED' }, 201))
      .mockResolvedValueOnce(json({
        ...equipment, status: 'ISSUED', currentLocation: 'Сотрудник: Иванов Иван',
        operations: [{ id: 'operation-id', type: 'ISSUE', occurredAt: '2026-12-15T10:00:00.000Z' }],
      }));
    await openCard(fetchMock);
    await openForm();
    expect(container.textContent).toContain('Иванов Иван');
    await fillAndSubmit();
    expect(fetchMock.mock.calls[4]).toEqual([
      `/api/equipment/${equipmentId}/issue`,
      expect.objectContaining({
        method: 'POST', credentials: 'same-origin',
        headers: expect.objectContaining({ 'X-CSRF-Token': 'session-token' }),
        body: expect.any(String),
      }),
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body))).toEqual({
      employeeId, plannedReturnAt: new Date('2099-01-01T12:30').toISOString(), requestId: expect.any(String),
    });
    expect(fetchMock.mock.calls[5]?.[0]).toBe(`/api/equipment/${equipmentId}`);
    expect(fetchMock.mock.calls[5]?.[1]).toMatchObject({ cache: 'no-store' });
    expect(container.textContent).toContain('Выдана');
    expect(container.textContent).toContain('Сотрудник: Иванов Иван');
    expect(container.textContent).toContain('Выдача');
    expect(container.textContent).not.toContain('Выдать сотруднику');
  });

  it('updates the catalog after returning from a successful issue', async () => {
    const issued = { ...equipment, status: 'ISSUED', currentLocation: 'Сотрудник: Иванов Иван' };
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ equipmentId, operationId: 'operation-id', status: 'ISSUED' }, 201))
      .mockResolvedValueOnce(json({ ...issued, operations: [] }))
      .mockResolvedValueOnce(json({ items: [issued] }));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    await act(async () => button(container, 'Вернуться к списку').click());
    expect(container.textContent).toContain('Выдана');
    expect(container.textContent).toContain('Сотрудник: Иванов Иван');
    expect(fetchMock.mock.calls[6]?.[0]).toBe('/api/equipment');
    expect(fetchMock.mock.calls[6]?.[1]).toMatchObject({ cache: 'no-store' });
  });

  it('prevents leaving the card while the issue request is pending', async () => {
    let resolveIssue!: (response: Response) => void;
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveIssue = resolve; }))
      .mockResolvedValueOnce(json({ ...equipment, status: 'ISSUED', operations: [] }));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(button(container, 'Вернуться к списку').disabled).toBe(true);
    await act(async () => resolveIssue(json({ equipmentId, operationId: 'operation-id', status: 'ISSUED' }, 201)));
    expect(button(container, 'Вернуться к списку').disabled).toBe(false);
  });

  it('prevents logout while an issue request is pending', async () => {
    let resolveIssue!: (response: Response) => void;
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveIssue = resolve; }))
      .mockResolvedValueOnce(json({ ...equipment, status: 'ISSUED', operations: [] }));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(button(container, 'Выйти').disabled).toBe(true);
    await act(async () => resolveIssue(json({ equipmentId, operationId: 'operation-id', status: 'ISSUED' }, 201)));
    expect(button(container, 'Выйти').disabled).toBe(false);
  });

  it('cancels without sending an issue request', async () => {
    const fetchMock = initialRequests().mockResolvedValueOnce(json({ items: [employee] }));
    await openCard(fetchMock);
    await openForm();
    await act(async () => button(container, 'Отмена').click());
    expect(container.querySelector('form')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(container.textContent).toContain('PR-001');
  });

  it('shows an empty employee list without permitting submission', async () => {
    const fetchMock = initialRequests().mockResolvedValueOnce(json({ items: [] }));
    await openCard(fetchMock);
    await openForm();
    expect(container.textContent).toContain('Нет работающих сотрудников');
    expect(button(container, 'Подтвердить выдачу').disabled).toBe(true);
  });

  it('reports employee loading errors and permits retry', async () => {
    const fetchMock = initialRequests()
      .mockRejectedValueOnce(new TypeError('network error'))
      .mockResolvedValueOnce(json({ items: [employee] }));
    await openCard(fetchMock);
    await openForm();
    expect(container.textContent).toContain('Не удалось загрузить сотрудников');
    await act(async () => button(container, 'Повторить загрузку').click());
    expect(container.textContent).toContain('Иванов Иван');
  });

  it('shows the server conflict and preserves the form', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ code: 'EMPLOYEE_NOT_WORKING', message: 'Сотрудник больше не работает.' }, 409));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Сотрудник больше не работает.');
    expect(container.querySelector<HTMLSelectElement>('#issue-employee')?.value).toBe(employeeId);
  });

  it('reports an unknown result after a connection loss and prevents another submission', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockRejectedValueOnce(new TypeError('network error'));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Результат выдачи неизвестен');
    expect(container.textContent).toContain('Проверьте карточку');
    expect(container.textContent).not.toContain('Оборудование выдано.');
    expect(container.querySelector('#issue-employee')).toBeNull();
    expect(button(container, 'Повторить запрос выдачи').disabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('treats a database failure during issue as an unknown result', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ code: 'DATABASE_UNAVAILABLE', message: 'База недоступна.' }, 503))
      .mockResolvedValueOnce(json({ ...equipment, operations: [] }));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Результат выдачи неизвестен');
    await act(async () => button(container, 'Проверить карточку').click());
    expect(fetchMock.mock.calls[5]?.[0]).toBe(`/api/equipment/${equipmentId}`);
    expect(container.textContent).toContain('Открыть незавершённый запрос');
  });

  it('treats an internal server error during issue as an unknown result', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ code: 'INTERNAL_ERROR', message: 'Не удалось выполнить запрос.' }, 500));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Результат выдачи неизвестен');
    expect(container.textContent).not.toContain('Оборудование выдано.');
    expect(container.textContent).not.toContain('Кабинет: 101');
    expect(container.querySelector('#issue-employee')).toBeNull();
  });

  it('does not show an earlier success message for a later uncertain issue', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ equipmentId, operationId: 'operation-id', status: 'ISSUED' }, 201))
      .mockResolvedValueOnce(json({ ...equipment, operations: [] }))
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ code: 'INTERNAL_ERROR', message: 'Не удалось выполнить запрос.' }, 500));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Оборудование выдано.');
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Результат выдачи неизвестен');
    expect(container.textContent).not.toContain('Оборудование выдано.');
  });

  it('rechecks the card and catalog without using cached data after an unknown result', async () => {
    const issued = { ...equipment, status: 'ISSUED', currentLocation: 'Сотрудник: Иванов Иван' };
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ code: 'INTERNAL_ERROR', message: 'Не удалось выполнить запрос.' }, 500))
      .mockResolvedValueOnce(json({
        ...issued, operations: [{ id: 'operation-id', type: 'ISSUE', occurredAt: '2026-12-15T10:00:00.000Z' }],
      }))
      .mockResolvedValueOnce(json({ items: [issued] }));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Результат выдачи неизвестен');
    expect(container.textContent).not.toContain('Оборудование выдано.');
    await act(async () => button(container, 'Проверить карточку').click());
    expect(fetchMock.mock.calls[5]).toEqual([
      `/api/equipment/${equipmentId}`, expect.objectContaining({ cache: 'no-store' }),
    ]);
    expect(container.textContent).toContain('Выдана');
    expect(container.textContent).toContain('Сотрудник: Иванов Иван');
    expect(container.textContent).toContain('Выдача');
    expect(container.textContent).not.toContain('Оборудование выдано.');
    await act(async () => button(container, 'Вернуться к списку').click());
    expect(fetchMock.mock.calls[6]).toEqual(['/api/equipment', expect.objectContaining({ cache: 'no-store' })]);
    expect(container.textContent).toContain('Выдана');
    expect(container.textContent).toContain('Сотрудник: Иванов Иван');
    expect(container.textContent).not.toContain('Кабинет: 101');
  });

  it('requires a card refresh when another transaction made the equipment unavailable', async () => {
    const issued = { ...equipment, status: 'ISSUED', currentLocation: 'Сотрудник: Иванов Иван' };
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ code: 'EQUIPMENT_NOT_AVAILABLE', message: 'Оборудование недоступно для выдачи.' }, 409))
      .mockResolvedValueOnce(json({ ...issued, operations: [] }))
      .mockResolvedValueOnce(json({ items: [issued] }));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Оборудование недоступно для выдачи.');
    expect(container.textContent).not.toContain('Кабинет: 101');
    expect(button(container, 'Подтвердить выдачу').disabled).toBe(true);
    await act(async () => button(container, 'Проверить карточку').click());
    expect(container.textContent).toContain('Выдана');
    expect(container.textContent).not.toContain('Кабинет: 101');
    await act(async () => button(container, 'Вернуться к списку').click());
    expect(container.textContent).toContain('Выдана');
    expect(container.textContent).not.toContain('Кабинет: 101');
  });

  it('does not show stale card or catalog data when reloading fails', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ code: 'INTERNAL_ERROR', message: 'Не удалось выполнить запрос.' }, 500))
      .mockResolvedValueOnce(json({ code: 'DATABASE_UNAVAILABLE', message: 'База недоступна.' }, 503))
      .mockResolvedValueOnce(json({ code: 'DATABASE_UNAVAILABLE', message: 'База недоступна.' }, 503));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    await act(async () => button(container, 'Проверить карточку').click());
    expect(container.textContent).toContain('База недоступна.');
    expect(container.textContent).not.toContain('Кабинет: 101');
    expect(container.textContent).not.toContain('Выдать сотруднику');
    await act(async () => button(container, 'Вернуться к списку').click());
    expect(container.textContent).toContain('База недоступна.');
    expect(container.textContent).not.toContain('Кабинет: 101');
    expect(container.textContent).not.toContain('PR-001');
  });

  it('does not offer another issue when the card reload fails after a successful issue', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ equipmentId, operationId: 'operation-id', status: 'ISSUED' }, 201))
      .mockRejectedValueOnce(new TypeError('network error'));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Оборудование выдано.');
    expect(container.textContent).toContain('Не удалось загрузить карточку');
    expect(container.textContent).not.toContain('Выдать сотруднику');
  });

  it.each([
    ['another user', { ...session, id: 'other-user' }],
    ['changed roles', { ...session, roles: ['Бухгалтер'] }],
  ])('does not retry after CSRF rejection when another tab has %s', async (_label, changedSession) => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ code: 'CSRF_REJECTED', message: 'Ошибка проверки CSRF.' }, 403))
      .mockResolvedValueOnce(sessionResponse(changedSession));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Сессия или права доступа изменились');
    expect(fetchMock.mock.calls.filter(([url]) => url === `/api/equipment/${equipmentId}/issue`)).toHaveLength(1);
  });

  it('keeps the original request when the server detects a role change', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ items: [employee] }))
      .mockResolvedValueOnce(json({ code: 'SESSION_CHANGED', message: 'Сессия или права доступа изменились.' }, 403));
    await openCard(fetchMock);
    await openForm();
    await fillAndSubmit();
    expect(container.textContent).toContain('Сессия или права доступа изменились.');
    expect(container.textContent).toContain('Есть незавершённый запрос выдачи');
    expect(storage.request).not.toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url === `/api/equipment/${equipmentId}/issue`)).toHaveLength(1);
  });

  it('returns to login after the session expires while loading employees', async () => {
    const fetchMock = initialRequests()
      .mockResolvedValueOnce(json({ code: 'UNAUTHENTICATED', message: 'Сессия истекла.' }, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'anonymous-token' }));
    await openCard(fetchMock);
    await openForm();
    expect(container.textContent).toContain('Сессия истекла');
    expect(container.querySelector<HTMLInputElement>('input[autocomplete="username"]')).not.toBeNull();
  });

  it('does not offer issue for an accountant', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse({ ...session, roles: ['Бухгалтер'] }))
      .mockResolvedValueOnce(json({ items: [equipment] }))
      .mockResolvedValueOnce(json({ ...equipment, operations: [] }));
    await openCard(fetchMock);
    expect(container.textContent).not.toContain('Выдать сотруднику');
  });

  it('does not open a stored issue or change an accountant’s access to the card', async () => {
    storage.request = {
      equipmentId, actorUserId: 'other-user', roles: ['Администратор'], requestId: 'request-id',
      employeeId, plannedReturnAt: '2099-01-01T12:30:00Z', completed: false,
    };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sessionResponse({ ...session, roles: ['Бухгалтер'] }))
      .mockResolvedValueOnce(json({ items: [equipment] }))
      .mockResolvedValueOnce(json({ ...equipment, operations: [] }));
    await openCard(fetchMock);
    expect(container.textContent).toContain('PR-001');
    expect(container.textContent).not.toContain('Есть незавершённый запрос выдачи');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not offer issue for already issued equipment', async () => {
    const fetchMock = initialRequests({ ...equipment, status: 'ISSUED' });
    await openCard(fetchMock);
    expect(container.textContent).not.toContain('Выдать сотруднику');
  });
});
