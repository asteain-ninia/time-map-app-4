// 面や線の形を壊す編集を、確定の前に断る検査。
//
// 壊れ方は、穴と飛び地の関係（はみ出す・交わる・重なる）と、輪そのものの形（自己交差・長さ
// 0 の辺・面積の無い輪など）の 2 つ。ドラッグ中の制限だけでは防げない。
//
// この編集で新しくできた違反だけを断る。前から壊れていた形まで断ると、名前の変更も
// 保存できなくなる。違反は 1 件ずつ、編集の前の同じ年の同じ面と比べる。「前に違反があったか」だけで
// 見ると、別の新しい破損を見逃す。
//
// 「親の外へ出る」違反は、はみ出すものと完全に外のものを同じ組として読み、外へ出ていた穴を戻す
// 途中は断らない。はみ出す → 完全に外 は悪化なので断る。
//
// 断りの文には、どの面のどの年の形が壊れるかを入れる。頂点を共有する隣の面や、画面に出ていないより
// 新しい年の形のことがあるため。名前と年は、違反を見つけた時点の形から作っておく。

import { resolveAt, type AnchorEntry } from '../domain/anchor-series';
import type { RejectedResult } from '../domain/consistency/index';
import type { WorldCoordinate } from '../domain/coordinate';
import { sameRecordedShape } from '../domain/shape-record';
import { unalignedPoleRings } from '../domain/editing/align-pole-corners';
import { POLE_CORNER_PROBLEM } from '../domain/world-ring/pole-corner';
import { changedAnchorEntries } from '../domain/editing/changed-anchor-entries';
import { sameOutline } from '../domain/editing/rewrite-breaks';
import { vertexIdLists } from '../domain/editing/shape-neutral-vertex';
import { FEATURE_KIND, type Feature, type LeafFeature, type LineFeature } from '../domain/feature';
import { hasLongEdge, introducedLongEdgeStartIndexes, keepsLongitudeFrame, type IntroducedLongEdgeHints, type VertexRun } from '../domain/geo/long-edge';
import { LONGITUDE_PERIOD, samePointAcrossSeam, unwrapRing, unwrapRingClosed } from '../domain/geo/seam';
import { quantizeScalar } from '../domain/geometry/quantize';
import { grownFlaw, NO_FLAWS, RING_FLAW_DETAIL, ringCoordinates, ringFlaws, type RingFlaws } from '../domain/geometry/ring-flaws';
import { stringTupleKey, type FeatureId, type RingId, type VertexId } from '../domain/ids';
import { existingSliceAt, sliceVertexStore } from '../domain/hierarchy/existence';
import { displayedAs } from '../domain/hierarchy/sole-direct-domain';
import type { DomainProject, FeatureHistory } from '../domain/persistence/index';
import { isZeroLengthVertexEdge } from '../domain/shared-vertex';
import { RING_KIND, type Ring, type Shape } from '../domain/ring';
import { validateCandidate } from '../domain/ring-edit/index';
import { RING_VIOLATION, type RingViolation } from '../domain/ring-hierarchy';
import { getCalendar, type Calendar } from '../domain/time/calendar';
import type { TimePoint } from '../domain/time/time-point';
import { getVertex, type VertexStore } from '../domain/vertex';
import { circlingRingFlaws } from '../domain/world-ring/recorded-shape';

import { createdAtOf, participantDisplayName } from './conflict/participant-name';
import { existingFeatureByIdAt, existingFeaturesAt, existingRootSliceAt, verticesAt } from './live-lookup';
import { ANCHOR_EDIT_STRINGS } from './property/anchor-edit-strings';
import { SIDEBAR_CONTENT_STRINGS } from './shell/strings';
import { formatTimePoint } from './timeline/time-display';
import { CONSISTENCY_BINDING_TEXT, RING_BREAK_PHRASE_TEXT, RING_HIERARCHY_GATE_STRINGS } from './strings';
import { isVertexDivergence } from './vertex-divergence-gate';

/** 違反の印（確定の手続きの `detail` に入る。画面の文を選ぶのに使う）。 */
export const RING_HIERARCHY_GATE_KIND = 'ring-hierarchy' as const;

/** 壊れ方の分類。断りの文を選ぶのに使う。 */
export const RING_BREAK = {
  /** 穴と穴が交わる・重なる。 */
  HolesCross: 'holes-cross',
  /** 飛び地と飛び地が交わる・重なる（外周どうし・穴の中の飛び地どうし）。 */
  EnclavesCross: 'enclaves-cross',
  /** 穴が外周からはみ出す（外周と交わる・外周の外へ出る）。 */
  HoleLeavesOuter: 'hole-leaves-outer',
  /** 穴の中の飛び地が穴からはみ出す。 */
  EnclaveLeavesHole: 'enclave-leaves-hole',
  /** それ以外（環の親子の組み方が崩れる）。 */
  Other: 'other',
  /** 1 本の輪が自分自身と交わる（FR-32）。 */
  SelfCross: RING_FLAW_DETAIL.SelfCross,
  Reversed: 'reversed-ring',
  /** 1 本の輪に長さ 0 の辺ができる（FR-32）。 */
  ZeroLengthEdge: RING_FLAW_DETAIL.ZeroLengthEdge,
  /** 1 本の輪の頂点が全部一直線に並んで、面積が無くなる。 */
  NoArea: RING_FLAW_DETAIL.NoArea,
  LineZeroLengthEdge: 'line-zero-length-edge',
  /** 経度の差が 180 度以上の辺ができる（保存や表示で反対回りの辺になる）。 */
  LongEdge: 'long-edge',
  /** 1 本の輪が同じ頂点を 2 回参照する。 */
  VertexRevisit: 'vertex-revisit',
  /** 世界を一周すると記録された輪が、点をつないでも一周しない。 */
  NotCircling: 'not-circling',
  /** 世界を一周する輪を持つ面との重なりを計算できない（`world-circling-gate.ts`）。 */
  CirclingOverlap: 'circling-overlap',
  /** 世界を一周する輪を持つ面が関わり、直轄領を計算できない（`world-circling-gate.ts`）。 */
  CirclingDirectDomain: 'circling-direct-domain',
  /** 北極の点と南極の点が隣り合い、極へ向かう経線が決まらない（`world-ring/pole-corner.ts`）。 */
  PolesAdjacent: 'poles-adjacent',
  /** 極の点だけを動かすか削除して、そろえると編集の前と同じ記録になる。 */
  PoleUnchanged: 'pole-unchanged',
} as const;
export type RingBreak = (typeof RING_BREAK)[keyof typeof RING_BREAK];

