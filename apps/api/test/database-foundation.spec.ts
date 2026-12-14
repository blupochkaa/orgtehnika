import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const requiredTables = [
  'equipment',
  'employee',
  'users',
  'role',
  'user_role',
  'room',
  'warehouse',
  'repair_organization',
  'operation',
  'writeoff_decision',
  'security_event',
];

const requiredDeleteGuards = [
  'prohibit_employee_delete',
  'prohibit_room_delete',
  'prohibit_warehouse_delete',
  'prohibit_repair_organization_delete',
  'prohibit_role_mutation',
];

let connection: Awaited<ReturnType<PrismaPg['connect']>> | undefined;

async function queryRows(sql: string): Promise<Array<Array<unknown>>> {
  const result = await getConnection().queryRaw({
    sql,
    args: [],
    argTypes: [],
  });
  return result.rows;
}

function getConnection(): Awaited<ReturnType<PrismaPg['connect']>> {
  if (!connection) {
    throw new Error('PostgreSQL test connection is not initialized');
  }
  return connection;
}

describe('PostgreSQL database foundation', () => {
  beforeAll(async () => {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is required for database foundation tests');
    }

    connection = await new PrismaPg({ connectionString }).connect();
  });

  afterAll(async () => {
    await connection?.dispose();
    connection = undefined;
  });

  it('uses non-privileged app_runtime and db_migrator roles', async () => {
    const runtimeRole = await queryRows(`
      SELECT
        current_user,
        rolsuper,
        rolcreatedb,
        rolcreaterole,
        rolreplication,
        rolbypassrls,
        pg_has_role(current_user, 'db_migrator', 'MEMBER')
      FROM pg_roles
      WHERE rolname = current_user
    `);
    const migrationRole = await queryRows(`
      SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication
      FROM pg_roles
      WHERE rolname = 'db_migrator'
    `);
    const migrationPrivileges = await queryRows(`
      SELECT
        has_database_privilege('db_migrator', current_database(), 'CREATE'),
        has_schema_privilege('db_migrator', 'public', 'CREATE')
    `);
    const roleMemberships = await queryRows(`
      SELECT count(*)
      FROM pg_auth_members
      WHERE member IN ('app_runtime'::regrole, 'db_migrator'::regrole)
         OR roleid IN ('app_runtime'::regrole, 'db_migrator'::regrole)
    `);

    expect(runtimeRole).toEqual([['app_runtime', false, false, false, false, false, false]]);
    expect(migrationRole).toEqual([['db_migrator', false, false, false, false]]);
    expect(migrationPrivileges).toEqual([[false, true]]);
    expect(roleMemberships).toEqual([['0']]);
  });

  it('does not allow app_runtime to create database objects', async () => {
    const privileges = await queryRows(`
      SELECT
        has_database_privilege(current_user, current_database(), 'CREATE'),
        has_schema_privilege(current_user, 'public', 'CREATE')
    `);

    expect(privileges).toEqual([[false, false]]);

    const constraint = await queryRows(`
      SELECT conname, pg_get_constraintdef(oid)
      FROM pg_constraint
      WHERE conname = 'operation_writeoff_decision_equipment_fkey'
    `);
    expect(constraint).toHaveLength(1);
    expect(constraint[0][0]).toBe('operation_writeoff_decision_equipment_fkey');
    expect(String(constraint[0][1])).toMatch(
      /^FOREIGN KEY \(writeoff_decision_id, equipment_id\) REFERENCES writeoff_decision\(id, equipment_id\)/,
    );

    const client = await getConnection().underlyingDriver().connect();
    try {
      await client.query('BEGIN');
      await expect(client.query(
        'CREATE TABLE public.runtime_ddl_must_be_denied (id integer)',
      )).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('does not grant app_runtime direct mutation rights on immutable history', async () => {
    const privileges = await queryRows(`
      SELECT
        has_table_privilege(current_user, 'public.operation', 'UPDATE'),
        has_table_privilege(current_user, 'public.operation', 'DELETE'),
        has_table_privilege(current_user, 'public.writeoff_decision', 'UPDATE'),
        has_table_privilege(current_user, 'public.writeoff_decision', 'DELETE'),
        has_table_privilege(current_user, 'public.security_event', 'UPDATE'),
        has_table_privilege(current_user, 'public.security_event', 'DELETE')
    `);

    expect(privileges).toEqual([[false, false, false, false, false, false]]);

    for (const statement of [
      'UPDATE operation SET comment = NULL WHERE false',
      'DELETE FROM operation WHERE false',
      'UPDATE writeoff_decision SET reason = reason WHERE false',
      'DELETE FROM writeoff_decision WHERE false',
      'UPDATE security_event SET user_id = NULL WHERE false',
      'DELETE FROM security_event WHERE false',
    ]) {
      await expect(getConnection().underlyingDriver().query(statement))
        .rejects.toMatchObject({ code: '42501' });
    }
  });

  it('creates all specified entities and the user-role association', async () => {
    const tables = (await queryRows(`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
    `)).map(([tableName]) => String(tableName));

    expect(tables).toEqual(expect.arrayContaining(requiredTables));
  });

  it('uses UUID keys, timezone-aware timestamps, and approved string lengths', async () => {
    const columns = (await queryRows(`
      SELECT
        table_name || '.' || column_name || ':' ||
        data_type || ':' ||
        COALESCE(character_maximum_length::text, '')
      FROM information_schema.columns
      WHERE table_schema = 'public'
    `)).map(([column]) => String(column));

    expect(columns).toEqual(expect.arrayContaining([
      'equipment.id:uuid:',
      'equipment.inventory_number:character varying:64',
      'equipment.name:character varying:200',
      'equipment.type:character varying:100',
      'equipment.registered_at:timestamp with time zone:',
      'users.username:character varying:100',
      'users.password_hash:character varying:255',
      'room.name:character varying:100',
      'warehouse.name:character varying:100',
      'repair_organization.name:character varying:200',
      'operation.occurred_at:timestamp with time zone:',
      'operation.from_location_label:character varying:500',
      'operation.to_location_label:character varying:500',
      'writeoff_decision.decided_at:timestamp with time zone:',
      'security_event.occurred_at:timestamp with time zone:',
      'security_event.username:character varying:100',
      'security_event.description:character varying:1000',
      'security_event.source_ip:character varying:45',
    ]));
  });

  it('enforces case-insensitive unique indexes for agreed names', async () => {
    const indexes = (await queryRows(`
      SELECT indexname || ':' || indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
    `)).map(([index]) => String(index).toLowerCase());

    for (const [indexName, column] of [
      ['equipment_inventory_number_ci_key', 'inventory_number'],
      ['users_username_ci_key', 'username'],
      ['room_name_ci_key', 'name'],
      ['warehouse_name_ci_key', 'name'],
      ['repair_organization_name_ci_key', 'name'],
    ]) {
      const index = indexes.find((value) => value.startsWith(`${indexName}:`));
      expect(index).toBeDefined();
      if (index) {
        expect(index).toContain('lower(');
        expect(index).toContain(column);
        expect(index).toContain('unique index');
      }
    }
  });

  it('restricts equipment current location to one location matching its status', async () => {
    const constraints = (await queryRows(`
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = (
        SELECT oid FROM pg_class WHERE relname = 'equipment'
      )
        AND contype = 'c'
    `)).map(([name]) => String(name));

    expect(constraints).toContain('equipment_location_status_check');
    expect(constraints).toContain('equipment_technical_status_check');
  });

  it('enforces the fixed role set and unique user-role assignments', async () => {
    const roleTableExists = (await queryRows(`
      SELECT to_regclass('public.role') IS NOT NULL
    `))[0]?.[0] === true;

    expect(roleTableExists).toBe(true);
    if (!roleTableExists) {
      return;
    }

    const roles = (await queryRows('SELECT name FROM role')).map(([name]) => String(name));
    expect(roles.sort()).toEqual([
      'Администратор',
      'Бухгалтер',
      'Ответственный за оргтехнику',
      'Сотрудник',
    ]);

    const uniqueIndexes = (await queryRows(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'user_role'
    `)).map(([name]) => String(name));
    expect(uniqueIndexes).toContain('user_role_user_id_role_id_key');
  });

  it('protects historical foreign keys and applies approved delete behavior', async () => {
    const foreignKeys = (await queryRows(`
      SELECT conname || ':' || confdeltype::text
      FROM pg_constraint
      WHERE contype = 'f'
    `)).map(([foreignKey]) => String(foreignKey));

    expect(foreignKeys).toEqual(expect.arrayContaining([
      'operation_equipment_id_fkey:r',
      'operation_user_id_fkey:r',
      'writeoff_decision_equipment_id_fkey:r',
      'writeoff_decision_approved_by_user_id_fkey:r',
      'user_role_user_id_fkey:c',
      'user_role_role_id_fkey:r',
      'security_event_user_id_fkey:n',
    ]));
  });

  it('enforces one write-off decision per equipment and matching equipment references', async () => {
    const constraints = (await queryRows(`
      SELECT conname || ':' || contype::text
      FROM pg_constraint
      WHERE conrelid IN (
        SELECT oid FROM pg_class
        WHERE relname = 'operation'
      )
    `)).map(([constraint]) => String(constraint));

    expect(constraints).toContain('operation_writeoff_decision_equipment_fkey:f');

    const writeoffIndexes = (await queryRows(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'writeoff_decision'
    `)).map(([name]) => String(name));
    expect(writeoffIndexes).toContain('writeoff_decision_equipment_id_key');
  });

  it('stores location snapshots without foreign keys to mutable reference records', async () => {
    const snapshotForeignKeys = await queryRows(`
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class source ON source.oid = c.conrelid
      JOIN pg_class target ON target.oid = c.confrelid
      WHERE c.contype = 'f'
        AND source.relname = 'operation'
        AND target.relname IN (
          'room',
          'warehouse',
          'employee',
          'repair_organization'
        )
    `);

    expect(snapshotForeignKeys).toHaveLength(0);
  });

  it('protects immutable history and forbids physical deletion of protected records', async () => {
    const triggers = (await queryRows(`
      SELECT tgname
      FROM pg_trigger
      WHERE NOT tgisinternal
    `)).map(([name]) => String(name));

    expect(triggers).toEqual(expect.arrayContaining([
      ...requiredDeleteGuards,
      'prohibit_operation_mutation',
      'prohibit_security_event_mutation',
    ]));
  });

  it('preserves a faulty technical state when writing off equipment awaiting or in repair', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const roomId = randomUUID();
    const repairOrganizationId = randomUUID();

    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO room (id, name) VALUES ($1, $2)',
        [roomId, `Room-${roomId}`],
      );
      await client.query(
        'INSERT INTO repair_organization (id, name) VALUES ($1, $2)',
        [repairOrganizationId, `Repair-${repairOrganizationId}`],
      );

      for (const [status, equipmentRoomId, equipmentRepairId] of [
        ['ожидает ремонта', roomId, null],
        ['в ремонте', null, repairOrganizationId],
      ]) {
        const equipmentId = randomUUID();
        await client.query(
          `INSERT INTO equipment (
            id, inventory_number, name, type, status, technical_state,
            room_id, repair_organization_id, registered_at
          ) VALUES ($1, $2, 'Test', 'PC', $3, 'неисправна', $4, $5, NOW())`,
          [equipmentId, `INV-${equipmentId}`, status, equipmentRoomId, equipmentRepairId],
        );
        const result = await client.query(
          `UPDATE equipment
           SET status = 'списана', room_id = NULL, repair_organization_id = NULL
           WHERE id = $1
           RETURNING status, technical_state, room_id, warehouse_id, employee_id, repair_organization_id`,
          [equipmentId],
        );
        expect(result.rows).toEqual([{
          status: 'списана',
          technical_state: 'неисправна',
          room_id: null,
          warehouse_id: null,
          employee_id: null,
          repair_organization_id: null,
        }]);
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('rejects a current equipment location that does not match its status', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const roomId = randomUUID();

    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO room (id, name) VALUES ($1, $2)',
        [roomId, `Room-${roomId}`],
      );

      await expect(client.query(
        `INSERT INTO equipment (
          id, inventory_number, name, type, status, technical_state,
          room_id, registered_at
        ) VALUES ($1, $2, 'Test', 'PC', 'выдана', 'исправна', $3, NOW())`,
        [randomUUID(), `INV-${roomId}`, roomId],
      )).rejects.toThrow('equipment_location_status_check');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('rejects reference names that differ only by letter case', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const roomId = randomUUID();
    const roomName = `Room-${roomId}`;

    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO room (id, name) VALUES ($1, $2)',
        [roomId, roomName.toUpperCase()],
      );

      await expect(client.query(
        'INSERT INTO room (id, name) VALUES ($1, $2)',
        [randomUUID(), roomName.toLowerCase()],
      )).rejects.toThrow();
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('deletes only user-role assignments and unlinks, but retains, security events', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const employeeId = randomUUID();
    const userId = randomUUID();
    const eventId = randomUUID();

    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO employee (id, surname, first_name, work_status)
         VALUES ($1, 'Test', 'Employee', 'работает')`,
        [employeeId],
      );
      await client.query(
        `INSERT INTO users (id, username, password_hash, employee_id)
         VALUES ($1, $2, 'test-hash', $3)`,
        [userId, `user-${userId}`, employeeId],
      );
      await client.query(
        `INSERT INTO user_role (id, user_id, role_id)
         SELECT $1, $2, id FROM role WHERE name = 'Сотрудник'`,
        [randomUUID(), userId],
      );
      await client.query(
        `INSERT INTO security_event (id, occurred_at, type, user_id)
         VALUES ($1, NOW(), 'неудачная авторизация', $2)`,
        [eventId, userId],
      );
      await client.query('DELETE FROM users WHERE id = $1', [userId]);

      const result = await client.query(
        `SELECT
          EXISTS (SELECT 1 FROM employee WHERE id = $1) AS employee_survived,
          (SELECT count(*) FROM user_role WHERE user_id = $2) AS remaining_roles,
          (SELECT count(*) FROM security_event WHERE id = $3) AS retained_events,
          (SELECT user_id IS NULL FROM security_event WHERE id = $3) AS event_unlinked`,
        [employeeId, userId, eventId],
      );

      expect(result.rows[0]).toEqual({
        employee_survived: true,
        remaining_roles: '0',
        retained_events: '1',
        event_unlinked: true,
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('preserves the faulty technical state when writing off equipment', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const roomId = randomUUID();
    const repairOrganizationId = randomUUID();

    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO room (id, name) VALUES ($1, $2)',
        [roomId, `Room-${roomId}`],
      );
      await client.query(
        'INSERT INTO repair_organization (id, name) VALUES ($1, $2)',
        [repairOrganizationId, `Repair-${repairOrganizationId}`],
      );

      for (const [status, room, repairOrganization] of [
        ['ожидает ремонта', roomId, null],
        ['в ремонте', null, repairOrganizationId],
      ]) {
        const equipmentId = randomUUID();
        await client.query(
          `INSERT INTO equipment (
            id, inventory_number, name, type, status, technical_state,
            room_id, repair_organization_id, registered_at
          ) VALUES ($1, $2, 'Test', 'PC', $3, 'неисправна', $4, $5, NOW())`,
          [equipmentId, `INV-${equipmentId}`, status, room, repairOrganization],
        );
        const result = await client.query(
          `UPDATE equipment SET status = 'списана', room_id = NULL,
            repair_organization_id = NULL WHERE id = $1
           RETURNING status, technical_state, room_id, repair_organization_id`,
          [equipmentId],
        );
        expect(result.rows).toEqual([{
          status: 'списана',
          technical_state: 'неисправна',
          room_id: null,
          repair_organization_id: null,
        }]);
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('rejects a write-off operation linked to a decision for different equipment', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const userId = randomUUID();
    const repairOrganizationId = randomUUID();
    const decisionEquipmentId = randomUUID();
    const otherEquipmentId = randomUUID();
    const decisionId = randomUUID();

    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO users (id, username, password_hash)
         VALUES ($1, $2, 'test-hash')`,
        [userId, `user-${userId}`],
      );
      await client.query(
        'INSERT INTO repair_organization (id, name) VALUES ($1, $2)',
        [repairOrganizationId, `Repair-${repairOrganizationId}`],
      );
      await client.query(
        `INSERT INTO equipment (
          id, inventory_number, name, type, status, technical_state,
          repair_organization_id, registered_at
        ) VALUES
          ($1, $2, 'Test', 'PC', 'в ремонте', 'неисправна', $4, NOW()),
          ($3, $5, 'Test', 'PC', 'в ремонте', 'неисправна', $4, NOW())`,
        [
          decisionEquipmentId,
          `INV-${decisionEquipmentId}`,
          otherEquipmentId,
          repairOrganizationId,
          `INV-${otherEquipmentId}`,
        ],
      );
      await client.query(
        `INSERT INTO writeoff_decision (
          id, equipment_id, reason, decided_at, approved_by_user_id
        ) VALUES ($1, $2, 'Approved', NOW(), $3)`,
        [decisionId, decisionEquipmentId, userId],
      );

      await expect(client.query(
        `INSERT INTO operation (
          id, equipment_id, user_id, type, occurred_at,
          from_location_type, from_location_id, from_location_label,
          status_before, status_after, writeoff_decision_id
        ) VALUES (
          $1, $2, $3, 'списание', NOW(),
          'ремонтная организация', $4, 'Repair',
          'в ремонте', 'списана', $5
        )`,
        [randomUUID(), otherEquipmentId, userId, repairOrganizationId, decisionId],
      )).rejects.toThrow('operation_writeoff_decision_equipment_fkey');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('records optional description changes from and to an empty value', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const userId = randomUUID();
    const roomId = randomUUID();
    const equipmentId = randomUUID();

    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO users (id, username, password_hash)
         VALUES ($1, $2, 'test-hash')`,
        [userId, `user-${userId}`],
      );
      await client.query(
        'INSERT INTO room (id, name) VALUES ($1, $2)',
        [roomId, `Room-${roomId}`],
      );
      await client.query(
        `INSERT INTO equipment (
          id, inventory_number, name, type, status, technical_state,
          room_id, registered_at
        ) VALUES ($1, $2, 'Test', 'PC', 'доступна', 'исправна', $3, NOW())`,
        [equipmentId, `INV-${equipmentId}`, roomId],
      );

      for (const [descriptionBefore, descriptionAfter] of [
        [null, 'Description added'],
        ['Description removed', null],
      ]) {
        await expect(client.query(
          `INSERT INTO operation (
            id, equipment_id, user_id, type, occurred_at,
            description_before, description_after
          ) VALUES (
            $1, $2, $3, 'изменение учётных данных', NOW(), $4, $5
          )`,
          [
            randomUUID(),
            equipmentId,
            userId,
            descriptionBefore,
            descriptionAfter,
          ],
        )).resolves.toBeDefined();
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('rejects write-off snapshots inconsistent with the previous equipment status', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const userId = randomUUID();
    const roomId = randomUUID();
    const repairOrganizationId = randomUUID();
    const inRepairEquipmentId = randomUUID();
    const availableEquipmentId = randomUUID();
    const decisionId = randomUUID();

    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO users (id, username, password_hash)
         VALUES ($1, $2, 'test-hash')`,
        [userId, `user-${userId}`],
      );
      await client.query(
        'INSERT INTO room (id, name) VALUES ($1, $2)',
        [roomId, `Room-${roomId}`],
      );
      await client.query(
        'INSERT INTO repair_organization (id, name) VALUES ($1, $2)',
        [repairOrganizationId, `Repair-${repairOrganizationId}`],
      );
      await client.query(
        `INSERT INTO equipment (
          id, inventory_number, name, type, status, technical_state,
          repair_organization_id, registered_at
        ) VALUES ($1, $2, 'Test', 'PC', 'в ремонте', 'неисправна', $3, NOW())`,
        [inRepairEquipmentId, `INV-${inRepairEquipmentId}`, repairOrganizationId],
      );
      await client.query(
        `INSERT INTO equipment (
          id, inventory_number, name, type, status, technical_state,
          room_id, registered_at
        ) VALUES ($1, $2, 'Test', 'PC', 'доступна', 'исправна', $3, NOW())`,
        [availableEquipmentId, `INV-${availableEquipmentId}`, roomId],
      );
      await client.query(
        `INSERT INTO writeoff_decision (
          id, equipment_id, reason, decided_at, approved_by_user_id
        ) VALUES ($1, $2, 'Approved', NOW(), $3)`,
        [decisionId, inRepairEquipmentId, userId],
      );

      const inconsistentSnapshots = [
        {
          equipmentId: inRepairEquipmentId,
          locationType: 'склад',
          locationId: roomId,
          statusBefore: 'в ремонте',
          reason: null,
          writeoffDecisionId: decisionId,
        },
        {
          equipmentId: availableEquipmentId,
          locationType: 'ремонтная организация',
          locationId: repairOrganizationId,
          statusBefore: 'доступна',
          reason: 'Approved',
          writeoffDecisionId: null,
        },
      ];

      for (const snapshot of inconsistentSnapshots) {
        await client.query('SAVEPOINT writeoff_snapshot');
        await expect(client.query(
          `INSERT INTO operation (
            id, equipment_id, user_id, type, occurred_at,
            from_location_type, from_location_id, from_location_label,
            status_before, status_after, reason, writeoff_decision_id
          ) VALUES (
            $1, $2, $3, 'списание', NOW(),
            $4, $5, 'Snapshot',
            $6, 'списана', $7, $8
          )`,
          [
            randomUUID(),
            snapshot.equipmentId,
            userId,
            snapshot.locationType,
            snapshot.locationId,
            snapshot.statusBefore,
            snapshot.reason,
            snapshot.writeoffDecisionId,
          ],
        )).rejects.toThrow('operation_type_snapshot_check');
        await client.query('ROLLBACK TO SAVEPOINT writeoff_snapshot');
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('rejects destination snapshots on write-offs from storage and repair', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const userId = randomUUID();
    const roomId = randomUUID();
    const repairOrganizationId = randomUUID();
    const decisionId = randomUUID();
    const availableEquipmentId = randomUUID();
    const inRepairEquipmentId = randomUUID();

    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO users (id, username, password_hash) VALUES ($1, $2, 'test-hash')`,
        [userId, `user-${userId}`],
      );
      await client.query('INSERT INTO room (id, name) VALUES ($1, $2)', [
        roomId, `Room-${roomId}`,
      ]);
      await client.query('INSERT INTO repair_organization (id, name) VALUES ($1, $2)', [
        repairOrganizationId, `Repair-${repairOrganizationId}`,
      ]);
      await client.query(
        `INSERT INTO equipment (
          id, inventory_number, name, type, status, technical_state, room_id, registered_at
        ) VALUES ($1, $2, 'Test', 'PC', 'доступна', 'исправна', $3, NOW())`,
        [availableEquipmentId, `INV-${availableEquipmentId}`, roomId],
      );
      await client.query(
        `INSERT INTO equipment (
          id, inventory_number, name, type, status, technical_state,
          repair_organization_id, registered_at
        ) VALUES ($1, $2, 'Test', 'PC', 'в ремонте', 'неисправна', $3, NOW())`,
        [inRepairEquipmentId, `INV-${inRepairEquipmentId}`, repairOrganizationId],
      );
      await client.query(
        `INSERT INTO writeoff_decision (id, equipment_id, reason, decided_at, approved_by_user_id)
         VALUES ($1, $2, 'Approved', NOW(), $3)`,
        [decisionId, inRepairEquipmentId, userId],
      );

      for (const [equipmentId, locationType, locationId, statusBefore, reason, decision] of [
        [availableEquipmentId, 'кабинет', roomId, 'доступна', 'Approved', null],
        [inRepairEquipmentId, 'ремонтная организация', repairOrganizationId, 'в ремонте', null, decisionId],
      ]) {
        await client.query('SAVEPOINT destination_snapshot');
        await expect(client.query(
          `INSERT INTO operation (
            id, equipment_id, user_id, type, occurred_at,
            from_location_type, from_location_id, from_location_label,
            to_location_type, to_location_id, to_location_label,
            status_before, status_after, reason, writeoff_decision_id
          ) VALUES (
            $1, $2, $3, 'списание', NOW(), $4, $5, 'Source',
            'кабинет', $6, 'Destination', $7, 'списана', $8, $9
          )`,
          [randomUUID(), equipmentId, userId, locationType, locationId, roomId,
            statusBefore, reason, decision],
        )).rejects.toThrow('operation_type_snapshot_check');
        await client.query('ROLLBACK TO SAVEPOINT destination_snapshot');
        await expect(client.query(
          `INSERT INTO operation (
            id, equipment_id, user_id, type, occurred_at,
            from_location_type, from_location_id, from_location_label,
            status_before, status_after, reason, writeoff_decision_id
          ) VALUES (
            $1, $2, $3, 'списание', NOW(), $4, $5, 'Source',
            $6, 'списана', $7, $8
          )`,
          [randomUUID(), equipmentId, userId, locationType, locationId,
            statusBefore, reason, decision],
        )).resolves.toBeDefined();
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('enforces allowed status transitions for technical-state checks', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const userId = randomUUID();
    const roomId = randomUUID();
    const equipmentId = randomUUID();
    const insertCheckOperation = (
      statusBefore: string | null,
      statusAfter: string | null,
      technicalStateBefore: string,
      technicalStateAfter: string,
    ) => client.query(
      `INSERT INTO operation (
        id, equipment_id, user_id, type, occurred_at,
        status_before, status_after, technical_state_before, technical_state_after
      ) VALUES ($1, $2, $3, 'проверка технического состояния', NOW(), $4, $5, $6, $7)`,
      [
        randomUUID(),
        equipmentId,
        userId,
        statusBefore,
        statusAfter,
        technicalStateBefore,
        technicalStateAfter,
      ],
    );

    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO users (id, username, password_hash)
         VALUES ($1, $2, 'test-hash')`,
        [userId, `user-${userId}`],
      );
      await client.query(
        'INSERT INTO room (id, name) VALUES ($1, $2)',
        [roomId, `Room-${roomId}`],
      );
      await client.query(
        `INSERT INTO equipment (
          id, inventory_number, name, type, status, technical_state,
          room_id, registered_at
        ) VALUES ($1, $2, 'Test', 'PC', 'доступна', 'исправна', $3, NOW())`,
        [equipmentId, `INV-${equipmentId}`, roomId],
      );

      for (const [statusBefore, statusAfter, stateBefore, stateAfter] of [
        [null, null, 'исправна', 'повреждена'],
        ['доступна', 'ожидает ремонта', 'повреждена', 'неисправна'],
        ['ожидает ремонта', 'доступна', 'неисправна', 'исправна'],
      ] as const) {
        await expect(insertCheckOperation(
          statusBefore,
          statusAfter,
          stateBefore,
          stateAfter,
        )).resolves.toBeDefined();
      }

      for (const [statusBefore, statusAfter, stateBefore, stateAfter] of [
        ['выдана', 'списана', 'исправна', 'неисправна'],
        ['доступна', null, 'исправна', 'неисправна'],
        ['доступна', 'доступна', 'исправна', 'неисправна'],
      ] as const) {
        await client.query('SAVEPOINT invalid_inspection_transition');
        await expect(insertCheckOperation(
          statusBefore,
          statusAfter,
          stateBefore,
          stateAfter,
        )).rejects.toThrow('operation_technical_state_status_transition_check');
        await client.query('ROLLBACK TO SAVEPOINT invalid_inspection_transition');
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('rejects accounting snapshots on registration operations', async () => {
    const client = await getConnection().underlyingDriver().connect();
    const userId = randomUUID();
    const roomId = randomUUID();
    const equipmentId = randomUUID();

    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO users (id, username, password_hash)
         VALUES ($1, $2, 'test-hash')`,
        [userId, `user-${userId}`],
      );
      await client.query(
        'INSERT INTO room (id, name) VALUES ($1, $2)',
        [roomId, `Room-${roomId}`],
      );
      await client.query(
        `INSERT INTO equipment (
          id, inventory_number, name, type, status, technical_state,
          room_id, registered_at
        ) VALUES ($1, $2, 'Test', 'PC', 'доступна', 'исправна', $3, NOW())`,
        [equipmentId, `INV-${equipmentId}`, roomId],
      );

      await expect(client.query(
        `INSERT INTO operation (
          id, equipment_id, user_id, type, occurred_at,
          to_location_type, to_location_id, to_location_label,
          status_after, technical_state_after, name_before, name_after
        ) VALUES (
          $1, $2, $3, 'регистрация', NOW(),
          'кабинет', $4, 'Room',
          'доступна', 'исправна', 'Old name', 'New name'
        )`,
        [randomUUID(), equipmentId, userId, roomId],
      )).rejects.toThrow('operation_data_change_snapshot_check');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
