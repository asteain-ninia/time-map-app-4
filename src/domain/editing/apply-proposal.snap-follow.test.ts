// 吸着した頂点の吸着先が後の年に別の位置へ動くとき、吸着した地物も **その年から先は一緒に動く**
// （所有者の裁定 2026-11-08。G1・B154）。
//
// 中心の検査は「操作の順番によらない」: 「先に吸着してから後の年に吸着先を動かした」記録（共有頂点の移動が
// その id を引く全部の記録へ錨を挿して一緒に動かす＝FR-30 の連動）と、「先に後の年で吸着先を動かしてから
// 前の年で吸着した」記録が、錨の開始・終わり・id、引く頂点の id、頂点の座標まで同じになること。
// 吸着の作り方は 3 つ（追加の道具、「頂点」の道具、辺に足した頂点）で、それぞれ両方の順で作って比べる。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createEditProposal } from '../consistency/types';
import { createLeafFeature, createLineFeature, referencedVertexIds, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize } from '../persistence/index';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { collectRawIds } from '../promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { applyEditProposal } from './apply-proposal';
import { applyAddProposal } from './apply-add-proposal';
import type { FeatureSnapshot } from './edit-flow';
import { followReusedVertices } from './vertex-track-follow';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

function emptyProject(): DomainProject {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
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

/** 「頂点」の道具で頂点を動かす確定（形はそのまま、体だけ）。 */
function move(root: DomainProject, piece: Piece, year: number, bodies: readonly Vertex[]): DomainProject {
  return moveAt(root, piece, timePointYear(year), bodies);
}

function moveAt(root: DomainProject, piece: Piece, at: TimePoint, bodies: readonly Vertex[]): DomainProject {
  const snapshot: FeatureSnapshot = { feature: piece.feature, vertices: bodies };
  return applyEditProposal(root, createEditProposal(piece.feature.id, at, snapshot), calendar);
}

/** 「頂点」の道具で `dragged` を引いて `target` へ吸着させた確定（離した場所は吸着先そのものではない）。 */
function snap(root: DomainProject, piece: Piece, year: number, dragged: string, released: Vertex, target: string): DomainProject {
  const snapshot: FeatureSnapshot = {
    feature: piece.feature,
    vertices: [createVertex(asVertexId(dragged), released.coordinate)],
    sharePair: { dragged: asVertexId(dragged), target: asVertexId(target) },
  };
  return applyEditProposal(root, createEditProposal(piece.feature.id, timePointYear(year), snapshot), calendar);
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
const startsOf = (root: DomainProject, owner: string): readonly number[] =>
  root.histories.find((h) => h.featureId === asFeatureId(owner))!.series.entries.map((e) => e.start.year);
const historyOf = (root: DomainProject, owner: string): FeatureHistory | undefined =>
  root.histories.find((h) => h.featureId === asFeatureId(owner));
const issues = (root: DomainProject): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

// 甲（K）: 0 年の四角。右上の角 k1 が吸着先。
const K = face('K', [['k0', 0, 10], ['k1', 10, 10], ['k2', 10, 0], ['k3', 0, 0]]);
// 乙（O）: 甲の右上に接する四角。左下の角に甲の k1 を使う。
const O = face('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);

describe('追加の道具で吸着した頂点は、吸着先が後の年に動けば一緒に動く（B154。順番によらない）', () => {
  it('先に吸着→後で動かす と 先に動かす→前の年で吸着 が同じ記録になる', () => {
    const s0 = add(emptyProject(), 0, K);
    const forward = move(add(s0, 2000, O), K, 3000, [v('k1', 8, 8)]);
    const moved = move(s0, K, 3000, [v('k1', 8, 8)]);
    const reverse = add(moved, 2000, O);

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'O')).toEqual([2000, 3000]);
    expect(citedAt(reverse, 'O', 2000)).toContain('k1@10,10');
    expect(citedAt(reverse, 'O', 3000)).toContain('k1@8,8');
    expect(issues(reverse)).toEqual([]);
    // 吸着先の記録には触らない。
    expect(historyOf(reverse, 'K')).toBe(historyOf(moved, 'K'));
  });

  it('吸着先が何度も動く（間に動かない錨がある）: 動く年ごとに錨が増え、動かない年には増えない', () => {
    const s0 = add(emptyProject(), 0, K);
    const edits = (root: DomainProject): DomainProject =>
      move(move(move(root, K, 3000, [v('k1', 8, 8)]), K, 3500, [v('k2', 12, 0)]), K, 4000, [v('k1', 6, 6)]);
    const forward = edits(add(s0, 2000, O));
    const reverse = add(edits(s0), 2000, O);

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'K')).toEqual([0, 3000, 3500, 4000]);
    expect(startsOf(reverse, 'O')).toEqual([2000, 3000, 4000]);
    expect(citedAt(reverse, 'O', 3500)).toContain('k1@8,8');
    expect(citedAt(reverse, 'O', 4000)).toContain('k1@6,6');
    expect(issues(reverse)).toEqual([]);
  });

  it('2 つの吸着先が別々の年に動く: 早い年から順に割り、それぞれの年の座標で持つ', () => {
    const H = face('H', [['h0', 20, 10], ['h1', 30, 10], ['h2', 30, 0], ['h3', 20, 0]]);
    const O2 = face('O', [['k1', 10, 10], ['h0', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const s0 = add(add(emptyProject(), 0, K), 0, H);
    const edits = (root: DomainProject): DomainProject =>
      move(move(root, H, 2500, [v('h0', 22, 8)]), K, 3000, [v('k1', 8, 8)]);
    const forward = edits(add(s0, 2000, O2));
    const reverse = add(edits(s0), 2000, O2);

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'O')).toEqual([2000, 2500, 3000]);
    expect(citedAt(reverse, 'O', 2500)).toEqual(expect.arrayContaining(['k1@10,10', 'h0@22,8']));
    expect(citedAt(reverse, 'O', 3000)).toEqual(expect.arrayContaining(['k1@8,8', 'h0@22,8']));
    expect(issues(reverse)).toEqual([]);
  });

  it('吸着先の地物が後の年に終わる: 終わりは変化点にならず、最後の座標のまま続く（先に吸着していた場合と同じ）', () => {
    // 甲は 3000 年に k1 を (8,8) へ動かし、3500 年に終わる。後の錨が 1 本あるので、動きの列を作る歩きが回る。
    const kMoved = [v('k0', 0, 10), v('k1', 8, 8), v('k2', 10, 0), v('k3', 0, 0)];
    const ended: FeatureHistory = {
      featureId: K.feature.id,
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-K-0'), { features: [K.feature], vertices: createVertexStore(K.vertices) }),
            timePointYear(0),
            timePointYear(3000),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('a-K-3000'), { features: [K.feature], vertices: createVertexStore(kMoved) }),
            timePointYear(3000),
            timePointYear(3500),
          ),
        ],
      },
    };
    const s0: DomainProject = { ...emptyProject(), histories: [ended] };
    const after = add(s0, 2000, O);
    expect(startsOf(after, 'O')).toEqual([2000, 3000]);
    expect(citedAt(after, 'O', 2000)).toContain('k1@10,10');
    expect(citedAt(after, 'O', 3000)).toContain('k1@8,8');
    // 甲が居なくなった後も、乙は最後の座標で持ち続ける（3500 年に錨を挿さない）。
    expect(citedAt(after, 'O', 4000)).toContain('k1@8,8');
    expect(issues(after)).toEqual([]);
  });

  it('線の追加で、後の年に動く線の頂点へ吸着しても同じ（線情報どうしの共有）', () => {
    // 川（R）の端 r1 が吸着先。線 L は r1 を引く。
    const R = line('R', [['r0', 0, 30], ['r1', 10, 30]]);
    const L = line('L', [['r1', 10, 30], ['l1', 20, 40]]);
    const s0 = add(emptyProject(), 0, R);
    const forward = move(add(s0, 2000, L), R, 3000, [v('r1', 8, 28)]);
    const reverse = add(move(s0, R, 3000, [v('r1', 8, 28)]), 2000, L);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(citedAt(reverse, 'L', 3000)).toEqual(['r1@8,28', 'l1@20,40']);
    expect(issues(reverse)).toEqual([]);
  });
});