/** 断った編集の種類（文の動詞を選ぶ）。印が無ければ「動かした」。 */
export const EDIT_OPERATION = {
  DeleteVertex: 'delete-vertex',
  /** 追加や分割で新しい形を作る確定。吸着した頂点が、より新しい年に吸着先と動いて壊れる形を断る。 */
  Create: 'create',
  ResolveInterval: 'resolve-interval',
  /** 所属変更の確定（形は描かない。直轄領を組み立てた結果が壊れる形を断る）。 */
  Affiliation: 'affiliation',
} as const;
export type EditOperation = (typeof EDIT_OPERATION)[keyof typeof EDIT_OPERATION];

/** この編集で新しく壊れた面 1 つぶんの違反。 */
export interface RingHierarchyGateViolation {
  readonly kind: typeof RING_HIERARCHY_GATE_KIND;
  readonly featureId: FeatureId;
  readonly at: TimePoint;
  /**
   * この編集で新しくできた違反だけ。輪そのものの形の違反
   * （{@link ringShapeViolationsIntroduced}）では空。
   */
  readonly violations: readonly RingViolation[];
  /** 1 件目の違反の壊れ方（文の言い方）。 */
  readonly breaks: RingBreak;
  /** 壊れる面の呼び名（名前が空なら「名前のない地物（1200年に作成）」）。 */
  readonly featureName: string;
  /** 壊れる年の書き方（「1500年」）。 */
  readonly atLabel: string;
  /** 断った編集の種類（{@link tagRejectionOperation} が付ける）。 */
  readonly operation?: EditOperation;
  /** 削除の経路で、消そうとした頂点の数。 */
  readonly vertexCount?: number;
}

/** 壊れ方ごとの言い方（「〜形になるためです」「〜ので」の〜の部分）。 */
const BREAK_PHRASE: Readonly<Record<RingBreak, string>> = {
  [RING_BREAK.HolesCross]: RING_BREAK_PHRASE_TEXT.holesCross,
  [RING_BREAK.EnclavesCross]: RING_BREAK_PHRASE_TEXT.enclavesCross,
  [RING_BREAK.HoleLeavesOuter]: RING_BREAK_PHRASE_TEXT.holeLeavesOuter,
  [RING_BREAK.EnclaveLeavesHole]: RING_BREAK_PHRASE_TEXT.enclaveLeavesHole,
  [RING_BREAK.Other]: RING_BREAK_PHRASE_TEXT.other,
  [RING_BREAK.SelfCross]: RING_BREAK_PHRASE_TEXT.selfCross,
  [RING_BREAK.Reversed]: RING_BREAK_PHRASE_TEXT.reversed,
  [RING_BREAK.ZeroLengthEdge]: RING_BREAK_PHRASE_TEXT.zeroLengthEdge,
  [RING_BREAK.NoArea]: RING_BREAK_PHRASE_TEXT.noArea,
  [RING_BREAK.LineZeroLengthEdge]: RING_BREAK_PHRASE_TEXT.lineZeroLengthEdge,
  [RING_BREAK.LongEdge]: RING_BREAK_PHRASE_TEXT.longEdge,
  [RING_BREAK.VertexRevisit]: RING_BREAK_PHRASE_TEXT.vertexRevisit,
  [RING_BREAK.NotCircling]: RING_BREAK_PHRASE_TEXT.notCircling,
  [RING_BREAK.CirclingOverlap]: RING_BREAK_PHRASE_TEXT.circlingOverlap,
  [RING_BREAK.CirclingDirectDomain]: RING_BREAK_PHRASE_TEXT.circlingDirectDomain,
  [RING_BREAK.PolesAdjacent]: RING_BREAK_PHRASE_TEXT.polesAdjacent,
  [RING_BREAK.PoleUnchanged]: RING_BREAK_PHRASE_TEXT.poleUnchanged,
};

function isLeaf(feature: { readonly kind: string }): feature is LeafFeature {
  return feature.kind === FEATURE_KIND.Leaf;
}

/**
 * 輪が 1 つだけの面には、輪どうしの関係が無い。実データの大半がこれなので、確定のたびに頂点を
 * 集めずに済む。
 */
function hasRingRelations(feature: LeafFeature): boolean {
  return feature.shape.rings.length >= 2;
}

/** 新しく壊れた面 1 つ分の違反を作る。 */
export function gateViolation(
  named: Feature, at: TimePoint, violations: readonly RingViolation[], breaks: RingBreak,
  histories: readonly FeatureHistory[], calendar: Calendar,
): RingHierarchyGateViolation {
  const shown = displayedAs(existingSliceAt(histories, at, calendar).features, named);
  return {
    kind: RING_HIERARCHY_GATE_KIND,
    featureId: named.id,
    at,
    violations,
    breaks,
    featureName: participantDisplayName(shown, createdAtOf(histories, shown.id, calendar)),
    atLabel: formatTimePoint(at),
  };
}

/**
 * `before` から `after` で、穴と飛び地の関係が新しく壊れた面を返す。空なら通す。
 *
 * 調べるのは、変わった歴史の錨（{@link changedAnchorEntries}）に載る、輪が 2 つ以上の面だけ。
 * 壊れていたら、編集の前の同じ年の同じ面も調べ、前に無かった違反があれば返す。
 *
 * `splitPieces` は分割でできた片。それ以外の隣の面では、辺が細かく分かれて同じ違反の種類が
 * 替わっただけなら返さない。
 */
export function ringHierarchyViolationsIntroduced(
  before: DomainProject,
  after: DomainProject,
  splitPieces?: ReadonlySet<FeatureId>,
): RingHierarchyGateViolation[] {
  const out: RingHierarchyGateViolation[] = [];
  for (const { entry } of changedAnchorEntries(before, after)) {
    const candidates = entry.anchor.snapshot.features.filter(
      (f): f is LeafFeature => isLeaf(f) && hasRingRelations(f),
    );
    if (candidates.length === 0) continue;
    const at = entry.start;
    // 頂点は系列をまたいで共有されるので、その年に有効なすべての地物から取得する。表は、調べる面が
    // 参照する分だけを作る。
    const effective = new Map(existingFeaturesAt(after, at).map((f) => [f.id, f]));
    const checked = candidates.map((candidate) => {
      const live = effective.get(candidate.id);
      return { candidate, leaf: live !== undefined && isLeaf(live) ? live : candidate };
    });
    const store = sliceVertexStore(existingRootSliceAt(after, at), checked.map(({ leaf }) => leaf));
    for (const { candidate, leaf } of checked) {
      const result = validateCandidate(leaf.shape, store);
      if (result.valid) continue;
      const priorLeaf = existingFeatureByIdAt(before, at, candidate.id);
      const priorStore = priorLeaf !== undefined && isLeaf(priorLeaf) ? verticesAt(before, at) : undefined;
      const prior = violationKeysBefore(priorLeaf, priorStore);
      // 分割の隣だけ。元の穴・外周の形を保つ辺の細分なら、同じ違反の分類が変わっただけ。
      let fresh = result.violations.filter((v) => isNewViolation(v, prior));
      if (splitPieces !== undefined && !splitPieces.has(candidate.id) && priorLeaf !== undefined &&
          isLeaf(priorLeaf) && priorStore !== undefined) {
        const samePairReclassified = (v: RingViolation): boolean =>
          v.kind === RING_VIOLATION.HoleNotContained &&
          prior.exact.has(violationKey({ ...v, kind: RING_VIOLATION.HoleCrossesParent }));
        if (fresh.some(samePairReclassified) && sameOutline(priorLeaf, priorStore, leaf, store, 'strictAddition')) {
          fresh = fresh.filter((v) => !samePairReclassified(v));
        }
      }
      if (fresh.length === 0) continue;
      // 暦は違反が出たときだけ引く（違反の無い確定では引かない）。
      out.push(
        gateViolation(leaf, at, fresh, breakOf(fresh[0]!, leaf.shape), after.histories, getCalendar(after.settings.calendarId)),
      );
    }
  }
  return out;
}

