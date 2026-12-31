// 合体（結合）の編集案を組み立てる。確定は `editing/apply-merge-proposal.ts` が行う。
//
// 対象が下位領域を持つかどうかで、3 通りに分ける。種別ラベルは表示だけに使うもので、判定に使わない。
//
// - 末端地物だけ: 形を合わせた末端地物を 1 つ作る。離れた土地は飛び地として残す。
// - 集約地物だけ: 直接の下位領域を全部、新しい集約地物 1 つの下へ移す。元の集約地物は消える。
//   直轄領は、案では元のまま並ぶ。1 つにまとめるには、より新しい年の記録も要るので、確定の処理が
//   行う（`result-direct-domain.ts`）。
// - 混在: 集約地物の下位領域と末端地物を、新しい集約地物 1 つの下へ移す。末端地物は消えない。
//
// 渡された地物と頂点は書き換えない。断るときは何も変えずに理由を返す。

import { createBasicAttributes, envelopeOfPeriods, type ColorInfo } from '../attributes';
import {
  commonUserOptionalOf,
  createAggregateFeature,
  createLeafFeature,
  newFeatureOptional,
  pruneVertexStore,
  withParentId,
  isDirectDomainLeaf,
  isAreaFeature,
  type Feature,
  type LeafFeature,
  type NewFeatureProperties,
  type OptionalCommonFields,
} from '../feature';
import { buildForest, directChildIds, hasChildren, type Forest } from '../hierarchy/forest';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type ShapeToolIdPorts } from '../ids';
import type { Vertex, VertexStore } from '../vertex';
import type { VertexRemap } from '../shared-vertex';
import { REUSE_ALWAYS, type VertexReuseCheck } from '../vertex-reuse';
import { createEditProposal, type EditProposal } from '../consistency/index';
import type { TimePoint } from '../time/time-point';
import { PARENT_DECISION, type ParentDecision } from '../affiliation/decision';
import { attemptDirectDomain, type DirectDomainRefusal } from '../affiliation/direct-domain-attempt';
import type { CarryAcrossAbsence } from '../affiliation/parent-carry';
import { affiliationRejectMessage } from '../affiliation/messages';
import { mergeParentVerdict } from './candidates';
import { PROPERTY_DECISION, type PropertyDecision } from './decision';
import { uniteLeafShapes, type LeafUnion } from './leaf-union';
import type { NeighbourBorders } from './neighbour-borders';
import {
  MERGE_REJECT,
  validateMergePreconditions,
  type MergeRejectKind,
} from './precondition';
import {
  MSG_MERGE_INHERIT_SOURCE,
  MSG_MERGE_INTERNAL,
  MSG_MERGE_LONG_EDGE,
  MSG_MERGE_OPERATION_NAME,
  MSG_MERGE_UNION_REJECTED,
  mergeRejectMessage,
} from './messages';

export const MERGE_KIND = {
  LeafOnly: 'leaf-only',
  AggregateOnly: 'aggregate-only',
  Mixed: 'mixed',
} as const;

export type MergeKind = (typeof MERGE_KIND)[keyof typeof MERGE_KIND];

/** 結合対象の種別の構成を、下位領域を持つかどうかで決める。 */
export function classifyMerge(forest: Forest, targetIds: readonly FeatureId[]): MergeKind {
  let hasLeaf = false;
  let hasAggregate = false;
  for (const id of targetIds) {
    if (hasChildren(forest, id)) hasAggregate = true;
    else hasLeaf = true;
  }
  if (hasAggregate && hasLeaf) return MERGE_KIND.Mixed;
  if (hasAggregate) return MERGE_KIND.AggregateOnly;
  return MERGE_KIND.LeafOnly;
}

export const MERGE_STATUS = {
  Proposal: 'proposal',
  Rejected: 'rejected',
} as const;

