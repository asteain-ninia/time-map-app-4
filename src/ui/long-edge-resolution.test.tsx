// 重なりの解決で削った面情報は、残した地物の頂点のより新しい年の移動に追従する。追従した形に経度の差が 180 度以上の辺が
// できる年は、解決の前の形へ戻して削り直す（B626。技術方針 §6.8）。
//
// 正しい土地は、解決の前の X から、残す地物のその年の土地を引いたもの。面積で照合する。日付変更線をまたがない形では、保存した
// 経度の差が 180 度以上の辺（反対回りに読まれる辺）が無いことも見る。

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parentNone } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import type { AddSnapshot } from '../domain/add/index';
import { PROCESS_STATUS, createEditProposal, type ProcessResult, type Resolution } from '../domain/consistency/index';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { hasLongEdge } from '../domain/geo/long-edge';
import { planarRingSignedAreaX2 } from '../domain/geo/planar-area';
import { BOOLEAN_OP_STATUS, difference } from '../domain/geometry/boolean-ops';
import { ringFlaws, ringOverlapsOwnWorldTurn } from '../domain/geometry/ring-flaws';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import { createIdGeneratorState } from '../domain/id-generator';
import { asAnchorId, asRingId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/index';
import { applyToEnd, type ApplyingBinding } from '../test-support/apply-to-end';
import { createLiveAddBinding, createLiveAffiliationBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { shapesAt } from './fixtures-edit-rig';
import { F, Y, aggOf, hist, issues, leafOf, project, verts } from './fixtures-vanish-shape';
import { FollowedRingChecks } from './followed-ring-checks';
import { featuresAt, verticesAt } from './live-lookup';
import { buildSetEndIntent } from './property/index';
import { UI_COMMAND_LABEL } from './shell/command-result';

type Corner = readonly [id: string, lon: number, lat: number];
const YEARS = [0, 1000, 1500, 2000, 2500, 3000] as const;

const entry = (id: string, year: number, ring: readonly Corner[], end?: number) => ({
  year, features: [leafOf(id, ring.map((c) => c[0]))], vertices: verts(ring), ...(end === undefined ? {} : { end }),
});

function accessTo(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  };
}

/** 重なりが無くなるまで、`choose` の選び方で解決を適用する。 */
function resolve<P>(
  binding: ApplyingBinding<P>,
  proposal: P,
  first: ProcessResult<DomainRoot>,
  choose: (a: string, b: string) => string = (a, b) => (a === 'K' ? a : b),
): ProcessResult<DomainRoot> {
  const apply = applyToEnd(binding, proposal);
  let result = first;
  for (let round = 0; round < 5 && result.status === PROCESS_STATUS.ConflictsPending; round += 1) {
    result = apply(result.conflicts.map((c): Resolution => {
      const [a, b] = [String(c.a.featureId), String(c.b.featureId)];
      const kept = choose(a, b);
      return { conflictId: c.id, priorityFeatureId: F(kept), adjustFeatureId: F(kept === a ? b : a) };
    }));
  }
  return result;
}

function add(root: DomainRoot, ring: readonly Corner[], choose?: (a: string, b: string) => string): ProcessResult<DomainRoot> {
  const binding = createLiveAddBinding(accessTo(root));
  const snapshot: AddSnapshot = { feature: leafOf('X', ring.map((c) => c[0])), vertices: verts(ring), sharedCandidateIds: new Map() };
  const proposal = createEditProposal(F('X'), Y(1000), snapshot);
  return resolve(binding, proposal, binding.startProcess(proposal), choose);
}

/** 0 年に始まる X の終了を `end` へ動かす（null なら終了を外す）。 */
function extend(root: DomainRoot, end: number | null, choose?: (a: string, b: string) => string): ProcessResult<DomainRoot> {
  const binding = createLiveIntervalBinding(accessTo(root));
  const begun = binding.start(buildSetEndIntent(F('X'), asAnchorId('a-X-0'), end === null ? null : Y(end)));
  if (!begun.ok) throw new Error('終了を外せない');
  return resolve(binding, begun.proposal, begun.result, choose);
}

/** 1000 年に X の東の辺を `ring` の形へ移す。 */
function widen(root: DomainRoot, ring: readonly Corner[], choose?: (a: string, b: string) => string): ProcessResult<DomainRoot> {
  const binding = createLiveShapeEditBinding(accessTo(root), UI_COMMAND_LABEL.VertexMove);
  const proposal = createEditProposal(F('X'), Y(1000), {
    feature: leafOf('X', ring.map((c) => c[0])), vertices: verts(ring.filter(([id]) => id === 'x1' || id === 'x2')),
  });
  return resolve(binding, proposal, binding.startProcess(proposal), choose);
}

function committed(result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${JSON.stringify('message' in result ? result.message : result.status)}`);
  return result.state;
}

/** 反対回りに読まれる辺（「年 地物 番号-番号」）。 */
function longEdges(root: DomainRoot): string[] {
  return YEARS.flatMap((year) => [...shapesAt(root, Y(year))].flatMap(([id, rings]) => rings.flatMap((ring) => ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return Math.abs(b.lon - a.lon) >= 180 - 1e-9 ? [`${String(year)} ${id} ${a.id}-${b.id}`] : [];
  }))));
}

type Point = { readonly lon: number; readonly lat: number };
/** 隣り合う頂点を短いほうでつないだ輪。 */
function continuous(ring: readonly Point[]): readonly Point[] {
  const out: Point[] = [];
  for (const { lon, lat } of ring) {
    const last = out.at(-1)?.lon ?? lon;
    out.push({ lon: lon - 360 * Math.round((lon - last) / 360), lat });
  }
  return out;
}
/** 外周と穴（向きが逆）の面積の和（度の平方）。輪は連続の経度。 */
const area = (rings: ReadonlyArray<readonly Point[]>): number =>
  Math.abs(rings.reduce((sum, ring) => sum + planarRingSignedAreaX2(ring) / 2, 0));

/** その年の X の面積と、もとの形 `ring` から、残す地物 `keptIds` のその年の土地を引いた面積。 */
function areasAt(
  root: DomainRoot, year: number, ring: readonly Corner[], id = 'X', keptIds: readonly string[] = ['K'],
): readonly [actual: number, expected: number] {
  const shapes = shapesAt(root, Y(year));
  let land: GeoMultiPolygon = [[ring.map(([, lon, lat]) => ({ lon, lat }))]];
  for (const keptId of keptIds) {
    const face = continuous(shapes.get(keptId)![0]!);
    for (const turn of [-360, 0, 360]) {
      if (land.length === 0) break;
      const cut = difference(land, [[face.map(({ lon, lat }) => ({ lon: lon + turn, lat }))]]);
      if (cut.status !== BOOLEAN_OP_STATUS.Ok) throw new Error('差を計算できない');
      land = cut.result;
    }
  }
  // 差の結果は連続の経度のままで、一直線上の頂点が消えて長い辺を持つことがあるので、つなぎ直さない。
  return [area((shapes.get(id) ?? []).map(continuous)), land.reduce((sum, polygon) => sum + area(polygon), 0)];
}

function expectTrimmed(root: DomainRoot, ring: readonly Corner[], years: readonly number[], id = 'X'): void {
  expect(longEdges(root)).toEqual([]);
  expect(issues(root)).toEqual([]);
  for (const year of years) {
    const [actual, expected] = areasAt(root, year, ring, id);
    expect(actual).toBeCloseTo(expected, 3);
  }
}

/** 「経度/緯度」を並べた輪。番号は `prefix` と順番。180 を超える経度は 360 を引く。 */
const corners = (prefix: string, text: string): readonly Corner[] => text.split(',').map((pair, i) => {
  const [lon, lat] = pair.split('/').map(Number);
  return [`${prefix}${String(i)}`, lon! >= 180 ? lon! - 360 : lon!, lat!];
});
const X: readonly Corner[] = [['x0', -80, 0], ['x1', 80, 0], ['x2', 80, 10], ['x3', -80, 10]];
const K: readonly Corner[] = [['k0', 70, 0], ['k1', 90, 0], ['k2', 90, 10], ['k3', 70, 10]];
/** K の南西の角だけが東へ移る。北西の角が残るので、2000 年にも X と重なる。 */
const oneCorner = (to: number): readonly Corner[] => [['k0', to, 0], ['k1', to + 10, 0], ['k2', to + 10, 10], ['k3', 70, 10]];
/** K の西側の 2 つの角が東へ移り、間の頂点 k4 が残る。X の両側の辺が長くなる。 */
const twoCorners = (to: number): readonly Corner[] => [['k0', to, 0], ['k1', to + 10, 0], ['k2', to + 10, 10], ['k3', to, 10], ['k4', 70, 5]];
const K5: readonly Corner[] = [...K, ['k4', 70, 5]];
const kept = (at0: readonly Corner[], at2000: readonly Corner[]): FeatureHistory => hist('K', [entry('K', 0, at0), entry('K', 2000, at2000)]);

afterEach(() => vi.restoreAllMocks());

function detachChild(early: readonly Corner[], late: readonly Corner[], band: readonly Corner[], child: readonly Corner[]) {
  const root = project([
    kept(early, late),
    hist('P', [entry('P', 1000, band)]),
    hist('L', [{ year: 1000, features: [leafOf('L', child.map((c) => c[0]), { parent: 'P' })], vertices: verts(child) }]),
  ]);
  const built = buildAffiliationProposalForTargets(featuresAt(root, Y(1000)), [F('L')], parentNone, {
    idState: createIdGeneratorState(0, 0), now: () => 1, vertexStore: verticesAt(root, Y(1000)),
  });
  if (built.status !== 'proposal') throw new Error(built.status);
  const binding = createLiveAffiliationBinding(accessTo(root));
  const proposal = toAffiliationEditProposal(built.proposal, Y(1000));
  return resolve(binding, proposal, binding.startProcess(proposal), (a, b) => ([a, b].includes('K') ? 'K' : 'L'));
}

describe('追従した輪が一周ずれた自分と重なる年を削り直す（B991）', () => {
  const band = corners('x', '-160/0,-90/0,0/0,90/0,160/0,160/20,90/20,0/20,-90/20,-160/20');
  const early = corners('k', '150/0,170/0,170/20,150/20');
  const late = corners('k', '210/15,230/15,230/35,210/35');
  const child = corners('l', '20/5,30/5,30/10,20/10');
  const extendBand = () => extend(project([
    hist('K', [entry('K', 1000, early), entry('K', 2000, late)]),
    hist('X', [entry('X', 0, band, 900)]),
  ]), null);

  it('終了年を解除すると、2000 年は西側を削り、東端が元に戻る', () => {
    const after = committed(extendBand());
    for (const ring of shapesAt(after, Y(2000)).get('X')!) {
      expect(ringOverlapsOwnWorldTurn(continuous(ring))).toBe(false);
    }
    expectTrimmed(after, band, [1000, 2000]);
  });

  it('追加でも、2000 年の重なりを取り除いて確定できる', () => {
    expectTrimmed(committed(add(project([kept(early, late)]), band)), band, [1000, 2000]);
  });

  it('所属変更で面に戻った上位領域も、自分自身と重ならない', () => {
    const after = committed(detachChild(early, late, band, child));
    for (const ring of shapesAt(after, Y(2000)).get('P')!) {
      expect(ringOverlapsOwnWorldTurn(continuous(ring))).toBe(false);
    }
    const [actual, expected] = areasAt(after, 2000, band, 'P', ['K', 'L']);
    expect(actual).toBeCloseTo(expected, 3);
  });

  it('削り直せず一周ずれた自分との重なりが残れば確定しない', () => {
    vi.spyOn(FollowedRingChecks.prototype, 'yearsOf').mockReturnValue([]);
    expect(detachChild(early, late, band, child).status).toBe(PROCESS_STATUS.Rejected);
  });
});

describe('角に追従して輪の向きや辺の交わり方が変わる年（B1070・B1071）', () => {
  const box = corners('x', '0/0,40/0,40/20,0/20');
  const hole = () => add(project([kept(
    corners('k', '10/4,20/4,20/14,10/14'), corners('k', '22/12,22/4,16/4,16/12'),
  )]), box);

  it('穴が裏返る年は、外周と逆向きの穴を作り直す', () => {
    const after = committed(hole());
    for (const year of [1000, 2000]) {
      const rings = shapesAt(after, Y(year)).get('X')!;
      expect(rings).toHaveLength(2);
      expect(planarRingSignedAreaX2(rings[0]!) * planarRingSignedAreaX2(rings[1]!)).toBeLessThan(0);
    }
    expectTrimmed(after, box, [1000, 2000]);
  });

  it('裏返った穴を戻せないときは確定しない', () => {
    vi.spyOn(FollowedRingChecks.prototype, 'yearsOf').mockReturnValue([]);
    expect(hole().status).toBe(PROCESS_STATUS.Rejected);
  });

  it.each([
    ['穴が外周を越える', '10/4,20/4,20/14,10/14', '10/4,20/4,20/24,10/24', 1],
    ['両側の飛び地が重なる', '15/0,25/0,25/20,15/20', '25/0,15/0,15/20,25/20', 2],
  ] as const)('%s年はその年の相手の形で削り直す', (_, early, late, count) => {
    const after = committed(add(project([kept(corners('k', early), corners('k', late))]), box));
    expect(shapesAt(after, Y(1000)).get('X')).toHaveLength(2);
    expect(shapesAt(after, Y(2000)).get('X')).toHaveLength(count);
    expectTrimmed(after, box, [1000, 2000]);
  });

  it('所属変更で面に戻った上位領域の両側がねじれる年を削り直す', () => {
    const after = committed(detachChild(
      corners('k', '15/0,25/0,25/20,15/20'), corners('k', '7.25/10,12.25/10,12.25/-10,7.25/-10'),
      box, corners('l', '1/16,3/16,3/18,1/18'),
    ));
    for (const ring of shapesAt(after, Y(2000)).get('P')!) expect(ringFlaws(ring).crossings).toBe(0);
    const [actual, expected] = areasAt(after, 2000, box, 'P', ['K', 'L']);
    expect(actual).toBeCloseTo(expected, 3);
  });

  it('別々の角が同じ経線に並んで外周がつぶれる年も削り直す（B1072）', () => {
    const after = committed(detachChild(
      corners('k', '30/0,45/0,45/20,30/20'), corners('k', '0/11,17/5,11/27,0/30'),
      box, corners('l', '1/16,3/16,3/18,1/18'),
    ));
    const [actual, expected] = areasAt(after, 2000, box, 'P', ['K', 'L']);
    expect(actual).toBeCloseTo(expected, 3);
  });
});

describe('追従した辺が 180 度以上になる年は、解決の前の形から削り直して確定する（B626）', () => {
  it.each([90, 99])('追加: 2000 年の辺が 180 度未満（角の移動先 %i 度）なら、角に追従する', (to) => {
    const after = committed(add(project([kept(K, oneCorner(to))]), X));
    expect(shapesAt(after, Y(2000)).get('X')![0]!.map((v) => [v.lon, v.lat])).toEqual([[-80, 0], [to, 0], [70, 10], [-80, 10]]);
    expect(issues(after)).toEqual([]);
  });

  // 100 度では、辺がちょうど 180 度になる。
  it.each([100, 105, 120, 140])('追加: K の角 1 つの移動先が %i 度', (to) => {
    expectTrimmed(committed(add(project([kept(K, oneCorner(to))]), X)), X, [1000, 2000]);
  });

  it.each([100, 105, 120, 140])('追加: K の角 2 つの移動先が %i 度', (to) => {
    expectTrimmed(committed(add(project([kept(K5, twoCorners(to))]), X)), X, [1000, 2000]);
  });

  it('追加: 2000 年に K が X から離れるなら、X は元の形に戻る', () => {
    const after = committed(add(project([kept(K, K.map(([id, lon, lat]) => [id, lon + 70, lat] as const))]), X));
    expect(shapesAt(after, Y(2000)).get('X')![0]!.map((v) => v.lon)).toEqual([-80, 80, 80, -80]);
  });

  // 削ってできた穴・切り欠きが、K と一緒に 180 度以上に広がる。K には途中の頂点があり、長い辺は無い。
  it.each([
    ['穴、幅 200 度', 100, 0], ['穴、ちょうど 180 度', 90, 0],
    ['切り欠き、幅 200 度', 100, -15], ['切り欠き、ちょうど 180 度', 90, -15], ['切り欠き、幅 220 度', 110, -15],
  ] as const)('追加: K が 2000 年に広がる（%s）', (_, half, dy) => {
    const wide: readonly Corner[] = [['x0', -120, 0], ['x1', 0, 0], ['x2', 120, 0], ['x3', 120, 40], ['x4', 0, 40], ['x5', -120, 40]];
    const at0: readonly Corner[] = [['k0', -20, 10 + dy], ['k1', 20, 10 + dy], ['k2', 20, 20 + dy], ['k3', -20, 20 + dy]];
    const at2000: readonly Corner[] = [
      ['k0', -half, 10 + dy], ['m0', 0, 10 + dy], ['k1', half, 10 + dy], ['k2', half, 20 + dy], ['m1', 0, 20 + dy], ['k3', -half, 20 + dy],
    ];
    expectTrimmed(committed(add(project([kept(at0, at2000)]), wide)), wide, [1000, 2000]);
  });

  // 追従した形が反対回りに読まれると、X の西の端だけの、長い辺の無い小さな土地が残る。
  it.each([
    ['K が日付変更線をまたぐ', X, corners('k', '70/0,90/0,90/10,70/10,70/5'), corners('k', '180/0,240/0,240/10,180/10,70/5')],
    ['K の北の辺が斜め', corners('x', '-80/0,90/0,90/20,-80/20'),
      corners('k', '80/0,100/0,100/25,80/25,80/7.5'), corners('k', '160/0,240/0,220/25,220/23,80/7.5')],
    ['X の幅が 320 度', corners('x', '-160/0,-90/0,0/0,90/0,160/0,160/20,90/20,0/20,-90/20,-160/20'),
      corners('k', '160/0,180/0,180/20,160/20'), corners('k', '270/0,180/0,180/20,190/20')],
  ] as const)('追加: 2000 年の X は、残した K の外の土地を全部持つ（%s）', (_, ring, at0, at2000) => {
    const after = committed(add(project([kept(at0, at2000)]), ring));
    expect(issues(after)).toEqual([]);
    for (const year of [1000, 2000]) {
      const [actual, expected] = areasAt(after, year, ring);
      expect(actual).toBeCloseTo(expected, 1);
    }
  });

  it('追加: 残す地物が 2 つあっても、X は 2000 年に存在し続ける', () => {
    const j = corners('j', '-120/-5,-75/-5,-75/15,-120/15');
    const root = project([kept(K5, corners('k', '180/0,240/0,240/10,180/10,70/5')), hist('J', [entry('J', 0, j)])]);
    const after = committed(add(root, X, (a, b) => (a === 'X' ? b : a)));
    expect(issues(after)).toEqual([]);
    for (const year of [1000, 2000]) {
      const [actual, expected] = areasAt(after, year, X, 'X', ['K', 'J']);
      expect(actual).toBeCloseTo(expected, 1);
    }
  });

  it('存続期間の編集: 元の形へ戻した年にも、隣との境の切り口を X と隣が共有する', () => {
    const x = corners('x', '-80/0,80/0,80/20,-80/20');
    const n: readonly Corner[] = [['x3', -80, 20], ['x2', 80, 20], ['n1', 80, 40], ['n0', -80, 40]];
    const root = project([
      hist('P', [{ year: 0, features: [aggOf('P')], vertices: [] }]),
      kept(corners('k', '60/0,90/0,90/25,60/25,60/12.5'), corners('k', '140/-2,160/2,160/23,160/25,60/12.5')),
      hist('X', [{ year: 0, end: 900, features: [leafOf('X', x.map((c) => c[0]), { parent: 'P' })], vertices: verts(x) }]),
      hist('N', [{ year: 0, features: [leafOf('N', n.map((c) => c[0]), { parent: 'P', directDomain: true })], vertices: verts(n) }]),
    ]);
    const after = committed(extend(root, null));
    const border = (id: string): string[] =>
      shapesAt(after, Y(2000)).get(id)![0]!.filter((v) => v.lat === 20).map((v) => v.id).sort();
    expect(border('N').length).toBeGreaterThan(2);
    expect(border('X')).toEqual(border('N'));
  });

  it.each([100, 140])('存続期間の編集: 前からある X の終了を外す（移動先 %i 度）', (to) => {
    const late = hist('K', [entry('K', 1000, K5), entry('K', 2000, twoCorners(to))]);
    expectTrimmed(committed(extend(project([late, hist('X', [entry('X', 0, X, 900)])]), null)), X, [1000, 2000]);
  });

  it.each([100, 140])('頂点の移動: 前からある X が 2500 年に自分の歴史の錨を持つ（移動先 %i 度）', (to) => {
    const narrow = X.map(([id, lon, lat]) => [id, lon === 80 ? 30 : lon, lat] as const);
    const after = committed(widen(project([kept(K, oneCorner(to)), hist('X', [entry('X', 0, narrow), entry('X', 2500, narrow)])]), X));
    expectTrimmed(after, X, [1000, 2000]);
  });

  it.each([100, 140])('所属変更: 下位領域が全部離れて面に戻った P を削る（移動先 %i 度）', (to) => {
    const l: readonly Corner[] = [['l0', -80, 0], ['l1', -70, 0], ['l2', -70, 5], ['l3', -80, 5]];
    const after = committed(detachChild(K5, twoCorners(to), X, l));
    expect(longEdges(after)).toEqual([]);
    expect(issues(after)).toEqual([]);
    for (const year of [1000, 2000]) {
      const [actual, expected] = areasAt(after, year, X, 'P');
      expect(actual).toBeCloseTo(expected - 50, 3);
    }
  });
});

describe('元の形へ戻せず長い辺が残る形は確定しない（B626）', () => {
  // 元の形へ戻せない年が残ったときの守り。画面の操作からそうなる形は作れていないので、戻す年を答える所を止めて試す。
  const withoutRetrim = (): void => { vi.spyOn(FollowedRingChecks.prototype, 'yearsOf').mockReturnValue([]); };

  it.each([
    ['角 1 つが 140 度へ', K, oneCorner(140)], ['角 2 つが 100 度へ', K5, twoCorners(100)],
    ['角 2 つが 105 度へ', K5, twoCorners(105)], ['角 2 つが 140 度へ', K5, twoCorners(140)],
  ] as const)('追加: 選び方の変更を案内する（%s）', (_, at0, at2000) => {
    withoutRetrim();
    const result = add(project([kept(at0, at2000)]), X);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toContain('経度の差が 180 度以上の辺ができるため、この選択では確定しませんでした（「Xの名」の2000年の形）');
  });

  it('存続期間の編集: 移動距離ではなく、存続期間を変更しなかったことを言う', () => {
    withoutRetrim();
    const late = hist('K', [entry('K', 1000, K5), entry('K', 2000, twoCorners(140))]);
    const result = extend(project([late, hist('X', [entry('X', 0, X, 900)])]), null);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toContain('経度の差が 180 度以上の辺ができるため、存続期間を変更しませんでした（「Xの名」の2000年の形）');
    expect(result.message).not.toContain('移動距離');
  });
});

/** 連続の経度の輪が、自分と交わらず、長い辺も無いか。 */
function isPlainRing(ring: readonly Corner[]): boolean {
  const points = ring.map(([, lon, lat]) => ({ lon, lat }));
  if (hasLongEdge(points, true)) return false;
  return Object.values(ringFlaws(points)).every((flaw) => (Array.isArray(flaw) ? flaw.length === 0 : !flaw));
}

/** 種から決まる乱数（0 以上 1 未満）。 */
function randomOf(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// X の北に、X と北の辺を共有する隣 N を置く。K の角が X と N の共有する角と同じ位置にあると、解決で N の角も K の角に
// 付け替わる（B642 の決まりで、K の角がより新しい年に離れていくときは付け替わらない）。
it('でたらめな形: 追加・終了の取り消し・頂点の移動のどれでも、削った面にも隣にも長い辺ができず、重なりも残らない', () => {
  const problems: string[] = [];
  let resolved = 0;
  let sharedWithNeighbour = 0;
  for (let seed = 0; seed < 400; seed += 1) {
    const random = randomOf(seed);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const way = pick(['add', 'extend', 'widen'] as const);
    const east = pick([60, 80]);
    const mid: readonly Corner[] = random() < 0.3 ? [['xm', 0, 20]] : [];
    const ringX = (e: number, prefix = ''): readonly Corner[] =>
      ([['x0', -80, 0], ['x1', e, 0], ['x2', e, 20], ...mid, ['x3', -80, 20]] as const).map(([id, lon, lat]) => [`${prefix}${id}`, lon, lat]);
    const ringN = (e: number): readonly Corner[] => [['x3', -80, 20], ...mid, ['x2', e, 20], ['n1', e, 40], ['n0', -80, 40]];
    const west = pick([40, 50]);
    const [south, north] = [pick([0, 0, -5, 5]), pick([10, 20, 20])];
    const ringK: readonly Corner[] = [
      ['k0', west, south], ['k1', east + 10, south], ['k2', east + 10, north],
      ...(random() < 0.5 ? [['kc', east, north] as const] : []), ['k3', west, north],
      ...(random() < 0.6 ? [['k4', west, (south + north) / 2] as const] : []),
    ];
    const moved = (ring: readonly Corner[]): readonly Corner[] => ring.map(([id, lon, lat]) =>
      random() < 0.4 ? [id, lon, lat] : [id, pick([90, 99, 100, 105, 120, 140, 160]), lat + pick([0, 0, 0, 2, -2])]);
    const later = moved(ringK);
    const from = way === 'widen' ? 30 : east;
    const ownYear = pick([null, 1500, 2000, 2500]);
    const root = project([
      hist('K', [entry('K', 0, ringK), entry('K', pick([1500, 2000]), later), ...(random() < 0.3 ? [entry('K', 2500, moved(later))] : [])]),
      ...(random() < 0.7 ? [hist('N', [entry('N', 0, ringN(from)), ...(ownYear === null ? [] : [entry('N', ownYear, ringN(from))])])] : []),
      ...(way === 'add' ? [] : [hist('X', [entry('X', 0, ringX(from), way === 'extend' ? 900 : undefined), ...(ownYear === null ? [] : [entry('X', ownYear, ringX(from))])])]),
    ]);
    if (issues(root).some((i) => !/overlap|spatial/.test(i))) continue;
    const choose = (a: string, b: string): string => (random() < 0.8 && [a, b].includes('K') ? 'K' : a === 'K' ? b : a);
    const result =
      way === 'add' ? add(root, ringX(east, 'z'), choose)
      : way === 'extend' ? extend(root, ownYear, choose)
      : widen(root, ringX(east), choose);
    if (result.status !== PROCESS_STATUS.Committed) {
      // 追従とは別の理由（長さ 0 の辺）の断りは、ここでは見ない。
      if (result.status !== PROCESS_STATUS.Rejected || result.message.includes('180 度以上')) problems.push(`${String(seed)} ${way} ${result.status}`);
      continue;
    }
    resolved += 1;
    if (YEARS.some((year) => (shapesAt(result.state, Y(year)).get('N') ?? []).flat().some((v) => v.id.startsWith('k')))) sharedWithNeighbour += 1;
    const known = new Set(issues(root));
    const found = [...longEdges(result.state), ...issues(result.state).filter((i) => !known.has(i))];
    if (found.length > 0) problems.push(`${String(seed)} ${way} ${found.join(' ')}`);
  }
  expect(problems).toEqual([]);
  expect(resolved).toBeGreaterThan(300);
  expect(sharedWithNeighbour).toBeGreaterThan(30);
});

// K の角は日付変更線も越えて動く。残す地物は 1 つか 2 つ。追従で長い辺ができて元の形へ戻した年の X は、もとの X から残した
// 地物を引いた土地の全部になる。長い辺ができない年の X は K の角に付いて動くので、面積は照合しない。
it('でたらめな形: 元の形へ戻した年の X の面積が、残した地物をすべて引いた土地と一致する', () => {
  const years = vi.spyOn(FollowedRingChecks.prototype, 'yearsOf');
  const problems: string[] = [];
  let checked = 0;
  let twoKept = 0;
  let crossing = 0;
  for (let seed = 0; seed < 1500; seed += 1) {
    const random = randomOf(seed + 5000);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const [westEnd, east] = [pick([-80, -120, -160]), pick([60, 80, 100, 140])];
    // 途中の頂点は、1 辺が 170 度以下になる数だけ置く。多いと、追従しても長い辺ができない。
    const parts = Math.ceil((east - westEnd) / 170);
    const mids = Array.from({ length: parts - 1 }, (_, i) => Math.round(westEnd + ((east - westEnd) * (i + 1)) / parts));
    const x: readonly Corner[] = [
      ['x0', westEnd, 0], ...mids.map((lon) => [`s${String(lon)}`, lon, 0] as const), ['x1', east, 0], ['x2', east, 20],
      ...mids.map((lon) => [`n${String(lon)}`, lon, 20] as const).reverse(), ['x3', westEnd, 20],
    ];
    const west = east - pick([10, 20, 30]);
    const [south, north] = [pick([0, -5]), pick([20, 25])];
    const base = ([
      ['k0', west, south], ['k1', east + 10, south], ['k2', east + 10, north], ['k3', west, north],
      ...(random() < 0.7 ? [['k4', west, 7.5] as const] : []),
    ] as const);
    const moved = (): Corner[] => base.map(([id, lon, lat]) =>
      random() < 0.4 ? [id, lon, lat] : [id, lon + pick([20, 40, 60, 80, 100, 120, 140, 160]), lat + pick([0, 0, 2, -2])]);
    let later = moved();
    for (let i = 0; i < 80 && !isPlainRing(later); i += 1) later = moved();
    const lons = later.map(([, lon]) => lon);
    if (!isPlainRing(later) || Math.max(...lons) - Math.min(...lons) >= 300) continue;
    const folded = (ring: readonly Corner[]): readonly Corner[] => ring.map(([id, lon, lat]) => [id, lon >= 180 ? lon - 360 : lon, lat]);
    const second = random() < 0.5 ? pick([westEnd - 10, westEnd + 20]) : null;
    const j: readonly Corner[] = second === null ? [] : [['j0', second, -5], ['j1', second + 30, -5], ['j2', second + 30, 15], ['j3', second, 15]];
    const root = project([kept(folded(base), folded(later)), ...(second === null ? [] : [hist('J', [entry('J', 0, j)])])]);
    if (issues(root).length > 0) continue;
    years.mockClear();
    const result = add(root, x.map(([id, lon, lat]) => [`z${id}`, lon, lat]), (a, b) => (a === 'X' ? b : a));
    if (result.status !== PROCESS_STATUS.Committed) {
      problems.push(`${String(seed)} ${result.status}`);
      continue;
    }
    if (!years.mock.results.some((r) => r.type === 'return' && r.value.length > 0)) continue;
    if (issues(result.state).length > 0) problems.push(`${String(seed)} ${issues(result.state).join(' ')}`);
    checked += 1;
    if (second !== null) twoKept += 1;
    if (Math.max(...lons) >= 180) crossing += 1;
    for (const year of [1000, 2000]) {
      const [actual, expected] = areasAt(result.state, year, x, 'X', second === null ? ['K'] : ['K', 'J']);
      if (Math.abs(actual - expected) > 0.05) problems.push(`${String(seed)} ${String(year)}年 ${actual.toFixed(2)} / ${expected.toFixed(2)}`);
    }
  }
  expect(problems).toEqual([]);
  expect(checked).toBeGreaterThan(120);
  expect(twoKept).toBeGreaterThan(40);
  expect(crossing).toBeGreaterThan(100);
});
