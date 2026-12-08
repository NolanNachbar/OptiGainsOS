import { describe, it, expect } from 'vitest';
import { applySwapChoice, forgetSwap, swapKey } from './swapMemory';

describe('applySwapChoice', () => {
  it('"today" counts the pair and does not touch swaps', () => {
    const { prefs, suggestPermanent } = applySwapChoice({ preferred: ['x'] }, 'Lat Pulldown', 'Wide Grip Pulldown', 'today');
    expect(prefs.swaps).toBeUndefined();
    expect(prefs.swap_counts[swapKey('Lat Pulldown', 'Wide Grip Pulldown')]).toBe(1);
    expect(prefs.preferred).toEqual(['x']);
    expect(suggestPermanent).toBe(false);
  });
  it('the second one-time swap of the same pair suggests making it permanent', () => {
    const once = applySwapChoice({}, 'Lat Pulldown', 'Wide Grip Pulldown', 'today').prefs;
    const twice = applySwapChoice(once, 'lat pulldown', 'wide grip pulldown', 'today');
    expect(twice.suggestPermanent).toBe(true);
  });
  it('a different pair does not inherit the count', () => {
    const once = applySwapChoice({}, 'Lat Pulldown', 'Wide Grip Pulldown', 'today').prefs;
    expect(applySwapChoice(once, 'Lat Pulldown', 'Cable Row', 'today').suggestPermanent).toBe(false);
  });
  it('"always" stores the swap and clears the counter', () => {
    const once = applySwapChoice({}, 'Lat Pulldown', 'Wide Grip Pulldown', 'today').prefs;
    const { prefs, suggestPermanent } = applySwapChoice(once, 'Lat Pulldown', 'Wide Grip Pulldown', 'always');
    expect(prefs.swaps).toEqual({ 'Lat Pulldown': 'Wide Grip Pulldown' });
    expect(prefs.swap_counts).toEqual({});
    expect(suggestPermanent).toBe(false);
  });
  it('a later "always" for the same exercise replaces the earlier target', () => {
    const a = applySwapChoice({}, 'Lat Pulldown', 'Wide Grip Pulldown', 'always').prefs;
    const b = applySwapChoice(a, 'lat pulldown', 'Cable Row', 'always').prefs;
    expect(b.swaps).toEqual({ 'lat pulldown': 'Cable Row' });
  });
  it('does not nudge for a pair that is already permanent', () => {
    const perm = applySwapChoice({}, 'Lat Pulldown', 'Wide Grip Pulldown', 'always').prefs;
    const r1 = applySwapChoice(perm, 'Lat Pulldown', 'Wide Grip Pulldown', 'today');
    const r2 = applySwapChoice(r1.prefs, 'Lat Pulldown', 'Wide Grip Pulldown', 'today');
    expect(r2.suggestPermanent).toBe(false);
  });
  it('ignores empty names and a swap to itself', () => {
    expect(applySwapChoice({ a: 1 }, '', 'X', 'always').prefs).toEqual({ a: 1 });
    expect(applySwapChoice({ a: 1 }, 'X', 'x', 'always').prefs).toEqual({ a: 1 });
  });
  it('forgetSwap removes it case-insensitively', () => {
    const perm = applySwapChoice({}, 'Lat Pulldown', 'Wide Grip Pulldown', 'always').prefs;
    expect(forgetSwap(perm, 'LAT PULLDOWN').swaps).toEqual({});
  });
});