/** 合体（結合）の編集案。検証を通った変更の全部を持つ。 */
export interface MergeProposal {
  readonly mergeKind: MergeKind;
  /** 結合対象。重複を除いた入力順。 */
  readonly targetIds: readonly FeatureId[];
  /** 結果地物の新しい id。 */
  readonly resultFeatureId: FeatureId;
  /** 合体した後の地物の全部。消える地物は除き、新しい地物は末尾に置く。 */
  readonly nextFeatures: readonly Feature[];
  /** 合体した後の地物が参照する頂点の全部。 */
  readonly nextVertices: VertexStore;
  /** 結果地物と、新しく作る上位領域の id。やり直しで採番し直さないよう、ここに記録する。 */
  readonly createdIds: readonly FeatureId[];
  /** 結果地物に入って消える地物の id。 */
  readonly deletedIds: readonly FeatureId[];
  /**
   * 結果地物の下へ移って続く地物の id。下位領域を全部失う上位領域は、記録が変わらないので含まない。
   * 削除もせず、その年に存在しないことは読む側が決める（`hierarchy/existence.ts`）。
   */
  readonly survivedTouchedIds: readonly FeatureId[];
  /** 作り直した頂点の古い id から新しい id への対応。確定が、隣の地物の参照を付け替えるのに使う。 */
  readonly vertexRemap: VertexRemap;
  /**
   * 結果地物の上位領域に選んだ末端地物を集約地物と直轄領に作り替えるときの、直轄領の名前。ダイアログで
   * 付けたもので、無ければ既定の名前にする。
   */
  readonly directDomainNameOverride?: string;
  /** プロパティを引き継ぐ結合対象。新しく入力したときは無い。結果地物の直轄領の手本を選ぶのにも使う。 */
  readonly propertySourceId?: FeatureId;
  /** 形の無い期間を挟んでまた現れる主体を、その年からも結果地物に含めるか。無ければ含める。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /** 下位領域ごと終わる予定の主体の下位領域を、予定どおり終わらせるか。無ければ残す。 */
  readonly endWithChildren?: boolean;
}

export interface MergeRejected {
  readonly status: typeof MERGE_STATUS.Rejected;
  /**
   * 断りの種類。合体の条件（{@link MergeRejectKind}）のほかに、組み立ての途中で起きるものがある。
   *
   * - `'long-edge'`: 1 本で経度 180 度以上を渡る辺か、経度をちょうど一周する輪ができた。保存形式で表せない。
   * - `'parent'`: 結果地物の上位領域にできない地物を選んだ。`detail.reason` に所属変更の断りの種類を持つ。
   * - `'direct-domain'`: 上位領域に選んだ末端地物から直轄領を作れない。文は所属変更と同じで、
   *   `detail.reason` にその断りの種類を持つ。
   */
  readonly kind:
    | MergeRejectKind
    | 'union-rejected'
    | 'long-edge'
    | 'parent'
    | 'direct-domain'
    | 'inherit-source'
    | 'hierarchy'
    | 'internal';
  readonly message: string;
  /** 関わる地物の id など。 */
  readonly detail?: unknown;
}

export type MergeProposalResult =
  | { readonly status: typeof MERGE_STATUS.Proposal; readonly proposal: MergeProposal }
  | MergeRejected;

function reject(
  kind: MergeRejected['kind'],
  message: string,
  detail?: unknown,
): MergeRejected {
  return detail === undefined
    ? { status: MERGE_STATUS.Rejected, kind, message }
    : { status: MERGE_STATUS.Rejected, kind, message, detail };
}

/** 結果地物に渡す利用者入力。所属は合体の別の決定で与える。 */
type ResolvedMergeProperties = Pick<NewFeatureProperties, 'attributes' | 'color'> & {
  readonly userOptional: OptionalCommonFields;
};

function resolvePropertyDecision(
  byId: ReadonlyMap<FeatureId, Feature>,
  targetIds: readonly FeatureId[],
  decision: PropertyDecision,
):
  | { readonly ok: true; readonly props: ResolvedMergeProperties }
  | { readonly ok: false; readonly rejection: MergeRejected } {
  if (decision.kind === PROPERTY_DECISION.New) {
    const { attributes, color, kindLabel } = decision.properties;
    return { ok: true, props: { attributes, color, userOptional: newFeatureOptional(undefined, kindLabel) } };
  }
  const source = targetIds.includes(decision.sourceId) ? byId.get(decision.sourceId) : undefined;
  if (source === undefined || !isAreaFeature(source)) {
    return {
      ok: false,
      rejection: reject('inherit-source', MSG_MERGE_INHERIT_SOURCE, {
        sourceId: decision.sourceId,
      }),
    };
  }
  // 新しい地物には利用者の入力だけを写し、所属や同一性に関わる印を運ばない。
  return { ok: true, props: {
    attributes: source.attributes, color: source.color, userOptional: commonUserOptionalOf(source),
  } };
}

