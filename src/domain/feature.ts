// Feature discriminated union: point / line / leaf / aggregate.
//
// The discriminant is the literal `kind` field; a `switch` over features is
// exhaustiveness-checked via `assertNever`. Each variant carries the shared
// fields (id, attributes, color, optional kindLabel, optional parentId,
// optional detailDocument, optional referenceName) plus its own variant-specific data.
//
// KEY INVARIANTS expressed in the types:
//   - Aggregate has NO `shape` field (FR-35). Its area is the runtime union of
//     its children and is computed elsewhere; assigning a shape to an aggregate
//     is a compile error because the field does not exist. We do NOT add a shape
//     field "for symmetry" (lesson 5.25).
//   - No `depth` field on any feature (FR-38): hierarchy depth is derived from
//     the parent chain, never stored, so it cannot drift.
//   - Top-level <=> no parent (FR-34 / FR-39): there is a single optional
//     `parentId`; "is top-level" is derived from its absence. There is no
//     top-level flag. The optional `topLevelByUser` mark (B184) is NOT such a
//     flag: it records WHY a record is top-level (the user chose it, as opposed
//     to the parent having ended) and never decides top-level-ness. The type
//     alone could hold both `parentId` and the mark, so the invariant "mark =>
//     no parentId" is enforced by construction (`buildCommon` drops the mark
//     when a parent is given; `withParentId` drops it on every write).
//   - Vertices are referenced by ID (point: one VertexId; line: ordered
//     VertexId[]), never embedded (tech policy R6).
//   - `kindLabel` (FR-40) is a free display-only string with no bearing on
//     consistency checks.
//   - `detailDocument` (FR-98) is the 作業メモ: free PLAIN text (no formatting,
//     no embedded images, no in-document links) with no bearing on consistency
//     checks; '' is normalized to absent (one canonical empty form). The key keeps
//     its 詳細文書-era name (the save format is not renamed).
//   - `referenceName` (FR-98) is the 参照名: ONE free string naming a material that
//     lives OUTSIDE this app (the app never copies or holds the material). Same
//     discipline as detailDocument: no bearing on consistency, '' → absent.

import { assertNever } from './assert-never';
import type { BasicAttributes, ColorInfo } from './attributes';
import { idToString, type FeatureId, type VertexId } from './ids';
import type { Shape } from './ring';
import { stripInvisibleThenTrim } from './text';
import type { Vertex, VertexStore } from './vertex';

export const FEATURE_KIND = {
  Point: 'point',
  Line: 'line',
  Leaf: 'leaf',
  Aggregate: 'aggregate',
} as const;

export type FeatureKind = (typeof FEATURE_KIND)[keyof typeof FEATURE_KIND];

