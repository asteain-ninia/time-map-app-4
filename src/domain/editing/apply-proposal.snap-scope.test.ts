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

import { resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createEditProposal } from '../consistency/types';
import { createLeafFeature, createLineFeature, referencedVertexIds, type Feature } from '../feature';
import { createGeoParams } from '../geo/geo-params';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, getVertex, type Vertex } from '../vertex';
import { applyAddProposal, applyEditProposal } from './apply-proposal';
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
// 面どうしの吸着（線情報と面情報の頂点の共有は別の作業で無くすので、面情報どうしの例も持つ）。面 B: 1000 年に
// 追加の道具で、角を A の角 d へ吸着して足す（A の右に、d が下の各年のどこへ動いても重ならない形で接する）。
// 面 Y: 0 年から A の上に居て、1000 年に自分の角 y を「頂点」の道具で d へ吸着する（同じく重ならない）。
const B = face('B', [['d', 10, 10], ['b1', 20, 5], ['b2', 20, 0], ['b3', 11, 0]]);
const Y = face('Y', [['y', 5, 20], ['y1', 15, 30], ['y2', 0, 30]]);
const world = (): DomainProject => add(add(add(add(add(emptyProject(), 0, A), 0, E), 0, F), 0, X), 0, Y);

/** 吸着の作り方 4 通り（線と面のそれぞれで、追加の道具と「頂点」の道具）。どれも 1000 年に d へ吸着する。 */
const SNAPPERS = [
  { name: '追加の道具で足した線', owner: 'L', snapIn: (root: DomainProject) => add(root, 1000, L) },
  { name: '「頂点」の道具で吸着した線', owner: 'X', snapIn: (root: DomainProject) => snapAt(root, 'X', 1000, 'x', 'd') },
  { name: '追加の道具で足した面', owner: 'B', snapIn: (root: DomainProject) => add(root, 1000, B) },
  { name: '「頂点」の道具で吸着した面', owner: 'Y', snapIn: (root: DomainProject) => snapAt(root, 'Y', 1000, 'y', 'd') },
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
      it('(a) 1000 年に d へ吸着し、2000 年に A の角 d を動かす: 吸着した地物も 2000 年から d と一緒に動く（先に吸着しても最後に吸着しても同じ記録）', () => {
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

      it('(b) の続き: 2000 年に d→e、3000 年に e→f、4000 年に f を動かす（年の順）: 吸着した地物もそれぞれの年から付いて行く', () => {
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

      it('(b) の続き: 2000 年に d→e のあと、3000 年に e を動かす: 吸着した地物も 3000 年から e と一緒に動く', () => {
        const edits = (root: DomainProject): DomainProject => moveAt(snapAt(root, 'A', 2000, 'd', 'e'), 'E', 3000, [v('e', 15, 12)]);
        const { forward, reverse } = bothOrders(snapper, edits);
        expect(citedAt(forward, snapper.owner, 2000)[0]).toBe('e@12,12');
        expect(citedAt(forward, snapper.owner, 3000)[0]).toBe('e@15,12');
        expect(recordOf(reverse)).toEqual(recordOf(forward));
        expect(issues(reverse)).toEqual([]);
      });

      it('同じ年に d→e のあと e→f（その年に初めて現れた線 G の頂点 e を経由する）: 吸着した地物も f を引く（GPT の 2 回目の審査 2）', () => {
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

  for (const piece of [L, B]) {
    it(`(c) 吸着した地物 ${String(piece.feature.id)} を足したあとの、年の順の操作は確定がそのまま付け替える（吸着したことの記録を読まない）。(a)(b) の forward と同じ記録`, () => {
      // 地物を足してから、2000 年 d→e、3000 年 e を動かす。後追いは地物を足した確定の中でしか読まれないので、
      // 記録の有無で結果が変わらない（記録を外した根でも同じ）。
      const withMarks = moveAt(snapAt(add(world(), 1000, piece), 'A', 2000, 'd', 'e'), 'E', 3000, [v('e', 15, 12)]);
      const s1 = add(world(), 1000, piece);
      const snapped = snapAt(s1, 'A', 2000, 'd', 'e');
      const withoutMarks = moveAt(
        { histories: snapped.histories, settings: snapped.settings, baseMap: snapped.baseMap },
        'E',
        3000,
        [v('e', 15, 12)],
      );
      expect(citedAt(withMarks, String(piece.feature.id), 3000)[0]).toBe('e@15,12');
      expect(recordOf(withoutMarks)).toEqual(recordOf(withMarks));
      expect(withMarks.snapMarks?.map((m) => `${String(m.at.year)}:${String(m.from)}>${String(m.to)}`)).toEqual(['2000:d>e']);
    });
  }
});