// A（左）と B（右）は右辺 s・t を共有する。D は上側にある小さな面で、その左下の角 d が吸着先。より
// 新しい年における d の移動先は、移動後も A・B・D が重ならず、D の輪郭が交わらない位置にする。
const A = face('A', [['a0', 0, 10], ['s', 10, 10], ['t', 10, 0], ['a3', 0, 0]]);
const B = face('B', [['s', 10, 10], ['b1', 20, 10], ['b2', 20, 0], ['t', 10, 0]]);
const D = face('D', [['d', 13, 22], ['d1', 15, 22], ['d2', 15, 24], ['d3', 13, 24]]);
const RELEASED = v('s', 10, 24);
const D_MOVED_1 = v('d', 11, 23);
const D_MOVED_2 = v('d', 10, 25);

describe('「頂点」の道具で吸着した頂点は、吸着先が後の年に動けば一緒に動く（G1。順番によらない）', () => {
  const base = (): DomainProject => add(add(add(emptyProject(), 1000, A), 1000, B), 1000, D);

  it('共有頂点を吸着させた A と隣の B の両方が、吸着先の動く年から動いた座標で持つ', () => {
    const s0 = base();
    const forward = move(snap(s0, A, 1000, 's', RELEASED, 'd'), D, 2500, [D_MOVED_1]);
    const reverse = snap(move(s0, D, 2500, [D_MOVED_1]), A, 1000, 's', RELEASED, 'd');

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'A')).toEqual([1000, 2500]);
    expect(startsOf(reverse, 'B')).toEqual([1000, 2500]);
    expect(citedAt(reverse, 'A', 1000)).toContain('d@13,22');
    expect(citedAt(reverse, 'A', 2500)).toContain('d@11,23');
    expect(citedAt(reverse, 'B', 2500)).toContain('d@11,23');
    expect(issues(reverse)).toEqual([]);
  });

  it('吸着した頂点を後の錨で自分で別の位置に置いている: そこから先は自分の頂点のまま、一緒に動かない', () => {
    // 2000 年に s を (11,11) へ動かしている（本当に動いた記録。s は共有なので A と B の両方の記録に入る）。
    const s0 = move(base(), A, 2000, [v('s', 11, 11)]);
    const forward = move(snap(s0, A, 1000, 's', RELEASED, 'd'), D, 2500, [D_MOVED_1]);
    const reverse = snap(move(s0, D, 2500, [D_MOVED_1]), A, 1000, 's', RELEASED, 'd');

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(citedAt(reverse, 'A', 1000)).toContain('d@13,22');
    expect(citedAt(reverse, 'B', 1000)).toContain('d@13,22');
    // 2000 年からは自分の頂点 s を自分で置いた位置に持ち、d が 2500 年に動いても付いていかない。
    for (const owner of ['A', 'B']) {
      expect(citedAt(reverse, owner, 2000)).toContain('s@11,11');
      expect(citedAt(reverse, owner, 2500)).toContain('s@11,11');
      expect(startsOf(reverse, owner)).toEqual([1000, 2000]);
    }
    expect(issues(reverse)).toEqual([]);
  });

  it('吸着した地物に後の錨があり、その頂点は動かしていない: その錨も吸着先の id を動いた座標で持つ', () => {
    // A は 3000 年にも錨を持つ（s は動いていない）。D の d は 2500 年と 3500 年に動く。
    const s0 = move(base(), A, 3000, [v('a0', 1, 10)]);
    const edits = (root: DomainProject): DomainProject =>
      move(move(root, D, 2500, [D_MOVED_1]), D, 3500, [D_MOVED_2]);
    const forward = edits(snap(s0, A, 1000, 's', RELEASED, 'd'));
    const reverse = snap(edits(s0), A, 1000, 's', RELEASED, 'd');

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'A')).toEqual([1000, 2500, 3000, 3500]);
    expect(citedAt(reverse, 'A', 3000)).toContain('d@11,23');
    expect(citedAt(reverse, 'A', 3500)).toContain('d@10,25');
    expect(issues(reverse)).toEqual([]);
  });
});

