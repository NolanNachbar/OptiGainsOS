// ─── Food catalog ──────────────────────────────────────────────────────────────
// per100g: macros per 100 g in the LOGGED state (cooked where noted; cooking
// yield already applied to gramsPerUnit, e.g. 1 lb raw chicken → 247 g cooked at
// Nolan's measured 54.5% yield). Yields here are HIS, not the textbook ~75% —
// get this wrong and every portion he checks off is silently mis-logged.
// min/max: palatability bounds in grams per day — the "not too crazy" dials.
// Raise a min to force variety; lower a max to cap monotony.
// minServe: smallest portion worth cooking/plating — if the optimizer can't
// justify at least this much, the food is dropped entirely (no 20 g of pasta).
// step: foods eaten in whole units quantize to it (50 g = one egg, 22 g = one
// rice bar). Cost-per-100g is derived from the purchase unit so the optimizer
// and the shopping list can never disagree about price.
// Prices for the menu foods: Sam's Club (Casper club, online) and Walmart.com, pulled
// 2026-12-13, cheapest conventional pack of the two. gramsPerUnit keeps each food's
// cooked or edible yield (rice x3 dry, beef 0.75, chicken 0.545, oranges 0.73 peeled).
// Whey matches Sam's ($84.98, 5.64 lb). Walmart rows re-checked for ZIP 82609 the same day
// (Nolan's Gemini pull); Nutricost dextrose 5 lb $18.99 at Walmart.
//
// Slot-model flags (all `// tunable`, not creator claims):
//   leucinePct  - leucine as a fraction of the food's protein. Typical USDA
//                 amino-acid profiles / Moore 2009 AJCN (PMID 19056590):
//                 whey ~0.11, whole egg and egg white ~0.085, chicken/beef/pork/fish
//                 ~0.08, milk/yogurt/cottage cheese ~0.10.
//   caseinShare - casein fraction of the protein: milk-derived solids ~0.8 (the
//                 casein:whey ratio of milk is ~80:20), whey supplement ~0.2.
//   fastCarb    - rapidly absorbed carbohydrate (high glycemic, low fiber/fat);
//                 candidates for post-lift and intra-run slots.
// Nolan's real menu (his 2026-11-27 plan plus the day worked out 2026-12-08). The
// optimizer plans only from these; everything else in the catalog is off the menu, so
// cost alone can never put oats, pasta, pork or peanut butter back in the plan.
// Aesthetic Villain's carb list is rice and well-cooked potatoes. Edit this list, not the catalog.
// AV (2026-12-08): carbs are white rice and well-cooked potatoes (DXNUR3qDTAd, DVhNwBSiD0c);
// glucose in the bottle during training (DgduFOBCNaG); no honey or fruit around training
// (DTL5MyUCM8E); beef over pork; no oats, legumes or raw veg (DV9jA7gCFc7). Tilapia and
// egg whites are lean proteins so the post-lift and post-run starch meals stay low fat (Randle,
// DTWJD1UjajW) while beef and eggs carry the fat at the carb-free midday meal.
export const MENU_FOODS = ["Butter", "Dextrose (Run Bottle)", "Cream of Rice (Dry)", "Potatoes", "Egg Whites", "Eggs", "Chicken Breast", "Beef 85/15", "Greek Yogurt",
  // Added 2026-12-13: foods in Nolan's adapted day that the optimizer could never pick, plus doctrine food-first micronutrients.
  "Bananas", "Raisins", "Oranges", "Beef Liver", "Tomato Paste"];
  // Honey stays off: AV allows 5-15 g pre-bed only and the planner has no honey slot yet.

