// B368 の S0: 境を 1 本に保つために、ほかの面情報へ形を変えずに頂点を入れる・付け替える・落とす経路の、確定の後の形。
// 経路ごとに、確定の後の「ほかの面情報の歴史の錨の
// 始まりの並び」と「共有頂点でつながっていない境の行」（`detectUnsharedSeamInconsistencies`）を固定する。
//
// アプリが隣の境へ出し入れする経路は部品（`src/domain/editing/shape-neutral-vertex.ts`）へ寄せてあり、題に「S6 で寄せた」など
// と書く（経路 1・2 は S2、4・7 は S3、6 は S4、3・5 は S6）。所有者の答え（2026-12-11: 歴史の錨を増やさない）のとおり
// 「増えない」を期待し、部品が断る形（前の年に重なり・T 字ができる）だけが、見ている年に錨を立てる。利用者が自分で頂点を
// 削除・追加する経路 8・9 は、頂点がまっすぐな所にあっても、見ている年の錨から効く（所有者の答え 2026-12-13）。経路 10（合体の付け替え）は問 2 の段
// Q2-9 で寄せる。題の頭の「経路 N」は計画 §1.2 の番号（段の班が grep で引く）。
//
// 画面と同じ確定の束ね（`createLiveKnifeBinding` などの `startProcess`・`applyResolutionsWithProgressFor`）を通す。
//
//   npx vitest run src/ui/b368-routes-now.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { editFeatureInterval } from '../domain/affiliation/interval-edit';
import { endRunAt } from '../domain/affiliation/series-intervals';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { drillRegion, toEditProposal as toDrillEditProposal } from '../domain/drill/index';
import {
  createAggregateFeature,
  createLeafFeature,
  isDirectDomainLeaf,
  withLeafShape,
  type Feature,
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
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createVertexReuseCheck } from '../domain/vertex-reuse';
import {
  createLiveAddBinding,
  createLiveDrillBinding,
  createLiveKnifeBinding,
  createLiveShapeEditBinding,
  createVertexDeleteBinding,
} from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { buildVertexDeletePlan } from './vertex-delete';
import { applyToEnd, type ApplyingBinding } from '../test-support/apply-to-end';
import { withOwnVertex } from '../test-support/own-vertex';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
/** 操作の時点: 年（数）か、月日つきの時点。 */
type When = number | TimePoint;
const Y = (when: When): TimePoint => (typeof when === 'number' ? timePointYear(when) : when);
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
      applyResolutionsWithProgressFor: ApplyingBinding<P>['applyResolutionsWithProgressFor'];
    },
    proposal: P,
    prefer?: (a: FeatureId, b: FeatureId) => FeatureId,
  ): void {
    let res = binding.startProcess(proposal);
    if (res.status === PROCESS_STATUS.ConflictsPending && prefer !== undefined) {
      res = applyToEnd(binding, proposal)(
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
  private leafAt(year: When, id: string): LeafFeature {
    const f = featuresAt(this.root, Y(year)).find((x) => x.id === asFeatureId(id));
    if (f?.kind !== 'leaf') throw new Error(`${id} は ${JSON.stringify(year)} に面情報として居ない`);
    return f;
  }
  /** 刃物: `year` 年に `owner` を `line` で分ける（既定では最初の片を継ぐ）。 */
  split(year: When, owner: string, line: readonly WorldCoordinate[], inheritanceIndex = 0): void {
    const t = Y(year);
    const target = this.leafAt(year, owner);
    const result = executeSplit(target, verticesAt(this.root, t), createOpenKnifeLine([...line]));
    if (result === undefined) throw new Error('分けられない線');
    const proposal = assembleSplitProposal({
      target,
      store: verticesAt(this.root, t).byId,
      result,
      choice: createInheritanceChoiceAt(inheritanceIndex),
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
  drill(year: When, owner: string, region: readonly WorldCoordinate[]): void {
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
  add(year: When, added: Face, priority?: string): void {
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
  /** `owner` が隣と共有する角 `from` を、同じ位置の自分の頂点 `to` に分ける（共有解除の後の形）。 */
  own(owner: string, from: string, to: string): void {
    this.root = withOwnVertex(this.root, owner, from, to);
  }
  /** 「頂点」の道具: `year` 年に `owner` の辺 start–end へ頂点を足す。 */
  addVertexOnEdge(year: When, owner: string, start: string, end: string, at: WorldCoordinate, snapTo?: string): string {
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
        ...(snapTo === undefined ? {} : { sharePair: { dragged: added.id, target: asVertexId(snapTo) } }),
        edgeInsert: { startVertexId: ring.vertexIds[i]!, endVertexId: ring.vertexIds[(i + 1) % ring.vertexIds.length]!, vertexId: added.id },
      }),
    );
    return String(added.id);
  }
  /** 「頂点」の道具: `year` 年に `owner` の頂点 `dragged` を、別の地物の頂点 `target` へ吸着する。 */
  snap(year: When, owner: string, dragged: string, target: string): void {
    const at = getVertex(verticesAt(this.root, Y(year)), asVertexId(target));
    if (at === undefined) throw new Error('吸着先が無い');
    this.commit(
      createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.VertexMove),
      createEditProposal(asFeatureId(owner), Y(year), {
        feature: this.leafAt(year, owner),
        vertices: [createVertex(asVertexId(dragged), at.coordinate)],
        sharePair: { dragged: asVertexId(dragged), target: asVertexId(target) },
      }),
      preferMade,
    );
  }
  /**
   * 「頂点」の道具: `year` 年に `owner` の頂点 `vertex` を `to` へ動かす。競合解決のダイアログが出たら `prefer` で選ぶ。
   * `joins` が偽なら、隣の角とちょうど同じ位置に来ても、別の頂点のままにする。
   */
  move(year: When, owner: string, vertex: string, to: WorldCoordinate, prefer = preferMade, joins = true): void {
    this.commit(
      createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.VertexMove, false, joins),
      createEditProposal(asFeatureId(owner), Y(year), {
        feature: this.leafAt(year, owner),
        vertices: [createVertex(asVertexId(vertex), to)],
      }),
      prefer,
    );
  }
  /** 「頂点」の道具: `year` 年に `owner` の頂点を 1 つ動かす。 */
  moveVertex(year: number, owner: string, vertex: string, to: WorldCoordinate): void {
    const target = this.leafAt(year, owner);
    this.commit(
      createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.VertexMove),
      createEditProposal(target.id, Y(year), { feature: target, vertices: [createVertex(asVertexId(vertex), to)] }),
    );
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
  idAt(year: When, id: string, lon: number, lat: number): string | undefined {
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
      name: 'V3 W を画面と同じ確定（描き足す）で 0 年に描いて角の共有を解除し、1000 年に終わらせる',
      nFrom: 1100,
      make: () => {
        const s = new Session([history([[0, K]])]);
        s.add(0, W1);
        s.own('W', 'a', 'w0');
        s.own('W', 'b', 'w3');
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

  it('穴あけ V1: 斜めの辺の上の点は、分割と同じ切り口になる（N に 1500 年の錨が立ち、前の年に重なりができない）', () => {
    const s = cases[0]!.make();
    const before = s.overlaps();
    s.drill(1500, 'K', [c(10 + 6 / 7, 2), c(8, 3), c(8, 1)]);
    expect(s.overlaps()).toEqual(before);
    expect(s.reloadIssues()).toEqual([]);
    expect(s.starts('N')).toEqual([1100, 1500]);
    const cut = s.idAt(1500, 'N', 10.8571429, 2);
    expect(cut).toBeDefined();
    expect(s.idAt(1500, 'K', 10.8571429, 2)).toBe(cut);
    expect(s.idAt(0, 'K', 10.8571429, 2)).toBeUndefined();
  });

  it('穴あけ V1: 斜めの辺のわずかに内側の点は切り口にならず、隣も前の年の錨も触らず、重なりもできない', () => {
    const s = cases[0]!.make();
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
  const aggregateHistory = (id: string, from: number, end?: number): FeatureHistory => {
    const agg = createAggregateFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), COLOR);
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
          aggregateHistory('P', 0, 1000),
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
          aggregateHistory('P', 3000),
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
          aggregateHistory('P', 3000),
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

describe('B368 — 経路 3〜9: アプリが出し入れする頂点（3〜7）は歴史の錨を増やさず、利用者が削除・追加する頂点（8・9）は見ている年から効く', () => {

  it('経路 3 角の付け替え（S6 で寄せた）: 共有する角 (20,0) が 3000 年に動く記録があっても、2000 年に角を重ねた穴あけで、隣 H の錨は [0, 3000] のまま。1000 年の H と T も新しい頂点を引き、3000 年からは元の頂点のまま', () => {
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
    expect(s.starts('H')).toEqual([0, 3000]);
    // 元の角 g20_0 を新しい頂点に付け替える（後の年に動く角は、あけた地物に使い回さない）。前の年も同じ頂点になる。
    const corner = s.idAt(2000, 'H', 20, 0);
    expect(corner).not.toBe('g20_0');
    expect(s.idAt(1000, 'H', 20, 0)).toBe(corner);
    expect(s.idAt(1000, 'T', 20, 0)).toBe(corner);
    expect(s.idAt(3000, 'H', 20, -2)).toBe('g20_0');
    // 角が動く 3000 年の H の辺（(20,-2) から (20,20)）にも新しい頂点が入るので、T 字は残らない。
    expect(s.idAt(3000, 'H', 20, 0)).toBe(corner);
    expect(s.seams()).toEqual([]);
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

  it('経路 5 競合解決の付け替え（S6 で寄せた）: 削った A の角 d が D の角 e に揃うと、d を引く C は 0 年の錨から e を引き、錨は [0] のまま', () => {
    // `consistency-binding.weld-follow.test.tsx` の材料。A と C は角 d を共有し、D は同じ座標に別の頂点 e を持つ。
    const A = face('A', [['a0', 0, 0], ['a1', 10, 0], ['d', 10, 10], ['a3', 0, 10]]);
    const C = face('C', [['a1', 10, 0], ['c1', 20, 0], ['c2', 20, 10], ['d', 10, 10]]);
    const D = face('D', [['e', 10, 10], ['c2', 20, 10], ['x', 20, 20], ['b1', 10, 20]]);
    const B = face('B', [['e', 10, 10], ['b1', 10, 20], ['b2', 0, 20], ['b3', 0, 8]]);
    const s = new Session([history([[0, A]]), history([[0, C]]), history([[0, D]])]);
    const before = s.seams();
    s.add(2000, B, 'B');
    expect(s.starts('C')).toEqual([0]);
    for (const year of [1000, 2000]) expect(s.idAt(year, 'C', 10, 10), `${String(year)} 年`).toBe('e');
    expect(s.idAt(1000, 'A', 10, 10)).toBe('e');
    // 材料の 0 年からの「同じ座標の別の頂点」（d と e）は、前の年も付け替わるので無くなる。
    expect(before).toEqual(['same-coordinate-different-vertex:A,D@0', 'same-coordinate-different-vertex:C,D@0']);
    expect(s.seams()).toEqual([]);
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
    expect(s.starts('P')).toEqual([1000]);
    s.add(1000, face('C2', [['c20', 10, 5], ['c21', 20, 5], ['c22', 20, 15], ['c23', 10, 15]], 'P'), 'C1');
    expect(s.starts(dd)).toEqual([1000]);
    expect(s.starts('P')).toEqual([1000]);
    for (const lat of [5, 15]) {
      expect(s.idAt(1000, dd, 10, lat)).toBeDefined();
      expect(s.idAt(1000, dd, 10, lat)).toBe(s.idAt(1000, 'C1', 10, lat));
      expect(s.idAt(1600, dd, 10, lat)).toBe(s.idAt(1600, 'C2', 10, lat));
    }
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
    // 終わった C1 の元の角は直轄領に残り、C2 も同じ頂点を引く（原則 9。B815）。
    expect(s.seams()).toEqual([]);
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
      // 終わった C1 の元の角は直轄領に残り、C2 も同じ頂点を引く（原則 9。B815）。
      expect(s.seams()).toEqual([]);
    });
  }

  it('経路 6 上位領域と直轄領が 2000 年にも錨を持つ: 1000 年の削りで不要になった頂点を、直轄領の 0 年と 2000 年の両方の錨から落とす', () => {
    const D = face('D', [['a', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['b', 10, 10], ['m', 10, 5]], 'P');
    const K = face('K', [['k0', 0, 0], ['a', 10, 0], ['b', 10, 10], ['k3', 0, 10]], 'P');
    const X = face('X', [['x0', 8, 4], ['m', 10, 5], ['x2', 8, 6]]);
    const parent = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), COLOR);
    const dd = { ...D.feature, directDomain: true as const };
    const both = (feature: Feature, vertices: readonly Vertex[]): FeatureHistory => ({
      featureId: feature.id,
      series: { entries: [0, 2000].map((year) => createAnchorEntry(
        createAnchor(asAnchorId(`anc-${feature.id}-${String(year)}`), { features: [feature], vertices: createVertexStore(vertices) }),
        Y(year), year === 0 ? Y(2000) : null,
      )) },
    });
    const s = new Session([both(parent, []), both(dd, D.vertices), history([[0, K]])]);
    const before = { ...s.root, histories: [...s.root.histories, history([[1000, X]])] };
    s.root = dropReleasedDirectDomainVertices(before, s.root, X.feature.id, K.feature.id, Y(1000), calendar);
    expect(s.starts('D')).toEqual([0, 2000]);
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

  it('経路 8 頂点の削除（利用者の操作は見ている年から効く）: 2000 年に E と B が共有する境の途中の一直線の頂点を E から削除すると、E も B も 2000 年の錨が 1 本でき、1000 年には頂点が残る', () => {
    const E = face('E', [['e0', 0, 0], ['a', 10, 0], ['m', 10, 5], ['b', 10, 10], ['e3', 0, 10]]);
    const B = face('B', [['a', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['b', 10, 10], ['m', 10, 5]]);
    const s = new Session([history([[0, E]]), history([[0, B]])]);
    s.deleteVertex(2000, 'E', 'm');
    for (const id of ['E', 'B']) {
      expect(s.starts(id)).toEqual([0, 2000]);
      expect([1000, 2000, 3000].map((year) => s.idAt(year, id, 10, 5))).toEqual(['m', undefined, undefined]);
    }
    expect(s.seams()).toEqual([]);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('経路 9 「頂点」の道具で共有辺に頂点を足す（利用者の操作は見ている年から効く）: 2000 年に E の辺 (10,0)–(10,10) の途中 (10,5) に足すと、E も B も 2000 年の錨が 1 本でき、同じ頂点を引く。1000 年には無い', () => {
    const s = new Session([history([[0, E0]]), history([[0, B0]])]);
    const added = s.addVertexOnEdge(2000, 'E', 'g10_0', 'g10_10', c(10, 5));
    for (const id of ['E', 'B']) {
      expect(s.starts(id)).toEqual([0, 2000]);
      expect([1000, 2000, 3000].map((year) => s.idAt(year, id, 10, 5))).toEqual([undefined, added, added]);
    }
    expect(s.seams()).toEqual([]);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
    // 足した頂点を同じ年に動かしても、錨は増えない。
    s.moveVertex(2000, 'E', added, c(12, 5));
    expect([s.starts('E'), s.starts('B')]).toEqual([[0, 2000], [0, 2000]]);
    expect(s.idAt(2000, 'B', 12, 5)).toBe(added);
    expect(s.seams()).toEqual([]);
  });

  it('経路 9 隣の居ない辺に足すと、押した面情報だけに見ている年の錨ができる。辺の外へ引いた頂点も、見ている年の錨に入る', () => {
    const s = new Session([history([[0, E0]]), history([[0, B0]])]);
    const lone = s.addVertexOnEdge(2000, 'E', 'g0_0', 'g10_0', c(5, 0));
    expect([s.starts('E'), s.starts('B')]).toEqual([[0, 2000], [0]]);
    expect(s.idAt(1000, 'E', 5, 0)).toBeUndefined();
    expect(s.idAt(2000, 'E', 5, 0)).toBe(lone);
    const off = s.addVertexOnEdge(2000, 'E', 'g10_0', 'g10_10', c(12, 5));
    expect(s.starts('E')).toEqual([0, 2000]);
    expect(s.starts('B')).toEqual([0, 2000]);
    expect(s.idAt(2000, 'B', 12, 5)).toBe(off);
    expect(s.idAt(1000, 'B', 12, 5)).toBeUndefined();
    expect(s.seams()).toEqual([]);
  });

  it('経路 9 後の年に辺の端を動かし、その年から隣が同じ境を別の頂点で持つなら、足した頂点をその年の記録には入れない', () => {
    const s = new Session([]);
    s.add(0, box('E', 0, 10, 0, 10));
    s.moveVertex(3000, 'E', 'g10_10', c(10, 12));
    s.add(3000, face('B', [['b0', 10, 0], ['b1', 20, 0], ['b2', 20, 12], ['b3', 10, 12]]));
    s.own('B', 'g10_0', 'b0');
    s.own('B', 'g10_10', 'b3');
    const before = s.seams();
    const added = s.addVertexOnEdge(2000, 'E', 'g10_0', 'g10_10', c(10, 5));
    expect(s.starts('E')).toEqual([0, 2000, 3000]);
    expect(s.idAt(1000, 'E', 10, 5)).toBeUndefined();
    expect(s.idAt(2000, 'E', 10, 5)).toBe(added);
    expect(s.idAt(3000, 'E', 10, 5)).toBeUndefined();
    expect(s.seams()).toEqual(before);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('経路 9 辺の端が動かず、後の年に別々の頂点を持つ隣ができるときも、新しい T 字は作らない', () => {
    const B = face('B', [['b0', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['b3', 10, 10]]);
    const s = new Session([history([[0, E0], [3000, E0]]), history([[3000, B]])]);
    const before = s.seams();
    const added = s.addVertexOnEdge(2000, 'E', 'g10_0', 'g10_10', c(10, 5));
    expect([1999, 2000, 3000].map((year) => s.idAt(year, 'E', 10, 5))).toEqual([undefined, added, undefined]);
    expect(s.seams()).toEqual(before);
  });

  it('経路 9 後の年に辺の端が線に沿って動いても、足した点が辺上なら両側に入る', () => {
    const s = new Session([history([[0, E0]]), history([[0, B0]])]);
    s.moveVertex(3000, 'E', 'g10_10', c(10, 12));
    const added = s.addVertexOnEdge(2000, 'E', 'g10_0', 'g10_10', c(10, 5));
    for (const id of ['E', 'B']) {
      expect(s.starts(id)).toEqual([0, 2000, 3000]);
      expect([1000, 2000, 3000].map((year) => s.idAt(year, id, 10, 5))).toEqual([undefined, added, added]);
    }
    expect(s.seams()).toEqual([]);
  });

  it('経路 9 2000 年に辺へ吸着させた隣の角を、辺の端が動いた 3000 年にも共有する', () => {
    // 0 年から C の角が E の辺の途中に乗り、共有していない記録。
    const s = new Session([history([[0, E0]]), history([[0, face('C', [['corner', 10, 5], ['c1', 15, 3], ['c2', 15, 7]])]])]);
    s.moveVertex(3000, 'E', 'g10_10', c(10, 12));
    s.addVertexOnEdge(2000, 'E', 'g10_0', 'g10_10', c(10, 5), 'corner');
    expect(s.idAt(1999, 'E', 10, 5)).toBeUndefined();
    expect(s.idAt(2000, 'E', 10, 5)).toBe('corner');
    expect(s.idAt(3000, 'E', 10, 12)).toBe('g10_10');
    expect(s.idAt(3000, 'E', 10, 5)).toBe('corner');
    expect(s.idAt(3000, 'C', 10, 5)).toBe('corner');
    expect(s.seams()).toEqual(['t-junction:C,E@0']);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('経路 9 別々の頂点を持つ隣がいる 3000 年には入れず、隣が終わった 4000 年には入れる', () => {
    const east = (north: number) =>
      face('E', [['g0_0', 0, 0], ['g10_0', 10, 0], ['g10_10', 10, north], ['g0_10', 0, 10]]);
    const B = face('B', [['b0', 10, 0], ['b1', 20, 0], ['b2', 20, 12], ['b3', 10, 12]]);
    const s = new Session([history([[0, E0], [3000, east(12)], [4000, east(14)]]), history([[3000, B]], 4000)]);
    const before = s.seams();
    const added = s.addVertexOnEdge(2000, 'E', 'g10_0', 'g10_10', c(10, 5));
    expect([1999, 2000, 3000, 4000].map((year) => s.idAt(year, 'E', 10, 5)))
      .toEqual([undefined, added, undefined, added]);
    expect(s.seams()).toEqual(before);
    expect(s.overlaps()).toEqual([]);
  });

  it('経路 8 2000 年の削除は、3000 年に辺に沿って動かした頂点まで消さない', () => {
    const E = face('E', [['e0', 0, 0], ['a', 10, 0], ['m', 10, 5], ['b', 10, 10], ['e3', 0, 10]]);
    const B = face('B', [['a', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['b', 10, 10], ['m', 10, 5]]);
    const s = new Session([history([[0, E]]), history([[0, B]], 3300)]);
    s.moveVertex(3000, 'E', 'm', c(10, 6));
    s.add(3500, face('C', [['c0', 10, 6], ['c1', 14, 4], ['c2', 14, 8]]));
    s.own('C', 'm', 'c0');
    const before = s.seams();
    expect(before.filter((row) => row.startsWith('t-junction'))).toEqual([]);
    s.deleteVertex(2000, 'E', 'm');
    for (const id of ['E', 'B']) {
      expect(s.idAt(1999, id, 10, 5)).toBe('m');
      expect(s.idAt(2000, id, 10, 5)).toBeUndefined();
      expect(s.idAt(3000, id, 10, 6)).toBe('m');
    }
    expect(s.idAt(3500, 'E', 10, 6)).toBe('m');
    expect(s.idAt(3500, 'C', 10, 6)).toBe('c0');
    expect(s.seams()).toEqual(before);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('経路 8 まっすぐな頂点の削除も、後の年に隣が同じ境を別の頂点で持つなら、その年の記録には残す（共有していない頂点・隣が後の年に居なくなる共有頂点）', () => {
    const ring = [['e0', 0, 0], ['a', 10, 0], ['m', 10, 5], ['b', 10, 10], ['e3', 0, 10]] as const;
    const moved = ring.map(([id, x, y]) => [id, x, id === 'b' ? 12 : y] as const);
    const E = history([[0, face('E', ring)], [3000, face('E', moved)]]);
    const D = history([[0, face('D', [['a', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['b', 10, 10], ['m', 10, 5]])]], 3000);
    const W = history([[3000, face('W', [['w0', 10, 0], ['w1', 20, 0], ['w2', 20, 12], ['w3', 10, 12], ['wm', 10, 5]])]]);
    for (const neighbours of [[W], [D, W]]) {
      const s = new Session([E, ...neighbours]);
      const before = s.seams();
      expect(before.filter((row) => row.startsWith('t-junction'))).toEqual([]);
      s.deleteVertex(2000, 'E', 'm');
      expect(s.idAt(2000, 'E', 10, 5)).toBeUndefined();
      expect(s.idAt(3000, 'E', 10, 5)).toBe('m');
      expect(s.seams()).toEqual(before);
      expect(s.overlaps()).toEqual([]);
      expect(s.reloadIssues()).toEqual([]);
    }
  });

  it('経路 9 経度 ±180 をまたぐ辺に足しても、両方に見ている年から入る', () => {
    const low = face('L', [['p', 170, 10], ['l1', 170, 0], ['l2', -170, 0], ['q', -170, 10]]);
    const up = face('U', [['p', 170, 10], ['q', -170, 10], ['u1', 170, 20]]);
    const s = new Session([history([[0, low]]), history([[0, up]])]);
    const added = s.addVertexOnEdge(2000, 'U', 'p', 'q', c(-180, 10));
    expect([s.starts('L'), s.starts('U')]).toEqual([[0, 2000], [0, 2000]]);
    expect([s.idAt(1000, 'L', -180, 10), s.idAt(2000, 'L', -180, 10)]).toEqual([undefined, added]);
    expect(s.seams()).toEqual([]);
    expect(s.overlaps()).toEqual([]);
  });

  it('経路 9 斜めの辺に足しても、前の年に同じ境を別の頂点で持つ隣と重ならない', () => {
    const K = face('K', [['k0', 0, 0], ['a', 10, 0], ['b', 13, 7], ['k3', 0, 7]]);
    const N = face('N', [['a', 10, 0], ['n1', 20, 0], ['n2', 20, 7], ['b', 13, 7]]);
    const W = face('W', [['w0', 10, 0], ['w1', 20, 0], ['w2', 20, 7], ['w3', 13, 7]]);
    const at = c(10.8571429, 2);
    const s = new Session([history([[0, K]]), history([[0, W]], 1000), history([[1000, N]])]);
    const before = s.seams();
    s.addVertexOnEdge(1500, 'K', 'a', 'b', at);
    expect([s.starts('K'), s.starts('N')]).toEqual([[0, 1500], [1000, 1500]]);
    expect(s.seams()).toEqual(before);
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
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

describe('B368 S6 — B320: 年をさかのぼって分割したときの共有境', () => {
  it.each(['backdated', 'chronological', 'e-only'] as const)('%s', (order) => {
    const s = new Session([
      history([[1000, box('A', 0, 10, 0, 10)], [2500, box('A', 0, 10, 0, 10, undefined, 'A 改')]]),
      history([[1000, box('B', 10, 20, 0, 10)]]),
      history([[1000, box('C', 20, 30, 0, 10)]]),
      history([[1000, box('D', 0, 10, 10, 20)]]),
      history([[1000, box('E', 10, 20, 10, 20)]]),
      history([[1000, box('F', 20, 30, 10, 20)]]),
    ]);
    s.moveVertex(3500, 'E', 'g10_20', c(10, 20.5));
    expect(s.reloadIssues()).toEqual([]);
    const splitA = () => s.split(3000, 'A', [c(5.37, -5), c(5.37, 15)], 1);
    if (order === 'backdated') splitA();
    const prior = new Set(s.root.histories.map(h => h.featureId));
    s.split(2500, 'E', [c(15.37, 5), c(15.37, 25)]);
    const [ePiece] = s.root.histories.filter(h => !prior.has(h.featureId));
    expect(ePiece).toBeDefined();
    if (order === 'chronological') splitA();

    const at = Y(3000);
    const vertices = verticesAt(s.root, at);
    const atPoint = (featureId: FeatureId, lon: number, lat: number) => {
      const leaf = featuresAt(s.root, at).find(f => f.id === featureId);
      if (leaf?.kind !== 'leaf') throw new Error(String(featureId));
      return leaf.shape.rings.flatMap(ring => ring.vertexIds.filter(id => {
        const point = getVertex(vertices, id)?.coordinate;
        return point?.lon === lon && point.lat === lat;
      }));
    };
    const corner = atPoint(asFeatureId('D'), 10, 10);
    const cut = atPoint(ePiece!.featureId, 15.37, 10);
    expect(corner).toHaveLength(1);
    expect(cut).toHaveLength(1);
    expect.soft(atPoint(ePiece!.featureId, 10, 10), 'D と E の片は同じ角を引く').toEqual(corner);
    expect.soft(atPoint(asFeatureId('B'), 15.37, 10), 'B の辺にも E の切り口が入る').toEqual(cut);
    expect(s.reloadIssues()).toEqual([]);
  });
});

describe('B368 S6 — 角の付け替え: 後の年に角が動く記録があるとき、その角へ吸着した面情報の付いて行く先', () => {
  // T（西）と H（東）は角 g20_0 を共有し、3000 年に (20,0) → (20,2) へ動く。2000 年に T へ、その角を使う穴をあける。
  const moved = (id: string, w: number, e: number): Face => {
    const f = box(id, w, e, 0, 20);
    return { feature: f.feature, vertices: f.vertices.map((v) => (v.id === asVertexId('g20_0') ? createVertex(v.id, c(20, 2)) : v)) };
  };
  const world = (): Session =>
    new Session([
      history([[0, box('T', 0, 20, 0, 20)], [3000, moved('T', 0, 20)]]),
      history([[0, box('H', 20, 40, 0, 20)], [3000, moved('H', 20, 40)]]),
    ]);
  const CORNER_OF_T = [c(20, 0), c(14, 8), c(10, 2)];
  const CORNER_OF_H = [c(20, 0), c(30, 2), c(26, 8)];
  /** `year` 年に、H がその年に引いている角 (20,0) の頂点へ吸着した三角 N を描き足す。 */
  const addN = (s: Session, year: number): void => {
    const corner = s.idAt(year, 'H', 20, 0);
    if (corner === undefined) throw new Error('角が無い');
    // 角が動いた先で、H にあけた穴の地物に重なることがある（そのときは N を優先する）。
    s.add(year, face('N', [[corner, 20, 0], ['n1', 24, -10], ['n2', 28, -10]]), 'N');
  };
  const made = (s: Session): string => s.root.histories.map((h) => String(h.featureId)).find((id) => id.startsWith('d-'))!;

  it('穴あけより前の年（500 年）に吸着した N は、穴あけの後に足しても先に足しても同じ記録: 2000 年の角を共有し、3000 年は H と一緒に動く', () => {
    const last = world();
    last.drill(2000, 'T', CORNER_OF_T);
    addN(last, 500);
    const first = world();
    addN(first, 500);
    first.drill(2000, 'T', CORNER_OF_T);
    for (const s of [last, first]) {
      expect(s.starts('N')).toEqual([500, 3000]);
      expect(s.starts('H')).toEqual([0, 3000]);
      for (const year of [500, 2000]) expect(s.idAt(year, 'N', 20, 0), `${String(year)} 年`).toBe(s.idAt(year, 'H', 20, 0));
      expect(s.idAt(2000, 'N', 20, 0)).toBe(s.idAt(2000, made(s), 20, 0));
      expect(s.idAt(3000, 'N', 20, 2)).toBe('g20_0');
      expect(s.reloadIssues()).toEqual([]);
      expect(s.seams().filter((row) => row.includes('N'))).toEqual([]);
    }
  });

  it('穴あけより後の年（2500 年）に角へ吸着した N は、今までどおり、動かない新しい地物の角と一緒に残る', () => {
    const s = world();
    s.drill(2000, 'T', CORNER_OF_T);
    addN(s, 2500);
    expect(s.starts('N')).toEqual([2500]);
    expect(s.idAt(3000, 'N', 20, 0)).toBe(s.idAt(3000, made(s), 20, 0));
    expect(s.reloadIssues()).toEqual([]);
  });

  it('新しくできた地物を 2500 年にさらに分けても、角を引く片は動かない（元の地物の側の 3000 年の動きに付いて行かない）', () => {
    const s = world();
    s.drill(2000, 'T', CORNER_OF_T);
    const hole = made(s);
    const corner = s.idAt(2500, hole, 20, 0);
    s.split(2500, hole, [c(16, -5), c(16, 15)]);
    const piece = s.root.histories.map((h) => String(h.featureId)).find((id) => id.startsWith('k-'))!;
    const holders = [hole, piece].filter((id) => s.idAt(2500, id, 20, 0) !== undefined);
    expect(holders).toHaveLength(1);
    expect(s.starts(holders[0]!).filter((y) => y > 2500)).toEqual([]);
    expect(s.idAt(3000, holders[0]!, 20, 0)).toBe(corner);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('2000 年の後に、前の年（1500 年）にも同じ角を使う穴を H にあける: 錨は増えず、500 年に吸着した N は 3000 年に H と一緒に動く', () => {
    const s = world();
    s.drill(2000, 'T', CORNER_OF_T);
    s.drill(1500, 'H', CORNER_OF_H);
    expect(s.starts('T')).toEqual([0, 2000, 3000]);
    addN(s, 500);
    expect(s.starts('N')).toEqual([500, 3000]);
    for (const year of [500, 1500, 2000]) {
      const corner = s.idAt(year, 'N', 20, 0);
      expect(corner, `${String(year)} 年`).toBeDefined();
      for (const owner of ['T', 'H']) expect(s.idAt(year, owner, 20, 0), `${String(year)} 年の ${owner}`).toBe(corner);
    }
    expect(s.idAt(3000, 'N', 20, 2)).toBe('g20_0');
    expect(s.reloadIssues()).toEqual([]);
  });

  it('新しくできた地物が引かない角は、後の年の記録に出てきても元の頂点のまま（隣の記録に触らない）', () => {
    const s = world();
    s.drill(2000, 'T', CORNER_OF_T);
    for (const owner of ['T', 'H']) for (const year of [1000, 2000, 3000]) expect(s.idAt(year, owner, 20, 20)).toBe('g20_20');
  });
});

// 作り直した角へ分けた年より後（2500 年）に寄った K の頂点 k0 と、その k0 へ前の年（500 年）に吸着した Q は、角の片方の側だけが
// 動く 3000 年も別れない（S6 の審査の止める指摘）。3 つの操作（2000 年の穴あけ・分割、2500 年の K、500 年の Q）を、画面で
// できるどの順に確定しても同じ。K がどちらの側に付くか（動く元の地物の側か、動かない新しい地物の側か）は、K の操作の時に角が
// 2 つの側に分かれていたかで決まる。
describe('B368 S6 — 角の付け替え: 分けた年より後に角へ寄った頂点へ、前の年に吸着した面情報は、その頂点と別れない', () => {
  const ORDERS = [
    ['carve', 'k', 'q'],
    ['carve', 'q', 'k'],
    ['q', 'carve', 'k'],
    ['q', 'k', 'carve'],
    ['k', 'q', 'carve'],
    ['k', 'carve', 'q'],
  ] as const;
  type Step = (typeof ORDERS)[number][number];
  interface Scene {
    readonly make: () => Session;
    readonly steps: Readonly<Record<Step, (s: Session) => void>>;
    /** 角の、動く前と動いた後の位置。 */
    readonly corner: readonly [number, number];
    readonly movedCorner: readonly [number, number];
    readonly moveAt?: When;
    /** K と一緒に k0 を引く、前から居る面情報。 */
    readonly with?: readonly string[];
  }
  const vertexOf = (s: Session, year: When, id: string, scene: Scene): string | undefined =>
    s.idAt(year, id, ...scene.corner) ?? s.idAt(year, id, ...scene.movedCorner);

  const CORNER = [c(20, 0), c(14, 8), c(10, 2)];
  const drillScene = (carveAt: When, snapAt: When, moveAt: When): Scene => ({
    make: () => {
      const s = new Session([]);
      s.add(0, box('T', 0, 20, 0, 20));
      s.add(0, box('H', 20, 40, 0, 20));
      s.move(moveAt, 'T', 'g20_0', c(20, 2));
      s.add(100, face('K', [['k0', 22, -6], ['k1', 24, -12], ['k2', 28, -12]]));
      return s;
    },
    steps: {
      carve: (s) => s.drill(carveAt, 'T', CORNER),
      k: (s) => s.snap(snapAt, 'K', 'k0', s.idAt(snapAt, 'H', 20, 0)!),
      q: (s) => s.add(500, face('Q', [['k0', 22, -6], ['q1', 30, -3], ['q2', 30, -8]])),
    },
    corner: [20, 0],
    movedCorner: [20, 2],
    moveAt,
  });
  const splitScene: Scene = {
    make: () => {
      const s = new Session([]);
      s.add(0, box('E', 0, 10, 0, 10));
      s.add(0, box('B', 10, 20, 0, 10));
      s.move(3000, 'E', 'g10_10', c(10, 8));
      s.add(100, face('K', [['k0', 12, 16], ['k1', 14, 22], ['k2', 18, 22]]));
      return s;
    },
    steps: {
      carve: (s) => s.split(2000, 'E', [c(-1, 5), c(11, 5)]),
      k: (s) => s.snap(2500, 'K', 'k0', s.idAt(2500, 'B', 10, 10)!),
      q: (s) => s.add(500, face('Q', [['k0', 12, 16], ['q1', 20, 13], ['q2', 20, 16]])),
    },
    corner: [10, 10],
    movedCorner: [10, 8],
  };
  // 経度 ±180 の線の上の角。T は西（160..180）、H は東（-180..-160）。
  const seamScene: Scene = {
    make: () => {
      const s = new Session([]);
      s.add(0, face('T', [['t0', 160, 0], ['d', -180, 0], ['t2', -180, 20], ['t3', 160, 20]]));
      s.add(0, face('H', [['d', -180, 0], ['h1', -160, 0], ['h2', -160, 20], ['t2', -180, 20]]));
      s.move(3000, 'T', 'd', c(-180, 2));
      s.add(100, face('K', [['k0', -178, -6], ['k1', -176, -12], ['k2', -172, -12]]));
      return s;
    },
    steps: {
      carve: (s) => s.drill(2000, 'T', [c(180, 0), c(174, 8), c(170, 2)]),
      k: (s) => s.snap(2500, 'K', 'k0', s.idAt(2500, 'H', -180, 0)!),
      q: (s) => s.add(500, face('Q', [['k0', -178, -6], ['q1', -170, -3], ['q2', -170, -8]])),
    },
    corner: [-180, 0],
    movedCorner: [-180, 2],
  };
  // K は角と同じ位置に別の頂点 k0 を持つ（O と共有）。2500 年に K の k2 を動かして H に重ね、H を優先して削ると、k0 は角の
  // 頂点に揃い、O も付け替わる（競合解決の付け替え）。
  const weldScene: Scene = {
    make: () => {
      const s = new Session([]);
      s.add(0, box('T', 0, 20, 0, 20));
      s.add(0, box('H', 20, 40, 0, 20));
      s.add(100, face('K', [['k0', 20, 0], ['k1', 24, -12], ['k2', 28, -12]]));
      s.add(100, face('O', [['k0', 20, 0], ['o1', 22, -12], ['k1', 24, -12]]));
      s.own('K', 'g20_0', 'k0');
      s.own('O', 'g20_0', 'k0');
      s.move(3000, 'T', 'g20_0', c(20, 2));
      return s;
    },
    steps: {
      carve: (s) => s.drill(2000, 'T', CORNER),
      k: (s) => s.move(2500, 'K', 'k2', c(34, 4), (a, b) => (a === asFeatureId('K') ? b : a)),
      // Q は、500 年に O が引いている角の頂点へ吸着する。
      q: (s) => s.add(500, face('Q', [[s.idAt(500, 'O', 20, 0)!, 20, 0], ['q1', 20.5, -12], ['o1', 22, -12]])),
    },
    corner: [20, 0],
    movedCorner: [20, 2],
    with: ['O'],
  };
  const day = timePointYearMonthDay;
  const SCENES: readonly (readonly [string, Scene])[] = [
    ['穴あけ', drillScene(2000, 2500, 3000)],
    ['分割', splitScene],
    ['同じ年の中の月日で順になる形（2000 年 3 月の穴あけ・6 月の吸着・9 月に角が動く）', drillScene(day(2000, 3, 1), day(2000, 6, 1), day(2000, 9, 1))],
    ['経度 180 度の線の上の角', seamScene],
    ['競合解決で角に揃う', weldScene],
  ];
  for (const [label, scene] of SCENES) {
    it.each(ORDERS.map((order) => [order.join(' → '), order] as const))(`${label}: %s の順でも、Q は K と同じ頂点を引く`, (_name, order) => {
      const s = scene.make();
      for (const step of order) scene.steps[step](s);
      for (const when of [2400, 2500, 3000, scene.moveAt ?? 3000]) {
        const k = vertexOf(s, when, 'K', scene);
        for (const other of ['Q', ...(scene.with ?? [])]) {
          expect(vertexOf(s, when, other, scene), `${JSON.stringify(when)} の ${other}`).toBe(k);
        }
      }
      expect(vertexOf(s, 3000, 'K', scene)).toBeDefined();
      expect(s.reloadIssues()).toEqual([]);
    });
  }

  const CARVES = [
    ['分割', (s: Session) => s.split(2000, 'T', [c(-2, 10), c(22, 10)], 1)],
    ['穴あけ', (s: Session) => s.drill(2000, 'T', [c(20, 1), c(14, 8), c(10, 3)])],
  ] as const;
  const beforeResnap = (x1: number, x2: number): Session => {
    const s = new Session([]);
    s.add(0, box('T', 0, 20, 0, 20));
    s.add(0, box('H', 20, 40, 0, 20));
    s.add(0, face('X', [['x', 20, -2], ['x1', x1, -10], ['x2', x2, -10]]));
    s.move(1500, 'T', 'g20_0', c(20, 1));
    s.move(3000, 'T', 'g20_0', c(20, 2));
    s.snap(1000, 'T', 'g20_0', 'x');
    return s;
  };
  const addN = (s: Session, west = 24, east = 28): void =>
    s.add(500, face('N', [['g20_0', 20, 0], ['n1', west, -12], ['n2', east, -12]]), 'N');
  const resnapX = (s: Session): void => s.snap(2500, 'X', 'x', s.idAt(2500, 'H', 20, 1)!);
  const expectSharedCorner = (s: Session, staysOnNewPiece: boolean): void => {
    expect(s.idAt(500, 'N', 20, 0)).toBe('g20_0');
    for (const year of [1100, 1500, 2000]) {
      expect(s.idAt(year, 'X', 20, -2), `${String(year)} 年の X`).toBe('x');
      expect(s.idAt(year, 'N', 20, -2), `${String(year)} 年の N`).toBe('x');
    }
    const corner = s.idAt(2500, 'X', 20, 1);
    expect(corner).toBeDefined();
    expect(s.idAt(2500, 'N', 20, 1)).toBe(corner);
    expect(s.idAt(3000, 'H', 20, 2)).toBe('g20_0');
    if (staysOnNewPiece) {
      expect(s.idAt(3000, 'X', 20, 1)).toBe(corner);
      expect(s.idAt(3000, 'N', 20, 1)).toBe(corner);
      expect(s.idAt(3000, 'N', 20, 2)).toBeUndefined();
    } else {
      expect(s.idAt(3000, 'X', 20, 2)).toBe('g20_0');
      expect(s.idAt(3000, 'N', 20, 2)).toBe('g20_0');
    }
    expect(s.reloadIssues()).toEqual([]);
  };

  it('前に使った頂点の名が残っても、2500 年に改めて吸着した側から離れない', () => {
    const s = beforeResnap(15, 18);
    CARVES[0][1](s);
    resnapX(s);
    expect(s.reloadIssues()).toEqual([]);
    addN(s, 22, 25);
    expectSharedCorner(s, true);
  });

  it('2500 年に書いた吸着が、前の年の分割と穴あけで二度付け替わっても同じ側をたどる', () => {
    const s = beforeResnap(21, 22);
    resnapX(s);
    CARVES[0][1](s);
    const piece = s.root.histories.find((h) => h.featureId.startsWith('k-'))!.featureId;
    s.drill(2300, piece, [c(20, 1), c(17, 3), c(15, 4)]);
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(s.root))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`読み込めない: ${JSON.stringify(parsed)}`);
    s.root = manifestToProject(parsed.manifest);
    addN(s);
    expectSharedCorner(s, false);
  });

  for (const [label, carve] of CARVES) {
    for (const [corner, id, lat] of [['元の角', 'g20_0', 0], ['X の角', 'x', -2]] as const) {
      it(`${label}の前に 2800 年の X を元の角へ吸着してあれば、2500 年の X を吸着し直しても、500 年に${corner}へ足した N は 3000 年に X と一緒に動く`, () => {
        const s = beforeResnap(21, 22);
        s.snap(2800, 'X', 'x', 'g20_0');
        carve(s);
        resnapX(s);
        expect(s.reloadIssues()).toEqual([]);
        s.add(500, face('N', [[id, 20, lat], ['n1', 24, -12], ['n2', 28, -12]]), 'N');
        expect(s.idAt(2100, 'N', 20, -2)).toBe('x');
        const target = s.idAt(2500, 'X', 20, 1);
        expect(target).toBeDefined();
        for (const year of [2500, 2800]) expect(s.idAt(year, 'N', 20, 1), `${String(year)} 年の N`).toBe(target);
        expect(s.idAt(3000, 'X', 20, 2)).toBe('g20_0');
        expect(s.idAt(3000, 'N', 20, 2)).toBe('g20_0');
        expect(s.reloadIssues()).toEqual([]);
      });
    }
  }

  // X の角 x を、H の角と同じ点に別の頂点のまま置いてから、X を H に重ねて削る。
  const trimX = (s: Session): void => {
    s.move(2300, 'X', 'x', c(20, 1), preferMade, false);
    const target = s.idAt(2500, 'H', 20, 1);
    expect(target).toBeDefined();
    expect(target).not.toBe('x');
    s.move(2500, 'X', 'x2', c(34, 4), (a, b) => (a === asFeatureId('X') ? b : a));
  };
  for (const [label, carve] of CARVES) {
    const namesOf = (k: string) => ({ carve: label, k, q: 'N の追加' });
    const casesOf = (k: string) => ORDERS.map((order) => [order.map((step) => namesOf(k)[step]).join(' → '), order] as const);
    it.each(casesOf('X の吸着し直し'))('頂点の道具で %s の順でも、N は X が吸着し直した側に付いて行く', (_name, order) => {
      // X を東側へ描くと、先に元の角へ吸着してから分けても、3000 年の X は新しい片に削られない。
      const s = beforeResnap(21, 22);
      const steps = { carve, k: resnapX, q: addN };
      for (const step of order) steps[step](s);
      expectSharedCorner(s, order.indexOf('carve') < order.indexOf('k'));
    });
    it.each(casesOf('X を H で削る'))('%s の順でも、X と N は同じ角を共有し、H の角が動く 3000 年も動かない（B642）', (_name, order) => {
      const s = beforeResnap(21, 22);
      const steps = { carve, k: trimX, q: addN };
      for (const step of order) steps[step](s);
      // 先に分けてあれば、H の 2500 年の角は、新しい片と共有する 3000 年に動かない頂点なので、x はその角に揃う。
      if (order.indexOf('carve') < order.indexOf('k')) {
        expectSharedCorner(s, true);
        return;
      }
      // まだ分けていなければ、H の角は 3000 年に動く頂点なので、x は付け替わらない。
      for (const year of [2500, 3000]) {
        for (const owner of ['X', 'N']) expect(s.idAt(year, owner, 20, 1), `${String(year)} 年の ${owner}`).toBe('x');
      }
      expect(s.idAt(3000, 'H', 20, 2)).toBe('g20_0');
      expect(s.reloadIssues()).toEqual([]);
    });
  }
});

describe('B368 S6 — 角の付け替え: 後の年に確定してある吸着の記録を、前の年の穴あけの後も読める', () => {
  // T（西）と H（東）は角 g20_0 (20,0) を共有し、H は 2700 年に名前だけ変えた歴史の錨を持つ（だから、2000 年の穴あけは
  // 角を新しい頂点に作り直す）。
  const world = (...extra: readonly FeatureHistory[]): Session =>
    new Session([
      history([[0, box('T', 0, 20, 0, 20)]]),
      history([[0, box('H', 20, 40, 0, 20)], [2700, box('H', 20, 40, 0, 20, undefined, '改名後の H')]]),
      ...extra,
    ]);
  const HOLE = [c(20, 0), c(14, 8), c(10, 2)];
  const drill = (s: Session): void => {
    s.drill(2000, 'T', HOLE);
    // 前提: 角は新しい頂点に作り直され、前の年の H も同じ頂点を引く。
    expect(s.idAt(2000, 'H', 20, 0)).not.toBe('g20_0');
    expect(s.idAt(500, 'H', 20, 0)).toBe(s.idAt(2000, 'H', 20, 0));
  };

  it('角を 3000 年に別の面情報 G の角 g へ吸着してある: 500 年に角へ吸着した N は、穴あけの後に足しても先に足しても、3000 年から g を引く', () => {
    const G = face('G', [['g', 20, -2], ['g1', 16, -8], ['g2', 18, -8]]);
    const addN = (s: Session): void =>
      s.add(500, face('N', [[s.idAt(500, 'H', 20, 0)!, 20, 0], ['n1', 24, -10], ['n2', 28, -10]]));
    const last = world(history([[0, G]]));
    last.snap(3000, 'H', 'g20_0', 'g');
    drill(last);
    addN(last);
    const first = world(history([[0, G]]));
    addN(first);
    first.snap(3000, 'H', 'g20_0', 'g');
    drill(first);
    for (const s of [last, first]) {
      expect(s.starts('N')).toEqual([500, 3000]);
      expect(s.idAt(2000, 'N', 20, 0)).toBe(s.idAt(2000, 'H', 20, 0));
      expect(s.idAt(3000, 'H', 20, -2)).toBe('g');
      expect(s.idAt(3000, 'N', 20, -2)).toBe('g');
      expect(s.reloadIssues()).toEqual([]);
    }
  });

  it('2500 年に別の面情報 K の角 k をこの角へ吸着してある: 1000 年に k へ吸着した O は、穴あけの後に足しても先に足しても、2500 年から K と同じ頂点を引く', () => {
    const K = face('K', [['k', 19, -1], ['k1', 10, -8], ['k2', 14, -8]]);
    const addO = (s: Session): void => s.add(1000, face('O', [['k', 19, -1], ['o1', 22, -8], ['o2', 26, -8]]));
    const last = world(history([[0, K]]));
    last.snap(2500, 'K', 'k', 'g20_0');
    drill(last);
    addO(last);
    const first = world(history([[0, K]]));
    addO(first);
    first.snap(2500, 'K', 'k', 'g20_0');
    drill(first);
    for (const s of [last, first]) {
      expect(s.starts('O')).toEqual([1000, 2500]);
      const corner = s.idAt(2500, 'K', 20, 0);
      expect(corner).toBe(s.idAt(2500, 'H', 20, 0));
      expect(s.idAt(2500, 'O', 20, 0)).toBe(corner);
      expect(s.reloadIssues()).toEqual([]);
    }
  });
});

describe('B368 S6 — 競合解決の付け替え: 前の年へ付け替えられないときは、今までの書き方', () => {
  const A = face('A', [['a0', 0, 0], ['a1', 10, 0], ['d', 10, 10], ['a3', 0, 10]]);
  const C = face('C', [['a1', 10, 0], ['c1', 20, 0], ['c2', 20, 10], ['d', 10, 10]]);
  const D = (e: readonly [number, number]): Face => face('D', [['e', ...e], ['c2', 20, 10], ['x', 20, 20], ['b1', 10, 20]]);
  const B = face('B', [['e', 10, 10], ['b1', 10, 20], ['b2', 0, 20], ['b3', 0, 8]]);

  it('相手の角 e が前の年（0〜1000 年）に別の座標 (12,14) に居る: C は削った 2000 年に錨を立てて e を引き、前の年は d のまま。どの年も食い違わない', () => {
    const s = new Session([history([[0, A]]), history([[0, C]]), history([[0, D([12, 14])], [1000, D([10, 10])]])]);
    s.add(2000, B, 'B');
    expect(s.starts('C')).toEqual([0, 2000]);
    expect(s.idAt(1500, 'C', 10, 10)).toBe('d');
    expect(s.idAt(2000, 'C', 10, 10)).toBe('e');
    expect(s.overlaps()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('C が 1000 年にも錨を持つなら、1000 年の錨から e を引き、錨は増えない', () => {
    const s = new Session([
      history([[0, A], [1000, { ...A }]]),
      history([[0, C], [1000, { ...C }]]),
      history([[0, D([12, 14])], [1000, D([10, 10])]]),
    ]);
    s.add(2000, B, 'B');
    expect(s.starts('C')).toEqual([0, 1000]);
    expect(s.idAt(500, 'C', 10, 10)).toBe('d');
    expect(s.idAt(1500, 'C', 10, 10)).toBe('e');
    expect(s.idAt(1500, 'A', 10, 10)).toBe('e');
    expect(s.reloadIssues()).toEqual([]);
  });

  it('途中の年（1000 年）から付け替わったとき、500 年に d へ吸着した N を後から足しても、1000 年から e を引く（吸着したことの記録を名前の変わる年に足す）', () => {
    const C1 = face('C', [['a1', 10, 0], ['c1', 20, 0], ['d', 10, 10]]);
    const N = face('N', [['c1', 20, 0], ['c2', 20, 10], ['d', 10, 10]]);
    const make = (): Session =>
      new Session([history([[0, A], [1000, A]]), history([[0, C1], [1000, C1]]), history([[0, D([12, 14])], [1000, D([10, 10])]])]);
    const last = make();
    last.add(2000, B, 'B');
    expect(last.idAt(500, 'C', 10, 10)).toBe('d');
    last.add(500, N);
    expect(last.starts('N')).toEqual([500, 1000]);
    expect(last.idAt(500, 'N', 10, 10)).toBe('d');
    for (const year of [1000, 2000]) expect(last.idAt(year, 'N', 10, 10), `${String(year)} 年`).toBe('e');
    expect(last.reloadIssues()).toEqual([]);
  });

  it('相手の角 e が後の年（3000 年）に動く: 付け替えず、C はどの年も d のままで、歴史の錨も増えない（B642）', () => {
    const s = new Session([history([[0, A]]), history([[0, C]]), history([[0, D([10, 10])], [3000, D([11, 11])]])]);
    s.add(2000, B, 'B');
    expect(s.starts('C')).toEqual([0]);
    for (const year of [1000, 2000, 3000]) {
      expect(s.idAt(year, 'C', 10, 10), `${String(year)} 年の C`).toBe('d');
      expect(s.idAt(year, 'A', 10, 10), `${String(year)} 年の A`).toBe('d');
    }
    expect(s.idAt(3000, 'D', 11, 11)).toBe('e');
    expect(s.reloadIssues()).toEqual([]);
  });
});
