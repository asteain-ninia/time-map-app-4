// B344: 経度 180 ちょうどの頂点を共有する面を、後の年に錨がある状態で前の年に分割すると、同じ頂点が
// 歴史の錨ごとに経度 180 と -180 の 2 通りで記録され、データ整合性チェックが共有頂点の座標の食い違いを言った。
// 新しくできた地物の側がその頂点を引く分け方では、食い違いは言われないまま、後の年に隣だけが元の id に残り、
// 頂点の共有が切れた。結合（合体）にも同じ形があった（§5.44）。
//
// 根: 後ろの錨に出てくる頂点は使い回さず新しい id にする（B136・`createVertexReuseCheck`）。そのとき
// 新しい体を `storedCoordinate`（[-180, 180) へ畳む）で作っていたので、保存された経度 180 が -180 に
// 書き換わった。確定の年の錨は新しい体（-180）を受け、後ろの錨への引き継ぎは元の記録（180）と比べるので、
// - 名前だけを替える道（今は無い。新しくできた地物が引かない角は元の id のまま。B368 の S6）では、後ろの錨の体が 180 の
//   まま残って、同じ id の体が食い違い、
// - 座標が同じ錨だけ付け替える道（`repointSnapshotWhereUnmoved`）では、180 と -180 を「動いた」と読んで
//   付け替えず、隣が元の id に残った。
// 直し: 元の頂点と同じ点に作る新しい id の体は、元の頂点の経度の表記（360 の整数倍の選び方）を保つ
// （`vertex-reuse.ts` の `freshBodyCoordinate`）。

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../anchor-series';
import { createBasicAttributes } from '../attributes';
import { createCoordinate } from '../coordinate';
import { FEATURE_KIND } from '../feature';
import { asFeatureId } from '../ids';
import { freshIdPorts } from '../knife/fixtures';
import { createOpenKnifeLine } from '../knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../knife/proposal';
import { prepareSplit } from '../knife/split-geometry';
import { checkConsistency } from '../persistence/consistency';
import { CAL } from '../persistence/fixtures';
import type { DomainProject } from '../persistence/index';
import { timePointYear } from '../time/time-point';
import { applySplitProposal } from './apply-carve-proposal';
import { COLOR, merge, project, seamBodies } from './fixtures-seam-lon';
import { splitOnScreen } from '../../test-support/screen-proposals';

/**
 * 画面と同じく、より新しい年の歴史の錨に出てくる頂点を片に使い回さずに、N を `year` 年に経度 `lon` の線で
 * 分割する。`inheritIndex` の片が N を継ぐ（どちらの片が経度 180 の頂点を参照するかで、
 * より新しい年の歴史の錨への引き継ぎの経路が変わる）。
 */
function splitN(root: DomainProject, year: number, lon: number, inheritIndex = 0): DomainProject {
  const t = timePointYear(year);
  const r = resolveAt(root.histories.find((h) => h.featureId === asFeatureId('N'))!.series, t, CAL);
  if (r.kind !== 'present') throw new Error('N が居ない');
  const feature = r.entry.anchor.snapshot.features[0]!;
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error('N が末端でない');
  const store = r.entry.anchor.snapshot.vertices;
  const result = prepareSplit(
    feature,
    store,
    createOpenKnifeLine([createCoordinate(lon, -80), createCoordinate(lon, 80)]),
  ).result;
  if (result === undefined) throw new Error('分けられない線');
  const proposal = splitOnScreen(root, t, {
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(inheritIndex),
    nonInherited: { attributes: createBasicAttributes('新しい片', year, 3000), color: COLOR },
    ids: freshIdPorts(),
  });
  return applySplitProposal(root, toEditProposal(proposal, t), CAL);
}

/** 「地物:id=経度」の並びから、地物の数と、id の組と経度の組。 */
function summary(bodies: readonly string[]): { owners: number; ids: Set<string>; lons: Set<string> } {
  return {
    owners: new Set(bodies.map((x) => x.slice(0, x.indexOf(':')))).size,
    ids: new Set(bodies.map((x) => x.slice(x.indexOf(':') + 1, x.indexOf('=')))),
    lons: new Set(bodies.map((x) => x.slice(x.indexOf('=') + 1))),
  };
}

/** 分割・結合した年から先の年ごとに、境の頂点 (±180, 10) を `owners` の地物が 1 つの id と経度 `lon` で参照する。 */
function expectOneSeamVertex(root: DomainProject, years: readonly number[], owners: number, lon: string): void {
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  for (const year of years) {
    const bodies = seamBodies(root, year, 10);
    expect(summary(bodies), `${String(year)} 年 ${bodies.join(' ')}`).toEqual({
      owners,
      ids: new Set([summary(bodies).ids.values().next().value]),
      lons: new Set([lon]),
    });
  }
}

describe('B344: 経度 180 ちょうどの頂点を共有する面を、前の年に分割する', () => {
  // 片の並びの 0・1 のどちらが N を継いでも（新しくできた地物が経度 180 の頂点を参照するかしないか）
  // 同じ。W・E と、N の片のうち経度 180 の側の 3 つが参照する。
  it.each([0, 1])('後の年に錨があっても、共有頂点を 1 つの id と 1 通りの座標で引き続ける（継ぐ片 %i）', (inheritIndex) => {
    expectOneSeamVertex(splitN(project(180), 1000, 175.37, inheritIndex), [1000, 1200, 2000], 3, '180');
  });

  it.each([0, 1])('-180 で記録した形は -180 のまま（継ぐ片 %i）', (inheritIndex) => {
    expectOneSeamVertex(splitN(project(-180), 1000, 175.37, inheritIndex), [1000, 1200, 2000], 3, '-180');
  });

  it('後の年に錨が無ければ（年の順の操作と同じ形）、元の頂点をそのまま使い回す', () => {
    const after = splitN(project(180, false), 1000, 175.37);
    expectOneSeamVertex(after, [1000, 2000], 3, '180');
    expect(summary(seamBodies(after, 1000, 10)).ids).toEqual(new Set(['b']));
  });
});

describe('B344 の写し（§5.44）: 経度 180 ちょうどの頂点を共有する面を、前の年に合体（結合）する', () => {
  // W・E と、結んだ国の 3 つが引く。
  it('後の年に錨があっても、共有頂点を 1 つの id と 1 通りの座標で引き続ける', () => {
    expectOneSeamVertex(merge(project(180, true, true), ['N', 'NE'], 1000), [1000, 1200, 2000], 3, '180');
  });

  it('-180 で記録した形は -180 のまま', () => {
    expectOneSeamVertex(merge(project(-180, true, true), ['N', 'NE'], 1000), [1000, 1200, 2000], 3, '-180');
  });
});
