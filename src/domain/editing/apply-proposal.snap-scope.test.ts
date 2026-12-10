// B213 の約束の範囲（所有者の答え 2026-11-23、案 2。技術方針 §6.13）: 吸着と吸着し直しを **年の順に** 行う素直な
// 形だけを守る。
//
// 範囲の中:
//   - 吸着先の移動・吸着し直しの確定を、年の早い順に行う（同じ年なら何度でもよい）。地物の存続期間や錨は後から
//     動かさない。
//   - 前の年に吸着した地物 L は、その確定より先に足しても（下の forward）、最後に足しても（reverse）よい。最後に
//     足すときの L は、吸着した年より後に自分の記録を持たない（追加の道具で足す、または前から居るが後の年の錨を
//     持たない地物の頂点を「頂点」の道具で吸着する）。
// どちらの順でも、錨の開始・終わり・id、引く頂点の id、座標まで同じ記録になる。
//
// 範囲の外（年を前後させる確定、開始年や終わりを後から動かす、錨を消す、後の年の記録を前から持つ地物を前の年に
// 吸着する）は、食い違いうるとして `docs/現状.md` の B213 に残す。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createEditProposal } from '../consistency/types';
import { createLeafFeature, createLineFeature, referencedVertexIds, type Feature, type LeafFeature } from '../feature';
import { createGeoParams } from '../geo/geo-params';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createOpenKnifeLine } from '../knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../knife/proposal';
import { executeSplit, largestPieceIndex } from '../knife/split-geometry';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { createVertexReuseCheck } from '../vertex-reuse';
import { applyAddProposal, applyEditProposal, applySplitProposal } from './apply-proposal';
import type { FeatureSnapshot } from './edit-flow';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

function emptyProject(): DomainProject {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

type Corner = readonly [id: string, lon: number, lat: number];
interface Piece {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}
const face = (name: string, list: readonly Corner[]): Piece => ({
  feature: createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), list.map(([id]) => asVertexId(id)))]),
  ),
  vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
});
const line = (name: string, list: readonly Corner[]): Piece => ({
  feature: createLineFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    list.map(([id]) => asVertexId(id)),
  ),
  vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
});
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), { lon, lat });

/** 追加の確定（吸着した頂点は既存の id をそのまま引く）。 */
function add(root: DomainProject, year: number, piece: Piece): DomainProject {
  return applyAddProposal(
    root,
    createEditProposal(piece.feature.id, timePointYear(year), {
      feature: piece.feature,
      vertices: piece.vertices,
      sharedCandidateIds: new Map(),
    }),
    calendar,
  );
}

/** その年に効いている姿のまま、地物 `owner` の頂点を動かす確定。 */
function moveAt(root: DomainProject, owner: string, year: number, bodies: readonly Vertex[]): DomainProject {
  const feature = featureAt(root, owner, year);
  const snapshot: FeatureSnapshot = { feature, vertices: bodies };
  return applyEditProposal(root, createEditProposal(feature.id, timePointYear(year), snapshot), calendar);
}

/** その年に効いている姿のまま、地物 `owner` の頂点 `dragged` を引いて `target` へ吸着させる確定（離した場所は吸着先そのものではない）。 */
function snapAt(root: DomainProject, owner: string, year: number, dragged: string, target: string): DomainProject {
  const feature = featureAt(root, owner, year);
  const body = vertexAt(root, owner, year, dragged);
  const snapshot: FeatureSnapshot = {
    feature,
    vertices: [createVertex(asVertexId(dragged), { lon: body.lon + 0.1, lat: body.lat + 0.1 })],
    sharePair: { dragged: asVertexId(dragged), target: asVertexId(target) },
  };
  return applyEditProposal(root, createEditProposal(feature.id, timePointYear(year), snapshot), calendar);
}

