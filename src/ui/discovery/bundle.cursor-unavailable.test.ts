import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../../domain/ids';
import { BUNDLE_KIND, stepIndex, type Bundle } from './bundle';

const ids = ['a', 'b', 'c', 'd'].map(asFeatureId);
const bundle: Bundle = {
  presetId: null,
  label: 'x',
  kind: BUNDLE_KIND.Expression,
  expression: '',
  members: ids.map(featureId => ({ featureId, baselineName: '', baselineKindLabel: '' })),
  cursor: 0,
  createdAt: '2026-09-05T00:00:00.000Z',
};

describe('作業リスト: 現在位置も選べない場合の送り', () => {
  it('空または全員不在なら前も次も送り先がない', () => {
    for (const delta of [-1, 1]) {
      expect(stepIndex({ ...bundle, members: [] }, new Set(), delta)).toBeNull();
      expect(stepIndex(bundle, new Set(), delta, () => false)).toBeNull();
    }
  });

  it('現在位置だけ不在でも、正当な前・次・回り込みの行き先は選ぶ', () => {
    const available = (id: typeof ids[number]) => id !== ids[1];
    const middle = { ...bundle, cursor: 1 };
    expect(stepIndex(middle, new Set(), -1, available)).toBe(0);
    expect(stepIndex(middle, new Set(), 1, available)).toBe(2);
    expect(stepIndex({ ...bundle, cursor: 3 }, new Set(), 1, id => id === ids[0])).toBe(0);
  });

  it('4件の全ての実在・済・現在位置・方向の組合せを順序の仕様と照合', () => {
    const indices = ids.map((_, i) => i);
    let checked = 0;
    for (let availableMask = 0; availableMask < 16; availableMask += 1) {
      const present = indices.filter(i => (availableMask & (1 << i)) !== 0);
      const available = new Set(present.map(i => ids[i]!));
      for (let doneMask = 0; doneMask < 16; doneMask += 1) {
        const done = new Set(indices.filter(i => (doneMask & (1 << i)) !== 0).map(i => ids[i]!));
        for (const cursor of indices) {
          // 「次」の候補は循環距離が短い未処理。無ければ前方の済も許す。
          const unfinished = present.filter(i => !done.has(ids[i]!));
          const distance = (i: number) => (i - cursor + 3) % 4 + 1;
          unfinished.sort((a, b) => distance(a) - distance(b));
          const stay = present.includes(cursor) ? cursor : null;
          const next = unfinished[0] ?? present.find(i => i > cursor) ?? stay;
          const prev = present.filter(i => i < cursor).at(-1) ?? stay;
          for (const [delta, expected] of [[-1, prev], [1, next]] as const) {
            expect(
              stepIndex({ ...bundle, cursor }, done, delta, id => available.has(id)),
              `available=${availableMask}, done=${doneMask}, cursor=${cursor}, delta=${delta}`,
            ).toBe(expected);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBe(2048);
  });
});
