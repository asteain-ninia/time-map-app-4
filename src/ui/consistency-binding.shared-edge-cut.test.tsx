// 重なりの解決の削りが、隣と共有していた辺の途中を切る形（B448・B440）。
//
// 削る面 A が隣 N と辺 a–b を共有頂点でつないでいて、優先した面 B の境がその辺の途中を横切ると、A の新しい角 c は
// 辺 a–b の途中にできる。N にも c を入れないと、c は N の辺の途中に乗ったまま残る（T 字）。N も同じ B に削るときは、
// N の側の角が同じ交点から別に求まり、目盛り 1 つ違う頂点が並んで、動かしていない A と N の細い重なりを重なりの
// 解決がもう一度聞く。削りは、切った辺を共有していた隣にも同じ頂点を入れる（分割の「共有辺の途中を切る」FR-95 と
// 同じ決まり。`consistency-resolution.ts` の `shareCutBorderCorners`）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { createLeafFeature, referencedVertexIds, type LeafFeature } from '../domain/feature';
import { alignMultiPolygon } from '../domain/geo/seam';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type VertexId } from '../domain/ids';
import { checkConsistency, detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';

import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { applyChosenRepairs, buildRepairRows, defaultRepairChoices, REPAIR_OUTCOME, setRepairChoice } from './file-ops/repair-flow';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { applyToEnd } from '../test-support/apply-to-end';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = timePointYear;
/** 座標の目盛り（1000 万分の 1 度）。 */
const TICK = 1e-7;

/** 角。id を省くと `面の id-v番号`。隣と共有する角は同じ id を書く。 */
type Corner = readonly [lon: number, lat: number, id?: string];
interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

function face(id: string, corners: readonly Corner[]): Face {
  const vertices = corners.map(([lon, lat, vid], i) =>
    createVertex(asVertexId(vid ?? `${id}-v${String(i)}`), createCoordinate(lon, lat)));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 0),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id))]),
  );
  return { feature, vertices };
}