function featureAt(root: DomainProject, owner: string, year: number): Feature {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner));
  const r = h === undefined ? undefined : resolveAt(h.series, timePointYear(year), calendar);
  const feature = r?.kind === 'present' ? r.entry.anchor.snapshot.features.find((f) => f.id === asFeatureId(owner)) : undefined;
  if (feature === undefined) throw new Error(`${owner} が ${String(year)} 年に居ない`);
  return feature;
}
function vertexAt(root: DomainProject, owner: string, year: number, id: string): { lon: number; lat: number } {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner))!;
  const r = resolveAt(h.series, timePointYear(year), calendar);
  if (r.kind !== 'present') throw new Error(`${owner} が ${String(year)} 年に居ない`);
  return getVertex(r.entry.anchor.snapshot.vertices, asVertexId(id))!.coordinate;
}

/** 記録の形（履歴ごとの錨の開始・終わり・id、地物が引く id の並び、頂点の体）。比べるための写し。 */
function recordOf(root: DomainProject) {
  return [...root.histories]
    .sort((a, b) => String(a.featureId).localeCompare(String(b.featureId)))
    .map((h) => ({
      feature: String(h.featureId),
      entries: h.series.entries.map((e) => ({
        start: e.start.year,
        end: e.end?.year ?? null,
        anchor: String(e.anchor.id),
        features: e.anchor.snapshot.features.map((f) => [String(f.id), ...referencedVertexIds(f).map(String)]),
        vertices: [...e.anchor.snapshot.vertices.byId.values()]
          .map((b) => `${String(b.id)}@${String(b.coordinate.lon)},${String(b.coordinate.lat)}`)
          .sort(),
      })),
    }));
}

/** その年のその地物の、引く頂点の id と座標の並び。 */
function citedAt(root: DomainProject, owner: string, year: number): readonly string[] {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner));
  if (h === undefined) return [];
  const r = resolveAt(h.series, timePointYear(year), calendar);
  if (r.kind !== 'present') return [];
  const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(owner));
  if (f === undefined) return [];
  return referencedVertexIds(f).map((id) => {
    const c = getVertex(r.entry.anchor.snapshot.vertices, id)?.coordinate;
    return `${String(id)}@${String(c?.lon)},${String(c?.lat)}`;
  });
}
const issues = (root: DomainProject): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

// 面 A の右上の角 d が吸着先。線 E の e、線 F の f は、d を後の年に吸着し直す先。
const A = face('A', [['a0', 0, 0], ['a1', 10, 0], ['d', 10, 10], ['a3', 0, 10]]);
const E = line('E', [['e', 12, 12], ['e1', 30, 12]]);
const F = line('F', [['f', 13, 14], ['f1', 30, 30]]);
// 線 L: 1000 年に追加の道具で d へ吸着して足す。線 X: 0 年から居て、1000 年に自分の頂点 x を「頂点」の道具で d へ吸着する。
const L = line('L', [['d', 10, 10], ['l1', 10, 30]]);
const X = line('X', [['x', 9, 9], ['x1', -10, 30]]);
const world = (): DomainProject => add(add(add(add(emptyProject(), 0, A), 0, E), 0, F), 0, X);

/** 吸着の作り方 2 通り。どちらも 1000 年に d へ吸着する。 */
const SNAPPERS = [
  { name: '追加の道具で足した線', owner: 'L', snapIn: (root: DomainProject) => add(root, 1000, L), own: 'd@' },
  { name: '「頂点」の道具で吸着した線', owner: 'X', snapIn: (root: DomainProject) => snapAt(root, 'X', 1000, 'x', 'd'), own: 'd@' },
] as const;

/** 吸着を先にしてから `edits`（forward）と、`edits` を済ませてから吸着（reverse）。 */
function bothOrders(
  snapper: (typeof SNAPPERS)[number],
  edits: (root: DomainProject) => DomainProject,
): { readonly forward: DomainProject; readonly reverse: DomainProject } {
  const s0 = world();
  return { forward: edits(snapper.snapIn(s0)), reverse: snapper.snapIn(edits(s0)) };
}

