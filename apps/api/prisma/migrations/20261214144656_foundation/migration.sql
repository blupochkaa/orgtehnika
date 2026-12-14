-- CreateEnum
CREATE TYPE "equipment_status" AS ENUM ('доступна', 'выдана', 'ожидает ремонта', 'в ремонте', 'списана');

-- CreateEnum
CREATE TYPE "technical_state" AS ENUM ('исправна', 'повреждена', 'неисправна');

-- CreateEnum
CREATE TYPE "employee_work_status" AS ENUM ('работает', 'уволен');

-- CreateEnum
CREATE TYPE "location_type" AS ENUM ('кабинет', 'склад', 'сотрудник', 'ремонтная организация');

-- CreateEnum
CREATE TYPE "operation_type" AS ENUM ('регистрация', 'выдача', 'возврат', 'перемещение', 'отправка в ремонт', 'завершение ремонта', 'проверка технического состояния', 'изменение учётных данных', 'списание');

-- CreateEnum
CREATE TYPE "security_event_type" AS ENUM ('неудачная авторизация', 'попытка доступа без полномочий');

-- CreateTable
CREATE TABLE "equipment" (
    "id" UUID NOT NULL,
    "inventory_number" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "type" VARCHAR(100) NOT NULL,
    "status" "equipment_status" NOT NULL,
    "technical_state" "technical_state" NOT NULL,
    "room_id" UUID,
    "warehouse_id" UUID,
    "employee_id" UUID,
    "repair_organization_id" UUID,
    "registered_at" TIMESTAMPTZ(6) NOT NULL,
    "description" VARCHAR(2000),

    CONSTRAINT "equipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee" (
    "id" UUID NOT NULL,
    "surname" VARCHAR(100) NOT NULL,
    "first_name" VARCHAR(100) NOT NULL,
    "patronymic" VARCHAR(100),
    "department" VARCHAR(150),
    "work_status" "employee_work_status" NOT NULL,

    CONSTRAINT "employee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "username" VARCHAR(100) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "employee_id" UUID,
    "is_blocked" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role" (
    "id" UUID NOT NULL,
    "name" VARCHAR(64) NOT NULL,

    CONSTRAINT "role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_role" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,

    CONSTRAINT "user_role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "room" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "room_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "warehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repair_organization" (
    "id" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "contact_details" VARCHAR(255),
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "repair_organization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operation" (
    "id" UUID NOT NULL,
    "equipment_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" "operation_type" NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "from_location_type" "location_type",
    "from_location_id" UUID,
    "from_location_label" VARCHAR(500),
    "to_location_type" "location_type",
    "to_location_id" UUID,
    "to_location_label" VARCHAR(500),
    "status_before" "equipment_status",
    "status_after" "equipment_status",
    "technical_state_before" "technical_state",
    "technical_state_after" "technical_state",
    "name_before" VARCHAR(200),
    "name_after" VARCHAR(200),
    "type_before" VARCHAR(100),
    "type_after" VARCHAR(100),
    "description_before" VARCHAR(2000),
    "description_after" VARCHAR(2000),
    "reason" VARCHAR(500),
    "comment" VARCHAR(2000),
    "planned_return_at" TIMESTAMPTZ(6),
    "repair_result" VARCHAR(2000),
    "writeoff_decision_id" UUID,

    CONSTRAINT "operation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "writeoff_decision" (
    "id" UUID NOT NULL,
    "equipment_id" UUID NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "decided_at" TIMESTAMPTZ(6) NOT NULL,
    "approved_by_user_id" UUID NOT NULL,

    CONSTRAINT "writeoff_decision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_event" (
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "type" "security_event_type" NOT NULL,
    "username" VARCHAR(100),
    "user_id" UUID,
    "description" VARCHAR(1000),
    "source_ip" VARCHAR(45),

    CONSTRAINT "security_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_employee_id_key" ON "users"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "role_name_key" ON "role"("name");

-- CreateIndex
CREATE UNIQUE INDEX "user_role_user_id_role_id_key" ON "user_role"("user_id", "role_id");

-- CreateIndex
CREATE UNIQUE INDEX "operation_writeoff_decision_id_key" ON "operation"("writeoff_decision_id");

-- CreateIndex
CREATE UNIQUE INDEX "writeoff_decision_equipment_id_key" ON "writeoff_decision"("equipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "writeoff_decision_id_equipment_id_key" ON "writeoff_decision"("id", "equipment_id");

-- AddForeignKey
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "room"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouse"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "equipment" ADD CONSTRAINT "equipment_repair_organization_id_fkey" FOREIGN KEY ("repair_organization_id") REFERENCES "repair_organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "role"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operation" ADD CONSTRAINT "operation_equipment_id_fkey" FOREIGN KEY ("equipment_id") REFERENCES "equipment"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operation" ADD CONSTRAINT "operation_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operation" ADD CONSTRAINT "operation_writeoff_decision_id_fkey" FOREIGN KEY ("writeoff_decision_id") REFERENCES "writeoff_decision"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "writeoff_decision" ADD CONSTRAINT "writeoff_decision_equipment_id_fkey" FOREIGN KEY ("equipment_id") REFERENCES "equipment"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "writeoff_decision" ADD CONSTRAINT "writeoff_decision_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "security_event" ADD CONSTRAINT "security_event_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- Enforce case-insensitive uniqueness required by the domain specification.
CREATE UNIQUE INDEX "equipment_inventory_number_ci_key"
    ON "equipment" (lower("inventory_number"));
CREATE UNIQUE INDEX "users_username_ci_key"
    ON "users" (lower("username"));
CREATE UNIQUE INDEX "room_name_ci_key"
    ON "room" (lower("name"));
CREATE UNIQUE INDEX "warehouse_name_ci_key"
    ON "warehouse" (lower("name"));
CREATE UNIQUE INDEX "repair_organization_name_ci_key"
    ON "repair_organization" (lower("name"));

-- The status and current-location relation are one database invariant.
ALTER TABLE "equipment"
    ADD CONSTRAINT "equipment_location_status_check"
    CHECK (
        (
            "status" IN ('доступна', 'ожидает ремонта')
            AND num_nonnulls("room_id", "warehouse_id") = 1
            AND "employee_id" IS NULL
            AND "repair_organization_id" IS NULL
        )
        OR (
            "status" = 'выдана'
            AND "room_id" IS NULL
            AND "warehouse_id" IS NULL
            AND "employee_id" IS NOT NULL
            AND "repair_organization_id" IS NULL
        )
        OR (
            "status" = 'в ремонте'
            AND "room_id" IS NULL
            AND "warehouse_id" IS NULL
            AND "employee_id" IS NULL
            AND "repair_organization_id" IS NOT NULL
        )
        OR (
            "status" = 'списана'
            AND num_nonnulls(
                "room_id",
                "warehouse_id",
                "employee_id",
                "repair_organization_id"
            ) = 0
        )
    );

ALTER TABLE "equipment"
    ADD CONSTRAINT "equipment_technical_status_check"
    CHECK (
        (
            "status" <> 'выдана'
            OR "technical_state" = 'исправна'
        )
        AND (
            "status" <> 'ожидает ремонта'
            OR "technical_state" IN ('повреждена', 'неисправна')
        )
        AND (
            "technical_state" <> 'неисправна'
            OR "status" IN ('ожидает ремонта', 'в ремонте')
        )
    );

ALTER TABLE "operation"
    ADD CONSTRAINT "operation_from_location_snapshot_check"
    CHECK (
        (
            "from_location_type" IS NULL
            AND "from_location_id" IS NULL
            AND "from_location_label" IS NULL
        )
        OR (
            "from_location_type" IS NOT NULL
            AND "from_location_id" IS NOT NULL
            AND "from_location_label" IS NOT NULL
        )
    );

ALTER TABLE "operation"
    ADD CONSTRAINT "operation_to_location_snapshot_check"
    CHECK (
        (
            "to_location_type" IS NULL
            AND "to_location_id" IS NULL
            AND "to_location_label" IS NULL
        )
        OR (
            "to_location_type" IS NOT NULL
            AND "to_location_id" IS NOT NULL
            AND "to_location_label" IS NOT NULL
        )
    );

ALTER TABLE "operation"
    ADD CONSTRAINT "operation_type_snapshot_check"
    CHECK (
        COALESCE(
            CASE "type"
                WHEN 'регистрация' THEN
                    "from_location_type" IS NULL
                    AND "to_location_type" IN ('кабинет', 'склад')
                WHEN 'выдача' THEN
                    "from_location_type" IN ('кабинет', 'склад')
                    AND "to_location_type" = 'сотрудник'
                WHEN 'возврат' THEN
                    "from_location_type" = 'сотрудник'
                    AND "to_location_type" IN ('кабинет', 'склад')
                WHEN 'перемещение' THEN
                    "from_location_type" IN ('кабинет', 'склад')
                    AND "to_location_type" IN ('кабинет', 'склад')
                WHEN 'отправка в ремонт' THEN
                    "from_location_type" IN ('кабинет', 'склад')
                    AND "to_location_type" = 'ремонтная организация'
                WHEN 'завершение ремонта' THEN
                    (
                        "status_after" = 'доступна'
                        AND "from_location_type" = 'ремонтная организация'
                        AND "to_location_type" IN ('кабинет', 'склад')
                    )
                    OR (
                        "status_after" = 'в ремонте'
                        AND "from_location_type" IS NULL
                        AND "to_location_type" IS NULL
                    )
                WHEN 'проверка технического состояния' THEN
                    "from_location_type" IS NULL
                    AND "to_location_type" IS NULL
                WHEN 'изменение учётных данных' THEN
                    "from_location_type" IS NULL
                    AND "to_location_type" IS NULL
                WHEN 'списание' THEN
                    "from_location_type" IS NOT NULL
                    AND "to_location_type" IS NULL
            END,
            false
        )
    );

ALTER TABLE "operation"
    ADD CONSTRAINT "operation_type_fields_check"
    CHECK (
        COALESCE(
            CASE "type"
                WHEN 'регистрация' THEN
                    "status_before" IS NULL
                    AND (
                        (
                            "status_after" = 'доступна'
                            AND "technical_state_after" IN ('исправна', 'повреждена')
                        )
                        OR (
                            "status_after" = 'ожидает ремонта'
                            AND "technical_state_after" = 'неисправна'
                        )
                    )
                    AND "technical_state_before" IS NULL
                    AND "planned_return_at" IS NULL
                    AND "repair_result" IS NULL
                    AND "writeoff_decision_id" IS NULL
                WHEN 'выдача' THEN
                    "status_before" = 'доступна'
                    AND "status_after" = 'выдана'
                    AND "planned_return_at" > "occurred_at"
                    AND "technical_state_before" IS NULL
                    AND "technical_state_after" IS NULL
                    AND "repair_result" IS NULL
                    AND "writeoff_decision_id" IS NULL
                WHEN 'возврат' THEN
                    "status_before" = 'выдана'
                    AND (
                        (
                            "status_after" = 'доступна'
                            AND "technical_state_after" IN ('исправна', 'повреждена')
                        )
                        OR (
                            "status_after" = 'ожидает ремонта'
                            AND "technical_state_after" = 'неисправна'
                        )
                    )
                    AND "technical_state_before" IS NULL
                    AND "planned_return_at" IS NULL
                    AND "repair_result" IS NULL
                    AND "writeoff_decision_id" IS NULL
                WHEN 'перемещение' THEN
                    "status_before" IS NULL
                    AND "status_after" IS NULL
                    AND "technical_state_before" IS NULL
                    AND "technical_state_after" IS NULL
                    AND "planned_return_at" IS NULL
                    AND "repair_result" IS NULL
                    AND "writeoff_decision_id" IS NULL
                WHEN 'отправка в ремонт' THEN
                    "status_before" IN ('доступна', 'ожидает ремонта')
                    AND "status_after" = 'в ремонте'
                    AND "reason" IS NOT NULL
                    AND "technical_state_before" IS NULL
                    AND "technical_state_after" IS NULL
                    AND "planned_return_at" IS NULL
                    AND "repair_result" IS NULL
                    AND "writeoff_decision_id" IS NULL
                WHEN 'завершение ремонта' THEN
                    "status_before" = 'в ремонте'
                    AND "repair_result" IS NOT NULL
                    AND (
                        (
                            "status_after" = 'доступна'
                            AND "technical_state_after" IN ('исправна', 'повреждена')
                        )
                        OR (
                            "status_after" = 'в ремонте'
                            AND "technical_state_before" IS NULL
                            AND "technical_state_after" IS NULL
                        )
                    )
                    AND "planned_return_at" IS NULL
                    AND "writeoff_decision_id" IS NULL
                WHEN 'проверка технического состояния' THEN
                    "technical_state_before" IS NOT NULL
                    AND "technical_state_after" IS NOT NULL
                    AND "planned_return_at" IS NULL
                    AND "repair_result" IS NULL
                    AND "writeoff_decision_id" IS NULL
                WHEN 'изменение учётных данных' THEN
                    (
                        (
                            "name_before" IS NULL
                            AND "name_after" IS NULL
                        )
                        OR (
                            "name_before" IS NOT NULL
                            AND "name_after" IS NOT NULL
                            AND "name_before" IS DISTINCT FROM "name_after"
                        )
                    )
                    AND (
                        (
                            "type_before" IS NULL
                            AND "type_after" IS NULL
                        )
                        OR (
                            "type_before" IS NOT NULL
                            AND "type_after" IS NOT NULL
                            AND "type_before" IS DISTINCT FROM "type_after"
                        )
                    )
                    AND (
                        (
                            "description_before" IS NULL
                            AND "description_after" IS NULL
                        )
                        OR (
                            "description_before" IS NOT NULL
                            AND "description_after" IS NOT NULL
                            AND "description_before" IS DISTINCT FROM "description_after"
                        )
                    )
                    AND (
                        "name_before" IS NOT NULL
                        OR "type_before" IS NOT NULL
                        OR "description_before" IS NOT NULL
                    )
                    AND "status_before" IS NULL
                    AND "status_after" IS NULL
                    AND "technical_state_before" IS NULL
                    AND "technical_state_after" IS NULL
                    AND "planned_return_at" IS NULL
                    AND "repair_result" IS NULL
                    AND "writeoff_decision_id" IS NULL
                WHEN 'списание' THEN
                    "status_before" IN ('доступна', 'ожидает ремонта', 'в ремонте')
                    AND "status_after" = 'списана'
                    AND "technical_state_before" IS NULL
                    AND "technical_state_after" IS NULL
                    AND "planned_return_at" IS NULL
                    AND "repair_result" IS NULL
                    AND (
                        (
                            "status_before" = 'в ремонте'
                            AND "writeoff_decision_id" IS NOT NULL
                            AND "reason" IS NULL
                        )
                        OR (
                            "status_before" <> 'в ремонте'
                            AND "writeoff_decision_id" IS NULL
                            AND "reason" IS NOT NULL
                        )
                    )
            END,
            false
        )
    );

ALTER TABLE "operation"
    ADD CONSTRAINT "operation_writeoff_decision_equipment_fkey"
    FOREIGN KEY ("writeoff_decision_id", "equipment_id")
    REFERENCES "writeoff_decision" ("id", "equipment_id")
    ON DELETE RESTRICT
    ON UPDATE RESTRICT;

ALTER TABLE "role"
    ADD CONSTRAINT "role_name_fixed_check"
    CHECK (
        "name" IN (
            'Администратор',
            'Ответственный за оргтехнику',
            'Сотрудник',
            'Бухгалтер'
        )
    );

INSERT INTO "role" ("id", "name") VALUES
    ('00000000-0000-4000-8000-000000000001', 'Администратор'),
    ('00000000-0000-4000-8000-000000000002', 'Ответственный за оргтехнику'),
    ('00000000-0000-4000-8000-000000000003', 'Сотрудник'),
    ('00000000-0000-4000-8000-000000000004', 'Бухгалтер');

CREATE FUNCTION "reject_protected_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Physical deletion from % is prohibited', TG_TABLE_NAME
        USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "prohibit_employee_delete"
    BEFORE DELETE ON "employee"
    FOR EACH ROW EXECUTE FUNCTION "reject_protected_delete"();
CREATE TRIGGER "prohibit_room_delete"
    BEFORE DELETE ON "room"
    FOR EACH ROW EXECUTE FUNCTION "reject_protected_delete"();
CREATE TRIGGER "prohibit_warehouse_delete"
    BEFORE DELETE ON "warehouse"
    FOR EACH ROW EXECUTE FUNCTION "reject_protected_delete"();
CREATE TRIGGER "prohibit_repair_organization_delete"
    BEFORE DELETE ON "repair_organization"
    FOR EACH ROW EXECUTE FUNCTION "reject_protected_delete"();

CREATE FUNCTION "reject_role_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'System roles cannot be changed'
        USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "prohibit_role_mutation"
    BEFORE INSERT OR UPDATE OR DELETE ON "role"
    FOR EACH ROW EXECUTE FUNCTION "reject_role_mutation"();

CREATE FUNCTION "reject_operation_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Operation history is immutable'
        USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "prohibit_operation_mutation"
    BEFORE UPDATE OR DELETE ON "operation"
    FOR EACH ROW EXECUTE FUNCTION "reject_operation_mutation"();

CREATE FUNCTION "protect_security_event"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE'
        AND OLD."user_id" IS NOT NULL
        AND NEW."user_id" IS NULL
        AND (to_jsonb(OLD) - 'user_id') = (to_jsonb(NEW) - 'user_id')
    THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Security event history is immutable'
        USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER "prohibit_security_event_mutation"
    BEFORE UPDATE OR DELETE ON "security_event"
    FOR EACH ROW EXECUTE FUNCTION "protect_security_event"();
