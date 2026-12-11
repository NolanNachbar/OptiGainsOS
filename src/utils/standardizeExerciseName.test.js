import { describe, it, expect } from 'vitest';
import { standardizeExerciseName, buildNameIndex, squashName, tidyName } from './standardizeExerciseName';

describe('standardizeExerciseName', () => {
  const own = buildNameIndex(['Push-ups', 'Push-ups', 'Cable bicep curl', 'Weighted Pull-up', 'Chest-Supported Row']);
  it('case, spacing, hyphens and plurals all land on his own spelling', () => {
    for (const typed of ['pushups', 'push ups', 'Push-Ups', 'PUSHUP', ' push-up ']) {
      expect(standardizeExerciseName(typed, own)).toBe('Push-ups');
    }
    expect(standardizeExerciseName('cable bicep curls', own)).toBe('Cable bicep curl');
    expect(standardizeExerciseName('weighted pullups', own)).toBe('Weighted Pull-up');
    expect(standardizeExerciseName('chest supported row', own)).toBe('Chest-Supported Row');
  });
  it('his most-used spelling wins', () => {
    const idx = buildNameIndex(['Skull Crushers', 'Skull Crushers', 'skull crusher']);
    expect(standardizeExerciseName('skullcrushers', idx)).toBe('Skull Crushers');
  });
  it('falls back to the catalog, then to tidy title case with hyphens', () => {
    expect(standardizeExerciseName('rkc plank', buildNameIndex())).toBe('RKC Plank');
    expect(tidyName('banded chin ups')).toBe('Banded Chin-ups');
    expect(standardizeExerciseName('zercher carry', buildNameIndex())).toBe('Zercher Carry');
  });
  it('squash ignores the difference that matters to humans only', () => {
    expect(squashName('Push-ups')).toBe(squashName('push up'));
    expect(squashName('Press')).toBe('press');
  });
});
