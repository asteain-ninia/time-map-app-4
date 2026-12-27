// B682: 重なりの解決・分割・穴あけは、削った（分けた・穴をあけた）地物の輪に、元の輪の id を残す
// （決まりは `domain/promotion/ring-identity.ts` の頭の注記）。頂点の削除は、より新しい年の歴史の錨の同じ id の輪に
// 反映するので（技術方針 §6.22）、id を付け直すと、操作の順で地図が変わる。
//
// 画面と同じ確定の束ね（`startProcess` と、重なりの解決の［適用］）を通す。
//
//   npx vitest run src/ui/consistency-binding.kept-rings.test.tsx
import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { rng } from '../domain/deletion/fixtures';
import { drillRegion, toEditProposal as toDrillEditProposal } from '../domain/drill/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { createLeafFeature, isDirectDomainLeaf, withAttributes, withLeafShape, type LeafFeature } from '../domain/feature';
import { intersection, isMultiPolygonEmpty, isOk, type GeoMultiPolygon } from '../domain/geometry/index';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { createVertex, getVertex, type Vertex } from '../domain/vertex';
import { createVertexReuseCheck } from '../domain/vertex-reuse';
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
import { Y, aggOf, calendar, hist, issues, leafOf, project, reopen, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP } from './property/contracts';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { buildVertexDeletePlan } from './vertex-delete';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const ATTRIBUTES = createBasicAttributes('名', 0, 9999);
type Corner = readonly [lon: number, lat: number];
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

