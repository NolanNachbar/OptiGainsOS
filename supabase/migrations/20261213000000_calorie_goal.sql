-- Nolan 2026-12-13: a standing calorie goal the engine plans around on
-- maintenance and bulk (weekly average; carb cycling and every fuel rule still
-- apply). NULL = the engine's own target (maintenance, or maintenance + surplus).
ALTER TABLE "public"."user_profiles" ADD COLUMN IF NOT EXISTS "calorie_goal_kcal" integer;
