import { useCallback, useEffect, useState, type FormEvent } from 'react';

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

class ApiResponseError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) {
    super(message);
  }
}

interface Session {
  id: string;
  username: string;
  roles: string[];
}

type AuthState =
  | { kind: 'checking' }
  | { kind: 'anonymous'; csrf: string; message?: string }
  | { kind: 'authenticated'; csrf: string; session: Session }
  | { kind: 'forbidden'; message: string; csrf?: string }
  | { kind: 'error'; message: string };

const CONNECTION_ERROR = 'Не удалось связаться с сервером. Проверьте соединение и повторите попытку.';

async function authResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  if (!response.ok) {
    throw new ApiResponseError(
      getApiErrorMessage(body) ?? CONNECTION_ERROR,
      response.status,
      isRecord(body) && typeof body.code === 'string' ? body.code : undefined,
    );
  }
  return body;
}

async function getCsrf(): Promise<string> {
  const body = await authResponse(await fetch('/api/auth/csrf', { credentials: 'same-origin' }));
  if (!isRecord(body) || typeof body.csrfToken !== 'string' || !body.csrfToken) {
    throw new ApiResponseError(CONNECTION_ERROR);
  }
  return body.csrfToken;
}

async function getSession(): Promise<Session> {
  const body = await authResponse(await fetch('/api/auth/session', { credentials: 'same-origin' }));
  if (
    !isRecord(body) || typeof body.id !== 'string' || typeof body.username !== 'string'
    || !Array.isArray(body.roles) || !body.roles.every((role: unknown) => typeof role === 'string')
  ) {
    throw new ApiResponseError(CONNECTION_ERROR);
  }
  return { id: body.id, username: body.username, roles: body.roles };
}

function messageFor(error: unknown): string {
  return error instanceof ApiResponseError ? error.message : CONNECTION_ERROR;
}

