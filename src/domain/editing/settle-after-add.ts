// 面の中に下位領域を描いた確定の後始末。追加の試しの確定（`createLiveAddBinding` の
// `applyProposal`）が、足した直後の状態に当てる。重なりの検出も確定も、この後の状態を見る。
//
// 1. 足した面の上位領域が直轄領なら、その上位領域（集約地物）へ付け替える。直轄領の下に
//    直轄領ができるのを防ぐ。
// 2. 上位領域がもう直轄領を持つ年は、直轄領から新しい面を削る。全部覆われた年からは、
//    直轄領を無くす。
// 3. 上位領域が、形を持ったまま下位領域を持つ年は、集約地物と直轄領に作り替える。読み込みの修復と
//    同じ処理（`promotion/materialize-over-time.ts`）に任せる。所属変更の提案に通すと、
//    属性の期間（描いた年だけ）で断られ、より新しい年の直轄領も正しく作れない。
//
// 形が解けないか、面積が保てないなら作り替えない。その年をこの確定が新しく作るなら、確定の直前に
// 断る（{@link refuseUnsettledParent}）。前からその形だった年だけなら、そのまま記録する。
// 整えられずに残った年は、重なりの解決の後でもう一度当てる（{@link settleParentAfterResolution}）。
//
// 上位領域が存在しない年も、所属は上位領域のまま書く。その年は最上位と読む
// （`hierarchy/effective-parent.ts`）。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { effectiveEnd, type AnchorEntry } from '../anchor-series';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import { cutOwnedSeries } from '../affiliation/direct-domain-records';
import { repointParentWithin } from '../affiliation/interval-edit';
import { MSG_ADD_OPERATION_NAME } from '../affiliation/messages';
import { featurePresence, type TimeInterval } from '../affiliation/series-intervals';
import {
  FEATURE_KIND,
  commonOptionalOf,
  createLeafFeature,
  featureDisplayName,
  isDirectDomainLeaf,
  pruneVertexStore,
  referencedVertexBodies,
  withParentId,
} from '../feature';
import { LONGITUDE_PERIOD, unwrapRingClosed } from '../geo/seam';
import { quantizedEqual } from '../geometry/index';
import { POINT_LOCATION } from '../geometry/predicates';
import { toCell } from '../geometry/quantize';
import { buildForest } from '../hierarchy/forest';
import { asRingId, asVertexId, idToString, type FeatureId, type VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import {
  buildLandShape,
  builtDirectDomainShapeKey,
  type DirectDomainIdPorts,
} from '../promotion/direct-domain';
import {
  effectiveStateAt,
  materializeDirectDomainOverTime,
  splitHistoryAt,
  tryMaterializeDirectDomainOverTime,
} from '../promotion/materialize-over-time';
import { collectRawIds, deterministicMint } from '../project-ids';
import { shareCornersOnBorder, shareDirectDomainCrossings } from '../promotion/direct-domain-crossings';
import { ownRingsAround, ownRingsOf, priorRingsOf, ringsAt, ringsInOrder, type RingsAt } from '../promotion/ring-identity';
import { landOfShape, landsShareLand, shapeKeepsLand, subtractLand } from '../promotion/land';
import { leafWorldAreas } from '../world-ring/feature-world-area';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { locateInWorldArea } from '../world-ring/world-ring';
import { worldLandWithinRoundingOf, worldOverlapDeg2 } from '../world-ring/world-land';
import type { Ring, Shape } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { endsOf } from '../vertex-weld';
import { createVertexStore, getVertex, type Vertex } from '../vertex';

import { dissolvedStayAt, releaseDissolvedAt } from '../affiliation/dissolved-direct-domain';
import { featureRecordAtIn } from './containing-history';
import { shareJoinedEnds } from './share-joined-ends';

/** `t` が区間の列のどれかに入るか（始まりは含み、終わりは含まない）。 */
function inside(t: TimePoint, intervals: readonly TimeInterval[], calendar: Calendar): boolean {
  return intervals.some(
    (iv) => compare(iv.start, t, calendar) <= 0 && (iv.end === null || compare(t, iv.end, calendar) < 0),
  );
}

/** 手順 1。足した面の記録で、上位領域 `from`（直轄領）を `to` へ付け替える。 */
function reparentOwnRecords(
  root: DomainProject,
  childId: FeatureId,
  from: FeatureId,
  to: FeatureId,
): DomainProject {
  const histories = root.histories.map((h): FeatureHistory => {
    if (h.featureId !== childId) return h;
    return {
      featureId: h.featureId,
      series: {
        entries: h.series.entries.map((e): AnchorEntry => {
          const features = e.anchor.snapshot.features.map((f) =>
            f.id === childId && f.parentId === from ? withParentId(f, to) : f,
          );
          return {
            anchor: createAnchor(e.anchor.id, createAnchorSnapshot(features, e.anchor.snapshot.vertices)),
            start: e.start,
            end: e.end,
          };
        }),
      },
    };
  });
  return { ...root, histories };
}

/** 輪 1 つの形。種類・親の輪・頂点の番号と座標の並び。 */
interface RingSignature {
  readonly kind: string;
  readonly parentRingId: string | undefined;
  readonly circlingSide: Ring['circlingSide'] | undefined;
  readonly vertices: readonly Vertex[];
}

/**
 * `childId` の系列で、形（輪ごとの種類・親の輪・頂点の番号と座標）が前の錨と変わる年。
 * 最初の錨は含めない（存在する年の境目として扱う）。輪の区切りも比べる。平らに並べると、
 * 2 つの三角形が 1 つの六角形になる変化を見落とす。形が無いか頂点が欠けた錨は、変わった年に
 * 数える。
 */
function childShapeChangeTimes(root: DomainProject, childId: FeatureId, calendar: Calendar): TimePoint[] {
  const history = root.histories.find((h) => h.featureId === childId);
  if (history === undefined) return [];
  const signatureOf = (entry: AnchorEntry): readonly RingSignature[] | undefined => {
    const own = entry.anchor.snapshot.features.find((f) => f.id === childId);
    if (own === undefined || own.kind !== FEATURE_KIND.Leaf) return undefined;
    const out: RingSignature[] = [];
    for (const ring of own.shape.rings) {
      const vertices: Vertex[] = [];
      for (const id of ring.vertexIds) {
        const body = getVertex(entry.anchor.snapshot.vertices, id);
        if (body === undefined) return undefined;
        vertices.push(body);
      }
      out.push({
        kind: ring.kind,
        parentRingId: ring.parentRingId === undefined ? undefined : String(ring.parentRingId),
        circlingSide: ring.circlingSide,
        vertices,
      });
    }
    return out;
  };
  const sameRing = (a: RingSignature, b: RingSignature): boolean =>
    a.kind === b.kind &&
    a.parentRingId === b.parentRingId &&
    a.circlingSide === b.circlingSide &&
    a.vertices.length === b.vertices.length &&
    a.vertices.every((v, i) => v.id === b.vertices[i]!.id && quantizedEqual(v.coordinate, b.vertices[i]!.coordinate));
  const sameShape = (a: readonly RingSignature[] | undefined, b: readonly RingSignature[] | undefined): boolean =>
    a !== undefined && b !== undefined && a.length === b.length && a.every((ring, i) => sameRing(ring, b[i]!));
  const entries = [...history.series.entries].sort((a, b) => compare(a.start, b.start, calendar));
  const out: TimePoint[] = [];
  let previous = entries.length > 0 ? signatureOf(entries[0]!) : undefined;
  for (const entry of entries.slice(1)) {
    const here = signatureOf(entry);
    if (!sameShape(previous, here)) out.push(entry.start);
    previous = here;
  }
  return out;
}

/** 直轄領の錨 1 つを新しい面で削った結果。 */
type CarveOutcome =
  /** 触らない: 新しい面が居ない・重ならない・形が解けない・削れない。 */
  | { readonly kind: 'untouched' }
  /** 覆い尽くされた: この区間から直轄領を無くす。 */
  | { readonly kind: 'covered' }
  | {
      readonly kind: 'carved';
      readonly shape: Shape;
      /** 削った形が引く頂点の体（使い回したものも、新しく採番したものも）。 */
      readonly vertices: readonly Vertex[];
      /** そのうち、この削りで新しく採番した頂点。 */
      readonly minted: readonly Vertex[];
    };

/** 直轄領 1 つを削る間、変わらない入力。 */
interface CarveContext {
  readonly root: DomainProject;
  readonly parentId: FeatureId;
  readonly childId: FeatureId;
  readonly ddId: FeatureId;
  /** 新しい面の居る区間。 */
  readonly presence: readonly TimeInterval[];
  readonly calendar: Calendar;
}

/**
 * 直轄領の錨 `entry` を、その年の新しい面で削る。`mintedEarlier` は、前の錨の削りで採番した
 * 頂点。照合の最後に置き、消えた点を辺へ戻す候補には入れない。`otherYears` は、直轄領がほかの
 * 年に持つ輪（前の錨を削った結果も含む）。
 */
function carveEntry(
  context: CarveContext,
  entry: AnchorEntry,
  ports: DirectDomainIdPorts,
  mintedEarlier: readonly Vertex[],
  otherYears: readonly RingsAt[],
): CarveOutcome {
  const { root, parentId, childId, ddId, presence, calendar } = context;
  if (!inside(entry.start, presence, calendar)) return { kind: 'untouched' };
  const dd = entry.anchor.snapshot.features.find((f) => f.id === ddId);
  if (dd === undefined || dd.kind !== FEATURE_KIND.Leaf || dd.parentId !== parentId) return { kind: 'untouched' };
  const state = effectiveStateAt(root, entry.start, calendar);
  const child = state.features.find((f) => f.id === childId);
  if (child === undefined || child.kind !== FEATURE_KIND.Leaf) return { kind: 'untouched' };
  // 直轄領の頂点は、この錨の自分の頂点を正とする（保存されるのはこちら）。
  const own = entry.anchor.snapshot.vertices;
  const ddStore = createVertexStore([...state.store.byId.values(), ...own.byId.values()]);
  // 直轄領の頂点を先に、新しい面の頂点を後に並べる。新しくできる境の角は、新しい面の角と同じ
  // 番号になり、後で一緒に動く（`buildDirectDomainForLeaf` と同じ）。
  const ddVertices: Vertex[] = [
    ...referencedVertexBodies(dd, ddStore),
    ...referencedVertexBodies(child, state.store),
  ];
  const reuse = [...ddVertices, ...mintedEarlier];
  // この錨の輪が先。削りで新しくできた輪は、ほかの年の同じ輪の id を使う。
  const prior = ringsInOrder(priorRingsOf(dd.shape, ddStore.byId), ownRingsAround(otherYears, entry.start, calendar));
  const ddLand = landOfShape(dd.shape, ddStore);
  const childLand = landOfShape(child.shape, state.store);
  if (ddLand === undefined || childLand === undefined) return { kind: 'untouched' };
  if (!landsShareLand(ddLand, childLand)) return { kind: 'untouched' }; // 重ならない → この錨は触らない。
  const cut = subtractLand(ddLand, childLand, ddVertices.map((v) => v.coordinate));
  // 削れなければ、この錨を変えない。重なりは残り、確定の重なりの検出がパネルに出す。
  if (cut.kind === 'rejected') return { kind: 'untouched' };
  if (cut.kind === 'empty') return { kind: 'covered' };
  const built = buildLandShape(cut.land, ports, reuse, prior, endsOf(dd.shape, ddStore.byId));
  if (built === undefined || !shapeKeepsLand(built, cut.land)) return { kind: 'untouched' };
  const known = new Set(reuse.map((v) => v.id));
  return {
    kind: 'carved',
    shape: built.shape,
    vertices: built.vertices,
    minted: built.vertices.filter((v) => !known.has(v.id)),
  };
}

/**
 * 新しい面の形が変わる年 `shapeTimes` のうち、直轄領の系列 `original` を分ける必要がある年。
 * その年に削った直轄領の座標か頂点の番号が、1 つ古い区間の結果と違う年を選ぶ。
 *
 * 直轄領に掛からない角だけが動く年では分けない。分けると、中身の同じ錨が増える。比べ方は、
 * 直轄領を作るときと同じ `builtDirectDomainShapeKey`。
 *
 * 試しに全部の年で分けて削り、結果が同じ年を落とす。直轄領の錨がもともと始まる年と
 * `presenceBoundaries` は、必ず境目になるので、ここでは決めない。
 */
function shapeTimesThatChangeCarve(
  context: CarveContext,
  original: FeatureHistory,
  presenceBoundaries: readonly TimePoint[],
  shapeTimes: readonly TimePoint[],
): TimePoint[] {
  if (shapeTimes.length === 0) return [];
  const { root, calendar } = context;
  const sameTime = (a: TimePoint, b: TimePoint): boolean => compare(a, b, calendar) === 0;
  const trial = splitHistoryAt(original, [...presenceBoundaries, ...shapeTimes], calendar).series.entries;
  // 仮の採番も、記録の番号と重ならないようにする。重なると、照合とキーが壊れる。仮の番号はキーに
  // 入れない。
  const mint = deterministicMint(root);
  const ports: DirectDomainIdPorts = {
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };
  const keyOf = (entry: AnchorEntry): string => {
    const outcome = carveEntry(context, entry, ports, [], []);
    if (outcome.kind !== 'carved') return outcome.kind;
    return builtDirectDomainShapeKey(outcome.shape, outcome.vertices, new Set(outcome.minted.map((v) => v.id)));
  };
  const out: TimePoint[] = [];
  for (const t of shapeTimes) {
    if (presenceBoundaries.some((b) => sameTime(b, t))) continue;
    if (original.series.entries.some((e) => sameTime(e.start, t))) continue;
    const i = trial.findIndex((e) => sameTime(e.start, t));
    // 直轄領の錨が効いていない年は、試しでも割れていない（境目にしても何も起きない）。
    if (i <= 0) continue;
    if (keyOf(trial[i - 1]!) !== keyOf(trial[i]!)) out.push(t);
  }
  return out;
}

/**
 * 手順 2。`parentId` の直轄領から、`childId` が存在する全部の年で `childId` を削る。
 * 錨を分ける年は、新しい面が存在する年の境目と、削った結果が変わる
 * 年（{@link shapeTimesThatChangeCarve}）。削れない錨は変えない。`minted` は、削りで採番した
 * 頂点。
 */
function carveDirectDomains(
  root: DomainProject,
  parentId: FeatureId,
  childId: FeatureId,
  calendar: Calendar,
): { readonly root: DomainProject; readonly minted: readonly Vertex[] } {
  const presence = featurePresence(root.histories, childId, calendar);
  if (presence.length === 0) return { root, minted: [] };
  const presenceBoundaries: TimePoint[] = [];
  for (const iv of presence) {
    presenceBoundaries.push(iv.start);
    if (iv.end !== null) presenceBoundaries.push(iv.end);
  }
  // 新しい面が、より新しい年に動く頂点へ吸着していると、その年から形が変わる。
  // その年でも分けないと、動いて広がった部分が直轄領と重なる。
  const shapeTimes = childShapeChangeTimes(root, childId, calendar);
  const isOwnDirectDomain = (h: FeatureHistory): boolean =>
    h.series.entries.some((e) =>
      e.anchor.snapshot.features.some(
        (f) => f.id === h.featureId && isDirectDomainLeaf(f) && f.parentId === parentId,
      ),
    );
  if (!root.histories.some(isOwnDirectDomain)) return { root, minted: [] };

  const mint = deterministicMint(root);
  const ports: DirectDomainIdPorts = {
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };
  let changed = false;
  const histories: FeatureHistory[] = [];
  /**
   * 直轄領ごとの、削りで採番した頂点と、削った結果どこからも参照されなくなった頂点。どちらも、
   * 新しい面の辺の途中に乗るものは、後で新しい面にも足す（`shareDirectDomainCrossings`）。
   */
  const mintedOf = new Map<FeatureId, readonly Vertex[]>();
  const releasedOf = new Map<FeatureId, Map<VertexId, Vertex>>();
  for (const original of root.histories) {
    if (!isOwnDirectDomain(original)) {
      histories.push(original);
      continue;
    }
    const ddId = original.featureId;
    const context: CarveContext = { root, parentId, childId, ddId, presence, calendar };
    // 新しい面が存在する区間の外の年は変えない。
    const split = splitHistoryAt(
      original,
      [...presenceBoundaries, ...shapeTimesThatChangeCarve(context, original, presenceBoundaries, shapeTimes)],
      calendar,
    );
    const entries = [...split.series.entries];
    const cuts: TimeInterval[] = [];
    // 分けただけでは変更とみなさない。新しい面が直轄領に重ならないとき、中身の同じ錨が増える。
    // 削るか消した錨があるときだけ、分けた系列を使う。
    let touched = false;
    // 前の錨の削りで採番した頂点。より新しい錨でも同じ座標に交点ができるなら、同じ番号を使う。
    // 錨ごとに採番すると、頂点を共有した下位領域が、より新しい年の直轄領と切れる。
    const mintedEarlier: Vertex[] = [];
    const ownRings: RingsAt[] = [...ownRingsOf(entries, ddId)];
    entries.forEach((entry, i) => {
      const outcome = carveEntry(context, entry, ports, mintedEarlier, ownRings);
      if (outcome.kind === 'untouched') return;
      touched = true;
      if (outcome.kind === 'covered') {
        // 覆い尽くされた: この錨の区間から直轄領を無くす。
        cuts.push({ start: entry.start, end: effectiveEnd(entries, i, calendar) });
        return;
      }
      mintedEarlier.push(...outcome.minted);
      ownRings.push(ringsAt(entry.start, outcome.shape, createVertexStore([...outcome.vertices]).byId));
      const snapshot = entry.anchor.snapshot;
      const kept = new Set(outcome.shape.rings.flatMap((ring) => ring.vertexIds));
      const released = releasedOf.get(ddId) ?? new Map<VertexId, Vertex>();
      for (const f of snapshot.features) {
        if (f.id !== ddId || f.kind !== FEATURE_KIND.Leaf) continue;
        for (const ring of f.shape.rings) {
          for (const id of ring.vertexIds) {
            if (kept.has(id) || released.has(id)) continue;
            const body = getVertex(snapshot.vertices, id);
            if (body !== undefined) released.set(id, body);
          }
        }
      }
      releasedOf.set(ddId, released);
      const features = snapshot.features.map((f) =>
        f.id === ddId && f.kind === FEATURE_KIND.Leaf
          ? createLeafFeature(f.id, f.attributes, f.color, outcome.shape, commonOptionalOf(f))
          : f,
      );
      const vertices = pruneVertexStore(
        createVertexStore([...snapshot.vertices.byId.values(), ...outcome.vertices]),
        features,
      );
      entries[i] = {
        anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, vertices)),
        start: entry.start,
        end: entry.end,
      };
    });
    if (!touched) {
      histories.push(original);
      continue;
    }
    changed = true;
    const series = cutOwnedSeries({ entries }, ddId, cuts, calendar);
    // すべての年で覆い尽くされたら、直轄領の系列ごと削除する（空の錨だけでは系列を持てない）。
    if (series !== undefined) histories.push({ featureId: ddId, series });
    mintedOf.set(ddId, mintedEarlier);
  }
  const domains = root.histories.filter(isOwnDirectDomain).map((h) => h.featureId);
  // 直轄領を削らず、上位領域の外から境に接するだけの面とも、境の角を共有する。
  const shareCorners = (from: DomainProject): DomainProject =>
    domains.reduce((project, ddId) => shareCornersOnBorder(project, ddId, childId, calendar), from);
  if (!changed) return { root: shareCorners(root), minted: [] };
  // 削りで採番した頂点を、新しい面の辺にも足す（`materializeDirectDomainOverTime` と同じ）。
  // 直轄領が参照しなくなった頂点のうち、兄弟の下位領域がまだ参照していて、新しい面の辺の途中に
  // 乗るものも足す。
  let carved: DomainProject = { ...root, histories };
  for (const [ddId, minted] of mintedOf) {
    carved = shareDirectDomainCrossings(carved, ddId, new Set(minted.map((v) => v.id)), calendar, {
      vertices: [...(releasedOf.get(ddId)?.values() ?? [])],
      into: childId,
    });
  }
  return { root: shareCorners(carved), minted: [...mintedOf.values()].flat() };
}

