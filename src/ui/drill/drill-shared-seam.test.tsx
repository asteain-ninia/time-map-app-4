// B281・B317・B318: 穴あけでできた穴リングと、新しくできた地物の領土リングは、同じ頂点を引く（分割の切り口と同じ
// 決まり）。穴が元の地物の外周の角・辺に接するときは、隣の面情報とも同じ頂点を引く（分割の切り口が隣の辺に乗る
// ときと同じ扱い。角は隣と同じ頂点、辺の途中は隣の辺にも同じ頂点を入れる）。
//
// 画面の穴あけ・「頂点」の道具と同じ確定の束ね（`createLiveDrillBinding`・`createLiveShapeEditBinding`）で確かめる。
// 見るもの:
//   - 同じ座標を、穴をあけた地物・新しくできた地物・隣が同じ頂点 id で引く。
//   - 共有頂点でつながっていない境の検出（`detectUnsharedSeamInconsistencies`）が何も言わない。
//   - 後の年に共有する頂点を動かすと、一緒に動く（隙間も重なりもできない）。
//   - データ整合性チェックと保存の前の検査が何も言わず、開き直しても同じ。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { drillRegion, toEditProposal as toDrillEditProposal } from '../../domain/drill/index';
import { createLeafFeature, FEATURE_KIND, type LeafFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import {
  checkConsistency,
  detectUnsharedSeamInconsistencies,
} from '../../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import {
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { createShape, createTerritoryRing, RING_KIND } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { createVertexReuseCheck } from '../../domain/vertex-reuse';
import { createLiveDrillBinding, createLiveShapeEditBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { applyToEnd, type ApplyingBinding } from '../../test-support/apply-to-end';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const Y = timePointYear;
const NEW_NAME = '新しい地物';
const c = createCoordinate;

/** 角の頂点の id（座標から決める。隣り合う面は同じ角を同じ id で引く）。 */
const cornerId = (x: number, y: number): string => `g${String(x)}_${String(y)}`;

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 四角の面 `name`（南西の角 (x0, y0)、幅 w・高さ h。角は南西から反時計回り）。`moved` は角の体の差し替え。 */
function tile(
  name: string,
  x0: number,
  y0: number,
  w: number,
  h: number,
  moved: Readonly<Record<string, WorldCoordinate>> = {},
): Face {
  const corners = [
    [x0, y0],
    [x0 + w, y0],
    [x0 + w, y0 + h],
    [x0, y0 + h],
  ] as const;
  const vertices = corners.map(([x, y]) => createVertex(asVertexId(cornerId(x, y)), moved[cornerId(x, y)] ?? c(x, y)));
  const feature = createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), vertices.map((v) => v.id))]),
  );
  return { feature, vertices };
}

/** 面の歴史。`records` は `[開始年, 面]` の並び（最後の記録に終わりは無い）。 */
function history(records: readonly (readonly [number, Face])[]): FeatureHistory {
  const id = records[0]![1].feature.id;
  return {
    featureId: id,
    series: {
      entries: records.map(([year, face], i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`anc-${String(id)}-${String(year)}`),
            createAnchorSnapshot([face.feature], createVertexStore(face.vertices)),
          ),
          Y(year),
          i + 1 < records.length ? Y(records[i + 1]![0]) : null,
        ),
      ),
    },
  };
}

/** 多角形の面 `name`。`points` は `[頂点の id, 経度, 緯度]` の並び（同じ id を渡した面どうしは、その頂点を共有する）。 */
function polygon(name: string, points: readonly (readonly [string, number, number])[]): Face {
  const vertices = points.map(([id, x, y]) => createVertex(asVertexId(id), c(x, y)));
  const feature = createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), vertices.map((v) => v.id))]),
  );
  return { feature, vertices };
}

const project = (histories: readonly FeatureHistory[]): DomainRoot => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

/** 名前だけ変えた面（形と頂点は同じ）。 */
const renamed = (face: Face, name: string): Face => ({
  feature: createLeafFeature(face.feature.id, createBasicAttributes(name, 0, 9999), COLOR, face.feature.shape),
  vertices: face.vertices,
});