// 吸着先の頂点そのものが、より新しい年に別の頂点へ吸着し直される（id の付け替え）。所有者の答え（2026-11-08
// 午後）は「ついて行く」: 吸着した頂点はその年から付け替え先の id を参照し、付け替え先の座標を持つ。その先の付け
// 替え先の動きにも追従する。先に吸着していた場合は、付け替えの適用がその id を参照するすべての記録を付け
// 替えるので、同じ状態になる。
describe('吸着先の頂点が後の年に別の頂点へ吸着し直される: 吸着した頂点もその年から付け替え先を引く（順番によらない）', () => {
  // 丁（E）: 甲の右上に離れて居る四角。左下の角 e が、甲の k1 の付け替え先。
  const E = face('E', [['e', 12, 12], ['e1', 20, 12], ['e2', 20, 20], ['e3', 12, 20]]);
  // 乙（O）: 甲の上に接する三角。左下の角に甲の k1 を使う。
  const O3 = face('O', [['k1', 10, 10], ['o1', 10, 15], ['o2', 5, 15]]);
  const RELEASED_K1 = v('k1', 11.5, 11.8);

  it('追加の道具で吸着した頂点: 付け替えの年から付け替え先の id を引き、付け替え先がさらに動けばそれにも追う', () => {
    const s0 = add(add(emptyProject(), 0, K), 0, E);
    const edits = (root: DomainProject): DomainProject =>
      move(snap(root, K, 3000, 'k1', RELEASED_K1, 'e'), E, 4000, [v('e', 13, 13)]);
    const forward = edits(add(s0, 1000, O3));
    const edited = edits(s0);
    const reverse = add(edited, 1000, O3);

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'O')).toEqual([1000, 3000, 4000]);
    expect(citedAt(reverse, 'O', 1000)).toEqual(['k1@10,10', 'o1@10,15', 'o2@5,15']);
    expect(citedAt(reverse, 'O', 3000)).toEqual(['e@12,12', 'o1@10,15', 'o2@5,15']);
    expect(citedAt(reverse, 'O', 4000)).toEqual(['e@13,13', 'o1@10,15', 'o2@5,15']);
    expect(issues(reverse)).toEqual([]);
    // 吸着先と付け替え先の記録には触らない。
    expect(historyOf(reverse, 'K')).toBe(historyOf(edited, 'K'));
    expect(historyOf(reverse, 'E')).toBe(historyOf(edited, 'E'));
  });

  it('同じ歴上点に月日つきの錨と年だけの吸着し直しがある: 後から足した地物の錨の書き方は吸着し直しの年だけになる', () => {
    // 2000年1月1日に甲の別の頂点 k0 を動かし、年だけの2000年で k1 を e へ吸着し直す。乙を先に
    // 追加すれば乙の新しい歴史の錨は年だけの2000年になる。後から追加する追従処理も同じ書き
    // 方でなければならない（等しい歴上点の歴史の錨の書き方を採ると、歴史の錨の id まで操作順で
    // 変わる）。
    const s0 = add(add(emptyProject(), 0, K), 0, E);
    const edits = (root: DomainProject): DomainProject =>
      snap(moveAt(root, K, timePointYearMonthDay(2000, 1, 1), [v('k0', -1, 10)]), K, 2000, 'k1', RELEASED_K1, 'e');
    const forward = edits(add(s0, 1000, O3));
    const reverse = add(edits(s0), 1000, O3);

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(historyOf(reverse, 'O')!.series.entries.map((e) => e.start)).toEqual([
      timePointYear(1000),
      timePointYear(2000),
    ]);
    expect(citedAt(reverse, 'O', 2000)).toEqual(['e@12,12', 'o1@10,15', 'o2@5,15']);
    expect(issues(reverse)).toEqual([]);

    // 逆の組み合わせ（年だけの錨と月日つきの吸着し直し）でも、書き方は吸着し直しの側になる。
    const snapAt = (root: DomainProject): DomainProject => {
      const snapshot: FeatureSnapshot = {
        feature: K.feature,
        vertices: [createVertex(asVertexId('k1'), RELEASED_K1.coordinate)],
        sharePair: { dragged: asVertexId('k1'), target: asVertexId('e') },
      };
      return applyEditProposal(
        root,
        createEditProposal(K.feature.id, timePointYearMonthDay(2000, 1, 1), snapshot),
        calendar,
      );
    };
    const edits2 = (root: DomainProject): DomainProject => snapAt(move(root, K, 2000, [v('k0', -1, 10)]));
    const forward2 = edits2(add(s0, 1000, O3));
    const reverse2 = add(edits2(s0), 1000, O3);
    expect(recordOf(reverse2)).toEqual(recordOf(forward2));
    expect(historyOf(reverse2, 'O')!.series.entries.map((e) => e.start)).toEqual([
      timePointYear(1000),
      timePointYearMonthDay(2000, 1, 1),
    ]);
    expect(issues(reverse2)).toEqual([]);
  });

  it('線の追加で、後の年に別の線の頂点へ吸着し直される線の頂点へ吸着しても同じ（線情報どうしの共有）', () => {
    // 川（R）の端 r1 が吸着先で、3000 年に運河（W）の端 w へ吸着し直される。線 L は r1 を引く。
    const R = line('R', [['r0', 0, 30], ['r1', 10, 30]]);
    const W = line('W', [['w', 12, 32], ['w1', 20, 32]]);
    const L = line('L', [['r1', 10, 30], ['l1', 20, 40]]);
    const s0 = add(add(emptyProject(), 0, R), 0, W);
    const forward = snap(add(s0, 2000, L), R, 3000, 'r1', v('r1', 11.5, 31.8), 'w');
    const reverse = add(snap(s0, R, 3000, 'r1', v('r1', 11.5, 31.8), 'w'), 2000, L);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(citedAt(reverse, 'L', 3000)).toEqual(['w@12,32', 'l1@20,40']);
    expect(issues(reverse)).toEqual([]);
  });

  it('「頂点」の道具で吸着した頂点: 吸着した面と、その頂点を共有する隣も、付け替えの年から付け替え先を引く。自分の後の錨も揃う', () => {
    // 戊（F）: D の左上に居る四角。左下の角 f が、D の d の付け替え先。A は 3000 年にも錨を持つ（s は動いていない）。
    const F = face('F', [['f', 11, 23], ['f1', 9, 23], ['f2', 9, 26], ['f3', 11, 26]]);
    const s0 = move(add(add(add(add(emptyProject(), 1000, A), 1000, B), 1000, D), 1000, F), A, 3000, [v('a0', 1, 10)]);
    const forward = snap(snap(s0, A, 1000, 's', RELEASED, 'd'), D, 2500, 'd', v('d', 11.2, 22.8), 'f');
    const reverse = snap(snap(s0, D, 2500, 'd', v('d', 11.2, 22.8), 'f'), A, 1000, 's', RELEASED, 'd');

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'A')).toEqual([1000, 2500, 3000]);
    expect(startsOf(reverse, 'B')).toEqual([1000, 2500]);
    expect(citedAt(reverse, 'A', 1000)).toContain('d@13,22');
    expect(citedAt(reverse, 'A', 2500)).toContain('f@11,23');
    expect(citedAt(reverse, 'A', 3000)).toContain('f@11,23');
    expect(citedAt(reverse, 'B', 2500)).toContain('f@11,23');
    expect(issues(reverse)).toEqual([]);
  });

  it('吸着した地物が付け替え先の頂点も続けて引いている: 付け替えると並びが潰れるので追わず、吸着先の id のまま持つ', () => {
    // 線情報どうしで構成する（共有頂点を作れるのは面情報どうしと線情報どうしだけ）。線 KL の端 k1 が 3000
    // 年に線 EL の端 e へ吸着し直される。線 L は k1 と e を続けて参照するので、追従させると [e, e, l2]
    // になる（FR-32）。
    const KL = line('K', [['k0', 0, 10], ['k1', 10, 10]]);
    const EL = line('E', [['e', 12, 12], ['e1', 20, 12]]);
    const Lboth = line('L', [['k1', 10, 10], ['e', 12, 12], ['l2', 20, 5]]);
    const s0 = add(add(emptyProject(), 0, KL), 0, EL);
    const reverse = add(snap(s0, KL, 3000, 'k1', RELEASED_K1, 'e'), 1000, Lboth);
    expect(startsOf(reverse, 'L')).toEqual([1000]);
    expect(citedAt(reverse, 'L', 3000)).toEqual(['k1@10,10', 'e@12,12', 'l2@20,5']);
    expect(issues(reverse)).toEqual([]);
    // 先に L を追加してから吸着し直すと、その年の L の頂点の並びが潰れるので、吸着の適用そのものが拒否される
    // （FR-32）。
    expect(() => snap(add(s0, 1000, Lboth), KL, 3000, 'k1', RELEASED_K1, 'e')).toThrow(/collapses a ring/);
  });
});