interface RealizedParent {
  /** 結果地物の上位領域。最上位なら undefined。 */
  readonly parentId: FeatureId | undefined;
  /** 新しく作った上位領域。 */
  readonly created: readonly Feature[];
  readonly createdIds: readonly FeatureId[];
}

/**
 * 上位領域の決定で、下位領域が増える既存の地物。新しい上位領域を作るときは、その配置先を返す。最上位に
 * 置くなら undefined。
 */
export function mergeGainingParentId(decision: ParentDecision): FeatureId | undefined {
  switch (decision.kind) {
    case PARENT_DECISION.None:
      return undefined;
    case PARENT_DECISION.Existing:
      return decision.parentId;
    case PARENT_DECISION.Create:
      return decision.above.kind === PARENT_DECISION.Existing ? decision.above.parentId : undefined;
  }
}

/**
 * 上位領域の決定に従い、必要なら新しい集約地物を 1 つ作る。何段も重ねて作ることはできない。`above` も
 * 新規作成のときは、作った集約地物を最上位に置く。
 */
function realizeParent(
  decision: ParentDecision,
  ids: ShapeToolIdPorts,
  period: { readonly startYear: number; readonly endYear: number },
  defaultColor: ColorInfo,
): RealizedParent {
  switch (decision.kind) {
    case PARENT_DECISION.None:
      return { parentId: undefined, created: [], createdIds: [] };
    case PARENT_DECISION.Existing:
      return { parentId: decision.parentId, created: [], createdIds: [] };
    case PARENT_DECISION.Create: {
      const aboveId = mergeGainingParentId(decision);
      const newId = ids.nextFeatureId();
      const attrs = createBasicAttributes(decision.spec.name, period.startYear, period.endYear);
      const aggregate = createAggregateFeature(
        newId,
        attrs,
        defaultColor,
        newFeatureOptional(aboveId, decision.spec.kindLabel),
      );
      return { parentId: newId, created: [aggregate], createdIds: [newId] };
    }
  }
}

export interface BuildMergeProposalInput {
  readonly features: readonly Feature[];
  readonly vertices: VertexStore;
  /** 結合対象。`features` にはその年に存在する地物だけを渡し、そこに無い対象は断る。 */
  readonly targetIds: readonly FeatureId[];
  readonly parentDecision: ParentDecision;
  readonly propertyDecision: PropertyDecision;
  readonly ids: ShapeToolIdPorts;
  /**
   * 元の頂点を結果地物が使い回してよいかの判定（`createMergeVertexReuseCheck`）。省略すると常に
   * 使い回す。省略してよいのは、より新しい年の歴史の錨が無い場面とテストだけ。
   */
  readonly reusable?: VertexReuseCheck;
  /**
   * 隣の地物との境（`createNeighbourBorders`）。形を合わせられなかったときに、組み直してよいかを
   * 決める。省略すると、組み直さずに断る。
   */
  readonly neighbours?: NeighbourBorders;
  /** {@link MergeProposal.directDomainNameOverride}。空白だけなら、指定が無いのと同じ。 */
  readonly directDomainNameOverride?: string;
  /** {@link MergeProposal.carryAcrossAbsence}。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /** {@link MergeProposal.endWithChildren}。 */
  readonly endWithChildren?: boolean;
}

/**
 * 合体で消える結合対象。編集案の `deletedIds` と同じ決め方で、編集案を作る前のダイアログの予告に
 * 使う。`features` は合体する年の地物。
 */
