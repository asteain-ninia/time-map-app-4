// 確定の関門: 分割・穴あけでできた地物の、より新しい年の形に、経度の差が 180 度以上の辺を作らない（B658。技術方針 §6.8）。
// できた地物が使い回した元の頂点は、より新しい年に吸着先と一緒に動く。吸着先がその年に遠くにあると、分けた年には
// 正しい輪が、その年だけ世界を一周する形になる。地物の追加と同じ検査（`long-edge-gate.test.tsx` の最後の組）。
//
//   npx vitest run src/ui/long-edge-gate.carve.test.tsx

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, type EditProposal, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { drillRegion, DRILL_STATUS, toEditProposal as toDrillEditProposal } from '../domain/drill/index';
import { FEATURE_KIND } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createVertexReuseCheck } from '../domain/vertex-reuse';
import { applyToEnd, type ApplyingBinding } from '../test-support/apply-to-end';
import { createLiveDrillBinding, createLiveKnifeBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createEditRig, shapesAt } from './fixtures-edit-rig';
import { F, Y, calendar, hist, issues, leafOf, project, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { TOOL_ID } from './shell/tools';

const LONG = '経度の差が 180 度以上の辺ができる';
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
type At = readonly [lon: number, lat: number];

/** 確定の結果。重なりの解決で止まったら、新しくできた地物を残して最後まで進める。 */
interface Outcome {
  /** 最初の確定の結果（重なりの解決で止まる前）。 */
  readonly first: ProcessResult<DomainRoot>;
  readonly final: ProcessResult<DomainRoot>;
}

function settle<S>(
  binding: ApplyingBinding<EditProposal<S>> & { startProcess: (p: EditProposal<S>) => ProcessResult<DomainRoot> },
  proposal: EditProposal<S>,
  born: readonly FeatureId[],
): Outcome {
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) return { first, final: first };
  const final = applyToEnd(binding, proposal)(
    first.conflicts.map((c) => {
      const aBorn = born.includes(c.a.featureId);
      return {
        conflictId: c.id,
        priorityFeatureId: aBorn ? c.a.featureId : c.b.featureId,
        adjustFeatureId: aBorn ? c.b.featureId : c.a.featureId,
      };
    }),
  );
  return { first, final };
}

function accessOf(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    nextFeatureId: () => asFeatureId(`new-f-${String((n += 1))}`),
  };
}

/**
 * 画面の［分割］と同じ材料で、`year` 年に `owner` を分断線 `line` で分ける。座標 `bornHolds` を角に持つ片が
 * 新しくできた地物（名前は「新しい片」）になり、もう一方が `owner` のまま続く。
 */
function split(root: DomainRoot, owner: string, year: number, line: readonly At[], bornHolds: At): Outcome {
  const access = accessOf(root);
  const t = Y(year);
  const target = featuresAt(root, t).find((f) => f.id === F(owner));
  if (target === undefined || target.kind !== FEATURE_KIND.Leaf) throw new Error(`${owner} が居ない`);
  const store = verticesAt(root, t);
  const result = executeSplit(target, store, createOpenKnifeLine(line.map(([lon, lat]) => createCoordinate(lon, lat))));
  if (result?.pieces === undefined) throw new Error('分けられない線');
  const holds = (piece: (typeof result.pieces)[number]): boolean =>
    piece.area.flat(2).some((q) => q.lon === bornHolds[0] && q.lat === bornHolds[1]);
  const proposal = assembleSplitProposal({
    target,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(result.pieces.findIndex((p) => !holds(p))),
    nonInherited: { attributes: createBasicAttributes('新しい片', 0, 9999), color: COLOR },
    ids: access,
    reusable: createVertexReuseCheck(root.histories, t, calendar, root.snapMarks),
  });
  return settle(createLiveKnifeBinding(access), toEditProposal(proposal, t), proposal.newFeatures.map((f) => f.id));
}

