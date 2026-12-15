// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EquipmentList } from './App';

const ignoreAccessChange = () => undefined;
function App() {
  return <EquipmentList onSessionExpired={ignoreAccessChange} onAccessDenied={ignoreAccessChange} />;
}

type EquipmentListItem = {
  inventoryNumber: string;
  name: string;
  type: string;
  status: string;
  technicalState: string;
  currentLocation: string | null;
  registeredAt: string;
};

const equipment: EquipmentListItem = {
  inventoryNumber: 'PR-001',
  name: 'Принтер',
  type: 'Лазерный принтер',
  status: 'AVAILABLE',
  technicalState: 'FUNCTIONAL',
  currentLocation: 'Кабинет: 101',
  registeredAt: '2026-12-15T10:00:00.000Z',
};

function listResponse(items: EquipmentListItem[]): Response {
  return new Response(
    JSON.stringify({
      items,
      page: 1,
      pageSize: 20,
      totalItems: items.length,
      totalPages: items.length === 0 ? 0 : 1,
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

describe('equipment list page', () => {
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

  it('renders the page title and equipment table', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      listResponse([equipment]),
    );
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<App />));

    expect(container.querySelector('h1')?.textContent).toBe('Учёт оргтехники');
    expect(fetchMock).toHaveBeenCalledWith('/api/equipment');
    expect(
      Array.from(container.querySelectorAll('thead th')).map((cell) =>
        cell.textContent?.trim(),
      ),
    ).toEqual([
      'Инвентарный номер',
      'Название',
      'Тип',
      'Статус',
      'Техническое состояние',
      'Местонахождение',
    ]);
    expect(container.textContent).toContain('PR-001');
    expect(container.textContent).toContain('Принтер');
    expect(container.textContent).toContain('Лазерный принтер');
    expect(container.textContent).toContain('Доступна');
    expect(container.textContent).toContain('Исправна');
    expect(container.textContent).toContain('Кабинет: 101');
  });

  it('shows a loading state while the list request is pending', async () => {
    let resolveResponse: (response: Response) => void = () => {
      throw new Error('The fetch response has not been awaited.');
    };
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveResponse = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<App />));

    expect(container.textContent).toContain('Загрузка списка оргтехники…');

    await act(async () => resolveResponse(listResponse([equipment])));
  });

  it('shows the API error instead of an empty result', async () => {
    const errorMessage =
      'База данных временно недоступна. Повторите попытку позже.';
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 'DATABASE_UNAVAILABLE',
          message: errorMessage,
        }),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<App />));

    expect(container.textContent).toContain(errorMessage);
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });

  it('shows a fallback error when the API error message is empty', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ code: 'DATABASE_UNAVAILABLE', message: '' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<App />));

    expect(container.textContent).toContain(
      'Не удалось загрузить список оборудования',
    );
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });

  it('shows a separate empty state when the API returns no equipment', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(listResponse([]));
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<App />));

    expect(container.textContent).toContain('Оборудование не найдено');
    expect(container.textContent).not.toContain('Не удалось загрузить список');
  });

  it('shows a dash when an equipment item has no current location', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(listResponse([{ ...equipment, currentLocation: null }]));
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<App />));

    expect(container.textContent).toContain('—');
  });

  it('submits the search term to the existing list API', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(listResponse([]))
      .mockResolvedValueOnce(listResponse([equipment]));
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<App />));

    const searchInput =
      container.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    if (!searchInput) {
      return;
    }

    const searchForm = container.querySelector('form');
    expect(searchForm).not.toBeNull();
    if (!searchForm) {
      return;
    }
    expect(
      container
        .querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.textContent?.trim(),
    ).toBe('Найти');

    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      if (!setValue) {
        throw new Error('The input value setter is unavailable.');
      }
      setValue.call(searchInput, 'PR-001');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      searchForm.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      '/api/equipment?search=PR-001',
    );
  });

  it('submits an empty search without adding a search parameter', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(listResponse([]))
      .mockResolvedValueOnce(listResponse([]));
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<App />));

    const searchForm = container.querySelector('form');
    expect(searchForm).not.toBeNull();
    if (!searchForm) {
      return;
    }

    await act(async () => {
      searchForm.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/equipment');
  });

  it('shows a fallback message when the server cannot be reached', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<App />));

    expect(container.textContent).toContain(
      'Не удалось загрузить список оборудования',
    );
    expect(container.textContent).not.toContain('Оборудование не найдено');
  });
});