// GPT の静的審査（2026-11-08）で出た形。どれも「記録が食い違わない側」に倒す。
describe('付け替えの後追いの境目（GPT の審査）', () => {
  const E = face('E', [['e', 12, 12], ['e1', 20, 12], ['e2', 20, 20], ['e3', 12, 20]]);
  const RELEASED_K1 = v('k1', 11.5, 11.8);

  it('2 つの吸着先が同じ年に同じ頂点へ付け替わり、吸着した線がその 2 つを続けて引く: 2 つ目は潰れるので追わない', () => {
    // 線 A の端 d1 と線 B の端 d2 が、3000 年にどちらも線 C の端 e へ吸着し直される。線 L は d1, d2 を続けて引く。
    const A1 = line('A', [['d1', 10, 10], ['a1', 0, 12]]);
    const B1 = line('B', [['d2', 10, 6], ['b1', 0, 6]]);
    const C1 = line('C', [['e', 12, 8], ['c1', 20, 8]]);
    const L = line('L', [['d1', 10, 10], ['d2', 10, 6], ['l', 5, 5]]);
    const s0 = add(add(add(emptyProject(), 0, A1), 0, B1), 0, C1);
    const edited = snap(snap(s0, A1, 3000, 'd1', v('d1', 11.8, 8.2), 'e'), B1, 3000, 'd2', v('d2', 11.9, 7.9), 'e');
    const reverse = add(edited, 1000, L);
    const ids = citedAt(reverse, 'L', 3000).map((s) => s.split('@')[0]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(citedAt(reverse, 'L', 3000)).toEqual(['e@12,8', 'd2@10,6', 'l@5,5']);
    expect(issues(reverse)).toEqual([]);
  });

  it('潰れるので追わなかった線が、付け替え先をもとから引いている: 付け替え先が後の年に動けばその体は揃える', () => {
    const KL = line('K', [['k0', 0, 10], ['k1', 10, 10]]);
    const EL = line('E', [['e', 12, 12], ['e1', 20, 12]]);
    const Lboth = line('L', [['k1', 10, 10], ['e', 12, 12], ['l2', 20, 5]]);
    const s0 = add(add(emptyProject(), 0, KL), 0, EL);
    const edited = move(snap(s0, KL, 3000, 'k1', RELEASED_K1, 'e'), EL, 4000, [v('e', 13, 13)]);
    const reverse = add(edited, 1000, Lboth);
    expect(citedAt(reverse, 'L', 3000)).toEqual(['k1@10,10', 'e@12,12', 'l2@20,5']);
    expect(citedAt(reverse, 'L', 4000)).toEqual(['k1@10,10', 'e@13,13', 'l2@20,5']);
    expect(issues(reverse)).toEqual([]);
  });

  it('付け替え先がさらに別の頂点へ付け替わる（2 段）: 2 段目にも追う（順番によらない）', () => {
    // 己（F）: 丁の右下の外側にある四角形。左上の角 f が、丁の e の付け替え先（どの年もどの面とも重ならない
    // 位置）。
    const F = face('F', [['f', 12.5, 11.5], ['f1', 20, 11.5], ['f2', 20, 5], ['f3', 12.5, 5]]);
    const O3 = face('O', [['k1', 10, 10], ['o1', 10, 15], ['o2', 5, 15]]);
    const s0 = add(add(add(emptyProject(), 0, K), 0, E), 0, F);
    const edits = (root: DomainProject): DomainProject =>
      snap(snap(root, K, 3000, 'k1', RELEASED_K1, 'e'), E, 4000, 'e', v('e', 12.4, 11.6), 'f');
    const forward = edits(add(s0, 1000, O3));
    const reverse = add(edits(s0), 1000, O3);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'O')).toEqual([1000, 3000, 4000]);
    expect(citedAt(reverse, 'O', 3000)).toEqual(['e@12,12', 'o1@10,15', 'o2@5,15']);
    expect(citedAt(reverse, 'O', 4000)).toEqual(['f@12.5,11.5', 'o1@10,15', 'o2@5,15']);
    expect(issues(reverse)).toEqual([]);
  });

  it('吸着した地物が、後の錨で付け替え先の頂点を自分で引いている（別の吸着）: その錨を古い id へ巻き戻さない', () => {
    // N は 1000 年に s を持ち、2000 年に s を E の e へ吸着済み。A の d は 3000 年に e へ吸着し直される。
    // そのあとで、N の 1000 年の s を A の d へ吸着する。すべてを線情報にして、図形の重なりを考慮から外す
    // （共有頂点を作れるのは線情報どうし・面情報どうしだけ）。
    const Al = line('A', [['d', 13, 22], ['a1', 15, 22]]);
    const El = line('E', [['e', 12, 12], ['e1', 20, 12]]);
    const N = line('N', [['s', 10, 24], ['n1', 8, 26]]);
    const s0 = add(add(add(emptyProject(), 1000, Al), 1000, El), 1000, N);
    const prepared = snap(snap(s0, N, 2000, 's', v('s', 11.9, 12.1), 'e'), Al, 3000, 'd', v('d', 12.1, 11.9), 'e');
    expect(citedAt(prepared, 'N', 2000)).toEqual(['e@12,12', 'n1@8,26']);
    const after = snap(prepared, N, 1000, 's', v('s', 12.9, 22.1), 'd');
    expect(citedAt(after, 'N', 1000)).toEqual(['d@13,22', 'n1@8,26']);
    expect(citedAt(after, 'N', 2000)).toEqual(['e@12,12', 'n1@8,26']);
    expect(citedAt(after, 'N', 3000)).toEqual(['e@12,12', 'n1@8,26']);
    expect(startsOf(after, 'N')).toEqual([1000, 2000]);
    expect(issues(after)).toEqual([]);
  });

  it('吸着先の面が後の年に自分で頂点を消し、同じ隣に別の頂点を置いた: 付け替えではない。どちらの順でも古い id を引き続ける', () => {
    // 頂点を消す確定処理は、参照されなくなった実体を頂点表から削除する（B204）。記録の形は付け替えの確定に似るが、
    // 新しい id を参照するのが古い id を参照していた N だけなので、吸着し直しではない（GPT の審査 2026-11-22 の
    // 1）。
    const N = face('N', [['q', 10, 0], ['n1', 20, 0], ['n2', 20, 10], ['p', 10, 10], ['d', 10, 5]]);
    const Nredrawn = face('N', [['q', 10, 0], ['n1', 20, 0], ['n2', 20, 10], ['p', 10, 10], ['w', 12, 5]]);
    const redrawn = move(add(emptyProject(), 0, N), Nredrawn, 3000, [v('w', 12, 5)]);
    const at3000 = resolveAt(historyOf(redrawn, 'N')!.series, timePointYear(3000), calendar);
    if (at3000.kind !== 'present') throw new Error('N が 3000 年に居ない');
    expect(getVertex(at3000.entry.anchor.snapshot.vertices, asVertexId('d'))).toBeUndefined();
    // L は N の左に居る小さな三角の面で、N の左の辺の d を角にする。
    const L = face('L', [['d', 10, 5], ['l1', 0, 5], ['l2', 5, 3]]);
    const reverse = add(redrawn, 1000, L);
    const forward = move(add(add(emptyProject(), 0, N), 1000, L), Nredrawn, 3000, [v('w', 12, 5)]);
    for (const after of [reverse, forward]) {
      expect(startsOf(after, 'L')).toEqual([1000]);
      expect(citedAt(after, 'L', 3000)).toEqual(['d@10,5', 'l1@0,5', 'l2@5,3']);
      expect(issues(after)).toEqual([]);
    }
    expect(recordOf(reverse)).toEqual(recordOf(forward));
  });

  it('共有の辺の両側から頂点を消し、その辺に頂点を足した（足した頂点は両側に入る）: 付け替えではない', () => {
    // 線 M と線 N は p–d–q の区間を共有する。3000 年に両方から d を消し、N の辺 p–q に w を足す（M にも入る）。
    const M = line('M', [['m0', 0, 0], ['q', 10, 0], ['d', 10, 5], ['p', 10, 10], ['m1', 0, 10]]);
    const N = line('N', [['n2', 20, 10], ['p', 10, 10], ['d', 10, 5], ['q', 10, 0], ['n1', 20, 0]]);
    const Mcut = line('M', [['m0', 0, 0], ['q', 10, 0], ['p', 10, 10], ['m1', 0, 10]]);
    const Ncut = line('N', [['n2', 20, 10], ['p', 10, 10], ['q', 10, 0], ['n1', 20, 0]]);
    const Nw = line('N', [['n2', 20, 10], ['p', 10, 10], ['w', 10, 6], ['q', 10, 0], ['n1', 20, 0]]);
    const cut = move(move(add(add(emptyProject(), 0, M), 0, N), Mcut, 3000, []), Ncut, 3000, []);
    const inserted = applyEditProposal(
      cut,
      createEditProposal(N.feature.id, timePointYear(3000), {
        feature: Nw.feature,
        vertices: [v('w', 10, 6)],
        edgeInsert: { startVertexId: asVertexId('p'), endVertexId: asVertexId('q'), vertexId: asVertexId('w') },
      } satisfies FeatureSnapshot),
      calendar,
    );
    expect(citedAt(inserted, 'M', 3000).map((x) => x.split('@')[0])).toContain('w');
    const L = line('L', [['d', 10, 5], ['l1', 30, 5]]);
    const after = add(inserted, 1000, L);
    expect(startsOf(after, 'L')).toEqual([1000]);
    expect(citedAt(after, 'L', 3000)).toEqual(['d@10,5', 'l1@30,5']);
  });

  it('吸着先が、その年に生まれた面の頂点へ吸着し直される: 付け替えと読んで追う（順番によらない）', () => {
    const E = face('E', [['e', 12, 12], ['e1', 20, 12], ['e2', 20, 20], ['e3', 12, 20]]);
    const O3 = face('O', [['k1', 10, 10], ['o1', 10, 15], ['o2', 5, 15]]);
    const edits = (root: DomainProject): DomainProject => snap(add(root, 3000, E), K, 3000, 'k1', RELEASED_K1, 'e');
    const s0 = add(emptyProject(), 0, K);
    const forward = edits(add(s0, 1000, O3));
    const reverse = add(edits(s0), 1000, O3);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(startsOf(reverse, 'O')).toEqual([1000, 3000]);
    expect(citedAt(reverse, 'O', 3000)).toEqual(['e@12,12', 'o1@10,15', 'o2@5,15']);
    expect(issues(reverse)).toEqual([]);
  });

  it('吸着先の面が、空きのあとに付け替え先を持って戻る: 空きの前の錨は直前と読まず、付け替えと読んで追う（GPT の 2 回目の審査 1）', () => {
    // 乙（B）は [0, 1500) に v を参照し、空白期間のあと 3000 年から同じ位置に w を参照して戻る。面 A は v を
    // 参照し続け、3000 年に v を B の w へ吸着し直す。
    const B0 = face('B', [['b', 0, 0], ['v', 10, 5], ['c', 20, 0], ['d', 10, -10]]);
    const B3 = face('B', [['b', 0, 0], ['w', 10, 6], ['c', 20, 0], ['d', 10, -10]]);
    const bHistory: FeatureHistory = {
      featureId: B0.feature.id,
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-B-0'), { features: [B0.feature], vertices: createVertexStore(B0.vertices) }),
            timePointYear(0),
            timePointYear(1500),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('a-B-3000'), { features: [B3.feature], vertices: createVertexStore(B3.vertices) }),
            timePointYear(3000),
          ),
        ],
      },
    };
    const A = face('A', [['a0', 0, 20], ['v', 10, 5], ['a1', 20, 20]]);
    const L = face('L', [['v', 10, 5], ['l1', 30, 5], ['l2', 30, 6]]);
    const s0 = add({ ...emptyProject(), histories: [bHistory] }, 0, A);
    // 前提: 吸着し直す前の A は、B の空きの前後の描き直しには付いていかない（GPT の 3 回目の審査 2）。
    expect(citedAt(s0, 'A', 3000)).toEqual(['a0@0,20', 'v@10,5', 'a1@20,20']);
    const edits = (root: DomainProject): DomainProject => snap(root, A, 3000, 'v', v('v', 10.1, 6.1), 'w');
    const edited = edits(s0);
    expect(citedAt(edited, 'A', 3000)).toEqual(['a0@0,20', 'w@10,6', 'a1@20,20']);
    const reverse = add(edited, 1000, L);
    const forward = edits(add(s0, 1000, L));
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(citedAt(reverse, 'L', 3000)).toEqual(['w@10,6', 'l1@30,5', 'l2@30,6']);
  });

  it('面が別の輪に前からある頂点を使って輪を描き直す（吸着の操作なし）: 付け替えではない。どちらの順でも古い id を引き続ける（GPT の 3 回目の審査 1）', () => {
    // 己（N）は輪 1 [p,d,q,r] と輪 2 [w,s,t] を持つ。3000 年に、吸着を通さずに輪 1 を [p,w,q,r] へ描き直す。
    const ringsOf = (first: readonly string[]): Piece => ({
      feature: createLeafFeature(
        asFeatureId('N'),
        createBasicAttributes('N', 0, 9999),
        COLOR,
        createShape([
          createTerritoryRing(asRingId('r-N-1'), first.map((id) => asVertexId(id))),
          createTerritoryRing(asRingId('r-N-2'), ['w', 's', 't'].map((id) => asVertexId(id))),
        ]),
      ),
      vertices: [v('p', 0, 10), v('d', 10, 10), v('q', 10, 0), v('r', 0, 0), v('w', 12, 12), v('s', 20, 12), v('t', 20, 20)],
    });
    const N0 = ringsOf(['p', 'd', 'q', 'r']);
    const N3 = ringsOf(['p', 'w', 'q', 'r']);
    const L = face('L', [['d', 10, 10], ['l1', 10, 30], ['l2', 11, 30]]);
    const s0 = add(emptyProject(), 0, N0);
    const redraw = (root: DomainProject): DomainProject => move(root, N3, 3000, []);
    const reverse = add(redraw(s0), 1000, L);
    const forward = redraw(add(s0, 1000, L));
    for (const after of [reverse, forward]) {
      expect(startsOf(after, 'L')).toEqual([1000]);
      expect(citedAt(after, 'L', 3000)).toEqual(['d@10,10', 'l1@10,30', 'l2@11,30']);
    }
    expect(recordOf(reverse)).toEqual(recordOf(forward));
  });

  it('面が空きのあとに、同じ所へ別の頂点を置いて戻る（吸着の操作なし）: 付け替えではない（GPT の 3 回目の審査 2）', () => {
    // 乙（B）は [0, 1500) に v を引き、空きのあと 3000 年から同じ所に w を引いて戻る。誰も吸着し直していない。
    const B0 = face('B', [['b', 0, 0], ['v', 10, 5], ['c', 20, 0], ['d', 10, -10]]);
    const B3 = face('B', [['b', 0, 0], ['w', 10, 6], ['c', 20, 0], ['d', 10, -10]]);
    const bHistory: FeatureHistory = {
      featureId: B0.feature.id,
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-B-0'), { features: [B0.feature], vertices: createVertexStore(B0.vertices) }),
            timePointYear(0),
            timePointYear(1500),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('a-B-3000'), { features: [B3.feature], vertices: createVertexStore(B3.vertices) }),
            timePointYear(3000),
          ),
        ],
      },
    };
    const L = face('L', [['v', 10, 5], ['l1', 30, 5], ['l2', 30, 6]]);
    const after = add({ ...emptyProject(), histories: [bHistory] }, 1000, L);
    expect(startsOf(after, 'L')).toEqual([1000]);
    expect(citedAt(after, 'L', 3000)).toEqual(['v@10,5', 'l1@30,5', 'l2@30,6']);
  });

});