function sameCoordinates(a: readonly WorldCoordinate[], b: readonly WorldCoordinate[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.lon !== b[i]!.lon || a[i]!.lat !== b[i]!.lat) return false;
  }
  return true;
}

/**
 * 自己交差・長さ 0 の辺・面積の無い一直線が増えた輪の、傷の種類（無ければ undefined）。
 *
 * 輪の ID ごとの傷の数で比べる。前から交差している輪でも、増えれば断り、
 * 移っただけ・減っただけなら断らない。輪が分かれる・つながる・増える・減るときは、形の変わった
 * 輪の傷の合計で比べる。分かれた輪は片方だけが元の ID を持つので、輪ごとに比べると、
 * 交差がもう片方へ移っただけで断ってしまう。
 *
 * 形の変わらない輪は、座標を比べるだけで測らない。
 */
function introducedRingFlaw(
  leaf: LeafFeature,
  store: VertexStore,
  prior: { readonly leaf: LeafFeature; readonly store: VertexStore } | undefined,
): RingBreak | undefined {
  const priorRings = new Map<RingId, Ring>();
  for (const ring of prior?.leaf.shape.rings ?? []) priorRings.set(ring.id, ring);
  // 一周の輪は、記録どおりに一周しなければ undefined（傷の数では比べられない）。
  const flawsOf = (ring: Ring, coordinates: readonly WorldCoordinate[]): RingFlaws | undefined =>
    ring.circlingSide === undefined ? ringFlaws(coordinates) : circlingRingFlaws(ring, coordinates);
  const flawsOfPrior = (ring: Ring): RingFlaws => {
    if (prior === undefined) return NO_FLAWS;
    const coordinates = ringCoordinates(ring.vertexIds, prior.store);
    return coordinates === undefined ? NO_FLAWS : flawsOf(ring, coordinates) ?? NO_FLAWS;
  };
  const now = new Map<RingId, RingFlaws>();
  let grown: RingBreak | undefined;
  let born = false;
  const here = new Set<RingId>();
  for (const ring of leaf.shape.rings) {
    const coordinates = ringCoordinates(ring.vertexIds, store);
    if (coordinates === undefined) continue;
    here.add(ring.id);
    const priorRing = priorRings.get(ring.id);
    if (priorRing === undefined) born = true;
    const priorCoordinates = prior === undefined || priorRing === undefined ? undefined : ringCoordinates(priorRing.vertexIds, prior.store);
    if (priorCoordinates !== undefined && ring.circlingSide === priorRing?.circlingSide && sameCoordinates(coordinates, priorCoordinates)) {
      priorRings.delete(ring.id);
      continue;
    }
    const flaws = flawsOf(ring, coordinates);
    if (flaws === undefined) {
      // もとから一周していなかった輪は、関係のない編集を断らない。
      const already = priorRing?.circlingSide !== undefined && priorCoordinates !== undefined &&
        flawsOf(priorRing, priorCoordinates) === undefined;
      if (already) continue;
      return RING_BREAK.NotCircling;
    }
    now.set(ring.id, flaws);
    if (flaws.zeroLength === 0 && flaws.collinear === 0 && flaws.crossings === 0) continue;
    grown ??= grownFlaw(flaws, priorRing === undefined ? NO_FLAWS : flawsOfPrior(priorRing));
  }
  if (grown === undefined || (!born && [...priorRings.keys()].every((id) => here.has(id)))) return grown;
  const total = (all: Iterable<RingFlaws>): RingFlaws => {
    const sum = { zeroLength: 0, collinear: 0, crossings: 0 };
    for (const flaws of all) {
      sum.zeroLength += flaws.zeroLength;
      sum.collinear += flaws.collinear;
      sum.crossings += flaws.crossings;
    }
    return sum;
  };
  return grownFlaw(total(now.values()), total([...priorRings.values()].map(flawsOfPrior)));
}

/** 面 `leaf` の輪のうち、1 本の輪が 2 回以上参照している頂点を `into` へ入れる。 */
function collectRevisitedVertexIds(leaf: LeafFeature, into: Set<VertexId>): void {
  for (const ring of leaf.shape.rings) {
    const seen = new Set<VertexId>();
    for (const id of ring.vertexIds) {
      if (seen.has(id)) into.add(id);
      else seen.add(id);
    }
  }
}

/**
 * この確定で、1 本の輪が同じ頂点を 2 回参照する形が新しくできたか。編集の前のその年に、
 * どれかの面で 2 回参照されていた頂点は数えない。
 */
function vertexRevisitIntroduced(leaf: LeafFeature, before: DomainProject, at: TimePoint): boolean {
  const revisited = new Set<VertexId>();
  collectRevisitedVertexIds(leaf, revisited);
  if (revisited.size === 0) return false;
  const already = new Set<VertexId>();
  for (const feature of existingFeaturesAt(before, at)) if (isLeaf(feature)) collectRevisitedVertexIds(feature, already);
  for (const id of revisited) if (!already.has(id)) return true;
  return false;
}

/**
 * 1 本の輪が同じ頂点を 2 回参照する形が、新しくできた面を返す。所属変更の確定が使う。
 *
 * 所属変更では {@link ringShapeViolationsIntroduced} を使わない。直轄領は新しい地物として
 * 生まれるので、元の面に前からあった自己交差が、新しい傷として数えられてしまう。ここは頂点の
 * 番号で比べるので、前からの形は数えない。
 */
