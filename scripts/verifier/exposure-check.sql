-- Run BEFORE enabling the verifier, as the database owner, after applying 20261222_mindy_verifier.sql.
-- Every query must return zero rows. A row is something mindy_verifier could reach beyond the verify functions:
-- privileges granted to PUBLIC cannot be denied to a single role in Postgres, so this lists them for review.

-- 1. Tables, views and sequences the role can read or write outside `verify`.
SELECT n.nspname AS schema, c.relname AS object, c.relkind,
       has_table_privilege('mindy_verifier', c.oid, 'SELECT') AS can_select,
       has_table_privilege('mindy_verifier', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE') AS can_write
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'v', 'm', 'p', 'f', 'S')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'verify')
  AND (has_table_privilege('mindy_verifier', c.oid, 'SELECT') OR has_table_privilege('mindy_verifier', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE'))
ORDER BY 1, 2;

-- 2. SECURITY DEFINER or volatile functions the role can execute outside `verify` (callable through PUBLIC).
SELECT n.nspname AS schema, p.proname AS function, p.prosecdef AS security_definer, p.provolatile AS volatility
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'verify')
  AND has_function_privilege('mindy_verifier', p.oid, 'EXECUTE')
  AND (p.prosecdef OR p.provolatile = 'v')
ORDER BY 1, 2;

-- 3. The role itself: no superuser, no bypass, no membership in another role.
SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolinherit, rolconnlimit,
       (SELECT count(*) FROM pg_auth_members WHERE member = r.oid) AS member_of
FROM pg_roles r WHERE rolname = 'mindy_verifier' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit
  OR (SELECT count(*) FROM pg_auth_members WHERE member = r.oid) > 0);