describe('辺に足した頂点を吸着で共有先へ付けたとき、共有先が後の年に動けば一緒に動く（順番によらない）', () => {
  // 線 A と線 B は区間 s1–s2 を共有する。線 T の端 t がその区間上の (10,5) にある（すべて線情報。共有頂点を
  // 作れるのは線情報どうし・面情報どうしだけ）。
  const A2 = line('A', [['a0', 0, 0], ['s1', 10, 0], ['s2', 10, 10], ['a3', 0, 10]]);
  const B2 = line('B', [['b1', 20, 0], ['s1', 10, 0], ['s2', 10, 10], ['b2', 20, 10]]);
  const T = line('T', [['t', 10, 5], ['t1', 40, 5]]);
  const A_AFTER = line('A', [['a0', 0, 0], ['s1', 10, 0], ['new-1', 10, 5], ['s2', 10, 10], ['a3', 0, 10]]);
  const insert = (root: DomainProject): DomainProject => {
    const snapshot: FeatureSnapshot = {
      feature: A_AFTER.feature,
      vertices: [v('new-1', 10, 5)],
      edgeInsert: { startVertexId: asVertexId('s1'), endVertexId: asVertexId('s2'), vertexId: asVertexId('new-1') },
      sharePair: { dragged: asVertexId('new-1'), target: asVertexId('t') },
    };
    return applyEditProposal(root, createEditProposal(A2.feature.id, timePointYear(0), snapshot), calendar);
  };

  it('A と隣の B の両方が、共有先の動く年から動いた座標で持つ', () => {
    const s0 = add(add(add(emptyProject(), 0, A2), 0, B2), 0, T);
    const forward = move(insert(s0), T, 2500, [v('t', 12, 5)]);
    const reverse = insert(move(s0, T, 2500, [v('t', 12, 5)]));

    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(citedAt(reverse, 'A', 0)).toEqual(['a0@0,0', 's1@10,0', 't@10,5', 's2@10,10', 'a3@0,10']);
    expect(citedAt(reverse, 'B', 0)).toContain('t@10,5');
    expect(citedAt(reverse, 'A', 2500)).toContain('t@12,5');
    expect(citedAt(reverse, 'B', 2500)).toContain('t@12,5');
    expect(startsOf(reverse, 'A')).toEqual([0, 2500]);
    expect(startsOf(reverse, 'B')).toEqual([0, 2500]);
    expect(issues(reverse)).toEqual([]);
  });
});

