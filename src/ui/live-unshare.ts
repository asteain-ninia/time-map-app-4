// 右クリックの［共有解除］を実行する。
//
// 確かめた持ち主の参照だけを外す。持ち主は同じ座標の新しい頂点を引き、ほかの地物は元の頂点を共有し
// 続ける。全部を別々にするには、持ち主ごとに繰り返す。選択は、持ち主の新しい頂点へ移す。
//
// 座標は変わらず、重なりも生まれないので、確定の検査（U13）は通さない。変更後の根を組み立て、
// 根を丸ごと入れ替える 1 つのコマンドとして記録する。
//
// 新しい ID は、いまの年だけでなくプロジェクト全体の ID と重ならないようにする。

import { pruneSelectionRenames } from '../domain/selection/selection-renames';
import {
  FEATURE_KIND,
  withLeafShape,
  withLineVertexIds,
  type Feature,
  type LeafFeature,
  type LineFeature,
} from '../domain/feature';
import { createShape, withRingVertexIds, type Ring } from '../domain/ring';
import {
  buildReverseIndex,
  containerKey,
  createSharedVertexState,
  referencesOf,
  unshareReference,
  SHARED_VERTEX_OUTCOME,
  type ShapeReference,
  type SharedVertexState,
} from '../domain/shared-vertex';
import { buildSnapshot, type FeatureSnapshot } from '../domain/editing/index';
import { createEditProposal, type EditProposal } from '../domain/consistency/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import {
  createStateSwapCommand,
  defineCommandKind,
  type Command,
} from '../domain/command/index';
import type { NextTargetPreference } from '../domain/selection/index';
import {
  type IdGeneratorState,
  type TimeSource,
} from '../domain/id-generator';
import type { FeatureId, RingId, VertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import type { TimePoint } from '../domain/time/time-point';
import { getVertex, type Vertex } from '../domain/vertex';

import { containersOf } from './map/shared-vertex-derivation';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

export interface UnshareIntent {
  /** 外す共有頂点（1 つ以上）。 */
  readonly vertexIds: ReadonlySet<VertexId>;
  /** 参照を外す持ち主。`null` なら何もしない。 */
  readonly ownerFeatureId: FeatureId | null;
}

/** 変更後の地物。{@link createEditProposal} に渡せる形。 */
export interface UnshareSnapshot {
  readonly featureId: FeatureId;
  readonly snapshot: FeatureSnapshot;
}

/** 共有解除の計画。外す共有頂点が無ければ `null` で、呼び出し側は何も記録しない。 */
export interface UnsharePlan {
  /** 持ち主の変更後の形（変わる地物は持ち主だけ）。 */
  readonly snapshots: readonly UnshareSnapshot[];
  readonly touchedFeatureIds: readonly FeatureId[];
  /** 持ち主が新しく引く頂点。 */
  readonly createdVertexIds: readonly VertexId[];
  /** 次の採番に渡す状態。 */
  readonly nextIdState: IdGeneratorState;
  readonly detachedPairs: readonly { readonly from: VertexId; readonly detached: VertexId }[];
}

/** 計画を作るときの根・年・採番。呼ぶたびに読む。 */
export interface UnshareContext {
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  readonly idState: IdGeneratorState;
  /** 採番に使う整数。 */
  readonly now: TimeSource;
  /** プロジェクト全体の ID。ほかの年にある ID とも重ならないように使う。 */
  readonly reservedVertexIds: ReadonlySet<string>;
}

/** 持ち主がその頂点を引いている参照。引いていなければ `null`（その頂点は飛ばす）。 */
function pickOwnerReference(
  refs: readonly ShapeReference[],
  ownerFeatureId: FeatureId,
): ShapeReference | null {
  return refs.find((r) => r.container.featureId === ownerFeatureId) ?? null;
}

/** やり直しても同じ結果になるよう、順序を決める。 */
function orderedTargets(
  vertexIds: ReadonlySet<VertexId>,
  index: ReadonlyMap<VertexId, readonly ShapeReference[]>,
): VertexId[] {
  const out: VertexId[] = [];
  for (const vid of index.keys()) {
    if (vertexIds.has(vid)) out.push(vid);
  }
  return out;
}

/** 変更後の共有頂点の状態から、地物の形を組み直す。 */
function rebuildFeature(feature: Feature, state: SharedVertexState): Feature {
  switch (feature.kind) {
    case FEATURE_KIND.Leaf:
      return rebuildLeaf(feature, state);
    case FEATURE_KIND.Line:
      return rebuildLine(feature, state);
    default:
      // 点と集約地物は、外す対象にならない。
      return feature;
  }
}

function rebuildLeaf(feature: LeafFeature, state: SharedVertexState): LeafFeature {
  const rings: Ring[] = feature.shape.rings.map((ring) => {
    const entry = state.containers.get(
      containerKey({ kind: 'ring', featureId: feature.id, ringId: ring.id as RingId }),
    );
    if (entry === undefined) return ring;
    return withRingVertexIds(ring, entry.vertexIds);
  });
  return withLeafShape(feature, createShape(rings));
}

function rebuildLine(feature: LineFeature, state: SharedVertexState): LineFeature {
  const entry = state.containers.get(containerKey({ kind: 'line', featureId: feature.id }));
  return entry === undefined ? feature : withLineVertexIds(feature, entry.vertexIds);
}

/** 共有解除の計画を作る。持ち主が分からないか、指定の頂点がこの年に共有されていなければ `null`。 */
export function buildUnsharePlan(ctx: UnshareContext, intent: UnshareIntent): UnsharePlan | null {
  const owner = intent.ownerFeatureId;
  if (owner === null || intent.vertexIds.size === 0) return null;

  const root = ctx.getRoot();
  const time = ctx.getTime();
  const features = featuresAt(root, time);
  const vertices = verticesAt(root, time);

  const state0 = createSharedVertexState(vertices, containersOf(features));
  const index0 = buildReverseIndex(state0);

  // 持ち主が参照していて、2 つ以上の参照がある頂点だけを選ぶ。解除するたびに書き換わるのは自身の
  // 位置だけなので、参照は順に処理できる。
  const detach: { readonly vertexId: VertexId; readonly reference: ShapeReference }[] = [];
  for (const vid of orderedTargets(intent.vertexIds, index0)) {
    const refs = referencesOf(state0, vid, index0);
    if (refs.length < 2) continue;
    const ownerRef = pickOwnerReference(refs, owner);
    if (ownerRef === null) continue;
    detach.push({ vertexId: vid, reference: ownerRef });
  }
  if (detach.length === 0) return null;

  // 順に外し、採番の状態を次へ渡す。
  let state = state0;
  let idState = ctx.idState;
  const createdVertexIds: VertexId[] = [];
  const detachedPairs: { from: VertexId; detached: VertexId }[] = [];
  const createdByFeature = new Map<FeatureId, VertexId[]>();
  const touchedFeatureOrder: FeatureId[] = [];
  for (const { vertexId, reference } of detach) {
    const res = unshareReference(state, vertexId, reference, idState, ctx.now, {
      reservedIds: ctx.reservedVertexIds,
    });
    if (res.result.status !== SHARED_VERTEX_OUTCOME.Applied || res.newVertexId === undefined) {
      continue; // 座標は変わらないので、ふつうは断られない。
    }
    state = res.result.state;
    idState = res.idState;
    createdVertexIds.push(res.newVertexId);
    detachedPairs.push({ from: vertexId, detached: res.newVertexId });
    const fid = reference.container.featureId;
    const list = createdByFeature.get(fid);
    if (list === undefined) {
      createdByFeature.set(fid, [res.newVertexId]);
      touchedFeatureOrder.push(fid);
    } else {
      list.push(res.newVertexId);
    }
  }
  if (createdVertexIds.length === 0) return null;

  // 持ち主の変更後の形と、新しく引く頂点を取り出す。
  const snapshots: UnshareSnapshot[] = [];
  for (const fid of touchedFeatureOrder) {
    const feature0 = featureByIdAt(root, time, fid);
    if (feature0 === undefined) continue;
    const feature1 = rebuildFeature(feature0, state);
    const newBodies: Vertex[] = [];
    for (const vid of createdByFeature.get(fid) ?? []) {
      const body = getVertex(state.vertices, vid);
      if (body !== undefined) newBodies.push(body);
    }
    snapshots.push({
      featureId: fid,
      snapshot: buildSnapshot({ feature: feature1, vertices: newBodies }),
    });
  }
  if (snapshots.length === 0) return null;

  return {
    snapshots,
    touchedFeatureIds: snapshots.map((s) => s.featureId),
    createdVertexIds,
    detachedPairs,
    nextIdState: idState,
  };
}

const UNSHARE_COMMIT_KIND = defineCommandKind('u36-unshare-commit');

/** App から受け取る処理。 */
export interface UnsharePorts {
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  readonly getIdState: () => IdGeneratorState;
  readonly now: TimeSource;
  /** プロジェクト全体の ID。 */
  readonly getReservedVertexIds: () => ReadonlySet<string>;
  /** 地物 1 つ分の変更を根に当てる。履歴には残さない。 */
  readonly applyProposal: (
    root: DomainProject,
    proposal: EditProposal<FeatureSnapshot>,
  ) => DomainProject;
  /** 1 回の取り消しの単位として記録し、選択を見直す。 */
  readonly recordCommit: (
    command: Command<DomainProject>,
    preference: NextTargetPreference,
  ) => boolean | void;
  readonly onDetached?: (pairs: UnsharePlan['detachedPairs']) => void;
  /** 採番の状態を、この処理で使った分だけ進める。 */
  readonly onIdStateAdvanced?: (next: IdGeneratorState) => void;
}

/**
 * 根を全体ごと入れ替えるコマンドと、その結果を作成する。元の頂点はほかの地物が参照しているため、
 * 消えるものは無い。
 */
function buildUnshareCommand(
  baseline: DomainProject,
  finalState: DomainProject,
  plan: UnsharePlan,
): { readonly command: Command<DomainProject>; readonly result: CommandResult } {
  const survived = new Set<FeatureId>(plan.touchedFeatureIds);
  const created = new Set<VertexId>(plan.createdVertexIds);

  const forward: CommandResult = createCommandResult({ survived, created });
  return {
    command: createStateSwapCommand(UNSHARE_COMMIT_KIND, UI_COMMAND_LABEL.Unshare, baseline, finalState, forward),
    result: forward,
  };
}

/** 持ち主の頂点の選択を、新しい頂点へ移すための指定。 */
function unshareRemapPreference(
  ownerFeatureId: FeatureId,
  createdVertexIds: readonly VertexId[],
): NextTargetPreference {
  if (createdVertexIds.length === 0) return {};
  return { vertexSelection: { ownerFeatureId, vertexIds: new Set(createdVertexIds) } };
}

/** 共有解除を実行し、1 回の取り消しの単位として記録する。することが無ければ `null` を返す。 */
export function runUnshare(intent: UnshareIntent, ports: UnsharePorts): CommandResult | null {
  const plan = buildUnsharePlan(
    {
      getRoot: ports.getRoot,
      getTime: ports.getTime,
      idState: ports.getIdState(),
      now: ports.now,
      reservedVertexIds: ports.getReservedVertexIds(),
    },
    intent,
  );
  if (plan === null) return null;

  const baseline = ports.getRoot();
  const time = ports.getTime();
  let finalState = baseline;
  for (const { featureId, snapshot } of plan.snapshots) {
    finalState = ports.applyProposal(finalState, createEditProposal(featureId, time, snapshot));
  }

  // 選択を引き継ぐための頂点の対応を、同じ履歴の単位に記録する。
  finalState = pruneSelectionRenames({
    ...finalState,
    selectionRenames: [
      ...(finalState.selectionRenames ?? []),
      ...plan.detachedPairs.map(({ from, detached }) => ({
        ownerFeatureId: intent.ownerFeatureId!, at: time, from, to: detached,
      })),
    ],
  });
  const { command, result } = buildUnshareCommand(baseline, finalState, plan);
  ports.onIdStateAdvanced?.(plan.nextIdState);

  // 計画があるので、持ち主は null ではない。
  const preference = unshareRemapPreference(intent.ownerFeatureId!, plan.createdVertexIds);
  if (ports.recordCommit(command, preference) !== false) ports.onDetached?.(plan.detachedPairs);
  return result;
}
