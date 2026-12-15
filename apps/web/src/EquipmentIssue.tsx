import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { completeIssueRequest, reserveIssueRequest, type IssueRequest } from './issue-request-store';

type Employee = { id: string; surname: string; firstName: string; patronymic: string | null };

type Props = {
  equipmentId: string;
  csrf: string;
  actorUserId: string;
  roles: string[];
  storedIssue: IssueRequest | null;
  onStoredIssueChange: (request: IssueRequest | null) => void;
  onVerifySession: (actorUserId: string, roles: string[]) => Promise<string | null>;
  onClose: () => void;
  onIssued: () => void;
  onCheckCard: () => void;
  onMayHaveChanged: () => void;
  onPendingChange: (pending: boolean) => void;
  onSessionExpired: () => void;
  onAccessDenied: () => void;
  onRefreshSession: () => Promise<boolean>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEmployee(value: unknown): value is Employee {
  return isRecord(value) && typeof value.id === 'string' && typeof value.surname === 'string'
    && typeof value.firstName === 'string' && (value.patronymic === null || typeof value.patronymic === 'string');
}

function newRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

class IssueError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

async function readResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  if (!response.ok) {
    throw new IssueError(
      isRecord(body) && typeof body.message === 'string' ? body.message : 'Не удалось выполнить запрос.',
      response.status,
      isRecord(body) && typeof body.code === 'string' ? body.code : undefined,
    );
  }
  return body;
}