// ─── Quality tiers (approved by Nolan 2026-12-13; rulebook: Nutrition-Doctrine - Hormone-First
// Food Rules, vault 10-Projects/OptiGains) ───
// Creator claims only; Claude's own guesses were removed. Any food no creator rated is B.
// The optimizer ranks by cost divided by the tier factor, so an S-tier food wins over a cheaper
// B-tier food until it costs QUALITY_FACTOR.S times as much. Displayed and shopping prices stay real.
export const QUALITY_FACTOR = { S: 1.25, A: 1.1, B: 1.0, C: 0.85 }; // tunable (Nolan 2026-12-13: S may cost up to 25% more)
export const QUALITY_TIERS = {
  "Beef 85/15":            { tier: "S", src: "AV, Scotty, Reece, Owen, Ignacio" },
  "Eggs":                  { tier: "S", src: "Ignacio, Scotty" },
  "Potatoes":              { tier: "S", src: "AV, Scotty, Ara, Owen" },
  "2% Milk":               { tier: "S", src: "milk and dairy: Owen, Ignacio, Ara" },
  "Greek Yogurt":          { tier: "S", src: "milk and dairy: Owen, Ignacio, Ara" },
  "Cottage Cheese":        { tier: "S", src: "milk and dairy: Owen, Ignacio, Ara" },
  "Butter":                { tier: "S", src: "milk and dairy: Owen, Ignacio, Ara" },
  "Honey":                 { tier: "S", src: "Reece, Scotty, Ignacio" },
  "White Rice (Cooked)":   { tier: "A", src: "AV (Scotty rates it B unless organic)" },
  "Cream of Rice (Dry)":   { tier: "A", src: "AV DTWJD1UjajW (post-workout: white rice, cream of rice, hot potatoes)" },
  "Oranges":               { tier: "A", src: "fruit: Reece, Ignacio" },
  "Bananas":               { tier: "A", src: "fruit: Reece, Ignacio" },
  "Raisins":               { tier: "A", src: "fruit: Reece, Ignacio" },
  "Beef Liver":            { tier: "A", src: "Ara, Ignacio" },
  "Gold Standard 100% Whey (Milk Chocolate)": { tier: "A", src: "whey and casein: AV, Ara" },
  "Chicken Breast":        { tier: "A", src: "Nolan 2026-12-13 (moved up from B; Scotty rates it below beef)" },
  "Egg Whites":            { tier: "B", src: "no creator rates them; lean protein for low-fat meals" },
  "Pork Loin":             { tier: "C", src: "AV" },
  "Oats (Dry)":            { tier: "C", src: "AV, Scotty" },
  "Pasta (Cooked)":        { tier: "C", src: "AV, Scotty" },
};
export const qualityFactor = (food) => QUALITY_FACTOR[QUALITY_TIERS[food]?.tier || "B"];

