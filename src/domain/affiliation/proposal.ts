// 所属変更の案を作る。
//
// 1. 移す地物を決める（`moved-targets.ts`）。
// 2. 新しい上位領域を作る。`create` なら集約地物を何段でも作る。
// 3. 循環と地物の種類を調べる（{@link isLegalNewParent}）。
// 4. 所属を書き換え、直轄領を作り、下位領域を得た末端地物を集約地物に直す。
// 5. 書き換えた後の、その年に存在する地物で、階層を調べる。
//
// 断るときは、何も変えない。下位領域を全て失った集約地物の記録は消さず、存在しないことは読む側が
// 決める。移した結果が飛び地になっても断らない。

import { createBasicAttributes, createColorInfo, envelopeOfPeriods, type ColorInfo } from '../attributes';
import {
  FEATURE_KIND,
  createAggregateFeature,
  newFeatureOptional,
  toShapelessAggregate,
  withChosenParentId,
  featureDisplayName,
  isAreaFeature,
  type Feature,
} from '../feature';
import { standingInSlice } from '../hierarchy/existence';
import { buildForest, directChildIds, hasChildren } from '../hierarchy/forest';
import { resolveFeatureArea, SHAPE_RESOLUTION_FAILURE } from '../hierarchy/resolve-shape';
import { HIERARCHY_VIOLATION, validateHierarchy } from '../hierarchy/validate';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { nextRawId, type IdGeneratorState, type IdReservation, type TimeSource } from '../id-generator';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';
import type { DirectDomainMintPorts } from '../promotion';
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
import { attemptDirectDomain, type DirectDomainRefusal } from './direct-domain-attempt';
import type { CarryAcrossAbsence } from './parent-carry';
import {
  msgAffiliationUnionRejected,
  MSG_AFFILIATION_HIERARCHY,
  MSG_AFFILIATION_INTERNAL,
  MSG_AFFILIATION_OPERATION_NAME,
  MSG_AFFILIATION_TARGET_KIND,
  MSG_AFFILIATION_TARGET_MISSING,
  affiliationRejectMessage,
  msgAffiliationAlreadyTop,
  msgAffiliationAlreadyUnder,
} from './messages';
import { MOVED_TARGET_DROP, planMovedTargets, type MovedTargetDrop } from './moved-targets';

/** 新しい上位領域の既定の色。 */
const DEFAULT_AGGREGATE_COLOR: ColorInfo = createColorInfo(true, '#cccccc', '#ffaa00', '#666666');

export const AFFILIATION_STATUS = {
  /** 確定済み: 次状態・変更 ID 集合・新規 ID・削除 ID を伴う。 */
  Committed: 'committed',
  /** 拒否: 機械可読な拒否種別 + 日本語メッセージ。 */
  Rejected: 'rejected',
} as const;

/** 検査を通った案。書き換えた後の地物の全部と、変わった地物の id を持つ。 */
export interface AffiliationProposal {
  /** 移す地物（選んだ地物そのもの。集約地物なら、その下位領域は一緒に移るので載らない）。 */
  readonly targetIds: readonly FeatureId[];
  /** 適用後の面情報集合 (入力順を可能な限り保持、新規地物は末尾)。 */
  readonly nextFeatures: readonly Feature[];
  /** 新しく作った直轄領が使う新しい頂点。無ければ空。確定が、直轄領の歴史の錨へ入れる。 */
  readonly newVertices: readonly Vertex[];
  /** 新しく作った上位領域と直轄領の id。 */
  readonly createdIds: readonly FeatureId[];
  /** 所属などが変わって続く地物の id。 */
  readonly survivedTouchedIds: readonly FeatureId[];
  /** 次の id-generator 状態 (新規地物採番後)。呼び出し側が引き継ぐ。 */
  readonly idState: IdGeneratorState;
  /**
   * 利用者が付けた直轄領の名前。空欄なら未指定。確定時に、確定の年からの新しい直轄領に使う。より
   * 新しい年にだけ直轄領ができるときも渡す。空欄と、既定の名前と同じ名前を入力したときを
   * 区別するために、直轄領の名前とは別に持つ。
   */
  readonly directDomainNameOverride?: string;
  /** 形の無い期間の後に、また現れる記録へ所属を引き継ぐか。省略すると引き継ぐ。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
}

export interface AffiliationRejected {
  readonly status: typeof AFFILIATION_STATUS.Rejected;
  readonly kind:
    | AffiliationRejectKind
    /** 選んだ地物が、どれももう新しい上位領域のすぐ下にある。 */
    | 'already-there'
    | 'hierarchy'
    | 'internal'
    | DirectDomainRefusal['reason'];
  readonly message: string;
  /** 機械が読む詳しい内容（関係する地物の id など）。 */
  readonly detail?: unknown;
}

