import { useEffect, useState, type FormEvent } from 'react';

interface EquipmentListItem {
  inventoryNumber: string;
  name: string;
  type: string;
  status: string;
  technicalState: string;
  currentLocation: string | null;
}

interface EquipmentListResponse {
  items: EquipmentListItem[];
}

const STATUS_LABELS: Record<string, string> = {
  AVAILABLE: 'Доступна',
  ISSUED: 'Выдана',
  AWAITING_REPAIR: 'Ожидает ремонта',
  IN_REPAIR: 'В ремонте',
  WRITTEN_OFF: 'Списана',
};

const TECHNICAL_STATE_LABELS: Record<string, string> = {
  FUNCTIONAL: 'Исправна',
  DAMAGED: 'Повреждена',
  UNFUNCTIONAL: 'Неисправна',
};

const API_ERROR_MESSAGE =
  'Не удалось загрузить список оборудования. Проверьте соединение и повторите попытку.';

class ApiResponseError extends Error {}

export function App() {
  const [items, setItems] = useState<EquipmentListItem[]>([]);
  const [searchValue, setSearchValue] = useState('');
  const [requestUrl, setRequestUrl] = useState('/api/equipment');
  const [requestNumber, setRequestNumber] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    async function loadEquipment(): Promise<void> {
      try {
        const response = await fetch(requestUrl);
        const body: unknown = await response.json();

        if (!response.ok) {
          throw new ApiResponseError(
            getApiErrorMessage(body) ?? API_ERROR_MESSAGE,
          );
        }

        if (!isEquipmentListResponse(body)) {
          throw new ApiResponseError(API_ERROR_MESSAGE);
        }

        if (active) {
          setItems(body.items);
        }
      } catch (requestError) {
        if (active) {
          setError(
            requestError instanceof ApiResponseError
              ? requestError.message
              : API_ERROR_MESSAGE,
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadEquipment();

    return () => {
      active = false;
    };
  }, [requestNumber, requestUrl]);

  function submitSearch(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setItems([]);

    const parameters = new URLSearchParams();
    if (searchValue !== '') {
      parameters.set('search', searchValue);
    }

    const query = parameters.toString();
    setRequestUrl(query ? `/api/equipment?${query}` : '/api/equipment');
    setRequestNumber((number) => number + 1);
  }

  return (
    <main className="page-shell">
      <header className="page-header">
        <p className="page-eyebrow">Организация · инвентарный каталог</p>
        <h1>Учёт оргтехники</h1>
      </header>

      <section className="equipment-panel" aria-label="Список оргтехники">
        <form className="search-form" onSubmit={submitSearch}>
          <label htmlFor="equipment-search">
            Поиск по инвентарному номеру или названию
          </label>
          <div className="search-controls">
            <input
              autoComplete="off"
              id="equipment-search"
              onChange={(event) => setSearchValue(event.currentTarget.value)}
              placeholder="Например, PR-001 или Принтер"
              type="search"
              value={searchValue}
            />
            <button type="submit">Найти</button>
          </div>
        </form>

        {loading && (
          <p className="feedback-message" role="status">
            Загрузка списка оргтехники…
          </p>
        )}

        {error && (
          <p className="feedback-message error-message" role="alert">
            {error}
          </p>
        )}

        {!loading && !error && items.length === 0 && (
          <p className="feedback-message empty-message" role="status">
            Оборудование не найдено.
          </p>
        )}

        {!loading && !error && items.length > 0 && (
          <div className="table-scroll">
            <table className="equipment-table">
              <caption className="visually-hidden">
                Список оргтехники
              </caption>
              <thead>
                <tr>
                  <th scope="col">Инвентарный номер</th>
                  <th scope="col">Название</th>
                  <th scope="col">Тип</th>
                  <th scope="col">Статус</th>
                  <th scope="col">Техническое состояние</th>
                  <th scope="col">Местонахождение</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.inventoryNumber}>
                    <td className="inventory-number">{item.inventoryNumber}</td>
                    <td>{item.name}</td>
                    <td>{item.type}</td>
                    <td>{STATUS_LABELS[item.status] ?? item.status}</td>
                    <td>
                      {TECHNICAL_STATE_LABELS[item.technicalState] ??
                        item.technicalState}
                    </td>
                    <td>{item.currentLocation ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}

function isEquipmentListResponse(
  value: unknown,
): value is EquipmentListResponse {
  return (
    isRecord(value) &&
    Array.isArray(value.items) &&
    value.items.every(isEquipmentListItem)
  );
}

function isEquipmentListItem(value: unknown): value is EquipmentListItem {
  return (
    isRecord(value) &&
    typeof value.inventoryNumber === 'string' &&
    typeof value.name === 'string' &&
    typeof value.type === 'string' &&
    typeof value.status === 'string' &&
    typeof value.technicalState === 'string' &&
    (typeof value.currentLocation === 'string' ||
      value.currentLocation === null)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getApiErrorMessage(value: unknown): string | undefined {
  if (
    isRecord(value) &&
    typeof value.message === 'string' &&
    value.message.trim() !== ''
  ) {
    return value.message;
  }
  return undefined;
}
