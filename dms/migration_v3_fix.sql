-- Run once in Supabase > SQL Editor. Safe to re-run.
-- The live database was missing three invoice columns that the app uses (found by /api/db-check).
alter table invoices add column if not exists units numeric;
alter table invoices add column if not exists dispatch_date date;
alter table invoices add column if not exists delivery_date date;

-- make the API see the new columns straight away
notify pgrst, 'reload schema';
