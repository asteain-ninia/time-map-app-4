// B673: 後の年に同じ形の歴史の錨を持つ面情報を分割した後で、隣の面情報の存続期間を、分割した年をまたいで延ばすと、
// 延ばした期間に、境の角が同じ座標の別々の頂点になっていた。存続期間の確定が、延ばした期間の角の番号を隣と揃える
// （`src/domain/editing/extended-span-corners.ts`）。
//
// 見本: エー (0,0)-(10,10) は 1000 年から。1300 年に同じ形の歴史の錨（改名だけ）を持つ。ビー (10,0)-(20,10) は右隣で、
// 角 (10,0)・(10,10) をエーと共有する。分割は 1200 年に (0,6.5)-(10,4) で切り、下の片がエーを継ぐ。
//
// 画面と同じ確定の束ね（`createLiveKnifeBinding`・`createLiveIntervalBinding`）を通す。
//
//   npx vitest run src/ui/consistency-binding.b673-extend-shared.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { createLeafFeature, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import {
  checkConsistency,
  detectUnsharedSeamInconsistencies,
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type FeatureHistory,
} from '../domain/persistence/index';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { compare as compareTime } from '../domain/time/normalized';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createVertexReuseCheck } from '../domain/vertex-reuse';
import { createLiveKnifeBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { featuresAt, verticesAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP, buildChangeStartIntent, buildSetEndIntent } from './property/index';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { applyToEnd } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(false, '#111111', '#222222', '#333333');
type When = number | TimePoint;
const Y = (when: When): TimePoint => (typeof when === 'number' ? timePointYear(when) : when);
const c = createCoordinate;
const text = (t: TimePoint | null): string => {
  if (t === null) return '∞';
  if (t.granularity === 'year') return String(t.year);
  const month = `${String(t.year)}/${String(t.month)}`;
  return t.granularity === 'yearMonth' ? month : `${month}/${String(t.day)}`;
};

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 面 `id`。`points` は `[頂点の id, 経度, 緯度]`（同じ id を渡した面どうしは、その頂点を共有する）。 */
function face(id: string, points: readonly (readonly [string, number, number])[], name = id): Face {
  const vertices = points.map(([vid, lon, lat]) => createVertex(asVertexId(vid), c(lon, lat)));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
  );
  return { feature, vertices };
}

/** 四角 (w..e)×(s..n)。角の頂点の id は座標から決める（隣り合う四角は同じ角を同じ id で引く）。`own` の角は自分だけの id にする。 */
function box(id: string, w: number, e: number, s: number, n: number, name = id, own: readonly string[] = []): Face {
  const corner = (x: number, y: number): readonly [string, number, number] => {
    const shared = `g${String(x)}_${String(y)}`;
    return [own.includes(shared) ? `${id}-${shared}` : shared, x, y];
  };
  return face(id, [corner(w, s), corner(e, s), corner(e, n), corner(w, n)], name);
}

