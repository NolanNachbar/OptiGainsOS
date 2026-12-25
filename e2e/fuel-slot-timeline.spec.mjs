// /fuel slot timeline (diet-timing). The engine's fuel_timing / fuel_feedback
// live in athlete_state.nutrition on a REAL Supabase account, so this spec never
// writes them: every athlete_state read is intercepted with page.route and the
// real response is patched in flight. The day-plan "already eaten" and
// overrides reads are stubbed too, so the timeline is solved from a clean
// budget regardless of what the shared test account logged today. Nothing here
// writes engine data, food rows or overrides.
import { test, expect } from '@playwright/test';
import { signIn, testDb, testUserId } from './helpers.mjs';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const SPLIT = { lift_time: '06:00', fasted: true, run_time: '17:30', run_minutes: 75, run_hard: false, next_session_gap_h: 12, source: 'prescription' };
const SINGLE = { lift_time: '06:00', fasted: true, run_time: '06:00', run_minutes: 45, run_hard: false, next_session_gap_h: 24, source: 'default' };
const FEEDBACK = { status: 'insufficient_data', n_with: 3, n_without: 7 };
const SWAP_FOOD = 'E2E Swap Casein Pudding';

async function stubDay(page, { timing, feedback = FEEDBACK, swaps = null }) {
  const date = today();
  await page.route(/\/rest\/v1\/athlete_state\?/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    let body = await res.json().catch(() => null);
    const patch = (row) => ({ ...row, nutrition: { ...(row.nutrition || {}), fuel_timing: timing, fuel_feedback: feedback } });
    if (Array.isArray(body)) {
      body = body.map((r) => (r.date === date ? patch(r) : r));
      if (route.request().url().includes(date) && !body.some((r) => r.date === date)) body.push(patch({ date, nutrition: {} }));
    } else if (body && typeof body === 'object' && (body.date === date || !body.date)) {
      body = patch(body);
    }
    await route.fulfill({ response: res, json: body });
  });
  // useDayPlanContext's eaten read (planned=false, these exact columns): empty.
  await page.route(/\/rest\/v1\/food_entries\?select=date%2Ccalories%2Cprotein_grams%2Cfats_grams/, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue());
  await page.route(/\/rest\/v1\/nutrition_overrides\?/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({ json: swaps ? [{ date, action: null, manual_calorie_target: null, manual_protein_g: null, food_mins: null, food_swaps: swaps }] : [] });
  });
  if (swaps) {
    await page.route(/\/rest\/v1\/custom_foods\?/, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch();
      const body = await res.json().catch(() => []);
      const extra = { id: 'e2e-swap', food_name: SWAP_FOOD, calories: 120, protein_grams: 24, carbs_grams: 4, fats_grams: 1, serving_size: 100, serving_unit: 'g', serving_grams: 100 };
      await route.fulfill({ response: res, json: Array.isArray(body) ? [...body, extra] : [extra] });
    });
  }
}

const timeline = (page) => page.getByRole('region', { name: 'Fuel timing' }).first();
const slot = (page, label) => timeline(page).locator('ol > li').filter({ has: page.getByText(label, { exact: true }) });

test.beforeAll(async () => {
  const db = await testDb();
  await db.from('workout_sessions').delete().eq('created_by', await testUserId()).eq('status', 'in_progress');
});

test('split day: slots render in time order with tier badges and why lines', async ({ page }) => {
  await stubDay(page, { timing: SPLIT });
  await signIn(page, '/fuel');
  const tl = timeline(page);
  await expect(tl).toBeVisible({ timeout: 20_000 });
  const items = tl.locator('ol > li');
  expect(await items.count()).toBeGreaterThanOrEqual(4);
  // Times ascend.
  const times = await tl.locator('ol > li > span.font-technical').allTextContents();
  expect([...times].sort()).toEqual(times);
  // Every slot carries a tier badge.
  for (let i = 0; i < await items.count(); i++) {
    await expect(items.nth(i).getByText(/^(STRONG|SOFT|HARD)$/)).toBeVisible();
  }
  // Fasted 06:00 lift: intra-lift carbs at 06:30 with a STRONG why.
  // The why line is behind the info button until the athlete asks for it.
  const intra = slot(page, 'Intra-lift');
  await expect(intra.getByText('06:30')).toBeVisible();
  await page.getByRole('button', { name: 'Why these meals' }).click();
  await expect(intra.getByText('Fast carbs during a fasted lift.')).toBeVisible();
  await expect(intra.getByText('STRONG')).toBeVisible();
  // 75 min run at 17:30: intra-run carbs at 17:50.
  const run = slot(page, 'Intra-run');
  await expect(run.getByText('17:50')).toBeVisible();
  await expect(run.getByText('STRONG')).toBeVisible();
  await expect(tl.getByText(/\.$/).first()).toBeVisible(); // at least one why line
  await page.screenshot({ path: '/Users/nolan/NolanBrain/.claude/loop/diet-timing/shots/qa-split-day.png', fullPage: true });
});