export function vertexRevisitViolationsIntroduced(
  before: DomainProject,
  after: DomainProject,
): RingHierarchyGateViolation[] {
  const out: RingHierarchyGateViolation[] = [];
  for (const { entry } of changedAnchorEntries(before, after)) {
    for (const feature of entry.anchor.snapshot.features) {
      if (!isLeaf(feature) || !vertexRevisitIntroduced(feature, before, entry.start)) continue;
      out.push(
        gateViolation(feature, entry.start, [], RING_BREAK.VertexRevisit, after.histories, getCalendar(after.settings.calendarId)),
      );
    }
  }
  return out;
}

/** 編集の前の、その年のその面と、面が引く頂点。編集の前に無かった面は undefined。 */
function priorLeafAt(
  history: FeatureHistory | undefined,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): { readonly leaf: LeafFeature; readonly store: VertexStore } | undefined {
  if (history === undefined) return undefined;
  const resolution = resolveAt(history.series, at, calendar);
  if (resolution.kind !== 'present') return undefined;
  const snapshot = resolution.entry.anchor.snapshot;
  const own = snapshot.features.find((f) => f.id === featureId);
  return own !== undefined && isLeaf(own) ? { leaf: own, store: snapshot.vertices } : undefined;
}

/**
 * 期間を動かした直後の形が、同じ系列に保存されていた面と同じか。輪の構成と頂点の座標を見る。
 * 期間の編集自体で作った形（直轄領を削る・集約地物を末端にするなど）は、比べる元にしない。
 */
function isCarriedShape(
  history: FeatureHistory | undefined,
  trial: { readonly leaf: LeafFeature; readonly store: VertexStore },
): boolean {
  return history?.series.entries.some(({ anchor: { snapshot } }) => {
    const old = snapshot.features.find((f) => f.id === trial.leaf.id);
    return old !== undefined && isLeaf(old) &&
      sameRecordedShape(old, snapshot.vertices, trial.leaf, trial.store, true);
  }) ?? false;
}

function lineEdgeKey(a: VertexId, b: VertexId): string {
  return JSON.stringify(a < b ? [a, b] : [b, a]);
}

/** 線を閉じずに読み、同じ辺の重複があれば本数も区別する。 */
function* collapsedLineEdges(line: LineFeature, store: VertexStore): Iterable<readonly [VertexId, VertexId]> {
  for (let i = 1; i < line.vertexIds.length; i += 1) {
    const a = line.vertexIds[i - 1]!;
    const b = line.vertexIds[i]!;
    if (isZeroLengthVertexEdge(store, a, b)) yield [a, b];
  }
}

/** 頂点だけを消した線なら、残る点の間にあった辺がすべて長さ 0 のときだけ、同じ傷と読む。 */
function collapsedEdgesAfterRemovingVertices(
  old: LineFeature, oldStore: VertexStore, line: LineFeature, store: VertexStore,
): (readonly [VertexId, VertexId])[] | undefined {
  if (line.vertexIds.length >= old.vertexIds.length) return undefined;
  let i = 0;
  let previous: VertexId | undefined;
  const edges: (readonly [VertexId, VertexId])[] = [];
  for (const id of line.vertexIds) {
    const before = getVertex(oldStore, id);
    const after = getVertex(store, id);
    if (before === undefined || after === undefined || !samePointAcrossSeam(before.coordinate, after.coordinate)) {
      return undefined;
    }
    let tail = previous;
    let collapsed = previous !== undefined;
    while (i < old.vertexIds.length && old.vertexIds[i] !== id) {
      const skipped = old.vertexIds[i++]!;
      if (tail !== undefined && !isZeroLengthVertexEdge(oldStore, tail, skipped)) collapsed = false;
      tail = skipped;
    }
    if (i === old.vertexIds.length) return undefined;
    i += 1;
    if (collapsed && previous !== undefined && tail !== undefined && isZeroLengthVertexEdge(oldStore, tail, id)) {
      edges.push([previous, id]);
    }
    previous = id;
  }
  return edges;
}

/** 共有化で頂点の id が替わっても、同じ順に同じ点を引く線には新しい傷がない。 */
function sameLineCoordinates(a: LineFeature, aStore: VertexStore, b: LineFeature, bStore: VertexStore): boolean {
  return a.vertexIds.length === b.vertexIds.length && a.vertexIds.every((id, i) => {
    const av = getVertex(aStore, id);
    const bv = getVertex(bStore, b.vertexIds[i]!);
    return av !== undefined && bv !== undefined && samePointAcrossSeam(av.coordinate, bv.coordinate);
  });
}

/**
 * 並びが同じまま番号だけが替わった線の、元の番号から新しい番号への対応。同じ番号が別々の番号に
 * 替わったときと、元の番号も線に残っているときは、並びが変わったとみなして空を返す。
 */
function renamedLineVertices(old: LineFeature, line: LineFeature): ReadonlyMap<VertexId, VertexId> {
  const renames = new Map<VertexId, VertexId>();
  if (old.vertexIds.length !== line.vertexIds.length) return renames;
  const remaining = new Set(line.vertexIds);
  for (const [i, from] of old.vertexIds.entries()) {
    const to = line.vertexIds[i]!;
    if (from === to) continue;
    if (remaining.has(from) || (renames.get(from) ?? to) !== to) return new Map();
    renames.set(from, to);
  }
  return renames;
}

/** 古い傷は残せるが、別の辺が直っても新しくつぶれた辺は通さない。 */
function lineEdgeIntroduced(
  line: LineFeature, store: VertexStore, history: FeatureHistory | undefined, at: TimePoint, calendar: Calendar,
): boolean {
  let oldCounts: Map<string, number> | undefined;
  for (const [a, b] of collapsedLineEdges(line, store)) {
    const edge = lineEdgeKey(a, b);
    if (oldCounts === undefined) {
      oldCounts = new Map();
      const prior = history === undefined ? undefined : resolveAt(history.series, at, calendar);
      if (prior?.kind === 'present') {
        const snapshot = prior.entry.anchor.snapshot;
        const old = snapshot.features.find((f) => f.id === line.id);
        if (old?.kind === FEATURE_KIND.Line) {
          if (sameLineCoordinates(old, snapshot.vertices, line, store)) return false;
          const baseline = collapsedEdgesAfterRemovingVertices(old, snapshot.vertices, line, store) ??
            collapsedLineEdges(old, snapshot.vertices);
          const renames = renamedLineVertices(old, line);
          for (const [oldA, oldB] of baseline) {
            const carried = lineEdgeKey(renames.get(oldA) ?? oldA, renames.get(oldB) ?? oldB);
            oldCounts.set(carried, (oldCounts.get(carried) ?? 0) + 1);
          }
        }
      }
    }
    const count = oldCounts.get(edge) ?? 0;
    if (count === 0) return true;
    oldCounts.set(edge, count - 1);
  }
  return false;
}

