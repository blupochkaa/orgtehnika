import { describe, expect, it } from 'vitest';
import {
  validateEquipmentRegistrationInput,
  type EquipmentRegistrationInput,
} from '../src/equipment-registration-input.js';

const validInput: Record<string, unknown> = {
  inventoryNumber: 'PC-001',
  name: 'Компьютер',
  type: 'ПК',
  cabinetId: '11111111-1111-4111-8111-111111111111',
};

function getValidatedInput(input: unknown): EquipmentRegistrationInput {
  const result = validateEquipmentRegistrationInput(input);
  if (!result.success) {
    throw new Error(`Expected valid input, got ${result.errors.length} validation errors`);
  }
  return result.value;
}

describe('equipment registration input validation', () => {
  describe('required fields', () => {
    it.each(['inventoryNumber', 'name', 'type'])('rejects missing %s', (field) => {
      const input = { ...validInput };
      delete input[field];

      expect(validateEquipmentRegistrationInput(input).success).toBe(false);
    });

    it.each(['inventoryNumber', 'name', 'type'])('rejects empty %s', (field) => {
      expect(
        validateEquipmentRegistrationInput({ ...validInput, [field]: '' }).success,
      ).toBe(false);
    });
  });

  describe('string length limits', () => {
    it.each([
      ['inventoryNumber', 64],
      ['name', 200],
      ['type', 100],
    ])('accepts %s at its %i-character limit', (field, limit) => {
      expect(
        validateEquipmentRegistrationInput({
          ...validInput,
          [field]: 'x'.repeat(limit),
        }).success,
      ).toBe(true);
    });

    it.each([
      ['inventoryNumber', 64],
      ['name', 200],
      ['type', 100],
    ])('rejects %s beyond its %i-character limit', (field, limit) => {
      expect(
        validateEquipmentRegistrationInput({
          ...validInput,
          [field]: 'x'.repeat(limit + 1),
        }).success,
      ).toBe(false);
    });

    it('accepts an optional description up to 2000 characters', () => {
      expect(
        validateEquipmentRegistrationInput({
          ...validInput,
          description: 'x'.repeat(2000),
        }).success,
      ).toBe(true);
    });

    it('rejects a description beyond 2000 characters', () => {
      expect(
        validateEquipmentRegistrationInput({
          ...validInput,
          description: 'x'.repeat(2001),
        }).success,
      ).toBe(false);
    });
  });

  describe('inventory number normalization', () => {
    it('trims surrounding whitespace before returning the value', () => {
      const result = getValidatedInput({
        ...validInput,
        inventoryNumber: '  PC-001 \t',
      });

      expect(result.inventoryNumber).toBe('PC-001');
    });

    it('rejects a number that is empty after trimming', () => {
      expect(
        validateEquipmentRegistrationInput({
          ...validInput,
          inventoryNumber: ' \t ',
        }).success,
      ).toBe(false);
    });
  });

  describe('initial location format', () => {
    it.each([
      ['cabinetId', '11111111-1111-4111-8111-111111111111'],
      ['warehouseId', '22222222-2222-4222-8222-222222222222'],
    ])('accepts exactly one %s', (field, id) => {
      expect(
        validateEquipmentRegistrationInput({
          inventoryNumber: 'PC-001',
          name: 'Компьютер',
          type: 'ПК',
          [field]: id,
        }).success,
      ).toBe(true);
    });

    it('rejects input with neither a cabinet nor a warehouse', () => {
      const input = { ...validInput };
      delete input.cabinetId;

      expect(validateEquipmentRegistrationInput(input).success).toBe(false);
    });

    it('rejects input with both a cabinet and a warehouse', () => {
      expect(
        validateEquipmentRegistrationInput({
          ...validInput,
          warehouseId: '22222222-2222-4222-8222-222222222222',
        }).success,
      ).toBe(false);
    });

    it('rejects a malformed location identifier', () => {
      expect(
        validateEquipmentRegistrationInput({
          ...validInput,
          cabinetId: 'not-a-uuid',
        }).success,
      ).toBe(false);
    });
  });

  describe('server-managed fields', () => {
    it.each(['id', 'registrationDate', 'usageStatus', 'technicalState'])(
      'rejects client-supplied %s',
      (field) => {
        expect(
          validateEquipmentRegistrationInput({
            ...validInput,
            [field]: 'client-value',
          }).success,
        ).toBe(false);
      },
    );

    it.each([
      'registeredAt',
      'status',
      'userId',
      'actorUserId',
      'occurredAt',
      'equipmentId',
      'roomId',
      'toLocationId',
    ])(
      'rejects client-supplied Prisma server field %s',
      (field) => {
        expect(
          validateEquipmentRegistrationInput({
            ...validInput,
            [field]: 'client-value',
          }).success,
        ).toBe(false);
      },
    );

    it('rejects unsupported request fields instead of silently ignoring them', () => {
      expect(
        validateEquipmentRegistrationInput({
          ...validInput,
          unexpectedField: 'client-value',
        }).success,
      ).toBe(false);
    });

    it('classifies actorUserId as a server-managed field', () => {
      expect(
        validateEquipmentRegistrationInput({
          ...validInput,
          actorUserId: '33333333-3333-4333-8333-333333333333',
        }),
      ).toMatchObject({
        success: false,
        errors: [{ field: 'actorUserId', code: 'server_managed' }],
      });
    });
  });
});