export function mergeEndingTargets(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
): readonly FeatureId[] {
  const forest = buildForest(features);
  const unique = [...new Set(targetIds)];
  return classifyMerge(forest, unique) === MERGE_KIND.LeafOnly
    ? unique
    : unique.filter((id) => hasChildren(forest, id));
}

/** 合体（結合）の編集案を組み立てる。できなければ断りの理由を返す。 */
export function buildMergeProposal(input: BuildMergeProposalInput): MergeProposalResult {
  const { features, vertices, targetIds, parentDecision, propertyDecision, ids } = input;

  const verdict = validateMergePreconditions(features, targetIds);
  if (!verdict.ok) {
    return reject(verdict.reason, mergeRejectMessage(verdict.reason), {
      featureIds: verdict.featureIds,
    });
  }

  const forest = buildForest(features);
  const byId = forest.byId;
  const uniqueTargets = [...new Set(targetIds)];
  const mergeKind = classifyMerge(forest, uniqueTargets);

  // ダイアログの候補と同じ条件で調べる。ダイアログを通らない呼び出しでも、候補に出ない地物（点情報・
  // 線情報・直轄領・結合対象の下位領域）を上位領域にしないためである。
  const gainingParentId = mergeGainingParentId(parentDecision);
  if (gainingParentId !== undefined) {
    const parentVerdict = mergeParentVerdict(forest, uniqueTargets, gainingParentId);
    if (!parentVerdict.ok) {
      return reject('parent', affiliationRejectMessage(parentVerdict.reason), {
        parentId: gainingParentId,
        reason: parentVerdict.reason,
      });
    }
  }

  const propsResult = resolvePropertyDecision(byId, uniqueTargets, propertyDecision);
  if (!propsResult.ok) return propsResult.rejection;
  const props = propsResult.props;

  const period = resultPeriodOf(byId, uniqueTargets);
  const realizedParent = realizeParent(parentDecision, ids, period, props.color);

  const resultFeatureId = ids.nextFeatureId();
  const assembled =
    mergeKind === MERGE_KIND.LeafOnly
      ? assembleLeafOnly(
          features,
          vertices,
          forest,
          uniqueTargets,
          resultFeatureId,
          props,
          realizedParent,
          ids,
          input.reusable ?? REUSE_ALWAYS,
          input.neighbours,
        )
      : assembleAggregateResult(
          features,
          vertices,
          forest,
          uniqueTargets,
          mergeKind,
          resultFeatureId,
          props,
          realizedParent,
          input.reusable ?? REUSE_ALWAYS,
          input.neighbours,
        );
  if (assembled.status !== MERGE_STATUS.Proposal) return assembled;
  const refusal = gainingParentId === undefined ? undefined : directDomainRefusalOf(assembled.proposal, gainingParentId);
  if (refusal !== undefined) {
    return reject('direct-domain', refusal.message, { ...refusal.detail, reason: refusal.reason });
  }
  const nameOverride = input.directDomainNameOverride?.trim() ?? '';
  return {
    status: MERGE_STATUS.Proposal,
    proposal: {
      ...assembled.proposal,
      ...(nameOverride === '' ? {} : { directDomainNameOverride: nameOverride }),
      ...(propertyDecision.kind === PROPERTY_DECISION.Inherit ? { propertySourceId: propertyDecision.sourceId } : {}),
      ...(input.carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence: input.carryAcrossAbsence }),
      ...(input.endWithChildren === undefined ? {} : { endWithChildren: input.endWithChildren }),
    },
  };
}

/**
 * 上位領域に選んだ `parentId` が末端地物なら、直轄領を試しに作り、作れなければ断りを返す。作ったものは
 * 使わない。案の上位領域は末端地物のままで、集約地物と直轄領への作り替えは確定の処理が行う。
 */
function directDomainRefusalOf(proposal: MergeProposal, parentId: FeatureId): DirectDomainRefusal | undefined {
  const forest = buildForest(proposal.nextFeatures);
  const parent = forest.byId.get(parentId);
  if (parent?.kind !== 'leaf') return undefined;
  const attempt = attemptDirectDomain(parent, forest, proposal.nextVertices, trialIds(), MSG_MERGE_OPERATION_NAME);
  return attempt.kind === 'refused' ? attempt : undefined;
}