// B213（所有者の答え 2026-11-22、案 A）: 吸着し直したかどうかを記録の形から推測していたため、次の
// ケースではより古い年に吸着した地物を後から追加すると結果が異なった（先に追加していれば、付け替えの
// 適用がその地物も付け替える）。現在は吸着の適用が残す情報だけを参照するので、どのケースも先に追加した場合と
// 同じ記録になる。
describe('B213: 吸着し直しは書き置きで読む（後から足しても先に足した場合と同じ記録）', () => {
  /** 手で組む 1 本の錨（[start, end)）。 */
  const entry = (owner: string, piece: Piece, start: number, end: number | null = null) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`a-${owner}-${String(start)}`), {
        features: [piece.feature],
        vertices: createVertexStore(piece.vertices),
      }),
      timePointYear(start),
      end === null ? null : timePointYear(end),
    );

  it('(1) 同じ面の別の輪の頂点へ吸着し直す: 後から足した地物も付け替え先を引く', () => {
    const K2: Piece = {
      feature: createLeafFeature(
        asFeatureId('K'),
        createBasicAttributes('K', 0, 9999),
        COLOR,
        createShape([
          createTerritoryRing(asRingId('r-K'), ['k0', 'k1', 'k2', 'k3'].map((id) => asVertexId(id))),
          createTerritoryRing(asRingId('r-K-2'), ['e', 'e1', 'e2', 'e3'].map((id) => asVertexId(id))),
        ]),
      ),
      vertices: [...K.vertices, v('e', 12, 12), v('e1', 20, 12), v('e2', 20, 20), v('e3', 12, 20)],
    };
    // L は k1 から北へ延びる細い三角の面（どの年も甲の本体とも飛び地とも重ならない）。
    const L = face('L', [['k1', 10, 10], ['l1', 10, 30], ['l2', 11, 30]]);
    const s0 = add(emptyProject(), 0, K2);
    const edits = (root: DomainProject): DomainProject => snap(root, K2, 3000, 'k1', v('k1', 11.5, 11.8), 'e');
    const forward = edits(add(s0, 1000, L));
    const reverse = add(edits(s0), 1000, L);
    expect(citedAt(forward, 'L', 3000)).toEqual(['e@12,12', 'l1@10,30', 'l2@11,30']);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(issues(reverse)).toEqual([]);
  });

  it('(1) 別の輪で古い頂点も共有していた面への吸着し直し: 後から足した地物も付け替え先を引く', () => {
    const Bf: Piece = {
      feature: createLeafFeature(
        asFeatureId('B'),
        createBasicAttributes('B', 0, 9999),
        COLOR,
        createShape([
          createTerritoryRing(asRingId('r-B-1'), ['bp', 'v', 'bq'].map((id) => asVertexId(id))),
          createTerritoryRing(asRingId('r-B-2'), ['w', 'br1', 'br2'].map((id) => asVertexId(id))),
        ]),
      ),
      vertices: [v('bp', 0, 0), v('v', 10, 5), v('bq', 0, 10), v('w', 10, 7), v('br1', 20, 7), v('br2', 20, 12)],
    };
    // A は v から南東へ、L は v から南西へ延びる細い三角の面（どの年も乙とも互いとも重ならない）。
    const Af = face('A', [['v', 10, 5], ['a1', 12, -10], ['a0', 11, -10]]);
    const L = face('L', [['v', 10, 5], ['l1', 9, -10], ['l2', 8, -10]]);
    const s0 = add(add(emptyProject(), 0, Bf), 0, Af);
    const edits = (root: DomainProject): DomainProject => snap(root, Af, 3000, 'v', v('v', 10.1, 6.8), 'w');
    const forward = edits(add(s0, 1000, L));
    const reverse = add(edits(s0), 1000, L);
    expect(citedAt(forward, 'L', 3000)).toEqual(['w@10,7', 'l1@9,-10', 'l2@8,-10']);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(issues(reverse)).toEqual([]);
  });

  it('(2) 吸着し直す側が空きのあとに戻り、戻った年に別の地物の頂点へ吸着し直す: 後から足した地物も付け替え先を引く', () => {
    // 線 A は [0, 1500) と [3000, 終わりなし] に d を引く。3000 年に d を線 E の e へ吸着し直す。
    const Al = line('A', [['d', 10, 5], ['a1', 0, 20]]);
    const aHistory: FeatureHistory = {
      featureId: Al.feature.id,
      series: { entries: [entry('A', Al, 0, 1500), entry('A', Al, 3000)] },
    };
    const E = line('E', [['e', 11, 5], ['e1', 20, 5]]);
    const N = line('N', [['d', 10, 5], ['n1', 0, -10]]);
    const s0 = add({ ...emptyProject(), histories: [aHistory] }, 0, E);
    const edits = (root: DomainProject): DomainProject => snap(root, Al, 3000, 'd', v('d', 10.9, 5.1), 'e');
    const forward = edits(add(s0, 1000, N));
    const reverse = add(edits(s0), 1000, N);
    expect(citedAt(forward, 'N', 3000)).toEqual(['e@11,5', 'n1@0,-10']);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(issues(reverse)).toEqual([]);
  });

  it('(3) 自分で頂点を消したあと、別の地物の頂点に吸着させて辺に頂点を足す: 付け替えではない。どちらの順でも古い id を引く', () => {
    const Af = face('A', [['r', 0, 0], ['q', 10, 0], ['d', 10, 5], ['p', 10, 10], ['m', 0, 10]]);
    const Acut = face('A', [['r', 0, 0], ['q', 10, 0], ['p', 10, 10], ['m', 0, 10]]);
    const Aw = face('A', [['r', 0, 0], ['q', 10, 0], ['new-1', 10, 5], ['p', 10, 10], ['m', 0, 10]]);
    // E は A の右辺の中ほどから東へ、N は d から南東へ延びる細い三角の面（どの年も A とも互いとも重ならない）。
    const E = face('E', [['e', 10, 5], ['e1', 20, 5], ['e2', 20, 6]]);
    const N = face('N', [['d', 10, 5], ['n1', 14, -10], ['n2', 15, -10]]);
    const edits = (root: DomainProject): DomainProject => {
      const cut = move(root, Acut, 3000, []);
      return applyEditProposal(
        cut,
        createEditProposal(Af.feature.id, timePointYear(3000), {
          feature: Aw.feature,
          vertices: [v('new-1', 10, 5)],
          edgeInsert: { startVertexId: asVertexId('q'), endVertexId: asVertexId('p'), vertexId: asVertexId('new-1') },
          sharePair: { dragged: asVertexId('new-1'), target: asVertexId('e') },
        } satisfies FeatureSnapshot),
        calendar,
      );
    };
    const s0 = add(add(emptyProject(), 0, Af), 0, E);
    const forward = edits(add(s0, 1000, N));
    const reverse = add(edits(s0), 1000, N);
    expect(citedAt(edits(s0), 'A', 3000)).toEqual(['r@0,0', 'q@10,0', 'e@10,5', 'p@10,10', 'm@0,10']);
    for (const after of [forward, reverse]) {
      expect(startsOf(after, 'N')).toEqual([1000]);
      expect(citedAt(after, 'N', 3000)).toEqual(['d@10,5', 'n1@14,-10', 'n2@15,-10']);
    }
    expect(recordOf(reverse)).toEqual(recordOf(forward));
  });

  it('(4) 別の輪に前からある頂点を使った描き直しで、その頂点を前から引く第三の地物がある: 付け替えではない', () => {
    const ringsOf = (first: readonly string[]): Piece => ({
      feature: createLeafFeature(
        asFeatureId('N'),
        createBasicAttributes('N', 0, 9999),
        COLOR,
        createShape([
          createTerritoryRing(asRingId('r-N-1'), first.map((id) => asVertexId(id))),
          createTerritoryRing(asRingId('r-N-2'), ['w', 's', 't'].map((id) => asVertexId(id))),
        ]),
      ),
      vertices: [v('p', 0, 10), v('d', 10, 10), v('q', 10, 0), v('r', 0, 0), v('w', 12, 12), v('s', 20, 12), v('t', 20, 20)],
    });
    const N0 = ringsOf(['p', 'd', 'q', 'r']);
    const N3 = ringsOf(['p', 'w', 'q', 'r']);
    // W は w から、L は d から北へ延びる細い三角の面。
    const W = face('W', [['w', 12, 12], ['w1', 11, 30], ['w2', 12, 30]]);
    const L = face('L', [['d', 10, 10], ['l1', 9, 30], ['l2', 10, 30]]);
    const s0 = add(add(emptyProject(), 0, N0), 0, W);
    const redraw = (root: DomainProject): DomainProject => move(root, N3, 3000, []);
    const forward = redraw(add(s0, 1000, L));
    const reverse = add(redraw(s0), 1000, L);
    for (const after of [forward, reverse]) {
      expect(startsOf(after, 'L')).toEqual([1000]);
      expect(citedAt(after, 'L', 3000)).toEqual(['d@10,10', 'l1@9,30', 'l2@10,30']);
    }
    expect(recordOf(reverse)).toEqual(recordOf(forward));
  });

  it('B211: 隣り合う 2 つの頂点を同じ年にそれぞれ別の頂点へ吸着し直す: 後から足した地物も両方の付け替え先を引く', () => {
    const Al = line('A', [['p', 0, 10], ['d1', 10, 10], ['d2', 10, 0], ['q', 0, 0]]);
    // 2 つ目の吸着の確定は、1 つ目で e1 を引くようになった線を渡す（画面の確定と同じ）。
    const Al1 = line('A', [['p', 0, 10], ['e1', 11, 10], ['d2', 10, 0], ['q', 0, 0]]);
    const E1 = line('E1', [['e1', 11, 10], ['f1', 20, 10]]);
    const E2 = line('E2', [['e2', 11, 0], ['f2', 20, 0]]);
    const N = line('N', [['d1', 10, 10], ['d2', 10, 0], ['n1', 5, -10]]);
    const s0 = add(add(add(emptyProject(), 0, Al), 0, E1), 0, E2);
    const edits = (root: DomainProject): DomainProject =>
      snap(snap(root, Al, 3000, 'd1', v('d1', 10.9, 10.1), 'e1'), Al1, 3000, 'd2', v('d2', 10.9, 0.1), 'e2');
    const forward = edits(add(s0, 1000, N));
    const reverse = add(edits(s0), 1000, N);
    expect(citedAt(forward, 'N', 3000)).toEqual(['e1@11,10', 'e2@11,0', 'n1@5,-10']);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(issues(reverse)).toEqual([]);
  });

  /** 保存して開き直した記録。 */
  const reload = (root: DomainProject): DomainProject => {
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
    return manifestToProject(parsed.manifest);
  };
  const E = line('E', [['e', 11, 5], ['e1', 20, 5]]);
  const Al = line('A', [['d', 10, 5], ['a1', 0, 20]]);
  const N = line('N', [['d', 10, 5], ['n1', 0, -10]]);
  const snapDE = (root: DomainProject): DomainProject => snap(root, Al, 3000, 'd', v('d', 10.9, 5.1), 'e');

  it('吸着の確定は書き置きを 1 つ残す。辺に足したばかりの頂点の吸着は残さない', () => {
    const s0 = add(add(emptyProject(), 0, Al), 0, E);
    expect(snapDE(s0).snapMarks).toEqual([{ at: timePointYear(3000), from: asVertexId('d'), to: asVertexId('e') }]);
    expect(s0.snapMarks).toBeUndefined();
    // 辺に追加した頂点（new-1）を面 Ef の e へ吸着させる。new-1 はほかの記録から参照されていないので、記録は不要。
    const Af = face('F', [['r', 0, 0], ['q', 10, 0], ['p', 10, 10], ['m', 0, 10]]);
    const Aw = face('F', [['r', 0, 0], ['q', 10, 0], ['new-1', 10, 5], ['p', 10, 10], ['m', 0, 10]]);
    const Ef = face('E', [['e', 11, 5], ['e1', 20, 5], ['e2', 20, 6]]);
    const inserted = applyEditProposal(
      add(add(emptyProject(), 0, Af), 0, Ef),
      createEditProposal(Af.feature.id, timePointYear(3000), {
        feature: Aw.feature,
        vertices: [v('new-1', 10, 5)],
        edgeInsert: { startVertexId: asVertexId('q'), endVertexId: asVertexId('p'), vertexId: asVertexId('new-1') },
        sharePair: { dragged: asVertexId('new-1'), target: asVertexId('e') },
      } satisfies FeatureSnapshot),
      calendar,
    );
    expect(citedAt(inserted, 'F', 3000)).toContain('e@11,5');
    expect(inserted.snapMarks).toBeUndefined();
  });

  it('書き置きは保存して開き直しても残り、開き直したあとで足した地物も先に足した場合と同じ記録になる', () => {
    const s0 = add(add(emptyProject(), 0, Al), 0, E);
    const forward = snapDE(add(s0, 1000, N));
    const reverse = add(reload(snapDE(s0)), 1000, N);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(reverse.snapMarks).toEqual(forward.snapMarks);
    expect(issues(reload(reverse))).toEqual([]);
    // 書き置きの id は採番で避ける。
    const ids = collectRawIds({ ...emptyProject(), snapMarks: forward.snapMarks! });
    expect([...ids].sort()).toEqual(['d', 'e']);
  });

  it('吸着先の地物が後で全部の年から消えても、吸着し直した地物がその頂点を引いているので、後から足した地物は同じ記録になる', () => {
    const removeE = (root: DomainProject): DomainProject =>
      applyEditProposal(
        root,
        createEditProposal(E.feature.id, timePointYear(0), { vertices: [], deletedFeatureId: E.feature.id } satisfies FeatureSnapshot),
        calendar,
      );
    const s0 = add(add(emptyProject(), 0, Al), 0, E);
    const forward = removeE(snapDE(add(s0, 1000, N)));
    const reverse = add(removeE(snapDE(s0)), 1000, N);
    expect(historyOf(reverse, 'E')).toBeUndefined();
    expect(citedAt(forward, 'N', 3000)).toEqual(['e@11,5', 'n1@0,-10']);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(issues(reverse)).toEqual([]);
  });

  it('吸着し直した同じ年に、あとで吸着先を動かす: 後から足した地物も動いた座標で持つ', () => {
    const s0 = add(add(emptyProject(), 0, Al), 0, E);
    const edits = (root: DomainProject): DomainProject => move(snapDE(root), E, 3000, [v('e', 12, 6)]);
    const forward = edits(add(s0, 1000, N));
    const reverse = add(edits(s0), 1000, N);
    expect(citedAt(forward, 'N', 3000)).toEqual(['e@12,6', 'n1@0,-10']);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(issues(reverse)).toEqual([]);
  });

  it('同じ年に吸着先がさらに別の頂点へ吸着し直される（d→e のあと e→f）: 後から足した地物も f を引く', () => {
    const F = line('F', [['f', 11.5, 5.5], ['f1', 20, 30]]);
    const El = line('E', [['e', 11, 5], ['e1', 20, 5]]);
    const s0 = add(add(add(emptyProject(), 0, Al), 0, El), 0, F);
    const edits = (root: DomainProject): DomainProject => snap(snapDE(root), El, 3000, 'e', v('e', 11.4, 5.4), 'f');
    const forward = edits(add(s0, 1000, N));
    const reverse = add(edits(s0), 1000, N);
    expect(citedAt(forward, 'N', 3000)).toEqual(['f@11.5,5.5', 'n1@0,-10']);
    expect(recordOf(reverse)).toEqual(recordOf(forward));
    expect(issues(reverse)).toEqual([]);
  });
});