/** 頂点編集では面の輪の傷に加え、線に新しくできた長さ 0 の辺を断る（FR-32）。 */
export function editedShapeViolationsIntroduced(
  before: DomainProject, after: DomainProject,
): RingHierarchyGateViolation[] {
  return shapeViolationsIntroduced(before, after, undefined, true);
}

/**
 * `before` から `after` で、輪の自己交差・長さ 0 の辺・面積の無い一直線が新しくできた面を返す。
 *
 * 調べる範囲は {@link ringHierarchyViolationsIntroduced} と同じだが、輪が 1 つの面も見る。
 * 頂点はその錨の記録から引く。年ごとに全部の頂点を集め直すと、より新しい年へ引き継ぐ大きな編集で
 * 確定が遅くなる。
 *
 * - `intervalTrial`: 存続期間の編集の重なりを解決する直前の根。元の記録からそのまま移した
 *   形だけは、これと比べる。
 * - `splitPieces`: 分割・穴あけ・結合でできた片。それ以外の隣の面では、同じ辺が細かく分かれて
 *   増えた交差を除く。
 */
export function ringShapeViolationsIntroduced(
  before: DomainProject,
  after: DomainProject,
  intervalTrial?: DomainProject,
  splitPieces?: ReadonlySet<FeatureId>,
): RingHierarchyGateViolation[] {
  return shapeViolationsIntroduced(before, after, intervalTrial, false, splitPieces);
}

function shapeViolationsIntroduced(
  before: DomainProject, after: DomainProject, intervalTrial: DomainProject | undefined, includeLines: boolean,
  splitPieces?: ReadonlySet<FeatureId>,
): RingHierarchyGateViolation[] {
  if (before === after) return [];
  const calendar = getCalendar(after.settings.calendarId);
  const trialById = intervalTrial === undefined ? undefined : new Map(intervalTrial.histories.map((h) => [h.featureId, h]));

  const out: RingHierarchyGateViolation[] = [];
  for (const { history, priorHistory, entry } of changedAnchorEntries(before, after)) {
    const at = entry.start;
    const { features, vertices } = entry.anchor.snapshot;
    for (const feature of features) {
      if (!isLeaf(feature)) {
        if (includeLines && feature.kind === FEATURE_KIND.Line && lineEdgeIntroduced(feature, vertices, priorHistory, at, calendar)) {
          out.push(gateViolation(feature, at, [], RING_BREAK.LineZeroLengthEdge, after.histories, calendar));
        }
        continue;
      }
      const prior = priorLeafAt(priorHistory, feature.id, at, calendar);
      let breaks = introducedRingFlaw(feature, vertices, prior);
      // 前から自分に触れていた辺は、接点で 2 つに分けるだけでも、触れる辺の組が増える。
      // 丸めで折れ曲がる場合や、端まで戻る場合は、これに当たらない。
      if (breaks === RING_BREAK.SelfCross && splitPieces !== undefined && !splitPieces.has(feature.id) &&
          prior !== undefined && sameOutline(prior.leaf, prior.store, feature, vertices, 'strictAddition')) {
        breaks = undefined;
      }
      if (breaks !== undefined && trialById !== undefined) {
        const trial = priorLeafAt(trialById.get(history.featureId), feature.id, at, calendar);
        if (trial !== undefined && isCarriedShape(priorHistory, trial) &&
            (sameRecordedShape(trial.leaf, trial.store, feature, vertices, true) ||
              sameOutline(trial.leaf, trial.store, feature, vertices, 'strictAddition'))) {
          // 傷の数が同じでも別の交差ができる。形が変わっていない場合だけ持ち越しを許す。
          breaks = introducedRingFlaw(feature, vertices, trial);
        }
      }
      if (breaks === undefined && vertexRevisitIntroduced(feature, before, at)) breaks = RING_BREAK.VertexRevisit;
      if (breaks === undefined) continue;
      out.push(gateViolation(feature, at, [], breaks, after.histories, calendar));
    }
  }
  return out;
}

/**
 * 面の輪（閉じる）と線（閉じない）の頂点の並びに、編集の前後で同じものを照合するためのキーを
 * 付ける。輪は ID、線は固定のキー。
 */
function vertexRunsOf(
  feature: Feature,
): { readonly key: string; readonly ids: readonly VertexId[]; readonly closed: boolean; readonly circling: boolean }[] {
  return vertexIdLists(feature).map((list, i) => ({
    key: isLeaf(feature) ? String(feature.shape.rings[i]!.id) : '',
    ids: list.ids,
    closed: list.closed,
    circling: isLeaf(feature) && feature.shape.rings[i]!.circlingSide !== undefined,
  }));
}

/**
 * この確定で生まれた系列の、より新しい年の歴史の錨 `entry` に、保存できない輪か線があるか。
 *
 * 作った年の形は、組み立てるときに検査してある。より新しい年の形は、吸着した頂点が吸着先と動いた
 * 結果で、利用者が見た並びが無い。そこで、保存された座標を読み込みと同じく短いほうでつなぎ、
 * 180 度以上の辺を探す。1 つ古い歴史の錨の同じ輪にもあるものは数えない。
 *
 * `onlyKeys` を渡すと、そのキーの輪だけを調べる（{@link bornRingLongEdgeViolations}）。
 */
function bornRunUnstorable(
  history: FeatureHistory,
  entry: AnchorEntry,
  feature: Feature,
  onlyKeys?: ReadonlySet<string>,
): boolean {
  const index = history.series.entries.indexOf(entry);
  if (index <= 0) return false;
  const older = history.series.entries[index - 1]!.anchor.snapshot;
  const oldFeature = older.features.find((f) => f.id === feature.id);
  const oldRuns = new Map(oldFeature === undefined ? [] : vertexRunsOf(oldFeature).map((r) => [r.key, r.ids]));
  const unstorable = (ids: readonly VertexId[], store: VertexStore, closed: boolean): boolean => {
    const coordinates = ringCoordinates(ids, store);
    if (coordinates === undefined) return false;
    return hasLongEdge(closed ? unwrapRingClosed(coordinates) : unwrapRing(coordinates), closed);
  };
  return vertexRunsOf(feature).some(({ key, ids, closed, circling }) => {
    // 一周の輪は、閉じる辺が 1 周先へ渡るのが正しい。一周しなくなった輪は
    // {@link introducedRingFlaw} が見る。
    if (circling) return false;
    if (onlyKeys !== undefined && !onlyKeys.has(key)) return false;
    if (!unstorable(ids, entry.anchor.snapshot.vertices, closed)) return false;
    const oldIds = oldRuns.get(key);
    return oldIds === undefined || !unstorable(oldIds, older.vertices, closed);
  });
}

