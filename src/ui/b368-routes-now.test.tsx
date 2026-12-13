// B368 の S0: 境を 1 本に保つために、ほかの面情報へ形を変えずに頂点を入れる・付け替える・落とす経路の、今の動き。
// 計画 `docs/ui-redesign/案/実装計画-2026-12-11-B368.md` の §1.2 の経路ごとに、確定の後の「ほかの面情報の歴史の錨の
// 始まりの並び」と「共有頂点でつながっていない境の行」（`detectUnsharedSeamInconsistencies`）を固定する。
//
// 経路 1・2（分割・穴あけの切り口）は S2 で部品（`src/domain/editing/shape-neutral-vertex.ts`）へ寄せたので、
// 「増えない」の期待を持つ。**ほかの経路で固定するのは今の作り（ほかの面情報に歴史の錨が 1 本増える）**で、所有者の
// 答え（2026-12-11: 増やさない）とは違う。S3 以降の段で経路を部品へ寄せるたびに、その経路の題の期待を「増えない」へ
// 書き換える（題に「S3 で寄せた」などと書く）。題の頭の「経路 N」は計画 §1.2 の番号（段の班が grep で引く）。
//
// 画面と同じ確定の束ね（`createLiveKnifeBinding` などの `startProcess`・`applyResolutionsFor`）を通す。
//
//   npx vitest run src/ui/b368-routes-now.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { editFeatureInterval, endRunAt } from '../domain/affiliation/interval-edit';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { drillRegion, toEditProposal as toDrillEditProposal } from '../domain/drill/index';
import {
  createAggregateFeature,
  createLeafFeature,
  isDirectDomainLeaf,
  withLeafShape,
  type LeafFeature,
} from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import { buildForest } from '../domain/hierarchy/forest';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import {
  checkConsistency,
  detectUnsharedSeamInconsistencies,
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type FeatureHistory,
} from '../domain/persistence/index';
import { detectTerminalOverlaps } from '../domain/spatial/overlap';
import { extractTerminalShapes } from '../domain/spatial/terminals';
import { dropReleasedDirectDomainVertices } from '../domain/promotion/direct-domain-released';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createVertexReuseCheck } from '../domain/vertex-reuse';
import {
  createLiveAddBinding,
  createLiveDrillBinding,
  createLiveKnifeBinding,
  createLiveShapeEditBinding,
  createVertexDeleteBinding,
  type DomainRoot,
} from './consistency-binding';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { buildVertexDeletePlan } from './vertex-delete';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = timePointYear;
const c = createCoordinate;

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 面 `id`。`points` は `[頂点の id, 経度, 緯度]`（同じ id を渡した面どうしは、その頂点を共有する）。 */
function face(id: string, points: readonly (readonly [string, number, number])[], parent?: string, name = id): Face {
  const vertices = points.map(([vid, lon, lat]) => createVertex(asVertexId(vid), c(lon, lat)));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
  return { feature, vertices };
}

/** 四角 (w..e)×(s..n)。角の頂点の id は座標から決める（隣り合う四角は同じ角を同じ id で引く）。 */
function box(id: string, w: number, e: number, s: number, n: number, parent?: string, name = id): Face {
  const corner = (x: number, y: number): readonly [string, number, number] => [`g${String(x)}_${String(y)}`, x, y];
  return face(id, [corner(w, s), corner(e, s), corner(e, n), corner(w, n)], parent, name);
}

/** 地物の歴史。`records` は `[開始年, 面]`（最後の記録に終わりは無い。`end` で最後の記録に終わりを付ける）。 */
function history(records: readonly (readonly [number, Face])[], end?: number): FeatureHistory {
  const id = records[0]![1].feature.id;
  return {
    featureId: id,
    series: {
      entries: records.map(([year, f], i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`anc-${String(id)}-${String(year)}`), {
            features: [f.feature],
            vertices: createVertexStore(f.vertices),
          }),
          Y(year),
          i + 1 < records.length ? Y(records[i + 1]![0]) : end === undefined ? null : Y(end),
        ),
      ),
    },
  };
}

const project = (histories: readonly FeatureHistory[]): DomainRoot => ({
  histories,
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
});

type Resolution = { conflictId: string; priorityFeatureId: FeatureId; adjustFeatureId: FeatureId };

/** 分割・穴あけの競合解決では、新しくできた地物（id が `k-`・`d-` で始まる）を優先する。 */
const preferMade = (a: FeatureId, b: FeatureId): FeatureId => (/^(k|d)-/.test(String(a)) ? a : b);

