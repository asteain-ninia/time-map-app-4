// U28 — 所属変更編集案の組み立て・確定 (FR-46〜FR-49 / FR-94, 教訓 5.6/5.21/5.22/5.25).
//
// 本 module は所属変更フローの中核ドメインロジック:
//   1. 移す地物の決定 (FR-48, `moved-targets.ts`): 選んだ地物そのものを移す。集約地物も
//      下位領域へ広げず、集約地物の所属だけを書き換える (下位領域は集約地物の下に残る)。
//      複数対象には同一の新上位領域決定を一括適用する。
//   2. 新上位領域の決定の実体化 (FR-46/47): `existing`/`none`/`create` を解釈し、
//      `create` では新規集約地物を再帰的に生成して中間階層を後付け挿入する。生成 ID は
//      id-generator から採番し、初回生成 ID をコマンド結果に記録する (redo で再採番
//      しない＝教訓 5.20)。
//   3. 確定前検証 (教訓 5.22/5.26): 循環・対象種別を {@link isLegalNewParent}
//      と同一述語で検証し、違反すれば共有状態を一切変更せず拒否する。
//   4. 親子張り替え (FR-35/41): 張り替えで下位領域を全て失った集約地物も、記録は
//      変えない。その年に存在しないことは読む側が決める (問 2 の段 Q2-8。`hierarchy/existence.ts`)。
//     解体はこの読み方で成立する。
//   5. 確定後整合性 (FR-94, 教訓 5.22): 確定前に U08 の階層整合性検証を、次の状態の
//      **その年に存在する地物** に再実行し、違反すれば確定せず状態を破棄して拒否する。
//
// 飛び地化 (FR-49) は本 module で拒否しない: 陸続き判定を合否条件にしない。集約形状＝
// 下位領域の和の算出 (複数独立リング) は U08→U06 に委譲され、本 module は「飛び地化
// しても拒否しない」ことのみ保証する。

import { createBasicAttributes, createColorInfo, envelopeOfPeriods, type ColorInfo } from '../attributes';
import {
  FEATURE_KIND,
  createAggregateFeature,
  newFeatureOptional,
  toShapelessAggregate,
  withChosenParentId,
  featureDisplayName,
  type Feature,
} from '../feature';
import { standingInSlice } from '../hierarchy/existence';
import { buildForest, descendantIds, directChildIds, hasChildren } from '../hierarchy/forest';
import { resolveFeatureArea, SHAPE_RESOLUTION_FAILURE } from '../hierarchy/resolve-shape';
import { HIERARCHY_VIOLATION, validateHierarchy } from '../hierarchy/validate';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { nextRawId, type IdGeneratorState, type IdReservation, type TimeSource } from '../id-generator';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';
import {
  buildDirectDomainForLeaf,
  findMidEdgeContact,
  stageMayComeFromMidEdge,
  type DirectDomainMintPorts,
} from '../promotion';
import { withCrossingsOnEdges } from '../promotion/direct-domain-crossings';
import {
  AFFILIATION_REJECT,
  isLegalNewParent,
  type AffiliationRejectKind,
} from './candidates';
import {
  PARENT_DECISION,
  type NewAggregateSpec,
  type ParentDecision,
} from './decision';
import type { CarryAcrossAbsence } from './parent-carry';
import {
  MSG_AFFILIATION_HIERARCHY,
  MSG_AFFILIATION_UNION_REJECTED,
  MSG_AFFILIATION_INTERNAL,
  MSG_AFFILIATION_DIFF_FAILED,
  MSG_AFFILIATION_LONG_EDGE,
  MSG_AFFILIATION_WORLD_CIRCLING,
  MSG_AFFILIATION_REMAINDER_MISMATCH,
  MSG_AFFILIATION_TARGET_KIND,
  MSG_AFFILIATION_TARGET_MISSING,
  msgAffiliationMidEdgeVertex,
  affiliationRejectMessage,
  msgAffiliationAlreadyTop,
  msgAffiliationAlreadyUnder,
  msgAffiliationNoLand,
} from './messages';
import { MOVED_TARGET_DROP, planMovedTargets, type MovedTargetDrop } from './moved-targets';

/** 新規上位領域 (集約地物) に与える既定の色情報。形状は持たない (FR-35)。 */
const DEFAULT_AGGREGATE_COLOR: ColorInfo = createColorInfo(true, '#cccccc', '#ffaa00', '#666666');

// --- フロー結果 (判別共用体; spec §成果物) ----------------------------------

export const AFFILIATION_STATUS = {
  /** 確定済み: 次状態・変更 ID 集合・新規 ID・削除 ID を伴う。 */
  Committed: 'committed',
  /** 拒否: 機械可読な拒否種別 + 日本語メッセージ。 */
  Rejected: 'rejected',
} as const;

/**
 * 所属変更編集案 (不変値)。確定前検証を通った変更の完全な記述。U13 の固定順序
 * プロセス / 単一アンドゥ単位へ渡せるよう、適用後の地物集合と変更 ID 集合を持つ。
 */