/**
 * 地物 `featureId` にこの確定で足した輪が、より新しい年に保存できない形になるなら、
 * その年の違反を返す。
 *
 * 足した輪が吸着した頂点は、より新しい年に吸着先と動く。吸着先が遠くへ動くと、辺の経度の差が
 * 180 度以上になる。{@link longEdgeViolationsIntroduced} は、前に無かった輪には比べる相手が
 * 無いので見ない。
 */
export function bornRingLongEdgeViolations(
  before: DomainProject,
  after: DomainProject,
  featureId: FeatureId,
): RingHierarchyGateViolation[] {
  if (before === after) return [];
  const calendar = getCalendar(after.settings.calendarId);
  const out: RingHierarchyGateViolation[] = [];
  for (const { history, priorHistory, entry } of changedAnchorEntries(before, after)) {
    // この確定で生まれた系列は {@link longEdgeViolationsIntroduced} が見る。
    if (priorHistory === undefined) continue;
    const feature = entry.anchor.snapshot.features.find((f) => f.id === featureId);
    if (feature === undefined) continue;
    const resolution = resolveAt(priorHistory.series, entry.start, calendar);
    const old = resolution.kind === 'present' ? resolution.entry.anchor.snapshot.features.find((f) => f.id === featureId) : undefined;
    const oldKeys = new Set(old === undefined ? [] : vertexRunsOf(old).map((run) => run.key));
    const born = new Set(vertexRunsOf(feature).map((run) => run.key).filter((key) => !oldKeys.has(key)));
    if (born.size > 0 && bornRunUnstorable(history, entry, feature, born)) {
      out.push(gateViolation(feature, entry.start, [], RING_BREAK.LongEdge, after.histories, calendar));
    }
  }
  return out;
}

/**
 * 両端が重なる輪を削ったときに確かめた並びと、その時点の座標。その年に削っていなければ、
 * より古い年に削ったもののうち最も新しいもの（`carried`）を返す。
 */
export type JoinedRingAt = (id: FeatureId, at: TimePoint, ring: string) =>
  { readonly run: VertexRun<VertexId>; readonly carried: boolean } | undefined;

/** 輪が経度の全部にわたり、東西の端が同じ経線に届くか。 */
function spansWorld(coordinates: readonly WorldCoordinate[]): boolean {
  const lons = unwrapRingClosed(coordinates).map(({ lon }) => lon);
  return quantizeScalar(Math.max(...lons) - Math.min(...lons)) >= LONGITUDE_PERIOD;
}

/** {@link longEdgeViolationsIntroduced} が、番号の変わった頂点と半周以上の移動を読むための情報。 */
export type LongEdgeHints = IntroducedLongEdgeHints<VertexId> & {
  readonly joinedRingAt?: JoinedRingAt | undefined;
  /** 土地の側を入れ替えた面情報。極の線を反対の向きに進むので、前の並びとは比べない。 */
  readonly flipped?: FeatureId;
  /**
   * 分割・穴あけをした元の地物。東西の端が重なる輪は、切ると端どうしがつながり、
   * 前の経度の並びでは測れない。
   */
  readonly carved?: FeatureId;
};

/**
 * `before` から `after` で、経度の差が 180 度以上の辺が新しくできた面と線を返す。空なら通す。
 *
 * 保存した形は隣り合う頂点を短いほうで結ぶので、180 度以上の辺は反対回りになる。確定した後の
 * 座標だけでは短く見えるので、編集の前の同じ年の同じ輪と比べる
 * （`introducedLongEdgeStartIndexes`）。
 *
 * 調べるのは変わった歴史の錨（{@link changedAnchorEntries}）なので、共有頂点で動いた隣の辺や、
 * より新しい年へ引き継いだ形も含む。編集の前に無かった輪は、形を組み立てるときに検査するので
 * 見ない。この確定で生まれた系列は、より新しい年の形だけを {@link bornRunUnstorable} で見る。
 */
export function longEdgeViolationsIntroduced(
  before: DomainProject,
  after: DomainProject,
  hints: LongEdgeHints = {},
): RingHierarchyGateViolation[] {
  if (before === after) return [];
  const calendar = getCalendar(after.settings.calendarId);
  const out: RingHierarchyGateViolation[] = [];
  for (const { history, priorHistory, entry } of changedAnchorEntries(before, after)) {
    const at = entry.start;
    if (priorHistory === undefined) {
      for (const feature of entry.anchor.snapshot.features) {
        if (bornRunUnstorable(history, entry, feature)) {
          out.push(gateViolation(feature, at, [], RING_BREAK.LongEdge, after.histories, calendar));
        }
      }
      continue;
    }
    const resolution = resolveAt(priorHistory.series, at, calendar);
    if (resolution.kind !== 'present') continue;
    const prior = resolution.entry.anchor.snapshot;
    const { features, vertices } = entry.anchor.snapshot;
    for (const feature of features) {
      const old = prior.features.find((f) => f.id === feature.id);
      if (old === undefined) continue;
      const oldRuns = new Map(vertexRunsOf(old).map((r) => [r.key, r]));
      const broken = vertexRunsOf(feature).some(({ key, ids, closed, circling }) => {
        const oldRun = oldRuns.get(key);
        if (oldRun === undefined) return false;
        const oldIds = oldRun.ids;
        const coordinates = ringCoordinates(ids, vertices);
        const oldCoordinates = ringCoordinates(oldIds, prior.vertices);
        if (coordinates === undefined || oldCoordinates === undefined) return false;
        // 形の変わらない輪は測らない（名前の変更や、隣の輪だけが変わった錨）。
        if (sameCoordinates(coordinates, oldCoordinates)) return false;
        // 世界を一周する輪が普通の輪に（またはその逆に）替わると、辺ごとの対応が無いので、
        // 結果だけを測る。北極から南極まで届く面の、土地の側を入れ替えた輪も同じ。
        if (oldRun.circling !== circling || hints.flipped === feature.id) return !circling && hasLongEdge(unwrapRingClosed(coordinates), true);
        if (hints.carved === feature.id && !circling && spansWorld(oldCoordinates)) return hasLongEdge(unwrapRingClosed(coordinates), true);
        const joined = hints.joinedRingAt?.(feature.id, at, key);
        // その年に削っていない輪も、削った年の輪の頂点に付いて動いたものなら、
        // 元の輪とは比べられない。
        if (joined !== undefined && !(joined.carried && keepsLongitudeFrame({ ids: oldIds, coordinates: oldCoordinates }, { ids, coordinates }, hints))) {
          // 元の切れ目で 1 周離れていた点も、新しい輪の上では同じ周にある。つないだ辺と、
          // その後の移動を分けて測る。
          return hasLongEdge(unwrapRingClosed(joined.run.coordinates), true) ||
            introducedLongEdgeStartIndexes(joined.run, { ids, coordinates }, true).length > 0;
        }
        return introducedLongEdgeStartIndexes({ ids: oldIds, coordinates: oldCoordinates }, { ids, coordinates }, closed, { ...hints, circling }).length > 0;
      });
      if (broken) out.push(gateViolation(feature, at, [], RING_BREAK.LongEdge, after.histories, calendar));
    }
  }
  return out;
}