describe('後追いは、地物が自分で動かした角を、付け替え前の番号の残りと読まない（B649）', () => {
  // X は 1200 年から角 p を (0,0) に参照し、1800 年に自分で p を (9,9) へ動かした記録を持つ。p は 1600 年に、Y が
  // 参照する q へ番号が替わっている。
  const x = (lon: number, lat: number): Piece => face('X', [['p', lon, lat], ['x1', 20, 0], ['x2', 20, 20]]);
  const entry = (year: number, piece: Piece) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`a-${String(piece.feature.id)}-${String(year)}`), { features: [piece.feature], vertices: createVertexStore(piece.vertices) }),
      timePointYear(year),
    );
  const othersOnce: readonly FeatureHistory[] = [
    { featureId: asFeatureId('Y'), series: { entries: [entry(1600, face('Y', [['q', 0, 0], ['y1', -20, 0], ['y2', -20, -20]]))] } },
  ];
  const marksOnce = [{ at: timePointYear(1600), from: asVertexId('p'), to: asVertexId('q') }];
  const follow = (later: Piece, others = othersOnce, marks = marksOnce) =>
    followReusedVertices(
      { entries: [entry(1200, x(0, 0)), entry(1800, later)] },
      asFeatureId('X'),
      new Map([[asVertexId('p'), { lon: 0, lat: 0 }]]),
      others,
      marks,
      timePointYear(1200),
      calendar,
    ).entries.map((e) => {
      const id = referencedVertexIds(e.anchor.snapshot.features[0]!)[0]!;
      const c = getVertex(e.anchor.snapshot.vertices, id)!.coordinate;
      return [e.start.year, String(id), c.lon, c.lat];
    });

  it('1800 年に自分で動かした p は、番号も座標もそのまま', () => {
    expect(follow(x(9, 9))).toEqual([[1200, 'p', 0, 0], [1600, 'q', 0, 0], [1800, 'p', 9, 9]]);
  });

  it('より新しい 2000 年に p が (9,9) へ来ることは、1800 年の角を読む根拠にしない', () => {
    const y = (year: number, id: string, lon: number, lat: number) =>
      entry(year, face('Y', [[id, lon, lat], ['y1', -20, 0], ['y2', -20, -20]]));
    const others: readonly FeatureHistory[] = [
      { featureId: asFeatureId('Y'), series: { entries: [y(1600, 'q', 0, 0), y(2000, 'p', 9, 9)] } },
    ];
    const marks = [...marksOnce, { at: timePointYear(2000), from: asVertexId('q'), to: asVertexId('p') }];
    expect(follow(x(9, 9), others, marks).filter(([year]) => year === 1800)).toEqual([[1800, 'p', 9, 9]]);
  });

  it('対照: 1800 年も同じ点にある p は、付け替え先の q になる', () => {
    expect(follow(x(0, 0))).toEqual([[1200, 'p', 0, 0], [1600, 'q', 0, 0], [1800, 'q', 0, 0]]);
  });
});