export interface AffiliationProposal {
  /** 移す地物（選んだ地物そのもの。集約地物なら、その下位領域は一緒に移るので載らない）。 */
  readonly targetIds: readonly FeatureId[];
  /** 適用後の面情報集合 (入力順を可能な限り保持、新規地物は末尾)。 */
  readonly nextFeatures: readonly Feature[];
  /**
   * FR-37 直轄領自動生成で新設した直轄領 末端地物が参照する新規頂点 (無ければ空)。
   * 集約地物は形状を持たない (FR-35) が、直轄領は形状持ち末端なので新頂点を運ぶ必要が
   * あり、U13 apply (applyAffiliationProposal) がこれを直轄領 leaf の履歴へ載せる。
   */
  readonly newVertices: readonly Vertex[];
  /** 生成した新規上位領域 (集約地物) + 直轄領 末端地物 の ID 集合 (初回生成 ID, 教訓 5.20)。 */
  readonly createdIds: readonly FeatureId[];
  /** 参照/親子が変更され存続する地物の ID 集合 (通知対象, 教訓 5.23)。 */
  readonly survivedTouchedIds: readonly FeatureId[];
  /** 次の id-generator 状態 (新規地物採番後)。呼び出し側が引き継ぐ。 */
  readonly idState: IdGeneratorState;
  /**
   * 利用者が所属変更のダイアログで付けた直轄領の名前（{@link BuildProposalOptions.directDomainNameOverride}。空欄なら
   * 無い）。確定の作り替えが新しく書く直轄領の区間のうち、確定の年から後のものの名前にする（B219）。行き先のほかの年の
   * 直轄領を使い回すときも、確定の年は子が覆い尽くして直轄領が要らず後の年にできるとき（この提案は直轄領を作らない）も
   * 届ける（B219 の審査 2）。空欄と、既定名称と同じ名前を打ったときを分けるために、直轄領の名前とは別に運ぶ。
   */
  readonly directDomainNameOverride?: string;
  /**
   * 形だけ無い期間を越えて再び現れる記録へ所属を引き継ぐか（B389。板で選んだ値。
   * 無ければ従来どおり越える）。
   */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
}

export interface AffiliationRejected {
  readonly status: typeof AFFILIATION_STATUS.Rejected;
  readonly kind:
    | AffiliationRejectKind
    /** 選んだ地物が、どれもすでに行き先の直下に居る。 */
    | 'already-there'
    /** 移した後の行き先が、面情報の下位領域を 1 つも持たない（点情報・線情報だけになる）。 */
    | 'no-land'
    | 'hierarchy'
    | 'internal'
    | 'long-edge'
    /** 上位領域にする面か下位領域が、世界を一周する輪を持つ（技術方針 §6.27）。 */
    | 'world-circling'
    | 'remainder-mismatch'
    | 'diff-failed';
  readonly message: string;
  /** 機械可読詳細 (関与地物 ID 等)。 */
  readonly detail?: unknown;
}

/** 編集案組み立ての結果: 編集案、または拒否。 */
export type ProposalResult =
  | { readonly status: 'proposal'; readonly proposal: AffiliationProposal }
  | AffiliationRejected;

/** 選んだ地物が 1 件も残らなかったときの断り。すでに行き先に居るものがあれば、その名前を言う。 */
function rejectNothingMoved(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  dropped: readonly MovedTargetDrop[],
  decision: ParentDecision,
): AffiliationRejected {
  // 名前を引く地物はどちらも `features` に居る: 対象は `planMovedTargets` がその年の地物から
  // 外したもの、行き先は実効の所属（`effectiveParentId`）がその年の断面に居ることを含むため。
  // 記録から名前を引く必要は無く、空の名前へ落ちる形は届かない（B432 の審査で確認）。
  const nameOf = (id: FeatureId): string => {
    const feature = features.find((f) => f.id === id);
    return feature === undefined ? '' : featureDisplayName(feature);
  };
  const there = dropped.filter((d) => d.reason === MOVED_TARGET_DROP.AlreadyThere);
  if (there.length > 0) {
    const names = there.map((d) => nameOf(d.featureId));
    return reject(
      'already-there',
      decision.kind === PARENT_DECISION.Existing
        ? msgAffiliationAlreadyUnder(names, nameOf(decision.parentId))
        : msgAffiliationAlreadyTop(names),
      { targetIds },
    );
  }
  return dropped.some((d) => d.reason === MOVED_TARGET_DROP.EmptyAggregate)
    ? reject(AFFILIATION_REJECT.TargetKind, MSG_AFFILIATION_TARGET_KIND, { targetIds })
    : reject(AFFILIATION_REJECT.TargetMissing, MSG_AFFILIATION_TARGET_MISSING, { targetIds });
}

function reject(
  kind: AffiliationRejected['kind'],
  message: string,
  detail?: unknown,
): AffiliationRejected {
  return detail === undefined
    ? { status: AFFILIATION_STATUS.Rejected, kind, message }
    : { status: AFFILIATION_STATUS.Rejected, kind, message, detail };
}

// --- 新上位領域の決定の実体化 (FR-46/47, 教訓 5.20) --------------------------