/** Fields shared by every feature variant. */
export interface FeatureCommon {
  readonly id: FeatureId;
  readonly attributes: BasicAttributes;
  readonly color: ColorInfo;
  /** Free, display-only label (FR-40). Absent if not set. */
  readonly kindLabel?: string;
  /** Parent in the forest (FR-34). Absent <=> this feature is top-level. */
  readonly parentId?: FeatureId;
  /**
   * 作業メモ (FR-98。保存形式の欄名は詳細文書だった頃のまま): free PLAIN text —
   * no formatting, no embedded images, no in-document links — with NO bearing on
   * consistency checks (kindLabel と完全同型の規律). Absent if not set; the empty string is
   * NOT a representable state — every construction/update path normalizes ''
   * to absent via {@link normalizeDetailDocument}, so equality / round-trip
   * never has to distinguish「空文書」from「文書なし」. Living on FeatureCommon
   * means the document is versioned PER ANCHOR SNAPSHOT, exactly like name and
   * color (ユーザー確定済みの per-anchor 方針).
   */
  readonly detailDocument?: string;
  /**
   * 参照名 (FR-98): 本アプリの外にある資料を指す名前を **1 件だけ**持つ自由な文字列。
   * 資料の本文は外が正本で、本アプリは複製も保持もしない（名前を持つだけで、開きも
   * 辿りもしない）。整合性の判定には関与しない。空文字は表せない状態で、作る経路と
   * 書き換える経路の全部が {@link normalizeReferenceName} で absent へ揃える
   * （detailDocument と同じ規律）。錨の写しごとに持つ点も名前・作業メモと同じ。
   */
  readonly referenceName?: string;
  /**
   * **分け残し（直轄領）の印**（FR-37 / 所有者の裁定 2026-09-07「名前で判定してはいけない。
   * データの印で見分ける」）。形を持つ末端が子を得たとき、その「元の形 − 子の和」として
   * 生まれた末端にだけ立つ。立てる所は `promotion/promote.ts` の `buildDirectDomainForLeaf`
   * の 1 か所で、所属変更（U28）・読み込みの修復（U14）・追加の後始末は全部そこを通る。
   *
   * **名前とは無関係**: 利用者が名前を変えても印は残り、利用者が「○○ 直轄領」と名付けた
   * 普通の地物には立たない。kindLabel（自由文・まとめて付け替えられる）とは別の欄にして
   * あるのは、利用者の書き換えで印が付いたり外れたりしないためである。
   *
   * 読む所は {@link isDirectDomainLeaf} の 1 か所（親の候補から外す判定）。値は `true` だけで、
   * 「印なし」は鍵ごと無い形に一本化する（detailDocument の空文字と同じ規律）。
   */
  readonly directDomain?: true;
  /**
   * **利用者が直轄領に自分で名前を付けた印**（B303 / 所有者の答え 2026-12-11「直轄領の名前は上位領域の改名に付いて
   * 行く。利用者が自分で付けた直轄領の名前は守る」）。印の無い直轄領の記録の名前は「<上位領域のその年の名前> 直轄領」
   * に揃える（`promotion/direct-domain-follow.ts` の `syncDirectDomainLooks`）。印のある記録の名前は書き換えない。
   *
   * 立てる所: 所属変更・合体のダイアログで付けた名前で直轄領の区間を書くとき（`materialize-over-time.ts`）と、右の欄で
   * 直轄領の名前を既定の名前と違う名前に変えて保存したとき（`editing/apply-proposal.ts`。既定の名前に戻すと外れる）。
   * 直轄領の印（{@link directDomain}）のある記録にだけ立つ（`buildCommon` が印の無い記録では落とす）。値は `true` だけ。
   */
  readonly directDomainNamedByUser?: true;
  /**
   * **利用者が直轄領の色を自分で直した印**（所有者の答え 2026-12-11「色も上位領域に付いて行く。利用者が右の欄で直轄領の
   * 色を直したときはそれを守る」）。{@link directDomainNamedByUser} と同じ作りで、印の無い直轄領の記録の色は上位領域の
   * その年の色に揃える。立てる所は右の欄で直轄領の色を上位領域の色と違う色に変えて保存したとき（同じ色に戻すと外れる）。
   */
  readonly directDomainColorByUser?: true;
  /**
   * **利用者が所属変更で最上位にした印**（B184 / 所有者の答え 2026-11-08「終わらせた後にわざと
   * 独立させる形はよくある」）。最上位かどうかは今までどおり `parentId` が無いことだけで決まる
   * （FR-39。この印は最上位の旗ではなく「なぜ最上位か」の覚え書き）。最上位の記録には 2 つの
   * 生まれ方がある:
   *   - 利用者が所属変更で「最上位へ」を選んだ／終わりを延ばす確認で「後の記録の所属へ
   *     早める（最上位）」を選んだ ―― この印が立つ。
   *   - 上位領域が終わった・消えた・その年に居ないので帳簿として所属を外した（「○年に終わった
   *     ことにする」B139、削除の昇格、所属変更・結ぶで親の居ない年を外す B135、読み込みの修復の
   *     「最上位にする」、面の中に描いた面の後始末）―― 印は立たない。
   * 印を読む所は 2 つ: 終わらせた上位領域の終わりを外す・後ろへ延ばしたときに下位領域を戻す判定
   * （`affiliation/interval-edit.ts` の `setParentWithin`。印のある記録は戻さない）と、所属変更の
   * 後の記録への引き継ぎ（`affiliation/parent-carry.ts`。印のある記録で止める）。
   *
   * 立てる所は {@link withChosenParentId}（所属変更の確定とその後の記録への引き継ぎ、
   * 終わりを延ばす確認で「後の記録の所属へ早める（最上位）」を選んだとき）だけ。
   * 上位領域を持つ記録には立てられない（{@link withParentId} で親を書くと落ち、`buildCommon` は
   * 親と一緒に渡されても落とす）。値は `true` だけで、「印なし」は鍵ごと無い形に一本化する
   * （`directDomain` と同じ規律）。印の無い記録は今までどおりに読む（印を入れる前のファイルは
   * 全部の最上位の記録が印なし＝帳簿の最上位として扱われ、動きは変わらない）。
   */
  readonly topLevelByUser?: true;
}

/** FR-18: a single vertex. */
export interface PointFeature extends FeatureCommon {
  readonly kind: typeof FEATURE_KIND.Point;
  readonly vertexId: VertexId;
}

/** FR-19: an ordered path of vertices. */
export interface LineFeature extends FeatureCommon {
  readonly kind: typeof FEATURE_KIND.Line;
  readonly vertexIds: readonly VertexId[];
}

/**
 * The minimum number of (resolved) vertices a line needs to be a real,
 * DRAWABLE polyline (FR-19): a single point is not a line — it has no segment.
 * This is the SINGLE source of the「線は2頂点以上」rule (教訓 5.30 過少共有の戒め):
 * the add-tool minimum (add/shape-draft), the edit invariant that deletes a line
 * dropping below it (editing/edit-ops line<2 → delete), the render bridge
 * (ui/map/committed-features) that emits an `EvaluatedLine`, the renderer that
 * builds a `LinePrimitive`, and the hit-test that offers a line's vertices /
 * body all defer here so what is CLIPPED ⊇ what is DRAWN ⊇ what is HIT can never
 * drift apart for a degenerate (1-vertex) line.
 */