export function App() {
  const [auth, setAuth] = useState<AuthState>({ kind: 'checking' });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    async function restore(): Promise<void> {
      try {
        const session = await getSession();
        const csrf = await getCsrf();
        if (active) setAuth({ kind: 'authenticated', session, csrf });
      } catch (error) {
        if (!active) return;
        if (error instanceof ApiResponseError && error.status === 401) {
          try {
            const csrf = await getCsrf();
            if (active) setAuth({ kind: 'anonymous', csrf });
          } catch (csrfError) {
            if (active) setAuth({ kind: 'error', message: messageFor(csrfError) });
          }
        } else if (error instanceof ApiResponseError && error.status === 403) {
          setAuth({ kind: 'forbidden', message: error.message });
        } else {
          setAuth({ kind: 'error', message: messageFor(error) });
        }
      }
    }
    void restore();
    return () => { active = false; };
  }, [retry]);

  const expireSession = useCallback(() => {
    setAuth({ kind: 'checking' });
    void getCsrf().then(
      (csrf) => setAuth({ kind: 'anonymous', csrf, message: 'Сессия истекла. Войдите снова.' }),
      (error: unknown) => setAuth({ kind: 'error', message: messageFor(error) }),
    );
  }, []);

  const denyAccess = useCallback(() => {
    setAuth((previous) => ({
      kind: 'forbidden',
      message: 'Доступ запрещён.',
      csrf: previous.kind === 'authenticated' ? previous.csrf : undefined,
    }));
  }, []);

  async function login(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (auth.kind !== 'anonymous' || busy) return;
    setBusy(true);
    setActionError(null);
    let loggedIn = false;
    try {
      await authResponse(await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': auth.csrf },
        body: JSON.stringify({ username, password }),
      }));
      loggedIn = true;
      setPassword('');
      const csrf = await getCsrf();
      const session = await getSession();
      setAuth({ kind: 'authenticated', csrf, session });
    } catch (error) {
      if (loggedIn) {
        setAuth({ kind: 'error', message: messageFor(error) });
        return;
      }
      if (error instanceof ApiResponseError && error.code === 'CSRF_REJECTED') {
        try {
          const csrf = await getCsrf();
          setAuth({ kind: 'anonymous', csrf });
        } catch (csrfError) {
          setAuth({ kind: 'error', message: messageFor(csrfError) });
        }
      }
      setActionError(messageFor(error));
    } finally {
      setBusy(false);
    }
  }

  async function logout(): Promise<void> {
    if ((auth.kind !== 'authenticated' && auth.kind !== 'forbidden') || busy) return;
    setBusy(true);
    setActionError(null);
    let loggedOut = false;
    try {
      const csrf = auth.csrf ?? await getCsrf();
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-CSRF-Token': csrf },
      });
      if (!response.ok) await authResponse(response);
      loggedOut = true;
      setAuth({ kind: 'checking' });
      const anonymousCsrf = await getCsrf();
      setAuth({ kind: 'anonymous', csrf: anonymousCsrf });
    } catch (error) {
      if (loggedOut) {
        setAuth({ kind: 'error', message: messageFor(error) });
      } else if (error instanceof ApiResponseError && error.code === 'CSRF_REJECTED') {
        setAuth({ kind: 'checking' });
        try {
          const session = await getSession();
          const csrf = await getCsrf();
          setAuth({ kind: 'authenticated', session, csrf });
          setActionError(error.message);
        } catch (sessionError) {
          if (sessionError instanceof ApiResponseError && sessionError.status === 401) {
            try {
              const csrf = await getCsrf();
              setAuth({ kind: 'anonymous', csrf, message: 'Сессия истекла. Войдите снова.' });
            } catch (csrfError) {
              setAuth({ kind: 'error', message: messageFor(csrfError) });
            }
          } else if (sessionError instanceof ApiResponseError && sessionError.status === 403) {
            setAuth({ kind: 'forbidden', message: sessionError.message });
          } else {
            setAuth({ kind: 'error', message: messageFor(sessionError) });
          }
        }
      } else {
        setActionError(messageFor(error));
      }
    } finally {
      setBusy(false);
    }
  }

  if (auth.kind === 'authenticated') {
    return (
      <>
        <div className="session-bar">
          <span>{auth.session.username}</span>
          <button type="button" onClick={() => void logout()} disabled={busy}>Выйти</button>
          {actionError && <p role="alert" className="error-message">{actionError}</p>}
        </div>
        <EquipmentList onSessionExpired={expireSession} onAccessDenied={denyAccess} />
      </>
    );
  }

  return (
    <main className="page-shell">
      <header className="page-header"><h1>Учёт оргтехники</h1></header>
      {auth.kind === 'checking' && <p role="status">Проверка сессии…</p>}
      {auth.kind === 'error' && (
        <section>
          <p role="alert" className="error-message">{auth.message}</p>
          <button type="button" onClick={() => { setAuth({ kind: 'checking' }); setRetry((value) => value + 1); }}>
            Повторить
          </button>
        </section>
      )}
      {auth.kind === 'forbidden' && (
        <section>
          <p role="alert" className="error-message">{auth.message}</p>
          {actionError && <p role="alert" className="error-message">{actionError}</p>}
          <button type="button" onClick={() => void logout()} disabled={busy}>Выйти</button>
        </section>
      )}
      {auth.kind === 'anonymous' && (
        <section className="equipment-panel login-panel">
          <h2>Вход</h2>
          {auth.message && <p role="status">{auth.message}</p>}
          {actionError && <p role="alert" className="error-message">{actionError}</p>}
          <form className="login-form" onSubmit={(event) => void login(event)}>
            <label htmlFor="username">Имя пользователя</label>
            <input id="username" autoComplete="username" value={username}
              onChange={(event) => setUsername(event.currentTarget.value)} required />
            <label htmlFor="password">Пароль</label>
            <input id="password" type="password" autoComplete="current-password" value={password}
              onChange={(event) => setPassword(event.currentTarget.value)} required />
            <button type="submit" disabled={busy}>Войти</button>
          </form>
        </section>
      )}
    </main>
  );
}

export function EquipmentList({
  onSessionExpired,
  onAccessDenied,
}: {
  onSessionExpired: () => void;
  onAccessDenied: () => void;
}) {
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
        if (response.status === 401 || response.status === 403) {
          if (active) {
            if (response.status === 401) onSessionExpired();
            else onAccessDenied();
          }
          return;
        }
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
  }, [requestNumber, requestUrl, onSessionExpired, onAccessDenied]);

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
