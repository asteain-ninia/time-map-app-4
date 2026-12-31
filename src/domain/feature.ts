// 地物の型。点・線・末端地物・集約地物の 4 種類。
//
// - 集約地物は形を持たない。土地は、下位領域を合わせて計算する。
// - 上位領域（`parentId`）と、最上位・直轄領の印を持つのは、面だけ（{@link AreaCommon}）。
// - 階層の深さは持たない。上位領域をたどって数える。
// - 最上位かどうかは、`parentId` が無いことだけで決まる。`topLevelByUser` は、最上位になった理由の
//   印。
// - 頂点は id で指し、座標は持たない。

import { assertNever } from './assert-never';
import {
  pointLineColorOf,
  type BasicAttributes,
  type Color,
  type ColorInfo,
  type CommonColorInfo,
  type FeatureColorInfo,
  type PointLineColorInfo,
} from './attributes';
import { idToString, type FeatureId, type VertexId } from './ids';
import type { Shape } from './ring';
import { pointAppearanceFields, type PointAppearance, type PointIcon, type PointSize } from './point-appearance';
import { stripInvisibleThenTrim } from './text';
import type { Vertex, VertexStore } from './vertex';

export const FEATURE_KIND = {
  Point: 'point',
  Line: 'line',
  Leaf: 'leaf',
  Aggregate: 'aggregate',
} as const;

export type FeatureKind = (typeof FEATURE_KIND)[keyof typeof FEATURE_KIND];

/** すべての地物に共通の欄。面だけの欄は {@link AreaCommon}。 */
export interface FeatureCommon {
  readonly id: FeatureId;
  readonly attributes: BasicAttributes;
  readonly color: FeatureColorInfo;
  /** 種別ラベル。表示だけに使う。 */
  readonly kindLabel?: string;
  /**
   * 作業メモ。書式の無い文字列で、整合性の検査には使わない。歴史の錨ごとに持つ。空の文字列は、欄が
   * 無い形に揃える（{@link normalizeDetailDocument}）。
   */
  readonly detailDocument?: string;
  /**
   * 参照名。アプリの外にある資料の名前 1 つ。整合性の検査には使わない。空の文字列は、
   * 欄が無い形に揃える（{@link normalizeReferenceName}）。
   */
  readonly referenceName?: string;
}

/** 面（末端地物・集約地物）だけが持つ欄。 */
export interface AreaCommon extends FeatureCommon {
  readonly color: ColorInfo;
  /** 上位領域。無ければ最上位。 */
  readonly parentId?: FeatureId;
  /**
   * 直轄領の印。`promotion/promote.ts` の `buildDirectDomainForLeaf` だけが立てる。
   *
   * 名前では見分けない。名前を変えても印は残り、利用者が「○○ 直轄領」と名付けた普通の地物には
   * 付かない。読むときは {@link isDirectDomainLeaf} を通す。値は `true` だけで、印が無ければ
   * 欄ごと書かない。
   */
  readonly directDomain?: true;
  /**
   * 利用者が直轄領に名前を付けた印。無ければ、名前を「<上位領域のその年の名前> 直轄領」に揃える
   * （`promotion/direct-domain-follow.ts` の `syncDirectDomainLooks`）。
   *
   * 所属変更・結合のダイアログで名前を付けたときと、右サイドバーで既定と違う名前にしたときに
   * 立てる。既定の名前に戻すと外れる。直轄領の記録にだけ付く。
   */
  readonly directDomainNamedByUser?: true;
  /**
   * 利用者が直轄領の色を直した印。無ければ、色を上位領域のその年の色に揃える。右サイドバーで
   * 上位領域と違う色にしたときに立て、同じ色に戻すと外れる。
   */
  readonly directDomainColorByUser?: true;
  /**
   * 利用者が所属変更で最上位にした印。上位領域が終わったり消えたりして最上位になった記録には
   * 付かない。
   *
   * - 読む所: 新しい年の記録への引き継ぎ（`affiliation/parent-carry.ts`。印のある記録で
   *   止める）、中身の変わる歴史の錨の見分け（`affiliation/interval-edit.ts` の
   *   `recordChangeFlags`）、所属変更で動かす地物の見分け（`affiliation/moved-targets.ts`）。
   * - 立てる所: {@link withChosenParentId} だけ。
   *
   * 上位領域を持つ記録には付かない（{@link withParentId} と {@link buildCommon} が落とす）。
   */
  readonly topLevelByUser?: true;
}