/** 地物の歴史。`records` は `[開始, 面]`（最後の記録に終わりは無い。`end` で最後の記録に終わりを付ける）。 */
function history(records: readonly (readonly [When, Face])[], end?: When): FeatureHistory {
  const id = records[0]![1].feature.id;
  return {
    featureId: id,
    series: {
      entries: records.map(([when, f], i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`anc-${String(id)}-${text(Y(when))}`), {
            features: [f.feature],
            vertices: createVertexStore(f.vertices),
          }),
          Y(when),
          i + 1 < records.length ? Y(records[i + 1]![0]) : end === undefined ? null : Y(end),
        ),
      ),
    },
  };
}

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
    this.root = {
      histories,
      settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: false },
      baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
      uiSettings: DEFAULT_UI_SETTINGS,
    };
  }
  private leafAt(when: When, id: string): LeafFeature {
    const f = featuresAt(this.root, Y(when)).find((x) => x.id === asFeatureId(id));
    if (f?.kind !== 'leaf') throw new Error(`${id} は ${text(Y(when))} に面情報として居ない`);
    return f;
  }
  /** 分割: `when` に `owner` を `line` で分ける（既定では最初の片が継ぐ）。 */
  split(when: When, owner: string, line: readonly WorldCoordinate[], inheritanceIndex = 0): void {
    const t = Y(when);
    const target = this.leafAt(when, owner);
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
      reusable: createVertexReuseCheck(this.root.histories, t, calendar, this.root.snapMarks),
    });
    const res = createLiveKnifeBinding(this.access).startProcess(toEditProposal(proposal, t));
    if (res.status !== PROCESS_STATUS.Committed) throw new Error(`分割が確定しない: ${JSON.stringify(res).slice(0, 300)}`);
    this.root = res.state;
  }
  /** 「頂点」の道具: `when` に `owner` の頂点 `vertex` を `to` へ動かす。 */
  move(when: When, owner: string, vertex: string, to: WorldCoordinate): void {
    const res = createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.VertexMove).startProcess(
      createEditProposal(asFeatureId(owner), Y(when), {
        feature: this.leafAt(when, owner),
        vertices: [createVertex(asVertexId(vertex), to)],
      }),
    );
    if (res.status !== PROCESS_STATUS.Committed) throw new Error(`移動が確定しない: ${JSON.stringify(res).slice(0, 300)}`);
    this.root = res.state;
  }
  private anchorAt(id: string, start: When) {
    const entry = this.root.histories
      .find((h) => h.featureId === asFeatureId(id))
      ?.series.entries.find((e) => compareTime(e.start, Y(start), calendar) === 0);
    if (entry === undefined) throw new Error(`${id} に ${text(Y(start))} からの歴史の錨が無い`);
    return entry.anchor.id;
  }
  /** 存続期間の確定。重なりの解決が出たら、`keep` の地物を残す（渡さなければ、出たら失敗）。 */
  private interval(intent: Parameters<ReturnType<typeof createLiveIntervalBinding>['start']>[0], keep?: string): void {
    const binding = createLiveIntervalBinding(this.access);
    const begun = binding.start(intent);
    if (!begun.ok) throw new Error(`存続期間の組み立てが断った: ${begun.reason.code}`);
    let result = begun.result;
    if (result.status === PROCESS_STATUS.ConflictsPending && keep !== undefined) {
      result = applyToEnd(binding, begun.proposal)(
        result.conflicts.map((conflict) => {
          const kept = conflict.a.featureId === asFeatureId(keep) ? conflict.a.featureId : conflict.b.featureId;
          return {
            conflictId: conflict.id,
            priorityFeatureId: kept,
            adjustFeatureId: kept === conflict.a.featureId ? conflict.b.featureId : conflict.a.featureId,
          };
        }),
      );
    }
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`存続期間が確定しない: ${result.status}`);
    this.root = result.state;
  }
  /** 右サイドバー: `id` の `from` からの歴史の錨の開始を `to` にする。 */
  start(id: string, from: When, to: When): void {
    this.interval(buildChangeStartIntent(asFeatureId(id), this.anchorAt(id, from), Y(to)));
  }
  /** 右サイドバー: `id` の `from` からの歴史の錨の終了を `to` にする（null は終了年なし）。重なったら `keep` を残す。 */
  end(id: string, from: When, to: When | null, keep?: string): void {
    this.interval(buildSetEndIntent(asFeatureId(id), this.anchorAt(id, from), to === null ? null : Y(to)), keep);
  }
  /** 右サイドバー: `id` の `from` からの歴史の錨を削除する。 */
  deleteAnchor(id: string, from: When): void {
    this.interval({ featureId: asFeatureId(id), anchorId: this.anchorAt(id, from), op: ANCHOR_INTERVAL_OP.Delete });
  }
  /** `when` に地物 `id` が (lon, lat) に引く頂点の id。 */
  idAt(when: When, id: string, lon: number, lat: number): string | undefined {
    const f = featuresAt(this.root, Y(when)).find((x) => x.id === asFeatureId(id));
    if (f?.kind !== 'leaf') return undefined;
    const store = verticesAt(this.root, Y(when));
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
  /** 保存して開き直したときのデータ整合性チェックの行。 */
  reloadIssues(): string[] {
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(this.root))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) return [`parse:${String(parsed.outcome)}`];
    return checkConsistency(manifestToProject(parsed.manifest), calendar).inconsistencies.map(
      (i) => `${String(i.kind)}:${String(i.detail)}`,
    );
  }
  /** 記録の全部（地物ごとに、歴史の錨の期間と、輪の頂点の id と座標）と、吸着したことの記録。 */
  records(): string[] {
    const rows = [...this.root.histories]
      .sort((p, q) => String(p.featureId).localeCompare(String(q.featureId)))
      .flatMap((h) =>
        h.series.entries.map((e) => {
          const rings = e.anchor.snapshot.features.flatMap((f) =>
            f.kind !== 'leaf'
              ? []
              : f.shape.rings.map((r) =>
                  r.vertexIds
                    .map((v) => {
                      const p = getVertex(e.anchor.snapshot.vertices, v)?.coordinate;
                      return `${String(v)}(${String(p?.lon)},${String(p?.lat)})`;
                    })
                    .join(' '),
                ),
          );
          return `${String(h.featureId)} ${text(e.start)}〜${text(e.end)}: ${rings.join(' / ')}`;
        }),
      );
    const marks = (this.root.snapMarks ?? []).map((m) => `mark ${text(m.at)} ${String(m.from)}→${String(m.to)}`);
    return [...rows, ...marks];
  }
  /** 地物 `id` の歴史の錨の期間。 */
  spans(id: string): string[] {
    const h = this.root.histories.find((x) => x.featureId === asFeatureId(id));
    return (h?.series.entries ?? []).map((e) => `${text(e.start)}〜${text(e.end)}`);
  }
}