export const FOOD_CATALOG = [
  // role: protein | carb | fat | dairy | fruit | veg  (drives carb-cycling + fills)
  { food: "Bananas",               per100g: { cal: 89,  p: 1.1,  c: 22.8, f: 0.3 },  role: "fruit",   meal: "breakfast", timing: "pre",     min: 0,  max: 140, minServe: 50,            purchase: { label: "lb (Walmart, 33 cents/lb)", gramsPerUnit: 453, price: 0.33 }, fastCarb: true },
  // New carbs for post-lift / intra-run slots. Per-100g from USDA FoodData Central
  // standard reference (honey SR 19296, raisins SR 9298, oranges SR 9200); `// tunable`.
  // Orange gramsPerUnit is EDIBLE (peeled) weight, ~73% of the bagged weight. Prices are estimates.
  { food: "Honey",                 per100g: { cal: 304, p: 0.3,  c: 82.4, f: 0.0 },  role: "carb",    meal: "breakfast", timing: "post",    min: 0,  max: 60,  minServe: 20,            purchase: { label: "48 oz (Sam's)", gramsPerUnit: 1361, price: 8.78 }, fastCarb: true }, // tunable
  { food: "Raisins",               per100g: { cal: 299, p: 3.1,  c: 79.2, f: 0.5 },  role: "carb",    meal: "breakfast", timing: "post",    min: 0,  max: 90,  minServe: 30,            purchase: { label: "2 x 30 oz (Sam's)", gramsPerUnit: 1701, price: 9.78 }, fastCarb: true }, // tunable
  { food: "Oranges",               per100g: { cal: 47,  p: 0.9,  c: 11.8, f: 0.1 },  role: "fruit",   meal: "lunch",     timing: "anytime", min: 0,  max: 400, minServe: 130,           purchase: { label: "8 lb bag (Walmart)", gramsPerUnit: 2649, price: 6.98 } }, // tunable
  { food: "Rice Bar",              per100g: { cal: 409, p: 4.5,  c: 77.3, f: 11.4 }, role: "carb",    meal: "breakfast", timing: "pre",     min: 0,  max: 44,  minServe: 22, step: 22,  purchase: { label: "8-count box",    gramsPerUnit: 176,  price: 2.78 } },
  { food: "Oats (Dry)",            per100g: { cal: 375, p: 12.5, c: 67.5, f: 6.3 },  role: "carb",    meal: "breakfast", timing: "post",    min: 0,  max: 120, minServe: 40,            purchase: { label: "42 oz",          gramsPerUnit: 1191, price: 4.18 } },
  { food: "Eggs",                  per100g: { cal: 140, p: 12.0, c: 0.0,  f: 10.0 }, role: "protein", meal: "breakfast", timing: "post",    min: 0,  max: 150, minServe: 50, step: 50,  purchase: { label: "5 dozen (Sam's)", gramsPerUnit: 3000, price: 8.94 }, leucinePct: 0.085 },
  { food: "Egg Whites",            per100g: { cal: 44,  p: 10.0, c: 0.0,  f: 0.0 },  role: "protein", meal: "breakfast", timing: "post",    min: 0,  max: 300, minServe: 50,            purchase: { label: "6 x 16 oz (Sam's)", gramsPerUnit: 2722, price: 14.14 }, leucinePct: 0.085 },
  // max capped 60->40: at 60g PB alone carried 32g fat, blowing well past the 64g
  // fat floor and dragging total calories up with it. 40g still clears the floor
  // once combined with eggs/cottage cheese, with less of the overshoot.
  { food: "Peanut Butter",         per100g: { cal: 656, p: 21.9, c: 18.8, f: 53.1 }, role: "fat",     meal: "breakfast", timing: "anytime", min: 0,  max: 40,  minServe: 16,            purchase: { label: "40 oz jar",      gramsPerUnit: 1134, price: 3.98 } },
  // Cooked macros, derived from the tray label (19.6 p / 2.7 f per 100 g raw) and a
  // MEASURED 54.5% cooking yield — Nolan weighs cooked, and his yield runs 53-56%,
  // not the ~75% most databases assume. 1 lb raw (453 g) → 247 g cooked. Protein is
  // conserved through cooking, so the same 88.8 g lands in less mass: 35.9 p per 100 g.
  // The old row had RAW macros against a cooked weight and under-logged him by 1.37x.
  { food: "Chicken Breast",        per100g: { cal: 188, p: 35.9, c: 0.0,  f: 4.9 },  role: "protein", meal: "lunch",     timing: "anytime", min: 0,  max: 400, minServe: 100,           purchase: { label: "10 lb frozen (Sam's)", gramsPerUnit: 2472, price: 24.97 }, leucinePct: 0.08 },
  { food: "Turkey 90/10",          per100g: { cal: 202, p: 23.4, c: 0.0,  f: 10.7 }, role: "protein", meal: "lunch",     timing: "anytime", min: 0,  max: 250, minServe: 100,           purchase: { label: "1 lb roll",      gramsPerUnit: 341,  price: 4.94 }, leucinePct: 0.08 },
  // Cheapest protein Nolan can buy ($0.025/g P, undercutting chicken). Cooked macros
  // at an ASSUMED 65% yield — his chicken runs 54.5%, well under textbook, so this is
  // probably optimistic. Weigh a loin raw and cooked and correct gramsPerUnit; until
  // then these portions are approximate and the shopping list will under-buy.
  { food: "Pork Loin",             per100g: { cal: 198, p: 32.2, c: 0.0,  f: 7.7 },  role: "protein", meal: "dinner",    timing: "anytime", min: 0,  max: 300, minServe: 100,           purchase: { label: "lb",             gramsPerUnit: 295,  price: 2.37 }, leucinePct: 0.08 },
  { food: "Pasta (Cooked)",        per100g: { cal: 143, p: 5.0,  c: 29.3, f: 0.7 },  role: "carb",    meal: "lunch",     timing: "post",    min: 0,  max: 450, minServe: 100,           purchase: { label: "16 oz box",      gramsPerUnit: 1088, price: 0.98 } },
  { food: "Beef 85/15",            per100g: { cal: 289, p: 25.0, c: 0.0,  f: 20.2 }, role: "protein", meal: "lunch",     timing: "anytime", min: 0,  max: 250, minServe: 100,           purchase: { label: "3 lb, 12 frozen 85/15 patties (Walmart GV)", gramsPerUnit: 1021, price: 15.97 }, leucinePct: 0.08 },
  { food: "Tilapia",               per100g: { cal: 107, p: 20.2, c: 0.0,  f: 1.8 },  role: "protein", meal: "dinner",    timing: "anytime", min: 0,  max: 250, minServe: 100,           purchase: { label: "4 lb bag",       gramsPerUnit: 1360, price: 15.72 }, leucinePct: 0.08 },
  { food: "Salmon",                per100g: { cal: 155, p: 23.4, c: 0.0,  f: 6.0 },  role: "protein", meal: "dinner",    timing: "anytime", min: 0,  max: 250, minServe: 100,           purchase: { label: "2 lb frozen",    gramsPerUnit: 680,  price: 10.87 }, leucinePct: 0.08 },
  { food: "Potatoes",              per100g: { cal: 77,  p: 2.0,  c: 17.0, f: 0.0 },  role: "carb",    meal: "dinner",    timing: "anytime", min: 0,  max: 500, minServe: 150,           purchase: { label: "5 lb bag (Walmart)", gramsPerUnit: 2268, price: 2.47 } },
  // Creami minServe is raised to 250 g (not the usual "real serving" size) so
  // that whenever the optimizer includes it, there's enough for an actual Ninja
  // Creami batch — water fills the rest of the ~470 g tub, uncounted/free.
  { food: "Cottage Cheese",        per100g: { cal: 81,  p: 11.5, c: 4.4,  f: 2.2 },  role: "dairy",   meal: "dinner",    timing: "anytime", min: 0,  max: 500, minServe: 250,           purchase: { label: "48 oz tub (Walmart GV)", gramsPerUnit: 1361, price: 5.64 }, creami: true, leucinePct: 0.1, caseinShare: 0.8 },
  { food: "Greek Yogurt",          per100g: { cal: 59,  p: 10.0, c: 4.1,  f: 0.0 },  role: "dairy",   meal: "snack",     timing: "anytime", min: 0,  max: 300, minServe: 250,           purchase: { label: "32 oz tub (Walmart)", gramsPerUnit: 907, price: 3.28 }, creami: true, leucinePct: 0.1, caseinShare: 0.8 },
  { food: "2% Milk",               per100g: { cal: 54,  p: 3.3,  c: 5.0,  f: 2.1 },  role: "dairy",   meal: "snack",     timing: "anytime", min: 0,  max: 500, minServe: 250,           purchase: { label: "1 gallon (Walmart GV)", gramsPerUnit: 3780, price: 3.66 }, creami: true, leucinePct: 0.1, caseinShare: 0.8 },
  { food: "Strawberries (Frozen)", per100g: { cal: 36,  p: 0.4,  c: 9.3,  f: 0.0 },  role: "fruit",   meal: "snack",     timing: "anytime", min: 0,  max: 150, minServe: 50,            purchase: { label: "48 oz bag",      gramsPerUnit: 1361, price: 7.62 }, creami: true },
  { food: "Blueberries (Frozen)",  per100g: { cal: 57,  p: 0.0,  c: 13.6, f: 0.0 },  role: "fruit",   meal: "snack",     timing: "anytime", min: 0,  max: 150, minServe: 50,            purchase: { label: "16 oz bag",      gramsPerUnit: 454,  price: 3.12 }, creami: true },
  // AV menu additions (menuOnly: left out of the legacy whole-catalog plan so its pinned fixtures hold).
  // White rice, cooked: USDA SR 20045 per 100 g; a 5 lb dry bag cooks to ~3x its weight. Price estimate. `// tunable`
  // Nolan 2026-12-13: hates rice; cream of rice (made with water) replaces it after the lift.
  // Weighed DRY. Label: 45 g = 170 kcal, 3 g P, 38 g C, 0 g F. Price = Sam's 25 lb white rice
  // ground in a blender (Nolan 2026-12-13). Boxed Cream of Rice at Walmart is $0.99-1.09/100 g
  // (12 x 14 oz $47.20), Rani idly rava 4 lb $13.29 ($0.73/100 g); ground rice is ~$0.11/100 g.
  { food: "Cream of Rice (Dry)",   per100g: { cal: 378, p: 6.7,  c: 84.4, f: 0.0 },  role: "carb",    meal: "breakfast", timing: "post",    min: 0,  max: 300, minServe: 45,            purchase: { label: "25 lb white rice, ground (Sam's)", gramsPerUnit: 11340, price: 11.98 }, menuOnly: true }, // tunable
  { food: "White Rice (Cooked)",   per100g: { cal: 130, p: 2.7,  c: 28.2, f: 0.3 },  role: "carb",    meal: "breakfast", timing: "post",    min: 0,  max: 900, minServe: 150,           purchase: { label: "25 lb bag dry (Sam's)", gramsPerUnit: 34020, price: 11.98 }, menuOnly: true }, // tunable
  // Glucose for the run bottle (AV DgduFOBCNaG: carbs during training, taken with you). Same Nutricost bag as the intra-lift scoop.
  { food: "Dextrose (Run Bottle)", per100g: { cal: 375, p: 0,    c: 94.0, f: 0.0 },  role: "carb",    meal: "snack",     timing: "anytime", min: 0,  max: 60,  minServe: 15,            purchase: { label: "10 lb bag",      gramsPerUnit: 4540, price: 26.95 }, menuOnly: true }, // tunable
  // Cooking fat for the carb-free midday meal: AV saturated_fats_not_pufa (DXScHeDjYlZ, DWpKxHxjfr4) and
  // anti_inflammation_protocol (DTqwINijdQ-): cook with butter, never seed oil. USDA SR 1001. Price estimate. `// tunable`
  { food: "Butter",                per100g: { cal: 717, p: 0.9,  c: 0.1,  f: 81.1 }, role: "fat",     meal: "lunch",     timing: "anytime", min: 0,  max: 30,  minServe: 5,             purchase: { label: "4 lb, 16 sticks (Sam's)", gramsPerUnit: 1814, price: 9.74 }, menuOnly: true }, // tunable
  // Doctrine food-first micronutrients (Ara digest). USDA SR 13325 beef liver (pan-fried) and SR 11546 tomato paste.
  // Prices are estimates. `// tunable`. Liver capped at 20 g/day for vitamin A and copper (Ara).
  { food: "Beef Liver",            per100g: { cal: 175, p: 26.5, c: 5.2,  f: 4.7 },  role: "protein", meal: "lunch",     timing: "anytime", min: 0,  max: 20,  minServe: 10,            purchase: { label: "1 lb frozen (Walmart)", gramsPerUnit: 340, price: 2.82 }, menuOnly: true, leucinePct: 0.08 },
  { food: "Tomato Paste",          per100g: { cal: 82,  p: 4.3,  c: 18.9, f: 0.5 },  role: "veg",     meal: "lunch",     timing: "anytime", min: 0,  max: 50,  minServe: 30,            purchase: { label: "12 x 6 oz (Sam's)", gramsPerUnit: 2041, price: 8.48 }, menuOnly: true },
  { food: "Cucumber",              per100g: { cal: 15,  p: 0.7,  c: 3.6,  f: 0.1 },  role: "veg",     meal: "snack",     timing: "anytime", min: 0,  max: 300, minServe: 100,           purchase: { label: "each",           gramsPerUnit: 300,  price: 0.85 } },
];

