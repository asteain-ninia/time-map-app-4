// ［動かす］で集約地物をドラッグするときの計画を、地図側の処理へ渡す唯一の窓口である（所有者の裁定
// 2026-11-01）。
//
// 分類処理そのものは中核の `planAggregateMove` が担う。このモジュールは、その年に存在する地物を
// 渡すことと、計画のキャッシュだけを持つ。計画処理はすべての地物の参照を 1 回走査する（実データで約
// 10 万件）。ドラッグ中は毎フレーム参照されるため、同じ地物の並びと同じ集約地物であれば再
// 計算しない。`featuresAt` はルートと年の組が同じなら同じ配列を返すので、配列の同一性をキーにすれば
// 古い計画を返すことはない（読み方は `live-lookup.ts` のキャッシュと同じである）。

import type { EditProposal } from '../../domain/consistency/index';
import { applyEditProposal, reportVertexAddCarry, reportVertexCarryForward } from '../../domain/editing/apply-proposal';
import type { FeatureSnapshot } from '../../domain/editing/edit-flow';
import { vertexRenamesOfCommit } from '../../domain/editing/join-placed-corners';
import { planAggregateMove, type AggregateMovePlan } from '../../domain/editing/move';
import { FEATURE_KIND, referencedVertexIds } from '../../domain/feature';
import type { FeatureId, VertexId } from '../../domain/ids';
import { liesMidEdge } from '../../domain/knife/split-geometry';
import type { DomainProject } from '../../domain/persistence/index';
import type { Shape } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../../domain/vertex';
import { vertexCoordKey } from '../../domain/vertex-weld';
import { existingFeaturesAt, featureByIdAt, featuresAt, verticesAt } from '../live-lookup';
import { changedAnchorEntries } from '../../domain/editing/changed-anchor-entries';
import { sameLeafCoordinates, sameLeafShape } from '../same-records';
import { APP_STRINGS } from '../shell/strings';
import { formatTimePoint } from '../timeline/time-display';

/**
 * ドラッグ中の移動計画と、プレビューを描くのに必要な頂点だけの表。全頂点を毎フレームコピーしない。
 */
export interface LiveAggregateMove {
  readonly plan: AggregateMovePlan;
  readonly vertices: VertexStore;
}

let memo: {
  readonly features: readonly unknown[];
  readonly store: VertexStore;
  readonly featureId: FeatureId;
  readonly value: LiveAggregateMove | undefined;
} | null = null;

/**
 * `featureId` が `time` に存在する集約地物であれば、その移動計画を返す。
 * そうでなければ undefined を返す。
 */
export function aggregateMoveAt(
  root: DomainProject,
  time: TimePoint,
  featureId: FeatureId,
): LiveAggregateMove | undefined {
  const features = featuresAt(root, time);
  const store = verticesAt(root, time);
  if (memo?.features === features && memo.store === store && memo.featureId === featureId) {
    return memo.value;
  }
  const value = features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Aggregate)
    ? build(featureId, features, store)
    : undefined;
  memo = { features, store, featureId, value };
  return value;
}

function build(
  featureId: FeatureId,
  features: Parameters<typeof planAggregateMove>[1],
  store: VertexStore,
): LiveAggregateMove {
  const plan = planAggregateMove(featureId, features);
  const bodies: Vertex[] = [];
  for (const id of [...plan.movingVertexIds, ...plan.fixedVertexIds]) {
    const body = getVertex(store, id);
    if (body !== undefined) bodies.push(body);
  }
  return { plan, vertices: createVertexStore(bodies) };
}

/** 集約地物を移動して確定した際の、実際の結果の件数。 */
export interface AggregateMoveResult {
  /** 動いて、重なりの解決で削られなかった下位領域の数。 */
  readonly movedLeafCount: number;
  /** 重なりの解決で形を削られた下位領域の数。 */
  readonly trimmedLeafCount: number;
  /** 移動しなかった共有頂点のうち、確定後の形状がまだ参照している数。 */
  readonly fixedVertexCount: number;
}