interface RealizedDecision {
  /** 対象に割り当てる親 ID。`none` の場合は undefined (最上位化)。 */
  readonly parentId: FeatureId | undefined;
  /** 生成した新規集約地物 (末尾に追加する。順序: 下位→上位)。 */
  readonly created: readonly Feature[];
  readonly createdIds: readonly FeatureId[];
  readonly idState: IdGeneratorState;
}

/** 実体化の結果: 成功した実体化、または確定前検証で拒否。 */
type RealizeResult =
  | { readonly ok: true; readonly realized: RealizedDecision }
  | { readonly ok: false; readonly rejection: AffiliationRejected };

/**
 * 決定 `decision` を実体化する。`create` は新規集約地物を生成し、その親を `above` の
 * 再帰実体化で決める (中間階層の後付け挿入＝再帰の段数, FR-47)。生成 ID は採番し
 * 既存 ID と衝突しないようにする (教訓 5.37)。
 *
 * 確定前検証 (基準 3 / FR-48): `create` の上位 (`above`) が既存最上位 (`existing`) の
 * 場合、生成した中間集約と既存上位の間にも循環・種別の検証を適用する。新規中間集約は
 * leaf-vs-newAgg 検証を素通りしうるため、生成集約 vs その親 (existing) の整合を再帰の
 * 各段でここで確定前に検証する (報告された blocking 修正)。存在期間は見ない: 既存上位は
 * 対象時刻の切り口に居るのでその時刻に存在し、飾りの年は読まない (B135 と同じ)。
 */
function realizeDecision(
  decision: ParentDecision,
  existing: IdReservation,
  idState: IdGeneratorState,
  now: TimeSource,
  start: number,
  end: number,
  byId: ReadonlyMap<FeatureId, Feature>,
): RealizeResult {
  switch (decision.kind) {
    case PARENT_DECISION.None:
      return ok({ parentId: undefined, created: [], createdIds: [], idState });
    case PARENT_DECISION.Existing:
      return ok({ parentId: decision.parentId, created: [], createdIds: [], idState });
    case PARENT_DECISION.Create: {
      // まず自身の集約地物 ID を採番する。
      const gen = nextRawId('f', idState, now, existing);
      const newId = asFeatureId(gen.value);
      const taken: IdReservation = { has: (id) => id === gen.value || existing.has(id) };

      // さらに上位 (above) を再帰実体化。生成された上位地物の親 ID を、この集約の
      // 親として使う。
      const aboveResult = realizeDecision(decision.above, taken, gen.state, now, start, end, byId);
      if (!aboveResult.ok) return aboveResult;
      const above = aboveResult.realized;

      const aggregate = buildNewAggregate(newId, decision.spec, above.parentId, start, end);

      // 生成集約 vs その親 (above) の確定前整合 (基準 3 / FR-48)。`above` が既存地物
      // (existing decision の解決先) で、かつ新規生成でない場合のみ既存上位との整合を
      // 検証する。新規集約同士 (create→create) の整合は包絡が単調に広がるため両立する
      // が、既存上位は固定期間なので「生成集約=対象包絡」が既存上位の期間に収まる
      // 位置にあるか (将来 親領域=下位の和 を満たせるか) を検証しなければならない。
      const aboveParentId = above.parentId;
      if (aboveParentId !== undefined && above.created.length === 0) {
        // above は既存地物 (decision.above が `existing`)。生成集約とその既存親の整合。
        const existingParent = byId.get(aboveParentId);
        if (existingParent === undefined) {
          return rejectResult(
            reject(
              AFFILIATION_REJECT.ParentMissing,
              affiliationRejectMessage(AFFILIATION_REJECT.ParentMissing),
              {
              newParentId: aboveParentId,
            }),
          );
        }
        // 種別制限 (Codex fix 1): 点情報・線情報は面積を持たず新上位領域になれない
        // (FR-35 集約=下位の和 / FR-37 直轄領=元形状−子の和)。直接 `existing` 経路は
        // isLegalNewParent が同一述語で拒否するが、create→existing の「生成集約 vs 既存親」
        // はそこを通らないため、実体化の各段でここで確定前に拒否する (循環と同じ扱い;
        // さもないと点が子を得て FR-37 の形状解決で throw に到達する)。
        if (
          existingParent.kind === FEATURE_KIND.Point ||
          existingParent.kind === FEATURE_KIND.Line
        ) {
          return rejectResult(
            reject(
              AFFILIATION_REJECT.ParentKind,
              affiliationRejectMessage(AFFILIATION_REJECT.ParentKind),
              { createdAggregateId: newId, newParentId: aboveParentId },
            ),
          );
        }
      }

      return ok({
        parentId: newId,
        created: [...above.created, aggregate],
        createdIds: [...above.createdIds, newId],
        idState: above.idState,
      });
    }
  }
}

/** `own`（あとから足しても見える）と `reserved` のどちらかにある id を「使用中」と答える見方。 */
function reservedWith(own: ReadonlySet<string>, reserved: IdReservation | undefined): IdReservation {
  return reserved === undefined ? own : { has: (id) => own.has(id) || reserved.has(id) };
}

