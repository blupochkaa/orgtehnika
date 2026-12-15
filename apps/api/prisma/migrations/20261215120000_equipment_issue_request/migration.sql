CREATE TABLE "equipment_issue_request" (
    "request_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "actor_roles" TEXT[] NOT NULL,
    "equipment_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "planned_return_at" TIMESTAMPTZ(6) NOT NULL,
    "state" VARCHAR(16) NOT NULL,
    "operation_id" UUID,
    "error_status" INTEGER,
    "error_code" VARCHAR(100),
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "equipment_issue_request_pkey" PRIMARY KEY ("request_id"),
    CONSTRAINT "equipment_issue_request_operation_id_fkey" FOREIGN KEY ("operation_id") REFERENCES "operation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "equipment_issue_request_state_check" CHECK (
      ("state" = 'PROCESSING' AND "operation_id" IS NULL AND "error_status" IS NULL AND "error_code" IS NULL AND "error_message" IS NULL)
      OR ("state" = 'SUCCEEDED' AND "operation_id" IS NOT NULL AND "error_status" IS NULL AND "error_code" IS NULL AND "error_message" IS NULL)
      OR ("state" = 'REJECTED' AND "operation_id" IS NULL AND "error_status" IS NOT NULL AND "error_code" IS NOT NULL AND "error_message" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX "equipment_issue_request_operation_id_key" ON "equipment_issue_request"("operation_id");
GRANT SELECT, INSERT, UPDATE ON TABLE "equipment_issue_request" TO app_runtime;
