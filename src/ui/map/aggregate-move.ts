// ［動かす］で集約地物を引くときの計画を、地図の結線へ渡す 1 か所（所有者の裁定 2026-11-01）。
//
// 分類そのものは中核の `planAggregateMove`。ここはその年に居る地物を渡すのと、計画の覚えだけを持つ。
// 計画は全部の地物の参照を 1 回見る（実データで約 10 万件）。引いている間は毎コマ読むので、同じ地物の
// 並びと同じ集約地物なら計算し直さない。`featuresAt` は (根, 年) が同じなら同じ配列を返すので、
// 配列の同一性を鍵にすれば古い計画を返さない（読み方は `live-lookup.ts` の覚えと同じ）。

import type { EditProposal } from '../../domain/consistency/index';
import { applyEditProposal } from '../../domain/editing/apply-proposal';
import type { FeatureSnapshot } from '../../domain/editing/edit-flow';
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
import { featuresAt, verticesAt } from '../live-lookup';
import { APP_STRINGS } from '../shell/strings';

/** 引いている間の計画と、下書きを描くのに要る頂点だけの表（全部の頂点を毎コマ写さない）。 */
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

/** `featureId` が `time` に居る集約地物なら、その計画を返す。そうでなければ undefined。 */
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

/** 集約地物を動かした確定の、実際の結果の数。 */
export interface AggregateMoveResult {
  /** 動いて、重なりの解決で削られなかった下位領域の数。 */
  readonly movedLeafCount: number;
  /** 重なりの解決で形を削られた下位領域の数。 */
  readonly trimmedLeafCount: number;
  /** 動かさなかった共有頂点のうち、確定の形がまだ引いている数。 */
  readonly fixedVertexCount: number;
}

/** 重なりの解決を通らない確定の結果（計画のとおり）。 */
export function directAggregateMoveResult(plan: AggregateMovePlan): AggregateMoveResult {
  return {
    movedLeafCount: plan.movedLeafCount,
    trimmedLeafCount: 0,
    fixedVertexCount: plan.fixedVertexIds.length,
  };
}

/**
 * 集約地物を動かす提案を、重なりの解決を通さずに当てた試しの根（確定の検査が重なりを見つけたときの形）。
 * {@link resolvedAggregateMoveResult} はこれと、解決を通って確定した根を比べる。確定の束ねが試しの根を作るのと
 * 同じ 1 本（`applyEditProposal`）。
 */
export function aggregateMoveTrial(
  before: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
): DomainProject {
  return applyEditProposal(before, proposal, getCalendar(before.settings.calendarId));
}

/**
 * 重なりの解決を通った確定の結果を、移動だけを当てた試しの根 `moved`（{@link aggregateMoveTrial}）と、解決の後の
 * 根 `after` から数える。頂点が動くだけなら面の `shape` は同じオブジェクトのままで、解決が削ると新しい `shape`
 * になる。押した年だけでなく、書き換わった後の年の錨も見る（後の年にだけ重なる相手のために、その年から削る
 * ことがある）。
 *
 * 比べる相手は、引く前の根ではなく移動の後の試しの根にする（GPT の審査の指摘）。引く前の根と比べると、動いた
 * 頂点が削りで引く前の座標へたまたま戻ったとき（動いた角が削られて、引く前と同じ場所にある相手の角に揃う）、
 * 削った形を「同じ場所で頂点を付け替えただけ」と読み、削った数から落とす。
 *
 * 優先した面の `shape` も新しくなることがある: 削った面の角が優先した面の辺の途中に乗ると、解決はその辺にも
 * 同じ頂点を入れて共有頂点にする（B198。`consistency-binding.ts` の `shareTrimmedCorners`）。輪の数と元の
 * 頂点の並びが同じで、増えた頂点がどれも元の辺の途中に乗っているだけなら、形は削られていないので数えない
 * （{@link onlyMidEdgeInsertions}）。重なりの解決で削った面の角が相手の角に揃うと、その角を使っていたほかの面情報の
 * 頂点も、同じ座標にある相手の頂点へ付け替わる（所有者の答え 2026-12-10。`applyWeldSnap`）。元の頂点が同じ座標の
 * 別の頂点に替わっただけなら、それも元の頂点が残っていると読む。
 */
