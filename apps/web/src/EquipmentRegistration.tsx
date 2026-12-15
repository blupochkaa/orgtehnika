import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

type Location = { id: string; name: string };
type Locations = { rooms: Location[]; warehouses: Location[] };

type Props = {
  csrf: string;
  onClose: () => void;
  onRegistered: () => void;
  onSessionExpired: () => void;
  onAccessDenied: () => void;
  onRefreshSession: () => Promise<boolean>;
};

class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLocation(value: unknown): value is Location {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string';
}

async function responseBody(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  if (!response.ok) {
    throw new RequestError(
      isRecord(body) && typeof body.message === 'string' ? body.message : 'Не удалось выполнить запрос.',
      response.status,
      isRecord(body) && typeof body.code === 'string' ? body.code : undefined,
    );
  }
  return body;
}

export function EquipmentRegistration({ csrf, onClose, onRegistered, onSessionExpired, onAccessDenied, onRefreshSession }: Props) {
  const [inventoryNumber, setInventoryNumber] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [locationName, setLocationName] = useState('');
  const [locations, setLocations] = useState<Locations | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement>(null);

  const handleError = useCallback(async (reason: unknown, fallback: string) => {
    if (reason instanceof RequestError) {
      if (reason.status === 401) {
        onSessionExpired();
        return;
      }
      if (reason.status === 403) {
        if (reason.code === 'CSRF_REJECTED') {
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
    } else {
      setError(fallback);
    }
  }, [onSessionExpired, onAccessDenied, onRefreshSession]);

  const loadLocations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const body = await responseBody(await fetch('/api/equipment-registration-locations', { credentials: 'same-origin' }));
      if (
        !isRecord(body) || !Array.isArray(body.rooms) || !body.rooms.every(isLocation)
        || !Array.isArray(body.warehouses) || !body.warehouses.every(isLocation)
      ) {
        throw new Error('Invalid locations response');
      }
      setLocations({ rooms: body.rooms, warehouses: body.warehouses });
    } catch (reason) {
      setLocations(null);
      await handleError(reason, 'Не удалось загрузить кабинеты и склады. Проверьте соединение и повторите попытку.');
    } finally {
      setLoading(false);
    }
  }, [handleError]);

  useEffect(() => { void loadLocations(); }, [loadLocations]);

  useEffect(() => {
    const previous = document.activeElement;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    ));
    const keepFocus = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
      const controls = focusable();
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first || !last) {
        event.preventDefault();
      } else if (!dialog.contains(document.activeElement) || !controls.some((item) => item === document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const redirectFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target)) focusable()[0]?.focus();
    };
    document.addEventListener('keydown', keepFocus);
    document.addEventListener('focusin', redirectFocus);
    dialog.querySelector<HTMLInputElement>('#registration-inventory')?.focus();
    return () => {
      document.removeEventListener('keydown', keepFocus);
      document.removeEventListener('focusin', redirectFocus);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  async function createLocation(kind: 'rooms' | 'warehouses'): Promise<void> {
    if (busy) return;
    const trimmed = locationName.trim();
    if (!trimmed || Array.from(trimmed).length > 100) {
      setError('Название должно содержать от 1 до 100 символов.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body = await responseBody(await fetch(`/api/equipment-registration-locations/${kind}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ name: trimmed }),
      }));
      if (!isLocation(body)) throw new Error('Invalid create response');
      setLocationName('');
      setNotice('Место размещения создано.');
      await loadLocations();
    } catch (reason) {
      await handleError(reason, 'Не удалось подтвердить создание места. Проверьте список мест перед повторной отправкой.');
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy || loading || !locations) return;
    const selected = location.split(':');
    const [kind, id] = selected;
    const validLocation = selected.length === 2 && (
      (kind === 'room' && locations.rooms.some((item) => item.id === id))
      || (kind === 'warehouse' && locations.warehouses.some((item) => item.id === id))
    );
    if (
      !inventoryNumber.trim() || Array.from(inventoryNumber.trim()).length > 64
      || !name.trim() || Array.from(name).length > 200
      || !type.trim() || Array.from(type).length > 100
      || Array.from(description).length > 2000 || !validLocation
    ) {
      setError('Проверьте обязательные поля, длину значений и выберите активное место.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await responseBody(await fetch('/api/equipment', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({
          inventoryNumber, name, type,
          ...(description ? { description } : {}),
          ...(kind === 'room' ? { cabinetId: id } : { warehouseId: id }),
        }),
      }));
      onRegistered();
    } catch (reason) {
      await handleError(reason, 'Не удалось подтвердить регистрацию. Проверьте каталог перед повторной отправкой.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-overlay">
      <section ref={dialogRef} className="registration-dialog" role="dialog" aria-modal="true" aria-labelledby="registration-title">
        <h2 id="registration-title">Добавить оборудование</h2>
        {error && <p role="alert" className="error-message">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {loading && <p role="status">Загрузка кабинетов и складов…</p>}
        {!loading && !locations && <button type="button" onClick={() => void loadLocations()}>Повторить загрузку</button>}
        {locations && locations.rooms.length === 0 && locations.warehouses.length === 0 && (
          <p>Нет активных кабинетов и складов. Создайте место размещения.</p>
        )}
        <form className="registration-form" onSubmit={(event) => void submit(event)}>
          <label htmlFor="registration-inventory">Инвентарный номер</label>
          <input id="registration-inventory" value={inventoryNumber} onChange={(event) => setInventoryNumber(event.currentTarget.value)} required />
          <label htmlFor="registration-name">Наименование</label>
          <input id="registration-name" value={name} onChange={(event) => setName(event.currentTarget.value)} required />
          <label htmlFor="registration-type">Тип</label>
          <input id="registration-type" value={type} onChange={(event) => setType(event.currentTarget.value)} required />
          <label htmlFor="registration-location">Место размещения</label>
          <select id="registration-location" value={location} onChange={(event) => setLocation(event.currentTarget.value)} required>
            <option value="">Выберите кабинет или склад</option>
            {locations?.rooms.map((item) => <option key={item.id} value={`room:${item.id}`}>Кабинет: {item.name}</option>)}
            {locations?.warehouses.map((item) => <option key={item.id} value={`warehouse:${item.id}`}>Склад: {item.name}</option>)}
          </select>
          {locations && (
            <button type="button" disabled={busy || loading} onClick={() => void loadLocations()}>Обновить список мест</button>
          )}
          <label htmlFor="registration-description">Описание (необязательно)</label>
          <textarea id="registration-description" value={description} onChange={(event) => setDescription(event.currentTarget.value)} />
          <div className="location-create">
            <label htmlFor="new-location-name">Название нового кабинета или склада</label>
            <input id="new-location-name" value={locationName} onChange={(event) => setLocationName(event.currentTarget.value)} />
            <div className="dialog-actions">
              <button type="button" disabled={busy || loading} onClick={() => void createLocation('rooms')}>Создать кабинет</button>
              <button type="button" disabled={busy || loading} onClick={() => void createLocation('warehouses')}>Создать склад</button>
            </div>
          </div>
          <div className="dialog-actions">
            <button type="submit" disabled={busy || loading || !locations || !location}>Зарегистрировать</button>
            <button type="button" disabled={busy} onClick={onClose}>Отмена</button>
          </div>
        </form>
      </section>
    </div>
  );
}
