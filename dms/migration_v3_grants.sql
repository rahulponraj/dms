-- Run once in Supabase > SQL Editor. Safe to re-run.
-- The backend API (api/journey.js, api/notify.js, api/invoice.js) uses the service_role key.
-- On newer Supabase projects that role has no table privileges until they are granted.
-- (Found because /api/notify got "permission denied for table profiles".)
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

notify pgrst, 'reload schema';