/**
 * `parentId` が、どこかの年で、形を持ったまま下位領域を持つ末端地物のまま残っているか。確定した後に
 * 「整えられなかった」と表示するかを決める（`ui/add-settle-note.ts`）。描いた年だけを見ると、より
 * 新しい年に末端地物へ戻る錨を見落とす。調べる年は、親の錨が始まる年と、親を上位領域にする地物の
 * 錨が始まる年。
 */
export function parentLeftLeafWithChildren(root: DomainProject, parentId: FeatureId, calendar: Calendar): boolean {
  return leafWithChildrenTimes(root, parentId, calendar).length > 0;
}

/**
 * {@link leafWithChildrenTimes} の結果。記録は書き換えずに新しい配列で置き換わるので、
 * 配列をキーにできる。
 */
const leafYearsByHistories = new WeakMap<
  readonly FeatureHistory[],
  { readonly calendar: Calendar; readonly byParent: Map<FeatureId, readonly TimePoint[]> }
>();

/**
 * {@link parentLeftLeafWithChildren} が真になる年（古い順）。整え直すか・断るか・通知するかを
 * 同じ記録で決めるので、結果を取っておく。
 */
function leafWithChildrenTimes(root: DomainProject, parentId: FeatureId, calendar: Calendar): readonly TimePoint[] {
  let known = leafYearsByHistories.get(root.histories);
  if (known === undefined || known.calendar !== calendar) {
    known = { calendar, byParent: new Map() };
    leafYearsByHistories.set(root.histories, known);
  }
  let years = known.byParent.get(parentId);
  if (years === undefined) {
    years = findLeafWithChildrenTimes(root, parentId, calendar);
    known.byParent.set(parentId, years);
  }
  return years;
}

