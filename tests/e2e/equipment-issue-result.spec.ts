import { expect, test } from '@playwright/test';

const equipmentId = '44444444-4444-4444-8444-444444444444';
const employeeId = '11111111-1111-4111-8111-111111111111';
const session = { id: '22222222-2222-4222-8222-222222222222', username: 'admin', roles: ['Администратор'] };
const equipment = {
  id: equipmentId, inventoryNumber: 'PR-001', name: 'Принтер', type: 'Принтер',
  status: 'AVAILABLE', technicalState: 'FUNCTIONAL', currentLocation: 'Кабинет: 101',
  registeredAt: '2026-12-15T10:00:00.000Z',
};

test.use({
  baseURL: process.env.ISSUE_TEST_URL ?? 'http://127.0.0.1:5173',
  launchOptions: { executablePath: process.env.ISSUE_TEST_BROWSER },
});

test('recovers an unknown request after reload and retries the same UUID', async ({ page }) => {
  let firstRequest: Record<string, string> | undefined;
  let attempts = 0;
  await page.addInitScript(() => {
    Object.defineProperty(crypto, 'randomUUID', { value: undefined });
  });
  let issued = false;
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/session') {
      await route.fulfill({ json: session, headers: { 'X-CSRF-Token': 'test-token' } });
    } else if (url.pathname === '/api/equipment') {
      await route.fulfill({ json: { items: [equipment] } });
    } else if (url.pathname === `/api/equipment/${equipmentId}`) {
      await route.fulfill({ json: { ...equipment, status: issued ? 'ISSUED' : 'AVAILABLE', operations: [] } });
    } else if (url.pathname === '/api/equipment-issue/employees') {
      await route.fulfill({ json: { items: [{ id: employeeId, surname: 'Иванов', firstName: 'Иван', patronymic: null }] } });
    } else if (url.pathname === `/api/equipment/${equipmentId}/issue` && route.request().method() === 'POST') {
      attempts++;
      const body = route.request().postDataJSON() as Record<string, string>;
      if (attempts === 1) {
        firstRequest = body;
        await route.abort('failed');
      } else {
        expect(body).toEqual(firstRequest);
        issued = true;
        await route.fulfill({ status: 201, json: { equipmentId, operationId: 'operation-id', status: 'ISSUED' } });
      }
    } else if (url.pathname.startsWith(`/api/equipment/${equipmentId}/issue-requests/`)) {
      expect(url.pathname.endsWith(`/${firstRequest?.requestId}`)).toBe(true);
      await route.fulfill({ json: { state: 'NOT_FOUND' } });
    } else {
      throw new Error(`Unexpected API request: ${url.pathname}`);
    }
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'PR-001' }).click();
  await page.getByRole('button', { name: 'Выдать сотруднику' }).click();
  await page.locator('#issue-employee').selectOption(employeeId);
  await page.locator('#issue-return-at').fill('2099-01-01T12:30');
  await page.getByRole('button', { name: 'Подтвердить выдачу' }).click();
  await expect(page.getByRole('alert')).toContainText('Результат выдачи неизвестен');
  expect(firstRequest?.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  await page.reload();
  await page.getByRole('button', { name: 'PR-001' }).click();
  await expect(page.getByText('Есть незавершённый запрос выдачи')).toBeVisible();
  await page.getByRole('button', { name: 'Проверить результат выдачи' }).click();
  await expect(page.getByText('Результат выдачи неизвестен')).toBeVisible();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Повторить запрос выдачи' }).click();
  await expect(page.getByText('Оборудование выдано.')).toBeVisible();
  expect(attempts).toBe(2);
});

test('two tabs do not submit different requests for the same equipment', async ({ page, context }) => {
  let attempts = 0;
  await context.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/session') {
      await route.fulfill({ json: session, headers: { 'X-CSRF-Token': 'test-token' } });
    } else if (url.pathname === '/api/equipment') {
      await route.fulfill({ json: { items: [equipment] } });
    } else if (url.pathname === `/api/equipment/${equipmentId}`) {
      await route.fulfill({ json: { ...equipment, operations: [] } });
    } else if (url.pathname === '/api/equipment-issue/employees') {
      await route.fulfill({ json: { items: [{ id: employeeId, surname: 'Иванов', firstName: 'Иван', patronymic: null }] } });
    } else if (url.pathname === `/api/equipment/${equipmentId}/issue`) {
      attempts++;
      await route.abort('failed');
    } else {
      throw new Error(`Unexpected API request: ${url.pathname}`);
    }
  });
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.goto('/');
    await tab.getByRole('button', { name: 'PR-001' }).click();
    await tab.getByRole('button', { name: 'Выдать сотруднику' }).click();
    await tab.locator('#issue-employee').selectOption(employeeId);
    await tab.locator('#issue-return-at').fill('2099-01-01T12:30');
  }
  await Promise.all([page, other].map((tab) => tab.getByRole('button', { name: 'Подтвердить выдачу' }).click()));
  await expect(page.getByText('Есть незавершённый запрос выдачи')).toBeVisible();
  await expect(other.getByText('Есть незавершённый запрос выдачи')).toBeVisible();
  expect(attempts).toBe(1);
});