/** 重なりの解決を通らない確定の結果。計画どおりの値になる。 */
export function directAggregateMoveResult(plan: AggregateMovePlan): AggregateMoveResult {
  return {
    movedLeafCount: plan.movedLeafCount,
    trimmedLeafCount: 0,
    fixedVertexCount: plan.fixedVertexIds.length,
  };
}

/**
 * 集約地物を動かす提案を、重なりの解決を通さずに適用した試行用のルートである（確定の検査で重なりが
 * 検出された時点の形状）。{@link resolvedAggregateMoveResult} はこのルートと、
 * 解決を経て確定したルートを比較する。確定処理が試行用のルートを作るのと同じ関数
 * （`applyEditProposal`）を使う。
 */
export function aggregateMoveTrial(
  before: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
): DomainProject {
  return applyEditProposal(before, proposal, getCalendar(before.settings.calendarId));
}

/**
 * 重なりの解決を通った確定の結果を、移動だけを適用した試行用のルート `moved`
 * （{@link aggregateMoveTrial}）と、解決後のルート `after` から集計する。
 * 頂点が移動するだけなら面の `shape` は同じオブジェクトのままであり、解決処理が削ると新しい `shape`
 * になる。押した年だけでなく、書き換わった後の年の歴史の錨も検査する。
 * 後の年にだけ重なる相手がいる場合、その年から削られることがあるためである。
 *
 * 比較対象は、ドラッグ前のルートではなく移動後の試行用のルートにする（GPT の審査の指摘）。
 * ドラッグ前のルートと比較すると、移動した頂点が削りによって偶然ドラッグ前の座標へ戻ったときに
 * （移動した角が削られて、ドラッグ前と同じ場所にある相手の角に揃う場合）、削られた形状を「同じ
 * 場所で頂点を付け替えただけ」と誤認し、削った件数から落としてしまう。
 *
 * 優先した面の `shape` も新しくなる場合がある。削られた面の角が優先した面の辺の途中に乗ると、
 * 解決処理はその辺にも同じ頂点を入れて共有頂点にする（B198。
 * `consistency-resolution.ts` の `shareTrimmedCorners`）。
 * リングの数と元の頂点の並びが同じで、増えた頂点がすべて元の辺の途中に乗っているだけなら、
 * 形状は削られていないので件数に含めない（{@link onlyMidEdgeInsertions}）。
 * また、重なりの解決で削った面の角が相手の角に揃うと、その角を使っていたほかの面情報の頂点も、
 * 同じ座標にある相手の頂点へ付け替わる（所有者の答え 2026-12-10。`applyWeldSnap`）。
 * 元の頂点が同じ座標の別の頂点に替わっただけの場合も、元の頂点が残っているとみなす。
 */
export function resolvedAggregateMoveResult(
  moved: DomainProject,
  after: DomainProject,
  time: TimePoint,
  plan: AggregateMovePlan,
): AggregateMoveResult {
  const leafIds = new Set<FeatureId>(plan.leaves.map((leaf) => leaf.id));
  const trimmed = new Set<FeatureId>();
  for (const { entry } of changedAnchorEntries(moved, after)) {
    for (const feature of entry.anchor.snapshot.features) {
      if (!leafIds.has(feature.id) || feature.kind !== FEATURE_KIND.Leaf || trimmed.has(feature.id)) continue;
      const prior = featureByIdAt(moved, entry.start, feature.id);
      if (
        prior === undefined ||
        prior.kind !== FEATURE_KIND.Leaf ||
        (prior.shape !== feature.shape &&
          !onlyMidEdgeInsertions(
            prior.shape,
            feature.shape,
            verticesAt(moved, entry.start),
            verticesAt(after, entry.start),
          ))
      ) {
        trimmed.add(feature.id);
      }
    }
  }
  const moving = new Set<VertexId>(plan.movingVertexIds);
  const movedLeafCount = plan.leaves.filter(
    (leaf) => !trimmed.has(leaf.id) && referencedVertexIds(leaf).some((id) => moving.has(id)),
  ).length;
  const cited = new Set<VertexId>();
  for (const feature of featuresAt(after, time)) {
    if (leafIds.has(feature.id)) for (const id of referencedVertexIds(feature)) cited.add(id);
  }
  return {
    movedLeafCount,
    trimmedLeafCount: trimmed.size,
    fixedVertexCount: plan.fixedVertexIds.filter((id) => cited.has(id)).length,
  };
}

