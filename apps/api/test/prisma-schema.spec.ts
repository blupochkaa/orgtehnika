import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('Prisma schema', () => {
  it('names the operation author actorUserId and maps it to the existing user_id column', async () => {
    const schema = await readFile(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');

    expect(schema).toMatch(/actorUserId\s+String\s+@map\("user_id"\)\s+@db\.Uuid/);
    expect(schema).toMatch(
      /user\s+User\s+@relation\("OperationAuthor",\s*fields:\s*\[\s*actorUserId\s*\],\s*references:\s*\[\s*id\s*\],\s*onDelete:\s*Restrict,\s*onUpdate:\s*Restrict\s*\)/,
    );
  });

  it('models both write-off decision foreign keys', async () => {
    const schema = await readFile(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');

    expect(schema).toMatch(
      /writeoffDecisionById\s+WriteoffDecision\?\s+@relation\s*\(\s*"WriteoffDecisionById",\s*fields:\s*\[\s*writeoffDecisionId\s*\],\s*references:\s*\[\s*id\s*\],\s*onDelete:\s*Restrict,\s*onUpdate:\s*Restrict,\s*map:\s*"operation_writeoff_decision_id_fkey"\s*\)/s,
    );
    expect(schema).toMatch(
      /writeoffDecision\s+WriteoffDecision\?\s+@relation\s*\(\s*"WriteoffDecisionByEquipment",\s*fields:\s*\[\s*writeoffDecisionId,\s*equipmentId\s*\],\s*references:\s*\[\s*id,\s*equipmentId\s*\],\s*onDelete:\s*Restrict,\s*onUpdate:\s*Restrict,\s*map:\s*"operation_writeoff_decision_equipment_fkey"\s*\)/s,
    );
    expect(schema).toMatch(
      /operationById\s+Operation\?\s+@relation\s*\(\s*"WriteoffDecisionById"\s*\)/,
    );
    expect(schema).toMatch(
      /operation\s+Operation\?\s+@relation\s*\(\s*"WriteoffDecisionByEquipment"\s*\)/,
    );
    expect(schema).toContain(
      '@@unique([writeoffDecisionId, equipmentId], map: "operation_writeoff_decision_id_equipment_id_key")',
    );
    expect(schema).toMatch(/writeoffDecisionId\s+String\?\s+@unique\s+@map\("writeoff_decision_id"\)/);
    expect(schema).toContain(
      '@@unique([id, equipmentId], map: "writeoff_decision_id_equipment_id_key")',
    );
  });

  it('adds the supporting unique index in a new additive migration', async () => {
    const migration = await readFile(
      new URL(
        '../prisma/migrations/20261214180000_operation_writeoff_equipment_unique/migration.sql',
        import.meta.url,
      ),
      'utf8',
    );

    expect(migration.trim()).toBe(
      'CREATE UNIQUE INDEX "operation_writeoff_decision_id_equipment_id_key" ON "operation"("writeoff_decision_id", "equipment_id");',
    );
  });

  it('adds a check preventing accounting snapshots on other operation types', async () => {
    const migration = await readFile(
      new URL(
        '../prisma/migrations/20261214193000_operation_data_change_snapshot_guard/migration.sql',
        import.meta.url,
      ),
      'utf8',
    );

    const expectedSql = `
      ALTER TABLE "operation"
      ADD CONSTRAINT "operation_data_change_snapshot_check"
      CHECK (
        "type" = 'изменение учётных данных'
        OR (
          "name_before" IS NULL
          AND "name_after" IS NULL
          AND "type_before" IS NULL
          AND "type_after" IS NULL
          AND "description_before" IS NULL
          AND "description_after" IS NULL
        )
      );
    `;

    expect(migration.replace(/\s+/g, ' ').trim()).toBe(
      expectedSql.replace(/\s+/g, ' ').trim(),
    );
  });
});