describe('B213 の約束の範囲: 吸着と吸着し直しを年の順に行う素直な形', () => {
  for (const snapper of SNAPPERS) {
    describe(snapper.name, () => {
      it('(a) 1000 年に d へ吸着し、2000 年に A の角 d を動かす: 吸着した線も 2000 年から d と一緒に動く（先に吸着しても最後に吸着しても同じ記録）', () => {
        const { forward, reverse } = bothOrders(snapper, (root) => moveAt(root, 'A', 2000, [v('d', 11, 11)]));
        expect(citedAt(forward, snapper.owner, 1000)[0]).toBe('d@10,10');
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('d@11,11');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(forward)).toEqual([]);
        expect(issues(reverse)).toEqual([]);
      });

      it('(b) 1000 年に d へ吸着し、2000 年に A の角 d を線 E の e へ吸着し直す: 1000〜2000 年は d、2000 年から e（先に吸着しても最後に吸着しても同じ記録）', () => {
        const { forward, reverse } = bothOrders(snapper, (root) => snapAt(root, 'A', 2000, 'd', 'e'));
        expect(citedAt(forward, snapper.owner, 1000)[0]).toBe('d@10,10');
        expect(citedAt(forward, snapper.owner, 1999)[0]).toBe('d@10,10');
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('e@12,12');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(reverse)).toEqual([]);
      });

      it('(b) の続き: 2000 年に d→e、3000 年に e→f、4000 年に f を動かす（年の順）: 吸着した線もそれぞれの年から付いて行く', () => {
        const edits = (root: DomainProject): DomainProject =>
          moveAt(snapAt(snapAt(root, 'A', 2000, 'd', 'e'), 'E', 3000, 'e', 'f'), 'F', 4000, [v('f', 14, 15)]);
        const { forward, reverse } = bothOrders(snapper, edits);
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('e@12,12');
        expect(citedAt(forward, snapper.owner, 3000)[0]).toBe('f@13,14');
        expect(citedAt(forward, snapper.owner, 4000)[0]).toBe('f@14,15');
        expect(citedAt(forward, 'A', 4000)).toContain('f@14,15');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(reverse)).toEqual([]);
      });

      it('(b) の続き: 2000 年に d→e のあと、3000 年に e を動かす: 吸着した線も 3000 年から e と一緒に動く', () => {
        const edits = (root: DomainProject): DomainProject => moveAt(snapAt(root, 'A', 2000, 'd', 'e'), 'E', 3000, [v('e', 15, 12)]);
        const { forward, reverse } = bothOrders(snapper, edits);
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('e@12,12');
        expect(citedAt(forward, snapper.owner, 3000)[0]).toBe('e@15,12');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(reverse)).toEqual([]);
      });

      it('同じ年に d→e のあと e→f（その年に初めて現れた線 G の頂点 e を経由する）: 吸着した線も f を引く（GPT の 2 回目の審査 2）', () => {
        // 線 G は 2000 年に足す。G の e は、その年の e→f の確定でその場で f に替わるので、2000 年に e を引く記録は残らない。
        const G = line('G', [['g', 11, 11], ['g1', 30, 20]]);
        const edits = (root: DomainProject): DomainProject =>
          snapAt(snapAt(add(root, 2000, G), 'A', 2000, 'd', 'g'), 'G', 2000, 'g', 'f');
        const { forward, reverse } = bothOrders(snapper, edits);
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('f@13,14');
        expect(citedAt(forward, 'A', 2000)).toContain('f@13,14');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(reverse)).toEqual([]);
      });
    });
  }

  it('(c) 吸着した線を足したあとの、年の順の操作は確定がそのまま付け替える（吸着したことの記録を読まない）。(a)(b) の forward と同じ記録', () => {
    // L を足してから、2000 年 d→e、3000 年 e を動かす。後追いは L を足した確定の中でしか読まれないので、記録の
    // 有無で結果が変わらない（記録を外した根でも同じ）。
    const withMarks = moveAt(snapAt(add(world(), 1000, L), 'A', 2000, 'd', 'e'), 'E', 3000, [v('e', 15, 12)]);
    const s1 = add(world(), 1000, L);
    const snapped = snapAt(s1, 'A', 2000, 'd', 'e');
    const withoutMarks = moveAt(
      { histories: snapped.histories, settings: snapped.settings, baseMap: snapped.baseMap },
      'E',
      3000,
      [v('e', 15, 12)],
    );
    expect(recordOf(withoutMarks)).toEqual(recordOf(withMarks));
    expect(withMarks.snapMarks?.map((m) => `${String(m.at.year)}:${String(m.from)}>${String(m.to)}`)).toEqual(['2000:d>e']);
  });
});