export function EquipmentIssue({
  equipmentId, csrf, actorUserId, roles, storedIssue, onStoredIssueChange, onVerifySession,
  onClose, onIssued, onCheckCard, onMayHaveChanged, onPendingChange,
  onSessionExpired, onAccessDenied, onRefreshSession,
}: Props) {
  const [employees, setEmployees] = useState<Employee[] | null>(null);
  const [employeeId, setEmployeeId] = useState('');
  const [returnAt, setReturnAt] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [mustCheckCard, setMustCheckCard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(storedIssue);

  const handleError = useCallback(async (reason: unknown, fallback: string) => {
    if (reason instanceof IssueError) {
      if (reason.status === 401) {
        onSessionExpired();
        return;
      }
      if (reason.status === 403) {
        if (reason.code === 'SESSION_CHANGED') {
          setError(reason.message);
        } else if (reason.code === 'CSRF_REJECTED') {
          try {
            if (await onRefreshSession()) setError(reason.message);
          } catch {
            setError('Не удалось проверить сессию. Проверьте соединение и повторите попытку.');
          }
        } else {
          onAccessDenied();
        }
        return;
      }
      setError(reason.message);
      return;
    }
    setError(fallback);
  }, [onSessionExpired, onAccessDenied, onRefreshSession]);

  const loadEmployees = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const body = await readResponse(await fetch('/api/equipment-issue/employees', { credentials: 'same-origin' }));
      if (!isRecord(body) || !Array.isArray(body.items) || !body.items.every(isEmployee)) {
        throw new Error('Invalid employees response');
      }
      setEmployees(body.items);
    } catch (reason) {
      setEmployees(null);
      await handleError(reason, 'Не удалось загрузить сотрудников. Проверьте соединение и повторите попытку.');
    } finally {
      setLoading(false);
    }
  }, [handleError]);

  useEffect(() => { void loadEmployees(); }, [loadEmployees]);

  async function complete(request: IssueRequest) {
    await completeIssueRequest(equipmentId, request.requestId);
    setPending(null);
    onStoredIssueChange(null);
  }

  async function send(request: IssueRequest, token: string) {
    try {
      const response = await fetch(`/api/equipment/${encodeURIComponent(equipmentId)}/issue`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': token,
          'X-Issue-Roles': encodeURIComponent(JSON.stringify(request.roles)),
        },
        body: JSON.stringify({
          requestId: request.requestId, employeeId: request.employeeId, plannedReturnAt: request.plannedReturnAt,
        }),
      });
      if (response.status >= 500) throw new Error('Uncertain issue result');
      const body = await readResponse(response);
      if (!isRecord(body) || body.equipmentId !== equipmentId || typeof body.operationId !== 'string'
          || body.status !== 'ISSUED') throw new Error('Invalid issue response');
      onMayHaveChanged();
      await complete(request);
      onIssued();
    } catch (reason) {
      if (reason instanceof IssueError && [400, 404, 409].includes(reason.status)
          && ['VALIDATION_ERROR', 'EMPLOYEE_NOT_FOUND', 'EMPLOYEE_NOT_WORKING', 'EQUIPMENT_NOT_FOUND',
            'EQUIPMENT_NOT_AVAILABLE'].includes(reason.code ?? '')) {
        try {
          await complete(request);
        } catch {
          setError('Не удалось сохранить результат в браузере. Проверьте результат запроса.');
          return;
        }
        if (reason.code === 'EQUIPMENT_NOT_AVAILABLE') {
          onMayHaveChanged();
          setMustCheckCard(true);
          setError(`${reason.message} Проверьте карточку перед повторной отправкой.`);
        } else {
          setError(reason.message);
        }
      } else if (reason instanceof IssueError && (reason.status === 401 || reason.status === 403)) {
        await handleError(reason, 'Не удалось выполнить выдачу.');
      } else {
        onMayHaveChanged();
        setError('Результат выдачи неизвестен. Проверьте карточку и результат запроса.');
      }
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loading || mustCheckCard || pending || !employees) return;
    const date = new Date(returnAt);
    if (!employees.some((employee) => employee.id === employeeId)
        || !returnAt || Number.isNaN(date.getTime()) || date.getTime() <= Date.now()) {
      setError('Выберите сотрудника и укажите будущий срок возврата.');
      return;
    }
    setBusy(true);
    onPendingChange(true);
    setError(null);
    try {
      const candidate: IssueRequest = {
        equipmentId, actorUserId, roles: [...roles].sort(), requestId: newRequestId(),
        employeeId, plannedReturnAt: date.toISOString(), completed: false,
      };
      const request = await reserveIssueRequest(candidate);
      setPending(request);
      onStoredIssueChange(request);
      if (request.requestId !== candidate.requestId) {
        setError('Результат выдачи неизвестен. Проверьте существующий запрос.');
        return;
      }
      await send(request, csrf);
    } catch {
      setError('Не удалось сохранить запрос в браузере. Выдача не отправлена.');
    } finally {
      setBusy(false);
      onPendingChange(false);
    }
  }

  async function checkResult() {
      if (!pending || pending.actorUserId !== actorUserId || busy) return;
      setBusy(true);
      setError(null);
      try {
        const body = await readResponse(await fetch(
          `/api/equipment/${encodeURIComponent(equipmentId)}/issue-requests/${encodeURIComponent(pending.requestId)}`,
          { credentials: 'same-origin', cache: 'no-store' },
        ));
        if (!isRecord(body) || typeof body.state !== 'string') throw new Error('Invalid issue result');
        if (body.state === 'SUCCEEDED' && body.equipmentId === equipmentId && typeof body.operationId === 'string') {
          onMayHaveChanged();
          await complete(pending);
          onIssued();
        } else if (body.state === 'REJECTED' && typeof body.code === 'string' && typeof body.message === 'string') {
          await complete(pending);
          onMayHaveChanged();
          setError(body.message);
        } else if (body.state === 'PROCESSING') {
          setError('Запрос выдачи ещё обрабатывается. Проверьте результат позднее.');
        } else if (body.state === 'NOT_FOUND') {
          setError('Результат выдачи неизвестен. Отсутствие результата не означает отказ.');
        } else {
          throw new Error('Invalid issue result');
        }
      } catch (reason) {
        await handleError(reason, 'Результат выдачи неизвестен. Не удалось проверить запрос.');
      } finally {
        setBusy(false);
      }
  }

  async function retry() {
      if (!pending || pending.actorUserId !== actorUserId || busy
          || !window.confirm('Результат предыдущей попытки неизвестен. Повторить исходный запрос?')) return;
      setBusy(true);
      onPendingChange(true);
      setError(null);
      try {
        const token = await onVerifySession(pending.actorUserId, pending.roles);
        if (token) await send(pending, token);
      } catch {
        setError('Не удалось проверить сессию. Запрос не отправлен.');
      } finally {
        setBusy(false);
        onPendingChange(false);
    }
  }

  return (
    <section aria-labelledby="issue-title">
      <h3 id="issue-title">Выдача сотруднику</h3>
      {error && <p role="alert" className="error-message">{error}</p>}
      {pending && <p>Есть незавершённый запрос выдачи.</p>}
      {pending && pending.actorUserId !== actorUserId && (
        <p role="alert">Запрос создан другим пользователем. Повторная отправка недоступна.</p>
      )}
      {pending && pending.actorUserId === actorUserId && (
        <div className="dialog-actions">
          <button type="button" disabled={busy} onClick={() => void checkResult()}>Проверить результат выдачи</button>
          <button type="button" disabled={busy} onClick={() => void retry()}>Повторить запрос выдачи</button>
          <button type="button" disabled={busy} onClick={onCheckCard}>Проверить карточку</button>
        </div>
      )}
      {loading && <p role="status">Загрузка сотрудников…</p>}
      {!loading && !employees && <button type="button" onClick={() => void loadEmployees()}>Повторить загрузку</button>}
      {employees?.length === 0 && <p>Нет работающих сотрудников.</p>}
      {!pending && <form className="registration-form" onSubmit={(event) => void submit(event)}>
        <label htmlFor="issue-employee">Сотрудник</label>
        <select id="issue-employee" value={employeeId} onChange={(event) => setEmployeeId(event.currentTarget.value)} required>
          <option value="">Выберите сотрудника</option>
          {employees?.map((employee) => (
            <option key={employee.id} value={employee.id}>
              {[employee.surname, employee.firstName, employee.patronymic].filter(Boolean).join(' ')}
            </option>
          ))}
        </select>
        <label htmlFor="issue-return-at">Срок возврата</label>
        <input id="issue-return-at" type="datetime-local" value={returnAt} onChange={(event) => setReturnAt(event.currentTarget.value)} required />
        <div className="dialog-actions">
          <button type="submit" disabled={busy || loading || mustCheckCard || !employees?.length}>Подтвердить выдачу</button>
          {!mustCheckCard && <button type="button" disabled={busy} onClick={onClose}>Отмена</button>}
          {mustCheckCard && <button type="button" disabled={busy} onClick={onCheckCard}>Проверить карточку</button>}
        </div>
      </form>}
    </section>
  );
}