test('confirms a committed issue after reload even when the equipment is already issued', async ({ page }) => {
  const requestId = '55555555-5555-4555-8555-555555555555';
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/session') {
      await route.fulfill({ json: session, headers: { 'X-CSRF-Token': 'test-token' } });
    } else if (url.pathname === '/api/equipment') {
      await route.fulfill({ json: { items: [equipment] } });
    } else if (url.pathname === `/api/equipment/${equipmentId}`) {
      await route.fulfill({ json: { ...equipment, status: 'ISSUED', operations: [] } });
    } else if (url.pathname === '/api/equipment-issue/employees') {
      await route.fulfill({ json: { items: [] } });
    } else if (url.pathname === `/api/equipment/${equipmentId}/issue-requests/${requestId}`) {
      await route.fulfill({ json: { state: 'SUCCEEDED', equipmentId, operationId: 'operation-id' } });
    } else {
      throw new Error(`Unexpected API request: ${url.pathname}`);
    }
  });
  await page.goto('/');
  await page.evaluate(async ({ equipmentId, employeeId, requestId, session }) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('orgtehnika-equipment-issues', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('requests', { keyPath: 'equipmentId' });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('requests', 'readwrite');
        tx.objectStore('requests').put({
          equipmentId, employeeId, requestId, actorUserId: session.id, roles: session.roles,
          plannedReturnAt: '2099-01-01T12:30:00Z', completed: false,
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, { equipmentId, employeeId, requestId, session });
  await page.reload();
  await page.getByRole('button', { name: 'PR-001' }).click();
  await expect(page.getByText('Есть незавершённый запрос выдачи')).toBeVisible();
  await page.getByRole('button', { name: 'Проверить результат выдачи' }).click();
  await expect(page.getByText('Оборудование выдано.')).toBeVisible();
});

test('disables issue when IndexedDB is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: undefined });
  });
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/session') {
      await route.fulfill({ json: session, headers: { 'X-CSRF-Token': 'test-token' } });
    } else if (url.pathname === '/api/equipment') {
      await route.fulfill({ json: { items: [equipment] } });
    } else if (url.pathname === `/api/equipment/${equipmentId}`) {
      await route.fulfill({ json: { ...equipment, operations: [] } });
    } else {
      throw new Error(`Unexpected API request: ${url.pathname}`);
    }
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'PR-001' }).click();
  await expect(page.getByText('Не удалось открыть хранилище запросов. Выдача недоступна.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Выдать сотруднику' })).toHaveCount(0);
});

for (const changed of [
  { ...session, id: '33333333-3333-4333-8333-333333333333' },
  { ...session, roles: ['Администратор', 'Бухгалтер'] },
]) {
  test(`prevents retry after session or role change: ${changed.id} ${changed.roles.join(',')}`, async ({ page, context }) => {
    let activeSession = session;
    let attempts = 0;
    await context.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/auth/session') {
        await route.fulfill({ json: activeSession, headers: { 'X-CSRF-Token': 'test-token' } });
      } else if (url.pathname === '/api/equipment') {
        await route.fulfill({ json: { items: [equipment] } });
      } else if (url.pathname === `/api/equipment/${equipmentId}`) {
        await route.fulfill({ json: { ...equipment, operations: [] } });
      } else if (url.pathname === '/api/equipment-issue/employees') {
        await route.fulfill({ json: { items: [{ id: employeeId, surname: 'Иванов', firstName: 'Иван', patronymic: null }] } });
      } else if (url.pathname === `/api/equipment/${equipmentId}/issue`) {
        attempts++;
        await route.abort('failed');
      } else {
        throw new Error(`Unexpected API request: ${url.pathname}`);
      }
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'PR-001' }).click();
    await page.getByRole('button', { name: 'Выдать сотруднику' }).click();
    await page.locator('#issue-employee').selectOption(employeeId);
    await page.locator('#issue-return-at').fill('2099-01-01T12:30');
    await page.getByRole('button', { name: 'Подтвердить выдачу' }).click();
    await expect(page.getByText('Есть незавершённый запрос выдачи')).toBeVisible();
    activeSession = changed;
    const other = await context.newPage();
    await other.goto('/');
    await other.getByRole('button', { name: 'PR-001' }).click();
    await expect(other.getByText('Есть незавершённый запрос выдачи')).toBeVisible();
    if (changed.id !== session.id) {
      await expect(other.getByText('Запрос создан другим пользователем. Повторная отправка недоступна.')).toBeVisible();
      await expect(other.getByRole('button', { name: 'Повторить запрос выдачи' })).toHaveCount(0);
    }
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Повторить запрос выдачи' }).click();
    await expect(page.getByText('Сессия или права доступа изменились. Повторите проверку.')).toBeVisible();
    expect(attempts).toBe(1);
  });
}