function findLeafWithChildrenTimes(root: DomainProject, parentId: FeatureId, calendar: Calendar): readonly TimePoint[] {
  const times: TimePoint[] = [];
  for (const h of root.histories) {
    for (const e of h.series.entries) {
      const fs = e.anchor.snapshot.features;
      const here = fs.find((f) => f.id === parentId);
      if ((here !== undefined && here.kind === FEATURE_KIND.Leaf) || fs.some((f) => f.parentId === parentId)) {
        times.push(e.start);
      }
    }
  }
  return times
    .sort((a, b) => compare(a, b, calendar))
    .filter((t, i, sorted) => i === 0 || compare(sorted[i - 1]!, t, calendar) !== 0)
    .filter((t) => isLeafWithChildrenAt(root, parentId, t, calendar));
}

/** 地物 `parentId` が、`t` の年の記録で、形を持ったまま下位領域を持つ末端か。 */
function isLeafWithChildrenAt(root: DomainProject, parentId: FeatureId, t: TimePoint, calendar: Calendar): boolean {
  // 開くときの形の検査と同じく、末端地物を指したままの直轄領の記録も失敗の証拠になる。
  const state = effectiveStateAt(root, t, calendar);
  const parent = state.features.find((f) => f.id === parentId);
  return (
    parent !== undefined &&
    parent.kind === FEATURE_KIND.Leaf &&
    state.features.some((f) => f.id !== parentId && f.parentId === parentId)
  );
}

