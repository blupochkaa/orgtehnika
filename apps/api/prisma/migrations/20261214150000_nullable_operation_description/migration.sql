ALTER TABLE "operation"
    DROP CONSTRAINT "operation_type_fields_check";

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
                            "status_before" = 'в ремонте'
                            AND "status_after" = 'доступна'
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
                        OR "description_before" IS DISTINCT FROM "description_after"
                    )
                    AND (
                        "name_before" IS NOT NULL
                        OR "type_before" IS NOT NULL
                        OR "description_before" IS DISTINCT FROM "description_after"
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