/** 面情報だけの欄を、点情報と線情報には置けないようにする型。 */
type NoAreaFields = { readonly [K in Exclude<keyof AreaCommon, keyof FeatureCommon>]?: never };

/** 点情報にだけ置く見た目の欄。 */
type NoPointFields = { readonly [K in keyof PointAppearance]?: never };

export interface PointFeature extends FeatureCommon, NoAreaFields, PointAppearance {
  readonly kind: typeof FEATURE_KIND.Point;
  readonly color: PointLineColorInfo;
  readonly vertexId: VertexId;
}

export interface LineFeature extends FeatureCommon, NoAreaFields, NoPointFields {
  readonly kind: typeof FEATURE_KIND.Line;
  readonly color: PointLineColorInfo;
  readonly vertexIds: readonly VertexId[];
}

/** 線に必要な頂点の数。描画・当たり判定・編集の最小の数が揃うように、どこもこの値を使う。 */
export const MIN_LINE_VERTICES = 2;

/** 線を描けるか。座標の見つかった頂点の数を渡す。`vertexIds` の数より少ないことがある。 */
export function isDrawableLineVertexCount(resolvedCount: number): boolean {
  return resolvedCount >= MIN_LINE_VERTICES;
}

/** 末端地物。領土と穴の輪で形を表す。 */
export interface LeafFeature extends AreaCommon, NoPointFields {
  readonly kind: typeof FEATURE_KIND.Leaf;
  readonly shape: Shape;
}

/** 集約地物。形も、下位領域の一覧も持たない。下位領域は、その `parentId` だけで決まる。 */
export interface AggregateFeature extends AreaCommon, NoPointFields {
  readonly kind: typeof FEATURE_KIND.Aggregate;
}

/** 面。上位領域を持てるのも、上位領域になれるのも、面だけ。 */
export type AreaFeature = LeafFeature | AggregateFeature;

export type Feature = PointFeature | LineFeature | AreaFeature;

/** 地物が面情報（末端地物か集約地物）か。 */
export function isAreaFeature(feature: Feature): feature is AreaFeature {
  return feature.kind === FEATURE_KIND.Leaf || feature.kind === FEATURE_KIND.Aggregate;
}

// 任意の欄は、値があるときだけ書く。値が `undefined` の欄は作らない。

export interface OptionalCommonFields {
  readonly kindLabel?: string;
  readonly detailDocument?: string;
  readonly referenceName?: string;
}

/** 点情報の任意の欄。 */
export interface OptionalPointFields extends OptionalCommonFields, PointAppearance {}

/** 面情報の任意の欄。 */
export interface OptionalAreaFields extends OptionalCommonFields {
  readonly parentId?: FeatureId;
  readonly directDomain?: true;
  /** 直轄領の印と一緒のときだけ付く。 */
  readonly directDomainNamedByUser?: true;
  /** 直轄領の印と一緒のときだけ付く。 */
  readonly directDomainColorByUser?: true;
  /** 上位領域と一緒なら落ちる。 */
  readonly topLevelByUser?: true;
}

/**
 * 作業メモの長さの上限（`string.length`）。作るとき（{@link normalizeDetailDocument}）と
 * 読み込むとき（`persistence/schema.ts`）で同じ値を使う。違うと、保存はできても開けない
 * ファイルができる。
 */
export const MAX_DETAIL_DOCUMENT_LENGTH = 100_000;

