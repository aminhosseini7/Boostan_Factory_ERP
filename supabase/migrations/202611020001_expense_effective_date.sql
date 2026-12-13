-- Reconstructed from the deployed API contract; legacy NULLs intentionally retained.
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS effective_start_date date;