/**
 * 面 `childId` を足した記録 `after` に、上位領域が形を持ったまま下位領域を持つ年が
 * 新しくできていたら、例外にして確定を止める。開くときの整合性チェックが不整合とする形になるため
 * （要件定義書の原則 10）。
 *
 * `before` でもうその形だった年では断らない。新しい面が重なりの解決で存在しなくなる
 * 年もあるので、解決した後の記録で調べる。
 */
export function refuseUnsettledParent(
  before: DomainProject,
  after: DomainProject,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  placed: readonly Vertex[],
): void {
  const parents = new Set<FeatureId>();
  for (const entry of after.histories.find((h) => h.featureId === childId)?.series.entries ?? []) {
    for (const f of entry.anchor.snapshot.features) {
      if (f.id === childId && f.kind === FEATURE_KIND.Leaf && f.parentId !== undefined) parents.add(f.parentId);
    }
  }
  for (const parentId of parents) {
    const year = leafWithChildrenTimes(after, parentId, calendar).find(
      (t) => !isLeafWithChildrenAt(before, parentId, t, calendar),
    );
    if (year === undefined) continue;
    const tried = tryMaterializeDirectDomainOverTime(after, parentId, calendar, { notBefore: year });
    const failure = tried.kind === 'failed' ? tried.failure : undefined;
    // 作り替えは、全部の年で行うか、行わないかのどちらか。整っていない最初の年でなく、
    // 計算できなかった年を示す。
    const failedAt = failure?.at ?? year;
    const parent = failure?.leaf ?? featureRecordAtIn(after.histories, parentId, year, calendar);
    throw new AffiliationDirectDomainError(
      parentId,
      parent === undefined ? idToString(parentId) : featureDisplayName(parent),
      failedAt,
      failure?.stage ?? 'resolve',
      failure?.contact,
      MSG_ADD_OPERATION_NAME,
      compare(failedAt, at, calendar) === 0,
    );
  }
  refuseParentExpansion(before, after, childId, at, calendar, placed);
}