/** 記録 1 本。`end` が null なら終わりなし。 */
function history(f: Face, start: number, end: number | null = null): FeatureHistory {
  return {
    featureId: f.feature.id,
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${String(f.feature.id)}`), createAnchorSnapshot([f.feature], createVertexStore(f.vertices))),
          Y(start),
          end === null ? null : Y(end),
        ),
      ],
    },
  };
}

function rootOf(histories: readonly FeatureHistory[]): DomainRoot {
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}

function leafAt(root: DomainRoot, id: string, year: number): LeafFeature {
  const f = featuresAt(root, Y(year)).find((x) => x.id === asFeatureId(id));
  if (f?.kind !== 'leaf') throw new Error(`${id} が ${String(year)} 年に面として居ない`);
  return f;
}

/** その年に面が引く頂点（id と座標）。 */
function cornersAt(root: DomainRoot, id: string, year: number): readonly Vertex[] {
  const store = verticesAt(root, Y(year));
  return referencedVertexIds(leafAt(root, id, year)).map((v) => {
    const body = getVertex(store, v);
    if (body === undefined) throw new Error(`頂点 ${String(v)} の体が無い`);
    return body;
  });
}

function idAt(root: DomainRoot, id: string, year: number, lon: number, lat: number): VertexId | undefined {
  return cornersAt(root, id, year).find(
    (v) => Math.abs(v.coordinate.lon - lon) < TICK / 2 && Math.abs(v.coordinate.lat - lat) < TICK / 2,
  )?.id;
}

function areaAt(root: DomainRoot, id: string, year: number): number {
  const shape = resolveLeafShape(leafAt(root, id, year).shape, verticesAt(root, Y(year)));
  if (shape === undefined) throw new Error(`${id} の形が解けない`);
  return netLonLatArea(alignMultiPolygon(shape));
}

/** その年の面が引く頂点のうち、同じ点でないのに 2 目盛り以内にある組。 */
function nearPairsAt(root: DomainRoot, ids: readonly string[], year: number): readonly string[] {
  const seen = new Map<VertexId, Vertex>();
  for (const id of ids) for (const v of cornersAt(root, id, year)) seen.set(v.id, v);
  const all = [...seen.values()];
  const out: string[] = [];
  all.forEach((p, i) => {
    for (const q of all.slice(i + 1)) {
      const dLon = Math.abs(p.coordinate.lon - q.coordinate.lon);
      const dLat = Math.abs(p.coordinate.lat - q.coordinate.lat);
      if ((dLon > 0 || dLat > 0) && dLon < 2.5 * TICK && dLat < 2.5 * TICK) out.push(`${String(p.id)}/${String(q.id)}`);
    }
  });
  return out;
}

const tJunctions = (root: DomainRoot): readonly string[] =>
  detectUnsharedSeamInconsistencies(root.histories, CAL).map(
    (i) => `${String(i.detail)}:${i.featureIds.map(String).join(',')}`,
  );

describe('B440: 2 つの面の境をまたいで重ねた面を優先すると、3 つの面が集まる所は 1 つの頂点になる', () => {
  // 甲と乙は斜めの境 (-30.1,-26)–(-22.2,-9) を共有頂点でつないでいる。丙は 1000 年から離れた所にあり、1500 年に
  // 面の移動で甲と乙の境をまたぐ所へ動かす。重なりは丙×甲と丙×乙の 2 行で、どちらも丙を残す。
  const kou = face('甲', [[-42, -26], [-30.1, -26, 's'], [-22.2, -9, 't'], [-42, -9]]);
  const otsu = face('乙', [[-30.1, -26, 's'], [-9, -26], [-9, -9], [-22.2, -9, 't']]);
  const hei = face('丙', [[-27.5, -65.6], [-13.8, -63.9], [-16.1, -47.3]]);
  const movedTo: readonly (readonly [number, number])[] = [[-27.5, -15.6], [-13.8, -13.9], [-16.1, 2.7]];

  function moveOver(): { readonly rounds: readonly (readonly string[])[]; readonly state: DomainRoot } {
    const root = rootOf([history(kou, 1000), history(otsu, 1000), history(hei, 1000)]);
    let n = 0;
    const binding = createLiveShapeEditBinding(
      { getRoot: () => root, nextVertexId: () => asVertexId(`new-v${String((n += 1))}`), nextRingId: () => asRingId(`new-r${String((n += 1))}`) },
      UI_COMMAND_LABEL.FeatureMove,
    );
    const moved = hei.vertices.map((v, i) => createVertex(v.id, createCoordinate(movedTo[i]![0], movedTo[i]![1])));
    const proposal = createEditProposal(hei.feature.id, Y(1500), buildSnapshot({ feature: hei.feature, vertices: moved }));
    let result = binding.startProcess(proposal);
    // 画面と同じく、解決は 1 つの口に回ごとに積む。
    const apply = applyToEnd(binding, proposal);
    const rounds: string[][] = [];
    for (let round = 0; round < 8 && result.status === PROCESS_STATUS.ConflictsPending; round += 1) {
      rounds.push(result.conflicts.map((c) => [String(c.a.featureId), String(c.b.featureId)].sort().join('×')).sort());
      result = apply(
        result.conflicts.map((c) => {
          // 丙が含まれる行は丙を残す。丙が含まれない行（動かしていない面どうし）が出たら、先の面を残して
          // 進める。
          const keep = c.b.featureId === hei.feature.id ? c.b : c.a;
          const trim = keep === c.a ? c.b : c.a;
          return { conflictId: c.id, priorityFeatureId: keep.featureId, adjustFeatureId: trim.featureId };
        }),
      );
    }
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    return { rounds, state: result.state };
  }

  it('重なりの解決は 1 回で終わり、動かしていない甲と乙の重なりを聞き直さない', () => {
    expect(moveOver().rounds).toEqual([['丙×乙', '丙×甲'].sort()]);
  });

  it('甲・乙・丙が同じ頂点を引き、目盛り 1 つ違う頂点の対も、つながっていない境も残らない', () => {
    const { state } = moveOver();
    const ids = (id: string): ReadonlySet<VertexId> => new Set(cornersAt(state, id, 1500).map((v) => v.id));
    const [a, b, c] = [ids('甲'), ids('乙'), ids('丙')];
    // 丙の元の角は甲か乙の内側にあるので、3 つすべてが参照する頂点は、丙の境が甲と乙の境を横切る所の 1
    // つだけ。
    expect([...a].filter((v) => b.has(v) && c.has(v))).toHaveLength(1);
    expect(nearPairsAt(state, ['甲', '乙', '丙'], 1500)).toEqual([]);
    expect(tJunctions(state)).toEqual([]);
    expect(checkConsistency(state, CAL).inconsistencies).toEqual([]);
  });

  it('動かす前の年の甲と乙は、歴史の錨が増えず、土地も変わらない', () => {
    const before = rootOf([history(kou, 1000), history(otsu, 1000), history(hei, 1000)]);
    const { state } = moveOver();
    for (const id of ['甲', '乙']) {
      const series = state.histories.find((h) => h.featureId === asFeatureId(id))!.series;
      // 削りがその年（1500 年）に立てる歴史の錨だけが増える。
      expect(series.entries.map((e) => e.start.year)).toEqual([1000, 1500]);
      expect(areaAt(state, id, 1200)).toBeCloseTo(areaAt(before, id, 1200), 5);
    }
  });
});

/** 修復で、`cut` が関わる重なりは全部 `cut` から差し引く。 */
function repairBySubtractingFrom(root: DomainRoot, cut: Face): DomainRoot {
  const rows = buildRepairRows(checkConsistency(root, CAL), { project: root, calendar: CAL });
  let choices = defaultRepairChoices(rows);
  for (const row of rows) {
    if (row.inconsistency.featureIds.includes(cut.feature.id)) {
      choices = setRepairChoice(choices, row.index, { adjust: cut.feature.id });
    }
  }
  const out = applyChosenRepairs(root, rows, choices, CAL);
  if (out.outcome !== REPAIR_OUTCOME.Applied) throw new Error(`修復が当たらない: ${out.outcome}`);
  return out.project;
}

describe('B448: 修復の差し引きで片方だけ削っても、削った面の新しい角は隣と共有頂点になる', () => {
  // 西と東は境 (10,0)–(10,10) を共有頂点でつないでいる。客は 1000〜1200 年に両方へ重なる（ファイルに元からある重なり）。
  // 修復で、西×客は西から差し引き、東×客は残す。西の新しい角 (10,5) は、西と東が共有していた境の途中にできる。
  const west = face('西', [[0, 0], [10, 0, 'p'], [10, 10, 'q'], [0, 10]]);
  const east = face('東', [[10, 0, 'p'], [20, 0], [20, 10], [10, 10, 'q']]);
  const guest = face('客', [[5, 5], [15, 5], [15, 15], [5, 15]]);
  const before = rootOf([history(west, 900), history(east, 900), history(guest, 1000, 1200)]);

  const subtractFromWestOnly = (): DomainRoot => repairBySubtractingFrom(before, west);

  it('東にも同じ頂点が入り、西と東の境に T 字が残らない', () => {
    const after = subtractFromWestOnly();
    const corner = idAt(after, '西', 1000, 10, 5);
    expect(corner).toBeDefined();
    expect(idAt(after, '東', 1000, 10, 5)).toBe(corner);
    expect(tJunctions(after).filter((line) => line.includes('西') && line.includes('東'))).toEqual([]);
  });

  it('東は歴史の錨が増えず、どの年の土地も変わらない', () => {
    const after = subtractFromWestOnly();
    const series = after.histories.find((h) => h.featureId === east.feature.id)!.series;
    expect(series.entries.map((e) => e.start.year)).toEqual([900]);
    for (const year of [950, 1000, 1100, 1300]) expect(areaAt(after, '東', year)).toBe(100);
    // 客が居なくなった年は、西も元の形へ戻る。
    expect(areaAt(after, '西', 1100)).toBe(75);
    expect(areaAt(after, '西', 1300)).toBe(100);
  });
});

describe('B448: 残す面の角が、削る面と隣の境の上にちょうど乗っていても、3 つの面が頂点を共有する', () => {
  // 左と右は境 (6,0)–(6,10) を共有頂点でつないでいる。中は右に重なり、左の辺が (6,4)–(6,6) で境に接する。
  const left = face('左', [[0, 0], [6, 0, 'p'], [6, 10, 'q'], [0, 10]]);
  const middle = face('中', [[6, 4], [9, 4], [9, 6], [6, 6]]);
  const right = face('右', [[6, 0, 'p'], [13, 0], [13, 10], [6, 10, 'q']]);

  it('修復で右から差し引くと、中の角 (6,4) と (6,6) が左にも右にも入る', () => {
    const after = repairBySubtractingFrom(rootOf([history(left, 1000), history(middle, 1000), history(right, 1000)]), right);
    for (const lat of [4, 6]) {
      const corner = idAt(after, '中', 1000, 6, lat);
      expect(corner).toBeDefined();
      expect([idAt(after, '左', 1000, 6, lat), idAt(after, '右', 1000, 6, lat)]).toEqual([corner, corner]);
    }
    expect(tJunctions(after)).toEqual([]);
    expect([areaAt(after, '左', 1000), areaAt(after, '右', 1000)]).toEqual([60, 64]);
  });
});