/** 画面の［穴あけ］と同じ材料で、`year` 年に `owner` の範囲 `region` を新しい地物（名前は「新しい地物」）にする。 */
function drill(root: DomainRoot, owner: string, year: number, region: readonly At[]): Outcome {
  const access = accessOf(root);
  const t = Y(year);
  const target = featuresAt(root, t).find((f) => f.id === F(owner));
  if (target === undefined) throw new Error(`${owner} が居ない`);
  const drilled = drillRegion({
    target,
    store: verticesAt(root, t),
    region: region.map(([lon, lat]) => createCoordinate(lon, lat)),
    editBaseTime: t,
    newProperties: { attributes: createBasicAttributes('新しい地物', 0, 9999), color: COLOR },
    ids: access,
    reusable: createVertexReuseCheck(root.histories, t, calendar, root.snapMarks),
  });
  if (drilled.status !== DRILL_STATUS.Drilled) throw new Error(`穴をあけられない: ${drilled.message}`);
  return settle(createLiveDrillBinding(access), toDrillEditProposal(drilled.proposal, t), [drilled.newFeatureId]);
}

/** `year` 年の地物（名前で引く）の輪を「(経度,緯度) …」で。 */
function ringOfNamed(root: DomainRoot, year: number, name: string): string {
  const feature = featuresAt(root, Y(year)).find((f) => f.attributes.name === name);
  if (feature === undefined) return '';
  return (shapesAt(root, Y(year)).get(String(feature.id)) ?? [])
    .map((r) => r.map((v) => `(${String(v.lon)},${String(v.lat)})`).join(' '))
    .join(' | ');
}

/**
 * 三角形 A（a0・a1・a2）の角 a1 を、100 年に B の角 b0 へ吸着してある記録。B は 500 年から経度 `b0Later` 度の辺りに
 * あるので、A の 100 年からの角 b0 は、500 年から B と一緒にそこへ動く（A の 500 年の辺は 180 度未満）。50 年の A は
 * まだ a1 を持つ。
 */
function snappedTriangle(b0Later: number): DomainRoot {
  const a = [['a0', 0, 0], ['a1', 20, 0], ['a2', 9, 20]] as const;
  const b0 = [['b0', 25, 0], ['b1', 30, -30], ['b2', 40, -30]] as const;
  const b5 = [['b0', b0Later, 0], ['b1', b0Later - 5, -30], ['b2', b0Later + 5, -30]] as const;
  const rig = createEditRig(
    [
      hist('A', [{ year: 0, features: [leafOf('A', a.map((x) => x[0]))], vertices: verts(a) }]),
      hist('B', [
        { year: 0, features: [leafOf('B', b0.map((x) => x[0]))], vertices: verts(b0) },
        { year: 500, features: [leafOf('B', b5.map((x) => x[0]))], vertices: verts(b5) },
      ]),
    ],
    { zoom: 6 },
  );
  rig.use(Y(100), TOOL_ID.EditVertex, 'A');
  if (rig.drag([20, 0], [24.8, 0.1]) !== 'committed') throw new Error('吸着が確定しない');
  return rig.root;
}

/** 50 年の A から角 a1 を切り取る分断線。辺 a0-a1 を (5,0) で、辺 a1-a2 を (14.5,10) で切る。 */
const CORNER_CUT: readonly At[] = [[-4.5, -10], [24, 20]];
/** 同じ三角形（(5,0)・a1・(14.5,10)）を穴あけの範囲にしたもの。 */
const CORNER_REGION: readonly At[] = [[5, 0], [20, 0], [14.5, 10]];

describe('分割でできた地物が使い回した頂点が、より新しい年に吸着先と一緒に遠くへ動く形は確定しない（B658）', () => {
  it('500 年の辺が 184.5 度になる片は確定せず、その年を表示する。重なりの解決の画面も表示しない', () => {
    // 新しい片は (5,0)・a1・(14.5,10)。a1 は 500 年に西経 170 度へ動くので、(14.5,10) までが 184.5 度になる。
    const root = snappedTriangle(-170);
    const { first } = split(root, 'A', 50, CORNER_CUT, [20, 0]);
    expect(first.status).toBe(PROCESS_STATUS.Rejected);
    if (first.status !== PROCESS_STATUS.Rejected) return;
    expect(first.message).toContain(LONG);
    expect(first.message).toContain('この形を確定しませんでした');
    expect(first.message).toContain('「新しい片」の500年の形');
  });

  it('500 年の辺が 177.5 度までの片は確定し、片は 500 年に吸着先と一緒に動く', () => {
    const root = snappedTriangle(-163);
    const { final } = split(root, 'A', 50, CORNER_CUT, [20, 0]);
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    if (final.status !== PROCESS_STATUS.Committed) return;
    expect(ringOfNamed(final.state, 500, '新しい片')).toContain('(-163,0)');
    expect(issues(final.state)).toEqual([]);
  });

  it('a1 を持たない側が新しい片になる分割は、a1 が遠くへ動いても確定する', () => {
    const root = snappedTriangle(-170);
    const { final } = split(root, 'A', 50, CORNER_CUT, [0, 0]);
    expect(final.status).toBe(PROCESS_STATUS.Committed);
  });
});

