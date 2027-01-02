// B682: 重なりの解決・分割・穴あけは、削った（分けた・穴をあけた）地物の輪に、元の輪の id を残す
// （決まりは `domain/promotion/ring-identity.ts` の頭の注記）。頂点の削除は、より新しい年の歴史の錨の同じ id の輪に
// 反映するので（技術方針 §6.22）、id を付け直すと、操作の順で地図が変わる。
//
// 画面と同じ確定の束ね（`startProcess` と、重なりの解決の［適用］）を通す。
//
//   npx vitest run src/ui/consistency-binding.kept-rings.test.tsx
import { describe, expect, it, vi } from 'vitest';

import { createAnchorSnapshot, type AnchorSnapshot } from '../domain/anchor';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { rng } from '../domain/deletion/fixtures';
import { toEditProposal as toDrillEditProposal } from '../domain/drill/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { createLeafFeature, isDirectDomainLeaf, withAttributes, withLeafShape, type LeafFeature } from '../domain/feature';
import { intersection, isMultiPolygonEmpty, isOk, type GeoMultiPolygon } from '../domain/geometry/index';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { REPAIR_OPTION, checkConsistency } from '../domain/persistence/index';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { prepareSplit } from '../domain/knife/split-geometry';
import * as land from '../domain/promotion/land';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { applyToEnd, type ApplyingBinding } from '../test-support/apply-to-end';
import {
  createLiveAddBinding,
  createLiveDrillBinding,
  createLiveKnifeBinding,
  createLiveShapeEditBinding,
  createVertexDeleteBinding,
} from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { VanishApp, Y, aggOf, calendar, hist, issues, leafOf, preSave, project, reopen, verts } from './fixtures-vanish-shape';
import { existingFeaturesAt, featuresAt, verticesAt } from './live-lookup';
import { EMPTY_REPAIR_CHOICES, REPAIR_OUTCOME, applyChosenRepairs, buildRepairRows, setRepairChoice } from './file-ops/repair-flow';
import { ANCHOR_INTERVAL_OP } from './property/contracts';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { buildVertexDeletePlan } from './vertex-delete';
import { drillOnScreen, splitOnScreen } from '../test-support/screen-proposals';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const ATTRIBUTES = createBasicAttributes('名', 0, 9999);
type Corner = readonly [lon: number, lat: number];
type Named = readonly [id: string, lon: number, lat: number];
type Box = readonly [west: number, south: number, east: number, north: number];
const cornersOf = ([w, s, e, n]: Box): Corner[] => [[w, s], [e, s], [e, n], [w, n]];

/** 本土 (0,0)-(40,40)・その穴 (5,5)-(15,15)・飛び地 (50,0)-(60,10)。頂点の id は m・h・e と角の番号。 */
const BODIES: Vertex[] = verts([
  ['m0', 0, 0], ['m1', 40, 0], ['m2', 40, 40], ['m3', 0, 40],
  ['h0', 5, 5], ['h1', 5, 15], ['h2', 15, 15], ['h3', 15, 5],
  ['e0', 50, 0], ['e1', 60, 0], ['e2', 60, 10], ['e3', 50, 10],
]);
const four = (prefix: string) => [0, 1, 2, 3].map((i) => asVertexId(`${prefix}${String(i)}`));
const A: LeafFeature = createLeafFeature(asFeatureId('A'), ATTRIBUTES, COLOR, createShape([
  createTerritoryRing(asRingId('r-main'), four('m')),
  createHoleRing(asRingId('r-hole'), four('h'), asRingId('r-main')),
  createTerritoryRing(asRingId('r-exclave'), four('e')),
]));
const world = (): DomainRoot => project([hist('A', [{ year: 1000, features: [A], vertices: BODIES }])]);

/**
 * 画面の動作のシミュレーション: 確定済みのルートを 1 つ持ち、番号を通しで振る。重なりの解決を求められたら、後から
 * 描いた地物や新しくできた地物を残す。
 */