/** 輪をたどった経度の幅が 1 周に届き、東の端と西の端が同じ経線に並ぶか。 */
function reachesBothEnds(ring: Ring, byId: ReadonlyMap<VertexId, Vertex>): boolean {
  const cells = unwrapRingClosed(ring.vertexIds.flatMap((id) => byId.get(id)?.coordinate ?? [])).map((c) => toCell(c.lon));
  return Math.max(...cells) - Math.min(...cells) >= toCell(LONGITUDE_PERIOD);
}

/**
 * 東西の端の両方に届く上位領域と、世界を一周する直轄領を持つ上位領域で、内側か境に頂点を置いて
 * 土地を分ける追加では、描いた年の土地を広げない。交点が入る前の頂点で決め、土地はほかの
 * 下位領域も含めて比べる。
 */
function refuseParentExpansion(
  before: DomainProject,
  after: DomainProject,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  placed: readonly Vertex[],
): void {
  const child = featureRecordAtIn(after.histories, childId, at, calendar);
  if (child?.kind !== FEATURE_KIND.Leaf || child.parentId === undefined) return;
  const parentId = child.parentId;
  const { features, store } = effectiveStateAt(before, at, calendar);
  const parent = features.find((f) => f.id === parentId);
  if (!parent || !features.some((f) => f.kind === FEATURE_KIND.Leaf &&
    (f.id === parentId || (f.parentId === parentId && isDirectDomainLeaf(f))) &&
    f.shape.rings.some((ring) => ring.circlingSide !== undefined || reachesBothEnds(ring, store.byId)))) return;
  const original = leafWorldAreas(buildForest(features), store, [parentId])?.flat();
  if (original && placed.some((v) => locateInWorldArea(v.coordinate, original) === POINT_LOCATION.Outside)) return;
  const settled = effectiveStateAt(after, at, calendar);
  const drawn = resolveWorldArea(child.shape, settled.store);
  if (original && drawn && worldOverlapDeg2(original, drawn) === 0) return;
  const current = leafWorldAreas(buildForest(settled.features), settled.store, [parentId])?.flat();
  if (original && current && worldLandWithinRoundingOf(current, original)) return;
  throw new AffiliationDirectDomainError(parentId, featureDisplayName(parent), at, 'area-mismatch', undefined, MSG_ADD_OPERATION_NAME, true);
}

