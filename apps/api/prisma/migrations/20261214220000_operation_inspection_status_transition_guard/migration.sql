ALTER TABLE "operation"
    ADD CONSTRAINT "operation_technical_state_status_transition_check"
    CHECK (
        "type" <> 'проверка технического состояния'
        OR COALESCE(
            (
                "status_before" IS NULL
                AND "status_after" IS NULL
            )
            OR (
                "status_before" = 'доступна'
                AND "status_after" = 'ожидает ремонта'
                AND "technical_state_after" = 'неисправна'
            )
            OR (
                "status_before" = 'ожидает ремонта'
                AND "status_after" = 'доступна'
                AND "technical_state_after" = 'исправна'
            ),
            false
        )
    );
