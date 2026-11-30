#!/usr/bin/env python3
"""
Garmin Personal API sync -> Supabase (recovery_metrics + garmin_activities).

Uses Garmin's official Connect Personal API (personal use, own data only):
  https://developer.garmin.com/gc-developer-program/personal/personal-api
It replaces the unofficial garth/OAuth1 path in the garmin-sync and
garmin-activities-sync edge functions, which needed a seeded token and broke
whenever Garmin's SSO changed.

Auth: the personal API key is exchanged for a 24h bearer token on every run
(no refresh tokens exist). The key itself expires (30d/90d/180d/1y, chosen at
creation); Garmin emails ~1 week before. Create a new one at
https://connect.garmin.com/app/settings/personalApiToken and update the
GARMIN_PERSONAL_API_KEY secret.

Env:
  GARMIN_PERSONAL_API_KEY   the key (or put it in ~/.config/garmin/connect-personal-api-key)
  VITE_SUPABASE_URL         Supabase project URL
  SUPABASE_SERVICE_KEY      service-role key
  USER_ID                   athlete's auth uid (required: the service key bypasses RLS)
  GARMIN_SYNC_DAYS          optional, recovery lookback in days (default 3)
  GARMIN_ACTIVITY_DAYS      optional, activity lookback in days (default 14)

Usage:
  python scripts/garmin_personal_sync.py            # sync
  python scripts/garmin_personal_sync.py --dry-run  # print rows, write nothing
  python scripts/garmin_personal_sync.py --days 60  # backfill recovery metrics

Fields the Personal API does not expose (training_load_acute/chronic, tss_*)
are left untouched: null values are never written, so existing rows keep them.
"""
import argparse
import datetime
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://personal.connectapi.garmin.com"
TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token"
KEY_FILE = os.path.expanduser("~/.config/garmin/connect-personal-api-key")
TIMEOUT = 30


# ── Garmin ────────────────────────────────────────────────────────────────────

def load_api_key() -> str:
    key = os.environ.get("GARMIN_PERSONAL_API_KEY", "").strip()
    if not key and os.path.exists(KEY_FILE):
        key = open(KEY_FILE).read().strip()
    if not key:
        sys.exit("ERROR: no Garmin key. Set GARMIN_PERSONAL_API_KEY or create " + KEY_FILE)
    return key


