-- GSA Multiple Award Schedule (MAS) holders, from GSA eLibrary's public bulk file (2026-11-29).
-- Source: https://gsaelibrary.gsa.gov/elib_contracts/schedule_MAS.csv (one row per contract × SIN).
-- Loader: scripts/gsa-mas-load.ts (dry-run by default). Design: tasks/gsa-mas-holders-design-2026-11-29.md.
--
-- ⛔ NOT APPLIED. Apply only with Eric's approval: npm run migrate -- --go --only 20261129_gsa_mas_holders.sql
-- Idempotent: IF NOT EXISTS throughout; no data is written by this file.
-- Vendor email / phone are deliberately NOT columns (privacy decision pending).

CREATE TABLE IF NOT EXISTS gsa_mas_contracts (
  contract_key              text PRIMARY KEY,          -- upper-case letters+digits (GS07F177AA): the USAspending/CALC PIID form
  contract_number           text NOT NULL,             -- as printed by eLibrary (GS-07F-177AA)
  vendor                    text NOT NULL,
  uei                       text,
  sins                      text[] NOT NULL DEFAULT '{}',
  closed_for_new_award      boolean NOT NULL DEFAULT false,  -- true only when EVERY SIN row is closed
  city                      text,
  state                     text,
  current_option_period_end date,
  ultimate_contract_end     date,
  socio_flags               text[] NOT NULL DEFAULT '{}',   -- GSA's contract record as listed; JV flags are self-certified
  first_seen_at             timestamptz NOT NULL DEFAULT now(),
  last_seen_at              timestamptz NOT NULL DEFAULT now(),  -- a contract absent from the newest file keeps its old value
  source_last_modified      timestamptz                          -- the file's Last-Modified header at load
);

CREATE TABLE IF NOT EXISTS gsa_mas_contract_sins (
  contract_key              text NOT NULL REFERENCES gsa_mas_contracts(contract_key) ON DELETE CASCADE,
  sin                       text NOT NULL,
  large_category            text,
  sub_category              text,
  closed_for_new_award      boolean NOT NULL DEFAULT false,
  current_option_period_end date,
  ultimate_contract_end     date,
  eight_a_sole_source_exit  date,
  last_seen_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contract_key, sin)
);

CREATE INDEX IF NOT EXISTS idx_gsa_mas_contracts_uei ON gsa_mas_contracts (uei);
CREATE INDEX IF NOT EXISTS idx_gsa_mas_contracts_state ON gsa_mas_contracts (state);
CREATE INDEX IF NOT EXISTS idx_gsa_mas_contract_sins_sin ON gsa_mas_contract_sins (sin);

COMMENT ON TABLE gsa_mas_contracts IS
  'GSA MAS contract holders from GSA eLibrary schedule_MAS.csv (public bulk file). One row per contract. last_seen_at < the latest load = no longer in the file (expired/cancelled), never deleted silently.';

-- Service-role only, like every other new table: without RLS PostgREST would serve these to the anon key.
ALTER TABLE public.gsa_mas_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gsa_mas_contracts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.gsa_mas_contract_sins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gsa_mas_contract_sins FORCE ROW LEVEL SECURITY;

-- Defence in depth: the API roles get no table privileges at all (RLS already denies them). Guarded so the file
-- also runs where those roles do not exist (local PGlite tests).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.gsa_mas_contracts, public.gsa_mas_contract_sins FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.gsa_mas_contracts, public.gsa_mas_contract_sins FROM authenticated;
  END IF;
END $$;