describe('穴あけでできた地物が使い回した頂点が、より新しい年に吸着先と一緒に遠くへ動く形は確定しない（B658）', () => {
  it('500 年の辺が 184.5 度になる地物は確定せず、その年を表示する', () => {
    const root = snappedTriangle(-170);
    const { first } = drill(root, 'A', 50, CORNER_REGION);
    expect(first.status).toBe(PROCESS_STATUS.Rejected);
    if (first.status !== PROCESS_STATUS.Rejected) return;
    expect(first.message).toContain(LONG);
    expect(first.message).toContain('この形を確定しませんでした');
    expect(first.message).toContain('「新しい地物」の500年の形');
  });

  it('500 年の辺が 177.5 度までの地物は確定し、500 年に吸着先と一緒に動く', () => {
    const root = snappedTriangle(-163);
    const { final } = drill(root, 'A', 50, CORNER_REGION);
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    if (final.status !== PROCESS_STATUS.Committed) return;
    expect(ringOfNamed(final.state, 500, '新しい地物')).toContain('(-163,0)');
    expect(issues(final.state)).toEqual([]);
  });
});

describe('もとからちょうど 180 度の辺を持つ隣の面情報があっても、その辺を変えない分割・穴あけは確定する（B658）', () => {
  // N の辺 b1-b2 は、西経 10 度から東経 170 度までのちょうど 180 度。A は N と辺 s0-b1 を共有する。
  const N_RING = [['s0', 0, 0], ['b1', -10, -30], ['b2', 170, -30], ['b3', 100, 10], ['s1', 0, 10]] as const;
  const A_RING = [['s0', 0, 0], ['q', -40, -10], ['b1', -10, -30]] as const;
  /** `laterN` が真なら、N は 500 年にも同じ形の歴史の錨を持つ（b1 は新しくできた地物が使い回せない頂点になる）。 */
  const neighbours = (laterN: boolean): FeatureHistory[] => [
    hist('A', [{ year: 0, features: [leafOf('A', A_RING.map((x) => x[0]))], vertices: verts(A_RING) }]),
    hist('N', [
      { year: 0, features: [leafOf('N', N_RING.map((x) => x[0]))], vertices: verts(N_RING) },
      ...(laterN ? [{ year: 500, features: [leafOf('N', N_RING.map((x) => x[0]))], vertices: verts(N_RING) }] : []),
    ]),
  ];
  /** 緯度 -15 度の分断線。共有の辺 s0-b1 を (-5,-15) で切る。南の片が角 b1 を持つ。 */
  const ACROSS: readonly At[] = [[-60, -15], [20, -15]];

  it.each([
    ['共有の辺に切り口が入るだけ', false],
    ['共有の辺に切り口が入り、ちょうど 180 度の辺の端の頂点の番号も変わる', true],
  ])('分割: %s', (_name, laterN) => {
    const root = project(neighbours(laterN));
    const { final } = split(root, 'A', 100, ACROSS, [-10, -30]);
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    if (final.status !== PROCESS_STATUS.Committed) return;
    // N の形は変わらず、共有の辺に切り口が入る。
    expect(ringOfNamed(final.state, 100, 'Nの名')).toBe('(0,0) (-5,-15) (-10,-30) (170,-30) (100,10) (0,10)');
    expect(issues(final.state)).toEqual([]);
  });

  it.each([
    ['共有の辺に範囲の角が乗るだけ', false],
    ['共有の辺に範囲の角が乗り、ちょうど 180 度の辺の端の頂点の番号も変わる', true],
  ])('穴あけ: %s', (_name, laterN) => {
    const root = project(neighbours(laterN));
    const { final } = drill(root, 'A', 100, [[-5, -15], [-10, -30], [-25, -20]]);
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    if (final.status !== PROCESS_STATUS.Committed) return;
    expect(ringOfNamed(final.state, 100, 'Nの名')).toBe('(0,0) (-5,-15) (-10,-30) (170,-30) (100,10) (0,10)');
    expect(issues(final.state)).toEqual([]);
  });
});
