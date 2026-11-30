-- Full capture of everything Garmin's Personal API exposes.
-- Additive only: new nullable columns, one new table pair. Nothing dropped or retyped.
--
--   recovery_metrics   typed columns for the signals the engine/UI can query directly
--   garmin_daily       one row per user+date holding the FULL raw payload of every
--                      per-day endpoint (daily summary, sleep, HRV incl. overnight
--                      readings, intraday HR, body battery curve, stress, SpO2,
--                      fitness age), so no field is ever lost to a column choice
--   garmin_activities  + detail jsonb (per-activity summary, splits)
--   garmin_profile     one row per user: HR zones, profile/settings

-- ── recovery_metrics: typed signals ──────────────────────────────────────────
alter table public.recovery_metrics
  add column if not exists sleep_deep_min        integer,
  add column if not exists sleep_rem_min         integer,
  add column if not exists sleep_light_min       integer,
  add column if not exists sleep_awake_min       integer,
  add column if not exists sleep_awake_count     integer,
  add column if not exists sleep_avg_hr          numeric,
  add column if not exists sleep_avg_respiration numeric,
  add column if not exists sleep_low_respiration numeric,
  add column if not exists sleep_avg_stress      numeric,
  add column if not exists sleep_need_min        integer,   -- Garmin's personalised nightly need
  add column if not exists sleep_start_gmt       timestamptz,
  add column if not exists sleep_end_gmt         timestamptz,
  add column if not exists hrv_weekly_avg        numeric,
  add column if not exists hrv_5min_high         numeric,
  add column if not exists hrv_status            text,
  add column if not exists hrv_baseline_low_upper     numeric,
  add column if not exists hrv_baseline_balanced_low  numeric,
  add column if not exists hrv_baseline_balanced_upper numeric,
  add column if not exists body_battery_min      integer,
  add column if not exists body_battery_latest   integer,
  add column if not exists body_battery_charged  integer,
  add column if not exists body_battery_drained  integer,
  add column if not exists stress_max            integer,
  add column if not exists stress_rest_s         integer,
  add column if not exists stress_low_s          integer,
  add column if not exists stress_medium_s       integer,
  add column if not exists stress_high_s         integer,
  add column if not exists intensity_min_moderate integer,
  add column if not exists intensity_min_vigorous integer,
  add column if not exists floors_ascended       numeric,
  add column if not exists distance_m            numeric,
  add column if not exists kcal_resting          integer,
  add column if not exists kcal_total            integer,
  add column if not exists respiration_avg       numeric,
  add column if not exists respiration_min       numeric,
  add column if not exists respiration_max       numeric,
  add column if not exists hr_min                integer,
  add column if not exists hr_max                integer,
  add column if not exists hr_7d_avg_resting     numeric,
  add column if not exists spo2_avg              numeric,
  add column if not exists spo2_low              numeric,
  add column if not exists spo2_sleep_avg        numeric,
  add column if not exists fitness_age           numeric;

-- ── garmin_daily: full raw payloads, one row per user+date ───────────────────
create table if not exists public.garmin_daily (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users (id),
  date date not null,
  daily_summary jsonb,
  sleep jsonb,
  hrv jsonb,
  heart_rate jsonb,
  body_battery jsonb,
  stress jsonb,
  spo2 jsonb,
  fitness_age jsonb,
  steps jsonb,
  fetched_at timestamptz not null default now(),
  unique (created_by, date)
);
alter table public.garmin_daily enable row level security;
drop policy if exists "Personal OS all access garmin_daily" on public.garmin_daily;
create policy "Personal OS all access garmin_daily" on public.garmin_daily
  using (auth.uid() = created_by);
grant all on table public.garmin_daily to authenticated, service_role;

-- ── garmin_activities: per-activity detail (summary + splits) ────────────────
alter table public.garmin_activities add column if not exists detail jsonb;

-- ── garmin_profile: slow-changing athlete settings ───────────────────────────
create table if not exists public.garmin_profile (
  created_by uuid primary key references auth.users (id),
  hr_zones jsonb,
  settings jsonb,
  updated_at timestamptz not null default now()
);
alter table public.garmin_profile enable row level security;
drop policy if exists "Personal OS all access garmin_profile" on public.garmin_profile;
create policy "Personal OS all access garmin_profile" on public.garmin_profile
  using (auth.uid() = created_by);
grant all on table public.garmin_profile to authenticated, service_role;