// 面情報どうしの同じ形（線情報と面情報の頂点の共有は別の作業で無くすので、面情報だけの例も持つ）。
//
// 面はどれも細い三角で、吸着先の角に向かって遠くの底辺から延びる。吸着した側（A・B・Y）は南から、吸着し直す先
// （E・F・G）は北から延び、角は y=10 の横並び（d は x=10、e は 12、f は 14、g は 15）。角がどの年にどこへ
// 吸着し直されても、三角どうしは角 1 点で接するだけで重ならない。
//   面 A: 南西から d へ。面 B: 1000 年に追加の道具で、南東から d へ延びる三角として足す。
//   面 Y: 0 年から南に居て、1000 年に自分の角 y を「頂点」の道具で d へ吸着する。
const FA = face('A', [['a0', -20, -20], ['a1', -18, -20], ['d', 10, 10]]);
const FE = face('E', [['e', 12, 10], ['e1', 12, 40], ['e2', 13, 40]]);
const FF = face('F', [['f', 14, 10], ['f1', 15, 40], ['f2', 16, 40]]);
const FB = face('B', [['d', 10, 10], ['b1', 40, -20], ['b2', 42, -20]]);
const FY = face('Y', [['y', 10, -5], ['y1', 10, -30], ['y2', 11, -30]]);
const faceWorld = (): DomainProject => add(add(add(add(emptyProject(), 0, FA), 0, FE), 0, FF), 0, FY);

const FACE_SNAPPERS = [
  { name: '追加の道具で足した面', owner: 'B', snapIn: (root: DomainProject) => add(root, 1000, FB) },
  { name: '「頂点」の道具で吸着した面', owner: 'Y', snapIn: (root: DomainProject) => snapAt(root, 'Y', 1000, 'y', 'd') },
] as const;

