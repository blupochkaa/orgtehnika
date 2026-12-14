REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, app_runtime;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, app_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, app_runtime;

GRANT USAGE ON SCHEMA public TO app_runtime;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "users" TO app_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "user_role" TO app_runtime;
GRANT SELECT ON TABLE "role" TO app_runtime;

GRANT SELECT, INSERT, UPDATE ON TABLE
    "equipment",
    "employee",
    "room",
    "warehouse",
    "repair_organization"
TO app_runtime;

GRANT SELECT, INSERT ON TABLE
    "operation",
    "writeoff_decision",
    "security_event"
TO app_runtime;
