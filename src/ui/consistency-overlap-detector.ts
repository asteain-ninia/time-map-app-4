// 確定の重なりの検出（U10）: 提案の年の全部の組の検出と、形の変わった面の増えた重なりだけを後の年の切れ目まで
// 見る検出。確定の束ね（`consistency-binding.ts`）と存続期間の編集の束ねが使う。

import {
  type EditProposal,
  type SpatialCheckResult,
  type ProcessProgress,
  type ProcessSteps,
  finishProcessSteps,
  conflictFromOverlapPair,
  conflictIdFor,
  conflictsFromOverlapPairs,
} from '../domain/consistency/index';
import type { FeatureId } from '../domain/ids';
import { sameRecordedShape } from '../domain/shape-record';
import { featuresEqual, type FeatureHistory } from '../domain/persistence/serialize';
import { sameOutline } from '../domain/editing/rewrite-breaks';
import type { Anchor } from '../domain/anchor';
import { effectiveEnd, resolveAt } from '../domain/anchor-series';
import type { TimeInterval } from '../domain/affiliation/series-intervals';
import { featuresAt, sliceAt, verticesAt } from './live-lookup';
import { featuresWithOtherVertices, sliceVertexStore, type Slice } from '../domain/hierarchy/existence';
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
  detectTerminalOverlaps,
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
import { PARTICIPANT_NAME_STRINGS, createdAtOf, participantDisplayName } from './conflict/participant-name';
import { CONSISTENCY_BINDING_TEXT } from './strings';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';

/** その時刻に見つからない地物を呼ぶ語（「名前のない地物」）。 */
const UNKNOWN_FEATURE_WORD = CONSISTENCY_BINDING_TEXT.unknownFeatureWord;

/**
 * A display-name lookup over the trial state at the anchor time (FR-62).
 *
 * 増分 8E（N-18）: 名前が空の面を **内部 ID で呼ばない**。以前は id へ落としていたので、
 * 重なり解決の行とラジオに `f-5-4 ／ f-b-a` と出ていた（追加の板は名前を空のまま確定
 * できるので、これが既定の見え方だった）。いまは「名前のない面（1500年に作成）」と呼ぶ
 * （規則は `conflict/participant-name.ts` の 1 か所）。その時刻に見つからない id は種類も
 * 分からないので「名前のない地物」と呼ぶ（ここでも id は出さない）。
 */
function displayNamesAt(root: DomainRoot, time: TimePoint): (id: FeatureId) => string {
  const byId = new Map<FeatureId, Feature>();
  for (const f of featuresAt(root, time)) byId.set(f.id, f);
  return (id) => {
    const f = byId.get(id);
    return f !== undefined
      ? participantDisplayName(f, createdAtOf(root.histories, id, calendar))
      : PARTICIPANT_NAME_STRINGS.unnamed(UNKNOWN_FEATURE_WORD);
  };
}

/**
 * U10 — terminal-vs-terminal spatial overlap detection over the trial result
 * state at the proposal's anchor time. Builds the forest from the features
 * effective at that time, extracts terminal shapes (aggregates excluded by
 * U10's adapter), runs the exclusion detector, and maps the raw overlap pairs to
 * structured U13 {@link Conflict}s with the conflict time pinned to the anchor.
 */