/** 画面の真似: 確定済みの根を 1 つ持ち、id を通しで振る。競合解決のダイアログが出たら編集した側を優先して解く。 */
class Session {
  root: DomainRoot;
  /** 最後の確定で競合解決のダイアログが出たか。 */
  conflicted = false;
  /** 最後の確定で競合解決のダイアログに上がった地物の組（「甲×乙」。id の順に並べる）。 */
  conflictPairs: string[] = [];
  private n = 0;
  private readonly access = {
    getRoot: () => this.root,
    nextVertexId: () => asVertexId(`new-v-${String((this.n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((this.n += 1))}`),
  };
  constructor(root: DomainRoot) {
    this.root = root;
    expect(this.issues()).toEqual([]);
  }
  private commit<P>(
    binding: {
      startProcess: (p: P) => ProcessResult<DomainRoot>;
      applyResolutionsWithProgressFor: ApplyingBinding<P>['applyResolutionsWithProgressFor'];
    },
    proposal: P,
    edited: readonly FeatureId[],
  ): void {
    const before = this.root;
    let res = binding.startProcess(proposal);
    this.conflicted = res.status === PROCESS_STATUS.ConflictsPending;
    this.conflictPairs =
      res.status === PROCESS_STATUS.ConflictsPending
        ? res.conflicts.map((conflict) => [String(conflict.a.featureId), String(conflict.b.featureId)].sort().join('×')).sort()
        : [];
    if (res.status === PROCESS_STATUS.ConflictsPending) {
      res = applyToEnd(binding, proposal)(
        res.conflicts.map((conflict) => {
          const aMine = edited.includes(conflict.a.featureId);
          return {
            conflictId: conflict.id,
            priorityFeatureId: aMine ? conflict.a.featureId : conflict.b.featureId,
            adjustFeatureId: aMine ? conflict.b.featureId : conflict.a.featureId,
          };
        }),
      );
    }
    if (res.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${JSON.stringify(res).slice(0, 400)}`);
    // 取り消しで確定の前に戻り、やり直しで確定の直後に戻る。
    const undone = res.command.undo(res.state).state;
    expect(JSON.stringify(serialize(undone))).toBe(JSON.stringify(serialize(before)));
    expect(JSON.stringify(serialize(res.command.redo(undone).state))).toBe(JSON.stringify(serialize(res.state)));
    this.root = res.state;
  }
  /** 穴あけ: `year` 年に `owner` へ、範囲 `region` の穴をあける。新しくできた地物の id を返す。 */
  drill(year: number, owner: string, region: readonly WorldCoordinate[]): string {
    const t = Y(year);
    const target = featuresAt(this.root, t).find((f) => f.id === asFeatureId(owner));
    if (target === undefined) throw new Error(`${owner} は ${String(year)} 年に居ない`);
    const drilled = drillRegion({
      target,
      store: verticesAt(this.root, t),
      region,
      editBaseTime: t,
      newProperties: { attributes: createBasicAttributes(NEW_NAME, 0, 9999), color: COLOR },
      ids: {
        nextFeatureId: () => asFeatureId(`made-${String((this.n += 1))}`),
        nextVertexId: this.access.nextVertexId,
        nextRingId: this.access.nextRingId,
      },
      // 画面と同じく、後ろの錨に出てくる頂点は新しくできた地物に使い回さない（`useDrillTool`）。
      reusable: createVertexReuseCheck(this.root.histories, t, CAL),
    });
    if (drilled.status !== 'drilled') throw new Error(`穴あけできない: ${drilled.message}`);
    this.commit(
      createLiveDrillBinding(this.access),
      toDrillEditProposal(drilled.proposal, drilled.anchorTime),
      [drilled.newFeatureId],
    );
    return String(drilled.newFeatureId);
  }
  /** 「頂点」の道具で、`year` 年に `owner` の頂点 `vertex` を `to` へ動かす。 */
  moveVertex(year: number, owner: string, vertex: string, to: WorldCoordinate): void {
    const feature = featuresAt(this.root, Y(year)).find((f) => f.id === asFeatureId(owner));
    if (feature === undefined) throw new Error(`${owner} は ${String(year)} 年に居ない`);
    this.commit(
      createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.VertexMove),
      createEditProposal(feature.id, Y(year), { feature, vertices: [createVertex(asVertexId(vertex), to)] }),
      [feature.id],
    );
  }
  /** `year` 年の面 `owner` の輪（種類と、頂点の「id@経度,緯度」の並び）。 */
  rings(year: number, owner: string): { kind: string; points: string[] }[] {
    const feature = featuresAt(this.root, Y(year)).find((f) => f.id === asFeatureId(owner));
    if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${owner} は ${String(year)} 年に面として居ない`);
    const store = verticesAt(this.root, Y(year)).byId;
    return feature.shape.rings.map((ring) => ({
      kind: ring.kind,
      points: ring.vertexIds.map((id) => {
        const at = store.get(id)?.coordinate;
        return `${String(id)}@${at === undefined ? '?' : `${String(at.lon)},${String(at.lat)}`}`;
      }),
    }));
  }
  /** `year` 年に面 `owner` が座標 (lon, lat) で引く頂点の id（無ければ undefined。2 つ以上あれば投げる）。 */
  idAt(year: number, owner: string, lon: number, lat: number): string | undefined {
    const suffix = `@${String(lon)},${String(lat)}`;
    const found = new Set(
      this.rings(year, owner)
        .flatMap((ring) => ring.points)
        .filter((p) => p.endsWith(suffix))
        .map((p) => p.slice(0, -suffix.length)),
    );
    if (found.size > 1) throw new Error(`${owner} が ${suffix} に別々の頂点を持つ: ${[...found].join(', ')}`);
    return [...found][0];
  }
  /** `year` 年の面 `owner` の穴リングの頂点 id（並べ替え済み）。 */
  holeIds(year: number, owner: string): string[] {
    return this.rings(year, owner)
      .filter((ring) => ring.kind === RING_KIND.Hole)
      .flatMap((ring) => ring.points.map((p) => p.split('@')[0]!))
      .sort();
  }
  /** `year` 年の面 `owner` の領土リングの頂点 id（並べ替え済み）。 */
  territoryIds(year: number, owner: string): string[] {
    return this.rings(year, owner)
      .filter((ring) => ring.kind === RING_KIND.Territory)
      .flatMap((ring) => ring.points.map((p) => p.split('@')[0]!))
      .sort();
  }
  /** 共有頂点でつながっていない境（地物の組と形）。 */
  /** 地物 `id` の歴史の錨の始まりの年。 */
  anchorStarts(id: string): number[] {
    const h = this.root.histories.find((x) => x.featureId === asFeatureId(id));
    return h === undefined ? [] : h.series.entries.map((e) => e.start.year);
  }
  seams(): string[] {
    return detectUnsharedSeamInconsistencies(this.root.histories, CAL).map(
      (i) => `${String(i.detail)}:${i.featureIds.map(String).join(',')}`,
    );
  }
  /** データ整合性チェック・保存の前の検査・開き直した後のデータ整合性チェックが言うこと。 */
  issues(): string[] {
    const list = (root: DomainRoot): string[] =>
      checkConsistency(root, CAL).inconsistencies.map((i) => `${String(i.kind)}:${String(i.detail)}:${i.featureIds.map(String).join(',')}`);
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(this.root))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`parse: ${parsed.outcome}`);
    return [
      ...list(this.root),
      ...checkBeforeSave(this.root, CAL).map((v) => `保存の前: ${JSON.stringify(v).slice(0, 200)}`),
      ...list(manifestToProject(parsed.manifest)).map((s) => `開き直し: ${s}`),
    ];
  }
}

