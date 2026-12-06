-- Phase 34: facilities was growing ~7k rows per ingest run (plain INSERT, no key).
-- No CKAN field is a stable unique key for a facility (Facility ID is shared across
-- facility types, _id is just a row number), so ingest-ckan now REPLACES the snapshot
-- (insert new rows, then delete the older ones). No schema change is needed.
--
-- This migration only removes the dedupe_key experiment if it was applied by hand;
-- on a clean database it is a no-op.
alter table facilities drop constraint if exists facilities_dedupe_key_unique;
alter table facilities drop column if exists dedupe_key;
