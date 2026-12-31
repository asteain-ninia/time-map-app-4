// U30 — 合体 (結合) 編集案の組み立て・確定 (FR-50 / FR-51 / FR-52 / FR-94 / FR-95,
// 教訓 5.1 / 5.6 / 5.11 / 5.20 / 5.21 / 5.22 / 5.25 / 5.26 / 5.27).
//
// 本 module は結合フローの中核ドメインロジック:
//   1. 種別判定と 3 分岐 (FR-51, 教訓 5.6 結果状態判定 / §4 単一の真実源): 結合対象の
//      種別構成 (末端のみ / 集約のみ / 混在) を「下位領域を持つか」という結果状態で
//      判定し、1 箇所に集約する。種別ラベル (表示専用 FR-40) では判定しない。
//   2. 種別ごとの統合処理:
//      - 末端のみ: 各末端の形状の論理和 (U06 委譲) を取り 1 末端を新規生成。非隣接は
//        全片を採用して飛び地を持つ単一末端にする (教訓 5.1 全片採用)。
//      - 集約のみ: 各集約の直接下位領域を平坦化統合し、それらを下位に持つ 1 集約を
//        新規生成。下位の同一性は保ち上位参照だけ付け替える。元集約は同一性終了。元集約の
//        直轄領を結果集約の 1 つにまとめるのは、後の年の記録も要るので確定がする
//        (`result-direct-domain.ts`)。編集案には元の直轄領がそのまま並ぶ。
//      - 混在: 集約の下位領域に末端を加えた 1 集約を新規生成。末端は同一性を保ち下位
//        として継続。元集約は同一性終了。
//   3. 共通フロー (FR-52): 上位領域決定 (U28 同型サブフロー再利用) とプロパティ決定を
//      結果地物へ適用。
//   4. 確定前検証 (教訓 5.26): precondition.ts の単一述語を確定前にも通す。
//   5. 不可分の編集案 (FR-94, 教訓 5.11 / 5.20 / 5.21): 結果地物生成・元地物の同一性
//      終了・下位付け替え・参照掃除を 1 編集案へ束ね、created/deleted/survived ID 集合を
//      返す。新規 ID はコマンド結果に記録 (redo で再採番しない)。
//   6. 共有頂点継続 (FR-95): 末端のみ結合で作り直した頂点について旧→新対応写像を作る。
//      結合の確定 (`editing/apply-merge-proposal.ts`) が、隣の地物の引用をこの写像で付け替える。
//
// 確定後の整合性維持 (時間整合性・空間競合・競合解決・単一アンドゥ確定) は U13 へ委譲
// する (本 module は編集案を組むのみ)。共有状態は確定まで破壊更新しない (教訓 5.22):
// 検証用の作業集合を組み、違反時は何も適用せず操作前状態相当の拒否を返す。

