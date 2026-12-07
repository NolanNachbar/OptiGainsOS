-- fuel_outcomes: one row per day of training outcomes vs intra-session fuel, written by the
-- engine learner scripts/engine/fuel_feedback.py (association, not causal). Additive only:
-- new table, nullable outcome columns, no change to any existing table. Owner-scoped RLS,
-- same pattern as grocery_prices (auth.uid() = created_by, role authenticated), verified live
-- on 2026-12-04 via pg_policies. Policies are guarded so a re-run is a no-op.
create table if not exists public.fuel_outcomes (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null default auth.uid() references auth.users (id),
  date date not null,
  slots jsonb,
  intra_lift_carbs_g numeric,
  late_set_drop_pct numeric,
  run_pace_per_hr numeric,
  created_at timestamptz not null default now(),
  unique (created_by, date)
);

alter table public.fuel_outcomes enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fuel_outcomes' and policyname = 'own fuel_outcomes select') then
    create policy "own fuel_outcomes select"
      on public.fuel_outcomes for select to authenticated
      using (auth.uid() = created_by);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fuel_outcomes' and policyname = 'own fuel_outcomes insert') then
    create policy "own fuel_outcomes insert"
      on public.fuel_outcomes for insert to authenticated
      with check (auth.uid() = created_by);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fuel_outcomes' and policyname = 'own fuel_outcomes update') then
    create policy "own fuel_outcomes update"
      on public.fuel_outcomes for update to authenticated
      using (auth.uid() = created_by) with check (auth.uid() = created_by);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fuel_outcomes' and policyname = 'own fuel_outcomes delete') then
    create policy "own fuel_outcomes delete"
      on public.fuel_outcomes for delete to authenticated
      using (auth.uid() = created_by);
  end if;
end $$;
