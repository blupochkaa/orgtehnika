ALTER TABLE "operation"
    DROP CONSTRAINT "operation_type_snapshot_check";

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
                        AND "status_before" = 'в ремонте'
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
                    "to_location_type" IS NULL
                    AND (
                        (
                            "status_before" IN ('доступна', 'ожидает ремонта')
                            AND "from_location_type" IN ('кабинет', 'склад')
                        )
                        OR (
                            "status_before" = 'в ремонте'
                            AND "from_location_type" = 'ремонтная организация'
                        )
                    )
            END,
            false
        )
    );
