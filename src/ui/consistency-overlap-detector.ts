// 確定するときの、重なりの検出。形の変わった面で増えた重なりだけを、より新しい年まで調べる。
// もとからある重なりは挙げないので、重なりのある地図でも、形を変えない保存は止まらない。

import {
  type EditProposal,
  type SpatialCheckResult,
  type ProcessProgress,
  type ProcessSteps,
  finishProcessSteps,
  conflictFromOverlapPair,
  conflictIdFor,
} from '../domain/consistency/index';
import type { FeatureId } from '../domain/ids';
import { sameRecordedShape } from '../domain/shape-record';
import { featuresEqual, type FeatureHistory } from '../domain/persistence/serialize';
import { sameOutline } from '../domain/editing/rewrite-breaks';
import type { Anchor } from '../domain/anchor';
import { effectiveEnd, resolveAt, endTime } from '../domain/anchor-series';
import type { TimeInterval } from '../domain/affiliation/series-intervals';
import { displayedFeatureAt, existingFeaturesAt, existingRootSliceAt, verticesAt } from './live-lookup';
import {
  endedWithParentDiff, endedWithParentTimes, featuresWithOtherVertices, sliceVertexStore, type Slice,
} from '../domain/hierarchy/existence';
import { buildForest } from '../domain/hierarchy/forest';
import {
  createTerminalShapeCache,
  extractTerminalShapes,
  extractTerminalShapesSince,
  type TerminalShape,
  type TerminalShapeCache,
} from '../domain/spatial/index';
import {
  createOverlapRecall,
  detectTerminalOverlapSteps,
  seamContinuousShape,
  terminalShapeOf,
  type OverlapPair,
  type OverlapProgress,
  type OverlapRecall,
} from '../domain/spatial/index';
import { isRoundingSliver } from '../domain/promotion/subtract-across-seam';
import { difference, isOk } from '../domain/geometry/index';
import { isMultiPolygonEmpty, type GeoMultiPolygon } from '../domain/geometry/types';
import {
  FEATURE_KIND,
  referencedVertexIds,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { createVertexStore, getVertex, sameVertexBody, type VertexStore } from '../domain/vertex';
import { compare as compareTime, intervalsTest, normalize as normalizeTime } from '../domain/time/normalized';
import type { BBox } from '../domain/spatial/index';
import type { TimePoint } from '../domain/time/time-point';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import { createdAtOf, participantDisplayName } from './conflict/participant-name';
import { PARTICIPANT_NAME_STRINGS } from './conflict/strings';
import { CONSISTENCY_BINDING_TEXT } from './strings';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';

/** その時刻に見つからない地物を呼ぶ語（「名前のない地物」）。 */
const UNKNOWN_FEATURE_WORD = CONSISTENCY_BINDING_TEXT.unknownFeatureWord;

/**
 * `time` の地物の表示名。名前が無ければ「名前のない地物（1500年に作成）」のように呼び、内部の
 * id は出さない（`conflict/participant-name.ts`）。
 */
function displayNamesAt(root: DomainRoot, time: TimePoint): (id: FeatureId) => string {
  return (id) => {
    const f = displayedFeatureAt(root, time, id);
    return f !== undefined
      ? participantDisplayName(f, createdAtOf(root.histories, f.id, calendar))
      : PARTICIPANT_NAME_STRINGS.unnamed(UNKNOWN_FEATURE_WORD);
  };
}

/** 提案に結び直す検出の作り方。 */
export type SpatialDetectorFor = <Snapshot>(
  access: DomainRootAccess,
  proposal: EditProposal<Snapshot>,
  cache?: TerminalShapeCache,
) => BoundSpatialDetector;

interface BoundSpatialDetector {
  (resultState: DomainRoot): SpatialCheckResult;
  readonly steps?: (resultState: DomainRoot) => ProcessSteps<SpatialCheckResult>;
}

/**
 * `time` の地物のうち、`before` と比べて形が変わったかもしれないものの id。記録か、
 * 引いている頂点の座標が違えば入れる。
 *
 * - 参照が違っても、中身が同じなら変わっていない。開き直した記録では、参照がすべて違う。
 * - 名前だけの変更や、辺の上に乗る頂点の出入りのように、形が変わらないもの（`sameOutline`）は
 *   入れない。
 *
 * どの操作かではなく、結果から決める。共有頂点を動かせば隣の面も入り、下位領域がすべて無くなって
 * 末端地物に戻った面も入る。{@link featuresWithOtherVertices} に無い地物は、頂点を調べずに
 * 「変わっていない」とする。
 */
export function changedFeatureIdsAt(
  before: DomainRoot,
  after: DomainRoot,
  time: TimePoint,
): ReadonlySet<FeatureId> {
  const beforeById = new Map<FeatureId, Feature>();
  for (const f of existingFeaturesAt(before, time)) beforeById.set(f.id, f);
  const beforeSlice = existingRootSliceAt(before, time);
  const afterSlice = existingRootSliceAt(after, time);
  const otherVertices = featuresWithOtherVertices(beforeSlice, afterSlice);
  const rewritten = (feature: Feature): boolean => {
    const was = beforeById.get(feature.id);
    return was !== feature && (was === undefined || !featuresEqual(was, feature));
  };
  const mayDiffer = (feature: Feature): boolean =>
    otherVertices === undefined || otherVertices.has(feature) || rewritten(feature);
  const looked: Feature[] = [];
  for (const feature of afterSlice.features) {
    if (!mayDiffer(feature)) continue;
    looked.push(feature);
    const was = beforeById.get(feature.id);
    if (was !== undefined && was !== feature) looked.push(was);
  }
  const beforeStore = sliceVertexStore(beforeSlice, looked);
  const afterStore = sliceVertexStore(afterSlice, looked);
  const parentsOf = (features: readonly Feature[]): ReadonlySet<FeatureId | undefined> =>
    new Set(features.map((f) => f.parentId));
  const parentsBefore = parentsOf(existingFeaturesAt(before, time));
  const afterFeatures = existingFeaturesAt(after, time);
  const parentsAfter = parentsOf(afterFeatures);
  const changed = new Set<FeatureId>();
  for (const feature of afterFeatures) {
    // 子が全部去った面は、記録が同じでも末端に戻り、その形で重なるようになる。
    const was = beforeById.get(feature.id);
    if (
      (rewritten(feature) &&
        (was === undefined || was.parentId !== feature.parentId || !sameOutline(was, beforeStore, feature, afterStore))) ||
      (parentsBefore.has(feature.id) && !parentsAfter.has(feature.id))
    ) {
      changed.add(feature.id);
      continue;
    }
    if (!mayDiffer(feature)) continue;
    for (const vid of referencedVertexIds(feature)) {
      if (!sameVertexBody(getVertex(beforeStore, vid), getVertex(afterStore, vid))) {
        changed.add(feature.id);
        break;
      }
    }
  }
  return changed;
}

/**
 * `root` の末端地物の形を、年を順に進みながら読む関数。2 回目からは、
 * 前の年から変わったかもしれないものだけを調べ直す。
 *
 * `cache` は、検出を止めている間に、ほかの確定が使うことがある。自分が最後に作った内容へ
 * 戻してから続ける。戻さないと、変わっていない面に別のオブジェクトが返り、調べ直す年が変わる。
 */
function terminalWalk(root: DomainRoot, cache: TerminalShapeCache): (time: TimePoint) => readonly TerminalShape[] {
  let last: { readonly slice: Slice; readonly entries: TerminalShapeCache['entries'] } | undefined;
  return (time) => {
    const slice = existingRootSliceAt(root, time);
    if (last !== undefined) cache.entries = last.entries;
    const otherVertices = last === undefined ? undefined : featuresWithOtherVertices(last.slice, slice);
    const forest = buildForest(slice.features);
    const terminals =
      otherVertices === undefined
        ? extractTerminalShapes(forest, verticesAt(root, time), cache)
        : extractTerminalShapesSince(forest, otherVertices, (features) => sliceVertexStore(slice, features), cache);
    last = { slice, entries: cache.entries };
    return terminals;
  };
}

/**
 * 確定する年より後の、記録が変わる年と、その年にも編集の結果が効いているか（`reached`）。
 *
 * 書き換えた歴史の錨の開始だけでは足りない。ほかの地物が後から現れて重なることもある。
 *
 * 確定の前の記録で変わる年も入れる。終わりを外すと、元の終わりの年は結果から消えるが、
 * 形の変わった面はその年に変わる。入れないと、変化が無いとみなして、先の年を飛ばしてしまう。
 */
function laterSlices(
  committed: DomainRoot,
  result: DomainRoot,
  time: TimePoint,
): readonly { readonly at: TimePoint; readonly reached: boolean }[] {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  const reach: TimeInterval[] = [];
  for (const history of result.histories) {
    const prior = priorById.get(history.featureId);
    if (prior === history) continue;
    // 歴史の錨が同じでも、有効な期間が変わっていれば別のものとして扱う。存続期間の編集は、
    // 歴史の錨の中身を変えない。
    const priorSpans = new Map<Anchor, TimeInterval>();
    prior?.series.entries.forEach((entry, i, entries) =>
      priorSpans.set(entry.anchor, { start: entry.start, end: effectiveEnd(entries, i, calendar) }),
    );
    const kept = new Set<Anchor>();
    history.series.entries.forEach((entry, i, entries) => {
      const span: TimeInterval = { start: entry.start, end: effectiveEnd(entries, i, calendar) };
      const before = priorSpans.get(entry.anchor);
      if (before !== undefined && sameSpan(before, span)) {
        kept.add(entry.anchor);
        return;
      }
      reach.push(span);
    });
    // 確定前に有効で、結果に残らなかった期間も調べる。地物が存在しなくなると、上位領域が末端地物に
    // 戻り、より新しい年に重なることがある。
    for (const [anchor, span] of priorSpans) if (!kept.has(anchor)) reach.push(span);
  }
  // 上位領域の記録だけを書き換えても、下位領域がその年に現れたり、存在しなくなったりする。
  reach.push(...endedWithParentDiff(committed.histories, result.histories, calendar).flatMap((c) => [...c.ended, ...c.returned]));
  if (reach.length === 0) return [];
  const reached = intervalsTest(reach, calendar);
  const resultById = new Map(result.histories.map((h) => [h.featureId, h]));
  const rewrittenPriors = committed.histories.filter((h) => resultById.get(h.featureId) !== h);
  return distinctAnchorTimes([...result.histories, ...rewrittenPriors], calendar)
    .filter((t) => compareTime(t, time, calendar) > 0)
    .map((at) => ({ at, reached: reached(at) }));
}

function sameSpan(a: TimeInterval, b: TimeInterval): boolean {
  if (compareTime(a.start, b.start, calendar) !== 0) return false;
  if (a.end === null || b.end === null) return a.end === b.end;
  return compareTime(a.end, b.end, calendar) === 0;
}

/**
 * 形を変える編集の、重なりの検出。形の変わった面について、確定の前より重なりが増えた組だけを
 * 挙げる。
 *
 * - 形の変わらない面どうしは調べない。もとからある重なりで、関係のない編集を止めないため。
 * - もとから重なっていた組でも、別の所で重なれば挙げる。
 * - 形の変わった面は、結果から決める（{@link changedFeatureIdsAt}）。共有頂点に引かれた隣の面も
 *   入る。
 *
 * `committedCache` は、確定の前の形の覚え。案を当てた形の覚え（`cache`）と 1 つにすると、
 * 毎回入れ替わって効かない。
 */
export function introducedOverlapsDetector(committedCache: TerminalShapeCache): SpatialDetectorFor {
  return (access, proposal, cache) => {
    function* steps(resultState: DomainRoot): ProcessSteps<SpatialCheckResult> {
      const anchor = proposal.anchorTime;
      const committed = access.getRoot();
      const found = new Map<string, FoundOverlap>();
      /** `keep` に無い組の、続いている期間を、この年で閉じる。 */
      const closeExcept = (keep: ReadonlySet<string>, time: TimePoint): void => {
        for (const [id, overlap] of found) {
          const last = overlap.spans[overlap.spans.length - 1]!;
          if (last.until === null && !keep.has(id)) last.until = time;
        }
      };
      // 1 つ前の年の形と重なり。どちらの形も変わらない組は、調べ直さない。
      let previous: SliceOverlaps | undefined;
      let previousTime = anchor;
      const later = laterSlices(committed, resultState, anchor);
      const quiet = later.length === 0 ? undefined : quietSliceTest(committed, resultState);
      const slices = [{ at: anchor, reached: true }, ...later];
      const resultTerminals = terminalWalk(resultState, cache ?? createTerminalShapeCache());
      const committedTerminals = terminalWalk(committed, committedCache);
      const recall = createOverlapRecall();
      for (let i = 0; i < slices.length; i += 1) {
        const sliceProgress = { current: i + 1, total: slices.length };
        yield { stage: 'detect', slice: sliceProgress, part: 'scope' };
        const { at: time, reached } = slices[i]!;
        if (!reached) {
          // 次に調べる年は、書き換えた系列の歴史の錨が始まる年なので、全部を調べ直す。
          closeExcept(new Set(), time);
          continue;
        }
        // 重なりが変わりえない年では、全部の地物を組み立てない。1 つ前に調べた年の重なりが続いている。
        if (previous !== undefined && quiet?.(time, previousTime, previous) === true) {
          previousTime = time;
          continue;
        }
        previousTime = time;
        const involved = changedFeatureIdsAt(committed, resultState, time);
        // 名前だけの編集など、形の変わった面が無い年では、全部の地物を組み立てない。
        if (involved.size === 0) {
          previous = { shapes: new Map(), involved, involvedBox: undefined, pairs: [], fresh: new Set() };
          closeExcept(new Set(), time);
          continue;
        }
        yield { stage: 'detect', slice: sliceProgress, part: 'shapes' };
        const terminals = resultTerminals(time);
        yield { stage: 'detect', slice: sliceProgress, part: 'overlaps' };
        const slice = yield* reportEach(overlapsAtSlice(terminals, involved, previous, recall), {
          stage: 'detect', slice: sliceProgress, part: 'overlaps',
        });
        previous = slice;
        // ふつうは重なりが無い。そのときは確定済みの形を調べない。
        if (slice.pairs.length === 0) {
          closeExcept(new Set(), time);
          continue;
        }
        yield { stage: 'detect', slice: sliceProgress, part: 'compare' };
        // 比べるのは結果で重なっている組だけ。境を接するだけの隣の面は調べない。
        const now = new Map<FeatureId, Set<FeatureId>>();
        for (const pair of slice.pairs) now.set(pair.a, (now.get(pair.a) ?? new Set()).add(pair.b));
        const prior = committedTerminals(time);
        yield { stage: 'detect', slice: sliceProgress, part: 'compare' };
        const before = yield* reportEach(
          detectTerminalOverlapSteps(prior, {
            onlyInvolving: involved,
            onlyPair: (a, b) => now.get(a)?.has(b) === true,
            recall,
          }),
          { stage: 'detect', slice: sliceProgress, part: 'compare' },
        );
        const introduced = slice.pairs.filter((pair) => {
          const was = before.find((p) => p.a === pair.a && p.b === pair.b);
          if (was === undefined) return true;
          const grown = difference(pair.overlap, was.overlap);
          // 比べられないなら止める側へ倒す（重なりを黙って通さない）。
          if (!isOk(grown)) return true;
          // 世界を一周する輪を持つ面は、2 つの重なりを別々に 1 周分に切るので、同じ重なりでも丸め
          // 誤差による細い断片が残る。
          return pair.world === true ? !grown.result.every(isRoundingSliver) : !isMultiPolygonEmpty(grown.result);
        });
        closeExcept(new Set(introduced.map((pair) => conflictIdFor(pair.a, pair.b))), time);
        for (const pair of introduced) {
          const id = conflictIdFor(pair.a, pair.b);
          const known = found.get(id);
          const belowGrid = pair.belowGrid === true;
          if (known === undefined) {
            found.set(id, {
              pair,
              names: displayNamesAt(resultState, time),
              spans: [{ from: time, until: null }],
              slices: [time],
              belowGrid,
            });
            continue;
          }
          known.belowGrid &&= belowGrid;
          if (known.spans[known.spans.length - 1]!.until !== null) {
            // いったん終わった重なりがまた始まった。
            known.spans.push({ from: time, until: null });
            known.slices.push(time);
          } else if (slice.fresh.has(id)) {
            known.slices.push(time);
          }
        }
      }
      return [...found.values()].map(({ pair, names, spans, slices, belowGrid }) => ({
        ...conflictFromOverlapPair(pair, names, () => ({ kind: 'range', from: spans[0]!.from, spans }), belowGrid),
        slices,
      }));
    }
    return Object.assign((state: DomainRoot) => finishProcessSteps(steps(state)), { steps });
  };
}

/** 重なりの計算を、調べている組の番号を付けて進める。 */
function* reportEach<T>(
  steps: Generator<OverlapProgress, T, void>,
  progress: Extract<ProcessProgress, { readonly stage: 'detect' }>,
): ProcessSteps<T> {
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
    yield { ...progress, pairs: step.value };
  }
}

