import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EquipmentRegistration } from './EquipmentRegistration';
import { EquipmentIssue } from './EquipmentIssue';
import { readIssueRequest, type IssueRequest } from './issue-request-store';

interface EquipmentListItem {
  id: string;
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

interface EquipmentOperation extends Record<string, unknown> {
  id: string;
  type: string;
  occurredAt: string;
}

interface EquipmentDetails extends EquipmentListItem {
  registeredAt: string;
  operations: EquipmentOperation[];
  description?: string | null;
  writeoffDecision?: { id: string; reason: string; decidedAt: string; approvedByUserId: string } | null;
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

const OPERATION_LABELS: Record<string, string> = {
  REGISTRATION: 'Регистрация',
  ISSUE: 'Выдача',
  RETURN: 'Возврат',
  TRANSFER: 'Перемещение',
  REPAIR_SEND: 'Отправка в ремонт',
  REPAIR_COMPLETION: 'Завершение ремонта',
  STATE_CHECK: 'Проверка технического состояния',
  DATA_CHANGE: 'Изменение учётных данных',
  WRITE_OFF: 'Списание',
};

const OPERATION_FIELDS = [
  ['actorUserId', 'Автор (ID)'],
  ['fromLocationType', 'Тип прежнего местонахождения'],
  ['fromLocationId', 'ID прежнего местонахождения'],
  ['fromLocationLabel', 'Откуда'],
  ['toLocationType', 'Тип нового местонахождения'],
  ['toLocationId', 'ID нового местонахождения'],
  ['toLocationLabel', 'Куда'],
  ['statusBefore', 'Статус до'],
  ['statusAfter', 'Статус после'],
  ['technicalStateBefore', 'Техническое состояние до'],
  ['technicalStateAfter', 'Техническое состояние после'],
  ['nameBefore', 'Наименование до'],
  ['nameAfter', 'Наименование после'],
  ['typeBefore', 'Тип до'],
  ['typeAfter', 'Тип после'],
  ['descriptionBefore', 'Описание до'],
  ['descriptionAfter', 'Описание после'],
  ['reason', 'Причина'],
  ['comment', 'Комментарий'],
  ['plannedReturnAt', 'Плановая дата возврата'],
  ['repairResult', 'Результат ремонта'],
  ['writeoffDecisionId', 'Решение о списании (ID)'],
] as const;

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

async function getSession(): Promise<{ session: Session; csrf: string }> {
  const response = await fetch('/api/auth/session', { credentials: 'same-origin' });
  const body = await authResponse(response);
  const csrf = response.headers.get('X-CSRF-Token');
  if (
    !isRecord(body) || typeof body.id !== 'string' || typeof body.username !== 'string'
    || !Array.isArray(body.roles) || !body.roles.every((role: unknown) => typeof role === 'string')
    || !csrf
  ) {
    throw new ApiResponseError(CONNECTION_ERROR);
  }
  return { session: { id: body.id, username: body.username, roles: body.roles }, csrf };
}

function messageFor(error: unknown): string {
  return error instanceof ApiResponseError ? error.message : CONNECTION_ERROR;
}

export function App() {
  const [auth, setAuth] = useState<AuthState>({ kind: 'checking' });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [issuePending, setIssuePending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    async function restore(): Promise<void> {
      try {
        const { session, csrf } = await getSession();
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

  const refreshRegistrationSession = useCallback(async (): Promise<boolean> => {
    try {
      const { session, csrf } = await getSession();
      setAuth((previous) => {
        if (previous.kind !== 'authenticated') return previous;
        if (
          previous.session.id !== session.id
          || previous.session.roles.length !== session.roles.length
          || previous.session.roles.some((role) => !session.roles.includes(role))
        ) {
          return { kind: 'error', message: 'Сессия или права доступа изменились. Повторите проверку.' };
        }
        return { kind: 'authenticated', session, csrf };
      });
      return true;
    } catch (error) {
      if (error instanceof ApiResponseError && error.status === 401) {
        expireSession();
        return false;
      }
      if (error instanceof ApiResponseError && error.status === 403) {
        denyAccess();
        return false;
      }
      throw error;
    }
  }, [expireSession, denyAccess]);

  const verifyIssueSession = useCallback(async (actorUserId: string, roles: string[]): Promise<string | null> => {
    try {
      const current = await getSession();
      if (current.session.id !== actorUserId || current.session.roles.length !== roles.length
          || current.session.roles.some((role) => !roles.includes(role))) {
        setAuth({ kind: 'error', message: 'Сессия или права доступа изменились. Повторите проверку.' });
        return null;
      }
      setAuth((previous) => previous.kind === 'authenticated'
        && previous.session.id === current.session.id
        && previous.session.roles.length === current.session.roles.length
        && previous.session.roles.every((role) => current.session.roles.includes(role))
        ? { kind: 'authenticated', session: current.session, csrf: current.csrf } : previous);
      return current.csrf;
    } catch (error) {
      if (error instanceof ApiResponseError && error.status === 401) {
        expireSession();
        return null;
      }
      if (error instanceof ApiResponseError && error.status === 403) {
        denyAccess();
        return null;
      }
      throw error;
    }
  }, [expireSession, denyAccess]);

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
      const { session, csrf } = await getSession();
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
          const { session, csrf } = await getSession();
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
          <button type="button" onClick={() => void logout()} disabled={busy || issuePending}>Выйти</button>
          {actionError && <p role="alert" className="error-message">{actionError}</p>}
        </div>
        <EquipmentList
          onSessionExpired={expireSession}
          onAccessDenied={denyAccess}
          csrf={auth.csrf}
          roles={auth.session.roles}
          actorUserId={auth.session.id}
          onVerifyIssueSession={verifyIssueSession}
          onRefreshSession={refreshRegistrationSession}
          onIssuePendingChange={setIssuePending}
        />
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
  csrf,
  roles = [],
  actorUserId,
  onVerifyIssueSession,
  onRefreshSession,
  onIssuePendingChange,
}: {
  onSessionExpired: () => void;
  onAccessDenied: () => void;
  csrf?: string;
  roles?: string[];
  actorUserId?: string;
  onVerifyIssueSession?: (actorUserId: string, roles: string[]) => Promise<string | null>;
  onRefreshSession?: () => Promise<boolean>;
  onIssuePendingChange?: (pending: boolean) => void;
}) {
  const [items, setItems] = useState<EquipmentListItem[]>([]);
  const [searchValue, setSearchValue] = useState('');
  const [requestUrl, setRequestUrl] = useState('/api/equipment');
  const [requestNumber, setRequestNumber] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [listStale, setListStale] = useState(false);

  useEffect(() => {
    let active = true;

    async function loadEquipment(): Promise<void> {
      try {
        const response = await fetch(requestUrl, { cache: 'no-store' });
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

  if (selectedId) {
    return (
      <EquipmentDetailsView
        id={selectedId}
        onBack={() => {
          setSelectedId(null);
          if (listStale) {
            setListStale(false);
            setLoading(true);
            setError(null);
            setRequestNumber((number) => number + 1);
          }
        }}
        onMayHaveChanged={() => setListStale(true)}
        onIssuePendingChange={onIssuePendingChange}
        onSessionExpired={onSessionExpired}
        onAccessDenied={onAccessDenied}
        csrf={csrf}
        roles={roles}
        actorUserId={actorUserId}
        onVerifyIssueSession={onVerifyIssueSession}
        onRefreshSession={onRefreshSession}
      />
    );
  }

  return (
    <main className="page-shell">
      <header className="page-header">
        <p className="page-eyebrow">Организация · инвентарный каталог</p>
        <h1>Учёт оргтехники</h1>
      </header>

      <section className="equipment-panel" aria-label="Список оргтехники">
        {csrf && onRefreshSession && roles.some((role) => role === 'Администратор' || role === 'Ответственный за оргтехнику') && (
          <div className="catalog-actions">
            <button type="button" onClick={() => { setRegistered(false); setRegistering(true); }}>Добавить оборудование</button>
          </div>
        )}
        {registered && <p className="feedback-message" role="status">Оборудование зарегистрировано.</p>}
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
                  <tr key={item.id}>
                    <td className="inventory-number">
                      <button type="button" className="inventory-link" onClick={() => setSelectedId(item.id)}>
                        {item.inventoryNumber}
                      </button>
                    </td>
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
      {registering && csrf && onRefreshSession && (
        <EquipmentRegistration
          csrf={csrf}
          onRefreshSession={onRefreshSession}
          onClose={() => setRegistering(false)}
          onRegistered={() => {
            setRegistering(false);
            setRegistered(true);
            setLoading(true);
            setError(null);
            setRequestNumber((number) => number + 1);
          }}
          onSessionExpired={onSessionExpired}
          onAccessDenied={onAccessDenied}
        />
      )}
    </main>
  );
}

function EquipmentDetailsView({
  id, onBack, onMayHaveChanged, onIssuePendingChange, onSessionExpired, onAccessDenied, csrf, roles, actorUserId,
  onVerifyIssueSession, onRefreshSession,
}: {
  id: string;
  onBack: () => void;
  onMayHaveChanged: () => void;
  onIssuePendingChange?: (pending: boolean) => void;
  onSessionExpired: () => void;
  onAccessDenied: () => void;
  csrf?: string;
  roles: string[];
  actorUserId?: string;
  onVerifyIssueSession?: (actorUserId: string, roles: string[]) => Promise<string | null>;
  onRefreshSession?: () => Promise<boolean>;
}) {
  const [details, setDetails] = useState<EquipmentDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [issuing, setIssuing] = useState(false);
  const [issuePending, setIssuePending] = useState(false);
  const [issued, setIssued] = useState(false);
  const [detailsStale, setDetailsStale] = useState(false);
  const [requestNumber, setRequestNumber] = useState(0);
  const [storedIssue, setStoredIssue] = useState<IssueRequest | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const canIssue = roles.some((role) => role === 'Администратор' || role === 'Ответственный за оргтехнику');

  useEffect(() => {
    if (!actorUserId || !onVerifyIssueSession || !canIssue) {
      setStoredIssue(null);
      setIssuing(false);
      setStorageReady(false);
      return;
    }
    let active = true;
    readIssueRequest(id).then((request) => {
      if (!active) return;
      setStoredIssue(request);
      if (request) setIssuing(true);
      setStorageReady(true);
    }, () => {
      if (active) setStorageError('Не удалось открыть хранилище запросов. Выдача недоступна.');
    });
    return () => { active = false; };
  }, [id, actorUserId, onVerifyIssueSession, canIssue]);

  useEffect(() => {
    let active = true;
    async function load(): Promise<void> {
      try {
        const response = await fetch(`/api/equipment/${encodeURIComponent(id)}`, { credentials: 'same-origin', cache: 'no-store' });
        if (response.status === 401 || response.status === 403) {
          if (active) {
            if (response.status === 401) onSessionExpired();
            else onAccessDenied();
          }
          return;
        }
        const body: unknown = await response.json();
        if (!response.ok) throw new ApiResponseError(getApiErrorMessage(body) ?? 'Не удалось загрузить карточку оборудования.');
        if (!isEquipmentDetails(body) || body.id !== id) throw new ApiResponseError('Не удалось загрузить карточку оборудования.');
        if (active) setDetails(body);
      } catch (reason) {
        if (active) setError(reason instanceof ApiResponseError ? reason.message : 'Не удалось загрузить карточку. Проверьте соединение и повторите попытку.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [id, onSessionExpired, onAccessDenied, requestNumber]);

  function reloadCard(confirmed: boolean): void {
    setIssuing(false);
    setIssued(confirmed);
    setDetails(null);
    setDetailsStale(false);
    setError(null);
    setLoading(true);
    setRequestNumber((number) => number + 1);
  }

  return (
    <main className="page-shell">
      <header className="page-header"><h1>Карточка оргтехники</h1></header>
      <section className="equipment-panel equipment-details">
        <button type="button" onClick={onBack} disabled={issuePending}>Вернуться к списку</button>
        {issued && <p role="status">Оборудование выдано.</p>}
        {loading && <p role="status">Загрузка карточки…</p>}
        {error && <p role="alert" className="error-message">{error}</p>}
        {storageError && <p role="alert" className="error-message">{storageError}</p>}
        {details && (
          <>
            <h2>{details.inventoryNumber} — {details.name}</h2>
            {!issuing && storedIssue && (
              <button type="button" onClick={() => setIssuing(true)}>Открыть незавершённый запрос</button>
            )}
            {!issuing && !storedIssue && storageReady && details.status === 'AVAILABLE' && csrf && onRefreshSession
              && canIssue && (
              <button type="button" onClick={() => { setIssued(false); setIssuing(true); }}>Выдать сотруднику</button>
            )}
            {issuing && csrf && onRefreshSession && actorUserId && onVerifyIssueSession && (
              <EquipmentIssue
                equipmentId={id}
                csrf={csrf}
                actorUserId={actorUserId}
                roles={roles}
                storedIssue={storedIssue}
                onStoredIssueChange={setStoredIssue}
                onVerifySession={onVerifyIssueSession}
                onClose={() => setIssuing(false)}
                onIssued={() => reloadCard(true)}
                onCheckCard={() => reloadCard(false)}
                onMayHaveChanged={() => {
                  setDetailsStale(true);
                  onMayHaveChanged();
                }}
                onPendingChange={(pending) => {
                  setIssuePending(pending);
                  onIssuePendingChange?.(pending);
                }}
                onSessionExpired={onSessionExpired}
                onAccessDenied={onAccessDenied}
                onRefreshSession={onRefreshSession}
              />
            )}
            {!detailsStale && <>
            <dl>
              <dt>Тип</dt><dd>{details.type}</dd>
              <dt>Статус</dt><dd>{STATUS_LABELS[details.status] ?? details.status}</dd>
              <dt>Техническое состояние</dt><dd>{TECHNICAL_STATE_LABELS[details.technicalState] ?? details.technicalState}</dd>
              <dt>Местонахождение</dt><dd>{details.currentLocation ?? '—'}</dd>
              <dt>Дата регистрации</dt><dd>{new Date(details.registeredAt).toLocaleString('ru-RU')}</dd>
              {'description' in details && <><dt>Описание</dt><dd>{details.description ?? '—'}</dd></>}
            </dl>
            {details.writeoffDecision && (
              <>
                <h3>Решение о списании</h3>
                <dl>
                  <dt>ID</dt><dd>{details.writeoffDecision.id}</dd>
                  <dt>Причина</dt><dd>{details.writeoffDecision.reason}</dd>
                  <dt>Дата</dt><dd>{new Date(details.writeoffDecision.decidedAt).toLocaleString('ru-RU')}</dd>
                  <dt>Утвердил (ID)</dt><dd>{details.writeoffDecision.approvedByUserId}</dd>
                </dl>
              </>
            )}
            <h3>История операций</h3>
            {details.operations.length === 0 ? <p>История операций пуста.</p> : (
              <ol>
                {details.operations.map((operation) => (
                  <li key={operation.id}>
                    <strong>{OPERATION_LABELS[operation.type] ?? operation.type}</strong>
                    {' — '}{new Date(operation.occurredAt).toLocaleString('ru-RU')}
                    <dl>
                      {OPERATION_FIELDS.map(([key, label]) => {
                        const value = operation[key];
                        if (typeof value !== 'string' || value === '') return null;
                        const display = key === 'statusBefore' || key === 'statusAfter'
                          ? STATUS_LABELS[value] ?? value
                          : key === 'technicalStateBefore' || key === 'technicalStateAfter'
                            ? TECHNICAL_STATE_LABELS[value] ?? value
                            : value;
                        return <div key={key}><dt>{label}</dt><dd>{display}</dd></div>;
                      })}
                    </dl>
                  </li>
                ))}
              </ol>
            )}
            </>}
          </>
        )}
      </section>
    </main>
  );
}

function isEquipmentDetails(value: unknown): value is EquipmentDetails {
  if (!isEquipmentListItem(value) || !isRecord(value) || !isDateString(value.registeredAt)
      || !Array.isArray(value.operations)) return false;
  if (value.description !== undefined && value.description !== null && typeof value.description !== 'string') return false;
  if (value.writeoffDecision !== undefined && value.writeoffDecision !== null) {
    const decision = value.writeoffDecision;
    if (!isRecord(decision) || typeof decision.id !== 'string' || typeof decision.reason !== 'string'
        || !isDateString(decision.decidedAt) || typeof decision.approvedByUserId !== 'string') return false;
  }
  return value.operations.every((operation: unknown) =>
    isRecord(operation) && typeof operation.id === 'string' && typeof operation.type === 'string'
    && isDateString(operation.occurredAt)
    && OPERATION_FIELDS.every(([key]) => operation[key] === undefined || operation[key] === null || typeof operation[key] === 'string'),
  );
}

function isDateString(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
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
    typeof value.id === 'string' &&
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
