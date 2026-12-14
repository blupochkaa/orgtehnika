#!/bin/sh
set -eu

: "${POSTGRES_HOST:?POSTGRES_HOST is required}"
: "${POSTGRES_DB:?POSTGRES_DB is required}"
: "${POSTGRES_USER:?POSTGRES_USER is required}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
: "${APP_RUNTIME_PASSWORD:?APP_RUNTIME_PASSWORD is required}"
: "${DB_MIGRATOR_PASSWORD:?DB_MIGRATOR_PASSWORD is required}"
: "${SHADOW_DATABASE_NAME:?SHADOW_DATABASE_NAME is required}"

if [ "$POSTGRES_DB" = "$SHADOW_DATABASE_NAME" ]; then
  echo "The shadow database must be different from the application database." >&2
  exit 1
fi

export PGPASSWORD="$POSTGRES_PASSWORD"

psql -X --set=ON_ERROR_STOP=1 \
  --host="$POSTGRES_HOST" \
  --username="$POSTGRES_USER" \
  --dbname="$POSTGRES_DB" <<'SQL'
\getenv runtime_password APP_RUNTIME_PASSWORD
\getenv migrator_password DB_MIGRATOR_PASSWORD
\getenv database_name POSTGRES_DB

SELECT format('CREATE ROLE app_runtime LOGIN PASSWORD %L', :'runtime_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime')
\gexec
ALTER ROLE app_runtime WITH
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
  PASSWORD :'runtime_password';

SELECT format('CREATE ROLE db_migrator LOGIN PASSWORD %L', :'migrator_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'db_migrator')
\gexec
ALTER ROLE db_migrator WITH
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT
  PASSWORD :'migrator_password';

DO $$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT granted.rolname AS granted_role, member.rolname AS member_role
    FROM pg_auth_members m
    JOIN pg_roles granted ON granted.oid = m.roleid
    JOIN pg_roles member ON member.oid = m.member
    WHERE member.rolname IN ('app_runtime', 'db_migrator')
       OR granted.rolname IN ('app_runtime', 'db_migrator')
  LOOP
    EXECUTE format('REVOKE %I FROM %I', item.granted_role, item.member_role);
  END LOOP;
END;
$$;

GRANT CONNECT ON DATABASE :"database_name" TO app_runtime, db_migrator;
REVOKE CREATE ON DATABASE :"database_name" FROM app_runtime, db_migrator;
GRANT USAGE ON SCHEMA public TO app_runtime, db_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, app_runtime;
GRANT CREATE ON SCHEMA public TO db_migrator;

DO $$
DECLARE
  item record;
  object_kind text;
BEGIN
  FOR item IN
    SELECT n.nspname, c.relname, c.relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
      AND c.relowner <> 'db_migrator'::regrole
  LOOP
    object_kind := CASE item.relkind
      WHEN 'S' THEN 'SEQUENCE'
      WHEN 'v' THEN 'VIEW'
      WHEN 'm' THEN 'MATERIALIZED VIEW'
      WHEN 'f' THEN 'FOREIGN TABLE'
      ELSE 'TABLE'
    END;
    EXECUTE format(
      'ALTER %s %I.%I OWNER TO db_migrator',
      object_kind,
      item.nspname,
      item.relname
    );
  END LOOP;

  FOR item IN
    SELECT n.nspname, t.typname
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typtype IN ('e', 'd')
      AND t.typowner <> 'db_migrator'::regrole
  LOOP
    EXECUTE format(
      'ALTER TYPE %I.%I OWNER TO db_migrator',
      item.nspname,
      item.typname
    );
  END LOOP;

  FOR item IN
    SELECT
      n.nspname,
      p.proname,
      p.prokind,
      pg_get_function_identity_arguments(p.oid) AS identity_arguments
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind IN ('f', 'p')
      AND p.proowner <> 'db_migrator'::regrole
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass
          AND d.objid = p.oid
          AND d.deptype = 'e'
      )
  LOOP
    object_kind := CASE item.prokind
      WHEN 'p' THEN 'PROCEDURE'
      ELSE 'FUNCTION'
    END;
    EXECUTE format(
      'ALTER %s %I.%I(%s) OWNER TO db_migrator',
      object_kind,
      item.nspname,
      item.proname,
      item.identity_arguments
    );
  END LOOP;
END;
$$;
SQL

psql -X --set=ON_ERROR_STOP=1 \
  --host="$POSTGRES_HOST" \
  --username="$POSTGRES_USER" \
  --dbname=postgres \
  --set=shadow_database="$SHADOW_DATABASE_NAME" <<'SQL'
SELECT format('CREATE DATABASE %I OWNER db_migrator', :'shadow_database')
WHERE NOT EXISTS (
  SELECT 1 FROM pg_database WHERE datname = :'shadow_database'
);
\gexec

SELECT format('ALTER DATABASE %I OWNER TO db_migrator', :'shadow_database')
WHERE EXISTS (
  SELECT 1
  FROM pg_database d
  JOIN pg_roles r ON r.oid = d.datdba
  WHERE d.datname = :'shadow_database'
    AND r.rolname = current_user
);
\gexec

SELECT CASE WHEN r.rolname = 'db_migrator' THEN 'true' ELSE 'false' END
  AS shadow_owned_by_migrator
FROM pg_database d
JOIN pg_roles r ON r.oid = d.datdba
WHERE d.datname = :'shadow_database'
\gset
\if :shadow_owned_by_migrator
\else
\echo 'The existing shadow database must be owned by db_migrator or the bootstrap user.'
\quit 1
\endif
SQL

unset PGPASSWORD