describe('B213 の約束の範囲（面情報どうし）: 吸着と吸着し直しを年の順に行う素直な形', () => {
  /** 吸着を先にしてから `edits`（forward）と、`edits` を済ませてから吸着（reverse）。 */
  const both = (
    snapper: (typeof FACE_SNAPPERS)[number],
    edits: (root: DomainProject) => DomainProject,
  ): { readonly forward: DomainProject; readonly reverse: DomainProject } => {
    const s0 = faceWorld();
    return { forward: edits(snapper.snapIn(s0)), reverse: snapper.snapIn(edits(s0)) };
  };

  for (const snapper of FACE_SNAPPERS) {
    describe(snapper.name, () => {
      it('(a) 1000 年に面 A の角 d へ吸着し、2000 年に d を動かす: 吸着した面も 2000 年から d と一緒に動く（先に吸着しても最後に吸着しても同じ記録）', () => {
        const { forward, reverse } = both(snapper, (root) => moveAt(root, 'A', 2000, [v('d', 10, 9)]));
        expect(citedAt(forward, snapper.owner, 1000)[0]).toBe('d@10,10');
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('d@10,9');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(forward)).toEqual([]);
        expect(issues(reverse)).toEqual([]);
      });

      it('(b) 1000 年に d へ吸着し、2000 年に A の角 d を面 E の角 e へ吸着し直す: 1000〜2000 年は d、2000 年から e（先に吸着しても最後に吸着しても同じ記録）', () => {
        const { forward, reverse } = both(snapper, (root) => snapAt(root, 'A', 2000, 'd', 'e'));
        expect(citedAt(forward, snapper.owner, 1999)[0]).toBe('d@10,10');
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('e@12,10');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(forward)).toEqual([]);
        expect(issues(reverse)).toEqual([]);
      });

      it('(b) の続き: 2000 年に d→e、3000 年に e→f、4000 年に f を動かす（年の順）: 吸着した面もそれぞれの年から付いて行く', () => {
        const edits = (root: DomainProject): DomainProject =>
          moveAt(snapAt(snapAt(root, 'A', 2000, 'd', 'e'), 'E', 3000, 'e', 'f'), 'F', 4000, [v('f', 14, 9)]);
        const { forward, reverse } = both(snapper, edits);
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('e@12,10');
        expect(citedAt(forward, snapper.owner, 3000)[0]).toBe('f@14,10');
        expect(citedAt(forward, snapper.owner, 4000)[0]).toBe('f@14,9');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(forward)).toEqual([]);
        expect(issues(reverse)).toEqual([]);
      });

      it('(b) の続き: 2000 年に d→e のあと、3000 年に e を動かす: 吸着した面も 3000 年から e と一緒に動く', () => {
        const edits = (root: DomainProject): DomainProject =>
          moveAt(snapAt(root, 'A', 2000, 'd', 'e'), 'E', 3000, [v('e', 12, 11)]);
        const { forward, reverse } = both(snapper, edits);
        expect(citedAt(forward, snapper.owner, 3000)[0]).toBe('e@12,11');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(forward)).toEqual([]);
        expect(issues(reverse)).toEqual([]);
      });

      it('同じ年に d→g のあと g→f（その年に初めて現れた面 G の角 g を経由する）: 吸着した面も f を引く（GPT の 2 回目の審査 2 の面の形）', () => {
        // 面 G は 2000 年に足す。G の g は、その年の g→f の確定でその場で f に替わるので、2000 年に g を引く記録は残らない。
        const G = face('G', [['g', 15, 10], ['g1', 17, 40], ['g2', 18, 40]]);
        const edits = (root: DomainProject): DomainProject =>
          snapAt(snapAt(add(root, 2000, G), 'A', 2000, 'd', 'g'), 'G', 2000, 'g', 'f');
        const { forward, reverse } = both(snapper, edits);
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('f@14,10');
        expect(citedAt(forward, 'A', 2000)).toContain('f@14,10');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(forward)).toEqual([]);
        expect(issues(reverse)).toEqual([]);
      });
    });
  }

  it('(c) 吸着した面を足したあとの、年の順の操作は確定がそのまま付け替える（吸着したことの記録を読まない）', () => {
    // 面 B を足してから、2000 年 d→e、3000 年 e を動かす。3000 年の確定の前に吸着したことの記録を外しても同じ記録。
    const snapped = snapAt(add(faceWorld(), 1000, FB), 'A', 2000, 'd', 'e');
    const withMarks = moveAt(snapped, 'E', 3000, [v('e', 12, 11)]);
    const withoutMarks = moveAt(
      { histories: snapped.histories, settings: snapped.settings, baseMap: snapped.baseMap },
      'E',
      3000,
      [v('e', 12, 11)],
    );
    expect(citedAt(withMarks, 'B', 3000)[0]).toBe('e@12,11');
    expect(recordOf(withoutMarks)).toEqual(recordOf(withMarks));
    expect(withMarks.snapMarks?.map((m) => `${String(m.at.year)}:${String(m.from)}>${String(m.to)}`)).toEqual(['2000:d>e']);
  });
});