class Session {
  root: DomainRoot;
  private n = 0;
  private readonly access = {
    getRoot: () => this.root,
    nextVertexId: () => asVertexId(`nv${String((this.n += 1))}`),
    nextRingId: () => asRingId(`nr${String((this.n += 1))}`),
  };
  constructor(root: DomainRoot = world()) {
    this.root = root;
  }
  private commit<P>(
    binding: { startProcess: (p: P) => ProcessResult<DomainRoot> } & ApplyingBinding<P>,
    proposal: P,
  ): this {
    let result = binding.startProcess(proposal);
    if (result.status === PROCESS_STATUS.ConflictsPending) {
      result = applyToEnd(binding, proposal)(result.conflicts.map(({ id, a, b }) => {
        const [trimmed, kept] = this.isLandOfA(a.featureId) ? [a, b] : [b, a];
        return { conflictId: id, priorityFeatureId: kept.featureId, adjustFeatureId: trimmed.featureId };
      }));
    }
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${JSON.stringify(result).slice(0, 300)}`);
    this.root = result.state;
    return this;
  }
  /** A か、A の直轄領か（どの年かによらない）。 */
  private isLandOfA(id: FeatureId): boolean {
    return id === A.id || this.root.histories.some((h) => h.featureId === id && h.series.entries.some((e) =>
      e.anchor.snapshot.features.some((f) => f.id === id && isDirectDomainLeaf(f) && f.parentId === A.id)));
  }
  /** その年の A。A が集約地物の年は、A の直轄領。 */
  leafAt(year: number): LeafFeature | undefined {
    const features = featuresAt(this.root, Y(year));
    const f = features.find((x) => x.id === A.id && x.kind === 'leaf') ??
      features.find((x) => isDirectDomainLeaf(x) && x.parentId === A.id);
    return f?.kind === 'leaf' ? f : undefined;
  }
  /** 面情報 `id` を `year` 年に描き、A と重なれば A を削る。 */
  add(id: string, year: number, corners: readonly Corner[], parent?: string): this {
    const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`${id}${String(i)}`), { lon, lat }));
    const feature = createLeafFeature(asFeatureId(id), ATTRIBUTES, COLOR, createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
      parent === undefined ? {} : { parentId: asFeatureId(parent) });
    return this.commit(createLiveAddBinding(this.access), createEditProposal(feature.id, Y(year), {
      feature, vertices, sharedCandidateIds: new Map<never, never>(),
    }));
  }
  /** 「移動」で、面情報 `id` の頂点を全部動かす。A と重なれば A を削る。 */
  move(id: string, year: number, vertices: readonly Vertex[]): this {
    const feature = featuresAt(this.root, Y(year)).find((x) => x.id === asFeatureId(id))!;
    return this.commit(createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.VertexMove),
      createEditProposal(feature.id, Y(year), buildSnapshot({ feature, vertices })));
  }
  /** 形の編集で、A の `year` 年の形を `feature` にする。 */
  reshape(year: number, feature: LeafFeature, vertices: readonly Vertex[]): this {
    return this.commit(createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.VertexMove),
      createEditProposal(feature.id, Y(year), buildSnapshot({ feature, vertices })));
  }
  /** 存続期間の欄で、`from` 年に追加した面情報 `id` の開始年を変更する。 */
  changeStart(id: string, from: number, to: number): this {
    const started = createLiveIntervalBinding(this.access).start({
      featureId: asFeatureId(id), anchorId: this.root.histories.find((h) => h.featureId === asFeatureId(id))!.series.entries.find((e) => e.start.year === from)!.anchor.id, op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(to),
    });
    if (!started.ok || started.result.status !== PROCESS_STATUS.Committed) throw new Error(`開始年を変更できない: ${JSON.stringify(started).slice(0, 300)}`);
    this.root = started.result.state;
    return this;
  }
  /** 「頂点」のツールで、{@link leafAt} の頂点をまとめて削除する。 */
  remove(year: number, ids: readonly string[]): this {
    const plan = buildVertexDeletePlan(
      { getRoot: () => this.root, getTime: () => Y(year) },
      { ownerFeatureId: this.leafAt(year)!.id, vertexIds: new Set(ids.map(asVertexId)) },
    );
    if (plan === null || plan.kind === 'refused') throw new Error(`削除できない: ${JSON.stringify(plan)}`);
    return this.commit(createVertexDeleteBinding(this.access), createEditProposal(plan.featureId, Y(year), plan.snapshot));
  }
  private shapeIds() {
    return { nextFeatureId: () => asFeatureId(`made${String((this.n += 1))}`), nextVertexId: this.access.nextVertexId, nextRingId: this.access.nextRingId };
  }
  /** A を南北の線（経度 `lon`）で分け、東か西の片を A のまま続ける。 */
  split(year: number, lon: number, keep: 'east' | 'west'): this {
    const store = verticesAt(this.root, Y(year));
    const target = this.leafAt(year)!;
    const result = prepareSplit(target, store, createOpenKnifeLine([{ lon, lat: -5 }, { lon, lat: 45 }])).result;
    if (result === undefined) throw new Error('分けられない線');
    // 飛び地は続く側に付くので、本土（経度 40 まで）の片で選ぶ。
    const inherit = result.pieces!.findIndex(({ area }) => area.flat(2).some((c) => (keep === 'east' ? c.lon > lon && c.lon <= 40 : c.lon < lon)));
    return this.commit(createLiveKnifeBinding(this.access), toEditProposal(splitOnScreen(this.root, Y(year), {
      target, store: store.byId, result, choice: createInheritanceChoiceAt(inherit),
      nonInherited: { attributes: ATTRIBUTES, color: COLOR }, ids: this.shapeIds(),
    }), Y(year)));
  }
  drill(year: number, region: readonly Corner[]): this {
    const drilled = drillOnScreen(this.root, {
      target: this.leafAt(year)!, store: verticesAt(this.root, Y(year)), region: region.map(([lon, lat]) => ({ lon, lat })),
      editBaseTime: Y(year), newProperties: { attributes: ATTRIBUTES, color: COLOR }, ids: this.shapeIds(),
    });
    if (drilled.status !== 'drilled') throw new Error(`穴あけできない: ${drilled.message}`);
    return this.commit(createLiveDrillBinding(this.access), toDrillEditProposal(drilled.proposal, drilled.anchorTime));
  }
  /**
   * その年の A の輪（種類と座標。輪の並び・始まりの頂点・回る向きによらない）。存在しなければ空。`bends` なら、
   * まっすぐな辺の途中の頂点を入れない。
   */
  rings(year: number, bends = false): string[] {
    const store = verticesAt(this.root, Y(year));
    return (this.leafAt(year)?.shape.rings ?? []).map((ring) => {
      const at = ring.vertexIds.map((id) => getVertex(store, id)!.coordinate);
      const points = at.filter((q, i) => {
        const [p, r] = [at.at(i - 1)!, at[(i + 1) % at.length]!];
        return !bends || (q.lon - p.lon) * (r.lat - q.lat) !== (q.lat - p.lat) * (r.lon - q.lon);
      }).map(({ lon, lat }) => `${String(lon)},${String(lat)}`);
      const turns = [points, [...points].reverse()].flatMap((list) => list.map((_, i) => [...list.slice(i), ...list.slice(0, i)].join(' ')));
      return `${ring.kind} ${turns.sort()[0]!}`;
    }).sort();
  }
  ringIds(year: number): string[] {
    return (this.leafAt(year)?.shape.rings ?? []).map((r) => String(r.id)).sort();
  }
}
const YEARS = [1000, 1150, 1200, 1299, 1300, 1500, 2000];
const mapOf = (s: Session, bends = false): string[] => YEARS.map((year) => `${String(year)}: ${s.rings(year, bends).join(' / ')}`);
const expectSound = (s: Session): void => {
  expect(issues(s.root)).toEqual([]);
  expect(issues(reopen(s.root))).toEqual([]);
};

/** 1500 年から、州と直轄領は無く、国はまた 1 枚の面。形は `sheet`（渡さなければ 1000 年と同じ形）。 */
const backToSheet = (s: Session, sheet?: AnchorSnapshot): Session => {
  const own = s.root.histories.find((h) => h.featureId === A.id)!.series.entries;
  const { anchor } = own[0]!;
  s.root = project([
    ...s.root.histories.filter((h) => h.featureId !== A.id).map((h) => ({
      featureId: h.featureId, series: { entries: h.series.entries.map((e, i, all) => (i === all.length - 1 ? { ...e, end: Y(1500) } : e)) },
    })),
    { featureId: A.id, series: { entries: [...own, { ...own[0]!, anchor: { ...anchor, id: asAnchorId('A-1500'), snapshot: sheet ?? anchor.snapshot }, start: Y(1500) }] } },
  ]);
  return s;
};

const MAIN_CORNER: Box = [30, 30, 45, 45];
const EXCLAVE_CORNER: Box = [57, 7, 65, 15];
const EXCLAVE = 'e0 e1 e2 e3'.split(' ');

describe('重なりの解決で削られた年にも、頂点の削除を反映する（B682）', () => {
  for (const [trimmed, box] of [['本土が削られ、飛び地は変わらない', MAIN_CORNER], ['飛び地が削られる', EXCLAVE_CORNER]] as const) {
    for (const [what, ids, count] of [
      ['飛び地の頂点を 1 つ削除する（B654）', ['e0'], 3],
      ['飛び地の頂点をまとめて削除して、飛び地をなくす（B670）', EXCLAVE, 2],
      ['穴の頂点を 1 つ削除する', ['h2'], 3],
      ['穴の頂点をまとめて削除して、穴をなくす', ['h0', 'h1', 'h2', 'h3'], 2],
    ] as const) {
      // 輪ごとなくす削除を反映するのは、写しのまま残っている輪だけ。削られた飛び地は次の検査で
      // 確認する。
      if (box === EXCLAVE_CORNER && ids === EXCLAVE) continue;
      it(`${trimmed}: ${what}。1300 年の追加と 1150 年の削除の、どちらが先でも同じ地図になる`, () => {
        const trimFirst = new Session().add('B', 1300, cornersOf(box)).remove(1150, ids);
        const deleteFirst = new Session().remove(1150, ids).add('B', 1300, cornersOf(box));
        expect(trimFirst.rings(1150)).toHaveLength(count);
        expect(trimFirst.rings(1300)).toHaveLength(count);
        expect(mapOf(trimFirst)).toEqual(mapOf(deleteFirst));
        expectSound(trimFirst);
      });
    }
  }

  it('飛び地そのものが削られた年では、飛び地をなくす削除をしても、削られた形の飛び地が残る', () => {
    const s = new Session().add('B', 1300, cornersOf(EXCLAVE_CORNER));
    const later = s.rings(1300);
    s.remove(1150, EXCLAVE);
    expect(s.rings(1150)).toHaveLength(2);
    expect(s.rings(1300)).toEqual(later);
    expectSound(s);
  });

  it('同じ地物を続けて 2 回削っても、輪の id は残る', () => {
    const s = new Session().add('B', 1300, cornersOf(MAIN_CORNER)).add('C', 1300, cornersOf(EXCLAVE_CORNER));
    expect(s.ringIds(1300)).toEqual(['r-exclave', 'r-hole', 'r-main']);
  });

  it('残った角が全部、残す地物の同じ位置の頂点に置き換わっても、輪の id は残る', () => {
    // B は飛び地の北半分を覆い、残る南の辺の両端と同じ位置に自分の角を持つ。
    const s = new Session().add('B', 1300, [[50, 0], [50, 5], [60, 5], [60, 0], [65, 0], [65, 15], [45, 15], [45, 0]]);
    expect(s.rings(1300)).toContain('territory 50,0 50,5 60,5 60,0');
    expect(s.leafAt(1300)!.shape.rings.flatMap((r) => r.vertexIds).filter((id) => EXCLAVE.includes(String(id)))).toEqual([]);
    expect(s.ringIds(1300)).toEqual(['r-exclave', 'r-hole', 'r-main']);
  });

  it('穴が外とつながって外周の一部になると、外周が元の id を持ち、穴の id は無くなる', () => {
    const s = new Session().add('B', 1300, cornersOf([-5, 8, 10, 12]));
    expect(s.ringIds(1300)).toEqual(['r-exclave', 'r-main']);
  });
});

describe('分割・穴あけで続く側の地物にも、輪の id を残す（B682）', () => {
  /** 本土を東西に分け、輪 `ring` を持つ片（穴は西、飛び地は東）を A のまま続ける。 */
  const split = (s: Session, ring: 'h' | 'e'): Session => s.split(1300, 30, ring === 'h' ? 'west' : 'east');
  const drill = (s: Session): Session => s.drill(1300, cornersOf([20, 20, 30, 30]));
  for (const [name, op] of [['分割', split], ['穴あけ', drill]] as const) {
    for (const [what, ring, ids] of [
      ['飛び地の頂点を 1 つ', 'e', ['e0']],
      ['飛び地をまるごと', 'e', EXCLAVE],
      ['穴の頂点を 1 つ', 'h', ['h2']],
      ['穴をまるごと', 'h', ['h0', 'h1', 'h2', 'h3']],
    ] as const) {
      it(`${name}: 1300 年に行った後、1150 年に${what}削除しても、先に削除したときと同じ地図になる`, () => {
        const first = op(new Session(), ring);
        expect(first.ringIds(1300)).toContain(ring === 'e' ? 'r-exclave' : 'r-hole');
        first.remove(1150, ids);
        const second = op(new Session().remove(1150, ids), ring);
        expect(mapOf(first)).toEqual(mapOf(second));
        expectSound(first);
      });
    }
  }
});

describe('組み直された直轄領にも、輪の id を残す（B682）', () => {
  // 国 N の直轄領が A（本土・穴・飛び地）で、離れた所に下位領域 X がある。
  const country = (): Session => {
    const under = { parentId: asFeatureId('N') };
    const domain = createLeafFeature(A.id, A.attributes, A.color, A.shape, { ...under, directDomain: true });
    return new Session(project([
      hist('N', [{ year: 1000, features: [aggOf('N')], vertices: [] }]),
      hist('A', [{ year: 1000, features: [domain], vertices: BODIES }]),
      hist('X', [{ year: 1000, features: [leafOf('X', ['X0', 'X1', 'X2', 'X3'], { parent: 'N' })], vertices: verts([['X0', 80, 0], ['X1', 90, 0], ['X2', 90, 10], ['X3', 80, 10]]) }]),
    ]));
  };
  for (const [what, ids] of [['飛び地の頂点を 1 つ', ['e0']], ['飛び地をまるごと', EXCLAVE], ['穴をまるごと', ['h0', 'h1', 'h2', 'h3']]] as const) {
    it(`1300 年に本土の中へ下位領域を追加した後、1150 年に${what}削除しても、先に削除したときと同じ地図になる`, () => {
      const first = country().add('Y', 1300, cornersOf([20, 20, 30, 30]), 'N').remove(1150, ids);
      const second = country().remove(1150, ids).add('Y', 1300, cornersOf([20, 20, 30, 30]), 'N');
      expect(first.rings(1300)).toContain('hole 20,20 20,30 30,30 30,20');
      expect(mapOf(first)).toEqual(mapOf(second));
      expectSound(first);
    });
  }

  for (const [what, ids] of [['飛び地の頂点を 1 つ', ['e0']], ['飛び地をまるごと', EXCLAVE]] as const) {
    it(`1500 年に追加した下位領域の開始年を 1300 年へ変更して直轄領が削られた後、1150 年に${what}削除しても、先に削除したときと同じ地図になる`, () => {
      const extend = (s: Session): Session => s.changeStart('Y', 1500, 1300);
      const grown = (): Session => country().add('Y', 1500, cornersOf([20, 20, 30, 30]), 'N').add('Z', 1500, cornersOf([20, 2, 30, 10]), 'N');
      const first = extend(grown()).remove(1150, ids);
      const second = extend(grown().remove(1150, ids));
      expect(first.rings(1300).filter((ring) => ring.startsWith('hole'))).toHaveLength(2);
      expect(first.rings(1500).filter((ring) => ring.startsWith('hole'))).toHaveLength(3);
      expect(mapOf(first)).toEqual(mapOf(second));
      expectSound(first);
    });
  }
});

describe('直轄領を区間ごとに作っても、輪の id が年をまたいで続く（B683）', () => {
  /** 1300 年に飛び地の角 e2 を動かしてある国 A。 */
  const bodiesAt = (moved: readonly Vertex[]): Vertex[] => BODIES.map((v) => moved.find((m) => m.id === v.id) ?? v);
  const country = (from = 1000): Session => new Session(project([hist('A', [
    { year: from, features: [A], vertices: BODIES },
    { year: 1300, features: [A], vertices: bodiesAt(verts([['e2', 62, 12]])) },
  ])]));
  const INNER = cornersOf([20, 20, 30, 30]);
  const DELETIONS = [
    ['飛び地の頂点を 1 つ', ['e0']], ['穴の頂点を 1 つ', ['h2']],
    ['穴をまるごと', ['h0', 'h1', 'h2', 'h3']],
  ] as const;
  for (const [what, ids] of DELETIONS) {
    it(`1 つ目の下位領域を追加した後、1150 年に直轄領の${what}削除しても、先に削除したときと同じ地図になる`, () => {
      const first = country().add('Y', 1000, INNER, 'A').remove(1150, ids);
      const second = country().remove(1150, ids).add('Y', 1000, INNER, 'A');
      expect(mapOf(first)).toEqual(mapOf(second));
      expect(first.rings(1300)).toHaveLength(ids.length === 1 ? 4 : 3);
      expectSound(first);
    });

    it(`1300 年の下位領域で直轄領があり、1000 年に別の下位領域を追加した後、1150 年に${what}削除しても、同じ地図になる`, () => {
      const grown = (s: Session): Session => s.add('Y', 1300, INNER, 'A').add('Z', 1000, cornersOf([20, 2, 30, 10]), 'A');
      const first = grown(country()).remove(1150, ids);
      const second = grown(country().remove(1150, ids));
      expect(mapOf(first)).toEqual(mapOf(second));
      expectSound(first);
    });
  }

  // 帯 S が本土を西（m0・m3）と東（m1・m2）に分ける。角を削除してから分けると、斜めの辺を帯が切って別の形になるので、
  // 操作の順ではなく、同じ片が続く年に反映されるかを確認する。
  const solid = withLeafShape(A, createShape(A.shape.rings.filter((ring) => ring.id !== asRingId('r-hole'))));
  const strip = (s: Session): Session => s.add('S', 1000, cornersOf([17, -5, 19, 45]), 'A');
  const plain = (): Session => new Session(project([hist('A', [1000, 1300].map((year) => ({
    year, features: [solid], vertices: bodiesAt(verts(year === 1300 ? [['e2', 62, 12]] : [])).filter((v) => !String(v.id).startsWith('h')),
  })))]));
  for (const [name, s] of [
    ['1 つ目の下位領域が本土を 2 つに分けた', () => strip(plain())],
    ['2 つ目の下位領域が直轄領を 2 つに分けた', () => strip(plain().add('Y', 1000, cornersOf([21, 30, 25, 38]), 'A'))],
  ] as const) {
    it(`${name}年が続くとき、どちらの片の角を削除しても、より新しい年の同じ片に反映する`, () => {
      const main = (t: Session, year: number): string[] => t.rings(year).filter((ring) => !ring.includes('50,0'));
      for (const id of ['m0', 'm1']) {
        const t = s();
        const before = main(t, 1300);
        t.remove(1150, [id]);
        expect(main(t, 1150)).not.toEqual(before);
        expect(main(t, 1300), id).toEqual(main(t, 1150));
        expectSound(t);
      }
    });
  }

  it('下位領域の開始年を後ろへ動かして国が 1 枚の面に戻った年にも、国の頂点の削除を反映する', () => {
    // 直轄領になっている間に飛び地の角を動かすので、戻した面は、以前の 1 枚の面の形をそのまま
    // 使えない。
    const back = (s: Session): Session => {
      s.move(String(s.leafAt(1150)!.id), 1100, bodiesAt(verts([['e2', 62, 12]])).filter((v) => s.leafAt(1150)!.shape.rings.some((r) => r.vertexIds.includes(v.id))));
      return s.changeStart('Y', 1000, 1500);
    };
    const s = back(country(900).add('Y', 1000, INNER, 'A'));
    expect(s.leafAt(1150)!.id).toBe(A.id);
    expect(s.ringIds(1150)).toEqual(s.ringIds(950));
    expect(s.ringIds(1300)).toEqual(s.ringIds(950));
    s.remove(950, ['e0']);
    for (const year of [950, 1050, 1150, 1300]) expect(s.rings(year).join(' '), String(year)).not.toContain('50,0');
  });
});

describe('国が 1 枚の面の年に削除した頂点を、直轄領の年にも反映する（B683）', () => {
  // 本土の角 m2 を削除した後の三角にも収まる。
  const INNER = cornersOf([20, 2, 25, 10]);
  const under = (s: Session): Session => s.add('Y', 1300, INNER, 'A');
  for (const [what, ids] of [
    ['本土の角を 1 つ', ['m2']], ['飛び地の角を 1 つ', ['e0']], ['穴の角を 1 つ', ['h2']],
    ['飛び地をまるごと', EXCLAVE], ['穴をまるごと', ['h0', 'h1', 'h2', 'h3']],
  ] as const) {
    it(`1300 年に 1 つ目の下位領域を追加した後、1150 年に国の${what}削除しても、先に削除したときと同じ地図になる`, () => {
      const first = under(new Session()).remove(1150, ids);
      const second = under(new Session().remove(1150, ids));
      expect(first.leafAt(1150)!.id).toBe(A.id);
      expect(first.leafAt(1300)!.id).not.toBe(A.id);
      expect(mapOf(first)).toEqual(mapOf(second));
      expectSound(first);
    });
  }

  const moveCorner = (s: Session, year: number): Session => {
    const leaf = s.leafAt(year)!;
    return s.move(String(leaf.id), year, [...verticesAt(s.root, Y(year)).byId.values()]
      .filter((v) => leaf.shape.rings.some((r) => r.vertexIds.includes(v.id)))
      .map((v) => (v.coordinate.lon === 50 && v.coordinate.lat === 0 ? createVertex(v.id, { lon: 48, lat: -2 }) : v)));
  };
  it('直轄領の角を動かした年からは、その角を残す', () => {
    const s = moveCorner(under(new Session()), 1500);
    const later = s.rings(1500);
    s.remove(1150, ['e0']);
    expect(s.rings(1300).join(' ')).not.toContain('50,0');
    expect(s.rings(1500)).toEqual(later);
    expect(later.join(' ')).toContain('48,-2');
    expectSound(s);
  });

  it('直轄領ができる前の年に国の角を動かしてあれば、直轄領の角も残す', () => {
    const s = under(moveCorner(new Session(), 1200));
    const later = s.rings(1300);
    s.remove(1150, ['e0']);
    expect(s.rings(1300)).toEqual(later);
    expectSound(s);
  });

  it('隣の面情報が同じ角を持つだけなら、直轄領の角は外す', () => {
    const s = under(new Session()).add('Z', 1300, [[50, 0], [45, 0], [45, 5]]).remove(1150, ['e0']);
    expect(s.rings(1300)).toEqual(s.rings(1150).concat('hole 20,10 20,2 25,2 25,10').sort());
    expectSound(s);
  });
});

describe('国の角を下位領域と共有する直轄領（B683）', () => {
  /** 国 A（1000 年から 1 枚の面）だけの世界。角には名前を付ける。 */
  const countryOf = (corners: readonly Named[]): Session => {
    const leaf = createLeafFeature(A.id, ATTRIBUTES, COLOR, createShape([createTerritoryRing(asRingId('r-A'), corners.map(([id]) => asVertexId(id)))]));
    return new Session(project([hist('A', [{ year: 1000, features: [leaf], vertices: verts(corners.map(([id, lon, lat]) => [id, lon, lat])) }])]));
  };
  /** その年の面情報の面積の合計（穴を除く）。 */
  const totalArea = (s: Session, year: number): number => {
    const store = verticesAt(s.root, Y(year));
    return featuresAt(s.root, Y(year)).flatMap((f) => (f.kind === 'leaf' ? f.shape.rings : [])).reduce((sum, ring) => {
      const at = ring.vertexIds.map((id) => getVertex(store, id)!.coordinate);
      const twice = at.reduce((t, p, i) => t + p.lon * at[(i + 1) % at.length]!.lat - at[(i + 1) % at.length]!.lon * p.lat, 0);
      return sum + (ring.kind === 'territory' ? 1 : -1) * Math.abs(twice) / 2;
    }, 0);
  };

  const FIVE: readonly Named[] = [['a', 0, 0], ['b', 40, 0], ['c', 40, 40], ['k', 20, 44], ['d', 0, 40]];
  it('下位領域と共有する角は、直轄領に残る（国の中に隙間ができない）', () => {
    const s = countryOf(FIVE).add('Y', 1300, [[0, 0], [20, 0], [20, 44], [0, 40]], 'A');
    const before = s.rings(1300);
    s.remove(1150, ['k']);
    expect(s.rings(1150).join(' ')).not.toContain('20,44');
    expect(s.rings(1300)).toEqual(before);
    expect(totalArea(s, 1300)).toBe(1680);
    expectSound(s);
  });

  it('角を共有する下位領域の中に、さらに下位領域があるときも、直轄領に残る', () => {
    const s = countryOf(FIVE).add('Y', 1300, [[0, 0], [20, 0], [20, 44], [0, 40]], 'A')
      .add('W', 1300, [[2, 2], [10, 2], [10, 10], [2, 10]], 'Y');
    const land = totalArea(s, 1300);
    s.remove(1150, ['k']);
    expect(s.rings(1300)).toEqual(['territory 20,0 20,44 40,40 40,0']);
    expect(totalArea(s, 1300)).toBe(land);
    expectSound(s);
  });

  it('先に国の角を削除してから下位領域を追加しても、国の中に隙間はできない', () => {
    const s = countryOf(FIVE).remove(1150, ['k']).add('Y', 1300, [[0, 0], [20, 0], [20, 44], [0, 40]], 'A');
    expect(s.rings(1300)).toEqual(['territory 20,0 20,40 40,40 40,0']);
    expect(totalArea(s, 1300)).toBe(1640);
    expectSound(s);
  });

  it('下位領域が国の角を 1 つだけ共有するときも残る。共有しない角は外れる', () => {
    const s = countryOf([['a', 0, 0], ['b', 40, 0], ['c', 40, 40], ['k', 20, 60], ['d', 0, 40]])
      .add('Y', 1300, [[40, 40], [25, 30], [30, 25]], 'A');
    const before = s.rings(1300);
    s.remove(1150, ['c']);
    expect(s.rings(1300)).toEqual(before);
    s.remove(1150, ['k']);
    expect(s.rings(1300).join(' ')).not.toContain('20,60');
    expectSound(s);
  });

  it('下位領域が、より新しい年に同じ角へ届くときも、直轄領に残る', () => {
    const s = countryOf(FIVE).add('Y', 1300, [[5, 5], [10, 5], [10, 10], [5, 10]], 'A')
      .add('Z', 1400, [[20, 44], [40, 40], [40, 50]], 'A');
    const before = s.rings(1400);
    s.remove(1150, ['k']);
    expect(s.rings(1400)).toEqual(before);
    expectSound(s);
  });

  it.each([
    ['角を外して消える土地に重なる', [[25, 25], [35, 25], [35, 35], [25, 35]]],
    ['角の隣の辺に触れる', [[40, 10], [40, 20], [30, 15]]],
    ['角を外した後の辺に、頂点が触れる', [[10, 10], [20, 20], [10, 20]]],
  ] as const)('下位領域が%sときも、直轄領の角は残り、削除は断らない', (_name, corners) => {
    const s = countryOf([['a', 0, 0], ['b', 40, 0], ['c', 40, 40], ['d', 0, 40]]).add('Y', 1300, corners, 'A');
    const before = s.rings(1300);
    s.remove(1150, ['c']);
    expect(s.rings(1150)).toEqual(['territory 0,0 0,40 40,0']);
    expect(s.rings(1300)).toEqual(before);
    expect(totalArea(s, 1300)).toBe(1600);
    expectSound(s);
  });

  it.each([
    ['飛び地の角を共有する', EXCLAVE, [[50, 0], [55, 0], [50, 5]]],
    ['穴の中にある', ['h0', 'h1', 'h2', 'h3'], [[8, 8], [12, 8], [12, 12], [8, 12]]],
    ['穴の角を共有する', ['h0', 'h1', 'h2', 'h3'], [[5, 5], [10, 5], [5, 10]]],
  ] as const)('輪をまるごと削除しても、下位領域が%sなら、直轄領の輪は残る', (_name, ids, corners) => {
    const s = new Session().add('Y', 1300, corners, 'A');
    const before = s.rings(1300);
    const land = totalArea(s, 1300);
    s.remove(1150, ids);
    expect(s.rings(1150)).toHaveLength(2);
    expect(s.rings(1300)).toEqual(before);
    expect(totalArea(s, 1300)).toBe(land);
    expectSound(s);
  });

  it('直轄領に残った穴が外周の外へ出るときも、直轄領の角は残り、削除は断らない', () => {
    const s = new Session().add('Y', 1300, [[15, 0], [20, 0], [20, 5], [15, 5]], 'A').remove(1150, ['h0', 'h1', 'h2', 'h3']);
    const [before, land] = [s.rings(1300), totalArea(s, 1300)];
    s.remove(1150, ['m3']);
    expect(s.rings(1150)).toContain('territory 0,0 40,0 40,40');
    expect(s.rings(1300)).toEqual(before);
    expect(totalArea(s, 1300)).toBe(land);
    expectSound(s);
  });

  it('下位領域が触れる辺の角を 1 つずつ削除しても、直轄領に角がどちらも残る', () => {
    const s = countryOf([['a', 0, 0], ['b', 40, 0], ['c', 40, 40], ['d', 0, 40], ['e', -20, 20]]).add('Y', 1300, [[40, 15], [40, 25], [30, 20]], 'A');
    const [before, land] = [s.rings(1300), totalArea(s, 1300)];
    s.remove(1150, ['b']).remove(1150, ['c']);
    expect(s.rings(1300)).toEqual(before);
    expect(totalArea(s, 1300)).toBe(land);
    expectSound(s);
  });

  it('下位領域が触れる点に、古い年の国だけが頂点を持っていても、直轄領の角は残る', () => {
    const square: readonly Named[] = [['a', 0, 0], ['b', 40, 0], ['c', 40, 40], ['d', 0, 40]];
    const s = countryOf(square);
    const entries = s.root.histories[0]!.series.entries;
    const old = countryOf([['a', 0, 0], ['b', 40, 0], ['p', 40, 20], ['c', 40, 40], ['d', 0, 40]]).root.histories[0]!.series.entries[0]!;
    s.root = project([{ featureId: A.id, series: { entries: [{ ...old, start: Y(900), anchor: { ...old.anchor, id: asAnchorId('A-900') } }, ...entries] } }]);
    s.add('Y', 1300, [[40, 20], [30, 22], [30, 15]], 'A');
    const before = s.rings(1300);
    s.remove(1150, ['c']);
    expect(s.rings(1300)).toEqual(before);
    expect(totalArea(s, 1300)).toBe(1600);
    expectSound(s);
  });

  const HOLE = ['h0', 'h1', 'h2', 'h3'];
  it.each([
    ['飛び地の角を共有する', EXCLAVE, [[50, 0], [55, 0], [50, 5]]],
    ['飛び地の角を削る', EXCLAVE, [[57, 7], [65, 7], [65, 15], [57, 15]]],
    ['飛び地を 2 つに分ける', EXCLAVE, [[54, -5], [56, -5], [56, 15], [54, 15]]],
    ['飛び地の辺に触れる', EXCLAVE, [[50, 3], [55, 5], [50, 7]]],
    ['穴の角を共有する', HOLE, [[5, 5], [10, 5], [5, 10]]],
    ['穴の辺に、外から接する', HOLE, [[15, 7], [20, 7], [20, 12], [15, 12]]],
  ] as const)('輪をまるごと削除すると、下位領域が%sときも、国が 1 枚の面へ戻った年の記録からは無くなる', (_name, ids, corners) => {
    const s = backToSheet(new Session().add('Y', 1300, corners, 'A'));
    const before = s.rings(1300);
    s.remove(1150, ids);
    expect(s.rings(1150)).toHaveLength(2);
    expect(s.rings(1300)).toEqual(before);
    expect(s.rings(1500)).toEqual(s.rings(1150));
    expectSound(s);
  });

  it('輪をまるごと削除しても、利用者が直轄領の年に描き直した飛び地は、国が 1 枚の面へ戻った年にも残る', () => {
    const s = new Session().add('Y', 1300, [[50, 3], [55, 5], [50, 7]], 'A');
    const leaf = s.leafAt(1300)!;
    s.move(String(leaf.id), 1300, [...verticesAt(s.root, Y(1300)).byId.values()].filter((v) => leaf.shape.rings.some((r) => r.vertexIds.includes(v.id)))
      .map((v) => (v.coordinate.lon === 60 && v.coordinate.lat === 10 ? createVertex(v.id, { lon: 62, lat: 11 }) : v)));
    backToSheet(s);
    const later = s.rings(1500);
    s.remove(1150, EXCLAVE);
    expect(s.rings(1300).join(' ')).toContain('62,11');
    expect(s.rings(1500)).toEqual(later);
    expectSound(s);
  });

  it('穴と角を一度に削除しても、2 回に分けたときと同じく、直轄領から両方無くなる', () => {
    const start = (): Session => new Session().add('Y', 1300, [[30, 5], [35, 5], [35, 10], [30, 10]], 'A');
    const done = start().remove(1150, [...HOLE, 'm3']);
    expect(mapOf(done)).toEqual(mapOf(start().remove(1150, HOLE).remove(1150, ['m3'])));
    expect(totalArea(done, 1300)).toBe(900);
    expectSound(done);
  });

  it('外すと直轄領の外周が自分と交わる国の角は、直轄領に残り、削除は断らない', () => {
    const s = new Session().add('Y', 1300, [[10, 20], [0, 20], [0, 5]], 'A').remove(1100, HOLE);
    const before = s.rings(1300);
    s.remove(1100, ['m1']);
    expect(s.rings(1100)).toContain('territory 0,0 0,40 40,40');
    expect(s.rings(1300)).toEqual(before);
    expectSound(s);
  });
  it('飛び地の角を 1 つずつ削除してなくしても、国が 1 枚の面へ戻った年の記録からは無くなる', () => {
    const s = backToSheet(new Session().add('Y', 1300, [[52.5, 0], [55, 2.5], [55, 10]], 'A'));
    s.remove(1150, ['e2']).remove(1150, ['e1']);
    expect(s.rings(1150)).toHaveLength(2);
    expect(s.rings(1500)).toEqual(s.rings(1150));
    expectSound(s);
  });

  it('下位領域が 180 度の線をまたいでも、まるごと削除した飛び地は、国が 1 枚の面へ戻った年の記録からは無くなる', () => {
    const moved = project([hist('A', [{ year: 1000, features: [A], vertices: BODIES.map(({ id, coordinate: { lon, lat } }) =>
      createVertex(id, { lon: lon + 160 > 180 ? lon - 200 : lon + 160, lat })) }])]);
    const s = backToSheet(new Session(moved).add('Y', 1300, [[-140, 0], [175, 20], [180, 0]], 'A'));
    s.remove(1150, EXCLAVE);
    expect(s.rings(1150)).toHaveLength(2);
    expect(s.rings(1500)).toEqual(s.rings(1150));
    expectSound(s);
  });

  /** 1300 年の国は州 Y と直轄領（三角形 b・c・d など）、1500 年からまた 1 枚の面。 */
  it.each([
    ['直轄領が三角形で、外すと成り立たない', [[0, 0], [40, 0], [0, 40]], ['c']],
    ['角を下位領域と共有する', [[20, 0], [40, 0], [40, 40]], ['c']],
  ] as const)('直轄領で止まっても、国が 1 枚の面へ戻った年の記録からは外れる: %s', (_name, province, ids) => {
    const square: readonly Named[] = [['a', 0, 0], ['b', 40, 0], ['c', 40, 40], ['d', 0, 40]];
    const s = backToSheet(countryOf(square).add('Y', 1300, province, 'A'));
    const before = s.rings(1300);
    s.remove(1150, ids);
    expect(s.rings(1300)).toEqual(before);
    expect(s.rings(1500)).toEqual(s.rings(1150));
    expect(s.rings(1500).join(' ')).not.toContain('40,40');
    expectSound(s);
  });
});

describe('輪が 2 つに分かれたとき（B682）', () => {
  // 1000 年からの A は穴が無く、1300 年に改名した記録を持つ。帯 S を 1200 年に本土の上へ動かすと、S が離れる 1300 年まで、
  // 本土は西の片（m0・m3）と、それより広い東の片（m1・m2）に分かれる。
  const cut = (): Session => {
    const plain = withLeafShape(A, createShape(A.shape.rings.filter((ring) => ring.id !== asRingId('r-hole'))));
    const bodies = BODIES.filter((v) => !String(v.id).startsWith('h'));
    const at = (lon: number) => verts([['S0', lon, -5], ['S1', lon + 2, -5], ['S2', lon + 2, 45], ['S3', lon, 45]]);
    const S = createLeafFeature(asFeatureId('S'), ATTRIBUTES, COLOR, createShape([createTerritoryRing(asRingId('r-S'), four('S'))]));
    const s = new Session(project([
      hist('A', [
        { year: 1000, features: [plain], vertices: bodies },
        { year: 1300, features: [withAttributes(plain, createBasicAttributes('後の名', 0, 9999))], vertices: bodies },
      ]),
      hist('S', [{ year: 1000, features: [S], vertices: at(100) }, { year: 1300, features: [S], vertices: at(120) }]),
    ]));
    return s.move('S', 1200, at(16));
  };
  const EAST = ['territory 18,0 18,40 40,40 40,0'];

  it('元の頂点の数が同じなら、広いほうの片が元の id を持ち、もう片方は新しい id になる', () => {
    const s = cut();
    expect(s.rings(1200)).toEqual(expect.arrayContaining(EAST));
    const main = s.leafAt(1200)!.shape.rings.find((r) => r.id === asRingId('r-main'))!;
    expect(main.vertexIds).toEqual(expect.arrayContaining([asVertexId('m1'), asVertexId('m2')]));
    expect(s.ringIds(1200)).toHaveLength(3);
    expect(s.ringIds(1300)).toEqual(['r-exclave', 'r-main']);
  });

  it('id を持つ片をまるごと削除しても、分かれていないより新しい年の輪は、もう片方の土地ごとなくさない', () => {
    const s = cut();
    const later = s.rings(1300);
    const ids = s.leafAt(1250)!.shape.rings.find((r) => r.id === asRingId('r-main'))!.vertexIds.map(String);
    s.remove(1250, ids);
    expect(s.rings(1250)).toHaveLength(2);
    expect(s.rings(1250)).not.toEqual(expect.arrayContaining(EAST));
    expect(s.rings(1300)).toEqual(later);
    expectSound(s);
  });

  for (const [side, id, piece, whole] of [
    ['元の id を持つ東', 'm2', 'territory 18,0 18,40 40,0', 'territory 0,0 0,40 40,0'],
    ['新しい id の西', 'm0', 'territory 0,40 16,0 16,40', 'territory 0,40 40,0 40,40'],
  ] as const) {
    it(`${side}の片の角を 1 つ削除すると、分かれていないより新しい年の輪にも反映する（B684）`, () => {
      const s = cut().remove(1250, [id]);
      expect(s.rings(1200)).toEqual(expect.arrayContaining(EAST));
      expect(s.rings(1250)).toContain(piece);
      expect(s.rings(1300)).toContain(whole);
      expectSound(s);
    });
  }

  for (const id of ['m0', 'm2']) {
    it(`分かれていない年に角 ${id} を削除すると、2 つに分かれている年の、その角を持つ片にも反映する（B684）`, () => {
      const s = cut();
      const other = s.rings(1200).filter((ring) => !ring.includes(id === 'm0' ? '0,0 0,40' : '40,40'));
      s.remove(1100, [id]);
      expect(s.rings(1200)).toEqual(expect.arrayContaining(other));
      expect(s.rings(1200)).toContain(id === 'm0' ? 'territory 0,40 16,0 16,40' : 'territory 18,0 18,40 40,0');
      expect(s.rings(1300)).toContain(id === 'm0' ? 'territory 0,40 40,0 40,40' : 'territory 0,0 0,40 40,0');
      expectSound(s);
    });
  }
});

describe('より新しい年に描いた飛び地と、重なりの解決で切り分けた片', () => {
  const SHRUNK = ['m0', 'm1', 'k', 'm3'];
  const ISLAND = ['m2', 'x1', 'x2', 'x3', 'x4'];
  const CORNERS: readonly Corner[] = [[50, 40], [50, 50], [38, 50], [38, 38]];
  /**
   * `year` 年に、本土の角 m2 を内側の k に替え、m2 を角に使う飛び地を描く。飛び地のほかの角は `corners`。
   * 渡さなければ、より古い年の本土と少し重なる。
   */
  const drawIsland = (s: Session, corners = CORNERS, year = 1300): Session => {
    const bodies = verts([['m2', 40, 40], ['k', 20, 30], ...corners.map(([lon, lat], i): Named => [`x${String(i + 1)}`, lon, lat])]);
    const leaf = s.leafAt(year)!;
    const rings = leaf.shape.rings.map((r) => (r.id === asRingId('r-main') ? createTerritoryRing(r.id, SHRUNK.map(asVertexId)) : r));
    const feature = withLeafShape(leaf, createShape([...rings, createTerritoryRing(asRingId('r-island'), ISLAND.slice(0, corners.length + 1).map(asVertexId))]));
    const others = [...verticesAt(s.root, Y(year)).byId.values()].filter((v) => !bodies.some((b) => b.id === v.id));
    return s.reshape(year, feature, [...others, ...bodies]);
  };
  const islandAt = (s: Session, year: number) => s.leafAt(year)!.shape.rings.find((r) => r.id === asRingId('r-island'))?.vertexIds;

  it('描いた飛び地の角は、より古い年に元の土地の角を削除しても残る。先に削除してから描いたときと同じ形になる', () => {
    const later = drawIsland(new Session()).remove(1100, ['m2']);
    expect(islandAt(later, 1300)).toEqual(ISLAND.map(asVertexId));
    expect(later.rings(1100)).toContain('territory 0,0 0,40 40,0');
    const first = drawIsland(new Session().remove(1100, ['m2']));
    for (const year of [1000, 1100, 1300]) expect(later.rings(year), String(year)).toEqual(first.rings(year));
    expectSound(later);
  });

  const INSIDE: readonly Corner[] = [[39, 33], [34, 33], [33, 38]];
  /** 1300 年に、本土の中へ州 Y を追加する。国の土地の残りは直轄領が持つ。 */
  const withProvince = (): Session => new Session().add('Y', 1300, [[20, 2], [30, 2], [30, 10], [20, 10]], 'A');
  it.each([
    ['元の本土と少し重なる飛び地。1100 年に国の角を削除', CORNERS, 1300, 1100],
    ['元の本土の中に収まる飛び地。1100 年に国の角を削除', INSIDE, 1300, 1100],
    ['元の本土の中に収まる飛び地。1300 年に直轄領の角を削除', INSIDE, 1400, 1300],
  ] as const)('直轄領の年に描いた飛び地の角も、国が 1 枚の面へ戻った年の同じ飛び地の角も残る: %s', (_name, corners, drawnAt, removedAt) => {
    const s = drawIsland(withProvince(), corners, drawnAt);
    const [domain, store] = [s.leafAt(drawnAt)!, verticesAt(s.root, Y(drawnAt))];
    expect(isDirectDomainLeaf(domain)).toBe(true);
    // 1500 年に戻った国は、直轄領の形から州 Y の穴を除いた形で、飛び地の同じ頂点を引く。
    const sheet = withLeafShape(A, createShape(domain.shape.rings.filter((r) => r.kind === 'territory' || r.id === asRingId('r-hole'))));
    const cited = new Set(sheet.shape.rings.flatMap((r) => r.vertexIds));
    backToSheet(s, createAnchorSnapshot([sheet], createVertexStore([...store.byId.values()].filter((v) => cited.has(v.id)))));
    const before = [drawnAt, 1500].map((year) => s.rings(year));
    s.remove(removedAt, ['m2']);
    expect(s.rings(removedAt)).toContain('territory 0,0 0,40 40,0');
    expect([drawnAt, 1500].map((year) => s.rings(year))).toEqual(before);
    expect(islandAt(s, 1500)).toEqual(ISLAND.slice(0, corners.length + 1).map(asVertexId));
    expectSound(s);
  });

  it('直轄領の年に描いた飛び地で止まると、頂点を動かした年と同じに、国が 1 枚の面へ戻った年の角も残る', () => {
    const s = backToSheet(drawIsland(withProvince()));
    s.remove(1100, ['m2']);
    expect(islandAt(s, 1300)).toEqual(ISLAND.map(asVertexId));
    expect(s.rings(1500)).toEqual(s.rings(1000));
    expectSound(s);
  });

  it('重なりの解決で角だけが切り離された片からは、これまでどおり角を外す', () => {
    const s = new Session().add('S', 1300, [[30, 30], [41, 30], [41, 32], [32, 32], [32, 41], [30, 41]]);
    expect(s.rings(1300)).toContain('territory 32,32 32,40 40,40 40,32');
    s.remove(1100, ['m2']);
    expect(s.rings(1300)).toContain('territory 32,32 32,40 40,32');
    expectSound(s);
  });

  /** 形の編集で、A の `year` 年の本土を `main` に替え、`drawn` があれば飛び地を 1 つ描く。`more` は足す頂点。 */
  const redraw = (s: Session, year: number, main: readonly string[], more: readonly Vertex[], drawn: readonly string[] = []): void => {
    const leaf = s.leafAt(year)!;
    const rings = leaf.shape.rings.map((r) => (r.id === asRingId('r-main') ? createTerritoryRing(r.id, main.map(asVertexId)) : r));
    const added = drawn.length === 0 ? [] : [createTerritoryRing(asRingId('r-drawn'), drawn.map(asVertexId))];
    s.reshape(year, withLeafShape(leaf, createShape([...rings, ...added])), [...verticesAt(s.root, Y(year)).byId.values(), ...more]);
  };
  /** 「移動」で、A の `year` 年の、`from` にある角を `to` へ動かす。 */
  const shift = (s: Session, year: number, from: Corner, to: Corner): Session => {
    const cited = new Set(s.leafAt(year)!.shape.rings.flatMap((r) => r.vertexIds));
    return s.move('A', year, [...verticesAt(s.root, Y(year)).byId.values()].filter((v) => cited.has(v.id))
      .map((v) => (v.coordinate.lon === from[0] && v.coordinate.lat === from[1] ? createVertex(v.id, { lon: to[0], lat: to[1] }) : v)));
  };
  /** 1200 年に、本土の南東の角を東へ広げる。 */
  const widened = (): Session => shift(new Session(), 1200, [40, 0], [48, 0]);
  /** 本土の北東の角 (40,40) を切り離す L 字の面。 */
  const CUTTER: readonly Corner[] = [[30, 30], [45, 30], [45, 32], [32, 32], [32, 45], [30, 45]];
  const withCorner = (s: Session, year: number): string[] => s.rings(year).filter((ring) => ring.includes('40,40'));

  describe('より新しい年に広げた土地から切り離した片（B997）', () => {
    it.each<readonly [string, () => Session, Readonly<Record<number, string>>]>([
      ['広げた後に切り離す', () => widened().add('S', 1300, CUTTER),
        { 1200: '0,0 0,40 48,0', 1300: '32,32 32,40 41.6,32' }],
      ['切り口が目盛りへ丸められる', () => widened().add('S', 1300, [[30, 30], [45, 30], [45, 32.1234567], [32.7654321, 33.3333333], [31.9876543, 45], [30, 45]]),
        { 1300: '32.3209876,40 32.7654321,33.3333333 41.5062084,32.4689578' }],
      ['切り離した後に片を広げる', () => shift(new Session().add('S', 1200, CUTTER), 1300, [40, 32], [44, 32]),
        { 1200: '32,32 32,40 40,32', 1300: '32,32 32,40 44,32' }],
      ['切り離した後の年に、別の角を動かす', () => shift(widened().add('S', 1300, CUTTER), 1400, [0, 0], [-3, -3]),
        { 1300: '32,32 32,40 41.6,32', 1500: '32,32 32,40 41.6,32' }],
      ['切り離す年にも土地を広げてある', () => shift(widened(), 1300, [0, 0], [-3, -3]).add('S', 1300, CUTTER),
        { 1300: '32,32 32,40 41.6,32' }],
      ['もう一度削る', () => widened().add('S', 1300, CUTTER).add('R', 1400, [[33, 32.5], [33, 34], [31, 34], [31, 32.5]]),
        { 1300: '32,32 32,32.5 32,34 32,40 41.6,32', 1400: '32,32 32,32.5 33,32.5 33,34 32,34 32,40 41.6,32' }],
      ['直轄領の年に切り離す', () => widened().add('Y', 1300, [[20, 2], [28, 2], [28, 10], [20, 10]], 'A').add('S', 1300, CUTTER),
        { 1300: '32,32 32,40 41.6,32' }],
    ])('より古い年の角の削除が届く: %s', (_name, build, expected) => {
      const s = build();
      const years = Object.keys(expected).map(Number);
      const before = s.rings(1000);
      const others = years.map((year) => s.rings(year).filter((ring) => !ring.includes('40,40')));
      expect(years.map((year) => withCorner(s, year).length)).toEqual(years.map(() => 1));
      s.remove(1100, ['m2']);
      expect(s.rings(1000)).toEqual(before);
      years.forEach((year, i) => {
        expect(s.rings(year), String(year)).toEqual([...others[i]!, `territory ${expected[year]!}`].sort());
      });
      expectSound(s);
    });

    /** 重なりの解決を挟まずに角を削除でき、取り消しとやり直しで両側の記録に戻る。 */
    const deleteAt1100 = (s: Session, corner: string): void => {
      expectSound(s);
      expect(preSave(s.root)).toEqual([]);
      const app = new VanishApp(s.root);
      expect(app.deleteVertices('A', 1100, [corner]).status).toBe('committed');
      const after = app.root;
      app.undo();
      expect(app.root).toEqual(s.root);
      app.redo();
      expect(app.root).toEqual(after);
      s.root = app.root;
      expectSound(s);
      expect(preSave(s.root)).toEqual([]);
    };

    it('切り離す直前に引かなかった角を、後の片が同じ番号で引いても外さない', () => {
      // 1200 年に m2 を持たない四角に替え、1300 年にその東側を S に渡す。S の穴の中に
      // 残った片は m2 を引くが、切る直前の r-main からその番号を引き継いではいない。
      const ring = (name: string, ids: string[]) => createTerritoryRing(asRingId(name), ids.map(asVertexId));
      const main = (ids: string[]) => ring('r-main', ids);
      const sheet = (rings: ReturnType<typeof main>[]) => withLeafShape(A, createShape(rings));
      const piece = ['p0', 'p1', 'p2', 'm2', 'p4'];
      const pool = verts([['m0', 0, 0], ['m1', 40, 0], ['m2', 40, 40], ['m3', 0, 40],
        ['w1', 50, 0], ['w2', 50, 42], ['w3', 0, 42], ['s0', 20, 0], ['s3', 20, 42],
        ['p0', 36, 36], ['p1', 44, 36], ['p2', 44, 38], ['p4', 36, 40]]);
      const frame = (year: number, f: LeafFeature) => ({ year, features: [f],
        vertices: pool.filter((v) => f.shape.rings.some((r) => r.vertexIds.includes(v.id))) });
      const base = sheet([main(['m0', 'm1', 'm2', 'm3'])]);
      const wider = sheet([main(['m0', 'w1', 'w2', 'w3'])]);
      const kept = sheet([main(['m0', 's0', 's3', 'w3']), ring('r-piece', piece)]);
      const ceded = createLeafFeature(asFeatureId('S'), ATTRIBUTES, COLOR, createShape([ring('r-S', ['s0', 'w1', 'w2', 's3']),
        createHoleRing(asRingId('h-S'), piece.map(asVertexId).reverse(), asRingId('r-S'))]));
      const s = new Session(project([hist('A', [frame(1000, base), frame(1200, wider), frame(1300, kept)]),
        hist('S', [frame(1300, ceded)])]));
      deleteAt1100(s, 'm2');
      expect(s.leafAt(1100)!.shape.rings[0]!.vertexIds).toEqual(['m0', 'm1', 'm3'].map(asVertexId));
      expect(s.leafAt(1200)!.shape).toEqual(wider.shape);
      expect(s.leafAt(1300)!.shape).toEqual(kept.shape);
    });

    it('大きな穴の中の飛び地を広げてから切り離した片には、その飛び地の角の削除が届く', () => {
      const nested = withLeafShape(A, createShape([
        createTerritoryRing(asRingId('land'), four('t')),
        createHoleRing(asRingId('hole'), four('h'), asRingId('land')),
        createTerritoryRing(asRingId('r-main'), four('m'), asRingId('hole')),
      ]));
      const box = (id: string, bounds: Box) => cornersOf(bounds).map(([x, y], i): Named => [id + String(i), x, y]);
      const bodies = verts([...box('t', [-30, -30, 70, 70]), ...box('h', [-20, -20, 60, 60]), ...box('m', [0, 0, 40, 40])]);
      const s = shift(new Session(project([hist('A', [{ year: 1000, features: [nested], vertices: bodies }])])),
        1200, [40, 0], [48, 0]).add('S', 1300, CUTTER);
      const later = s.leafAt(1300)!.shape.rings;
      const part = later.find((r) => r.vertexIds.includes(asVertexId('m2')))!;
      expect(part.id).not.toBe(asRingId('r-main'));
      expect(part.parentRingId).toBe(asRingId('hole'));
      deleteAt1100(s, 'm2');
      expect(s.leafAt(1300)!.shape.rings).toEqual(later.map((r) => r.id === part.id
        ? { ...r, vertexIds: r.vertexIds.filter((id) => id !== asVertexId('m2')) } : r));
    });

    it('描いた飛び地の角を、途中の年からアプリが隣の頂点に替えていても、飛び地の角は残す', () => {
      const s = new Session().add('N', 1300, [[40, 40], [50, 40], [50, 50], [40, 50]]);
      redraw(s, 1200, ['m0', 'm1', 'n', 'm3'], verts([['n', 20, 20]]));
      redraw(s, 1200, ['m0', 'm1', 'n', 'm3'], verts([['i0', 40, 40], ['i1', 30, 38], ['i2', 32, 32], ['i3', 38, 30]]), ['i0', 'i1', 'i2', 'i3']);
      const before = [1200, 1300].map((year) => s.rings(year));
      expect(s.leafAt(1200)!.shape.rings.some((r) => r.vertexIds.includes(asVertexId('m2')))).toBe(false);
      expect(s.leafAt(1300)!.shape.rings.find((r) => r.id === asRingId('r-drawn'))!.vertexIds).toContain(asVertexId('m2'));
      s.remove(1100, ['m2']);
      expect([1200, 1300].map((year) => s.rings(year))).toEqual(before);
      expectSound(s);
    });

    it('本土と同じ頂点を引く飛び地は、本土がその頂点を引かなくなった年にも、角を残す', () => {
      // 1200 年の本土と飛び地は、m2 の 1 点で触れる。1300 年の本土は、土地を手放さずに、m2 を通り過ぎた角 q まで広がる。
      const s = new Session();
      redraw(s, 1200, ['m0', 'm1', 'p', 'm2', 'm3'], verts([['p', 20, 10], ['i1', 34, 20], ['i2', 36, 12], ['i3', 38, 10]]), ['m2', 'i1', 'i2', 'i3']);
      redraw(s, 1300, ['m0', 'm1', 'p', 'q', 'm3'], verts([['q', 42, 43]]));
      const island = 'territory 34,20 36,12 38,10 40,40';
      expect([1200, 1300].map((year) => s.rings(year).includes(island))).toEqual([true, true]);
      s.remove(1100, ['m2']);
      expect(s.rings(1200)).toContain('territory 0,0 0,40 20,10 40,0');
      expect([1200, 1300].map((year) => s.rings(year).includes(island))).toEqual([true, true]);
      expectSound(s);
    });

    it('重なりの解決で削った、描いた飛び地から、途中の年に角が外れても、後の年の同じ飛び地の角は残す', () => {
      // 1250 年の飛び地は、描いた角のうち S に重なる所が切り口に替わり、切り離した片と見分けられない（技術方針 §6.22）。
      const s = new Session();
      redraw(s, 1250, ['m0', 'm1', 'n', 'm3'], verts([['n', 20, 20], ['i1', 32, 40], ['i2', 32, 32], ['i3', 40, 32]]), ['m2', 'i1', 'i2', 'i3']);
      s.add('S', 1250, [[30, 30], [43, 30], [43, 34], [34, 34], [34, 43], [30, 43]]);
      shift(s, 1300, [40, 34], [42, 34]);
      const before = s.rings(1300);
      s.remove(1100, ['m2']);
      expect(s.rings(1250).join()).not.toContain('40,40');
      expect(s.rings(1300)).toEqual(before);
      expectSound(s);
    });

    it('切り離した片を、外へ広げた別の飛び地に描き直した年では、角を残す', () => {
      const s = widened().add('S', 1300, CUTTER);
      const { rings } = s.leafAt(1300)!.shape;
      const piece = rings.find((r) => r.vertexIds.includes(asVertexId('m2')))!;
      const again = createTerritoryRing(asRingId('r-again'), piece.vertexIds.flatMap((v) => (v === asVertexId('m2') ? [v, asVertexId('out')] : [v])));
      s.reshape(1300, withLeafShape(s.leafAt(1300)!, createShape(rings.map((r) => (r === piece ? again : r)))),
        [...verticesAt(s.root, Y(1300)).byId.values(), ...verts([['out', 44, 41]])]);
      const before = s.rings(1300);
      expect(withCorner(s, 1300)).toHaveLength(1);
      s.remove(1100, ['m2']);
      expect(s.rings(1200)).toContain('territory 0,0 0,40 48,0');
      expect(s.rings(1300)).toEqual(before);
      expectSound(s);
    });

    /** 本土に、北東へ引っ込んだ角 (20,20) を持つ国を、1200 年に広げ、1300 年に S が角のある片を切り離し、`far` を置く。 */
    const dented = (far: readonly ReturnType<typeof hist>[] = []): Session => {
      const bodies = verts([['m0', 0, 0], ['m1', 40, 0], ['d', 20, 20], ['m3', 0, 40]]);
      const leaf = withLeafShape(A, createShape([createTerritoryRing(asRingId('r-main'), ['m0', 'm1', 'd', 'm3'].map(asVertexId))]));
      return shift(new Session(project([hist('A', [{ year: 1000, features: [leaf], vertices: bodies }]), ...far])), 1200, [40, 0], [48, 0])
        .add('S', 1300, [[10, 10], [60, 10], [60, 12], [12, 12], [12, 45], [10, 45]]);
    };

    it('より新しい年にある目盛り未満の重なりを、角を外して増えた土地と数えない', () => {
      // R の二つの飛び地の外接矩形は、削除する角を囲む。西の飛び地はくぼみの外で、東の飛び地の斜辺だけが
      // もとから A の別の飛び地と、1/√10 目盛りの帯だけ重なる（辺の傾き 3、縦に 1 目盛り）。
      const s = dented();
      const feature = s.leafAt(1300)!;
      const islet = createTerritoryRing(asRingId('far-A'), ['fa', 'fb', 'fc'].map(asVertexId));
      const bodies = verts([['fa', 100, 0], ['fb', 104, 0], ['fc', 104, 12]]);
      const east = verts([['e0', 101, 2.9999999], ['e1', 103, 8.9999999], ['e2', 101, 12]]);
      const west = verts([['w0', -4, 19], ['w1', -2, 19], ['w2', -4, 21]]);
      const neighbour = createLeafFeature(asFeatureId('R'), ATTRIBUTES, COLOR, createShape([
        createTerritoryRing(asRingId('far-R'), east.map((v) => v.id)), createTerritoryRing(asRingId('west-R'), west.map((v) => v.id)),
      ]));
      s.reshape(1300, withLeafShape(feature, createShape([...feature.shape.rings, islet])),
        [...verticesAt(s.root, Y(1300)).byId.values(), ...bodies]);
      s.root = project([...s.root.histories, hist('R', [{ year: 1400, features: [neighbour], vertices: [...east, ...west] }])]);
      const before = s.leafAt(1300)!.shape.rings;
      const piece = before.find((r) => r.vertexIds.includes(asVertexId('d')))!;
      expect(piece.id).not.toBe(asRingId('r-main'));
      const original = land.landOfShape(createShape([islet]), createVertexStore(bodies))!;
      const adjacent = land.landOfShape(neighbour.shape, createVertexStore([...east, ...west]))!;
      expect(land.landsShareLand(original, adjacent)).toBe(true);
      deleteAt1100(s, 'd');
      expect(s.leafAt(1400)!.shape.rings).toEqual(before.map((r) => r.id === piece.id
        ? { ...r, vertexIds: r.vertexIds.filter((id) => id !== asVertexId('d')) } : r));
    });

    // D の歴史の錨を分けずに上位領域 N の記録だけを切り替える。D の存在する区間は N の種別や解散に
    // 従う。
    it.each([
      ['ずっと末端', [false, false, false], [false, false, false]],
      ['片の錨の途中で集約へ戻る', [false, true, true], [true, true, true]],
      ['片の次の錨で初めて集約へ戻る', [false, false, true], [false, false, true]],
      ['片の錨の途中で解散して独立する', [false, true, true], [true, true, true]],
      ['国がまだ始まっていない年だけ片が続く', [false, false, true], [false, false, true]],
    ] as const)('存在する年だけ直轄領の土地を調べる: %s', (kind, exists, keeps) => {
      const s = keeps[0] === false && keeps[2] === true
        ? shift(dented(), 1500, [0, 0], [-3, -3]) : dented();
      const dd = leafOf('D', ['d0', 'd1', 'd2'], { parent: 'N', directDomain: true });
      const ddBodies = verts([['d0', 20.2, 20.2], ['d1', 20.5, 20.3], ['d2', 20.3, 20.5]]);
      const ordinary = leafOf('N', ['n0', 'n1', 'n2']);
      const remote = verts([['n0', -70, -20], ['n1', -60, -20], ['n2', -70, -10]]);
      const former = { year: 900, end: 1000, features: [aggOf('N')], vertices: [] };
      const leaf = { year: 1000, features: [ordinary], vertices: remote };
      const restored = { year: 1400, features: [aggOf('N')], vertices: [] };
      const parent = kind === '片の錨の途中で集約へ戻る' ? [former, { ...leaf, end: 1400 }, restored]
        : kind === '片の次の錨で初めて集約へ戻る' ? [former, { ...leaf, end: 1500 }, { ...restored, year: 1500 }]
        : kind === '国がまだ始まっていない年だけ片が続く' ? [{ ...restored, year: 1500 }]
        : kind === '片の錨の途中で解散して独立する'
          // N の集約地物の記録が 1 日も残らない形でも、終わりと同時に始まる D は実在する。
          ? [former, { ...leaf, end: 1400 }]
          : [former, leaf];
      const ddHistory = kind === '片の錨の途中で解散して独立する'
        ? hist('D', [{ year: 900, end: 1000, features: [dd], vertices: ddBodies },
          { year: 1400, features: [dd], vertices: ddBodies }])
        : hist('D', [{ year: 900, features: [dd], vertices: ddBodies }]);
      s.root = project([...s.root.histories, hist('N', parent), ddHistory]);
      const years = [1300, 1400, 1500];
      const hasD = (year: number) => existingFeaturesAt(s.root, Y(year)).some((f) => f.id === asFeatureId('D'));
      expect(years.map(hasD)).toEqual(exists);
      const before = s.root.histories.filter((h) => h.featureId !== A.id);
      const rings = years.map((year) => s.leafAt(year)!.shape.rings);
      expect(rings.every((rs) => rs.some((r) => r.id !== asRingId('r-main') && r.vertexIds.includes(asVertexId('d'))))).toBe(true);
      // 末端の国が D の記録を残した年は、記録の上では「下位領域を持つ末端地物」の確認が出る。
      // 読み込み修復の「そのまま残す」で記録を変えず受け入れられる材料で、別の不整合は持たない。
      const warning = kind !== '片の錨の途中で解散して独立する' && kind !== '国がまだ始まっていない年だけ片が続く';
      const sameWarnings = (root: DomainRoot) => {
        const list = [...new Set(issues(root).map((i) => i.split('@')[0]))];
        expect(list).toEqual(warning ? ['shape-preservation/leaf-with-children[N]'] : []);
        expect(issues(reopen(root))).toEqual(issues(root));
        expect(preSave(root)).toEqual(warning ? ['leaf-with-children(聞く)'] : []);
      };
      sameWarnings(s.root);
      const rows = buildRepairRows(checkConsistency(s.root, calendar));
      const choice = rows.reduce((choices, row) => setRepairChoice(choices, row.index, REPAIR_OPTION.KeepLeafWithChildren), EMPTY_REPAIR_CHOICES);
      const accepted = applyChosenRepairs(s.root, rows, choice, calendar);
      expect(accepted.outcome).toBe(REPAIR_OUTCOME.Applied);
      if (accepted.outcome !== REPAIR_OUTCOME.Applied) throw new Error('読み込めない');
      expect(accepted.project).toEqual(s.root);
      const app = new VanishApp(s.root);
      expect(app.deleteVertices('A', 1100, ['d']).status).toBe('committed');
      const edited = app.root;
      app.undo();
      expect(app.root).toEqual(s.root);
      app.redo();
      expect(app.root).toEqual(edited);
      s.root = app.root;
      sameWarnings(s.root);
      expect(s.rings(1200).join()).not.toContain('20,20');
      expect(years.map((year) => s.leafAt(year)!.shape.rings)).toEqual(rings.map((rs, i) => keeps[i] ? rs :
        rs.map((r) => ({ ...r, vertexIds: r.vertexIds.filter((id) => id !== asVertexId('d')) }))));
      expect(s.root.histories.filter((h) => h.featureId !== A.id)).toEqual(before);
      expect(years.map(hasD)).toEqual(exists);
    });

    it('へこんだ角を外した片が、歴史の錨の途中の年からある面情報と重なるなら、角を残して確定する', () => {
      const s = dented().add('R', 1400, [[20, 20], [28, 22], [22, 28]]);
      const before = s.rings(1400);
      const cornerAt = (year: number) => s.rings(year).some((ring) => ring.includes('20,20'));
      expect([1300, 1400].map(cornerAt)).toEqual([true, true]);
      s.remove(1100, ['d']);
      expect([1200, 1300, 1400].map(cornerAt)).toEqual([false, true, true]);
      expect(s.rings(1400)).toEqual(before);
      expectSound(s);
    });

    it('片の穴の中にも土地を持つ面情報の、別の土地の上へ片が広がる年では、角を残して確定する', () => {
      // R は、1300 年に A の片の穴の中（14〜16・14〜16）を占め、1400 年から、へこんだ角の外側にも土地を持つ。
      const inner = verts([['r0', 14, 14], ['r1', 16, 14], ['r2', 16, 16], ['r3', 14, 16]]);
      const outer = verts([['s0', 20, 20], ['s1', 28, 22], ['s2', 22, 28]]);
      const land = (rings: number) => createLeafFeature(asFeatureId('R'), ATTRIBUTES, COLOR, createShape([
        createTerritoryRing(asRingId('r-in'), four('r')), createTerritoryRing(asRingId('r-out'), ['s0', 's1', 's2'].map(asVertexId)),
      ].slice(0, rings)));
      const s = dented().add('H', 1300, cornersOf([14, 14, 16, 16]));
      s.root = project([...s.root.histories.filter((x) => String(x.featureId) !== 'H'),
        hist('R', [{ year: 1300, features: [land(1)], vertices: inner }, { year: 1400, features: [land(2)], vertices: [...inner, ...outer] }])]);
      const before = s.rings(1300);
      expect(before.some((ring) => ring.startsWith('hole 14,14'))).toBe(true);
      s.remove(1100, ['d']);
      expect(s.rings(1200).join()).not.toContain('20,20');
      expect(s.rings(1300)).toEqual(before);
      expect(s.rings(1300).join()).toContain('20,20');
      expectSound(s);
    });

    it('遠くの面情報の土地は組み立てない（土地を組み立てる回数が、遠くの面情報の数で増えない）', () => {
      const builds = (count: number): number => {
        const far = Array.from({ length: count }, (_, i) => {
          const id = `F${String(i)}`;
          const ids = [0, 1, 2].map((k) => `${id}-${String(k)}`);
          const [lon, lat] = [100 + (i % 10) * 5, -60 + Math.floor(i / 10) * 5];
          const named = (dx: number): Named[] => [[ids[0]!, lon + dx, lat], [ids[1]!, lon + 2, lat], [ids[2]!, lon, lat + 2]];
          return hist(id, [1000, 1250, 1300, 1350].map((year, y) => ({ year, features: [leafOf(id, ids)], vertices: verts(named(y / 10)) })));
        });
        const s = dented(far);
        const spy = vi.spyOn(land, 'landOfShape');
        try {
          s.remove(1100, ['d']);
          return spy.mock.calls.length;
        } finally {
          spy.mockRestore();
        }
      };
      const few = builds(1);
      expect(few).toBeGreaterThan(0);
      expect(builds(40)).toBe(few);
    });

    it('角を外すと片の輪郭が交わる年では、角を残して確定する', () => {
      const s = widened().add('S', 1300, [[30, 30], [45, 30], [45, 32], [37, 32], [39, 38], [32, 37], [32, 45], [30, 45]]);
      const before = s.rings(1300);
      s.remove(1100, ['m2']);
      expect(s.rings(1200)).toContain('territory 0,0 0,40 48,0');
      expect(withCorner(s, 1300)).toHaveLength(1);
      expect(s.rings(1300)).toEqual(before);
      expectSound(s);
    });

    it('片から角を外した後の年で、外すとほかの面情報と重なるなら、その年から角を残して確定する', () => {
      const s = widened().add('S', 1300, CUTTER).add('R', 1400, [[34, 33], [39, 38], [38, 33]]);
      const before = s.rings(1400);
      s.remove(1100, ['m2']);
      expect(s.rings(1300)).toContain('territory 32,32 32,40 41.6,32');
      expect(withCorner(s, 1400)).toHaveLength(1);
      expect(s.rings(1400)).toEqual(before);
      expectSound(s);
    });

    it('土地を手放した年に、切り離した片とちょうど同じ形に描いた飛び地は、描いた形のまま残す', () => {
      const s = widened();
      redraw(s, 1300, ['m0', 'm1', 'n', 'm3'], verts([['n', 20, 20]]));
      s.add('S', 1300, CUTTER);
      redraw(s, 1300, ['m0', 'm1', 'n', 'm3'], verts([['m2', 40, 40], ['p', 32, 40], ['q', 41.6, 32]]), ['m2', 'p', 'S3', 'q']);
      const before = s.rings(1300);
      expect(before).toContain('territory 32,32 32,40 40,40 41.6,32');
      s.remove(1100, ['m2']);
      expect(s.rings(1200)).toContain('territory 0,0 0,40 48,0');
      expect(s.rings(1300)).toEqual(before);
      expectSound(s);
    });
  });

  it('途中の年に広げた範囲の中に描いた飛び地は、ほかの角を全部隣と共有していても、描いた形のまま残す', () => {
    const s = new Session();
    redraw(s, 1200, ['m0', 'm1', 'w1', 'w2', 'm2', 'm3'], verts([['w1', 46, 20], ['w2', 70, 20]]));
    const shrunk = ['m0', 'm1', 'n', 'm3'];
    redraw(s, 1300, shrunk, verts([['n', 20, 30]]));
    s.add('B', 1300, [[38, 24], [38, 12], [62, 12], [62, 28], [50, 28], [50, 24]]);
    redraw(s, 1300, shrunk, verts([['m2', 40, 40]]), ['m2', 'B4', 'B5', 'B0']);
    const before = s.rings(1300);
    expect(before.filter((ring) => ring.includes('40,40') && ring.includes('50,28') && ring.includes('50,24') && ring.includes('38,24'))).toHaveLength(1);
    s.remove(1100, ['m2']);
    expect(s.rings(1300)).toEqual(before);
    expect(s.rings(1200).join()).not.toContain('40,40');
    expectSound(s);
  });
});

describe('分かれた形が、より新しい年の歴史の錨にも続くとき（B684）', () => {
  // 1400 年に改名した記録を持つ A を、1200 年に追加した帯が東西に分ける。1200 年と 1400 年の記録は別々に組み
  // 直すので、元の id を持たない西側の部分の id は、年ごとに違う。
  const cut = (): Session => {
    const plain = withLeafShape(A, createShape(A.shape.rings.filter((ring) => ring.id !== asRingId('r-hole'))));
    const bodies = BODIES.filter((v) => !String(v.id).startsWith('h'));
    return new Session(project([hist('A', [
      { year: 1000, features: [plain], vertices: bodies },
      { year: 1400, features: [withAttributes(plain, createBasicAttributes('後の名', 0, 9999))], vertices: bodies },
    ])])).add('S', 1200, cornersOf([16, -5, 18, 45]));
  };
  const pieceOf = (s: Session, corner: string) => s.leafAt(1300)!.shape.rings.find((r) => r.vertexIds.includes(asVertexId(corner)))!;

  for (const [side, corner] of [['西', 'm0'], ['東', 'm2']] as const) {
    it(`${side}の片の角を 1 つ削除すると、より新しい年の同じ片にも反映する`, () => {
      const s = cut();
      const before = s.rings(1300);
      expect(before).toHaveLength(3);
      expect(s.rings(1500)).toEqual(before);
      s.remove(1300, [corner]);
      expect(s.rings(1300)).not.toEqual(before);
      expect(s.rings(1500)).toEqual(s.rings(1300));
      expectSound(s);
    });

    it(`${side}の片をまるごと削除すると、より新しい年の、写しのままの同じ片もなくなる`, () => {
      const s = cut();
      s.remove(1300, pieceOf(s, corner).vertexIds.map(String));
      expect(s.rings(1300)).toHaveLength(2);
      expect(s.rings(1500)).toEqual(s.rings(1300));
      expectSound(s);
    });

    it(`${side}の片をまるごと削除しても、より新しい年に頂点を動かしてある同じ片は変えない`, () => {
      const s = cut();
      s.move('A', 1500, [...verticesAt(s.root, Y(1500)).byId.values()].filter((v) => s.leafAt(1500)!.shape.rings.some((r) => r.vertexIds.includes(v.id)))
        .map((v) => (v.id === asVertexId(corner) ? createVertex(v.id, corner === 'm0' ? { lon: -2, lat: -2 } : { lon: 42, lat: 42 }) : v)));
      const redrawn = s.rings(1500);
      s.remove(1300, pieceOf(s, corner).vertexIds.map(String));
      expect(s.rings(1400)).toEqual(s.rings(1300));
      expect(s.rings(1500)).toEqual(redrawn);
      expectSound(s);
    });
  }
});

describe('入力の順番を入れ替えても同じ地図になる（B682）', () => {
  // 削る面情報を 2 つと、削除する頂点を種から選び、3 つの操作の並べ替えすべてで、すべての年の地図を比べる。削除する
  // 頂点の両隣までの三角形に、削る面情報が掛かる形は入れない（削りでできた角のどれを残すかが順番で変わる）。輪が 2
  // つに分かれる形も入れない。まっすぐな辺の途中の頂点は比べない（削りは、残す地物の辺にも、削った地物の角を
  // 頂点として入れる。土地は変わらない）。輪をまるごと削除するのは、削る面情報がその輪に掛からないときだけ（より
  // 新しい年から輪ごとなくすのは、写しのまま残っている輪だけ）。
  const PLACES: readonly (readonly Box[])[] = [
    [[30, 30, 45, 45], [35, 33, 45, 38], [20, 35, 30, 45], [-5, -5, 3, 3], [22, 22, 28, 28], [12, 12, 20, 20], [7, 7, 12, 25]],
    [[57, 7, 65, 15], [53, -5, 57, 4], [45, -5, 52, 3], [56.5, 3, 65, 6], [45, -5, 65, 5], [30, 5, 45, 9], [25, -5, 45, 4]],
  ];
  const RINGS = { m: BODIES.slice(0, 4), h: BODIES.slice(4, 8), e: BODIES.slice(8) } as const;
  const polygon = (corners: readonly Corner[]): GeoMultiPolygon => [[corners.map(([lon, lat]) => ({ lon, lat }))]];
  const meets = (a: GeoMultiPolygon, b: GeoMultiPolygon): boolean => {
    const common = intersection(a, b);
    if (!isOk(common)) throw new Error('共通部分を計算できない');
    return !isMultiPolygonEmpty(common.result);
  };
  const permutations = <T,>(list: readonly T[]): T[][] =>
    list.length === 0 ? [[]] : list.flatMap((x, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest]));

  it('2 つの面情報の追加（A を削る）と、A の頂点の削除を、どの順に行っても同じ', () => {
    let single = 0;
    let whole = 0;
    for (let seed = 1; seed <= 100; seed += 1) {
      const next = rng(seed);
      const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
      const boxes = PLACES.map((list) => pick(list));
      const which = pick(['m', 'h', 'e'] as const);
      const ring = RINGS[which];
      // 本土の角は、削除しても穴が外へ出ない北東の角だけを選ぶ。
      const i = which === 'm' ? 2 : Math.floor(next() * 4);
      const corner = polygon([3, 0, 1].map((k) => { const { lon, lat } = ring[(i + k) % 4]!.coordinate; return [lon, lat] as const; }));
      const hits = (land: GeoMultiPolygon): boolean => boxes.some((box) => meets(polygon(cornersOf(box)), land));
      const one = next() < 0.6 && !hits(corner);
      if (!one && hits(polygon(ring.map(({ coordinate: { lon, lat } }) => [lon, lat] as const)))) continue;
      const ids = (one ? [ring[i]!] : ring).map((v) => String(v.id));
      if (one) single += 1;
      else whole += 1;
      const [first, second] = [pick([1200, 1300, 1500]), pick([1200, 1300, 1500])];
      const ops: ((s: Session) => Session)[] = [
        (s) => s.add('B', first, cornersOf(boxes[0]!)),
        (s) => s.add('C', second, cornersOf(boxes[1]!)),
        (s) => s.remove(1150, ids),
      ];
      const maps = permutations(ops).map((order) => mapOf(order.reduce((s, op) => op(s), new Session()), true));
      for (const map of maps) expect(map, `種 ${String(seed)}`).toEqual(maps[0]);
    }
    expect(single).toBeGreaterThan(8);
    expect(whole).toBeGreaterThan(8);
  });
});