describe('穴あけの穴リングと、新しくできた地物の領土リングは、同じ頂点を引く（B281）', () => {
  it('面の中に四角の穴をあけると、穴の 4 つの角を、元の地物と新しくできた地物が同じ頂点で引く', () => {
    const s = new Session(project([history([[0, tile('T', 0, 0, 40, 20)]])]));
    const made = s.drill(2000, 'T', [c(10, 5), c(30, 5), c(30, 15), c(10, 15)]);
    expect(s.holeIds(2000, 'T')).toHaveLength(4);
    expect(s.territoryIds(2000, made)).toEqual(s.holeIds(2000, 'T'));
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
  });

  it('後の年に新しくできた地物の角を動かすと、元の地物の穴の角も一緒に動く（隙間も重なりもできない）', () => {
    const s = new Session(project([history([[0, tile('T', 0, 0, 40, 20)]])]));
    const made = s.drill(2000, 'T', [c(10, 5), c(30, 5), c(30, 15), c(10, 15)]);
    const corner = s.idAt(2000, made, 30, 15);
    expect(corner).toBeDefined();
    // 内側へ動かす（別々の頂点なら隙間ができた）。
    s.moveVertex(2500, made, corner!, c(25, 12));
    expect(s.conflicted).toBe(false);
    expect(s.idAt(2500, 'T', 25, 12)).toBe(corner);
    expect(s.idAt(2500, 'T', 30, 15)).toBeUndefined();
    // 外側へ動かす（別々の頂点なら元の地物と重なって、競合解決のダイアログが出た）。
    s.moveVertex(3000, made, corner!, c(33, 17));
    expect(s.conflicted).toBe(false);
    expect(s.idAt(3000, 'T', 33, 17)).toBe(corner);
    // 動かす前の年は、あけた時の形のまま。
    expect(s.idAt(2000, 'T', 30, 15)).toBe(corner);
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
  });

  it('格子に乗らない斜めの範囲でも、穴の頂点は全部、両方の地物が同じ頂点で引く（教訓 §5.94）', () => {
    const s = new Session(project([history([[0, tile('T', 0, 0, 40, 20)]])]));
    const made = s.drill(2000, 'T', [
      c(10.12345678, 5.76543219),
      c(29.33333333, 6.11111111),
      c(23.98765432, 11.45678912),
      c(17.77777777, 14.99999999),
    ]);
    expect(s.holeIds(2000, 'T')).toHaveLength(4);
    expect(s.territoryIds(2000, made)).toEqual(s.holeIds(2000, 'T'));
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
  });

  it('元の地物が後の年に歴史の錨を持つとき、その年の元の地物が新しくできた地物に削られても、穴の頂点は年で別の頂点にならない', () => {
    const t = tile('T', 0, 0, 40, 20);
    // 2500 年の錨は名前を変え、南西の角だけ (-2,0) へ動かす。あける前の形と幾何同一だと B77 の裁定
    // （2026-12-22）で新しい地物は 2500 年で終わり、後の年の穴の共有を見られないため、形を少し変えて
    // 質問で決める経路にする（形同一で終わる方は `split-later-anchor-b77.test.tsx` が見る）。
    const later = renamed(tile('T', 0, 0, 40, 20, { [cornerId(0, 0)]: c(-2, 0) }), '改名後の T');
    const s = new Session(project([history([[0, t], [2500, later]])]));
    const made = s.drill(2000, 'T', [c(10, 5), c(30, 5), c(30, 15), c(10, 15)]);
    // 2500 年からの T は穴の無い形に戻り、新しくできた地物と重なるので、競合解決のダイアログが出る。
    // 新しくできた地物を優先して解くので、2500 年の T が削られても穴の頂点は同じ id のまま。
    expect(s.conflicted).toBe(true);
    for (const year of [2000, 2600]) {
      expect(s.holeIds(year, 'T'), `${String(year)} 年`).toEqual(s.territoryIds(year, made));
    }
    expect(s.holeIds(2600, 'T')).toEqual(s.holeIds(2000, 'T'));
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
  });
});