export const MIN_LINE_VERTICES = 2;

/**
 * The drawable-line predicate over a RESOLVED-vertex count (or point count): the
 * render bridge / hit-test resolve each `vertexId` at the current time and may
 * end up with fewer usable points than `vertexIds.length`. They share this single
 * rule so the「2頂点未満は描かない＝掴ませない」decision is identical everywhere.
 */
export function isDrawableLineVertexCount(resolvedCount: number): boolean {
  return resolvedCount >= MIN_LINE_VERTICES;
}

/** FR-20: an area defined by a set of rings (territory + hole). */
export interface LeafFeature extends FeatureCommon {
  readonly kind: typeof FEATURE_KIND.Leaf;
  readonly shape: Shape;
}

/**
 * FR-35: an aggregate of child features. It deliberately has NO `shape` field;
 * its area is derived at runtime from its children. It carries only child
 * references.
 */
export interface AggregateFeature extends FeatureCommon {
  readonly kind: typeof FEATURE_KIND.Aggregate;
  readonly childIds: readonly FeatureId[];
}

export type Feature = PointFeature | LineFeature | LeafFeature | AggregateFeature;

// --- Optional-field helpers (exactOptionalPropertyTypes-aware) --------------
//
// With exactOptionalPropertyTypes, "key absent" and "key present = undefined"
// differ. These builders only attach optional keys when a value is provided.

export interface OptionalCommonFields {
  readonly kindLabel?: string;
  readonly parentId?: FeatureId;
  readonly detailDocument?: string;
  /** 参照名（{@link FeatureCommon.referenceName}）。 */
  readonly referenceName?: string;
  /** 分け残し（直轄領）の印（{@link FeatureCommon.directDomain}）。 */
  readonly directDomain?: true;
  /** 利用者が直轄領に名前を付けた印（{@link FeatureCommon.directDomainNamedByUser}）。直轄領の印と一緒のときだけ立つ。 */
  readonly directDomainNamedByUser?: true;
  /** 利用者が直轄領の色を直した印（{@link FeatureCommon.directDomainColorByUser}）。直轄領の印と一緒のときだけ立つ。 */
  readonly directDomainColorByUser?: true;
  /** 利用者が所属変更で最上位にした印（{@link FeatureCommon.topLevelByUser}）。親と一緒なら落ちる。 */
  readonly topLevelByUser?: true;
}

/**
 * The maximum allowed length (in UTF-16 code units, i.e. `string.length` — the
 * same measure Zod's `z.string().max()` uses) of a作業メモ (FR-98; 内部名は詳細文書).
 *
 * SINGLE shared bound, defined HERE on the domain side (the import direction is
 * persistence → domain, never the reverse — the `MAX_COORDINATE_MAGNITUDE` /
 * `MAX_YEAR` precedent) and enforced on BOTH sides of persistence (WRITE⊆READ,
 * the `isPersistedYear` discipline):
 *   - WRITE: every domain construction/update path funnels through
 *     {@link normalizeDetailDocument}, which REJECTS an over-long document at
 *     birth (RangeError) — so an in-memory feature the schema would refuse to
 *     load back is unrepresentable, and「保存できたが二度と開けない .gimoza」
 *     (manifest-level reject on next open = 全損) cannot be produced.
 *   - READ: `persistence/schema.ts` enforces the SAME constant as
 *     `z.string().max(...)` at the load boundary (and re-exports it), so the two
 *     bounds can never drift apart.
 * The FR-98 editor's save guard must import THIS constant (directly or via the
 * domain/persistence barrels) for its pre-dispatch length check.
 */
export const MAX_DETAIL_DOCUMENT_LENGTH = 100_000;

/**
 * Canonicalize a作業メモ value: `''`(空のメモ) collapses to `undefined`(absent), so
 * there is exactly ONE representation of「文書なし」everywhere (教訓 5.30 単一真実源).
 * This is enforced at BOTH construction boundaries — {@link buildCommon} (which every
 * constructor and the persistence deserializer funnel through, so even a hand-crafted
 * manifest carrying `detailDocument: ''` loads as absent) and
 * {@link withDetailDocument} (the in-memory update path) — so `featuresEqual` /
 * round-trip identity never see a present-`''` vs absent mismatch. Exported for the
 * FR-98 editor's no-op guard (draft と現文書の正規形比較).
 *
 * REJECT AT BIRTH (createCoordinate の非有限/過大拒否と同じ規律): a document
 * longer than {@link MAX_DETAIL_DOCUMENT_LENGTH} throws a RangeError here — the
 * single seam every construction path shares — instead of being truncated
 * (silent data loss) or carried along (an in-memory feature the persistence
 * schema would reject on the next load, breaking WRITE⊆READ). Callers that
 * accept free user input (the FR-98 editor) must length-guard with the same
 * constant BEFORE dispatching, showing an honest failure message.
 */