test('insufficient-data feedback line shows "Not enough data yet" with counts', async ({ page }) => {
  await stubDay(page, { timing: SPLIT });
  await signIn(page, '/fuel');
  await expect(timeline(page).getByText(/Not enough data yet: 3 of 10 days in each arm/)).toBeVisible({ timeout: 20_000 });
});

test('single-block day (run_time equals lift_time) shows no run slot', async ({ page }) => {
  await stubDay(page, { timing: SINGLE });
  await signIn(page, '/fuel');
  const tl = timeline(page);
  await expect(tl).toBeVisible({ timeout: 20_000 });
  await expect(tl.getByText(/Intra-run/i)).toHaveCount(0);
  await expect(tl.getByText('Carbs during a long or hard run.')).toHaveCount(0);
  await expect(tl.getByText(/^17:50$/)).toHaveCount(0);
  await page.screenshot({ path: '/Users/nolan/NolanBrain/.claude/loop/diet-timing/shots/qa-single-block.png', fullPage: true });
});

test('a swapped-in food keeps the slot of the food it replaced', async ({ page }) => {
  // Baseline: Greek Yogurt sits in Pre-bed on an unswapped split day.
  await stubDay(page, { timing: SPLIT });
  await signIn(page, '/fuel');
  await expect(slot(page, 'Pre-bed').getByText('Greek Yogurt', { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await stubDay(page, { timing: SPLIT, swaps: { 'Greek Yogurt': SWAP_FOOD } });
  await page.reload();
  const tl = timeline(page);
  await expect(tl).toBeVisible({ timeout: 20_000 });
  await expect(tl.getByText('Greek Yogurt', { exact: true })).toHaveCount(0);
  const preBed = slot(page, 'Pre-bed');
  await expect(preBed.getByText(SWAP_FOOD)).toBeVisible();
});

test('split day: relaxed list does not name casein while Pre-bed shows a casein food', async ({ page }) => {
  await stubDay(page, { timing: { ...SPLIT, run_hard: true } });
  await signIn(page, '/fuel');
  const tl = timeline(page);
  await expect(tl).toBeVisible({ timeout: 20_000 });
  const preBed = slot(page, 'Pre-bed');
  let caseinShown = false;
  for (const food of ['Greek Yogurt', 'Cottage Cheese', '2% Milk']) {
    if (await preBed.getByText(food, { exact: true }).count()) caseinShown = true;
  }
  // The SOFT rule is met when the casein feeding reaches the tunable minimum
  // (RULES.casein_pre_bed min_protein_g = 30 g); below it, listing it is truthful.
  const bedProtein = Number(((await preBed.getByText(/^\d+p$/).first().textContent().catch(() => '0p')) || '0p').replace('p', ''));
  if (caseinShown && bedProtein >= 30) {
    const relaxedLine = tl.locator('p, div').filter({ hasText: /^Relaxed to hit macros:/ });
    for (const t of await relaxedLine.allTextContents()) expect(t).not.toMatch(/casein/i);
  }
  // Either way the line and the slot must agree: casein named only when short.
  const relaxedText = (await tl.getByText(/^Relaxed to hit macros:/).locator('..').allTextContents()).join(' ');
  if (/casein/i.test(relaxedText)) expect(caseinShown && bedProtein >= 30).toBe(false);
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // in-flight route.fetch must not fail the ended test
});

test('single-block day: Dinner why text does not say "after the run"', async ({ page }) => {
  await stubDay(page, { timing: { ...SINGLE, next_session_gap_h: 12 } });
  await signIn(page, '/fuel');
  const tl = timeline(page);
  await expect(tl).toBeVisible({ timeout: 20_000 });
  const dinner = slot(page, 'Dinner');
  await expect(dinner).toBeVisible();
  await expect(dinner.getByText(/after the run/i)).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // in-flight route.fetch must not fail the ended test
});