/** 画面の真似: 確定済みの根を 1 つ持ち、id を通しで振る。 */
class Session {
  root: DomainRoot;
  private n = 0;
  private readonly access = {
    getRoot: () => this.root,
    nextVertexId: () => asVertexId(`nv-${String((this.n += 1))}`),
    nextRingId: () => asRingId(`nr-${String((this.n += 1))}`),
  };
  constructor(histories: readonly FeatureHistory[]) {
    this.root = project(histories);
  }
  /** 競合解決のダイアログが出たら、`prefer` の地物を優先にして解く（渡さなければ、出たら失敗）。 */
  private commit<P>(
    binding: {
      startProcess: (p: P) => ProcessResult<DomainRoot>;
      applyResolutionsFor: (p: P) => (r: Resolution[]) => ProcessResult<DomainRoot>;
    },
    proposal: P,
    prefer?: (a: FeatureId, b: FeatureId) => FeatureId,
  ): void {
    let res = binding.startProcess(proposal);
    if (res.status === PROCESS_STATUS.ConflictsPending && prefer !== undefined) {
      res = binding.applyResolutionsFor(proposal)(
        res.conflicts.map((conflict) => {
          const keep = prefer(conflict.a.featureId, conflict.b.featureId);
          return {
            conflictId: conflict.id,
            priorityFeatureId: keep,
            adjustFeatureId: keep === conflict.a.featureId ? conflict.b.featureId : conflict.a.featureId,
          };
        }),
      );
    }
    if (res.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${JSON.stringify(res).slice(0, 300)}`);
    this.root = res.state;
  }
  private leafAt(year: number, id: string): LeafFeature {
    const f = featuresAt(this.root, Y(year)).find((x) => x.id === asFeatureId(id));
    if (f?.kind !== 'leaf') throw new Error(`${id} は ${String(year)} 年に面情報として居ない`);
    return f;
  }
  /** 刃物: `year` 年に `owner` を `line` で分ける（最初の片を継ぐ）。 */
  split(year: number, owner: string, line: readonly WorldCoordinate[]): void {
    const t = Y(year);
    const target = this.leafAt(year, owner);
    const result = executeSplit(target, verticesAt(this.root, t), createOpenKnifeLine([...line]));
    if (result === undefined) throw new Error('分けられない線');
    const proposal = assembleSplitProposal({
      target,
      store: verticesAt(this.root, t).byId,
      result,
      choice: createInheritanceChoiceAt(0),
      nonInherited: { attributes: createBasicAttributes('片', 0, 9999), color: COLOR },
      ids: {
        nextFeatureId: () => asFeatureId(`k-${String((this.n += 1))}`),
        nextVertexId: this.access.nextVertexId,
        nextRingId: this.access.nextRingId,
      },
      reusable: createVertexReuseCheck(this.root.histories, t, calendar),
    });
    this.commit(createLiveKnifeBinding(this.access), toEditProposal(proposal, t), preferMade);
  }
  /** 穴あけ: `year` 年に `owner` へ範囲 `region` の穴をあける。 */
  drill(year: number, owner: string, region: readonly WorldCoordinate[]): void {
    const t = Y(year);
    const drilled = drillRegion({
      target: this.leafAt(year, owner),
      store: verticesAt(this.root, t),
      region,
      editBaseTime: t,
      newProperties: { attributes: createBasicAttributes('穴', 0, 9999), color: COLOR },
      ids: {
        nextFeatureId: () => asFeatureId(`d-${String((this.n += 1))}`),
        nextVertexId: this.access.nextVertexId,
        nextRingId: this.access.nextRingId,
      },
      reusable: createVertexReuseCheck(this.root.histories, t, calendar),
    });
    if (drilled.status !== 'drilled') throw new Error(`穴あけできない: ${drilled.message}`);
    this.commit(createLiveDrillBinding(this.access), toDrillEditProposal(drilled.proposal, drilled.anchorTime), preferMade);
  }
  /** 面情報を描き足す。競合解決のダイアログが出たら `priority` を優先する。 */
  add(year: number, added: Face, priority?: string): void {
    const proposal = createEditProposal(added.feature.id, Y(year), {
      feature: added.feature,
      vertices: added.vertices,
      sharedCandidateIds: new Map<never, never>(),
    });
    this.commit(
      createLiveAddBinding(this.access),
      proposal,
      priority === undefined ? undefined : (a, b) => (a === asFeatureId(priority) ? a : b === asFeatureId(priority) ? b : a),
    );
  }
  /** 「頂点」の道具: `year` 年に `owner` の辺 start–end の途中へ頂点を足す（辺の上から動かさない）。 */
  addVertexOnEdge(year: number, owner: string, start: string, end: string, at: WorldCoordinate): string {
    const target = this.leafAt(year, owner);
    const ring = target.shape.rings[0]!;
    const i = ring.vertexIds.findIndex((id, k) => {
      const next = ring.vertexIds[(k + 1) % ring.vertexIds.length];
      return (id === asVertexId(start) && next === asVertexId(end)) || (id === asVertexId(end) && next === asVertexId(start));
    });
    if (i < 0) throw new Error('辺が無い');
    const added = createVertex(asVertexId(`nv-${String((this.n += 1))}`), at);
    const ids = [...ring.vertexIds.slice(0, i + 1), added.id, ...ring.vertexIds.slice(i + 1)];
    const edited = withLeafShape(target, createShape([createTerritoryRing(ring.id, ids), ...target.shape.rings.slice(1)]));
    this.commit(
      createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.VertexAdd),
      createEditProposal(target.id, Y(year), {
        feature: edited,
        vertices: [added],
        edgeInsert: { startVertexId: ring.vertexIds[i]!, endVertexId: ring.vertexIds[(i + 1) % ring.vertexIds.length]!, vertexId: added.id },
      }),
    );
    return String(added.id);
  }
  /** 頂点の削除: `year` 年に `owner` の頂点を 1 つ削除する。 */
  deleteVertex(year: number, owner: string, vertex: string): void {
    const plan = buildVertexDeletePlan(
      { getRoot: () => this.root, getTime: () => Y(year) },
      { ownerFeatureId: asFeatureId(owner), vertexIds: new Set([asVertexId(vertex)]) },
    );
    if (plan === null || plan.kind === 'refused') throw new Error(`削除できない: ${JSON.stringify(plan)}`);
    this.commit(createVertexDeleteBinding(this.access), createEditProposal(plan.featureId, Y(year), plan.snapshot));
  }
  /** 地物 `id` の歴史の錨の始まりの年。 */
  starts(id: string): number[] {
    const h = this.root.histories.find((x) => x.featureId === asFeatureId(id));
    if (h === undefined) throw new Error(`${id} の履歴が無い`);
    return h.series.entries.map((e) => (e.start as { year: number }).year);
  }
  /** その年に地物 `id` が (lon, lat) に引く頂点の id。 */
  idAt(year: number, id: string, lon: number, lat: number): string | undefined {
    const f = featuresAt(this.root, Y(year)).find((x) => x.id === asFeatureId(id));
    if (f?.kind !== 'leaf') return undefined;
    const store = verticesAt(this.root, Y(year));
    for (const ring of f.shape.rings) {
      for (const vid of ring.vertexIds) {
        const p = getVertex(store, vid)?.coordinate;
        if (p !== undefined && Math.abs(p.lon - lon) < 1e-9 && Math.abs(p.lat - lat) < 1e-9) return String(vid);
      }
    }
    return undefined;
  }
  /** 共有頂点でつながっていない境の行（`detail:地物の id,…@年`）。 */
  seams(): string[] {
    return detectUnsharedSeamInconsistencies(this.root.histories, calendar).map(
      (i) => `${i.detail ?? ''}:${i.featureIds.map(String).sort().join(',')}@${String(i.atTime?.year)}`,
    );
  }
  /** 全部の年（錨の切れ目）の面情報どうしの重なりの組（`a×b@年`）。 */
  overlaps(): string[] {
    const out: string[] = [];
    for (const t of distinctAnchorTimes(this.root.histories, calendar)) {
      const terminals = extractTerminalShapes(buildForest(featuresAt(this.root, t)), verticesAt(this.root, t));
      for (const p of detectTerminalOverlaps(terminals)) out.push(`${[String(p.a), String(p.b)].sort().join('×')}@${String(t.year)}`);
    }
    return out;
  }
  /** 保存して開き直したときのデータ整合性チェックの行（修復を聞かれる形）。 */
  reloadIssues(): string[] {
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(this.root))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) return [`parse:${String(parsed.outcome)}`];
    return checkConsistency(manifestToProject(parsed.manifest), calendar).inconsistencies.map((i) => `${String(i.kind)}:${String(i.detail)}`);
  }
  /** 直轄領の id（1 つだけの材料）。 */
  directDomain(): string {
    for (const h of this.root.histories) {
      for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) if (isDirectDomainLeaf(f)) return String(f.id);
    }
    throw new Error('直轄領が無い');
  }
}

// 材料: E（0..10 × 0..10）と B（10..20 × 0..10）が辺 (10,0)–(10,10) を共有する（B347 の格子の 2 枚）。
const E0 = box('E', 0, 10, 0, 10);
const B0 = box('B', 10, 20, 0, 10);

describe('B368 S2 — 経路 1・2 は寄せた後の動き: ほかの面情報の歴史の錨は増えず、切り口は前の年の錨にも入る', () => {
  it('経路 1 分割の切り口: 2500 年に E を (10,5) で切ると、B の錨は [0] のまま。0〜2500 年も B と E は切り口を同じ頂点で引き、T 字が無い', () => {
    const s = new Session([history([[0, E0]]), history([[0, B0]])]);
    s.split(2500, 'E', [c(-1, 5), c(11, 5)]);
    expect(s.starts('B')).toEqual([0]);
    expect(s.starts('E')).toEqual([0, 2500]);
    const cut = s.idAt(2500, 'B', 10, 5);
    expect(cut).toBeDefined();
    expect(s.idAt(2500, 'E', 10, 5)).toBe(cut);
    expect(s.idAt(1000, 'B', 10, 5)).toBe(cut);
    expect(s.idAt(1000, 'E', 10, 5)).toBe(cut);
    expect(s.seams()).toEqual([]);
  });

  it('経路 1 分割の切り口: B が 2000 年にも錨を持つと [0, 2000] のまま。どちらの錨にも切り口が入る', () => {
    const s = new Session([history([[0, E0]]), history([[0, B0], [2000, box('B', 10, 20, 0, 10, undefined, '改名後の B')]])]);
    s.split(2500, 'E', [c(-1, 5), c(11, 5)]);
    expect(s.starts('B')).toEqual([0, 2000]);
    const cut = s.idAt(2500, 'B', 10, 5);
    expect(cut).toBeDefined();
    for (const year of [1000, 2200]) expect(s.idAt(year, 'B', 10, 5), `${String(year)} 年`).toBe(cut);
    expect(s.seams()).toEqual([]);
  });

  it('経路 2 穴あけの範囲の点が共有辺の途中に乗る: 1200 年に E へ (10,2) を含む穴をあけると、B の錨は [0] のまま。1000 年も B と E は (10,2) を同じ頂点で引く', () => {
    const s = new Session([history([[0, E0]]), history([[0, B0]])]);
    s.drill(1200, 'E', [c(4, 2), c(10, 2), c(7, 8)]);
    expect(s.starts('B')).toEqual([0]);
    const cut = s.idAt(1200, 'B', 10, 2);
    expect(cut).toBeDefined();
    expect(s.idAt(1000, 'B', 10, 2)).toBe(cut);
    expect(s.idAt(1000, 'E', 10, 2)).toBe(cut);
    expect(s.seams()).toEqual([]);
  });

  it('B347 の例が起きない: 分割は隣に歴史の錨を足さないので、利用者が消せる「足した錨」が無く、切り口は B の 0 年の錨にある', () => {
    const s = new Session([history([[0, E0]]), history([[0, B0]])]);
    s.split(2500, 'E', [c(-1, 5), c(11, 5)]);
    // B347 は「隣に足された 2500 年の錨を利用者が削除すると、0 年の錨が切り口を持たず T 字に戻る」形。
    expect(s.starts('B')).toEqual([0]);
    expect(s.idAt(3000, 'B', 10, 5)).toBe(s.idAt(3000, 'E', 10, 5));
    expect(s.seams()).toEqual([]);
  });
});

describe('B368 S2 — 斜めの辺の切り口: 前の年へ入れると重なりができるなら、押した年に錨を立てる今までの書き方にする（進め役の仮決定。S3 の審査の V1・V3〜V5）', () => {
  // K の東の辺 a (10,0) – b (13,7) は斜め。N は 1100 年（V4 では 1300 年）から K の東に居て、辺 a–b を同じ頂点で
  // 共有する。W は前の年に K の東に居て、辺 a–b を同じ頂点では共有しない。1500 年に K を y=2 で分けると、切り口
  // (10+6/7, 2) は目盛りに丸めて辺の線からわずかに外へ出る。前の年の K の錨（0 年から効く）に入れると、その年の W と
  // 重なる。
  const K = face('K', [['k0', 0, 0], ['a', 10, 0], ['b', 13, 7], ['k3', 0, 7]]);
  const N = face('N', [['a', 10, 0], ['n1', 20, 0], ['n2', 20, 7], ['b', 13, 7]]);
  const W1 = face('W', [['w0', 10, 0], ['w1', 20, 0], ['w2', 20, 7], ['w3', 13, 7]]);
  const cases: readonly { name: string; nFrom: number; make: () => Session }[] = [
    {
      name: 'V1 W は境の角を別の id（同じ座標）で持ち、0〜1000 年だけ居る',
      nFrom: 1100,
      make: () => new Session([history([[0, K]]), history([[1100, N]]), history([[0, W1]], 1000)]),
    },
    {
      name: 'V3 W を画面と同じ確定（描き足す）で 0 年に描き、1000 年に終わらせる',
      nFrom: 1100,
      make: () => {
        const s = new Session([history([[0, K]])]);
        s.add(0, W1);
        const w = s.root.histories.find((h) => h.featureId === asFeatureId('W'))!;
        const ended = editFeatureInterval(
          s.root.histories,
          asFeatureId('W'),
          (series) => endRunAt(series, asFeatureId('W'), w.series.entries[0]!.anchor.id, Y(1000), calendar),
          calendar,
        );
        if (!ended.ok) throw new Error('終わらせられない');
        s.root = { ...s.root, histories: [...ended.histories, history([[1100, N]])] };
        return s;
      },
    },
    {
      name: 'V4 W は終わらず、1200 年の錨で西の辺を東へ (17, …) に動かす',
      nFrom: 1300,
      make: () =>
        new Session([
          history([[0, K]]),
          history([[1300, N]]),
          history([[0, W1], [1200, face('W', [['w0', 17, 0], ['w1', 20, 0], ['w2', 20, 7], ['w3', 17, 7]])]], 1300),
        ]),
    },
    {
      name: 'V5 W は角 a を K と共有し、W の西の辺 a–(16,14) の途中に K の角 b が乗る（T 字）。0〜1000 年だけ居る',
      nFrom: 1100,
      make: () => new Session([history([[0, K]]), history([[1100, N]]), history([[0, face('W', [['a', 10, 0], ['w1', 20, 0], ['w2', 20, 14], ['w3', 16, 14]])]], 1000)]),
    },
  ];
  it.each(cases)('分割 $name: 前の年に重なりができず、開き直しても修復を聞かれない。N に 1500 年の錨が立つ', ({ make, nFrom }) => {
    const s = make();
    const before = s.overlaps();
    s.split(1500, 'K', [c(-1, 2), c(12, 2)]);
    expect(s.overlaps()).toEqual(before);
    expect(s.reloadIssues()).toEqual([]);
    expect(s.starts('N')).toEqual([nFrom, 1500]);
    const cut = s.idAt(1500, 'N', 10.8571429, 2);
    expect(cut).toBeDefined();
    expect(s.idAt(1500, 'K', 10.8571429, 2)).toBe(cut);
    expect(s.idAt(0, 'K', 10.8571429, 2)).toBeUndefined();
  });

  it('対照: W が居なければ、同じ分割は N にも K の前の年の錨にも錨を挿さずに切り口を入れる', () => {
    const s = new Session([history([[0, K]]), history([[1100, N]])]);
    s.split(1500, 'K', [c(-1, 2), c(12, 2)]);
    expect(s.starts('N')).toEqual([1100]);
    const cut = s.idAt(1500, 'N', 10.8571429, 2);
    expect(cut).toBeDefined();
    expect(s.idAt(1200, 'N', 10.8571429, 2)).toBe(cut);
    expect(s.idAt(0, 'K', 10.8571429, 2)).toBe(cut);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('穴あけ V1: 斜めの辺の上に範囲の点をちょうど置くことはできない（辺の線の上の浮動小数の点は「内部に収まっていない」と断られ、わずかに内側の点は切り口にならない）。内側の点では隣も前の年の錨も触らず、重なりもできない', () => {
    const s = cases[0]!.make();
    expect(() => s.drill(1500, 'K', [c(10 + 6 / 7, 2), c(8, 3), c(8, 1)])).toThrow(/穴あけできない/);
    const before = s.overlaps();
    s.drill(1500, 'K', [c(10.8571428, 2), c(8, 3), c(8, 1)]);
    expect(s.starts('N')).toEqual([1100]);
    expect(s.idAt(0, 'K', 10.8571428, 2)).toBeUndefined();
    expect(s.overlaps()).toEqual(before);
    expect(s.reloadIssues()).toEqual([]);
  });
});

describe('B368 S2 — S2 の審査の材料: 前の年に重なり・前の版に無い T 字を作らず、開き直しても修復を聞かれない', () => {
  const K = face('K', [['k0', 0, 0], ['a', 10, 0], ['b', 13, 7], ['k3', 0, 7]]);
  const N = face('N', [['a', 10, 0], ['n1', 20, 0], ['n2', 20, 7], ['b', 13, 7]]);
  const W1 = face('W', [['w0', 10, 0], ['w1', 20, 0], ['w2', 20, 7], ['w3', 13, 7]]);
  const aggregateHistory = (id: string, children: readonly string[], from: number, end?: number): FeatureHistory => {
    const agg = createAggregateFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), COLOR, children.map((x) => asFeatureId(x)));
    return {
      featureId: asFeatureId(id),
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId(`anc-${id}-${String(from)}`), { features: [agg], vertices: createVertexStore([]) }),
            Y(from),
            end === undefined ? null : Y(end),
          ),
        ],
      },
    };
  };
  /** 直轄領の印を持つ面（上位領域 `parent`）。 */
  const directFace = (id: string, points: readonly (readonly [string, number, number])[], parent: string): Face => {
    const vertices = points.map(([vid, lon, lat]) => createVertex(asVertexId(vid), c(lon, lat)));
    const feature = createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(id, 0, 9999),
      COLOR,
      createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
      { parentId: asFeatureId(parent), directDomain: true },
    );
    return { feature, vertices };
  };
  const S = face('S', [['s0', 70, 0], ['s1', 80, 0], ['s2', 80, 7], ['s3', 70, 7]], 'P');
  const Dfar = directFace('D', [['e0', 50, 0], ['e1', 60, 0], ['e2', 60, 7], ['e3', 50, 7]], 'P');
  /** 押した年（1500 年）より前の年の T 字の行（押した年からは、今までの書き方でも同じ行が出る）。 */
  const tRows = (rows: readonly string[]): string[] =>
    rows.filter((r) => r.startsWith('t-junction') && Number(r.slice(r.lastIndexOf('@') + 1)) < 1500);

  const probes: readonly { name: string; make: () => Session; op: (s: Session) => void; then?: (s: Session) => void }[] = [
    {
      name: 'P-A W は 500〜1000 年だけ居る（K の錨の始まりでない年に重なりが出る）',
      make: () => new Session([history([[0, K]]), history([[1100, N]]), history([[500, W1]], 1000)]),
      op: (s) => s.split(1500, 'K', [c(-1, 2), c(12, 2)]),
      then: (s) => expect(s.starts('N')).toEqual([1100, 1500]),
    },
    {
      name: 'P-B W は集約地物 P の下位領域（0〜1000 年）',
      make: () =>
        new Session([
          history([[0, K]]),
          history([[1100, N]]),
          history([[0, face('W', [['w0', 10, 0], ['w1', 20, 0], ['w2', 20, 7], ['w3', 13, 7]], 'P')]], 1000),
          history([[0, face('W2', [['x0', 20, 0], ['x1', 30, 0], ['x2', 30, 7], ['x3', 20, 7]], 'P')]], 1000),
          aggregateHistory('P', ['W', 'W2'], 0, 1000),
        ]),
      op: (s) => s.split(1500, 'K', [c(-1, 2), c(12, 2)]),
    },
    {
      name: 'P-C 経度 ±180 をまたぐ斜めの辺 a (178,0)–b (-178,7)',
      make: () =>
        new Session([
          history([[0, face('K', [['k0', 170, 0], ['a', 178, 0], ['b', -178, 7], ['k3', 170, 7]])]]),
          history([[1100, face('N', [['a', 178, 0], ['n1', -170, 0], ['n2', -170, 7], ['b', -178, 7]])]]),
          history([[0, face('W', [['w0', 178, 0], ['w1', -170, 0], ['w2', -170, 7], ['w3', -178, 7]])]], 1000),
        ]),
      op: (s) => s.split(1500, 'K', [c(169, 5), c(181.5, 5)]),
    },
    {
      name: 'P-C2 経度 ±180 をまたぐ斜めの辺で y=6',
      make: () =>
        new Session([
          history([[0, face('K', [['k0', 170, 0], ['a', 178, 0], ['b', -178, 7], ['k3', 170, 7]])]]),
          history([[1100, face('N', [['a', 178, 0], ['n1', -170, 0], ['n2', -170, 7], ['b', -178, 7]])]]),
          history([[0, face('W', [['w0', 178, 0], ['w1', -170, 0], ['w2', -170, 7], ['w3', -178, 7]])]], 1000),
        ]),
      op: (s) => s.split(1500, 'K', [c(169, 6), c(182, 6)]),
    },
    {
      name: 'P-H 曲がるのは隣 N（K は 1100 年から、N は 0 年から）。W は西側に 0〜1000 年',
      make: () =>
        new Session([
          history([[1100, K]]),
          history([[0, N]]),
          history([[0, face('W', [['w0', 0, 0], ['wa', 10, 0], ['wb', 13, 7], ['w3', 0, 7]])]], 1000),
        ]),
      op: (s) => s.split(1500, 'K', [c(-1, 1), c(12, 1)]),
    },
    {
      name: 'P-L N が 2000 年にも錨を持つ: 戻した辺の切り口は後ろの錨にも入る',
      make: () =>
        new Session([
          history([[0, K]]),
          history([[1100, N], [2000, face('N', [['a', 10, 0], ['n1', 20, 0], ['n2', 20, 7], ['b', 13, 7]], undefined, 'N 改名')]]),
          history([[0, W1]], 1000),
        ]),
      op: (s) => s.split(1500, 'K', [c(-1, 2), c(12, 2)]),
      then: (s) => {
        expect(s.starts('N')).toEqual([1100, 1500, 2000]);
        const cut = s.idAt(1500, 'N', 10.8571429, 2);
        expect(cut).toBeDefined();
        expect(s.idAt(2500, 'N', 10.8571429, 2)).toBe(cut);
      },
    },
    {
      name: 'P-M 1 本の線が斜めの辺（W あり）と軸の辺（M と共有）を両方切る: 戻すのは斜めの辺だけで、M の錨は増えない',
      make: () =>
        new Session([
          history([[0, K]]),
          history([[1100, N]]),
          history([[0, W1]], 1000),
          history([[0, face('M', [['m0', -10, 0], ['k0', 0, 0], ['k3', 0, 7], ['m3', -10, 7]])]]),
        ]),
      op: (s) => s.split(1500, 'K', [c(-1, 2), c(12, 2)]),
      then: (s) => {
        expect(s.starts('M')).toEqual([0]);
        expect(s.starts('N')).toEqual([1100, 1500]);
        expect(s.idAt(0, 'M', 0, 2)).toBe(s.idAt(0, 'K', 0, 2));
      },
    },
    {
      name: 'P-N K が前の年に錨を 3 本持つ（0・600・1200）。W は 0〜1000 年',
      make: () =>
        new Session([
          history([[0, K], [600, face('K', [['k0', 0, 0], ['a', 10, 0], ['b', 13, 7], ['k3', 0, 7]], undefined, 'K2')], [1200, face('K', [['k0', 0, 0], ['a', 10, 0], ['b', 13, 7], ['k3', 0, 7]], undefined, 'K3')]]),
          history([[1100, N]]),
          history([[0, W1]], 1000),
        ]),
      op: (s) => s.split(1500, 'K', [c(-1, 2), c(12, 2)]),
    },
    {
      name: 'P-O 軸に沿った辺: K と W は辺 (10,0)–(10,10) を別の id で持つ（0〜1000 年）。前の年に入れると K の頂点が W の辺の途中に乗るので、N に押した年の錨を立てる',
      make: () =>
        new Session([
          history([[0, box('K', 0, 10, 0, 10)]]),
          history([[1100, box('N', 10, 20, 0, 10)]]),
          history([[0, face('W', [['w0', 10, 0], ['w1', 20, 0], ['w2', 20, 10], ['w3', 10, 10]])]], 1000),
        ]),
      op: (s) => s.split(1500, 'K', [c(-1, 5), c(11, 5)]),
      then: (s) => {
        expect(s.starts('N')).toEqual([1100, 1500]);
        expect(s.idAt(0, 'K', 10, 5)).toBeUndefined();
      },
    },
    {
      name: 'P-P 斜めの辺で切り口が K の内側へ丸まる（y=1）。W は東に 0〜1000 年',
      make: () => new Session([history([[0, K]]), history([[1100, N]]), history([[0, W1]], 1000)]),
      op: (s) => s.split(1500, 'K', [c(-1, 1), c(12, 1)]),
    },
    {
      name: '取り込んだ形 (a) 0〜3000 年に存在しない直轄領 D の記録が、W の角 w0・w3 の古い体を持つ（開くときの検査はこの記録の頂点を出さない）',
      make: () =>
        new Session([
          history([[0, K]]),
          history([[1100, N]]),
          history([[0, W1]], 1000),
          history([[0, directFace('D', [['w0', 15, 0], ['d1', 25, 0], ['d2', 25, 7], ['w3', 18, 7]], 'P')], [3000, Dfar]]),
          aggregateHistory('P', ['D', 'S'], 3000),
          history([[3000, S]]),
        ]),
      op: (s) => s.split(1500, 'K', [c(-1, 2), c(12, 2)]),
      then: (s) => expect(s.starts('N')).toEqual([1100, 1500]),
    },
    {
      name: '取り込んだ形 (b) 0〜3000 年に存在しない直轄領 D が斜めの辺の東に別の id で形を持つ（W は居ない）: 重なりとは数えないが、継ぎ目の検出（記録の断面）は D の辺の途中の T 字と言うので、今までの書き方にする（前の版と同じ）',
      make: () =>
        new Session([
          history([[0, K]]),
          history([[1100, N]]),
          history([[0, directFace('D', [['x0', 10, 0], ['x1', 20, 0], ['x2', 20, 7], ['x3', 13, 7]], 'P')], [3000, Dfar]]),
          aggregateHistory('P', ['D', 'S'], 3000),
          history([[3000, S]]),
        ]),
      op: (s) => s.split(1500, 'K', [c(-1, 2), c(12, 2)]),
      then: (s) => expect(s.starts('N')).toEqual([1100, 1500]),
    },
  ];
  it.each(probes)('$name', ({ make, op, then }) => {
    const s = make();
    expect(s.reloadIssues()).toEqual([]);
    const before = { overlaps: s.overlaps(), t: tRows(s.seams()) };
    op(s);
    expect(s.overlaps()).toEqual(before.overlaps);
    expect(s.reloadIssues()).toEqual([]);
    expect(tRows(s.seams()).length).toBeLessThanOrEqual(before.t.length);
    then?.(s);
  });
});

describe('B368 S0 — 今の動き: ほかの面情報に歴史の錨が 1 本増える（S3 以降で「増えない」に書き換える）', () => {

  it('経路 3 角の付け替え: 共有する角 (20,0) が 3000 年に動く記録があると、2000 年に角を重ねた穴あけで、隣 H の錨は [0, 3000] → [0, 2000, 3000]', () => {
    const moved = (id: string, w: number, e: number, name = id): Face => {
      const f = box(id, w, e, 0, 20, undefined, name);
      const vertices = f.vertices.map((v) => (v.id === asVertexId('g20_0') ? createVertex(v.id, c(20, -2)) : v));
      return { feature: f.feature, vertices };
    };
    const s = new Session([
      history([[0, box('T', 0, 20, 0, 20)], [3000, moved('T', 0, 20)]]),
      history([[0, box('H', 20, 40, 0, 20)], [3000, moved('H', 20, 40)]]),
    ]);
    s.drill(2000, 'T', [c(20, 0), c(14, 8), c(10, 2)]);
    expect(s.starts('H')).toEqual([0, 2000, 3000]);
    // あけた年は、元の角 g20_0 を新しい頂点に付け替える（後の年に動く角は使い回さない）。
    expect(s.idAt(2000, 'H', 20, 0)).not.toBe('g20_0');
    expect(s.idAt(1000, 'H', 20, 0)).toBe('g20_0');
    // 角が動く 3000 年からは、新しい頂点を引く地物と、元の頂点を引く H の間に T 字が残る（現状.md の「後の年に動く外周の角」）。
    expect(s.seams()).toEqual(['t-junction:H,d-7@3000', 't-junction:H,T@3000']);
  });

  it('経路 4 競合解決の削りの角（S3 で寄せた）: 1000 年に描いた X を、K を優先して削ると、削った角が K の辺に入り、K の錨は [0] のまま。角は K の 0 年の錨に入り、500 年にも引く', () => {
    const s = new Session([history([[0, box('K', 0, 10, 0, 10)]])]);
    s.add(1000, face('X', [['x0', 8, 2], ['x1', 14, 2], ['x2', 14, 6], ['x3', 8, 6]]), 'K');
    expect(s.starts('K')).toEqual([0]);
    const corner = s.idAt(1000, 'K', 10, 2);
    expect(corner).toBeDefined();
    expect(s.idAt(1000, 'X', 10, 2)).toBe(corner);
    expect(s.idAt(500, 'K', 10, 2)).toBe(corner);
    expect(s.seams()).toEqual([]);
  });

  it('経路 5 競合解決の付け替え: 削った A の角 d が D の角 e に揃うと、d を引く C の錨は [0] → [0, 2000]', () => {
    // `consistency-binding.weld-follow.test.tsx` の材料。A と C は角 d を共有し、D は同じ座標に別の頂点 e を持つ。
    const A = face('A', [['a0', 0, 0], ['a1', 10, 0], ['d', 10, 10], ['a3', 0, 10]]);
    const C = face('C', [['a1', 10, 0], ['c1', 20, 0], ['c2', 20, 10], ['d', 10, 10]]);
    const D = face('D', [['e', 10, 10], ['c2', 20, 10], ['x', 20, 20], ['b1', 10, 20]]);
    const B = face('B', [['e', 10, 10], ['b1', 10, 20], ['b2', 0, 20], ['b3', 0, 8]]);
    const s = new Session([history([[0, A]]), history([[0, C]]), history([[0, D]])]);
    const before = s.seams();
    s.add(2000, B, 'B');
    expect(s.starts('C')).toEqual([0, 2000]);
    expect(s.idAt(2000, 'C', 10, 10)).toBe('e');
    expect(s.idAt(1000, 'C', 10, 10)).toBe('d');
    // 材料の 0 年からの「同じ座標の別の頂点」（d と e）は、付け替えの前の年に残る。
    expect(before).toEqual(['same-coordinate-different-vertex:A,D@0', 'same-coordinate-different-vertex:C,D@0']);
    expect(s.seams()).toEqual(['same-coordinate-different-vertex:A,D@0', 'same-coordinate-different-vertex:C,D@0']);
  });

  it('経路 6 直轄領から落とす: 1500 年から C2 が使う角は直轄領に残し、直轄領の錨は [1000] のまま', () => {
    const s = new Session([history([[1000, box('P', 0, 40, 0, 40)]])]);
    s.add(1000, box('C1', 5, 15, 5, 15, 'P'));
    const c1 = s.root.histories.find((h) => h.featureId === asFeatureId('C1'))!;
    const ended = editFeatureInterval(
      s.root.histories,
      asFeatureId('C1'),
      (series) => endRunAt(series, asFeatureId('C1'), c1.series.entries[0]!.anchor.id, Y(1500), calendar),
      calendar,
    );
    if (!ended.ok) throw new Error('終わらせられない');
    s.root = { ...s.root, histories: ended.histories };
    const dd = s.directDomain();
    expect(s.starts(dd)).toEqual([1000]);
    expect(s.starts('P')).toEqual([1000, 1500]);
    s.add(1000, face('C2', [['c20', 10, 5], ['c21', 20, 5], ['c22', 20, 15], ['c23', 10, 15]], 'P'), 'C1');
    expect(s.starts(dd)).toEqual([1000]);
    expect(s.starts('P')).toEqual([1000, 1500]);
    for (const lat of [5, 15]) {
      expect(s.idAt(1000, dd, 10, lat)).toBeDefined();
      expect(s.idAt(1000, dd, 10, lat)).toBe(s.idAt(1000, 'C1', 10, lat));
      expect(s.idAt(1600, dd, 10, lat)).toBe(s.idAt(1600, 'C2', 10, lat));
    }
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
    // 終わった C1 の元の角が残る、既知の継ぎ目だけ。
    expect(s.seams()).toEqual([`t-junction:${['C2', dd].sort().join(',')}@1500`]);
  });

  for (const [how, later] of [
    ['角を動かした', box('P', 0, 50, 0, 40)],
    ['改名した', box('P', 0, 40, 0, 40, undefined, '改名後の P')],
  ] as const) {
    it(`経路 6 上位領域が 500 年に${how}歴史の錨を持つ: 直轄領の 500 年の錨に残る角は、優先した C1 にも入り、500 年に新しい T 字ができない`, () => {
      // S4 の審査の探針 D・D3・D4。削りは C1 の終わる 800 年で止まり、800 年からは元の形の C2 がその角を引く。
      const s = new Session([history([[0, box('P', 0, 40, 0, 40)], [500, later]])]);
      s.add(100, box('C1', 5, 15, 5, 15, 'P'));
      const c1 = s.root.histories.find((h) => h.featureId === asFeatureId('C1'))!;
      const ended = editFeatureInterval(
        s.root.histories,
        asFeatureId('C1'),
        (series) => endRunAt(series, asFeatureId('C1'), c1.series.entries[0]!.anchor.id, Y(800), calendar),
        calendar,
      );
      if (!ended.ok) throw new Error('終わらせられない');
      s.root = { ...s.root, histories: ended.histories };
      const dd = s.directDomain();
      const was = s.starts(dd);
      s.add(100, face('C2', [['c20', 10, 5], ['c21', 20, 5], ['c22', 20, 15], ['c23', 10, 15]], 'P'), 'C1');
      expect(s.starts(dd)).toEqual(was);
      for (const lat of [5, 15]) {
        for (const year of [100, 600]) expect(s.idAt(year, 'C1', 10, lat), `${String(year)} 年`).toBe(s.idAt(year, dd, 10, lat));
        expect(s.idAt(900, dd, 10, lat)).toBe(s.idAt(900, 'C2', 10, lat));
      }
      expect(s.overlaps()).toEqual([]);
      expect(s.reloadIssues()).toEqual([]);
      // 終わった C1 の元の角が残る、既知の継ぎ目だけ。
      expect(s.seams()).toEqual([`t-junction:${['C2', dd].sort().join(',')}@800`]);
    });
  }

  it('経路 6 直轄領が上位領域の錨に載る: 1000 年の削りで不要になった頂点を、0 年と 2000 年の両方の錨から落とす', () => {
    const D = face('D', [['a', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['b', 10, 10], ['m', 10, 5]], 'P');
    const K = face('K', [['k0', 0, 0], ['a', 10, 0], ['b', 10, 10], ['k3', 0, 10]], 'P');
    const X = face('X', [['x0', 8, 4], ['m', 10, 5], ['x2', 8, 6]]);
    const parent = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), COLOR, [D.feature.id, K.feature.id]);
    const dd = { ...D.feature, directDomain: true as const };
    const parentHistory: FeatureHistory = {
      featureId: parent.id,
      series: { entries: [0, 2000].map((year) => createAnchorEntry(
        createAnchor(asAnchorId(`anc-P-${String(year)}`), { features: [parent, dd], vertices: createVertexStore(D.vertices) }),
        Y(year), year === 0 ? Y(2000) : null,
      )) },
    };
    const s = new Session([parentHistory, history([[0, K]])]);
    const before = { ...s.root, histories: [...s.root.histories, history([[1000, X]])] };
    s.root = dropReleasedDirectDomainVertices(before, s.root, X.feature.id, K.feature.id, Y(1000), calendar);
    expect(s.starts('P')).toEqual([0, 2000]);
    for (const year of [0, 1000, 2000]) expect(s.idAt(year, 'D', 10, 5)).toBeUndefined();
    expect(s.seams()).toEqual([]);
    expect(s.overlaps()).toEqual([]);
  });

  it('経路 7 直轄領の交点（S3 で寄せた）: 上位領域が 1500 年に東の辺を動かす記録を持っても、1000 年から続く下位領域の錨は割れない。1500 年の交点も 1000 年の錨に入り、直轄領の 1000 年の錨も同じ頂点を引く', () => {
    const s = new Session([history([[1000, box('P', 0, 40, 0, 40)], [1500, box('P', 0, 38, 0, 40)]])]);
    s.add(1000, box('C', 35, 45, 10, 20, 'P'));
    expect(s.starts('C')).toEqual([1000]);
    const dd = s.directDomain();
    const at40 = s.idAt(1000, 'C', 40, 10);
    const at38 = s.idAt(1500, 'C', 38, 10);
    expect(at40).toBeDefined();
    expect(at38).toBeDefined();
    expect(s.idAt(1000, dd, 40, 10)).toBe(at40);
    expect(s.idAt(1500, dd, 38, 10)).toBe(at38);
    // 1500 年の交点は、1000〜1500 年の C と直轄領の境（辺 (35,10)–(40,10)）の途中にも、両方に入る（逆向きの T 字にならない）。
    expect(s.idAt(1000, 'C', 38, 10)).toBe(at38);
    expect(s.idAt(1000, dd, 38, 10)).toBe(at38);
    expect(s.idAt(1500, 'C', 40, 10)).toBe(at40);
    expect(s.seams()).toEqual([]);
  });

  it('経路 8 頂点の削除（S5 で寄せた）: 2000 年に E と B が共有する境の途中の一直線の頂点を E から削除すると、E の錨も B の錨も [0] のまま。1000 年にもその頂点は無い', () => {
    const E = face('E', [['e0', 0, 0], ['a', 10, 0], ['m', 10, 5], ['b', 10, 10], ['e3', 0, 10]]);
    const B = face('B', [['a', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['b', 10, 10], ['m', 10, 5]]);
    const s = new Session([history([[0, E]]), history([[0, B]])]);
    s.deleteVertex(2000, 'E', 'm');
    expect(s.starts('E')).toEqual([0]);
    expect(s.starts('B')).toEqual([0]);
    for (const year of [1000, 2000, 3000]) {
      expect(s.idAt(year, 'E', 10, 5)).toBeUndefined();
      expect(s.idAt(year, 'B', 10, 5)).toBeUndefined();
    }
    expect(s.seams()).toEqual([]);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('経路 9 「頂点」の道具で共有辺に頂点を足す: 2000 年に E の辺 (10,0)–(10,10) の途中 (10,5) に足すと、B の錨は [0] → [0, 2000]', () => {
    const s = new Session([history([[0, E0]]), history([[0, B0]])]);
    const added = s.addVertexOnEdge(2000, 'E', 'g10_0', 'g10_10', c(10, 5));
    expect(s.starts('E')).toEqual([0, 2000]);
    expect(s.starts('B')).toEqual([0, 2000]);
    expect(s.idAt(2000, 'B', 10, 5)).toBe(added);
    expect(s.idAt(1000, 'B', 10, 5)).toBeUndefined();
    expect(s.seams()).toEqual([]);
  });
});

describe('B368 S3 — 競合解決の削りの角: 前の年へ入れると重なり・T 字ができるなら、押した年に錨を立てる今までの書き方にする（S3 の審査の止める指摘 V1・V5）', () => {
  // K の東の辺 a (10,0) – b (13,7) は斜め。1500 年に X を描いて K を優先して削ると、X の角 (10+6/7, 2)・(10+12/7, 4) は
  // 目盛りへ丸めて K の辺に入り、辺の線からわずかに外へ出る。
  const K = face('K', [['k0', 0, 0], ['a', 10, 0], ['b', 13, 7], ['k3', 0, 7]]);
  const X = face('X', [['x0', 8, 2], ['x1', 16, 2], ['x2', 16, 4], ['x3', 8, 4]]);

  it('V1: W が同じ境を別の id の頂点で持ち 0〜1000 年だけ居ると、K は 1500 年に錨を立てて角を入れる。0 年の K は元の形のままで、どの年も重ならず、開き直しても修復を聞かれない', () => {
    const W = face('W', [['w0', 10, 0], ['w1', 20, 0], ['w2', 20, 7], ['w3', 13, 7]]);
    const s = new Session([history([[0, K]]), history([[0, W]], 1000)]);
    s.add(1500, X, 'K');
    expect(s.starts('K')).toEqual([0, 1500]);
    expect(s.idAt(0, 'K', 10, 0)).toBe('a');
    const k0 = featuresAt(s.root, Y(0)).find((f) => f.id === asFeatureId('K'));
    expect(k0?.kind === 'leaf' ? k0.shape.rings[0]!.vertexIds.map(String) : []).toEqual(['k0', 'a', 'b', 'k3']);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('V5: W が角 a を K と共有し、W の辺の途中に K の角 b が乗る（前からある T 字）形でも、同じく 1500 年に錨を立て、重ならない', () => {
    const W = face('W', [['a', 10, 0], ['w1', 20, 0], ['w2', 16, 14]]);
    const s = new Session([history([[0, K]]), history([[0, W]], 1000)]);
    const before = s.reloadIssues();
    s.add(1500, X, 'K');
    expect(s.starts('K')).toEqual([0, 1500]);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual(before);
  });

  it('対照: W が居なければ、同じ削りは K に錨を立てず、角を K の 0 年の錨に入れる', () => {
    const s = new Session([history([[0, K]])]);
    s.add(1500, X, 'K');
    expect(s.starts('K')).toEqual([0]);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });
});

describe('B368 S3 — 経路 4 の前の年の錨（S3 の審査の低い指摘 1）', () => {
  it('K が 0 年と 500 年に錨を持ち、1000 年に描いた X を K を優先して削ると、角は 500 年の錨（押した年を覆う錨）にも 0 年の錨にも入る。錨は増えず、どの年も T 字が無い', () => {
    const s = new Session([history([[0, box('K', 0, 10, 0, 10)], [500, box('K', 0, 10, 0, 10, undefined, '改名後の K')]])]);
    s.add(1000, face('X', [['x0', 8, 2], ['x1', 14, 2], ['x2', 14, 6], ['x3', 8, 6]]), 'K');
    expect(s.starts('K')).toEqual([0, 500]);
    const corner = s.idAt(1000, 'K', 10, 2);
    expect(corner).toBeDefined();
    expect(s.idAt(700, 'K', 10, 2)).toBe(corner);
    expect(s.idAt(200, 'K', 10, 2)).toBe(corner);
    expect(s.seams()).toEqual([]);
  });
});