/**
 * `next` が `prior` のリングの辺の途中に頂点を入れただけの形状かどうかを判定する。
 * リングの数が同じで、リングごとに元の頂点が同じ順序ですべて残り、増えた頂点がどれも挟まれている
 * 元の 2 頂点を結ぶ辺の途中に乗っているかを調べる。判定には分割の切り口と同じ `liesMidEdge` を
 * 使う。削り処理は面積を減らすため、元の頂点を落とすか、元の辺から外れた角を作るか、
 * リングを追加するかのいずれかになり、この形にはならない。
 *
 * 元の頂点が、同じ座標（溶接と同じ量子化キー `vertexCoordKey`）にある別の頂点へ付け
 * 替わっただけなら、その頂点は残っているとみなす（重なりの解決での付け替え。`applyWeldSnap`）。
 * 座標は、元の頂点については移動だけを適用した試行用のルートのその年の頂点ストア `priorStore` で、
 * 新しい頂点については確定後のその年の頂点ストア `nextStore` で取得する。
 */
function onlyMidEdgeInsertions(prior: Shape, next: Shape, priorStore: VertexStore, nextStore: VertexStore): boolean {
  if (prior.rings.length !== next.rings.length) return false;
  return prior.rings.every((ring, i) =>
    ringOnlyGainsMidEdge(ring.vertexIds, next.rings[i]!.vertexIds, priorStore, nextStore),
  );
}

function ringOnlyGainsMidEdge(
  prior: readonly VertexId[],
  next: readonly VertexId[],
  priorStore: VertexStore,
  nextStore: VertexStore,
): boolean {
  if (prior.length === 0) return next.length === 0;
  const original = new Set(prior);
  // 付け替わった元の頂点を特定する。`next` に含まれない元の頂点を座標キーで引けるようにする。
  // 同じキーの元の頂点が 2 つ以上ある場合はどちらの付け替えか決められないため、参照対象にしない。
  const kept = new Set(next);
  const missingByKey = new Map<string, VertexId | null>();
  for (const id of prior) {
    if (kept.has(id)) continue;
    const v = getVertex(priorStore, id);
    if (v === undefined) continue;
    const key = vertexCoordKey(v.coordinate);
    missingByKey.set(key, missingByKey.has(key) ? null : id);
  }
  const used = new Set<VertexId>();
  const asPrior = next.map((id) => {
    if (original.has(id)) return id;
    const v = getVertex(nextStore, id);
    const replaced = v === undefined ? undefined : missingByKey.get(vertexCoordKey(v.coordinate));
    if (replaced === undefined || replaced === null || used.has(replaced)) return id;
    used.add(replaced);
    return replaced;
  });
  const coordinateOf = (id: VertexId) => (getVertex(nextStore, id) ?? getVertex(priorStore, id))?.coordinate;
  const start = asPrior.indexOf(prior[0]!);
  if (start < 0) return false;
  const between: VertexId[] = [];
  let p = 0;
  for (let k = 1; k <= asPrior.length; k += 1) {
    const id = asPrior[(start + k) % asPrior.length]!;
    if (!original.has(id)) {
      between.push(id);
      continue;
    }
    const q = (p + 1) % prior.length;
    if (id !== prior[q]) return false;
    const a = coordinateOf(prior[p]!);
    const b = coordinateOf(prior[q]!);
    if (a === undefined || b === undefined) return false;
    for (const added of between) {
      const v = getVertex(nextStore, added);
      if (v === undefined || !liesMidEdge(v.coordinate, a, b)) return false;
    }
    between.length = 0;
    p = q;
  }
  return p === 0;
}

/** ドラッグの確定が、より新しい年の記録にも反映されたこと。`added` は、辺への頂点の追加（それ以外は移動）。 */
export interface CarriedEdit {
  readonly from: TimePoint;
  readonly to: TimePoint;
  readonly anchorCount: number;
  readonly added?: true;
}