export function resolvedAggregateMoveResult(
  moved: DomainProject,
  after: DomainProject,
  time: TimePoint,
  plan: AggregateMovePlan,
): AggregateMoveResult {
  const leafIds = new Set<FeatureId>(plan.leaves.map((leaf) => leaf.id));
  const trimmed = new Set<FeatureId>();
  const movedById = new Map(moved.histories.map((h) => [h.featureId, h]));
  for (const history of after.histories) {
    const priorHistory = movedById.get(history.featureId);
    if (priorHistory === history) continue;
    const priorAnchors = new Set(priorHistory?.series.entries.map((e) => e.anchor) ?? []);
    for (const entry of history.series.entries) {
      if (priorAnchors.has(entry.anchor)) continue;
      for (const feature of entry.anchor.snapshot.features) {
        if (!leafIds.has(feature.id) || feature.kind !== FEATURE_KIND.Leaf || trimmed.has(feature.id)) continue;
        const prior = featuresAt(moved, entry.start).find((f) => f.id === feature.id);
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
 * `next` が `prior` の輪の辺の途中に頂点を入れただけの形か。輪の数が同じで、輪ごとに元の頂点が同じ巡りで
 * 全部残り、増えた頂点はどれも、挟んでいる元の 2 頂点を結ぶ辺の途中に乗っている（判定は分割の切り口と同じ
 * `liesMidEdge`）。削りは面積を減らすので、元の頂点を落とすか、元の辺から外れた角を作るか、輪を足すかのどれかに
 * なり、この形にはならない。
 *
 * 元の頂点が、同じ座標（溶接と同じ量子化の鍵 `vertexCoordKey`）にある別の頂点へ付け替わっただけなら、その頂点は
 * 残っていると読む（重なりの解決の付け替え。`applyWeldSnap`）。座標は、元の頂点は移動だけを当てた試しの根の
 * その年の頂点 `priorStore`、新しい頂点は確定した後のその年の頂点 `nextStore` で引く。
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
  // 付け替わった元の頂点: next に居ない元の頂点を、その座標の鍵で引けるようにする（同じ鍵の元の頂点が 2 つ以上なら
  // どちらの付け替えか決められないので引かない）。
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

/**
 * 頂点や面を動かした確定に添える文。直接の確定と重なりの解決を通った確定が同じ 1 本を通るので、言うことが
 * 揃う。`carried` は後の年の記録へ引き継いだ本数（無ければ null）。
 */
export function editCommitNote(
  aggregate: AggregateMoveResult | null,
  carried: { readonly fromYear: number; readonly toYear: number; readonly anchorCount: number } | null,
): string {
  const parts: string[] = [];
  if (aggregate !== null) {
    parts.push(APP_STRINGS.moveAggregateDone(aggregate.movedLeafCount, aggregate.fixedVertexCount));
    if (aggregate.trimmedLeafCount > 0) parts.push(APP_STRINGS.moveAggregateTrimmed(aggregate.trimmedLeafCount));
  }
  if (carried !== null) {
    parts.push(APP_STRINGS.vertexCarriedForwardSentence(carried.fromYear, carried.toYear, carried.anchorCount));
  }
  return parts.join('');
}

/** 引いて離したのに動かせないときの理由。動かせるなら null。 */
export const AGGREGATE_MOVE_BLOCK = {
  /** その年に下位領域が 1 つも居ない。 */
  NoLeaves: 'no-leaves',
  /** 下位領域の頂点が全部、外の地物と共有している。 */
  AllFixed: 'all-fixed',
} as const;
export type AggregateMoveBlock = (typeof AGGREGATE_MOVE_BLOCK)[keyof typeof AGGREGATE_MOVE_BLOCK];

export function aggregateMoveBlock(plan: AggregateMovePlan): AggregateMoveBlock | null {
  if (plan.leaves.length === 0) return AGGREGATE_MOVE_BLOCK.NoLeaves;
  if (plan.movingVertexIds.length === 0) return AGGREGATE_MOVE_BLOCK.AllFixed;
  return null;
}