// Fixed daily staples — never optimized away. Whey macros from custom_foods
// (1 scoop = 31 g: 120 kcal / 24p / 3c / 1.5f). Dextrose from the Nutricost
// label. Tub/bag prices are estimates — adjust if off.
export const FIXED_ITEMS = [
  {
    food: "Gold Standard 100% Whey (Milk Chocolate)",
    grams: 31, per100g: { cal: 387, p: 77.4, c: 9.7, f: 4.8 },
    role: "protein", meal: "breakfast", timing: "post", creami: true,
    leucinePct: 0.11, caseinShare: 0.2, // tunable: whey ~11% leucine (Moore 2009); concentrate carries a little casein
    purchase: { label: "5.64 lb tub", gramsPerUnit: 2558, price: 84.98 },
  },
  {
    food: "Nutricost Dextrose",
    grams: 30, per100g: { cal: 375, p: 0, c: 94, f: 0 },
    role: "carb", meal: "breakfast", timing: "post", trainingOnly: true, fastCarb: true,
    purchase: { label: "5 lb bag (Walmart)", gramsPerUnit: 2268, price: 18.99 },
  },
];

// Per-food bounds that apply only on the menu (kept out of the catalog rows so the legacy
// no-menu behavior stays pinned). `// tunable`: Nolan's 11-27 day eats ~266 g chicken, 200 g
// beef and 250 g Greek yogurt, and the caps keep protein spread over feedings.
// AV caps (tunable): Greek yogurt 400 g = 40 g casein-rich protein pre-bed (DKnP-YiNfeG); rice and
// potatoes raised so carbs, not fat, carry a surplus (De-frr9CIWu); protein caps raised so a cut
// can reach its protein target. Egg whites 500 g (50 g protein) let the low-fat post-lift meal
// carry a cut's protein without fat (AV post_session_starch, DTWJD1UjajW).
export const MENU_TUNING = { "Chicken Breast": { max: 400 }, "Beef 85/15": { max: 250 }, "Greek Yogurt": { min: 400, max: 450 }, Eggs: { min: 150 }, "Potatoes": { min: 150, max: 700 }, "Egg Whites": { max: 500 } }; // tunable

// Catalog foods outside the menu (supplements in FIXED_ITEMS are separate and unaffected).
export const DISLIKED_FOODS = FOOD_CATALOG.map((f) => f.food).filter((n) => !MENU_FOODS.includes(n));
