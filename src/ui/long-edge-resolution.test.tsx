// 重なりの解決で削った面情報は、残した地物の頂点のより新しい年の移動に追従する。追従した形に経度の差が 180 度以上の辺が
// できる年は、解決の前の形へ戻して削り直す（B626。技術方針 §6.8）。
//
// 頂点は全部、経度 -120〜160 度に置く。日付変更線をまたぐ正しい辺は無いので、保存した経度の差が 180 度以上の辺は、反対回りに
// 読まれる辺である。

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parentNone } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import type { AddSnapshot } from '../domain/add/index';
import { PROCESS_STATUS, createEditProposal, type ProcessResult, type Resolution } from '../domain/consistency/index';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { planarRingSignedAreaX2 } from '../domain/geo/planar-area';
import { BOOLEAN_OP_STATUS, difference } from '../domain/geometry/boolean-ops';
import { createIdGeneratorState } from '../domain/id-generator';
import { asAnchorId, asRingId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/index';
import { applyToEnd, type ApplyingBinding } from '../test-support/apply-to-end';
import { createLiveAddBinding, createLiveAffiliationBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { shapesAt } from './fixtures-edit-rig';
import { F, Y, hist, issues, leafOf, project, verts } from './fixtures-vanish-shape';
import { FollowedLongEdges } from './followed-long-edges';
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

const area = (rings: ReadonlyArray<ReadonlyArray<{ readonly lon: number; readonly lat: number }>>): number =>
  rings.reduce((sum, ring, i) => sum + (i === 0 ? 1 : -1) * Math.abs(planarRingSignedAreaX2(ring)) / 2, 0);

/** その年の X の面積と、もとの形 `ring` から K のその年の形を引いた面積（度の平方）。X は外周 1 本と穴だけ。 */
function areasAt(root: DomainRoot, year: number, ring: readonly Corner[], id = 'X'): readonly [actual: number, expected: number] {
  const shapes = shapesAt(root, Y(year));
  const points = (list: ReadonlyArray<{ readonly lon: number; readonly lat: number }>) => [[list.map(({ lon, lat }) => ({ lon, lat }))]];
  const cut = difference(points(ring.map(([, lon, lat]) => ({ lon, lat }))), points(shapes.get('K')![0]!));
  if (cut.status !== BOOLEAN_OP_STATUS.Ok) throw new Error('差を計算できない');
  return [area(shapes.get(id)!), cut.result.reduce((sum, polygon) => sum + area(polygon), 0)];
}

function expectTrimmed(root: DomainRoot, ring: readonly Corner[], years: readonly number[], id = 'X'): void {
  expect(longEdges(root)).toEqual([]);
  expect(issues(root)).toEqual([]);
  for (const year of years) {
    const [actual, expected] = areasAt(root, year, ring, id);
    expect(actual).toBeCloseTo(expected, 3);
  }
}

const X: readonly Corner[] = [['x0', -80, 0], ['x1', 80, 0], ['x2', 80, 10], ['x3', -80, 10]];
const K: readonly Corner[] = [['k0', 70, 0], ['k1', 90, 0], ['k2', 90, 10], ['k3', 70, 10]];
/** K の南西の角だけが東へ移る。北西の角が残るので、2000 年にも X と重なる。 */
const oneCorner = (to: number): readonly Corner[] => [['k0', to, 0], ['k1', to + 10, 0], ['k2', to + 10, 10], ['k3', 70, 10]];
/** K の西側の 2 つの角が東へ移り、間の頂点 k4 が残る。X の両側の辺が長くなる。 */
const twoCorners = (to: number): readonly Corner[] => [['k0', to, 0], ['k1', to + 10, 0], ['k2', to + 10, 10], ['k3', to, 10], ['k4', 70, 5]];
const K5: readonly Corner[] = [...K, ['k4', 70, 5]];
const kept = (at0: readonly Corner[], at2000: readonly Corner[]): FeatureHistory => hist('K', [entry('K', 0, at0), entry('K', 2000, at2000)]);

afterEach(() => vi.restoreAllMocks());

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
    const root = project([
      kept(K5, twoCorners(to)),
      hist('P', [entry('P', 1000, X)]),
      hist('L', [{ year: 1000, features: [leafOf('L', l.map((c) => c[0]), { parent: 'P' })], vertices: verts(l) }]),
    ]);
    const built = buildAffiliationProposalForTargets(featuresAt(root, Y(1000)), [F('L')], parentNone, {
      idState: createIdGeneratorState(0, 0), now: () => 1, vertexStore: verticesAt(root, Y(1000)),
    });
    if (built.status !== 'proposal') throw new Error(built.status);
    const binding = createLiveAffiliationBinding(accessTo(root));
    const proposal = toAffiliationEditProposal(built.proposal, Y(1000));
    const after = committed(resolve(binding, proposal, binding.startProcess(proposal), (a, b) => ([a, b].includes('K') ? 'K' : 'L')));
    expect(longEdges(after)).toEqual([]);
    expect(issues(after)).toEqual([]);
    for (const year of [1000, 2000]) {
      const [actual, expected] = areasAt(after, year, X, 'P');
      expect(actual).toBeCloseTo(expected - 50, 3);
    }
  });
});

describe('削り直しても長い辺が残る形は確定しない（B626）', () => {
  // 削り直しで直らない形は見つかっていないので、「まだ残っている」と答える所を止めて、確定の関門だけを通す。
  const withoutRetrim = (): void => { vi.spyOn(FollowedLongEdges.prototype, 'remainsAt').mockReturnValue(false); };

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
