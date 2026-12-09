# OptiGains — repo guide for Claude

Private, single-user training engine. React + Vite + Supabase, deterministic
Python engine on GitHub Actions cron. Personal use only.

## Read this before auditing anything

**`KNOWN_NON_ISSUES.md` first.** It lists findings that have already been
investigated and closed. The recurring one:

> `5ec4eebf-ae62-4f3f-9c1d-f44f92716bc8` is `athlete@local.test`, a **seeded test
> user** — a frozen byte-identical copy of the live account's data through
> 2026-06-21. It is NOT duplicate rows, NOT corruption, and cannot reach the
> engine (`sb_get` injects `created_by`) or the frontend (RLS). The live account
> is `169d2f0b-cf5a-44fb-8551-845004725a26`.

Any query against a user-scoped table must filter `created_by` before you draw a
conclusion from row counts. Unfiltered counts look like duplication and are not.

Do not re-report closed findings. If you believe one is wrong, verify against
the live database and say what specifically contradicts the record.

## Verifying claims

- Never trust `[DONE]` markers in `SCIENCE_ALIGNMENT.md` or the conclusions of
  previous `AUDIT_*.md` files. Verify against source, live schema, and DB rows.
- Code that exists but is unreachable from the three engine entry points
  (`compute_athlete_state.py`, `mpc_prescriber.py`, `generate_weekly_program.py`)
  is dead, not working.
- Read helper definitions before judging their call sites. Inferring from call
  sites alone has produced two separate false positives in this repo.

## Hard behavioral constraints

**A workout must never restart or stop once anything has been logged** — even
before it is saved. Phone locks mid-set, tab reloads, service worker updates: an
in-progress session always restores silently into logging mode. Never add a
timeout that clears `optigains-workout-active`, never auto-finish or cancel a
session on age, and never let a workout-scoped query clear that global flag. See
`src/lib/workoutSessionFlag.js` and `src/hooks/useWorkoutSession.js`.

## Engine

Deterministic Python grounded in the vault's Training-Science concepts. No
LLM-in-the-loop. Prefer learned priors over fixed rules and templates. Do not
invent thresholds or constants and present them as principles — ground them in a
source or mark them explicitly as tunable.

What it actually does (2026-12-08):

- Training is size-first (TNF): weak points first in every upper session (upper
  chest, side delts, traps/neck, upper back/lats, rear delts), effort-adjusted
  volume, 2x/week frequency, double progression, a fixed hypertrophy block
  (`scripts/engine/hypertrophy_block.py`, set counts are tunable priors).
- The MPC action scorer is goal-agnostic: flat hypertrophy + strength reward
  (`goal_weights()` in `mpc_prescriber.py`, mirrored in `generate_weekly_program.py`).
  No date-driven reward ramp.
- Diet, supplements, sleep and lifestyle follow the Aesthetic Villain protocol:
  `docs/AV_PROTOCOL.md`, data in `src/data/avProtocol.json`, engine side in
  `scripts/engine/nutrition_modulator.py`. Default diet phase is a lean bulk.
- OCS add-ons: a daily run (weekly interval run carries the sprint work) and the
  PRT window; the OCS date is read only for that PRT window.
- Daily pipeline (`.github/workflows/daily-engine.yml`): validator, Garmin sync,
  `compute_athlete_state.py`, `mpc_prescriber.py`, `generate_weekly_program.py`,
  `sync_library.py`.

`Science-Unified.md` and `SCIENCE_ALIGNMENT.md` are historical; they are superseded
for nutrition/hormones/lifestyle by `docs/AV_PROTOCOL.md`. Old audits and reports
live in `docs/archive/`.

## Migrations

Two folders exist: `supabase/migrations/` (CLI-tracked) and a legacy
`migrations/`. Changes applied directly to production land in neither, which is
how columns like `programs.cycle_length` end up referenced in code but absent
from the live schema. Check the live schema before trusting either folder.

## Git

Nolan pushes manually. Commit locally; do not push without his review. Never add
Co-Authored-By or "Generated with Claude" lines.