/** 編集案組み立ての結果: 編集案、または拒否。 */
export type ProposalResult =
  | { readonly status: 'proposal'; readonly proposal: AffiliationProposal }
  | AffiliationRejected;

/**
 * 移す地物が 1 つも残らなかったときの拒否メッセージ。すでに新しい上位領域の下にあるものがあれば、
 * その名前を表示する。
 */
function rejectNothingMoved(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  dropped: readonly MovedTargetDrop[],
  decision: ParentDecision,
): AffiliationRejected {
  // 名前を引く地物は、どれも `features` に入っている。移さない地物はその年の地物から選んだもので、
  // 上位領域は、その年に有効な所属が指すもの。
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
 * 選んだ上位領域を実際に作る。`create` なら集約地物を作り、その上を `above` で決める。新しい
 * id は、既にある id と重ならないようにする。
 *
 * 作った集約地物と既にある上位領域の間でも、循環と種類を調べる。{@link isLegalNewParent} は移す
 * 地物の側しか見ない。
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

      // さらに上を先に作り、その id をこの集約地物の上位領域にする。
      const aboveResult = realizeDecision(decision.above, taken, gen.state, now, start, end, byId);
      if (!aboveResult.ok) return aboveResult;
      const above = aboveResult.realized;

      const aggregate = buildNewAggregate(newId, decision.spec, above.parentId, start, end);

      // 作る集約地物と、その上の既にある地物の関係を調べる。どちらも新しく作るものなら、
      // 調べなくてよい。
      const aboveParentId = above.parentId;
      if (aboveParentId !== undefined && above.created.length === 0) {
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
        // 面積を持たない点情報・線情報は、上位領域になれない。`existing` は
        // {@link isLegalNewParent} が拒否するが、`create` の上に置くときはそこを通らないので、
        // ここでも拒否する。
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

/** `own`（後から足しても見える）か `reserved` にある id を「使用中」と答える。 */
function reservedWith(own: ReadonlySet<string>, reserved: IdReservation | undefined): IdReservation {
  return reserved === undefined ? own : { has: (id) => own.has(id) || reserved.has(id) };
}

function ok(realized: RealizedDecision): RealizeResult {
  return { ok: true, realized };
}

function rejectResult(rejection: AffiliationRejected): RealizeResult {
  return { ok: false, rejection };
}

/** 新しい集約地物を作る。 */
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

export interface BuildProposalOptions {
  /** 新しい id を作る状態。 */
  readonly idState: IdGeneratorState;
  /** 新しい id に使う時刻。 */
  readonly now: TimeSource;
  /**
   * 新しい id で避けるもの（全部の年の地物・頂点・輪）。`features` は確定の年の分だけなので、
   * 渡さないと、別の年にだけ存在する地物と同じ id を作ることがある。
   */
  readonly reservedIds?: IdReservation;
  /** 新しい上位領域の期間。省略すると、移す地物の期間を全部含む期間にする。 */
  readonly newAggregateStart?: number;
  readonly newAggregateEnd?: number;
  /** 確定の年の頂点の表。直轄領の形を作るのと、集約地物の形を作れるかの検査に使う。 */
  readonly vertexStore: VertexStore;
  /**
   * 利用者が付けた直轄領の名前。空なら「<元の名前> 直轄領」にする（`directDomainName`）。
   * 1 回の所属変更でできる直轄領は多くても 1 つなので、名前も 1 つでよい。
   */
  readonly directDomainNameOverride?: string;
  /** 形の無い期間の後へ引き継ぐかの、ダイアログの選択。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
}

/** 地物 1 つの {@link buildAffiliationProposalForTargets}。 */
export function buildAffiliationProposal(
  features: readonly Feature[],
  targetId: FeatureId,
  decision: ParentDecision,
  options: BuildProposalOptions,
): ProposalResult {
  return buildAffiliationProposalForTargets(features, [targetId], decision, options);
}

/**
 * 移す地物の全部に、同じ上位領域を適用した案を作る。`create` の集約地物は 1 度だけ作り、全部をその
 * 下に置く（連邦化など）。移さない地物は {@link planMovedTargets} が外し、1 つも残らなければ理由を
 * 付けて拒否する。
 */
export function buildAffiliationProposalForTargets(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  decision: ParentDecision,
  options: BuildProposalOptions,
): ProposalResult {
  const { movedIds, dropped } = planMovedTargets(features, targetIds, decision);
  if (movedIds.length === 0) return rejectNothingMoved(features, targetIds, dropped, decision);

  // 新しい id で避けるもの。確定の年の地物と、ほかの年の id（`reservedIds`）。
  const existing = reservedWith(new Set<string>(features.map((f) => f.id)), options.reservedIds);

  // 新規上位領域の存在期間: 指定がなければ対象群の包絡を用いる。
  const period = aggregatePeriod(features, movedIds, options);

  // 新しい上位領域を作る。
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

  // 移す地物ごとに、新しい上位領域にできるかを調べる。最上位なら循環しない。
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

  // 所属を書き換える。利用者が選んだ所属なので `withChosenParentId` を使う。最上位なら印
  // （`topLevelByUser`）を付け、上位領域を選んだなら外す。より新しい記録への引き継ぎ
  // （`parent-carry.ts`）は、この印を参照する。
  const reparented = withCreated.map((f) =>
    isAreaFeature(f) && movedIds.includes(f.id) ? withChosenParentId(f, realized.parentId) : f,
  );

  // 下位領域を全て失った集約地物は、ここでは消さない。どの年にも存在しなくなったものは、
  // 確定の最後に消す（`dropVacatedAggregates`）。

  // 形を持つ末端地物が下位領域を得たら、元の形から下位領域を引いた残りを直轄領にして、下位領域に
  // 足す。作らないと、残りの土地が気づかれないまま消える。{@link validateHierarchy} は元の形と
  // 比べないので、これを検出できない。
  const dd = generateDirectDomains(reparented, realized.idState, options);
  if (dd.status === 'rejected') return dd.rejection;

  // 下位領域を得た末端地物を、形を持たない集約地物に直す。元の土地は、直轄領として残る。
  const promoted = promoteParents(dd.features);

  // 書き換えた後の階層を調べ、違反があれば断る。直轄領の新しい頂点も入れた表を渡す。
  //
  // 確定の前から、その年に存在しない上位領域を指す記録があれば、壊れた所属とはみなさない。
  // みなすと、関係の無い地物の所属変更まで断ることになる。どの年にも存在しない上位領域は、
  // 読み込みと保存の検査が見つける。
  const presentInSomeYear = new Set<FeatureId>();
  for (const f of features) if (f.parentId !== undefined && !byId.has(f.parentId)) presentInSomeYear.add(f.parentId);
  const validationStore = validationVertexStore(options.vertexStore, dd.newVertices);
  // 直轄領のために作った、上位領域と下位領域の辺の交点は、確定時に下位領域の辺にも入れる。検査も
  // 交点を入れた形で行う。入れないと、丸めた交点と下位領域の辺がわずかに重なり、和を
  // 作れないことがある。
  const crossings = dd.newVertices.filter((v) => !options.vertexStore.byId.has(v.id));
  // 調べるのは、その年に存在する地物だけ。下位領域を全て失った集約地物を渡すと、下位領域が
  // 無いという理由で拒否される。
  const standing = standingInSlice(promoted.features);
  const inSlice =
    withCrossingsOnEdges(standing, crossings, validationStore);
  const validation = validateHierarchy(inSlice, {
    presentInSomeYear,
    vertexStore: validationStore,
  });
  if (!validation.ok) {
    const forest = buildForest(inSlice);
    // 和を作れなかった地物。違反した地物の下にある上位領域のこともある。
    const rejectedUnions = validation.violations.map(({ kind, featureIds }) => {
      if (kind !== HIERARCHY_VIOLATION.ShapeUnresolved) return undefined;
      const area = resolveFeatureArea(forest, validationStore, featureIds[0]!);
      return area.status === 'failed' && area.reason.kind === SHAPE_RESOLUTION_FAILURE.UnionRejected
        ? forest.byId.get(area.reason.featureId)
        : undefined;
    });
    const broken = rejectedUnions[0];
    const message = broken !== undefined && !rejectedUnions.includes(undefined)
      ? msgAffiliationUnionRejected(featureDisplayName(broken))
      : MSG_AFFILIATION_HIERARCHY;
    return reject('hierarchy', message, validation.violations);
  }

  // 知らせる地物。移したものと、下位領域を得て集約地物になったもの。新しく作ったものは `createdIds`
  // に入る。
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

/** {@link generateDirectDomains} の結果。 */
type DirectDomainsResult =
  | {
      readonly status: 'ok';
      /** 直轄領 leaf を末尾追加した地物集合。 */
      readonly features: readonly Feature[];
      /** 直轄領が使う新しい頂点。 */
      readonly newVertices: readonly Vertex[];
      /** 生成した直轄領 末端地物の ID (createdIds に加える)。 */
      readonly createdDomainIds: readonly FeatureId[];
      /** 採番後の id-generator 状態 (直轄領の頂点/リング/地物採番を反映)。 */
      readonly idState: IdGeneratorState;
    }
  | { readonly status: 'rejected'; readonly rejection: AffiliationRejected };

/**
 * 下位領域を得た末端地物の全部に直轄領を作り、下位領域に足す。末端地物そのものは、後で
 * {@link promoteParents} が集約地物に直す。
 *
 * - 下位領域が全部を覆うなら、直轄領は作らない。
 * - 形を求められなければ、元の土地が黙って消えるので断る。
 */
function generateDirectDomains(
  features: readonly Feature[],
  idState: IdGeneratorState,
  options: BuildProposalOptions,
): DirectDomainsResult {
  const store = options.vertexStore;
  const forest = buildForest(features);

  // 新しい id で避けるもの。地物と頂点の id と、ほかの年の id（`reservedIds`）。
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
      // 点情報・線情報が下位領域を持つ形は、前の検査で拒否するので、ここには来ない。壊れた
      // 入力のときは、例外を投げずに拒否する。
      return {
        status: 'rejected',
        rejection: reject('internal', MSG_AFFILIATION_INTERNAL, {
          featureId: f.id,
          stage: 'non-leaf-parent',
        }),
      };
    }
    // 空の名前は、指定なしとして既定の名前にする。
    const override = options.directDomainNameOverride;
    const result = attemptDirectDomain(
      f,
      forest,
      store,
      ports,
      MSG_AFFILIATION_OPERATION_NAME,
      override !== undefined && override !== '' ? override : undefined,
    );
    if (result.kind === 'refused') {
      return { status: 'rejected', rejection: reject(result.reason, result.message, result.detail) };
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

/** 検査に使う頂点の表。元の表に、直轄領の新しい頂点を足す。無ければ元の表をそのまま返す。 */
function validationVertexStore(
  base: VertexStore,
  newVertices: readonly Vertex[],
): VertexStore {
  if (newVertices.length === 0) return base;
  return createVertexStore([...base.byId.values(), ...newVertices]);
}

/**
 * 下位領域を持つ末端地物を、形を持たない集約地物に直す。直した地物の id を `promotedIds` で
 * 返す。元の土地は、先に作った直轄領として残る。
 */
function promoteParents(features: readonly Feature[]): {
  readonly features: readonly Feature[];
  readonly promotedIds: readonly FeatureId[];
} {
  const forest = buildForest(features);
  const promotedIds: FeatureId[] = [];
  const next = features.map((f) => {
    if (f.kind !== FEATURE_KIND.Leaf || !hasChildren(forest, f.id)) return f;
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