/**
 * 極に触れる角をそろえた後も、そろっていない輪が残っている面。空なら通す。編集の前から同じ
 * 輪があったものは数えない。
 */
export function unalignedPoleViolations(before: DomainProject, after: DomainProject): RingHierarchyGateViolation[] {
  const calendar = getCalendar(after.settings.calendarId);
  return unalignedPoleRings(before, after).map(({ feature, at, problem }) =>
    gateViolation(feature, at, [], BREAK_OF_POLE_PROBLEM[problem], after.histories, calendar));
}

/**
 * 閉じない輪は、形の確定（`confirmShape`・`addRing`）と辺の長さの検査が先に断るので、
 * ここでは種類を分けない。
 */
const BREAK_OF_POLE_PROBLEM = {
  [POLE_CORNER_PROBLEM.PolesAdjacent]: RING_BREAK.PolesAdjacent,
  [POLE_CORNER_PROBLEM.NoArea]: RING_BREAK.NoArea,
  [POLE_CORNER_PROBLEM.LongEdge]: RING_BREAK.LongEdge,
  [POLE_CORNER_PROBLEM.Unclosed]: RING_BREAK.Other,
} as const;

/** 相手の環との関係が対称な（どちらの環の名で記録されてもよい）違反。 */
function isSymmetric(kind: RingViolation['kind']): boolean {
  return kind === RING_VIOLATION.SiblingsOverlap || kind === RING_VIOLATION.EnclavesOverlap;
}

/**
 * 違反 1 件のキー（種類・輪・相手の輪）。「A が B と重なる」と「B が A と重なる」は同じ
 * キーにする。
 */
export function violationKey(v: RingViolation): string {
  // 輪の ID は任意の文字列なので、区切りでつなぐと別の組が同じキーになりうる。相手の輪が無い
  // 場合と、空文字の ID も区別する。
  const related = v.relatedRingId === undefined ? null : String(v.relatedRingId);
  if (isSymmetric(v.kind) && related !== null) {
    const [x, y] = [String(v.ringId), related].sort();
    return stringTupleKey([v.kind, x!, y!]);
  }
  return stringTupleKey([v.kind, String(v.ringId), related]);
}

/**
 * 「親の外へ出る」違反の 2 つの種類（はみ出す・完全に外）を 1 つにまとめる表。種類まで比べると、
 * 外へ出ていた穴を 1 頂点ずつ戻す途中（完全に外 → はみ出す）が新しい違反になってしまう。
 */
const OUTSIDE_PARENT_KIND: Partial<Record<RingViolation['kind'], string>> = {
  [RING_VIOLATION.HoleCrossesParent]: 'hole-outside-parent',
  [RING_VIOLATION.HoleNotContained]: 'hole-outside-parent',
  [RING_VIOLATION.NestedTerritoryCrossesParent]: 'nested-territory-outside-parent',
  [RING_VIOLATION.NestedTerritoryNotContained]: 'nested-territory-outside-parent',
};

/** 「完全に外」の種類。はみ出す → 完全に外 は悪化なので、新しい違反とする。 */
const FULLY_OUTSIDE_KINDS: ReadonlySet<RingViolation['kind']> = new Set([
  RING_VIOLATION.HoleNotContained,
  RING_VIOLATION.NestedTerritoryNotContained,
]);

/** {@link violationKey} と同じだが、「親の外へ出る」の 2 種類を 1 つにまとめる。 */
export function looseViolationKey(v: RingViolation): string {
  const merged = OUTSIDE_PARENT_KIND[v.kind];
  return merged === undefined
    ? violationKey(v)
    : stringTupleKey([merged, String(v.ringId), v.relatedRingId === undefined ? null : String(v.relatedRingId)]);
}

/** 編集の前の違反の鍵（そのままの鍵と、ゆるい鍵）。 */
export interface PriorViolationKeys {
  readonly exact: ReadonlySet<string>;
  readonly loose: ReadonlySet<string>;
}

/**
 * 編集の後の違反が、新しくできたものか。
 *
 * - 前と同じキーがあれば、新しくない。
 * - 「親の外へ出る」違反が同じ組で前にもあれば、はみ出す → 完全に外 だけを新しいとする。
 * - ほかは新しい。
 */
export function isNewViolation(v: RingViolation, prior: PriorViolationKeys): boolean {
  if (!prior.loose.has(looseViolationKey(v))) return true;
  if (prior.exact.has(violationKey(v))) return false;
  return FULLY_OUTSIDE_KINDS.has(v.kind);
}

/** 編集の前の同じ年の同じ面が持っていた違反の鍵（無ければ空＝壊れていなかった）。 */
function violationKeysBefore(
  prior: Feature | undefined,
  store: VertexStore | undefined,
): PriorViolationKeys {
  if (prior === undefined || !isLeaf(prior) || store === undefined) return { exact: new Set(), loose: new Set() };
  const result = validateCandidate(prior.shape, store);
  return {
    exact: new Set(result.violations.map(violationKey)),
    loose: new Set(result.violations.map(looseViolationKey)),
  };
}

/** 違反 1 件の壊れ方（文の言い方）。違反した環が穴か飛び地かを形から引く。 */
function breakOf(v: RingViolation, shape: Shape): RingBreak {
  return ringBreakOf(v.kind, shape.rings.find((r) => r.id === v.ringId)?.kind === RING_KIND.Hole);
}

/**
 * 違反の種類に対応する壊れ方。`hole` は、違反した輪が穴かどうかを示す。穴・飛び地を描いている途中の
 * 通知にも使う。
 */
export function ringBreakOf(kind: RingViolation['kind'], hole: boolean): RingBreak {
  switch (kind) {
    case RING_VIOLATION.SiblingsOverlap:
      return hole ? RING_BREAK.HolesCross : RING_BREAK.EnclavesCross;
    case RING_VIOLATION.EnclavesOverlap:
      return RING_BREAK.EnclavesCross;
    case RING_VIOLATION.HoleNotContained:
    case RING_VIOLATION.HoleCrossesParent:
      return RING_BREAK.HoleLeavesOuter;
    case RING_VIOLATION.NestedTerritoryNotContained:
    case RING_VIOLATION.NestedTerritoryCrossesParent:
      return RING_BREAK.EnclaveLeavesHole;
    default:
      return RING_BREAK.Other;
  }
}