import { createBasicAttributes, envelopeOfPeriods, type ColorInfo } from '../attributes';
import {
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

// --- 種別判定 (FR-51, 教訓 5.6 / §4 単一の真実源) ---------------------------

export const MERGE_KIND = {
  /** 全対象が末端地物 (下位領域なし)。 */
  LeafOnly: 'leaf-only',
  /** 全対象が集約地物 (下位領域あり)。 */
  AggregateOnly: 'aggregate-only',
  /** 末端と集約が混在。 */
  Mixed: 'mixed',
} as const;

export type MergeKind = (typeof MERGE_KIND)[keyof typeof MERGE_KIND];

/**
 * 結合対象集合の種別構成を判定する単一関数 (3 分岐を 1 箇所に集約)。判定は結果状態
 * (下位領域を持つか) で行う (教訓 5.6)。`targetIds` は事前条件検証を通った対象集合。
 */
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

// --- フロー結果 (判別共用体; spec §成果物) ----------------------------------

export const MERGE_STATUS = {
  Proposal: 'proposal',
  Rejected: 'rejected',
} as const;

/**
 * 結合編集案 (不変値)。確定前検証を通った変更の完全な記述。U13 の固定順序プロセス /
 * 単一アンドゥ単位へ渡せるよう、適用後の地物集合・頂点ストア・変更 ID 集合・共有継続
 * 素材を持つ。
 */
export interface MergeProposal {
  /** 種別 (末端のみ / 集約のみ / 混在)。 */
  readonly mergeKind: MergeKind;
  /** 結合対象 (入力順)。 */
  readonly targetIds: readonly FeatureId[];
  /** 結果地物の ID (新規)。 */
  readonly resultFeatureId: FeatureId;
  /** 適用後の面情報集合 (新規地物は末尾、同一性終了地物は除去済み)。 */
  readonly nextFeatures: readonly Feature[];
  /** 適用後の頂点ストア (末端のみ結合で作り直した頂点を含む)。 */
  readonly nextVertices: VertexStore;
  /** 生成した新規 ID 集合 (結果地物 + 新規上位領域; 初回生成 ID, 教訓 5.20)。 */
  readonly createdIds: readonly FeatureId[];
  /** 同一性を終了した (畳まれて消える) 地物の ID 集合 (FR-50)。 */
  readonly deletedIds: readonly FeatureId[];
  /**
   * 所属が変わって存続する地物の ID 集合 (結果地物の下へ入る下位領域、教訓 5.23)。下位領域をすべて失った上位領域は、
   * 記録が変わらないため含まない (削除もしない。その年に存在しないことは読み取り側が判定する。
   * `hierarchy/existence.ts`)。
   */
  readonly survivedTouchedIds: readonly FeatureId[];
  /** 旧→新頂点対応写像 (FR-95) — 結合の確定が隣の引用の付け替えに使う。末端のみ結合で非空。 */
  readonly vertexRemap: VertexRemap;
  /**
   * 結果地物の配置先（形を持つ末端）を集約地物 ＋ 直轄領に作り替えるときの、直轄領の名前（ダイアログの欄で付けた
   * 名前。B249。所有者の答え 2026-12-10。所属変更の `AffiliationProposal.directDomainNameOverride` と同じ）。無ければ
   * 既定の名前。
   */
  readonly directDomainNameOverride?: string;
  /** プロパティの引き継ぎ元に選んだ結合対象（新しく入力したなら無い）。結果地物の直轄領の手本を選ぶのに使う（`result-direct-domain.ts`）。 */
  readonly propertySourceId?: FeatureId;
  /**
   * 形だけ無い期間を挟んで再び存在する主体を、その年からも結果地物に含めるか（B389・B558。結合のダイアログの選択。
   * `AffiliationProposal.carryAcrossAbsence` と同じ値。無ければ含める）。
   */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /** 下位領域ごと終わる予定の主体の下位領域を、予定どおり終わらせるか（B730。結合のダイアログの選択。無ければ残す）。 */
  readonly endWithChildren?: boolean;
}

export interface MergeRejected {
  readonly status: typeof MERGE_STATUS.Rejected;
  /**
   * 機械可読な拒否種別。事前条件由来 ({@link MergeRejectKind}) に加え、組み立て段階で
   * 起きうる拒否をここに並べる。`'long-edge'` は「1 辺で経度 180 度以上を渡る辺」ができた
   * 場合 (N-51 / 技術方針 §6.8) — 保存形式が表現できない形なので確定させない。
   * `'parent'` は結果地物の上位領域にできない地物を選んだ場合 (点情報・線情報・直轄領・結合対象の下位領域。
   * 候補の一覧と同じ述語 `mergeParentVerdict`。B249) — `detail.reason` に所属変更の拒否種別を持つ。
   * `'direct-domain'` は結果地物の上位領域に選んだ末端地物から直轄領を作れない場合 (B274) — 文は所属変更と同じで、
   * `detail.reason` にその拒否種別を持つ。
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
  /** 機械可読詳細 (関与地物 ID 等)。 */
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

// --- プロパティ決定の実体化 (FR-52) -----------------------------------------

function resolvePropertyDecision(
  byId: ReadonlyMap<FeatureId, Feature>,
  targetIds: readonly FeatureId[],
  decision: PropertyDecision,
):
  | { readonly ok: true; readonly props: NewFeatureProperties }
  | { readonly ok: false; readonly rejection: MergeRejected } {
  if (decision.kind === PROPERTY_DECISION.New) {
    return { ok: true, props: decision.properties };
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
  // 引き継ぐ地物そのものが名前・年代・色・種別ラベルを持つ（読むのはこの 3 つの欄だけ）。
  return { ok: true, props: source };
}

// --- 上位領域決定の実体化 (FR-52; U28 同型, 最小要件「新規 1 つ」) -----------

interface RealizedParent {
  /** 結果地物の親 ID (none なら undefined = 最上位化)。 */
  readonly parentId: FeatureId | undefined;
  /** 生成した新規上位領域 (末尾追加用)。 */
  readonly created: readonly Feature[];
  readonly createdIds: readonly FeatureId[];
}

/**
 * 結合の上位領域の決定で、**結果の地物を下位領域として得る既存の地物**（{@link realizeParent} が作る形と
 * 同じ。新しく作る上位領域なら、その配置先。最上位なら undefined）。自動で消える上位領域を数えるときに、
 * これは空にならない（ボタンを押す前の予告表示も同じ処理を使う）。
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
 * 上位領域の決定を実体化する。`create` は新規集約地物を 1 つ生成する (本ユニットの最小要件)。
 * 再帰的な多段の上位領域の生成は U28 のサブフローを利用する想定だが、本モジュールは単段生成までを
 * 担当し、生成した集約地物の上位領域は `above` が `none`/`existing` の場合のみ解決する。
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
      // 単段の新規上位を生成。`above` が existing なら既存上位へ接続、none なら最上位。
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

// --- 公開する主関数: 編集案の組み立て ---------------------------------------

export interface BuildMergeProposalInput {
  readonly features: readonly Feature[];
  readonly vertices: VertexStore;
  /**
   * 結合対象。`features` はその時間に存在する地物だけを含むため、「対象時間に存在する」の
   * 判定はそこに含まれるかどうかで行う (precondition.ts)。
   */
  readonly targetIds: readonly FeatureId[];
  readonly parentDecision: ParentDecision;
  readonly propertyDecision: PropertyDecision;
  readonly ids: ShapeToolIdPorts;
  /**
   * 元の頂点を結合後の地物が使い回してよいかの判定（`createMergeVertexReuseCheck`）。省略時は常に
   * 使い回す（より新しい年の歴史の錨が無い場面・テスト用）。
   */
  readonly reusable?: VertexReuseCheck;
  /** 断られた和を組み直してよいかを決める、隣の地物との境（`createNeighbourBorders`）。省略時は組み直さずに断る。 */
  readonly neighbours?: NeighbourBorders;
  /** 置き場の直轄領の名前（{@link MergeProposal.directDomainNameOverride}）。空文字は「指定なし」。 */
  readonly directDomainNameOverride?: string;
  /** 再び存在する主体の扱い（{@link MergeProposal.carryAcrossAbsence}）。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /** 主体と一緒に終わる予定の下位領域の扱い（{@link MergeProposal.endWithChildren}）。 */
  readonly endWithChildren?: boolean;
}

/**
 * 結合で **同一性を終える** 結合対象（提案の `deletedIds` と同じ数え方）。末端地物のみの結合なら全部、集約地物を
 * 含む結合なら下位領域を持つものが該当する（集約地物と混在する末端地物は結果地物の下位領域として続く）。結合
 * ダイアログにおける、より新しい年の歴史の錨の一覧（提案を作る前に数える）で使う。`features` は結合の年の地物。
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

/**
 * `(対象時間の切り口, 結合対象, 上位領域決定, プロパティ決定) → 編集案 または 拒否`。
 *
 * 確定前検証 (precondition.ts の単一述語) をここで通す (教訓 5.26)。共有状態は破壊更新
 * しない (教訓 5.22): 作業集合を組み、違反時は何も適用せず拒否を返す。種別 3 分岐は
 * classifyMerge で 1 箇所に集約する (§4 単一の真実源)。
 */
export function buildMergeProposal(input: BuildMergeProposalInput): MergeProposalResult {
  const { features, vertices, targetIds, parentDecision, propertyDecision, ids } = input;

  // 確定前事前条件検証 (開始前と同一述語, 教訓 5.26)。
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

  // 結果地物の上位領域の確定前検証（候補の一覧と同じ条件。教訓 5.26、B249）。ダイアログの候補に出ない地物
  // （点情報・線情報・直轄領・結合対象の下位領域）を、ダイアログを通らない呼び出しでも上位領域にしない。新しく
  // 作る上位領域を既存の地物の下に置くときは、その配置先を検証する。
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

  // プロパティ実体化 (FR-52)。
  const propsResult = resolvePropertyDecision(byId, uniqueTargets, propertyDecision);
  if (!propsResult.ok) return propsResult.rejection;
  const props = propsResult.props;

  // 結果地物の存在期間 (対象群の包絡; 新規上位領域の期間にも用いる)。
  const period = resultPeriodOf(byId, uniqueTargets);

  // 上位領域実体化 (FR-52; U28 同型)。新規上位の色は集約既定色。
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
 * 結果地物の上位領域に選んだ `parentId` が末端地物なら、直轄領を試しに作成し、作成できなければ拒否の結果を返す
 * （所属変更の提案と同じ処理。B274）。作成した直轄領は使用しない。編集案の上位領域は末端地物のままで、集約地物＋
 * 直轄領への作り替えは確定処理（`editing/apply-merge-proposal.ts` の手順 7c）が行う。採番した番号も破棄するため、呼び
 * 出し側の採番 `ids` は進めない。
 */
function directDomainRefusalOf(proposal: MergeProposal, parentId: FeatureId): DirectDomainRefusal | undefined {
  const forest = buildForest(proposal.nextFeatures);
  const parent = forest.byId.get(parentId);
  if (parent?.kind !== 'leaf') return undefined;
  const attempt = attemptDirectDomain(parent, forest, proposal.nextVertices, trialIds(), MSG_MERGE_OPERATION_NAME);
  return attempt.kind === 'refused' ? attempt : undefined;
}

/** 試しに作って捨てる形の番号。 */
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
 * 結果地物（集約地物）の直轄領 1 つにまとめる、合体した年の直轄領（消える主体の直轄領と、主体に選んだ別の国の直轄領）
 * を試しに合成し、作れなければ拒否理由を返す。合成した形は使わない。より新しい年の記録も必要なので、直轄領は
 * 確定処理で作る（`result-direct-domain.ts`）。提案は合体した年の地物しか持たないため、より新しい年の拒否理由も、
 * 確定処理とダイアログの予告で出す。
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

/** 主体の形を合わせられない断り（末端地物どうしの合体と、結果地物の直轄領で同じ）。 */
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

/** 結果地物 (および新規上位領域) の存在期間 = 対象群の包絡。 */
function resultPeriodOf(
  byId: ReadonlyMap<FeatureId, Feature>,
  targetIds: readonly FeatureId[],
): { readonly startYear: number; readonly endYear: number } {
  return envelopeOfPeriods(
    targetIds.map((id) => byId.get(id)).filter((f): f is Feature => f !== undefined).map((f) => f.attributes),
  );
}

// --- 末端のみ結合の組み立て (FR-51 / 教訓 5.1 / FR-95) -----------------------

function assembleLeafOnly(
  features: readonly Feature[],
  vertices: VertexStore,
  forest: Forest,
  targetIds: readonly FeatureId[],
  resultFeatureId: FeatureId,
  props: NewFeatureProperties,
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

  // 結果末端地物の生成 (新規 ID; 形状=論理和; 飛び地は複数領土リングで表現)。
  const optional = newFeatureOptional(realizedParent.parentId, props.kindLabel);
  const resultLeaf = createLeafFeature(
    resultFeatureId,
    props.attributes,
    props.color,
    united.shape,
    optional,
  );

  // 同一性終了: 末端のみ結合では対象全件が消える (FR-50)。
  const deleted = new Set<FeatureId>(targetIds);
  const nextFeatures = removeFeatures(features, deleted)
    .concat(realizedParent.created)
    .concat(resultLeaf);

  // 頂点ストア: 新規頂点を追加した後、結果の状態（nextFeatures）が実際に参照する頂点 id だけを
  // 残すように不要な頂点を削除する。入力ストアには無関係な地物の固有頂点が含まれるため、
  // 削除しないと結果履歴のスナップショットにそれらが混入し、後続の無関係な頂点移動が誤った
  // VertexCoordinateDivergence を引き起こす（第7波 データ整合）。実際に共有される頂点（union 境界・
  // 集約地物の下位境界）は結果地物が参照するため残り、無関係な頂点だけが削除される。対応付け先の
  // 新頂点 body も結果の末端地物が参照するため保持される。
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

// --- 集約のみ / 混在の組み立て (FR-51 / FR-35, 教訓 5.21 / 5.25) -------------

function assembleAggregateResult(
  features: readonly Feature[],
  vertices: VertexStore,
  forest: Forest,
  targetIds: readonly FeatureId[],
  mergeKind: typeof MERGE_KIND.AggregateOnly | typeof MERGE_KIND.Mixed,
  resultFeatureId: FeatureId,
  props: NewFeatureProperties,
  realizedParent: RealizedParent,
  reusable: VertexReuseCheck,
  neighbours: NeighbourBorders | undefined,
): MergeProposalResult {
  // 同一性を終了する側 = 対象のうち集約地物（下位領域を結果の集約地物へ移して消える）。同一性を
  // 継続する側 = (a) 各集約地物の直接の下位領域、(b) 集約地物と混在する末端地物の対象。
  const deleted = new Set<FeatureId>();
  const continuingChildren: FeatureId[] = []; // 結果集約の下位になる ID (順序保持)。

  for (const id of targetIds) {
    if (hasChildren(forest, id)) {
      // 集約: 直接下位領域を平坦化して継続子に加える。集約自身は同一性終了。
      deleted.add(id);
      for (const childId of directChildIds(forest, id)) continuingChildren.push(childId);
    } else {
      // 末端 (混在のみ到達): 同一性を保ち下位として継続。
      continuingChildren.push(id);
    }
  }

  const continuingSet = new Set<FeatureId>(continuingChildren);
  const refusal = ownLandRefusalOf(forest, continuingSet, vertices, targetIds, resultFeatureId, reusable, neighbours);
  if (refusal !== undefined) return refusal;

  // 結果集約地物の生成 (形状属性なし, FR-35)。
  const optional = newFeatureOptional(realizedParent.parentId, props.kindLabel);
  const resultAggregate = createAggregateFeature(
    resultFeatureId,
    props.attributes,
    props.color,
    optional,
  );

  // 親子張り替え (教訓 5.21 参照掃除): 継続子の parentId を結果集約へ。元集約は除去。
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
    // 集約地物の結合は頂点を作り直さないが、入力ストアには無関係な地物の固有頂点が含まれるため、
    // 結果の状態（nextFeatures）が参照する頂点だけを残して結果履歴への混入を防ぐ（第7波 データ
    // 整合）。継続する下位領域（集約地物の子にあたる末端地物）が参照する頂点は残る。
    nextVertices: pruneVertexStore(vertices, nextFeatures),
    createdIds,
    deletedIds: [...deleted],
    survivedTouchedIds: [...new Set<FeatureId>(continuingChildren)],
    vertexRemap: new Map(),
  };
  return { status: MERGE_STATUS.Proposal, proposal };
}

// --- 共通ヘルパ -------------------------------------------------------------

/** 指定 ID 集合の地物を除去した新配列 (順序保持; 入力非破壊)。 */
function removeFeatures(features: readonly Feature[], remove: ReadonlySet<FeatureId>): Feature[] {
  return features.filter((f) => !remove.has(f.id));
}

/** 新規頂点群を追加した新ストア (入力非破壊)。 */
function addVertices(store: VertexStore, vertices: readonly Vertex[]): VertexStore {
  if (vertices.length === 0) return store;
  const byId = new Map(store.byId);
  for (const v of vertices) byId.set(v.id, v);
  return { byId };
}

// --- U13 連携 — MergeProposal → EditProposal<Snapshot> (FR-94, §2.1.5) -------

/**
 * 編集案を U13 {@link EditProposal} の形式に変換する（FR-94 / §2.1.5）。歴史の錨を打つ地物は
 * 結果地物（新規生成された結合結果）。結合の全工程が不透明スナップショットに収まるため、U13
 * はこれを 1 つの不可分なアンドゥ単位として確定する。`anchorTime` は確定する時刻（呼び出し側が
 * 渡す）。
 */
export function toMergeEditProposal(
  proposal: MergeProposal,
  anchorTime: TimePoint,
): EditProposal<MergeProposal> {
  return createEditProposal(proposal.resultFeatureId, anchorTime, proposal);
}

// 採番ユーティリティ (テスト・呼び出し側の利便)。
export { asFeatureId, asRingId, asVertexId };
export { MERGE_REJECT };
export type { MergeRejectKind };
export type { LeafFeature };