/**
 * 作業メモを揃える。空の文字列は `undefined` にする。{@link MAX_DETAIL_DOCUMENT_LENGTH} より
 * 長ければ `RangeError` を投げる。利用者の入力は、渡す前に長さを確かめること。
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

/** 参照名を揃える。前後の空白を落とし、空なら `undefined` にする。長さの上限は無い。 */
export function normalizeReferenceName(referenceName: string | undefined): string | undefined {
  return normalizeShortLabel(referenceName);
}

/** 種別ラベルを揃える。参照名と同じ決まり。 */
export function normalizeKindLabel(kindLabel: string | undefined): string | undefined {
  return normalizeShortLabel(kindLabel);
}

/** 1 行の自由なラベル（種別・参照名）の正規化。前後の空白を落とし、空なら absent。 */
function normalizeShortLabel(label: string | undefined): string | undefined {
  if (label === undefined) return undefined;
  const trimmed = label.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function buildCommon<C extends FeatureColorInfo>(
  id: FeatureId,
  attributes: BasicAttributes,
  color: C,
  optional: OptionalCommonFields,
): FeatureCommon & { readonly color: C } {
  const kindLabel = normalizeKindLabel(optional.kindLabel);
  const detailDocument = normalizeDetailDocument(optional.detailDocument);
  const referenceName = normalizeReferenceName(optional.referenceName);
  return {
    id,
    attributes,
    color,
    ...(kindLabel !== undefined ? { kindLabel } : {}),
    ...(detailDocument !== undefined ? { detailDocument } : {}),
    ...(referenceName !== undefined ? { referenceName } : {}),
  };
}

function buildAreaCommon(
  id: FeatureId,
  attributes: BasicAttributes,
  color: ColorInfo,
  optional: OptionalAreaFields,
): AreaCommon {
  const direct = optional.directDomain === true;
  return {
    ...buildCommon(id, attributes, color, optional),
    ...(optional.parentId !== undefined ? { parentId: optional.parentId } : {}),
    ...(direct ? { directDomain: true as const } : {}),
    ...(direct && optional.directDomainNamedByUser === true ? { directDomainNamedByUser: true as const } : {}),
    ...(direct && optional.directDomainColorByUser === true ? { directDomainColorByUser: true as const } : {}),
    ...(optional.topLevelByUser === true && optional.parentId === undefined ? { topLevelByUser: true as const } : {}),
  };
}

/** 利用者が入れた共通の任意の欄。所属や直轄領の印とは分けて渡す。 */
export function commonUserOptionalOf(feature: OptionalCommonFields): OptionalCommonFields {
  return {
    ...(feature.kindLabel === undefined ? {} : { kindLabel: feature.kindLabel }),
    ...(feature.detailDocument === undefined ? {} : { detailDocument: feature.detailDocument }),
    ...(feature.referenceName === undefined ? {} : { referenceName: feature.referenceName }),
  };
}

/**
 * 面が持つ任意の欄を、作り直すときに渡せる形で返す。同じ地物を作り直す所はここを通し、
 * 欄を落とさないようにする。新しい地物には使わない。
 */
export function commonOptionalOf(feature: AreaFeature): OptionalAreaFields {
  const { kindLabel, ...userFields } = commonUserOptionalOf(feature);
  return {
    ...(kindLabel === undefined ? {} : { kindLabel }),
    ...(feature.parentId === undefined ? {} : { parentId: feature.parentId }),
    ...userFields,
    ...(feature.directDomain === true ? { directDomain: true as const } : {}),
    ...(feature.directDomainNamedByUser === true ? { directDomainNamedByUser: true as const } : {}),
    ...(feature.directDomainColorByUser === true ? { directDomainColorByUser: true as const } : {}),
    ...(feature.topLevelByUser === true ? { topLevelByUser: true as const } : {}),
  };
}

/**
 * 新しく作る地物の名前・年代・色・種別ラベル。上位領域は、ツールごとに決め方が違うので含めない。
 * 点情報と線情報を作るときは、色から境界色を除く。
 */
export interface NewFeatureProperties {
  readonly attributes: BasicAttributes;
  readonly color: ColorInfo;
  /** 表示だけの種別ラベル。 */
  readonly kindLabel?: string;
}

/** 新しく作る面の任意の欄。持つのは、種別ラベルと上位領域だけ。 */
export function newFeatureOptional(
  parentId: FeatureId | undefined,
  kindLabel: string | undefined,
): OptionalAreaFields {
  if (kindLabel === undefined) return parentId === undefined ? {} : { parentId };
  return parentId === undefined ? { kindLabel } : { kindLabel, parentId };
}

/**
 * 利用者が所属変更で最上位にした記録か。上位領域が無くなって最上位になった記録と、
 * 初めから最上位の記録は偽。
 */
export function isTopLevelByUser(feature: Feature): boolean {
  return feature.parentId === undefined && feature.topLevelByUser === true;
}

/** 直轄領か。印を持つ末端だけが真。名前は見ない。 */
export function isDirectDomainLeaf(feature: Feature): boolean {
  return feature.kind === FEATURE_KIND.Leaf && feature.directDomain === true;
}

/** 直轄領の印と、名前・色を付けた印を外す。所属は変えない。 */
export function withoutDirectDomainMark<F extends { readonly directDomain?: true }>(feature: F): F {
  if (feature.directDomain !== true) return feature;
  const next: Record<string, unknown> = { ...feature };
  delete next['directDomain'];
  delete next['directDomainNamedByUser'];
  delete next['directDomainColorByUser'];
  return next as F;
}

/** 「利用者が名前を付けた」印を立てる・外す。直轄領でない記録は、そのまま返す。 */
export function withDirectDomainNamedByUser<F extends Feature>(feature: F, named: boolean): F {
  return withDirectDomainUserMark(feature, 'directDomainNamedByUser', named);
}

/** 「利用者が色を直した」印を立てる・外す。直轄領でない記録は、そのまま返す。 */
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

export function createPointFeature(
  id: FeatureId,
  attributes: BasicAttributes,
  color: PointLineColorInfo,
  vertexId: VertexId,
  optional: OptionalPointFields = {},
): PointFeature {
  return { kind: FEATURE_KIND.Point, ...buildCommon(id, attributes, color, optional), vertexId, ...pointAppearanceFields(optional) };
}

export function createLineFeature(
  id: FeatureId,
  attributes: BasicAttributes,
  color: PointLineColorInfo,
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
  optional: OptionalAreaFields = {},
): LeafFeature {
  return { kind: FEATURE_KIND.Leaf, ...buildAreaCommon(id, attributes, color, optional), shape };
}

export function createAggregateFeature(
  id: FeatureId,
  attributes: BasicAttributes,
  color: ColorInfo,
  optional: OptionalAreaFields = {},
): AggregateFeature {
  // 集約地物は直轄領ではないので、末端地物から引き継いだ印を落とす。
  return {
    kind: FEATURE_KIND.Aggregate,
    ...buildAreaCommon(id, attributes, color, withoutDirectDomainMark(optional)),
  };
}

/**
 * 画面に出す名前。見える文字が無ければ id を返す。空白のほか、幅の無い文字だけの名前も、
 * 無いものとする。
 */
export function featureDisplayName(feature: Feature): string {
  return visibleFeatureName(feature) ?? idToString(feature.id);
}

/**
 * 名前の欄にある、見える名前を返す。見える文字が無いか、id と同じ（検出の処理が名前の欄に id を
 * 入れることがある）なら null を返す。
 */
export function visibleFeatureName(feature: Pick<Feature, 'id' | 'attributes'>): string | null {
  const name = stripInvisibleThenTrim(feature.attributes.name);
  if (name.length === 0 || name === idToString(feature.id)) return null;
  return name;
}

/** 最上位か（上位領域が無いか）。 */
export function isTopLevel(feature: Feature): boolean {
  return feature.parentId === undefined;
}

// ここから下の `with…` は、地物の種類を変えずに 1 つの欄を書き換える。`undefined` を渡すと、
// 任意の欄は無くなる。

/**
 * 所属を書き換える。`undefined` は、上位領域が無くなったために最上位にすることを表し、利用者が
 * 最上位にした印は付けない。前の記録の印も外す。利用者の所属変更は {@link withChosenParentId} を
 * 使う。
 */
export function withParentId<F extends AreaFeature>(
  feature: F,
  parentId: FeatureId | undefined,
): F {
  const next: Record<string, unknown> = { ...feature };
  delete next['parentId'];
  delete next['topLevelByUser'];
  if (parentId !== undefined) {
    next['parentId'] = parentId;
  }
  return next as F;
}

/**
 * 上位領域がすべての年から無くなったので、所属を外す。最上位にして、直轄領の印も外す。
 * 上位領域がその年に存在しないだけの記録には使わない。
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
 * 利用者が所属変更で選んだ所属を書き込む。`undefined`（最上位へ）なら、
 * {@link AreaCommon.topLevelByUser} の印を立てる。
 */
export function withChosenParentId<F extends AreaFeature>(
  feature: F,
  parentId: FeatureId | undefined,
): F {
  const next = withParentId(feature, parentId);
  if (parentId !== undefined) return next;
  return { ...next, topLevelByUser: true as const };
}

/** 種別ラベルを替える。空なら欄を消す（{@link normalizeKindLabel}）。 */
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

/** 作業メモを替える。空なら欄を消す（{@link normalizeDetailDocument}）。 */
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

/** 参照名を替える。空なら欄を消す（{@link normalizeReferenceName}）。 */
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

/** 色を替える。種類の決まらない地物に面情報の色を入れるときは、{@link withColorValues} を使う。 */
export function withColor<F extends Feature>(feature: F, color: F['color']): F {
  return { ...feature, color };
}

/**
 * 入力欄などの値から、色を作り直す。境界色と自動配色の許可を使うのは面情報だけで、
 * `values` に無ければ、いまの値を残す。
 */
export function withColorValues(
  feature: Feature,
  values: CommonColorInfo & { readonly autoColorEnabled?: boolean | undefined; readonly borderColor?: Color | undefined },
): Feature {
  const common = pointLineColorOf(values);
  return isAreaFeature(feature)
    ? withColor(feature, { autoColorEnabled: values.autoColorEnabled ?? feature.color.autoColorEnabled, ...common,
        borderColor: values.borderColor ?? feature.color.borderColor })
    : withColor(feature, common);
}

export function withPointVertexId(feature: PointFeature, vertexId: VertexId): PointFeature {
  return { ...feature, vertexId };
}

/** 点の見た目だけを取り替える。既定に戻した欄は取り除き、頂点番号や他の属性はそのまま。 */
export function withPointAppearance(feature: PointFeature, pointIcon: PointIcon, pointSize: PointSize): PointFeature {
  const fields = pointAppearanceFields({ pointIcon, pointSize });
  if (feature.pointIcon === fields.pointIcon && feature.pointSize === fields.pointSize) return feature;
  const next = { ...feature };
  delete next.pointIcon;
  delete next.pointSize;
  return { ...next, ...fields };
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

/**
 * 面を、形の無い集約地物に変える。下位領域を持った面は、必ずここを通す。末端地物の形は捨て、
 * 共通の欄は {@link commonOptionalOf} で引き継ぐ。集約地物に使っても変わらない。
 */
export function toShapelessAggregate(feature: AreaFeature): AggregateFeature {
  return createAggregateFeature(
    feature.id,
    feature.attributes,
    feature.color,
    commonOptionalOf(feature),
  );
}

/** 地物が使う頂点の id。集約地物は形を持たないので、空。 */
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
      break;
    default:
      assertNever(feature);
  }
  return out;
}

/**
 * 地物が使う頂点を、{@link referencedVertexIds} の順に `store` から取る。同じ id は 1 度だけで、
 * 見つからない id は飛ばす。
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
 * `features` が使う頂点だけを残した `store`。残しておくと、関係の無い地物が後で頂点を
 * 動かしたときに、同じ id の座標が食い違う。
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
