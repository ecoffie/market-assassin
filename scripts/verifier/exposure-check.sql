-- Run BEFORE enabling the verifier, as the database owner, after applying 20261222_mindy_verifier.sql:
--   psql -v ON_ERROR_STOP=1 -f scripts/verifier/exposure-check.sql
-- ONE query. It must return ZERO rows. Every row is something mindy_verifier could reach beyond the verify functions
-- (privileges granted to PUBLIC cannot be denied to a single role in Postgres, so they are listed here for review),
-- or a role setting that is not the approved one. If the role does not exist the query returns a `role_missing` row:
-- an absent role is never "nothing exposed".
--
-- finding           what it means
-- role_missing      mindy_verifier does not exist (migration not applied, or applied to another database)
-- relation          a table, view, materialized view, partitioned or foreign table it can read or write, at table level
--                   (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER) or on any single column
--                   (SELECT, INSERT, UPDATE, REFERENCES)
-- sequence          a sequence it can USAGE, SELECT or UPDATE (nextval / currval / setval leak or change state)
-- function          a SECURITY DEFINER or volatile function outside `verify` it can execute (callable through PUBLIC)
-- schema_create     a schema (or the database) where it can CREATE objects
-- role_attribute    superuser, bypassrls, createrole, createdb, replication, inherit; or a connection limit that is not 1 or 2
-- role_membership   a role it is a member of, or a role that is a member of it (other than the user running this check)

WITH r AS (SELECT * FROM pg_roles WHERE rolname = 'mindy_verifier')
SELECT 'role_missing' AS finding, NULL::text AS schema, 'mindy_verifier' AS object, 'role does not exist' AS detail
WHERE NOT EXISTS (SELECT 1 FROM r)

UNION ALL
SELECT 'relation', n.nspname, c.relname,
       concat_ws(', ',
         CASE WHEN has_table_privilege(r.oid, c.oid, 'SELECT') THEN 'table SELECT' END,
         CASE WHEN has_table_privilege(r.oid, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE') THEN 'table write' END,
         CASE WHEN has_table_privilege(r.oid, c.oid, 'REFERENCES, TRIGGER') THEN 'table REFERENCES/TRIGGER' END,
         CASE WHEN has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES') THEN 'column-level privilege' END)
FROM r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'v', 'm', 'p', 'f')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'verify')
  AND (has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       OR has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))

UNION ALL
SELECT 'sequence', n.nspname, c.relname,
       concat_ws(', ',
         CASE WHEN has_sequence_privilege(r.oid, c.oid, 'USAGE') THEN 'USAGE' END,
         CASE WHEN has_sequence_privilege(r.oid, c.oid, 'SELECT') THEN 'SELECT' END,
         CASE WHEN has_sequence_privilege(r.oid, c.oid, 'UPDATE') THEN 'UPDATE' END)
FROM r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'S'
  AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'verify')
  AND has_sequence_privilege(r.oid, c.oid, 'USAGE, SELECT, UPDATE')

UNION ALL
SELECT 'function', n.nspname, p.proname,
       concat_ws(', ', CASE WHEN p.prosecdef THEN 'security definer' END, CASE WHEN p.provolatile = 'v' THEN 'volatile' END)
FROM r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'verify')
  AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
  AND (p.prosecdef OR p.provolatile = 'v')

UNION ALL
SELECT 'schema_create', n.nspname, NULL, 'CREATE on schema'
FROM r CROSS JOIN pg_namespace n
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_%'
  AND has_schema_privilege(r.oid, n.oid, 'CREATE')
UNION ALL
SELECT 'schema_create', NULL, current_database(), 'CREATE on database'
FROM r WHERE has_database_privilege(r.oid, current_database(), 'CREATE')

UNION ALL
SELECT 'role_attribute', NULL, r.rolname,
       concat_ws(', ',
         CASE WHEN r.rolsuper THEN 'superuser' END,
         CASE WHEN r.rolbypassrls THEN 'bypassrls' END,
         CASE WHEN r.rolcreaterole THEN 'createrole' END,
         CASE WHEN r.rolcreatedb THEN 'createdb' END,
         CASE WHEN r.rolreplication THEN 'replication' END,
         CASE WHEN r.rolinherit THEN 'inherit' END,
         CASE WHEN r.rolconnlimit <= 0 OR r.rolconnlimit > 2 THEN 'connection limit ' || r.rolconnlimit END)
FROM r
WHERE r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolinherit
   OR r.rolconnlimit <= 0 OR r.rolconnlimit > 2

UNION ALL
SELECT 'role_membership', NULL, r.rolname,
       'member of ' || (SELECT rolname FROM pg_roles WHERE oid = m.roleid)
FROM r JOIN pg_auth_members m ON m.member = r.oid
UNION ALL
SELECT 'role_membership', NULL, r.rolname,
       'has member ' || (SELECT rolname FROM pg_roles WHERE oid = m.member)
FROM r JOIN pg_auth_members m ON m.roleid = r.oid
WHERE m.member <> (SELECT oid FROM pg_roles WHERE rolname = current_user)

ORDER BY 1, 2, 3;
