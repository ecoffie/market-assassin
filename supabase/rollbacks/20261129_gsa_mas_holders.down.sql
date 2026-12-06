-- ROLLBACK for supabase/migrations/20261129_gsa_mas_holders.sql
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually ONLY if the forward migration must be reverted. Drops the two tables and every row loaded into them
-- (the source is GSA eLibrary's public file; a reload recreates the data).
DROP TABLE IF EXISTS public.gsa_mas_contract_sins;
DROP TABLE IF EXISTS public.gsa_mas_contracts;
