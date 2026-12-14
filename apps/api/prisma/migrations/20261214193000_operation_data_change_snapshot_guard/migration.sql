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