function isGateViolation(v: unknown): v is RingHierarchyGateViolation {
  return (
    typeof v === 'object' && v !== null && (v as { kind?: unknown }).kind === RING_HIERARCHY_GATE_KIND
  );
}

/**
 * 編集する地物がその年に存在しないときの、断りの印（`consistency-binding.ts` の
 * `checkTimeOverExisting`）。
 */
export const FEATURE_ABSENT_AT_TIME = 'featureNotEffectiveAtTime';

interface FeatureAbsent {
  readonly at: TimePoint;
  /** 錨編集の断りなら、写す先の歴史の錨の地物が集約地物か。 */
  readonly anchorEdit?: { readonly aggregate: boolean };
}

function isFeatureAbsent(v: unknown): v is FeatureAbsent {
  return typeof v === 'object' && v !== null && (v as { code?: unknown }).code === FEATURE_ABSENT_AT_TIME;
}

/**
 * 断られた結果に、どの種類の編集だったかを付けた写しを返す。メッセージの表現を編集の種類に
 * 合わせるため。この検査の違反でなければ、そのまま返す。
 */
export function tagRejectionOperation(
  rejected: RejectedResult,
  operation: EditOperation,
  vertexCount?: number,
): RejectedResult {
  const detail = rejected.detail;
  if (!Array.isArray(detail) || !detail.some(isGateViolation)) return rejected;
  return {
    ...rejected,
    detail: detail.map((v: unknown) =>
      isGateViolation(v) ? { ...v, operation, ...(vertexCount === undefined ? {} : { vertexCount }) } : v,
    ),
  };
}

/**
 * 重なりの解決で適用が断られたときのメッセージ。この検査で断ったなら「残す地物の選び方を変えるか、
 * キャンセルして形を直す」と案内する。「交わらない位置まで動かしてください」などの文では、選び方を
 * 変えれば確定できることが伝わらない。ほかの場合は {@link editRejectionMessage} と同じ。
 */
export function resolutionRejectionMessage(rejected: RejectedResult): string {
  const first = Array.isArray(rejected.detail) ? rejected.detail.find(isGateViolation) : undefined;
  if (first === undefined || typeof first.featureName !== 'string' || typeof first.atLabel !== 'string') {
    return editRejectionMessage(rejected);
  }
  return RING_HIERARCHY_GATE_STRINGS.refusedInResolution(
    BREAK_PHRASE[first.breaks] ?? BREAK_PHRASE[RING_BREAK.Other],
    RING_HIERARCHY_GATE_STRINGS.where(first.featureName, first.atLabel),
  );
}

/**
 * 編集が断られたときに状態行へ出す文。この検査で断ったなら、壊れ方と、どの面のどの年の形かを示す。
 */
export function editRejectionMessage(rejected: RejectedResult): string {
  const detail = rejected.detail;
  if (isFeatureAbsent(detail)) {
    const at = formatTimePoint(detail.at);
    // 錨編集は選んだ歴史の錨の年を書き換えるので、表示中の年を移動しても確定できない。
    return detail.anchorEdit === undefined
      ? SIDEBAR_CONTENT_STRINGS.quickEditNoTarget(at)
      : ANCHOR_EDIT_STRINGS.refusedAbsentAtAnchor(at, detail.anchorEdit.aggregate);
  }
  if (!Array.isArray(detail)) return rejected.message;
  const first = detail.find(isGateViolation);
  if (first === undefined) {
    // 共有頂点の座標の食い違いで断った形。どの地物のどの年かを言う。
    const divergence = detail.find(isVertexDivergence);
    if (divergence === undefined) return rejected.message;
    const year = formatTimePoint(divergence.at);
    return divergence.partName === null
      ? CONSISTENCY_BINDING_TEXT.editVertexDivergence(divergence.featureName, divergence.otherName, year)
      : CONSISTENCY_BINDING_TEXT.editVertexDivergenceOfPart(
          divergence.featureName,
          divergence.partName,
          divergence.otherName,
          year,
        );
  }
  // 記録の中身が欠けている（古い形の記録）なら、言い方を選ばない一般の文にする。
  if (typeof first.featureName !== 'string' || typeof first.atLabel !== 'string') {
    return RING_HIERARCHY_GATE_STRINGS.refused;
  }
  const phrase = BREAK_PHRASE[first.breaks] ?? BREAK_PHRASE[RING_BREAK.Other];
  const where = RING_HIERARCHY_GATE_STRINGS.where(first.featureName, first.atLabel);
  if (first.breaks === RING_BREAK.PolesAdjacent) return RING_HIERARCHY_GATE_STRINGS.refusedPolesAdjacent(phrase, where);
  if (first.breaks === RING_BREAK.PoleUnchanged) return RING_HIERARCHY_GATE_STRINGS.refusedPoleUnchanged(phrase, where);
  if (first.operation === EDIT_OPERATION.DeleteVertex) {
    return (first.vertexCount ?? 1) > 1
      ? RING_HIERARCHY_GATE_STRINGS.refusedDeleteMany(phrase, where)
      : RING_HIERARCHY_GATE_STRINGS.refusedDeleteOne(phrase, where);
  }
  if (first.operation === EDIT_OPERATION.Create) {
    return RING_HIERARCHY_GATE_STRINGS.refusedCreate(phrase, where);
  }
  if (first.operation === EDIT_OPERATION.ResolveInterval) {
    return RING_HIERARCHY_GATE_STRINGS.refusedInterval(phrase, where);
  }
  if (first.operation === EDIT_OPERATION.Affiliation) {
    return RING_HIERARCHY_GATE_STRINGS.refusedAffiliation(phrase, where);
  }
  if (first.breaks === RING_BREAK.LineZeroLengthEdge) {
    return RING_HIERARCHY_GATE_STRINGS.refusedLineMove(phrase, where);
  }
  if (first.breaks === RING_BREAK.LongEdge) {
    return RING_HIERARCHY_GATE_STRINGS.refusedMoveLongEdge(phrase, where);
  }
  if (first.breaks === RING_BREAK.NoArea) {
    return RING_HIERARCHY_GATE_STRINGS.refusedMoveNoArea(phrase, where);
  }
  if (first.breaks === RING_BREAK.NotCircling) {
    return RING_HIERARCHY_GATE_STRINGS.refusedMoveNotCircling(phrase, where);
  }
  if (first.breaks === RING_BREAK.CirclingOverlap || first.breaks === RING_BREAK.CirclingDirectDomain) {
    return RING_HIERARCHY_GATE_STRINGS.refusedMoveAnywhere(phrase, where);
  }
  return RING_HIERARCHY_GATE_STRINGS.refusedMove(phrase, where);
}
