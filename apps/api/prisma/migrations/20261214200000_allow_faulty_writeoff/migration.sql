ALTER TABLE "equipment"
    DROP CONSTRAINT "equipment_technical_status_check";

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
            OR "status" IN ('ожидает ремонта', 'в ремонте', 'списана')
        )
    );