// 分割が頂点の id を作り直す形（GPT の 1 回目の審査 7。面情報どうし）。分割は、ほかの地物の後の歴史の錨にも出てくる
// 角を、新しい id に作り直す（座標は同じ）。その年に元の id を引いていた記録は全部、新しい id へ付け替わる。前の年に
// その角へ吸着した地物を最後に足しても、先に足した場合と同じく、分割の年から新しい id を引く。
describe('B213: 分割が角の id を作り直す年からも、前の年に吸着した面が付いて行く（面情報どうし）', () => {
  // 面 a: 0〜10 の四角。左上の角 d を面 W と共有する。W は d から北西へ細く延びる三角で、3000 年にも歴史の錨を
  // 持つ（だから分割は d を作り直す）。面 N は 1000 年に追加の道具で d へ吸着して足す（W とは別の向きへ延びる）。
  const a = face('a', [['a0', 0, 0], ['s1', 10, 0], ['s2', 10, 10], ['d', 0, 10]]);
  const W = face('W', [['d', 0, 10], ['w1', -20, 30], ['w2', -21, 30]]);
  const N = face('N', [['d', 0, 10], ['n1', -10, 30], ['n2', -11, 30]]);
  const history = (piece: Piece, years: readonly number[]): FeatureHistory => ({
    featureId: piece.feature.id,
    series: {
      entries: years.map((year, i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${String(piece.feature.id)}-${String(year)}`), {
            features: [piece.feature],
            vertices: createVertexStore(piece.vertices),
          }),
          timePointYear(year),
          i + 1 < years.length ? timePointYear(years[i + 1]!) : null,
        ),
      ),
    },
  });
  /** 2000 年に a の右下の角 s1 の側だけを切り落とす（d とその両隣は大きい片 = a に残る）。id は毎回同じ列で採る。 */
  function split(root: DomainProject): DomainProject {
    const at = timePointYear(2000);
    const h = root.histories.find((x) => x.featureId === asFeatureId('a'))!;
    const r = resolveAt(h.series, at, calendar);
    if (r.kind !== 'present') throw new Error('a が 2000 年に居ない');
    const feature = r.entry.anchor.snapshot.features[0] as LeafFeature;
    const store = r.entry.anchor.snapshot.vertices;
    const result = executeSplit(feature, store, createOpenKnifeLine([{ lon: 5, lat: -1 }, { lon: 11, lat: 5 }]));
    if (result === undefined) throw new Error('分けられない');
    let n = 0;
    const proposal = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(largestPieceIndex(result)),
      nonInherited: { attributes: createBasicAttributes('p', 2000, 9999), color: COLOR },
      ids: {
        nextFeatureId: () => asFeatureId(`piece-${String((n += 1))}`),
        nextVertexId: () => asVertexId(`cut-v-${String((n += 1))}`),
        nextRingId: () => asRingId(`cut-r-${String((n += 1))}`),
      },
      reusable: createVertexReuseCheck(root.histories, at, calendar),
    });
    return applySplitProposal(root, toEditProposal(proposal, at), calendar);
  }

  for (const wStart of [2000, 0]) {
    it(`面 W が ${String(wStart)} 年から居る: N を先に足しても最後に足しても同じ記録`, () => {
      const s0: DomainProject = { ...emptyProject(), histories: [history(a, [0]), history(W, [wStart, 3000])] };
      expect(issues(s0)).toEqual([]);
      const forward = split(add(s0, 1000, N));
      const reverse = add(split(s0), 1000, N);
      // 分割は d を作り直した（W も a も 2000 年から新しい id を引く）。
      const corner = citedAt(forward, 'W', 2500)[0]!;
      expect(corner.startsWith('d@')).toBe(false);
      expect(citedAt(forward, 'a', 2500)).toContain(corner);
      expect(citedAt(forward, 'N', 1500)[0]).toBe('d@0,10');
      expect(citedAt(forward, 'N', 2500)[0]).toBe(corner);
      expect(recordOf(reverse)).toEqual(recordOf(forward));
      expect(issues(forward)).toEqual([]);
      expect(issues(reverse)).toEqual([]);
    });
  }
});