def get_bearer(api_key: str) -> str:
    req = urllib.request.Request(BASE + TOKEN_PATH, method="POST",
                                 headers={"Authorization": f"ApiKey {api_key}"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.read().decode().strip()
    except urllib.error.HTTPError as e:
        hint = " (key expired or deleted? create a new one in Garmin Connect)" if e.code in (401, 403) else ""
        sys.exit(f"ERROR: Garmin token exchange failed, HTTP {e.code}{hint}")


class Garmin:
    def __init__(self, bearer: str):
        self.h = {"Accept": "application/json", "Authorization": f"Bearer {bearer}"}

    def get(self, path: str, params: dict | None = None):
        url = BASE + path + ("?" + urllib.parse.urlencode(params) if params else "")
        req = urllib.request.Request(url, headers=self.h)
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                body = r.read()
                return json.loads(body) if body else None
        except urllib.error.HTTPError as e:
            print(f"  WARN: GET {path} -> HTTP {e.code}")
            return None
        except Exception as e:
            print(f"  WARN: GET {path} failed: {e}")
            return None


# ── Mapping (pure; unit-testable) ─────────────────────────────────────────────

def dig(obj, *keys):
    for k in keys:
        if not isinstance(obj, dict):
            return None
        obj = obj.get(k)
    return obj


def to_int(v):
    try:
        return None if v is None else int(round(float(v)))
    except (TypeError, ValueError):
        return None


def to_num(v):
    try:
        return None if v is None else float(v)
    except (TypeError, ValueError):
        return None


def build_recovery_rows(user_id, dailies, sleeps, hrvs, vo2s) -> list[dict]:
    """Join the per-day Personal API payloads into recovery_metrics rows."""
    by_day = {}

    def row(d):
        return by_day.setdefault(d, {"created_by": user_id, "date": d, "source": "garmin"})

    for d in (dailies or []):
        day = d.get("calendarDate")
        if not day:
            continue
        r = row(day)
        r["resting_hr"] = to_int(dig(d, "heartRate", "restingValue"))
        # max matches the old edge function (morning peak of the body battery curve)
        r["body_battery"] = to_int(dig(d, "bodyBattery", "maxValue"))
        r["stress_score"] = to_int(dig(d, "stress", "avgLevel"))
        r["steps"] = to_int(dig(d, "movement", "steps", "value"))
        r["active_calories"] = to_int(dig(d, "calories", "burnedActive"))

    for s in (sleeps or []):
        day = s.get("calendarDate")
        if not day:
            continue
        r = row(day)
        r["sleep_score"] = to_int(dig(s, "sleepScores", "overall", "value"))
        secs = to_num(s.get("sleepTimeSeconds"))
        r["sleep_duration_min"] = int(round(secs / 60)) if secs else None

    for h in (hrvs or []):
        day = h.get("calendarDate")
        if day:
            row(day)["hrv"] = to_num(h.get("lastNightAvg"))

    for v in (vo2s or []):
        day = v.get("calendarDate") or dig(v, "generic", "calendarDate")
        g = v.get("generic") if isinstance(v.get("generic"), dict) else v
        val = to_num(g.get("vo2MaxPreciseValue", g.get("vo2MaxValue")))
        if day and val:
            row(day)["vo2max_run"] = val

    out = []
    today = datetime.date.today().isoformat()
    for d, r in sorted(by_day.items()):
        if d >= today:
            # Day still in progress: cumulative totals are partial. Sleep, HRV,
            # RHR and body battery peak are final by morning; the rest is
            # filled by the next run's merge.
            for k in ("steps", "active_calories", "stress_score"):
                r.pop(k, None)
        clean = {k: v for k, v in r.items() if v is not None}
        if len(clean) > 3:  # more than created_by/date/source
            out.append(clean)
    return out


def map_activity(user_id, a) -> dict | None:
    aid = to_int(a.get("activityId"))
    start = a.get("startTimeLocal") or a.get("startTimeGMT") or ""
    if aid is None or len(start) < 10:
        return None
    speed = to_num(a.get("averageSpeed"))
    return {
        "created_by": user_id,
        "activity_id": aid,
        "activity_date": start[:10],
        "activity_type": dig(a, "activityType", "typeKey") or "unknown",
        "name": a.get("activityName"),
        "duration_seconds": to_int(a.get("duration")),
        "distance_meters": to_num(a.get("distance")),
        "avg_hr": to_int(a.get("averageHR")),
        "max_hr": to_int(a.get("maxHR")),
        "calories": to_int(a.get("calories")),
        "avg_pace_sec_per_km": round(1000 / speed, 2) if speed and speed > 0 else None,
        "avg_speed_mps": speed,
        "training_load": to_num(a.get("activityTrainingLoad")),
        "aerobic_effect": to_num(a.get("aerobicTrainingEffect")),
        "raw": a,
    }


# ── Supabase ──────────────────────────────────────────────────────────────────

def sb_post(url, key, table, rows, on_conflict, ignore_dupes=False) -> bool:
    if not rows:
        return True
    prefer = "resolution=ignore-duplicates" if ignore_dupes else "resolution=merge-duplicates"
    req = urllib.request.Request(
        f"{url}/rest/v1/{table}?on_conflict={on_conflict}",
        data=json.dumps(rows).encode(), method="POST",
        headers={"apikey": key, "Authorization": f"Bearer {key}",
                 "Content-Type": "application/json", "Prefer": prefer + ",return=minimal"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT):
            return True
    except urllib.error.HTTPError as e:
        print(f"  ERROR: upsert {table} HTTP {e.code}: {e.read().decode()[:400]}")
        return False


# ── Main ──────────────────────────────────────────────────────────────────────

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--days", type=int, default=int(os.environ.get("GARMIN_SYNC_DAYS", 3)))
    ap.add_argument("--activity-days", type=int, default=int(os.environ.get("GARMIN_ACTIVITY_DAYS", 14)))
    args = ap.parse_args()

    sb_url = os.environ.get("VITE_SUPABASE_URL") or os.environ.get("SUPABASE_URL")
    sb_key = os.environ.get("SUPABASE_SERVICE_KEY") or os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    user_id = os.environ.get("USER_ID")
    if not args.dry_run and not (sb_url and sb_key and user_id):
        sys.exit("ERROR: need VITE_SUPABASE_URL, SUPABASE_SERVICE_KEY and USER_ID (USER_ID is required, "
                 "two profiles exist and the service key bypasses RLS)")
    user_id = user_id or "DRY-RUN"

    today = datetime.date.today()
    start = (today - datetime.timedelta(days=args.days)).isoformat()
    end = today.isoformat()
    a_start = (today - datetime.timedelta(days=args.activity_days)).isoformat()

    g = Garmin(get_bearer(load_api_key()))
    print(f"Garmin Personal API: recovery {start}..{end}, activities {a_start}..{end}")

    rng = {"startDate": start, "endDate": end}
    dailies = (g.get("/usersummary-service/v2/dailysummaries", rng) or {}).get("data")
    sleeps = g.get("/sleep-service/sleep/dailySleepSummariesByDate", rng)
    hrvs = (g.get("/hrv-service/hrv/daily/%s/%s" % (start, end)) or {}).get("hrvSummaries")
    vo2s = g.get(f"/metrics-service/metrics/maxmet/daily/{start}/{end}")
    if not any([dailies, sleeps, hrvs]):
        print("ERROR: Garmin returned no recovery data at all")
        return 1

    recovery = build_recovery_rows(user_id, dailies, sleeps, hrvs, vo2s if isinstance(vo2s, list) else [])
    acts_raw = g.get("/activitylist-service/activities/search/activities",
                     {"start": 0, "limit": 100, "startDate": a_start, "endDate": end}) or []
    acts = [r for r in (map_activity(user_id, a) for a in acts_raw) if r]

    for r in recovery:
        print("  recovery", {k: v for k, v in r.items() if k not in ("created_by", "source")})
    print(f"  activities: {len(acts)} in window")

    if args.dry_run:
        print("Dry run: nothing written.")
        return 0

    ok1 = sb_post(sb_url, sb_key, "recovery_metrics", recovery, "created_by,date,source")
    ok2 = sb_post(sb_url, sb_key, "garmin_activities", acts, "created_by,activity_id", ignore_dupes=True)
    print(f"Wrote {len(recovery)} recovery rows, {len(acts)} activities (dupes ignored).")
    return 0 if (ok1 and ok2) else 1


if __name__ == "__main__":
    sys.exit(main())