/** 提案を確定した記録 `after` で、番号が替わった頂点の対応（{@link vertexRenamesOfCommit}）。 */
export const committedVertexRenames = (after: DomainProject, { snapshot, anchorTime }: EditProposal<FeatureSnapshot>): ReadonlyMap<VertexId, VertexId> | undefined =>
  vertexRenamesOfCommit(snapshot, after, anchorTime, getCalendar(after.settings.calendarId));

/** 確定する提案が、より新しい年の記録を何件書き換えるか。`before` は編集の前の記録。0 件なら null。 */
export function carriedEditOf(
  before: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  stillChanged?: (featureId: FeatureId, start: TimePoint) => boolean,
): CarriedEdit | null {
  const added = proposal.snapshot.edgeInsert !== undefined;
  const report = (added ? reportVertexAddCarry : reportVertexCarryForward)(
    before,
    proposal,
    getCalendar(before.settings.calendarId),
    stillChanged,
  );
  if (report.anchorCount === 0 || report.firstStart === null) return null;
  return {
    from: proposal.anchorTime,
    to: report.firstStart,
    anchorCount: report.anchorCount,
    ...(added ? { added } : {}),
  };
}

/** 重なりの解決で元の輪郭に戻った錨を、移動・追加が反映された件数から外す（B689）。 */
export function resolvedVertexCarryForward(
  before: DomainProject,
  after: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
): CarriedEdit | null {
  const explicitTopologyEdit = proposal.snapshot.sharePair !== undefined || proposal.snapshot.edgeInsert !== undefined;
  return carriedEditOf(before, proposal, (id, at) => {
    const [was, now] = [before, after].map((root) => existingFeaturesAt(root, at).find((f) => f.id === id));
    if (was?.kind !== FEATURE_KIND.Leaf || now?.kind !== FEATURE_KIND.Leaf) return true;
    const prior = verticesAt(before, at);
    const next = verticesAt(after, at);
    // 吸着・辺への追加は頂点の番号・共有も意味を持つ。それ以外の移動だけ、解決のための再採番で同じ
    // 輪郭に戻った形を反映なしと見なす。
    return explicitTopologyEdit
      ? !sameLeafShape(was, prior, now, next)
      : !sameLeafCoordinates(was, prior, now, next);
  });
}

/**
 * 頂点や面を移動して確定したときに添える文言。直接の確定と重なりの解決を経た確定が同じ関数を
 * 通るため、表示内容が揃う。`carried` はより新しい年の記録へ引き継いだ本数であり、引き継ぎが
 * 無ければ null。
 */
export function editCommitNote(
  aggregate: AggregateMoveResult | null,
  carried: CarriedEdit | null,
): string {
  const parts: string[] = [];
  if (aggregate !== null) {
    parts.push(APP_STRINGS.moveAggregateDone(aggregate.movedLeafCount, aggregate.fixedVertexCount));
    if (aggregate.trimmedLeafCount > 0) parts.push(APP_STRINGS.moveAggregateTrimmed(aggregate.trimmedLeafCount));
  }
  if (carried !== null) {
    parts.push(
      (carried.added === true ? APP_STRINGS.vertexAddCarriedForwardSentence : APP_STRINGS.vertexCarriedForwardSentence)(
        formatTimePoint(carried.from),
        formatTimePoint(carried.to),
        carried.anchorCount,
      ),
    );
  }
  return parts.join('');
}

/** ドラッグして離したのに移動できないときの理由。移動できる場合は null。 */
export const AGGREGATE_MOVE_BLOCK = {
  /** その年に下位領域が 1 つも存在しない。 */
  NoLeaves: 'no-leaves',
  /** 下位領域の頂点がすべて外部の地物と共有されている。 */
  AllFixed: 'all-fixed',
} as const;
export type AggregateMoveBlock = (typeof AGGREGATE_MOVE_BLOCK)[keyof typeof AGGREGATE_MOVE_BLOCK];

export function aggregateMoveBlock(plan: AggregateMovePlan): AggregateMoveBlock | null {
  if (plan.leaves.length === 0) return AGGREGATE_MOVE_BLOCK.NoLeaves;
  if (plan.movingVertexIds.length === 0) return AGGREGATE_MOVE_BLOCK.AllFixed;
  return null;
}