function ok(realized: RealizedDecision): RealizeResult {
  return { ok: true, realized };
}

function rejectResult(rejection: AffiliationRejected): RealizeResult {
  return { ok: false, rejection };
}

/** 新規集約地物を生成する (形状なし, FR-35; 種別ラベルは表示専用, FR-40)。 */
function buildNewAggregate(
  id: FeatureId,
  spec: NewAggregateSpec,
  parentId: FeatureId | undefined,
  startYear: number,
  endYear: number,
): Feature {
  const attrs = createBasicAttributes(spec.name, startYear, endYear);
  // 下位領域は、この後の parentId の張り替えで接続する。
  return createAggregateFeature(
    id,
    attrs,
    DEFAULT_AGGREGATE_COLOR,
    newFeatureOptional(parentId, spec.kindLabel),
  );
}

// --- 編集案の組み立て (公開する主関数 2) -------------------------------------

export interface BuildProposalOptions {
  /** 新規地物採番用の id-generator 状態 (省略時は 0 初期化相当を呼び出し側が用意)。 */
  readonly idState: IdGeneratorState;
  /** 採番用の時刻ソース (注入, 教訓 5.15)。 */
  readonly now: TimeSource;
  /**
   * 採番で避ける id（プロジェクトの **全部の年** の地物・頂点・輪。`collectRawIds`）。`features` は
   * 確定の年の切り口なので、別の年にだけ居る地物の id はここからしか分からない。渡さないと、新しく
   * 作る上位領域がその地物と同じ id になりうる（確定は断る。B209）。
   */
  readonly reservedIds?: IdReservation;
  /**
   * 新規上位領域の存在期間 (省略時は対象群の存在期間の包絡を用いる)。集約は下位領域の
   * 和なので、下位を包含できる存在期間が必要。
   */
  readonly newAggregateStart?: number;
  readonly newAggregateEnd?: number;
  /**
   * U08 形状=和の検査用の頂点ストア (基準 5 / FR-35)。指定すると確定後の
   * {@link validateHierarchy} で、集約地物の形（下位領域の和）が作れるかの検査が有効化される
   * （和の中の穴は隙間と数えない。所有者の答え 2026-12-11 の問 6）。
   * 省略時は位相検査 (最上位同値・循環・dangling・空集約) のみ (形状検査スキップ)。
   */
  readonly vertexStore?: VertexStore;
  /**
   * 直轄領 (FR-37 の「分け残し」) の名前を、確定前に利用者が上書きした値 (G-4 / FR-37 must)。
   *
   * 省略・空文字なら既定名称「<元名> 直轄領」を使う。合成規則そのものは
   * {@link directDomainName} が単一の真実源で、ここは **その override 引数を UI から
   * ドメインの奥まで通すための口**である。
   *
   * 1 回の所属変更で直轄領が生まれる形状持ち末端は高々 1 件 (全対象に同一の新親を
   * 与えるため) なので、名前は 1 つで足りる。
   */
  readonly directDomainNameOverride?: string;
  /** 行き先の下が点情報・線情報だけになるときの断りの文。省略時は所属変更ツールの文（錨編集は次にできることが違う）。 */
  readonly noLandMessage?: typeof msgAffiliationNoLand;
  /** 形だけ無い期間を越える引き継ぎの選択（B389）。板の選択を確定まで運ぶ口。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
}

/**
 * `(現在状態, 対象, 新上位領域決定, オプション) → 編集案 または 拒否`。
 * 確定前検証 (循環・対象種別) をここで通す。共有状態は破壊更新しない
 * (教訓 5.22): 検証用に新しい配列を組み、違反時は何も適用せず拒否を返す。
 *
 * 対象 1 件の {@link buildAffiliationProposalForTargets}。
 */
export function buildAffiliationProposal(
  features: readonly Feature[],
  targetId: FeatureId,
  decision: ParentDecision,
  options: BuildProposalOptions,
): ProposalResult {
  return buildAffiliationProposalForTargets(features, [targetId], decision, options);
}

/**
 * 複数の対象 ID を受け取り、移す地物の全部へ同一の新上位領域決定を一括適用する (FR-48 / 基準 2)。
 *
 * 連邦化はこの経路で表現する: 相互に無関係な複数の最上位地物に共通の新規最上位
 * (create→NewTop) を割り当てると、全対象が新規最上位の下位領域になり、新規最上位が
 * 唯一のルートになる。`create` 決定では新規最上位を **1 度だけ生成**して全対象を
 * 再親付けする (各対象ごとに別の集約を作らない)。
 *
 * 移すのは選んだ地物そのもので、集約地物も下位領域へ広げない。その年に居ないもの・一緒に選んだ地物の下に居るもの・
 * すでに行き先の直下に居るものなどは {@link planMovedTargets} が外す。移す地物が 1 件も残らなければ、理由を付けて断る。
 */
export function buildAffiliationProposalForTargets(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  decision: ParentDecision,
  options: BuildProposalOptions,
): ProposalResult {
  const { movedIds, dropped } = planMovedTargets(features, targetIds, decision);
  if (movedIds.length === 0) return rejectNothingMoved(features, targetIds, dropped, decision);

  // 既存 ID 集合 (採番衝突回避, 教訓 5.37)。確定の年の切り口と、ほかの年の id（`reservedIds`）。
  const existing = reservedWith(new Set<string>(features.map((f) => f.id)), options.reservedIds);

  // 新規上位領域の存在期間: 指定がなければ対象群の包絡を用いる。
  const period = aggregatePeriod(features, movedIds, options);

  // 決定の実体化 (新規集約地物の生成)。既存地物 byId は create→existing の確定前期間検証に用いる。
  const byId = new Map<FeatureId, Feature>(features.map((f) => [f.id, f] as const));
  const realizeResult = realizeDecision(
    decision,
    existing,
    options.idState,
    options.now,
    period.start,
    period.end,
    byId,
  );
  if (!realizeResult.ok) return realizeResult.rejection;
  const realized = realizeResult.realized;

  // 実体化後の全地物集合 (新規地物を末尾に追加した検証用の作業集合)。
  const withCreated: Feature[] = [...features, ...realized.created];

  // 確定前検証: 各対象について、新親 (realized.parentId) が合法か。
  // `none` (parentId undefined = 最上位化) は循環の対象外 (常に合法)。
  const verifyForest = buildForest(withCreated);
  if (realized.parentId !== undefined) {
    const newParentId = realized.parentId;
    for (const movedId of movedIds) {
      const verdict = isLegalNewParent(verifyForest, movedId, newParentId);
      if (!verdict.ok) {
        return reject(verdict.reason, affiliationRejectMessage(verdict.reason), {
          targetId: movedId,
          newParentId,
        });
      }
    }
  }

  // 親子張り替え: 各対象の parentId を新親へ。`none` は参照を外す (最上位化)。利用者が選んだ所属
  // なので `withChosenParentId`: `none` なら「利用者が最上位にした」印（`topLevelByUser`）を立て、上位
  // 領域を選んだなら印を落とす（B184 / 所有者の答え 2026-11-08）。印は、終わらせた上位領域の終わりを
  // 外す・延ばしたときの戻す判定と、後の記録への引き継ぎ（`parent-carry.ts`）が読む。
  const reparented = withCreated.map((f) =>
    movedIds.includes(f.id) ? withChosenParentId(f, realized.parentId) : f,
  );

  const landless = rejectLandlessParent(
    reparented,
    movedIds,
    realized.parentId,
    options.noLandMessage ?? msgAffiliationNoLand,
  );
  if (landless !== undefined) return landless;

  // 張り替えで下位領域を全て失った集約地物は、ここでは消さない（問 2 の段 Q2-8）。記録は変わらず、その年に
  // 存在しないことは読む側が決める。どの年にも存在しなくなった記録は、確定が最後に落とす
  // （`vacated-aggregates.ts` の `dropVacatedAggregates`）。

  // FR-37 直轄領自動生成 (教訓 5.7 デッドコード結線)。張り替えの結果、形状持ち末端 (leaf)
  // が下位領域を得たら (直轄化/自治化)、その「元形状 − 子の和」を新 leaf「直轄領」として
  // 生成し子として挿入する。これで親領域が保存される。旧実装は末端→集約の変換が
  // 無条件に toShapelessAggregate で形状を破棄していたため、元形状−子の和 が地図から
  // 沈黙裡に消えていた (実機データ損失級バグ; checkAggregateShapes は元形状を比較しないため
  // 無反応)。頂点ストアが無い経路 (位相のみ) では形状解決不能なので従来動作 (pre-FR-37)。
  const dd = generateDirectDomains(reparented, realized.idState, options);
  if (dd.status === 'rejected') return dd.rejection;

  // 末端→集約 transition (FR-35)。子を得た非集約地物を、形状を持たない集約地物へ変換する (直轄領を子に含めるので
  // 派生集約=子の和=元形状∪子の和 が保たれ、元領域は直轄領として存続)。判別は結果状態 (子を持つか) で行う (教訓 5.6)。
  const promoted = promoteParents(dd.features);

  // 確定後整合性の再検証 (U08; 基準 5 / FR-94, 教訓 5.22/5.26)。違反すれば確定せず
  // 拒否。vertexStore を渡すと形状=和の検査 (和が作れるか) まで有効化される (基準 5 中核要件)。
  // 直轄領が参照する新規頂点を元ストアへ重ねた検証用ストアを渡す (でないと直轄領 leaf の
  // 形状が解決できず、生成したばかりの直轄領を自ら ShapeUnresolved で弾く)。
  // 確定の前の断面に居ない上位領域を指していた記録（その上位領域が存在しない年の記録）は、確定の前から書かれて
  // いた所属で、その年は読む側で最上位と読む（B191）。所属変更はそういう所属を作らないので、壊れた所属とは言わない
  // （言うと、関係の無い地物の所属変更までその年は断られる）。どの年にも存在しない上位領域は、読み込みの検査と
  // 保存の前の確認が言う。
  const presentInSomeYear = new Set<FeatureId>();
  for (const f of features) if (f.parentId !== undefined && !byId.has(f.parentId)) presentInSomeYear.add(f.parentId);
  const validationStore = validationVertexStore(options.vertexStore, dd.newVertices);
  // 直轄領のために採番した頂点（上位領域の辺と下位領域の辺の交点）は、確定が下位領域の辺にも入れる。検査も入れた形で
  // 行う。入れないと、目盛りへ丸めた交点と下位領域のまっすぐな辺がわずかに重なり、和を作れないことがある（B641）。
  const crossings = dd.newVertices.filter((v) => options.vertexStore?.byId.has(v.id) !== true);
  // 検査するのは、次の状態のその年に存在する地物。下位領域を全て失った集約地物（とその上）は、記録には残るが、
  // その年に存在しないので検査に渡さない（渡すと、下位領域の無い集約地物として断る）。
  const standing = standingInSlice(promoted.features);
  const inSlice =
    validationStore === undefined ? standing : withCrossingsOnEdges(standing, crossings, validationStore);
  const validation = validateHierarchy(inSlice, {
    presentInSomeYear,
    ...(validationStore !== undefined ? { vertexStore: validationStore } : {}),
  });
  if (!validation.ok) {
    const forest = buildForest(inSlice);
    const unionRejected = validation.violations.every(({ kind, featureIds }) => {
      if (kind !== HIERARCHY_VIOLATION.ShapeUnresolved || validationStore === undefined) return false;
      const area = resolveFeatureArea(forest, validationStore, featureIds[0]!);
      return area.status === 'failed' && area.reason.kind === SHAPE_RESOLUTION_FAILURE.UnionRejected;
    });
    return reject('hierarchy', unionRejected ? MSG_AFFILIATION_UNION_REJECTED : MSG_AFFILIATION_HIERARCHY, validation.violations);
  }

  // 通知対象 (存続側): 張り替えた対象 + 下位領域を得て集約地物になった末端。新規生成 (直轄領・集約) は createdIds 側で通知する。
  const survivedTouched = new Set<FeatureId>(movedIds);
  for (const id of promoted.promotedIds) survivedTouched.add(id);

  const proposal: AffiliationProposal = {
    targetIds: movedIds,
    nextFeatures: promoted.features,
    newVertices: dd.newVertices,
    createdIds: [...realized.createdIds, ...dd.createdDomainIds],
    survivedTouchedIds: [...survivedTouched],
    idState: dd.idState,
    ...(options.directDomainNameOverride !== undefined && options.directDomainNameOverride !== ''
      ? { directDomainNameOverride: options.directDomainNameOverride }
      : {}),
    ...(options.carryAcrossAbsence === undefined
      ? {}
      : { carryAcrossAbsence: options.carryAcrossAbsence }),
  };
  return { status: 'proposal', proposal };
}

/**
 * 移した後の行き先が、面情報を 1 つも下に持たない集約地物なら断る（B577）。集約地物の形は下位領域の和なので（FR-35）、
 * 点情報・線情報だけを下位領域に持つ集約地物は形を持たず、地図に表示できない。行き先が末端地物なら、その土地が
 * 直轄領になるので断らない。
 */
function rejectLandlessParent(
  reparented: readonly Feature[],
  movedIds: readonly FeatureId[],
  parentId: FeatureId | undefined,
  message: typeof msgAffiliationNoLand,
): AffiliationRejected | undefined {
  if (parentId === undefined) return undefined;
  const forest = buildForest(reparented);
  const parent = forest.byId.get(parentId);
  if (parent?.kind !== FEATURE_KIND.Aggregate) return undefined;
  const below = descendantIds(forest, parentId).map((id) => forest.byId.get(id));
  if (below.some((f) => f?.kind === FEATURE_KIND.Leaf)) return undefined;
  const names = movedIds.flatMap((id) => {
    const moved = forest.byId.get(id);
    return moved === undefined ? [] : [featureDisplayName(moved)];
  });
  return reject('no-land', message(names, featureDisplayName(parent)), { targetIds: movedIds, parentId });
}

// --- FR-37 直轄領自動生成 (教訓 5.7 / 5.29 単一真実源) -------------------------

/** {@link generateDirectDomains} の結果。 */
type DirectDomainsResult =
  | {
      readonly status: 'ok';
      /** 直轄領 leaf を末尾追加した地物集合。 */
      readonly features: readonly Feature[];
      /** 直轄領が参照する新規頂点 (U13 apply が履歴へ載せる)。 */
      readonly newVertices: readonly Vertex[];
      /** 生成した直轄領 末端地物の ID (createdIds に加える)。 */
      readonly createdDomainIds: readonly FeatureId[];
      /** 採番後の id-generator 状態 (直轄領の頂点/リング/地物採番を反映)。 */
      readonly idState: IdGeneratorState;
    }
  | { readonly status: 'rejected'; readonly rejection: AffiliationRejected };

/**
 * 張り替え+sweep 後の状態で、下位領域を得た全ての形状持ち末端 (leaf/point/line だが実質
 * leaf) について FR-37 直轄領を生成し、子として挿入する (単一真実源 buildDirectDomainForLeaf,
 * 教訓 5.29)。親は次段の promoteParents が
 * 形状なし集約へ変換する。
 *
 * 判定は結果状態 (教訓 5.6): kind が非集約かつ直接子を持つ末端を対象とする。所属変更の 1
 * コマンドで形状持ち末端が子を得るのは高々 1 件 (全対象に同一の新親を与えるため) だが、
 * 走査は N 件を安全に扱う。
 *
 * 退化ガード: 差分が空 (子が親を完全被覆) なら直轄領を作らない (元領域の損失なし)。
 * 形状解決不能 ('unresolved'): 直轄領を作れないと元形状が沈黙裡に失われる
 * (checkAggregateShapes は元形状を比較しない) ため、データ損失を防いで確定を拒否する
 * (教訓 5.26)。頂点ストア未指定 (位相のみ経路) では FR-37 不可 → 従来動作 (pre-FR-37)。
 */
function generateDirectDomains(
  features: readonly Feature[],
  idState: IdGeneratorState,
  options: BuildProposalOptions,
): DirectDomainsResult {
  const store = options.vertexStore;
  if (store === undefined) {
    // 位相のみ経路 (頂点ストア未供給): FR-37 を適用できない。形状持ち末端 (非集約) が
    // 子を持つ結果状態をこのまま確定すると、次段の promoteParents が旧 lossy
    // 変換 (形状破棄 = 元領域の沈黙消失、FR-37 が根治したデータ損失そのもの) を起こす
    // ため、fail-closed で拒否する (Codex fix 2)。live UI (reparent bootstrap) は
    // resolveStore を常時結線するため本拒否は到達しない — export 直呼びの保護柵。
    // 形状喪失が起きないケース (親が集約のみ) は従来どおり位相のみで受理する。
    const forest = buildForest(features);
    const lossy = features.find(
      (f) => f.kind !== FEATURE_KIND.Aggregate && directChildIds(forest, f.id).length > 0,
    );
    if (lossy !== undefined) {
      return {
        status: 'rejected',
        rejection: reject('internal', MSG_AFFILIATION_INTERNAL, {
          featureId: lossy.id,
          stage: 'vertex-store-missing',
        }),
      };
    }
    return { status: 'ok', features, newVertices: [], createdDomainIds: [], idState };
  }

  const forest = buildForest(features);

  // 採番衝突回避 (教訓 5.37): 既存 feature id + vertex id を予約集合に。
  // ほかの年の id（`reservedIds`）も避ける（B209）。
  const existing = new Set<string>(features.map((f) => f.id));
  for (const v of store.byId.keys()) existing.add(v);
  const taken = reservedWith(existing, options.reservedIds);
  let gen = idState;
  const mint = (prefix: string): string => {
    const r = nextRawId(prefix, gen, options.now, taken);
    gen = r.state;
    existing.add(r.value);
    return r.value;
  };
  const ports: DirectDomainMintPorts = {
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
    nextFeatureId: () => asFeatureId(mint('f')),
  };

  const additions: Feature[] = [];
  const newVertices: Vertex[] = [];
  const createdDomainIds: FeatureId[] = [];
  for (const f of features) {
    if (f.kind === FEATURE_KIND.Aggregate) continue; // 集約は形状を持たない (FR-35)。
    const childIds = directChildIds(forest, f.id);
    if (childIds.length === 0) continue; // 子なし末端は変換されない。
    if (f.kind !== FEATURE_KIND.Leaf) {
      // 点情報・線情報が子を持つ状態は候補述語 (ParentKind, isLegalNewParent /
      // realizeDecision) が確定前に拒否するためここには到達しない。破損入力への防御:
      // 元形状が無く直轄領を生成できない (旧実装は resolveLeafShape で throw していた)
      // ので、throw させず拒否する (Codex fix 1 の防御柵)。
      return {
        status: 'rejected',
        rejection: reject('internal', MSG_AFFILIATION_INTERNAL, {
          featureId: f.id,
          stage: 'non-leaf-parent',
        }),
      };
    }
    // 名前の上書き (G-4 / FR-37 must)。空文字は「指定なし」として既定名称へ倒す
    // (合成規則は `directDomainName` の 1 か所, 教訓 5.29)。
    const override = options.directDomainNameOverride;
    const result = buildDirectDomainForLeaf(
      f,
      forest,
      childIds,
      store,
      ports,
      override !== undefined && override !== '' ? override : undefined,
    );
    if (result.kind === 'unresolved' && result.stage === 'world-circling') {
      return {
        status: 'rejected',
        rejection: reject('world-circling', MSG_AFFILIATION_WORLD_CIRCLING, { featureId: f.id }),
      };
    }
    if (result.kind === 'unresolved' && result.stage === 'long-edge') {
      // 分け残しを保存できる形に打ち直せなかった。確定すると面積が黙って変わる（B105）。
      return {
        status: 'rejected',
        rejection: reject('long-edge', MSG_AFFILIATION_LONG_EDGE, { featureId: f.id }),
      };
    }
    // 面情報の頂点が別の面情報の辺の途中に乗っている形（T 字）なら、その原因と直し方を言う（B198。目盛りへ丸めた
    // 頂点が相手の辺から外れ、残りの面積が合わない）。元の形が解けないなど、T 字が原因でない段では言わない。
    // 断りの種別は段のまま。
    const contact =
      result.kind === 'unresolved' && stageMayComeFromMidEdge(result.stage)
        ? findMidEdgeContact(f, forest, childIds, store)
        : undefined;
    const message = (fallback: string): string =>
      contact === undefined
        ? fallback
        : msgAffiliationMidEdgeVertex(
            featureDisplayName(contact.vertexOwner),
            featureDisplayName(contact.edgeOwner),
          );
    if (result.kind === 'unresolved' && (result.stage === 'area-mismatch' || result.stage === 'add-up')) {
      // 残りの面積が合わない（B110）。半周の形とは限らないので、長い辺の文を使わない。
      return {
        status: 'rejected',
        rejection: reject('remainder-mismatch', message(MSG_AFFILIATION_REMAINDER_MISMATCH), {
          featureId: f.id,
          stage: result.stage,
        }),
      };
    }
    if (result.kind === 'unresolved' && result.stage === 'diff') {
      // 集合演算そのものが断った（残りの形を計算できない）。面積の話ではないので、文を分ける。
      return {
        status: 'rejected',
        rejection: reject('diff-failed', message(MSG_AFFILIATION_DIFF_FAILED), { featureId: f.id }),
      };
    }
    if (result.kind === 'unresolved') {
      // 元形状/子の和/差分が U06 で解決できなかった。直轄領なしでは元形状が沈黙裡に
      // 失われるため、データ損失を防いで拒否する (教訓 5.26)。
      return {
        status: 'rejected',
        rejection: reject('internal', message(MSG_AFFILIATION_INTERNAL), {
          featureId: f.id,
          stage: result.stage,
        }),
      };
    }
    if (result.kind === 'empty') continue; // 退化ガード: 子が親を完全被覆 → 直轄領不要。
    additions.push(result.directDomain);
    for (const v of result.newVertices) newVertices.push(v);
    createdDomainIds.push(result.directDomain.id);
  }

  return {
    status: 'ok',
    features: additions.length > 0 ? [...features, ...additions] : features,
    newVertices,
    createdDomainIds,
    idState: gen,
  };
}

/**
 * U08 形状検証用の頂点ストア: 元ストアに直轄領の新規頂点を重ねる。新規頂点が無ければ元
 * ストアをそのまま返す (割当なし)。元ストアが無い (位相のみ) 経路では undefined のまま。
 */
function validationVertexStore(
  base: VertexStore | undefined,
  newVertices: readonly Vertex[],
): VertexStore | undefined {
  if (base === undefined) return undefined;
  if (newVertices.length === 0) return base;
  return createVertexStore([...base.byId.values(), ...newVertices]);
}

/**
 * 末端→集約 transition (FR-35, 教訓 5.6): 子を持つ非集約地物 (leaf/point/line) を、形状
 * を持たない集約地物へ変換する。U28 の親子張り替えは parentId のみを更新するため、直轄化で
 * 既存末端を新親に選ぶと、その末端は kind:'leaf' のまま子を持ってしまう。元形状は FR-37 直轄領
 * (generateDirectDomains が本関数の前に生成し子として挿入済み) として存続するため、形状破棄で
 * 領域は失われない: 変換後の派生集約=子の和=元形状∪子の和 となり、checkAggregateShapes の前提
 * (集約は形状なし) も満たす (退化ケース=子が親を完全被覆 では直轄領なしで子の和=元形状)。
 * 変換した地物 ID を promotedIds で返し、通知対象 (新親) に含める。
 */
function promoteParents(features: readonly Feature[]): {
  readonly features: readonly Feature[];
  readonly promotedIds: readonly FeatureId[];
} {
  const forest = buildForest(features);
  const promotedIds: FeatureId[] = [];
  const next = features.map((f) => {
    if (f.kind === FEATURE_KIND.Aggregate || !hasChildren(forest, f.id)) return f;
    promotedIds.push(f.id);
    return toShapelessAggregate(f);
  });
  return { features: next, promotedIds };
}

/** 新規上位領域の存在期間: 明示指定 > 対象群の包絡。 */
function aggregatePeriod(
  features: readonly Feature[],
  movedIds: readonly FeatureId[],
  options: BuildProposalOptions,
): { readonly start: number; readonly end: number } {
  if (options.newAggregateStart !== undefined && options.newAggregateEnd !== undefined) {
    return { start: options.newAggregateStart, end: options.newAggregateEnd };
  }
  const byId = new Map(features.map((f) => [f.id, f] as const));
  const envelope = envelopeOfPeriods(
    movedIds.map((id) => byId.get(id)).filter((f): f is Feature => f !== undefined).map((f) => f.attributes),
  );
  const s = options.newAggregateStart ?? envelope.startYear;
  const e = options.newAggregateEnd ?? envelope.endYear;
  return { start: s, end: e };
}
