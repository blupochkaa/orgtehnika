export interface EquipmentRegistrationInput {
  inventoryNumber: string;
  name: string;
  type: string;
  cabinetId?: string;
  warehouseId?: string;
}

export interface EquipmentRegistrationInputError {
  field: string;
  code: string;
}

export type EquipmentRegistrationInputResult =
  | { success: true; value: EquipmentRegistrationInput }
  | { success: false; errors: EquipmentRegistrationInputError[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getRequiredString(
  input: Record<string, unknown>,
  field: string,
  maxLength: number,
  errors: EquipmentRegistrationInputError[],
  trim: boolean = false,
): string | undefined {
  const rawValue = input[field];
  if (typeof rawValue !== 'string') {
    errors.push({ field, code: 'required' });
    return undefined;
  }

  const value = trim ? rawValue.trim() : rawValue;
  if (value.trim().length === 0) {
    errors.push({ field, code: 'required' });
    return undefined;
  }

  if (Array.from(value).length > maxLength) {
    errors.push({ field, code: 'too_long' });
    return undefined;
  }

  return value;
}

export function validateEquipmentRegistrationInput(
  input: unknown,
): EquipmentRegistrationInputResult {
  if (!isRecord(input)) {
    return {
      success: false,
      errors: [{ field: 'input', code: 'invalid_type' }],
    };
  }

  const errors: EquipmentRegistrationInputError[] = [];
  for (const field of ['id', 'registrationDate', 'usageStatus', 'technicalState']) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      errors.push({ field, code: 'server_managed' });
    }
  }

  const inventoryNumber = getRequiredString(input, 'inventoryNumber', 64, errors, true);
  const name = getRequiredString(input, 'name', 200, errors);
  const type = getRequiredString(input, 'type', 100, errors);

  const hasCabinetId = Object.prototype.hasOwnProperty.call(input, 'cabinetId');
  const hasWarehouseId = Object.prototype.hasOwnProperty.call(input, 'warehouseId');
  let cabinetId: string | undefined;
  let warehouseId: string | undefined;

  if (hasCabinetId === hasWarehouseId) {
    errors.push({ field: 'initialLocation', code: 'exactly_one_required' });
  } else {
    const field = hasCabinetId ? 'cabinetId' : 'warehouseId';
    const locationId = input[field];
    if (typeof locationId !== 'string' || !isUuid(locationId)) {
      errors.push({ field, code: 'invalid_location_id' });
    } else if (hasCabinetId) {
      cabinetId = locationId;
    } else {
      warehouseId = locationId;
    }
  }

  if (
    errors.length > 0 ||
    inventoryNumber === undefined ||
    name === undefined ||
    type === undefined
  ) {
    return { success: false, errors };
  }

  return {
    success: true,
    value: {
      inventoryNumber,
      name,
      type,
      ...(cabinetId !== undefined ? { cabinetId } : {}),
      ...(warehouseId !== undefined ? { warehouseId } : {}),
    },
  };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