/**
 * 面 `childId` を足した後の後始末（ファイルの先頭の手順 1〜3）。`at` は足した年。点・線と、
 * 上位領域の無い面では何もしない。
 */
export function settleParentAfterAdd(
  root: DomainProject,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DomainProject {
  const child = featureRecordAtIn(root.histories, childId, at, calendar);
  if (child === undefined || child.kind !== FEATURE_KIND.Leaf) return root;
  let parentId = child.parentId;
  if (parentId === undefined) return root;
  const stay = dissolvedStayAt(root.histories, parentId, at, calendar);
  if (stay !== undefined) return settleInsideDissolved(root, childId, parentId, at, stay.stopsAt, calendar);
  let parent = featureRecordAtIn(root.histories, parentId, at, calendar);
  if (parent === undefined) return root;

  let current = root;
  // 手順 1。
  if (isDirectDomainLeaf(parent) && parent.parentId !== undefined) {
    const to = parent.parentId;
    current = reparentOwnRecords(current, childId, parentId, to);
    parentId = to;
    parent = featureRecordAtIn(current.histories, parentId, at, calendar);
    if (parent === undefined) return current;
  }
  if (parent.kind !== FEATURE_KIND.Leaf && parent.kind !== FEATURE_KIND.Aggregate) return current;
  return carveAndMaterialize(current, childId, parentId, at, calendar);
}

/**
 * 重なりを解決した後の記録で、面 `childId` の上位領域が末端地物のまま残る年があれば、
 * もう一度後始末をする。無ければ `root` をそのまま返す。
 */
export function settleParentAfterResolution(
  root: DomainProject,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DomainProject {
  const parentId = featureRecordAtIn(root.histories, childId, at, calendar)?.parentId;
  return parentId === undefined || !parentLeftLeafWithChildren(root, parentId, calendar)
    ? root
    : settleParentAfterAdd(root, childId, at, calendar);
}

/**
 * 解散の年の直轄領 `ownerId` の中に描いた面の後始末。その年の `ownerId` は最上位の地物なので、
 * 普通の面の中に描いたときと同じく、集約地物と直轄領に作り替える。`ownerId` が直轄領に戻る年
 * `stopsAt` からは、新しい面をその上位領域の下位領域にして、`ownerId` から削る。
 */
function settleInsideDissolved(
  root: DomainProject,
  childId: FeatureId,
  ownerId: FeatureId,
  at: TimePoint,
  stopsAt: TimePoint | null,
  calendar: Calendar,
): DomainProject {
  let histories = releaseDissolvedAt(root.histories, [ownerId], at, calendar);
  const back = stopsAt === null ? undefined : featureRecordAtIn(histories, ownerId, stopsAt, calendar)?.parentId;
  if (stopsAt !== null && back !== undefined) {
    histories = repointParentWithin(histories, [childId], ownerId, back, [{ start: stopsAt, end: null }], calendar);
  }
  const settled = carveAndMaterialize({ ...root, histories }, childId, ownerId, at, calendar);
  return back === undefined ? settled : carveAndMaterialize(settled, childId, back, at, calendar);
}

/** {@link settleParentAfterAdd} の手順 2・3。 */
function carveAndMaterialize(
  root: DomainProject,
  childId: FeatureId,
  parentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DomainProject {
  // 手順 2。全部覆われた年の直轄領の記録は、ここで無くなる。手順 3 でその改名を追跡でき、番号も使い
  // 回さないように、削る前の系列と番号を保持しておく。
  const historiesBefore = root.histories;
  const idsBefore = collectRawIds(root);
  const carved = carveDirectDomains(root, parentId, childId, calendar);
  // 手順 3。上位領域が存在しない年も、所属は上位領域のまま書く。錨は増やさない。
  const settled = materializeDirectDomainOverTime(carved.root, parentId, calendar, {
    reuseExistingDirectDomain: true,
    avoidIds: idsBefore,
    historiesBefore,
    crossingsBefore: carved.minted,
  });
  return shareJoinedEnds(root, settled, new Set([parentId]), at, calendar, MSG_ADD_OPERATION_NAME);
}
