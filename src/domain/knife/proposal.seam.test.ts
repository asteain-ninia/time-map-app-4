// 日付変更線をまたぐ面の分割が、頂点を保存の経度（-180 以上 180 未満）で持つこと。
//
// 分割の計算は面の外周に合わせた連続の経度で行い、日付変更線の東の頂点は 190 度のような値で出てくる。
// そのまま格納すると、-170 度で記録した同じ場所の頂点と一致せず、元の頂点を引き継げない。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { createOpenKnifeLine } from './knife-line';
import {
  assembleSplitProposal,
  createInheritanceChoiceAt,
} from './proposal';
import { prepareSplit } from './split-geometry';
import { ATTRS, COLOR, freshIdPorts, squareLeaf } from './fixtures';

const c = (lon: number, lat: number) => createCoordinate(lon, lat);

/** 経度 170〜190 度の面（190 度の角は -170 度で記録）を、経度 180 度で縦に割った提案。 */
function splitAtDateLine() {
  const { feature, store } = squareLeaf('seam', [c(170, 0), c(-170, 0), c(-170, 10), c(170, 10)]);
  // 線も保存の経度（-180 度）で渡す。面に合わせた連続の経度への変換は、分割処理側で行う。
  const result = prepareSplit(feature, store, createOpenKnifeLine([c(-180, -5), c(-180, 15)])).result;
  if (!result) throw new Error('expected splittable seam leaf');
  const proposal = assembleSplitProposal({
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: ATTRS, color: COLOR },
    ids: freshIdPorts(),
  });
  return { feature, store, proposal };
}

describe('日付変更線をまたぐ面の分割', () => {
  it('新しい頂点はすべて -180 以上 180 未満の経度で格納する', () => {
    const { proposal } = splitAtDateLine();
    expect(proposal.vertices.length).toBeGreaterThan(0);
    for (const v of proposal.vertices) {
      expect(v.coordinate.lon).toBeGreaterThanOrEqual(-180);
      expect(v.coordinate.lon).toBeLessThan(180);
    }
  });

  it('日付変更線の東側にある頂点も、座標が同じなら元の id のまま片が引く (FR-95 / B136)', () => {
    const { feature, store, proposal } = splitAtDateLine();
    // 分割で 4 つの角はすべて残る。どの角も元の id のままいずれかの分割片が参照し、remap には
    // 入らない。
    const originalIds = feature.shape.rings.flatMap((r) => r.vertexIds);
    const cited = new Set([
      ...proposal.inheritorShape.rings.flatMap((r) => r.vertexIds),
      ...proposal.newFeatures[0]!.shape.rings.flatMap((r) => r.vertexIds),
    ]);
    expect(originalIds.filter((id) => cited.has(id)).length).toBe(4);
    expect(proposal.vertexRemap.size).toBe(0);

    // 計算の中で 190 度になる東側（-170 度）の 2 つの角も、元の id のまま。
    const seamSideOldIds = feature.shape.rings[0]!.vertexIds.filter((id) => {
      const v = store.byId.get(id);
      return v !== undefined && v.coordinate.lon === -170;
    });
    expect(seamSideOldIds.length).toBe(2);
    for (const id of seamSideOldIds) {
      expect(cited.has(id)).toBe(true);
      expect(proposal.vertices.find((v) => v.id === id)).toBe(store.byId.get(id));
    }
  });
});