describe('穴が元の地物の外周の角・辺に接するときは、隣の面情報とも同じ頂点を引く（分割の切り口と同じ扱い。B281・B317・B318）', () => {
  it('穴の角を、隣と共有する外周の角に重ねると、新しくできた地物もその角を隣と同じ頂点で引く', () => {
    const s = new Session(project([history([[0, tile('T', 0, 0, 20, 20)]]), history([[0, tile('E', 20, 0, 20, 20)]])]));
    const made = s.drill(2000, 'T', [c(20, 0), c(14, 8), c(10, 2)]);
    expect(s.idAt(2000, made, 20, 0)).toBe(cornerId(20, 0));
    expect(s.idAt(2000, 'T', 20, 0)).toBe(cornerId(20, 0));
    expect(s.idAt(2000, 'E', 20, 0)).toBe(cornerId(20, 0));
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
    // 後の年に隣の角を動かすと、新しくできた地物の角も一緒に動く。
    s.moveVertex(3000, 'E', cornerId(20, 0), c(21, -1));
    expect(s.idAt(3000, made, 21, -1)).toBe(cornerId(20, 0));
    expect(s.idAt(3000, 'T', 21, -1)).toBe(cornerId(20, 0));
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
  });

  it('範囲の頂点が、隣と共有する辺の途中に乗ると、隣の辺にも同じ頂点が入る（B317）', () => {
    const s = new Session(project([history([[0, tile('A', 0, 0, 10, 10)]]), history([[0, tile('B', 10, 0, 10, 10)]])]));
    const made = s.drill(1200, 'A', [c(4, 2), c(10, 2), c(7, 8)]);
    const onEdge = s.idAt(1200, made, 10, 2);
    expect(onEdge).toBeDefined();
    expect(s.idAt(1200, 'A', 10, 2)).toBe(onEdge);
    expect(s.idAt(1200, 'B', 10, 2)).toBe(onEdge);
    // 穴あけより前の年も、隣と元の地物は同じ頂点を一直線に引く（形は変わらない）。隣の歴史の錨は増えない（B368）。
    expect(s.idAt(1000, 'B', 10, 2)).toBe(onEdge);
    expect(s.idAt(1000, 'A', 10, 2)).toBe(onEdge);
    expect(s.anchorStarts('B')).toEqual([0]);
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
    // 後の年にその頂点を隣の側へ動かすと、隣も付いて来る（重なりの競合解決のダイアログは出ない）。
    s.moveVertex(2000, 'A', onEdge!, c(11, 3));
    expect(s.conflicted).toBe(false);
    expect(s.idAt(2000, 'B', 11, 3)).toBe(onEdge);
    expect(s.idAt(2000, made, 11, 3)).toBe(onEdge);
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
  });

  it('範囲の辺が、隣と共有する外周の辺に沿うと、その両端の頂点が隣の辺にも入る', () => {
    const s = new Session(project([history([[0, tile('A', 0, 0, 10, 10)]]), history([[0, tile('S', 0, -10, 10, 10)]])]));
    const made = s.drill(1200, 'A', [c(2, 0), c(8, 0), c(5, 6)]);
    for (const x of [2, 8]) {
      const id = s.idAt(1200, made, x, 0);
      expect(id, `(${String(x)}, 0)`).toBeDefined();
      expect(s.idAt(1200, 'A', x, 0), `(${String(x)}, 0)`).toBe(id);
      expect(s.idAt(1200, 'S', x, 0), `(${String(x)}, 0)`).toBe(id);
    }
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
  });

  it('後の年に歴史の錨を持つ面情報に、外周の辺に沿う穴をあけても、元の地物の頂点は年で別の頂点にならない（B318）', () => {
    const a = tile('A', 0, 0, 10, 10);
    // 2500 年の錨は名前を変え、北西の角だけ (-2,10) へ動かす。あける前の形と幾何同一だと B77 の裁定
    // （2026-12-22）で新しい地物は 2500 年で終わり、後の年の共有を見られないため、形を少し変えて
    // 質問で決める経路にする（南の辺は変えないので、穴の両端の共有の見どころはそのまま）。
    const later = renamed(tile('A', 0, 0, 10, 10, { [cornerId(0, 10)]: c(-2, 10) }), '改名後の A');
    const s = new Session(project([history([[0, a], [2500, later]])]));
    const made = s.drill(1200, 'A', [c(2, 0), c(8, 0), c(5, 6)]);
    expect(s.conflicted).toBe(true);
    for (const x of [2, 8]) {
      const id = s.idAt(1200, made, x, 0);
      expect(id, `(${String(x)}, 0)`).toBeDefined();
      for (const year of [1200, 2000, 2500, 3000]) {
        expect(s.idAt(year, 'A', x, 0), `${String(year)} 年の A の (${String(x)}, 0)`).toBe(id);
        expect(s.idAt(year, made, x, 0), `${String(year)} 年の新しくできた地物の (${String(x)}, 0)`).toBe(id);
      }
    }
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
    // 3000 年に A のその頂点を動かすと、新しくできた地物も一緒に動く。
    const left = s.idAt(3000, 'A', 2, 0)!;
    s.moveVertex(3000, 'A', left, c(1.5, -0.5));
    expect(s.conflicted).toBe(false);
    expect(s.idAt(3000, made, 1.5, -0.5)).toBe(left);
    expect(s.seams()).toEqual([]);
    expect(s.issues()).toEqual([]);
  });

  // 斜めの辺を共有する 2 面（A が西、B が東。共有辺 p–q は経度 ＋ 緯度 ＝ 30.3 の線の上）が、どちらも 2500 年に
  // 歴史の錨を持つ（B は名前だけ、A は名前と西の点 o を (9,10) へ動かした形）。A の形を少し変えるのは、
  // あける前の形と幾何同一だと B77 の裁定（2026-12-22）で新しい地物は 2500 年で終わり、後の年まで
  // 3 つの面の共有を見られないため。範囲の 1 点を共有辺の途中（ちょうど辺の上）に置く。2500 年の A は穴の無い形に
  // 戻るので、新しくできた地物と重なり、競合解決のダイアログが出る。共有辺の途中の頂点は、A と B の全部の歴史の錨
  // （0 年・2500 年）に入る（分割の切り口と同じ。B368）。
  //
  // 途中の頂点は 10 進では辺の上にちょうど乗るが、浮動小数では辺からごくわずかに外れる。A と B が同じ錨で同じ点を
  // 通って折れるので、「A × B」の組はダイアログに上がらない（B の錨にだけ入れていたときは、2 つ目の点で A の側へ
  // 外れて重なりと数えられた）。前の年（1000 年）にも、重なりの組は無い。
  it.each([
    { lon: 15.4875, lat: 14.8125 },
    { lon: 14.745, lat: 15.555 },
  ])(
    '斜めの共有辺の途中 ($lon, $lat) に範囲の 1 点を置いた穴あけは、両方の面が後の年に歴史の錨を持っても、前の年から後の年まで 3 つの面が同じ頂点でつながる',
    ({ lon, lat }) => {
      const a = polygon('A', [['o', 10, 10], ['p', 15.9, 14.4], ['q', 14.25, 16.05]]);
      const aLater = polygon('A', [['o', 9, 10], ['p', 15.9, 14.4], ['q', 14.25, 16.05]]);
      const b = polygon('B', [['p', 15.9, 14.4], ['far', 20, 20], ['q', 14.25, 16.05]]);
      const s = new Session(
        project([
          history([[0, a], [2500, renamed(aLater, '改名後の A')]]),
          history([[0, b], [2500, renamed(b, '改名後の B')]]),
        ]),
      );
      const made = s.drill(2000, 'A', [c(lon, lat), c(13, 13.5), c(13.5, 14.5)]);
      expect(s.conflictPairs).toEqual([['A', made].sort().join('×')]);
      const onEdge = s.idAt(2000, made, lon, lat);
      expect(onEdge).toBeDefined();
      for (const year of [1000, 2000, 2600]) {
        expect(s.idAt(year, 'A', lon, lat), `${String(year)} 年の A`).toBe(onEdge);
        expect(s.idAt(year, 'B', lon, lat), `${String(year)} 年の B`).toBe(onEdge);
      }
      expect(s.idAt(2600, made, lon, lat), '2600 年の新しくできた地物').toBe(onEdge);
      expect(s.seams()).toEqual([]);
      expect(s.issues()).toEqual([]);
    },
  );

  it('穴の角を重ねた外周の角が、後の年の歴史の錨で動いているとき、新しくできた地物はその角を新しい頂点で引き、隣も角が動く年までは同じ頂点に付け替わる（隣の歴史の錨は増えない。B368）', () => {
    // T と東隣の E は、3000 年に共有する角 (20,0) を (20,-2) へ動かした歴史の錨を持つ。
    const moved = { [cornerId(20, 0)]: c(20, -2) };
    const s = new Session(
      project([
        history([[0, tile('T', 0, 0, 20, 20)], [3000, tile('T', 0, 0, 20, 20, moved)]]),
        history([[0, tile('E', 20, 0, 20, 20)], [3000, tile('E', 20, 0, 20, 20, moved)]]),
      ]),
    );
    const made = s.drill(2000, 'T', [c(20, 0), c(14, 8), c(10, 2)]);
    // あけた年は、3 つの面が同じ（新しい）頂点で角を引く。後の年に動く元の頂点は、新しくできた地物に使い回さない。
    const corner = s.idAt(2000, made, 20, 0);
    expect(corner).toBeDefined();
    expect(corner).not.toBe(cornerId(20, 0));
    expect(s.idAt(2000, 'T', 20, 0)).toBe(corner);
    expect(s.idAt(2000, 'E', 20, 0)).toBe(corner);
    // あける前の年も同じ頂点。角が動いた 3000 年の隣は、記録どおり元の頂点のまま。
    expect(s.idAt(1000, 'E', 20, 0)).toBe(corner);
    expect(s.idAt(1000, 'T', 20, 0)).toBe(corner);
    expect(s.idAt(3000, 'E', 20, -2)).toBe(cornerId(20, 0));
    expect(s.issues()).toEqual([]);
  });
});