/** 検出の途中の、組ごとの記録。最初の年の重なりと名前を、重なりの解決画面に表示する。 */
interface FoundOverlap {
  readonly pair: OverlapPair;
  readonly names: (id: FeatureId) => string;
  /** 重なりが増えている期間（途切れたら次の期間）。`until` はその年から重ならない。 */
  readonly spans: { readonly from: TimePoint; until: TimePoint | null }[];
  readonly slices: TimePoint[];
  /**
   * 増えた重なりが、どの年でも座標の目盛りより細い断片だけか。画面に表示するのは最初の年の
   * 重なりなので、別に保持する。
   */
  belowGrid: boolean;
}

/** 調べる年 1 つ分の、末端地物の形と、形の変わった面の重なり。 */
interface SliceOverlaps {
  readonly shapes: ReadonlyMap<FeatureId, GeoMultiPolygon>;
  readonly involved: ReadonlySet<FeatureId>;
  /** 形の変わった面の全部を囲む矩形。 */
  readonly involvedBox: BBox | undefined;
  readonly pairs: readonly OverlapPair[];
  /** この年で調べ直した組（1 つ前に調べた年からそのまま続く組は入らない）。 */
  readonly fresh: ReadonlySet<string>;
}

function sameIds(a: ReadonlySet<FeatureId>, b: ReadonlySet<FeatureId>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * ある年の、形の変わった面 `involved` を含む組の重なり。形が 1 つ前の年と同じ組は、
 * 前の結果を使う。
 */
function* overlapsAtSlice(
  terminals: readonly TerminalShape[],
  involved: ReadonlySet<FeatureId>,
  previous: SliceOverlaps | undefined,
  recall: OverlapRecall,
): Generator<OverlapProgress, SliceOverlaps, void> {
  const shapes = new Map(terminals.map((t) => [t.id, t.shape]));
  const changed = new Set<FeatureId>();
  if (previous !== undefined) {
    for (const [id, shape] of shapes) if (previous.shapes.get(id) !== shape) changed.add(id);
    for (const id of previous.shapes.keys()) if (!shapes.has(id)) changed.add(id);
  }
  let involvedBox: BBox | undefined;
  for (const id of involved) {
    const shape = shapes.get(id);
    const box = shape === undefined ? undefined : continuousBox(shape);
    if (box === undefined) continue;
    involvedBox =
      involvedBox === undefined
        ? box
        : {
            minX: Math.min(involvedBox.minX, box.minX),
            minY: Math.min(involvedBox.minY, box.minY),
            maxX: Math.max(involvedBox.maxX, box.maxX),
            maxY: Math.max(involvedBox.maxY, box.maxY),
          };
  }
  const movedShapeChanged = [...involved].some((id) => changed.has(id));
  const reusable =
    previous !== undefined && !movedShapeChanged && sameIds(involved, previous.involved);
  const checked = yield* detectTerminalOverlapSteps(
    reusable ? terminals.filter((t) => involved.has(t.id) || changed.has(t.id)) : terminals,
    { onlyInvolving: involved, recall },
  );
  const fresh = new Set(checked.map((p) => conflictIdFor(p.a, p.b)));
  const kept = reusable
    ? previous.pairs.filter(
        (p) => !changed.has(p.a) && !changed.has(p.b) && !fresh.has(conflictIdFor(p.a, p.b)),
      )
    : [];
  return { shapes, involved, involvedBox, pairs: [...kept, ...checked], fresh };
}

/** 経度は周回するので、周の写しのどれかで届くかを見る（どちらも連続の経度の囲み）。 */
function boxesMayTouch(a: BBox, b: BBox): boolean {
  if (a.maxY < b.minY || b.maxY < a.minY) return false;
  // a を k 周ずらして b に届く整数 k があるか。
  return Math.ceil((b.minX - a.maxX) / 360) <= Math.floor((b.maxX - a.minX) / 360);
}

/**
 * 形を囲む矩形。経度を連続した値に直してから囲む（{@link seamContinuousShape}）。
 * そのまま囲むと、日付変更線をまたぐ面は、反対側の半周を囲んでしまう。
 */
function continuousBox(shape: GeoMultiPolygon): BBox | undefined {
  return seamContinuousShape(shape).bbox;
}

/** 面の形を囲む矩形。形を求められなければ undefined。 */
function leafBox(leaf: LeafFeature, store: VertexStore): BBox | undefined {
  const geometry = terminalShapeOf(leaf.shape, store);
  return geometry === undefined ? undefined : continuousBox(geometry.shape);
}

/**
 * 2 つの歴史の錨で、同じ地物の形と所属が同じか。名前や色だけの違いなら真。真なら、重なりは
 * 変わらない。点情報と線情報は偽を返し、呼び出し元が扱う。
 */
function sameShapeAndAffiliation(a: Feature, b: Feature, aStore: VertexStore, bStore: VertexStore): boolean {
  if (a.parentId !== b.parentId) return false;
  if (a.kind === FEATURE_KIND.Aggregate) return b.kind === FEATURE_KIND.Aggregate;
  return a.kind === FEATURE_KIND.Leaf && b.kind === FEATURE_KIND.Leaf && sameRecordedShape(a, aStore, b, bStore);
}

/**
 * その年に、形の変わった面の重なりが変わらないかを、全部の地物を集めずに調べる。歴史の錨が変わる
 * 年のほとんどは、遠くの地物の改名である。毎回全部を集めると、確定が遅くなる。
 *
 * 真を返すのは、その年に変わる系列がどれも、次の両方に当たるときだけ。迷ったら偽を返す。
 *
 * - この編集で書き換えた系列ではない。
 * - 形と所属が前と同じか、変わった面が、形の変わった面を囲む矩形に届かず、その下位領域でもない。
 *
 * 上位領域と一緒に終わった地物が、存在しなくなる年と戻る年は偽。
 */
function quietSliceTest(
  committed: DomainRoot,
  result: DomainRoot,
): (time: TimePoint, previousTime: TimePoint, previous: SliceOverlaps) => boolean {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  const byBoundary = new Map<number, FeatureHistory[]>();
  const add = (time: TimePoint, history: FeatureHistory): void => {
    const key = normalizeTime(time, calendar) as unknown as number;
    const list = byBoundary.get(key);
    if (list === undefined) byBoundary.set(key, [history]);
    else if (list[list.length - 1] !== history) list.push(history);
  };
  for (const history of result.histories) {
    for (const entry of history.series.entries) {
      add(entry.start, history);
      if (entry.end !== null) add(endTime(entry.end), history);
    }
    // 確定の前の記録で変わる年でも、形の変わった面が入れ替わることがある（`laterSlices`）。
    const prior = priorById.get(history.featureId);
    if (prior === undefined || prior === history) continue;
    for (const entry of prior.series.entries) {
      add(entry.start, history);
      if (entry.end !== null) add(endTime(entry.end), history);
    }
  }
  // 確定済みの側の年も見る。編集で一緒に終了しなくなった地物は、もとは存在しなかった年に存在する。
  const endedEdges = new Set([committed, result].flatMap(({ histories }) =>
    endedWithParentTimes(histories, histories.map((h) => h.featureId), calendar).map((t) => normalizeTime(t, calendar) as unknown as number)));
  return (time, previousTime, previous) => {
    const box = previous.involvedBox;
    const key = normalizeTime(time, calendar) as unknown as number;
    if (endedEdges.has(key)) return false;
    for (const history of byBoundary.get(key) ?? []) {
      if (priorById.get(history.featureId) !== history) return false;
      const before = resolveAt(history.series, previousTime, calendar);
      const now = resolveAt(history.series, time, calendar);
      const beforeSnap = before.kind === 'present' ? before.entry.anchor.snapshot : undefined;
      const nowSnap = now.kind === 'present' ? now.entry.anchor.snapshot : undefined;
      if (beforeSnap === nowSnap) continue;
      const beforeFeatures = beforeSnap?.features ?? [];
      const nowFeatures = nowSnap?.features ?? [];
      const beforeById = new Map<FeatureId, Feature>(beforeFeatures.map((f) => [f.id, f]));
      const nowById = new Map<FeatureId, Feature>(nowFeatures.map((f) => [f.id, f]));
      const emptyStore = createVertexStore([]);
      const beforeStore = beforeSnap?.vertices ?? emptyStore;
      const nowStore = nowSnap?.vertices ?? emptyStore;
      for (const feature of [...beforeFeatures, ...nowFeatures]) {
        const a = beforeById.get(feature.id);
        const b = nowById.get(feature.id);
        // 形と所属が前の年と同じなら、形の変わった面でも、重なりは変わらない。
        if (a !== undefined && b !== undefined && sameShapeAndAffiliation(a, b, beforeStore, nowStore)) continue;
        if (previous.involved.has(feature.id)) return false;
        if (feature.parentId !== undefined && previous.involved.has(feature.parentId)) return false;
        // 下位領域が加わるか離れると、上位領域が末端地物かどうかが変わる。下位領域が遠くにあっても
        // 同じ。
        if (a?.parentId !== b?.parentId) return false;
        // 集約地物の記録が始まる・終わると、記録の変わらない直轄領も存在し始める・存在しなくなる。
        if ((a?.kind === 'aggregate') !== (b?.kind === 'aggregate')) return false;
        // 面でないものは面積を持たない。
        if (a?.kind !== 'leaf' && b?.kind !== 'leaf') continue;
        if (box === undefined) continue;
        const aBox = a?.kind === 'leaf' ? leafBox(a, beforeStore) : undefined;
        const bBox = b?.kind === 'leaf' ? leafBox(b, nowStore) : undefined;
        if ((aBox !== undefined && boxesMayTouch(aBox, box)) || (bBox !== undefined && boxesMayTouch(bBox, box))) {
          return false;
        }
      }
    }
    return true;
  };
}
