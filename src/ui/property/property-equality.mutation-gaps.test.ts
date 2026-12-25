// M18: 「中身が同じなら知らせない・作り直さない」比べ方へ変異を入れて見つけた検査の穴。
// anchor-diff の形の骨組み比べと draft-status の同一性（差し替え・解除）の境目を直接固定する。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  createPointFeature,
} from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

import { ANCHOR_DIFF_STRINGS, diffSentence, shapeChanged } from './anchor-diff';
import { PropertyDraftStatusStore } from './draft-status';

const color = createColorInfo(true, '#111111', '#222222', '#333333');
const attrs = createBasicAttributes('面', 0, 9999);
const v1 = asVertexId('v1');
const v2 = asVertexId('v2');
const v3 = asVertexId('v3');
const emptySnap = createAnchorSnapshot([], createVertexStore([]));

function leaf(rings: Parameters<typeof createShape>[0]) {
  return createLeafFeature(asFeatureId('f'), attrs, color, createShape(rings));
}

describe('shapeChanged — 同じ骨組みは変化なし、骨組みだけの違いは変化', () => {
  const rings = () => [
    createTerritoryRing(asRingId('r1'), [v1, v2, v3]),
    createHoleRing(asRingId('r2'), [v2, v3], asRingId('r1')),
  ];

  it('リングの種別・ID・親リング・頂点の並びが全部同じ面は変化なし', () => {
    expect(shapeChanged(leaf(rings()), emptySnap, leaf(rings()), emptySnap)).toBe(false);
  });

  it('頂点を増やさずリングだけ増えたら変化（空のリングでも数える）', () => {
    const before = leaf([createTerritoryRing(asRingId('r1'), [v1, v2, v3])]);
    const after = leaf([
      createTerritoryRing(asRingId('r1'), [v1, v2, v3]),
      createTerritoryRing(asRingId('r2'), []),
    ]);
    expect(shapeChanged(before, emptySnap, after, emptySnap)).toBe(true);
    expect(shapeChanged(after, emptySnap, before, emptySnap)).toBe(true);
  });

  it('リングの種別だけ・親リングだけ・頂点の並びだけが違っても変化', () => {
    const before = leaf(rings());
    const kindChanged = leaf([
      createTerritoryRing(asRingId('r1'), [v1, v2, v3]),
      createTerritoryRing(asRingId('r2'), [v2, v3], asRingId('r1')),
    ]);
    const parentChanged = leaf([
      createTerritoryRing(asRingId('r1'), [v1, v2, v3]),
      createHoleRing(asRingId('r2'), [v2, v3], asRingId('rX')),
    ]);
    const orderChanged = leaf([
      createTerritoryRing(asRingId('r1'), [v2, v1, v3]),
      createHoleRing(asRingId('r2'), [v2, v3], asRingId('r1')),
    ]);
    expect(shapeChanged(before, emptySnap, kindChanged, emptySnap)).toBe(true);
    expect(shapeChanged(before, emptySnap, parentChanged, emptySnap)).toBe(true);
    expect(shapeChanged(before, emptySnap, orderChanged, emptySnap)).toBe(true);
  });

  it('集約地物は子の顔ぶれが同じなら変化なし、増減は変化（並び順・重複は見ない）', () => {
    const agg = (childIds: readonly ReturnType<typeof asFeatureId>[]) =>
      createAggregateFeature(asFeatureId('agg'), attrs, color, childIds);
    const a = asFeatureId('a');
    const b = asFeatureId('b');
    expect(shapeChanged(agg([a, b]), emptySnap, agg([a, b]), emptySnap)).toBe(false);
    expect(shapeChanged(agg([a]), emptySnap, agg([a, b]), emptySnap)).toBe(true);
    expect(shapeChanged(agg([a, b]), emptySnap, agg([a]), emptySnap)).toBe(true);
    // 下位領域の並び順だけが違う錨は、中身の変わる記録に数えない（B261）。
    expect(shapeChanged(agg([a, b]), emptySnap, agg([b, a]), emptySnap)).toBe(false);
    // 重複を除いた顔ぶれで比べる。
    expect(shapeChanged(agg([a, a, b]), emptySnap, agg([b, a]), emptySnap)).toBe(false);
    expect(shapeChanged(agg([a, a]), emptySnap, agg([a, b]), emptySnap)).toBe(true);
  });

  it('下位領域の並び順だけが違う錨の文は「変化なし」になる（B261）', () => {
    const agg = (childIds: readonly ReturnType<typeof asFeatureId>[]) =>
      createAggregateFeature(asFeatureId('agg'), attrs, color, childIds);
    const a = asFeatureId('a');
    const b = asFeatureId('b');
    const entryAt = (year: number, feature: ReturnType<typeof agg>) =>
      createAnchorEntry(
        createAnchor(
          asAnchorId(`a${String(year)}`),
          createAnchorSnapshot([feature], createVertexStore([])),
        ),
        timePointYear(year),
        null,
      );
    const before = entryAt(0, agg([a, b]));
    const after = entryAt(1200, agg([b, a]));
    expect(diffSentence(before, after, asFeatureId('agg'))).toBe(
      ANCHOR_DIFF_STRINGS.noChange('この年'),
    );
  });

  it('頂点の体が片方の錨にだけ無ければ変化、両方に無ければ変化なし', () => {
    const point = createPointFeature(asFeatureId('p'), attrs, color, v1);
    const withBody = createAnchorSnapshot(
      [],
      createVertexStore([createVertex(v1, { lon: 1, lat: 2 })]),
    );
    expect(shapeChanged(point, withBody, point, emptySnap)).toBe(true);
    expect(shapeChanged(point, emptySnap, point, withBody)).toBe(true);
    expect(shapeChanged(point, emptySnap, point, emptySnap)).toBe(false);
  });
});

describe('PropertyDraftStatusStore — 差し替えた後の古い解除で新しい手を消さない', () => {
  it('guard を差し替えたら、古い解除では新しい guard が残る', () => {
    const store = new PropertyDraftStatusStore();
    const featureId = asFeatureId('f');
    const unsubOld = store.setGuard(() => false);
    store.setGuard(() => true);
    unsubOld();
    expect(store.askBeforeChange(featureId, () => undefined)).toBe(true);
  });

  it('deselectGuard を差し替えたら、古い解除では新しい手が残る', () => {
    const store = new PropertyDraftStatusStore();
    const featureId = asFeatureId('f');
    const unsubOld = store.setDeselectGuard(() => false);
    store.setDeselectGuard(() => true);
    unsubOld();
    expect(store.askBeforeDeselect(featureId, { proceed: () => true })).toBe(true);
  });

  it('打ちかけの同一性と存続期間の錨は地物と一緒に持ち、相手を空にしたら一緒に消える', () => {
    const store = new PropertyDraftStatusStore();
    const draft = { note: '打ちかけ' };
    store.set(asFeatureId('f'), draft, asAnchorId('a1'));
    expect(store.readReplacementDraft()).toBe(draft);
    expect(store.intervalAnchor()).toBe(asAnchorId('a1'));
    // 相手が空なら、渡された同一性・錨も抱えない。
    store.set(null, { note: '別の打ちかけ' }, asAnchorId('a2'));
    expect(store.get()).toBeNull();
    expect(store.readReplacementDraft()).toBeNull();
    expect(store.intervalAnchor()).toBeNull();
  });
});