function detectSpatialAt<Snapshot>(
  proposal: EditProposal<Snapshot>,
  cache?: TerminalShapeCache,
): (resultState: DomainRoot) => SpatialCheckResult {
  return (resultState) => {
    const time = proposal.anchorTime;
    const features = featuresAt(resultState, time);
    const vertices = verticesAt(resultState, time);
    const forest = buildForest(features);
    // bughunt3: thread the binding's long-lived cache so an edit confirm re-resolves
    // ONLY the touched terminal(s); the other 5,000-scale terminals reuse their prior
    // shape (immutable features/vertices ⇒ reference identity proves no change).
    const terminals = extractTerminalShapes(forest, vertices, cache);
    // 座標の目盛りより細い重なり（`OverlapPair.belowGrid`）は挙げない（B457 の残り）。この検出を使うのは形を変えない
    // 編集（右サイドバーの保存）だけで、挙がるのは前から在る重なり。読み込みの検査が挙げない重なりをここで聞くと、
    // 削り切れずに確定した組を、関係の無い保存のたびに聞くことになる。
    const pairs = detectTerminalOverlaps(terminals).filter((pair) => pair.belowGrid !== true);
    const names = displayNamesAt(resultState, time);
    return conflictsFromOverlapPairs(pairs, names, () => ({ kind: 'point', at: time }));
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

export const detectAllOverlaps: SpatialDetectorFor = (_access, proposal, cache) =>
  detectSpatialAt(proposal, cache);

/**
 * `time` に居る地物のうち、`before` と比べて **形が変わりうるもの** の id。地物の記録か、引いている頂点の体のどれかが
 * 違えば「変わった」と見る。同じ物でなければ値で比べる: 結果の年に効く歴史の錨や頂点の体が確定済みと入れ替わっただけの
 * 面は、編集を続けている記録では同じ物、開き直した記録では中身の同じ別の物になる。
 *
 * ただし、記録が変わっても形が少しも変わらない面情報（名前だけ・辺の線にちょうど乗る頂点が出入りしただけ。
 * `sameOutline`）は、重なりを変えないので入れない。
 *
 * 経路（どの道具が何を掴んだか）ではなく結果の状態から決める（教訓 5.6）: 共有頂点を動かせば
 * 掴んでいない隣の面も入り、面を消す提案なら何も入らない。子が全部去って末端に戻った面も入る。
 *
 * 記録が同じ物で、引く頂点の体も違いえない地物（{@link featuresWithOtherVertices} に入らない地物）は、頂点を引かずに
 * 「変わっていない」と読む。頂点の表は、残りの地物が引く分だけを組む。
 */
export function changedFeatureIdsAt(
  before: DomainRoot,
  after: DomainRoot,
  time: TimePoint,
): ReadonlySet<FeatureId> {
  const beforeById = new Map<FeatureId, Feature>();
  for (const f of featuresAt(before, time)) beforeById.set(f.id, f);
  const beforeSlice = sliceAt(before, time);
  const afterSlice = sliceAt(after, time);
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
  const parentsBefore = parentsOf(featuresAt(before, time));
  const afterFeatures = featuresAt(after, time);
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
 * `root` の末端の形を、切れ目を順に進みながら引く口。最初の 1 回は全部の末端を確かめ、2 回目からは、前に引いた断面から
 * 記録か頂点の体が変わったかもしれない末端だけを確かめ直す（頂点の表もその分だけ）。`cache` が途中でほかの根に使われて
 * いても（検出を止めているあいだに同じ束ねが別の確定を始めた形）、自分が最後に作った覚えへ戻してから続ける。ほかの根の
 * 覚えから続けると、変わっていない面に別の形のオブジェクトが返り、調べ直す歴上点が変わる。
 */
function terminalWalk(root: DomainRoot, cache: TerminalShapeCache): (time: TimePoint) => readonly TerminalShape[] {
  let last: { readonly slice: Slice; readonly entries: TerminalShapeCache['entries'] } | undefined;
  return (time) => {
    const slice = sliceAt(root, time);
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
 * 押した年より後の時刻の切れ目（読み込みの検査と同じ {@link distinctAnchorTimes}）と、その切れ目で
 * その編集の結果が効いているか（`reached`）。書き換えた錨の開始年だけでは足りない: 外の地物が後の年に
 * 現れるだけなら、押した年の錨がその年まで続いて重なる。効いていない切れ目では、どの履歴も確定済みと同じ
 * 錨を見ているので調べない。増えた重なりはそこで終わる。
 *
 * 切れ目には、書き換えた履歴の **確定済みの側の** 境目も入れる（B131 の審査 4）。存続期間の編集で終わりを
 * 外すと、元の終わりの年は結果の側の境目から消えるが、形の変わった面の顔ぶれはその年で変わる。そこを
 * 調べないと、調べ始める年がその年より前のとき、形の変わった面が 0 件の切れ目のまま後の年を「静か」と
 * 読んで飛ばす。この 2 つで、調べ始める年が最初に変わる年より前でも正しく動く。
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
    // 錨そのものが同じでも、効いている区間が動いていれば、その区間は確定済みと違う（B131。存続期間の
    // 編集は錨を作らず、開始・終わり・次の錨を動かすだけ）。区間まで同じ錨だけを飛ばす。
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
    // 確定済みの側で効いていた区間のうち、結果に同じ形で残らなかったものも見る（B131 の GPT の審査 1）。
    // 地物が存在しなくなる区間では、その地物は形の変わった面に入らないが、子が居なくなった上位領域が末端に
    // 戻り（`changedFeatureIdsAt`）、その上位領域が後の年に重なることがある。
    for (const [anchor, span] of priorSpans) if (!kept.has(anchor)) reach.push(span);
  }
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
 * 形を変える編集（輪郭の道具・頂点のドラッグ・面の移動・辺からの頂点の追加）の検出。
 * **形の変わった面の重なりが、確定済みの形より増えた組だけ** を競合にする（B97 / B98）。
 *
 * 形の変わらない面どうしの組は調べない（他の組の古い重なりで普通の穴あけやドラッグを止めない）。
 * 「形の変わった面」は結果の状態から決める（{@link changedFeatureIdsAt}）ので、共有頂点を動かして
 * 掴んでいない隣の面の辺が第三の面を横切る形も見る。増えたかどうかは組ごとに重なりの形を比べる:
 * 前からあった組でも、同じ相手へ別の所で重なったら止める（教訓 5.97。1 ビットの例外にしない）。
 * 全部の組を調べないので、実データでも確定が固まらない。
 *
 * `committedCache` は確定済みの形の覚え。試しの状態の覚え（`cache`）と分けるのは、1 つの覚えを
 * 交互に使うと毎回入れ替わって効かないため。確定済みの根はドラッグのあいだ変わらないので、
 * 2 回目からは全部当たる。
 */
export function introducedOverlapsDetector(committedCache: TerminalShapeCache): SpatialDetectorFor {
  return (access, proposal, cache) => {
    function* steps(resultState: DomainRoot): ProcessSteps<SpatialCheckResult> {
      const anchor = proposal.anchorTime;
      const committed = access.getRoot();
      const found = new Map<string, FoundOverlap>();
      /** `keep` に無い組の、続いている期間をこの切れ目で閉じる。 */
      const closeExcept = (keep: ReadonlySet<string>, time: TimePoint): void => {
        for (const [id, overlap] of found) {
          const last = overlap.spans[overlap.spans.length - 1]!;
          if (last.until === null && !keep.has(id)) last.until = time;
        }
      };
      // 前の切れ目の形と重なり。どちらの形も変わっていない組は調べ直さない（実データの切れ目はほとんどが
      // 遠くの地物の改名なので、切れ目ごとに全部の組を調べると確定が固まる）。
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
          // 次に効く切れ目は書き換えた履歴の錨の始まりなので、静かな切れ目とは読まれず、全部を調べ直す。
          closeExcept(new Set(), time);
          continue;
        }
        // 重なりが変わりえない切れ目は、全部の地物を組み立てない。前の切れ目の重なりが続いている。
        if (previous !== undefined && quiet?.(time, previousTime, previous) === true) {
          previousTime = time;
          continue;
        }
        previousTime = time;
        const involved = changedFeatureIdsAt(committed, resultState, time);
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
          // 一周の輪を持つ面が入る組は、2 つの重なりを別々に 1 周分へ切るので、同じ重なりでも丸めの片が残る。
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

/** 重なりの計算の区切りの列を、進みの段 `progress` に、調べている組の番号を足した列として進める。 */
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

/** 検出の途中の、組ごとの覚え。最初の年の重なりと名前を板に見せる。 */
interface FoundOverlap {
  readonly pair: OverlapPair;
  readonly names: (id: FeatureId) => string;
  /** 重なりが増えている期間（途切れたら次の期間）。`until` はその年から重ならない。 */
  readonly spans: { readonly from: TimePoint; until: TimePoint | null }[];
  readonly slices: TimePoint[];
  /** 増えた重なりが、どの切れ目でも座標の目盛りより細い片だけか（`板` に見せるのは最初の年の重なりなので、別に持つ）。 */
  belowGrid: boolean;
}

/** 1 つの切れ目の末端の形と、形の変わった面の重なり。 */
interface SliceOverlaps {
  readonly shapes: ReadonlyMap<FeatureId, GeoMultiPolygon>;
  readonly involved: ReadonlySet<FeatureId>;
  /** 形の変わった面の全部を囲む矩形。 */
  readonly involvedBox: BBox | undefined;
  readonly pairs: readonly OverlapPair[];
  /** この切れ目で調べ直した組（前の切れ目からそのまま続く組は入らない）。 */
  readonly fresh: ReadonlySet<string>;
}

function sameIds(a: ReadonlySet<FeatureId>, b: ReadonlySet<FeatureId>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * 切れ目 1 つの重なり（形の変わった面 `involved` を含む組）。形は覚え（`TerminalShapeCache`）から同じ
 * オブジェクトで返るので、前の切れ目と同一なら形も同じ。どちらの形も変わっていない組は前の結果を使う。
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
  if (involved.size === 0) return { shapes, involved, involvedBox: undefined, pairs: [], fresh: new Set() };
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
 * 形を囲む矩形。重なりの検出（`spatial/overlap.ts`）と同じ {@link seamContinuousShape} で連続の経度に開いて
 * から囲む（§5.107）。保存の座標をそのまま囲むと、継ぎ目をまたぐ面は反対側の半周を囲んでしまい、
 * その面の本当の場所を「遠い」と読む。
 */
function continuousBox(shape: GeoMultiPolygon): BBox | undefined {
  return seamContinuousShape(shape).bbox;
}

/** 面の形を囲む矩形（解決できなければ undefined。解決できない面は末端の形にならない）。 */
function leafBox(leaf: LeafFeature, store: VertexStore): BBox | undefined {
  const geometry = terminalShapeOf(leaf.shape, store);
  return geometry === undefined ? undefined : continuousBox(geometry.shape);
}

/**
 * 2 つの錨の同じ地物が、**形と所属** で同じか。形は面の輪（輪の種類・入れ子・引く頂点の並び）と、その頂点の
 * 座標。所属は上位領域（`parentId`）。名前や色だけを変えた記録は真。集約地物の下位領域の出入りは見ない（出入りする
 * 下位領域の側の記録も同じ切れ目で変わり、その所属の違いで偽になる）。
 * 重なり（末端の形と、どれが末端か）は、これが真の地物では変わらない。
 * 点と線は偽（呼ぶ側が種類ごとに扱う）。
 */
function sameShapeAndAffiliation(a: Feature, b: Feature, aStore: VertexStore, bStore: VertexStore): boolean {
  if (a.parentId !== b.parentId) return false;
  if (a.kind === FEATURE_KIND.Aggregate) return b.kind === FEATURE_KIND.Aggregate;
  return a.kind === FEATURE_KIND.Leaf && b.kind === FEATURE_KIND.Leaf && sameRecordedShape(a, aStore, b, bStore);
}

/**
 * 切れ目が、形の変わった面の重なりを変えないかを、全部の地物を組み立てずに決める口を作る。実データで
 * 切れ目を増やすのはほとんどが遠くの地物の改名なので、切れ目ごとに全部を組み立てると、後の年が 50 あれば
 * 確定 1 回が約 3.5 秒になる（実測）。真を返してよいのは、その切れ目で錨の変わる履歴がどれも
 *   - この編集で書き換えた履歴ではなく（書き換えたなら形の変わった面そのものが変わりうる）、
 *   - 形と所属が前の切れ目と同じか（{@link sameShapeAndAffiliation}。名前だけ変えた記録）、そうでなければ、
 *     変わった面が形の変わった面を囲む矩形に届かず、形の変わった面そのものでもその子でもない
 * ときだけ。迷ったら偽（全部を組み立てて調べる）。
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
      if (entry.end !== null) add(entry.end, history);
    }
    // 書き換えた履歴の確定済みの側の境目でも、形の変わった面の顔ぶれが変わりうる（`laterSlices` の注記）。
    const prior = priorById.get(history.featureId);
    if (prior === undefined || prior === history) continue;
    for (const entry of prior.series.entries) {
      add(entry.start, history);
      if (entry.end !== null) add(entry.end, history);
    }
  }
  return (time, previousTime, previous) => {
    const box = previous.involvedBox;
    const key = normalizeTime(time, calendar) as unknown as number;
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
        // 形と所属が前の切れ目と同じ地物（名前だけ変えた記録など）は、形の変わった面でも重なりを変えない。
        if (a !== undefined && b !== undefined && sameShapeAndAffiliation(a, b, beforeStore, nowStore)) continue;
        if (previous.involved.has(feature.id)) return false;
        if (feature.parentId !== undefined && previous.involved.has(feature.parentId)) return false;
        // 子が来る・去ると親が末端かどうかが変わり、親の形の重なりが消える・現れる（子は遠くてもよい）。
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
