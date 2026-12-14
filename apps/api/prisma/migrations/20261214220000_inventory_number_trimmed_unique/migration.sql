DROP INDEX "equipment_inventory_number_ci_key";

CREATE UNIQUE INDEX "equipment_inventory_number_ci_key"
    ON "equipment" (lower(btrim("inventory_number")));