export function normalizeDetailDocument(detailDocument: string | undefined): string | undefined {
  if (detailDocument === undefined || detailDocument.length === 0) return undefined;
  if (detailDocument.length > MAX_DETAIL_DOCUMENT_LENGTH) {
    throw new RangeError(
      `detailDocument exceeds MAX_DETAIL_DOCUMENT_LENGTH (${detailDocument.length} > ${MAX_DETAIL_DOCUMENT_LENGTH})`,
    );
  }
  return detailDocument;
}

/**
 * Canonicalize a参照名 (FR-98): 前後の空白を落とし、空なら `undefined`（absent）。空白だけの参照名が
 * そのまま保存され、詳細表示に「（なし）」が出なかった（検証の指摘 D3）。the same single
 * canonical-empty rule as {@link normalizeDetailDocument}（作業メモは改行・末尾の空白を保つので
 * trim しない）. Enforced at both construction boundaries ({@link buildCommon} — every constructor
 * and the persistence deserializer — and {@link withReferenceName}). No length bound: like
 * kindLabel, it is a short free label and the schema declares no maximum either.
 */
export function normalizeReferenceName(referenceName: string | undefined): string | undefined {
  return normalizeShortLabel(referenceName);
}

/**
 * Canonicalize a種別ラベル (FR-40): 参照名と同じ規則（前後の空白を落とし、空なら absent）。
 * {@link buildCommon}（構築と読み込み）と {@link withKindLabel}（書き換え）の両方が通る 1 本。
 * 空文字を absent へ落とす写しが UI 側に散っていた（§5.44）。
 */
export function normalizeKindLabel(kindLabel: string | undefined): string | undefined {
  return normalizeShortLabel(kindLabel);
}