/** 試しに作って捨てる形の id。呼ぶ側の採番を進めないように、別に用意する。 */
function trialIds(): ShapeToolIdPorts {
  let n = 0;
  const next = (): string => `direct-domain-trial-${String((n += 1))}`;
  return {
    nextVertexId: () => asVertexId(next()),
    nextRingId: () => asRingId(next()),
    nextFeatureId: () => asFeatureId(next()),
  };
}

/**
 * 結果地物の下に並ぶ直轄領を試しに 1 つに合わせ、作れなければ断りを返す。合わせた形は使わない。
 * 実際の直轄領は、より新しい年の記録も要るので確定の処理が作る（`result-direct-domain.ts`）。案は合体した
 * 年の地物しか持たないので、より新しい年の断りも、確定の処理とダイアログの予告が出す。
 */
function ownLandRefusalOf(
  forest: Forest,
  continuing: ReadonlySet<FeatureId>,
  vertices: VertexStore,
  targetIds: readonly FeatureId[],
  resultFeatureId: FeatureId,
  reusable: VertexReuseCheck,
  neighbours: NeighbourBorders | undefined,
): MergeRejected | undefined {
  const lands = [...continuing].map((id) => forest.byId.get(id)).filter((f): f is LeafFeature => f !== undefined && isDirectDomainLeaf(f));
  if (lands.length < 2) return undefined;
  const united = uniteLeafShapes(lands, vertices, trialIds(), reusable, neighbours);
  return united.kind === 'ok' ? undefined : unionRejection(united.kind, targetIds, resultFeatureId);
}

function unionRejection(
  kind: Exclude<LeafUnion['kind'], 'ok'>,
  targetIds: readonly FeatureId[],
  resultFeatureId: FeatureId,
): MergeRejected {
  switch (kind) {
    case 'long-edge':
      return reject('long-edge', MSG_MERGE_LONG_EDGE, { targetIds });
    case 'hierarchy':
      return reject('hierarchy', MSG_MERGE_INTERNAL, { resultFeatureId });
    case 'union-rejected':
      return reject('union-rejected', MSG_MERGE_UNION_REJECTED, { targetIds });
  }
}

/** 結果地物と新しい上位領域の存在期間。結合対象の全部を含む期間にする。 */
function resultPeriodOf(
  byId: ReadonlyMap<FeatureId, Feature>,
  targetIds: readonly FeatureId[],
): { readonly startYear: number; readonly endYear: number } {
  return envelopeOfPeriods(
    targetIds.map((id) => byId.get(id)).filter((f): f is Feature => f !== undefined).map((f) => f.attributes),
  );
}

function assembleLeafOnly(
  features: readonly Feature[],
  vertices: VertexStore,
  forest: Forest,
  targetIds: readonly FeatureId[],
  resultFeatureId: FeatureId,
  props: ResolvedMergeProperties,
  realizedParent: RealizedParent,
  ids: ShapeToolIdPorts,
  reusable: VertexReuseCheck,
  neighbours: NeighbourBorders | undefined,
): MergeProposalResult {
  // 形を持たない対象（下位領域の無い集約地物）は合わせられない。
  const leaves = targetIds.map((id) => forest.byId.get(id)).filter((f): f is LeafFeature => f?.kind === 'leaf');
  if (leaves.length !== targetIds.length) return reject('union-rejected', MSG_MERGE_UNION_REJECTED, { targetIds });
  const united = uniteLeafShapes(leaves, vertices, ids, reusable, neighbours);
  if (united.kind !== 'ok') return unionRejection(united.kind, targetIds, resultFeatureId);

  const optional = { ...newFeatureOptional(realizedParent.parentId, undefined), ...props.userOptional };
  const resultLeaf = createLeafFeature(
    resultFeatureId,
    props.attributes,
    props.color,
    united.shape,
    optional,
  );

  const deleted = new Set<FeatureId>(targetIds);
  const nextFeatures = removeFeatures(features, deleted)
    .concat(realizedParent.created)
    .concat(resultLeaf);

  // 結果が参照する頂点だけを残す。関係の無い頂点が混ざると、その頂点が別の編集で動いたときに、
  // 座標の食い違いになる。
  const nextVertices = pruneVertexStore(addVertices(vertices, united.vertices), nextFeatures);

  const createdIds = [...realizedParent.createdIds, resultFeatureId];
  const proposal: MergeProposal = {
    mergeKind: MERGE_KIND.LeafOnly,
    targetIds,
    resultFeatureId,
    nextFeatures,
    nextVertices,
    createdIds,
    deletedIds: [...deleted],
    survivedTouchedIds: [],
    vertexRemap: united.remap,
  };
  return { status: MERGE_STATUS.Proposal, proposal };
}