const A = box('a', 0, 10, 0, 10, 'エー');
const A_LATER = box('a', 0, 10, 0, 10, 'エー後');
const B = box('b', 10, 20, 0, 10, 'ビー');
const CUT: readonly WorldCoordinate[] = [c(-3, 7.25), c(13, 3.25)];
/** x = 5.25 で切る（エーとビーの境に触れない）。 */
const CUT_INSIDE: readonly WorldCoordinate[] = [c(5.25, -3), c(5.25, 13)];

/** エーは 1000 年から（`laterSame` なら 1300 年に同じ形の歴史の錨）。ビーは `bFrom` から（`bEnd` があれば終了年つき）。 */
const world = (bFrom: When, bEnd?: When, laterSame = true): Session =>
  new Session([history(laterSame ? [[1000, A], [1300, A_LATER]] : [[1000, A]]), history([[bFrom, B]], bEnd)]);

describe('B673: 存続期間を延ばした期間の角を、隣の面情報と同じ頂点にする', () => {
  it.each([1600, null])('B840: 終了年を %s に変え、隣が二度入れ替わっても、どの年も境の両端を共有する', (end) => {
    const own = ['g10_0', 'g10_10'];
    const s = new Session([
      history([[1000, A]], 1200),
      history([[1000, B]], 1200),
      history([[1200, box('c', 10, 20, 0, 10, 'シー', own)]], 1400),
      history([[1400, box('d', 10, 20, 0, 10, 'ディー', own)]]),
    ]);
    expect(s.seams()).toEqual([]);
    s.end('a', 1000, end);
    for (const [year, id] of [[1000, 'b'], [1200, 'c'], [1400, 'd']] as const) {
      for (const lat of [0, 10]) {
        expect(s.idAt(year, 'a', 10, lat)).toBe(s.idAt(year, id, 10, lat));
      }
    }
    expect(s.spans('a')).toHaveLength(1);
    expect(s.seams()).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('開始年を、分割した年より古い年へ動かす: 延ばした期間の角を共有し、逆の順で操作した記録と同じになる', () => {
    const s = world(1200);
    s.split(1200, 'a', CUT);
    s.start('b', 1200, 1100);

    expect(s.seams()).toEqual([]);
    expect(s.idAt(1150, 'b', 10, 10)).toBe(s.idAt(1150, 'a', 10, 10));
    expect(s.idAt(1150, 'b', 10, 0)).toBe(s.idAt(1150, 'a', 10, 0));
    // 歴史の錨は増えない（原則 1）。
    expect(s.spans('b')).toEqual(['1100〜∞']);
    expect(s.spans('a')).toEqual(['1000〜1200', '1200〜1300', '1300〜∞']);
    expect(s.reloadIssues()).toEqual([]);

    const reversed = world(1200);
    reversed.start('b', 1200, 1100);
    reversed.split(1200, 'a', CUT);
    expect(s.records()).toEqual(reversed.records());
  });

  it('ビーが分割した年より新しい年（1350 年）から居ても同じ', () => {
    const s = world(1350);
    s.split(1200, 'a', CUT);
    s.start('b', 1350, 1100);

    expect(s.seams()).toEqual([]);
    expect(s.idAt(1150, 'b', 10, 10)).toBe(s.idAt(1150, 'a', 10, 10));
    expect(s.spans('b')).toEqual(['1100〜∞']);

    const reversed = world(1350);
    reversed.start('b', 1350, 1100);
    reversed.split(1200, 'a', CUT);
    expect(s.records()).toEqual(reversed.records());
  });

  it('共有する辺に触れない分割でも、延ばした期間の 2 つの角を共有する', () => {
    const s = world(1200);
    // 西の片がエーを継ぎ、新しくできた東の片が、ビーと共有する 2 つの角を持つ。
    s.split(1200, 'a', CUT_INSIDE, 1);
    expect(s.idAt(1250, 'a', 10, 10)).toBeUndefined();
    s.start('b', 1200, 1100);

    expect(s.seams()).toEqual([]);
    expect(s.idAt(1150, 'b', 10, 10)).toBe(s.idAt(1150, 'a', 10, 10));
    expect(s.idAt(1150, 'b', 10, 0)).toBe(s.idAt(1150, 'a', 10, 0));
    expect(s.spans('b')).toEqual(['1100〜∞']);
  });

  it('終了年を、分割した年より新しい年へ延ばす: 分割で新しくできた地物と角を共有する', () => {
    const s = world(1000, 1200);
    s.split(1200, 'a', CUT);
    const piece = String(s.root.histories.find((h) => String(h.featureId).startsWith('k-'))!.featureId);
    s.end('b', 1000, 1250);

    expect(s.seams()).toEqual([]);
    expect(s.idAt(1220, 'b', 10, 10)).toBe(s.idAt(1220, piece, 10, 10));
    // 延ばす前の期間の境も共有したまま。
    expect(s.idAt(1100, 'b', 10, 10)).toBe(s.idAt(1100, 'a', 10, 10));
    expect(s.spans('b')).toEqual(['1000〜1250']);
    expect(s.reloadIssues()).toEqual([]);

    const reversed = world(1000, 1200);
    reversed.end('b', 1000, 1250);
    reversed.split(1200, 'a', CUT);
    expect(s.records()).toEqual(reversed.records());
  });

  it('延ばした期間で別の地物と重なり、延ばした地物を削る解決でも、角を共有し、延ばす前の期間の形は変わらない', () => {
    // ディーは 1200 年から (15,0)-(25,10)。ビーの終了を 1250 年へ延ばすと、1200〜1249 年に重なる。
    const s = new Session([
      history([[1000, A], [1300, A_LATER]]),
      history([[1000, B]], 1200),
      history([[1200, box('d', 15, 25, 0, 10, 'ディー')]]),
    ]);
    s.split(1200, 'a', CUT);
    const piece = String(s.root.histories.find((h) => String(h.featureId).startsWith('k-'))!.featureId);
    s.end('b', 1000, 1250, 'd');

    expect(s.idAt(1220, 'b', 10, 10)).toBe(s.idAt(1220, piece, 10, 10));
    expect(s.idAt(1100, 'b', 10, 10)).toBe(s.idAt(1100, 'a', 10, 10));
    // 1200 年より古い年のビーは元の四角のまま。1200 年からは、ディーに重なる分を削った形。
    expect(s.idAt(1100, 'b', 20, 10)).toBeDefined();
    expect(s.idAt(1220, 'b', 20, 10)).toBeUndefined();
    expect(s.idAt(1220, 'b', 15, 10)).toBeDefined();
    expect(s.spans('b')).toEqual(['1000〜1200', '1200〜1250']);
    expect(s.seams().filter((row) => row.startsWith('same-coordinate'))).toEqual([]);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('月日の時点でも同じ（1200/7/1 に分割し、ビーの開始を 1200/6/30 にする）', () => {
    const july = timePointYearMonthDay(1200, 7, 1);
    const june = timePointYearMonthDay(1200, 6, 30);
    const s = world(july);
    s.split(july, 'a', CUT);
    s.start('b', july, june);

    expect(s.seams()).toEqual([]);
    expect(s.idAt(june, 'b', 10, 10)).toBe(s.idAt(june, 'a', 10, 10));
  });

  it('開始年を、隣の歴史の錨が始まる年ちょうどへ動かしても共有する', () => {
    const s = world(1200);
    s.split(1200, 'a', CUT);
    s.start('b', 1200, 1000);

    expect(s.seams()).toEqual([]);
    expect(s.idAt(1000, 'b', 10, 10)).toBe(s.idAt(1000, 'a', 10, 10));
    expect(s.spans('a')).toEqual(['1000〜1200', '1200〜1300', '1300〜∞']);
  });

  it('同じ角に 3 つの面情報が集まる形: 延ばした期間の全部の面情報が同じ頂点を引く', () => {
    // シーは (10,10)-(20,20) で、1000 年から 1200 年まで。角 (10,10) をエーと共有する。
    const s = new Session([
      history([[1000, A], [1300, A_LATER]]),
      history([[1200, B]]),
      history([[1000, box('c', 10, 20, 10, 20, 'シー')]], 1200),
    ]);
    s.split(1200, 'a', CUT);
    s.start('b', 1200, 1100);

    expect(s.seams()).toEqual([]);
    const corner = s.idAt(1150, 'b', 10, 10);
    expect(s.idAt(1150, 'a', 10, 10)).toBe(corner);
    expect(s.idAt(1150, 'c', 10, 10)).toBe(corner);
    // 延ばした期間より古い年も、エーとシーは共有したまま。
    expect(s.idAt(1050, 'a', 10, 10)).toBe(s.idAt(1050, 'c', 10, 10));
    expect(s.spans('c')).toEqual(['1000〜1200']);
  });

  it('経度 180 度の線の上の角でも共有する', () => {
    // エーは経度 170〜180、ビーは経度 180（-180）〜-170。境は経度 180 度の線。
    const west = box('a', 170, 180, 0, 10, 'エー');
    const east = face('b', [['g180_0', 180, 0], ['g-170_0', -170, 0], ['g-170_10', -170, 10], ['g180_10', 180, 10]], 'ビー');
    const s = new Session([history([[1000, west], [1300, box('a', 170, 180, 0, 10, 'エー後')]]), history([[1200, east]])]);
    expect(s.seams()).toEqual([]);
    // 経度 175.25 で切る（境に触れない）。西の片がエーを継ぎ、新しくできた東の片が角 (180,0)・(180,10) を持つ。
    s.split(1200, 'a', [c(175.25, -3), c(175.25, 13)], 1);
    expect(s.idAt(1250, 'a', 180, 10)).toBeUndefined();
    expect(s.seams()).toEqual([]);
    s.start('b', 1200, 1100);

    expect(s.seams()).toEqual([]);
    expect(s.spans('b')).toEqual(['1100〜∞']);
    expect(s.reloadIssues()).toEqual([]);
  });

  it('隣の面情報は、頂点の番号だけが変わり、形と歴史の錨は変わらない', () => {
    const s = world(1200);
    s.split(1200, 'a', CUT);
    const coords = (): string[] =>
      s.records().filter((row) => !row.startsWith('b ')).map((row) => row.replace(/[\w-]+\(/g, '('));
    const before = coords();
    s.start('b', 1200, 1100);
    expect(coords()).toEqual(before);
  });

  it('延ばした期間の途中で隣の角が動く形: 同じ座標にある期間だけを共有し、隣の形は変えない', () => {
    // エーの角は 1000 年から (10,10)、1150 年から (10,12)、1200 年から (10,10)。年ごとに頂点が違う。
    const moved = face('a', [['g0_0', 0, 0], ['g10_0', 10, 0], ['m10_12', 10, 12], ['g0_10', 0, 10]], 'エー');
    const back = face('a', [['g0_0', 0, 0], ['g10_0', 10, 0], ['n10_10', 10, 10], ['g0_10', 0, 10]], 'エー');
    const neighbour = face('b', [['g10_0', 10, 0], ['g20_0', 20, 0], ['g20_10', 20, 10], ['n10_10', 10, 10]], 'ビー');
    const s = new Session([history([[1000, A], [1150, moved], [1200, back]]), history([[1200, neighbour]])]);
    const shapes = (): string[] =>
      s.records().filter((row) => row.startsWith('a ')).map((row) => row.replace(/[\w-]+\(/g, '('));
    const before = shapes();
    s.start('b', 1200, 1100);

    expect(s.idAt(1120, 'b', 10, 10)).toBe(s.idAt(1120, 'a', 10, 10));
    expect(shapes()).toEqual(before);
    expect(s.spans('a')).toEqual(['1000〜1150', '1150〜1200', '1200〜∞']);
    expect(s.spans('b')).toEqual(['1100〜∞']);
    // 1150〜1199 年は、ビーの角がエーの辺の途中に乗る形のまま（辺の途中へ頂点は追加しない）。
    expect(s.seams()).toEqual(['t-junction:a,b@1150']);
  });

  it('対照: 延ばす前から同じ座標で別々の頂点だった角は、延ばしても別々のまま', () => {
    // ビーの角 (10,10) は、エーと共有していない自分だけの頂点（共有を解除した形）。
    const separate = box('b', 10, 20, 0, 10, 'ビー', ['g10_10']);
    const s = new Session([history([[1000, A]]), history([[1200, separate]])]);
    const seamsBefore = s.seams();
    s.start('b', 1200, 1100);

    expect(seamsBefore).toEqual(['same-coordinate-different-vertex:a,b@1200']);
    expect(s.idAt(1300, 'b', 10, 10)).toBe('b-g10_10');
    expect(s.idAt(1300, 'a', 10, 10)).toBe('g10_10');
    expect(s.idAt(1150, 'b', 10, 10)).toBe('b-g10_10');
    expect(s.idAt(1150, 'a', 10, 10)).toBe('g10_10');
  });

  it('対照: エーに後の年の歴史の錨が無ければ、分割は頂点を使い回すので、延ばしても記録の頂点は変わらない', () => {
    const s = world(1200, undefined, false);
    s.split(1200, 'a', CUT);
    const before = s.records().filter((row) => !row.startsWith('b '));
    s.start('b', 1200, 1100);

    expect(s.seams()).toEqual([]);
    expect(s.records().filter((row) => !row.startsWith('b '))).toEqual(before);
  });

  it('歴史の錨の削除で 1 つ古い歴史の錨が延びる形でも、延びた期間の角を共有する', () => {
    // ビーは 1000 年からと 1250 年から（同じ形）の 2 本。1200 年の分割の後で 1250 年の歴史の錨を削除すると、
    // 1000 年の歴史の錨が 1250 年より新しい年まで延びる。
    const s = new Session([
      history([[1000, A], [1300, A_LATER]]),
      history([[1000, B], [1250, box('b', 10, 20, 0, 10, 'ビー後')]]),
    ]);
    s.split(1200, 'a', CUT);
    expect(s.seams()).toEqual([]);
    s.deleteAnchor('b', 1250);

    expect(s.seams()).toEqual([]);
    expect(s.spans('b')).toEqual(['1000〜∞']);
  });
});