/** 1 行の自由なラベル（種別・参照名）の正規化。前後の空白を落とし、空なら absent。 */
function normalizeShortLabel(label: string | undefined): string | undefined {
  if (label === undefined) return undefined;
  const trimmed = label.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function buildCommon(
  id: FeatureId,
  attributes: BasicAttributes,
  color: ColorInfo,
  optional: OptionalCommonFields,
): FeatureCommon {
  // exactOptionalPropertyTypes: attach an optional key ONLY when a value is
  // provided — never write a present-`undefined` key.
  const common: {
    id: FeatureId;
    attributes: BasicAttributes;
    color: ColorInfo;
    kindLabel?: string;
    parentId?: FeatureId;
    detailDocument?: string;
    referenceName?: string;
    directDomain?: true;
    directDomainNamedByUser?: true;
    directDomainColorByUser?: true;
    topLevelByUser?: true;
  } = { id, attributes, color };
  const kindLabel = normalizeKindLabel(optional.kindLabel);
  if (kindLabel !== undefined) common.kindLabel = kindLabel;
  if (optional.parentId !== undefined) common.parentId = optional.parentId;
  const detailDocument = normalizeDetailDocument(optional.detailDocument);
  if (detailDocument !== undefined) common.detailDocument = detailDocument;
  const referenceName = normalizeReferenceName(optional.referenceName);
  if (referenceName !== undefined) common.referenceName = referenceName;
  if (optional.directDomain === true) common.directDomain = true;
  if (optional.directDomain === true && optional.directDomainNamedByUser === true) common.directDomainNamedByUser = true;
  if (optional.directDomain === true && optional.directDomainColorByUser === true) common.directDomainColorByUser = true;
  // 「利用者が最上位にした」印は、上位領域を持つ記録には立てられない（最上位でないものに
  // 「なぜ最上位か」は無い）。親と一緒に渡されたら落とす。
  if (optional.topLevelByUser === true && optional.parentId === undefined) common.topLevelByUser = true;
  return common;
}

/**
 * The optional common fields (kindLabel / parentId / detailDocument / referenceName) a feature
 * currently carries, as an {@link OptionalCommonFields} bag ready to feed back into
 * a constructor. SINGLE source of the「identity を保存する feature 再構築は任意共有
 * フィールドを全て運ぶ」rule (教訓 5.29 / 5.30): every constructor-based rebuild that
 * PRESERVES a feature's identity (末端→集約の {@link toShapelessAggregate}, 昇格の
 * promotion/promote.ts `promoteFeature`) defers here, so adding a new optional common
 * field (as FR-98 detailDocument did) cannot silently drop it on one path while the
 * others carry it. Newly MINTED features deliberately do NOT use this — a new feature
 * starts with absent optionals.
 */
export function commonOptionalOf(feature: Feature): OptionalCommonFields {
  const out: {
    kindLabel?: string;
    parentId?: FeatureId;
    detailDocument?: string;
    referenceName?: string;
    directDomain?: true;
    directDomainNamedByUser?: true;
    directDomainColorByUser?: true;
    topLevelByUser?: true;
  } = {};
  if (feature.kindLabel !== undefined) out.kindLabel = feature.kindLabel;
  if (feature.parentId !== undefined) out.parentId = feature.parentId;
  if (feature.detailDocument !== undefined) out.detailDocument = feature.detailDocument;
  if (feature.referenceName !== undefined) out.referenceName = feature.referenceName;
  if (feature.directDomain === true) out.directDomain = true;
  if (feature.directDomainNamedByUser === true) out.directDomainNamedByUser = true;
  if (feature.directDomainColorByUser === true) out.directDomainColorByUser = true;
  if (feature.topLevelByUser === true) out.topLevelByUser = true;
  return out;
}

/**
 * 新しく作る地物の名前・年代・色と種別ラベル（FR-97）。追加の道具の入力の画面が組み、追加・穴あけ・分割（片）・
 * 合体（新しく入力した結果。引き継ぐときは元の地物の値）がそのまま受ける。上位領域は道具の側が決めるので、
 * ここには入れない（追加は選んだ上位領域、穴あけと分割は元の地物の上位領域、合体はダイアログの決定）。
 */
export interface NewFeatureProperties {
  readonly attributes: BasicAttributes;
  readonly color: ColorInfo;
  /** 表示だけの種別ラベル（FR-40）。 */
  readonly kindLabel?: string;
}

/**
 * 新しく作る地物（追加・穴あけ・分割・合体・所属変更で作る上位領域）の任意の欄を、値のある欄だけで詰める。
 * 新しい地物が持つ任意の欄は種別ラベルと上位領域だけで、ほかの欄は空から始まる（{@link commonOptionalOf}
 * は既にある地物の欄を写す側で、新しい地物には使わない）。
 */
export function newFeatureOptional(
  parentId: FeatureId | undefined,
  kindLabel: string | undefined,
): OptionalCommonFields {
  if (kindLabel === undefined) return parentId === undefined ? {} : { parentId };
  return parentId === undefined ? { kindLabel } : { kindLabel, parentId };
}

/**
 * この最上位の記録は **利用者が所属変更で最上位にしたもの**か（{@link FeatureCommon.topLevelByUser}）。
 * 偽なら、最上位であっても「上位領域が終わった・消えたので帳簿として外した」か、初めから最上位の記録。
 * 上位領域を持つ記録では常に偽。読む所は `setParentWithin`（戻す判定）と `planParentCarry`（引き継ぎ）。
 */
export function isTopLevelByUser(feature: Feature): boolean {
  return feature.parentId === undefined && feature.topLevelByUser === true;
}

/**
 * この地物は **分け残し（直轄領）** か（FR-37 / 所有者の裁定 2026-09-07）。
 * 印（{@link FeatureCommon.directDomain}）を持つ **末端**だけが真になる。名前は見ない。
 *
 * 末端に限るのは、分け残しが「形を持つ末端」として生まれるからである。別の経路で
 * 集約へ変わった地物に印が残っていても（{@link toShapelessAggregate} は任意欄をすべて
 * 運ぶ）、それはもう分け残しではないので偽を返す。単一の判定（教訓 5.26 / 5.30）。
 */
export function isDirectDomainLeaf(feature: Feature): boolean {
  return feature.kind === FEATURE_KIND.Leaf && feature.directDomain === true;
}

/**
 * 直轄領の印（{@link FeatureCommon.directDomain}）と、名前・色を付けた印を外す（所属は変えない）。所属変更で元の上位領域から
 * 離れた直轄領をふつうの末端地物にする（`promotion/direct-domain-follow.ts` の `releaseMovedDirectDomains`）。純粋。
 */
export function withoutDirectDomainMark<F extends Feature>(feature: F): F {
  if (feature.directDomain !== true) return feature;
  const next: Record<string, unknown> = { ...feature };
  delete next['directDomain'];
  delete next['directDomainNamedByUser'];
  delete next['directDomainColorByUser'];
  return next as F;
}

/**
 * 直轄領の記録に「利用者が名前を付けた」印（{@link FeatureCommon.directDomainNamedByUser}）を立てる・外す。直轄領でない
 * 記録はそのまま返す。純粋。
 */
export function withDirectDomainNamedByUser<F extends Feature>(feature: F, named: boolean): F {
  return withDirectDomainUserMark(feature, 'directDomainNamedByUser', named);
}

/** 直轄領の記録に「利用者が色を直した」印（{@link FeatureCommon.directDomainColorByUser}）を立てる・外す。純粋。 */
export function withDirectDomainColorByUser<F extends Feature>(feature: F, colored: boolean): F {
  return withDirectDomainUserMark(feature, 'directDomainColorByUser', colored);
}

function withDirectDomainUserMark<F extends Feature>(
  feature: F,
  key: 'directDomainNamedByUser' | 'directDomainColorByUser',
  on: boolean,
): F {
  if (!isDirectDomainLeaf(feature) || (feature[key] === true) === on) return feature;
  const next: Record<string, unknown> = { ...feature };
  if (on) next[key] = true;
  else delete next[key];
  return next as F;
}

// --- Constructors -----------------------------------------------------------

export function createPointFeature(
  id: FeatureId,
  attributes: BasicAttributes,
  color: ColorInfo,
  vertexId: VertexId,
  optional: OptionalCommonFields = {},
): PointFeature {
  return { kind: FEATURE_KIND.Point, ...buildCommon(id, attributes, color, optional), vertexId };
}

export function createLineFeature(
  id: FeatureId,
  attributes: BasicAttributes,
  color: ColorInfo,
  vertexIds: readonly VertexId[],
  optional: OptionalCommonFields = {},
): LineFeature {
  return { kind: FEATURE_KIND.Line, ...buildCommon(id, attributes, color, optional), vertexIds };
}

export function createLeafFeature(
  id: FeatureId,
  attributes: BasicAttributes,
  color: ColorInfo,
  shape: Shape,
  optional: OptionalCommonFields = {},
): LeafFeature {
  return { kind: FEATURE_KIND.Leaf, ...buildCommon(id, attributes, color, optional), shape };
}

export function createAggregateFeature(
  id: FeatureId,
  attributes: BasicAttributes,
  color: ColorInfo,
  childIds: readonly FeatureId[],
  optional: OptionalCommonFields = {},
): AggregateFeature {
  // 分け残しの印は末端にしか立たない（集約へ変わったらもう分け残しではない）。
  // 末端→集約の作り直し（toShapelessAggregate / promoteFeature）は任意欄を全部運ぶ
  // ので、ここで落として「集約に印が残る」形を作れなくする。
  const aggregateOptional: OptionalCommonFields =
    optional.directDomain === undefined
      ? optional
      : {
          ...(optional.kindLabel !== undefined ? { kindLabel: optional.kindLabel } : {}),
          ...(optional.parentId !== undefined ? { parentId: optional.parentId } : {}),
          ...(optional.detailDocument !== undefined
            ? { detailDocument: optional.detailDocument }
            : {}),
          ...(optional.referenceName !== undefined
            ? { referenceName: optional.referenceName }
            : {}),
          ...(optional.topLevelByUser === true ? { topLevelByUser: true as const } : {}),
        };
  return {
    kind: FEATURE_KIND.Aggregate,
    ...buildCommon(id, attributes, color, aggregateOptional),
    childIds,
  };
}

// --- Derived: display name (name → id fallback) -----------------------------

/**
 * The human-facing display name for a feature in any selection / list surface
 * (親選択 dropdown, 結合対象/引き継ぎ元 picker, 所属変更候補, 地物一覧, 競合解決
 * radios). An unnamed face is the DEFAULT (the add form commits an empty name),
 * so the raw `attributes.name` is present-but-blank, not absent — a bare `??`
 * never fires. We strip invisible/zero-width code points (which `trim` alone
 * leaves behind, letting an invisible-only name read as non-blank) then trim, and
 * fall back to the feature id whenever nothing visible remains, guaranteeing
 * every option/row carries a visible identifier the user can disambiguate by.
 * Single source of this fallback rule (教訓 5.30): every selection surface defers
 * here instead of re-deriving the rule, so no surface can drift back to blank
 * labels; the invisible-char set is shared via `stripInvisibleThenTrim`.
 */
export function featureDisplayName(feature: Feature): string {
  return visibleFeatureName(feature) ?? idToString(feature.id);
}

/**
 * 地物の名前の欄から、画面で呼べる名前を取り出す。見えない文字を落として空になる・
 * 内部 ID と同じ（検出が名前の欄に ID を入れてくることがある）なら null（＝名前が無い）。
 * 「名前があるか」の判定はこの 1 本で、記録から名前を引く側（`editing/containing-history.ts` の
 * `featureDisplayNameIn` / `latestRecordedNames`）も修復ダイアログもここを通る（教訓 5.44）。
 */
export function visibleFeatureName(feature: Pick<Feature, 'id' | 'attributes'>): string | null {
  const name = stripInvisibleThenTrim(feature.attributes.name);
  if (name.length === 0 || name === idToString(feature.id)) return null;
  return name;
}

// --- Derived: top-level <=> no parent (FR-34 / FR-39) -----------------------

/** A feature is top-level iff it has no parent. Single source of truth. */
export function isTopLevel(feature: Feature): boolean {
  return feature.parentId === undefined;
}

/** Lesson 5.18: emptiness is decided by length, not by a falsy short-circuit. */
export function hasNoChildren(feature: AggregateFeature): boolean {
  return feature.childIds.length === 0;
}

// --- withXxx: shared fields (id, attributes, color, kindLabel, parentId,
// detailDocument, referenceName) --------------------------------------------
//
// These preserve the concrete variant. parentId/kindLabel/detailDocument/referenceName accept
// `undefined` to clear the optional field (re-deriving top-level for parentId).

/**
 * 所属を書き換える（帳簿の経路）。`undefined` は「上位領域が終わった・消えた・その年に居ないので
 * 外す」の最上位で、**利用者が最上位にした印は立てない**。親を書くときも、前の記録に残っていた印は
 * 落とす（印は上位領域を持つ記録には存在できない）。利用者の所属変更は {@link withChosenParentId}。
 */
export function withParentId<F extends Feature>(
  feature: F,
  parentId: FeatureId | undefined,
): F {
  const next: Record<string, unknown> = { ...feature };
  // exactOptionalPropertyTypes: clearing means removing the key entirely.
  delete next['parentId'];
  delete next['topLevelByUser'];
  if (parentId !== undefined) {
    next['parentId'] = parentId;
  }
  return next as F;
}

/**
 * **上位領域がどの年からも無くなったので、所属を外す**（全部の年からの削除の掃除と、確定の後に消えた地物への参照を外す
 * 掃除が通る 1 本。`affiliation/vanished-references.ts` の `scrubFeatureReferences`）。最上位にしたうえで、
 * **直轄領の印も外す**（B349。所有者の答え 2026-12-11「直轄領の印を外し、ふつうの最上位の地物として残す。下位領域と
 * 同じ扱い」）。直轄領は上位領域の「元の形 − 下位領域の和」なので、上位領域が無くなればもう直轄領ではない。
 * 上位領域がその年に居ないだけの記録（読む側が最上位と読む。B191）には使わない。
 */
export function withVanishedParentDetached<F extends Feature>(feature: F): F {
  if (
    !('parentId' in feature) &&
    !('topLevelByUser' in feature) &&
    !('directDomain' in feature) &&
    !('directDomainNamedByUser' in feature) &&
    !('directDomainColorByUser' in feature)
  ) return feature;
  const next: Record<string, unknown> = { ...feature };
  delete next['parentId'];
  delete next['topLevelByUser'];
  delete next['directDomain'];
  delete next['directDomainNamedByUser'];
  delete next['directDomainColorByUser'];
  return next as F;
}

/**
 * **利用者が所属変更で選んだ所属**を書き換える（所属変更の確定とその後の記録への引き継ぎ
 * `applyParentCarry`、終わりを延ばす確認で「後の記録の所属へ早める」を選んだときの
 * 3 か所だけが使う）。`undefined`（「最上位へ」）なら最上位にしたうえで
 * {@link FeatureCommon.topLevelByUser} の印を立てる。上位領域を選んだなら {@link withParentId} と同じ
 * （印は落ちる）。
 */
export function withChosenParentId<F extends Feature>(
  feature: F,
  parentId: FeatureId | undefined,
): F {
  const next = withParentId(feature, parentId);
  if (parentId !== undefined) return next;
  return { ...next, topLevelByUser: true as const };
}

/**
 * Replace the種別ラベル (FR-40). `undefined`、`''`、空白だけは「付いていない」（key removed —
 * {@link normalizeKindLabel} is the single canonical-empty rule）.
 */
export function withKindLabel<F extends Feature>(
  feature: F,
  kindLabel: string | undefined,
): F {
  const next: Record<string, unknown> = { ...feature };
  delete next['kindLabel'];
  const normalized = normalizeKindLabel(kindLabel);
  if (normalized !== undefined) {
    next['kindLabel'] = normalized;
  }
  return next as F;
}

/**
 * Replace the作業メモ (FR-98), preserving the concrete variant and every other
 * field. `undefined` OR `''` clears the field (key removed entirely —
 * {@link normalizeDetailDocument} is the single canonical-empty rule), so a
 * present-but-empty document is unrepresentable.
 */
export function withDetailDocument<F extends Feature>(
  feature: F,
  detailDocument: string | undefined,
): F {
  const next: Record<string, unknown> = { ...feature };
  delete next['detailDocument'];
  const normalized = normalizeDetailDocument(detailDocument);
  if (normalized !== undefined) {
    next['detailDocument'] = normalized;
  }
  return next as F;
}

/**
 * Replace the参照名 (FR-98), preserving the concrete variant and every other field.
 * `undefined` OR `''` clears the field (key removed entirely —
 * {@link normalizeReferenceName} is the single canonical-empty rule).
 */
export function withReferenceName<F extends Feature>(
  feature: F,
  referenceName: string | undefined,
): F {
  const next: Record<string, unknown> = { ...feature };
  delete next['referenceName'];
  const normalized = normalizeReferenceName(referenceName);
  if (normalized !== undefined) {
    next['referenceName'] = normalized;
  }
  return next as F;
}

export function withAttributes<F extends Feature>(
  feature: F,
  attributes: BasicAttributes,
): F {
  return { ...feature, attributes };
}

export function withColor<F extends Feature>(feature: F, color: ColorInfo): F {
  return { ...feature, color };
}

// --- withXxx: variant-specific fields ---------------------------------------

export function withPointVertexId(feature: PointFeature, vertexId: VertexId): PointFeature {
  return { ...feature, vertexId };
}

export function withLineVertexIds(
  feature: LineFeature,
  vertexIds: readonly VertexId[],
): LineFeature {
  return { ...feature, vertexIds };
}

export function withLeafShape(feature: LeafFeature, shape: Shape): LeafFeature {
  return { ...feature, shape };
}

export function withAggregateChildIds(
  feature: AggregateFeature,
  childIds: readonly FeatureId[],
): AggregateFeature {
  return { ...feature, childIds };
}

// --- 末端→集約 transition (FR-35) -------------------------------------------

/**
 * Convert a non-aggregate feature into a shapeless AggregateFeature, preserving
 * the shared fields (id, attributes, color, kindLabel, parentId, detailDocument)
 * and adopting the given child ids. This is the「末端→集約」transition (FR-35): the
 * moment a feature gains children it becomes an aggregate, whose area is the derived
 * union of those children (派生集約=子の和). Its own geometry (a leaf's `shape`, a
 * point's `vertexId`, a line's `vertexIds`) is DROPPED — an aggregate has no shape
 * field, so a former leaf can never silently keep a footprint beyond the union of
 * its children. An already-aggregate feature is returned with its child ids updated
 * (the conversion is idempotent on aggregates).
 *
 * 教訓 5.6: the trigger is the RESULT state (has children), not a creation path —
 * every flow that makes a feature a parent funnels through this single conversion.
 * The optional common fields ride through {@link commonOptionalOf} (単一真実源) so
 * this identity-preserving rebuild can never silently drop one of them (FR-98).
 */
export function toShapelessAggregate(
  feature: Feature,
  childIds: readonly FeatureId[],
): AggregateFeature {
  return createAggregateFeature(
    feature.id,
    feature.attributes,
    feature.color,
    childIds,
    commonOptionalOf(feature),
  );
}

// --- Exhaustiveness demonstration -------------------------------------------
//
// A label function whose `switch` handles every variant. Removing a `case`
// makes the `assertNever(feature)` call a compile error (criterion 1).

export function featureKindLabel(feature: Feature): string {
  switch (feature.kind) {
    case FEATURE_KIND.Point:
      return 'point';
    case FEATURE_KIND.Line:
      return 'line';
    case FEATURE_KIND.Leaf:
      return 'leaf';
    case FEATURE_KIND.Aggregate:
      return 'aggregate';
    default:
      return assertNever(feature);
  }
}

// --- vertex references ------------------------------------------------------

/**
 * Every vertex id a single feature references (point vertex / line path / leaf
 * ring vertices). An aggregate owns no vertices (its area is the runtime union
 * of its children — FR-35), so it references none. SINGLE source of the「地物が
 * 参照する頂点 id」規則 (教訓 5.30): the load-time consistency checks
 * (persistence/consistency), the merge proposal's after-state vertex prune, and
 * the U06 conflict write-back all defer here so what a feature is deemed to cite
 * never drifts apart across units.
 */
export function referencedVertexIds(feature: Feature): VertexId[] {
  const out: VertexId[] = [];
  switch (feature.kind) {
    case FEATURE_KIND.Point:
      out.push(feature.vertexId);
      break;
    case FEATURE_KIND.Line:
      for (const v of feature.vertexIds) out.push(v);
      break;
    case FEATURE_KIND.Leaf:
      for (const ring of feature.shape.rings) {
        for (const v of ring.vertexIds) out.push(v);
      }
      break;
    case FEATURE_KIND.Aggregate:
      break; // no own vertices.
    default:
      assertNever(feature);
  }
  return out;
}

/**
 * 地物が引く頂点の体を、{@link referencedVertexIds} の順に `store` から引く。同じ id は最初の 1 度だけ入れ
 * （自分に 1 点で触れる輪・外周と穴が共有する頂点）、`store` に体の無い id は飛ばす。集約地物は何も引かない。
 */
export function referencedVertexBodies(feature: Feature, store: VertexStore): Vertex[] {
  const out: Vertex[] = [];
  const seen = new Set<VertexId>();
  for (const id of referencedVertexIds(feature)) {
    if (seen.has(id)) continue;
    seen.add(id);
    const body = store.byId.get(id);
    if (body !== undefined) out.push(body);
  }
  return out;
}

/**
 * Prune a vertex store to exactly the ids referenced by `features` (via
 * {@link referencedVertexIds}). Vertices no feature in the set cites are dropped
 * so a history snapshot never carries private vertices of unrelated features —
 * those orphans would otherwise leak into a shared cross-history store and, when
 * an unrelated feature later moves its own like-id vertex, raise a spurious
 * VertexCoordinateDivergence (第7波 データ整合). Legitimately shared vertices (an
 * aggregate child's boundary, a union seam kept by the result leaf) ARE cited by
 * a surviving feature, so they are retained. Input non-destructive.
 */
export function pruneVertexStore(store: VertexStore, features: readonly Feature[]): VertexStore {
  const referenced = new Set<VertexId>();
  for (const feature of features) {
    for (const id of referencedVertexIds(feature)) referenced.add(id);
  }
  const byId = new Map<VertexId, Vertex>();
  for (const id of referenced) {
    const vertex = store.byId.get(id);
    if (vertex !== undefined) byId.set(id, vertex);
  }
  return { byId };
}