/** 画面の真似: 確定済みの根を 1 つ持ち、番号を通しで振る。重なりを聞かれたら、後から描いた・できた地物を残す。 */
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
    const result = executeSplit(target, store, createOpenKnifeLine([{ lon, lat: -5 }, { lon, lat: 45 }]));
    if (result === undefined) throw new Error('分けられない線');
    // 飛び地は続く側に付くので、本土（経度 40 まで）の片で選ぶ。
    const inherit = result.pieces!.findIndex(({ area }) => area.flat(2).some((c) => (keep === 'east' ? c.lon > lon && c.lon <= 40 : c.lon < lon)));
    return this.commit(createLiveKnifeBinding(this.access), toEditProposal(assembleSplitProposal({
      target, store: store.byId, result, choice: createInheritanceChoiceAt(inherit),
      nonInherited: { attributes: ATTRIBUTES, color: COLOR }, ids: this.shapeIds(),
      reusable: createVertexReuseCheck(this.root.histories, Y(year), calendar),
    }), Y(year)));
  }
  drill(year: number, region: readonly Corner[]): this {
    const drilled = drillRegion({
      target: this.leafAt(year)!, store: verticesAt(this.root, Y(year)), region: region.map(([lon, lat]) => ({ lon, lat })),
      editBaseTime: Y(year), newProperties: { attributes: ATTRIBUTES, color: COLOR }, ids: this.shapeIds(),
      reusable: createVertexReuseCheck(this.root.histories, Y(year), calendar),
    });
    if (drilled.status !== 'drilled') throw new Error(`穴あけできない: ${drilled.message}`);
    return this.commit(createLiveDrillBinding(this.access), toDrillEditProposal(drilled.proposal, drilled.anchorTime));
  }
  /**
   * その年の A の輪（種類と座標。輪の並び・始まりの頂点・回る向きによらない）。居なければ空。`bends` なら、まっすぐな
   * 辺の途中の頂点を入れない。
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
      // 輪ごとなくす削除を反映するのは、写しのまま残っている輪だけ。削られた飛び地は次の検査で見る。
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
  // 操作の順ではなく、同じ片が続く年に反映されるかを見る。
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
    // 直轄領になっている間に飛び地の角を動かすので、戻した面は、前の 1 枚の面の形をそのまま使えない。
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
  /** 1300 年に、本土の角 m2 を内側の k に替え、m2 を角に使う飛び地を描く。飛び地は、1300 年より前の本土と少し重なる。 */
  const drawIsland = (s: Session): Session => {
    const bodies = verts([['m2', 40, 40], ['k', 20, 30], ['x1', 50, 40], ['x2', 50, 50], ['x3', 38, 50], ['x4', 38, 38]]);
    const leaf = s.leafAt(1300)!;
    const rings = leaf.shape.rings.map((r) => (r.id === asRingId('r-main') ? createTerritoryRing(r.id, SHRUNK.map(asVertexId)) : r));
    const feature = withLeafShape(leaf, createShape([...rings, createTerritoryRing(asRingId('r-island'), ISLAND.map(asVertexId))]));
    const others = [...verticesAt(s.root, Y(1300)).byId.values()].filter((v) => !bodies.some((b) => b.id === v.id));
    return s.reshape(1300, feature, [...others, ...bodies]);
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

  it('重なりの解決で角だけが切り離された片からは、これまでどおり角を外す', () => {
    const s = new Session().add('S', 1300, [[30, 30], [41, 30], [41, 32], [32, 32], [32, 41], [30, 41]]);
    expect(s.rings(1300)).toContain('territory 32,32 32,40 40,40 40,32');
    s.remove(1100, ['m2']);
    expect(s.rings(1300)).toContain('territory 32,32 32,40 40,32');
    expectSound(s);
  });

  it('途中の年に広げた範囲の中に描いた飛び地は、ほかの角を全部隣と共有していても、描いた形のまま残す', () => {
    const s = new Session();
    const redraw = (year: number, main: readonly string[], more: readonly Vertex[], drawn: readonly string[] = []): void => {
      const leaf = s.leafAt(year)!;
      const rings = leaf.shape.rings.map((r) => (r.id === asRingId('r-main') ? createTerritoryRing(r.id, main.map(asVertexId)) : r));
      const added = drawn.length === 0 ? [] : [createTerritoryRing(asRingId('r-drawn'), drawn.map(asVertexId))];
      s.reshape(year, withLeafShape(leaf, createShape([...rings, ...added])), [...verticesAt(s.root, Y(year)).byId.values(), ...more]);
    };
    redraw(1200, ['m0', 'm1', 'w1', 'w2', 'm2', 'm3'], verts([['w1', 46, 20], ['w2', 70, 20]]));
    const shrunk = ['m0', 'm1', 'n', 'm3'];
    redraw(1300, shrunk, verts([['n', 20, 30]]));
    s.add('B', 1300, [[38, 24], [38, 12], [62, 12], [62, 28], [50, 28], [50, 24]]);
    redraw(1300, shrunk, verts([['m2', 40, 40]]), ['m2', 'B4', 'B5', 'B0']);
    const before = s.rings(1300);
    expect(before.filter((ring) => ring.includes('40,40') && ring.includes('50,28') && ring.includes('50,24') && ring.includes('38,24'))).toHaveLength(1);
    s.remove(1100, ['m2']);
    expect(s.rings(1300)).toEqual(before);
    expect(s.rings(1200).join()).not.toContain('40,40');
    expectSound(s);
  });
});

describe('分かれた形が、より新しい年の歴史の錨にも続くとき（B684）', () => {
  // 1400 年に改名した記録を持つ A を、1200 年に追加した帯が東西に分ける。1200 年と 1400 年の記録は別々に組み直すので、
  // 元の id を持たない西の片の id は、年ごとに違う。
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
  // 削る面情報を 2 つと、削除する頂点を種から選び、3 つの操作の並べ替えの全部で、全部の年の地図を比べる。
  // 削除する頂点の両隣までの三角形に、削る面情報が掛かる形は入れない（削りでできた角のどれを残すかが順番で変わる）。輪が 2 つに
  // 分かれる形も入れない。まっすぐな辺の途中の頂点は比べない
  // （削りは、残す地物の辺にも、削った地物の角を頂点として入れる。土地は変わらない）。輪をまるごと削除するのは、
  // 削る面情報がその輪に掛からないときだけ（より新しい年から輪ごとなくすのは、写しのまま残っている輪だけ）。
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
