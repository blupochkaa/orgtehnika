export type IssueRequest = {
  equipmentId: string;
  actorUserId: string;
  roles: string[];
  requestId: string;
  employeeId: string;
  plannedReturnAt: string;
  completed: boolean;
};

const databaseName = 'orgtehnika-equipment-issues';
const storeName = 'requests';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'equipmentId' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Cannot open issue request storage'));
    request.onblocked = () => reject(new Error('Issue request storage is blocked'));
  });
}

function validRequest(value: unknown): value is IssueRequest {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.equipmentId === 'string' && typeof record.actorUserId === 'string'
    && Array.isArray(record.roles) && record.roles.every((role: unknown) => typeof role === 'string')
    && typeof record.requestId === 'string' && typeof record.employeeId === 'string'
    && typeof record.plannedReturnAt === 'string' && typeof record.completed === 'boolean';
}

export async function readIssueRequest(equipmentId: string): Promise<IssueRequest | null> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const request = tx.objectStore(storeName).get(equipmentId);
      request.onsuccess = () => {
        const value: unknown = request.result;
        if (value === undefined) resolve(null);
        else if (validRequest(value)) resolve(value.completed ? null : value);
        else reject(new Error('Invalid stored issue request'));
      };
      request.onerror = () => reject(request.error ?? new Error('Cannot read issue request'));
      tx.onabort = () => reject(tx.error ?? new Error('Cannot read issue request'));
    });
  } finally {
    db.close();
  }
}

export async function reserveIssueRequest(candidate: IssueRequest): Promise<IssueRequest> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const get = store.get(candidate.equipmentId);
      let selected: IssueRequest | undefined;
      get.onsuccess = () => {
        const value: unknown = get.result;
        if (value !== undefined && !validRequest(value)) {
          tx.abort();
          return;
        }
        selected = value && !value.completed ? value : candidate;
        if (selected === candidate) store.put(candidate);
      };
      tx.oncomplete = () => selected ? resolve(selected) : reject(new Error('Issue request not saved'));
      tx.onabort = () => reject(tx.error ?? new Error('Cannot save issue request'));
      tx.onerror = () => reject(tx.error ?? new Error('Cannot save issue request'));
    });
  } finally {
    db.close();
  }
}

export async function completeIssueRequest(equipmentId: string, requestId: string): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const get = store.get(equipmentId);
      get.onsuccess = () => {
        const value: unknown = get.result;
        if (!validRequest(value) || value.requestId !== requestId) {
          tx.abort();
          return;
        }
        store.put({ ...value, completed: true });
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('Cannot complete issue request'));
      tx.onerror = () => reject(tx.error ?? new Error('Cannot complete issue request'));
    });
  } finally {
    db.close();
  }
}