function assembleAggregateResult(
  features: readonly Feature[],
  vertices: VertexStore,
  forest: Forest,
  targetIds: readonly FeatureId[],
  mergeKind: typeof MERGE_KIND.AggregateOnly | typeof MERGE_KIND.Mixed,
  resultFeatureId: FeatureId,
  props: ResolvedMergeProperties,
  realizedParent: RealizedParent,
  reusable: VertexReuseCheck,
  neighbours: NeighbourBorders | undefined,
): MergeProposalResult {
  // 集約地物は消え、その直接の下位領域が結果地物の下で続く。混在する末端地物も、消えずに続く。
  const deleted = new Set<FeatureId>();
  const continuingChildren: FeatureId[] = [];

  for (const id of targetIds) {
    if (hasChildren(forest, id)) {
      deleted.add(id);
      for (const childId of directChildIds(forest, id)) continuingChildren.push(childId);
    } else {
      continuingChildren.push(id);
    }
  }

  const continuingSet = new Set<FeatureId>(continuingChildren);
  const refusal = ownLandRefusalOf(forest, continuingSet, vertices, targetIds, resultFeatureId, reusable, neighbours);
  if (refusal !== undefined) return refusal;

  const optional = { ...newFeatureOptional(realizedParent.parentId, undefined), ...props.userOptional };
  const resultAggregate = createAggregateFeature(
    resultFeatureId,
    props.attributes,
    props.color,
    optional,
  );

  const reparented = features.map((f) =>
    isAreaFeature(f) && continuingSet.has(f.id) ? withParentId(f, resultFeatureId) : f,
  );

  let nextFeatures: Feature[] = removeFeatures(reparented, deleted);
  nextFeatures = nextFeatures.concat(realizedParent.created).concat(resultAggregate);

  const createdIds = [...realizedParent.createdIds, resultFeatureId];
  const proposal: MergeProposal = {
    mergeKind,
    targetIds,
    resultFeatureId,
    nextFeatures,
    // 頂点は作り直さないが、結果が参照する頂点だけを残す（{@link assembleLeafOnly} と同じ理由）。
    nextVertices: pruneVertexStore(vertices, nextFeatures),
    createdIds,
    deletedIds: [...deleted],
    survivedTouchedIds: [...new Set<FeatureId>(continuingChildren)],
    vertexRemap: new Map(),
  };
  return { status: MERGE_STATUS.Proposal, proposal };
}

function removeFeatures(features: readonly Feature[], remove: ReadonlySet<FeatureId>): Feature[] {
  return features.filter((f) => !remove.has(f.id));
}

function addVertices(store: VertexStore, vertices: readonly Vertex[]): VertexStore {
  if (vertices.length === 0) return store;
  const byId = new Map(store.byId);
  for (const v of vertices) byId.set(v.id, v);
  return { byId };
}

/** 編集案を、`anchorTime` の年に結果地物へ歴史の錨を打つ {@link EditProposal} にする。 */
export function toMergeEditProposal(
  proposal: MergeProposal,
  anchorTime: TimePoint,
): EditProposal<MergeProposal> {
  return createEditProposal(proposal.resultFeatureId, anchorTime, proposal);
}

export { asFeatureId, asRingId, asVertexId };
export { MERGE_REJECT };
export type { MergeRejectKind };
export type { LeafFeature };
