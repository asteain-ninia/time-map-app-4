// 隣り合う 2 本の歴史の錨を比べて、その年に何が変わったかを求める。一覧の行に添える文（「名前が
// 変わった: A → B」）を作る。
//
// 比べる項目は、保存の対象（名前・種別・参照名・見た目・作業メモ）と、上位領域・形の全部。
// 漏れると、その項目だけを変えた行に「変化なし」と出てしまう。
//
// 1 つ前の歴史の錨は {@link anchorRowsOf} だけで決め、ほかの所はその組を使う。

import type { AnchorEntry } from '../../domain/anchor-series';
import type { AnchorSnapshot } from '../../domain/anchor';
import { colorInfoEqual } from '../../domain/attributes';
import { pointAppearanceEqual } from '../../domain/point-appearance';
import {
  FEATURE_KIND,
  featureDisplayName,
  isDirectDomainLeaf,
  isTopLevelByUser,
  referencedVertexIds,
  type Feature,
} from '../../domain/feature';
import { samePointAcrossSeam } from '../../domain/geo/seam';
import type { FeatureId } from '../../domain/ids';

import { formatThisTime } from '../timeline/time-display';

import { ANCHOR_DIFF_STRINGS } from './messages';

/** 変わったものの種類。分岐識別子は定数を経由する。 */
export const ANCHOR_CHANGE = {
  /** この歴史の錨から、地物が存在する（前には無かった）。 */
  Appeared: 'appeared',
  /** この歴史の錨から、地物が存在しない。 */
  Disappeared: 'disappeared',
  Name: 'name',
  KindLabel: 'kindLabel',
  ReferenceName: 'referenceName',
  Parent: 'parent',
  /** 上位領域が無いまま、利用者が所属変更で最上位を選んだ（`topLevelByUser`）。 */
  TopLevelChosen: 'topLevelChosen',
  Shape: 'shape',
  /** 見た目（塗り色・境界色・不透明度・パレット・自動配色）。 */
  Style: 'style',
  /** 作業メモ（同上。欄名は詳細文書のまま）。 */
  DetailDocument: 'detailDocument',
} as const;

export type AnchorChangeKind = (typeof ANCHOR_CHANGE)[keyof typeof ANCHOR_CHANGE];

export interface AnchorChange {
  readonly kind: AnchorChangeKind;
  /** 前の値（無いとき null）。画面には「A → B」の形で出す。 */
  readonly before: string | null;
  /** 後の値（無いとき null）。 */
  readonly after: string | null;
}

/**
 * 上位領域の名前を引く関数を、前と後で分けて渡す。元の上位領域の名前は前の写しに、
 * 新しい上位領域の名前は後の写しにしか無いことがある。
 */
export interface ParentNameResolvers {
  readonly before: (id: FeatureId) => string;
  readonly after: (id: FeatureId) => string;
}

/** 名前を引かない（変化の有無だけを見るときは、文字列は要らない）。 */
const NO_PARENT_NAMES: ParentNameResolvers = { before: () => '', after: () => '' };

/** スナップショットから地物を引く（無ければ null）。 */
export function featureInSnapshot(
  snapshot: AnchorSnapshot,
  featureId: FeatureId,
): Feature | null {
  return snapshot.features.find((f) => f.id === featureId) ?? null;
}

/**
 * 頂点の座標を除いた形の構造が変わったか。地物の種類、輪の種類・id・親の輪・一周の側、
 * 頂点の並びを比べる。頂点の id だけを比べると、外周を 2 本に分けた変更や、穴を別の輪へ付け
 * 替えた変更を見落とす。
 *
 * 集約地物は自分の形を持たないので、下位領域の増減は集約地物の行に出さない。
 */
function shapeStructureChanged(before: Feature, after: Feature): boolean {
  if (before.kind !== after.kind) return true;
  if (before.kind === FEATURE_KIND.Leaf && after.kind === FEATURE_KIND.Leaf) {
    const b = before.shape.rings;
    const a = after.shape.rings;
    if (b.length !== a.length) return true;
    for (let i = 0; i < b.length; i += 1) {
      const br = b[i];
      const ar = a[i];
      if (br === undefined || ar === undefined) return true;
      if (br.kind !== ar.kind) return true;
      if (br.id !== ar.id) return true;
      if (br.parentRingId !== ar.parentRingId) return true;
      if (br.circlingSide !== ar.circlingSide) return true;
      if (br.vertexIds.length !== ar.vertexIds.length) return true;
      for (let j = 0; j < br.vertexIds.length; j += 1) {
        if (br.vertexIds[j] !== ar.vertexIds[j]) return true;
      }
    }
    return false;
  }
  return false;
}

/**
 * 形が変わったか。構造に加えて、頂点の座標も比べる。id だけを比べると、頂点を動かした編集を
 * 見落とす。2,000 頂点を超える地物もあるので、違いを見つけたらすぐ止める。
 *
 * 座標は、同じ点かどうかで比べる（`samePointAcrossSeam`）。経度 180 と -180、目盛りに丸める前と
 * 後のように、同じ点でも書き方の違うことがある。
 */
export function shapeChanged(
  before: Feature,
  beforeSnapshot: AnchorSnapshot,
  after: Feature,
  afterSnapshot: AnchorSnapshot,
): boolean {
  if (shapeStructureChanged(before, after)) return true;
  const beforeIds = referencedVertexIds(before);
  const afterIds = referencedVertexIds(after);
  if (beforeIds.length !== afterIds.length) return true;
  for (let i = 0; i < beforeIds.length; i += 1) {
    const bid = beforeIds[i];
    const aid = afterIds[i];
    if (bid !== aid) return true;
    if (bid === undefined || aid === undefined) continue;
    const bv = beforeSnapshot.vertices.byId.get(bid);
    const av = afterSnapshot.vertices.byId.get(aid);
    if (bv === undefined || av === undefined) {
      // 片方だけ引けないのは形の違いとして扱う（黙って「同じ」にしない）。
      if (bv !== av) return true;
      continue;
    }
    if (!samePointAcrossSeam(bv.coordinate, av.coordinate)) return true;
  }
  return false;
}

function pointAppearanceChanged(before: Feature, after: Feature): boolean {
  return before.kind === FEATURE_KIND.Point && after.kind === FEATURE_KIND.Point && !pointAppearanceEqual(before, after);
}

/** 見た目（色・不透明度・パレット・自動配色・点情報のアイコンと大きさ）が変わったか。 */
function styleChanged(before: Feature, after: Feature): boolean {
  const b = before.color;
  const a = after.color;
  return (
    pointAppearanceChanged(before, after) ||
    b.autoColorEnabled !== a.autoColorEnabled ||
    b.fillColor !== a.fillColor ||
    b.fillOpacity !== a.fillOpacity ||
    b.selectedColor !== a.selectedColor ||
    b.selectedOpacity !== a.selectedOpacity ||
    b.borderColor !== a.borderColor
  );
}

/**
 * 隣り合う 2 つの歴史の錨の間で、この地物に起きたすべての変化。`previous` が null なら最初の
 * 歴史の錨なので、地物があれば「現れた」1 件を返す。
 */
export function changesBetween(
  previous: AnchorEntry | null,
  current: AnchorEntry,
  featureId: FeatureId,
  parentNames: ParentNameResolvers = NO_PARENT_NAMES,
): readonly AnchorChange[] {
  const after = featureInSnapshot(current.anchor.snapshot, featureId);
  const before =
    previous === null ? null : featureInSnapshot(previous.anchor.snapshot, featureId);

  if (before === null && after === null) return [];
  if (before === null && after !== null) {
    return [
      { kind: ANCHOR_CHANGE.Appeared, before: null, after: featureDisplayName(after) },
    ];
  }
  if (before !== null && after === null) {
    return [
      { kind: ANCHOR_CHANGE.Disappeared, before: featureDisplayName(before), after: null },
    ];
  }
  if (before === null || after === null) return [];

  const changes: AnchorChange[] = [];
  if (before.attributes.name !== after.attributes.name) {
    changes.push({
      kind: ANCHOR_CHANGE.Name,
      before: featureDisplayName(before),
      after: featureDisplayName(after),
    });
  }
  if ((before.kindLabel ?? '') !== (after.kindLabel ?? '')) {
    changes.push({
      kind: ANCHOR_CHANGE.KindLabel,
      before: before.kindLabel ?? null,
      after: after.kindLabel ?? null,
    });
  }
  if ((before.referenceName ?? '') !== (after.referenceName ?? '')) {
    changes.push({
      kind: ANCHOR_CHANGE.ReferenceName,
      before: before.referenceName ?? null,
      after: after.referenceName ?? null,
    });
  }
  if (before.parentId !== after.parentId) {
    changes.push({
      kind: ANCHOR_CHANGE.Parent,
      before: before.parentId === undefined ? null : parentNames.before(before.parentId),
      after: after.parentId === undefined ? null : parentNames.after(after.parentId),
    });
  } else if (isTopLevelByUser(after) && !isTopLevelByUser(before)) {
    changes.push({ kind: ANCHOR_CHANGE.TopLevelChosen, before: null, after: null });
  }
  if (styleChanged(before, after)) {
    changes.push({ kind: ANCHOR_CHANGE.Style, before: null, after: null });
  }
  if ((before.detailDocument ?? '') !== (after.detailDocument ?? '')) {
    changes.push({ kind: ANCHOR_CHANGE.DetailDocument, before: null, after: null });
  }
  if (
    previous !== null &&
    shapeChanged(before, previous.anchor.snapshot, after, current.anchor.snapshot)
  ) {
    changes.push({ kind: ANCHOR_CHANGE.Shape, before: null, after: null });
  }
  return changes;
}

/**
 * {@link changesBetween} のうち、利用者が書いた変化だけ。終了や削除で歴史の錨が無くなる前の
 * 確認に使う。アプリが作った次の変化は除く。
 *
 * - 末端地物と集約地物が入れ替わっただけの、形の変化。集約地物から末端地物になったときだけ、
 *   利用者がその形を直していれば（`leafShapeDrawn`）除かない。
 * - 自動配色で変わった色（塗り色と選択時の色）。
 * - 上位領域に合わせて変わる、直轄領の名前と色。前後のどちらにも利用者が付けた印が無いものに
 *   限る。
 */
export function userChangesBetween(
  previous: AnchorEntry,
  current: AnchorEntry,
  featureId: FeatureId,
  parentNames: ParentNameResolvers,
  leafShapeDrawn: () => boolean,
): readonly AnchorChange[] {
  const before = featureInSnapshot(previous.anchor.snapshot, featureId);
  const after = featureInSnapshot(current.anchor.snapshot, featureId);
  if (before === null || after === null) return [];
  const follows = isDirectDomainLeaf(after);
  return changesBetween(previous, current, featureId, parentNames).filter(({ kind }) => {
    if (kind === ANCHOR_CHANGE.Name) return !follows || after.directDomainNamedByUser === true || before.directDomainNamedByUser === true;
    if (kind === ANCHOR_CHANGE.Style) {
      if (pointAppearanceChanged(before, after)) return true;
      if (follows) return after.directDomainColorByUser === true || before.directDomainColorByUser === true;
      const { autoColorEnabled, fillColor, selectedColor } = before.color;
      return !(autoColorEnabled && after.color.autoColorEnabled) ||
        !colorInfoEqual(before.color, { ...after.color, fillColor, selectedColor });
    }
    if (kind === ANCHOR_CHANGE.Shape && before.kind !== after.kind) return after.kind === FEATURE_KIND.Leaf && leafShapeDrawn();
    return true;
  });
}

/** 画面に出す言葉（1 か所に集める）。 */
export { ANCHOR_DIFF_STRINGS };

/** 変化 1 件を日本語にする。 */
export function changeSentence(change: AnchorChange): string {
  switch (change.kind) {
    case ANCHOR_CHANGE.Appeared:
      return ANCHOR_DIFF_STRINGS.appeared(change.after ?? '');
    case ANCHOR_CHANGE.Disappeared:
      return ANCHOR_DIFF_STRINGS.disappeared(change.before ?? '');
    case ANCHOR_CHANGE.Name:
      return ANCHOR_DIFF_STRINGS.name(change.before ?? '', change.after ?? '');
    case ANCHOR_CHANGE.KindLabel:
      return ANCHOR_DIFF_STRINGS.kindLabel(change.before, change.after);
    case ANCHOR_CHANGE.ReferenceName:
      return ANCHOR_DIFF_STRINGS.referenceName(change.before, change.after);
    case ANCHOR_CHANGE.Parent:
      return ANCHOR_DIFF_STRINGS.parent(change.before, change.after);
    case ANCHOR_CHANGE.TopLevelChosen:
      return ANCHOR_DIFF_STRINGS.topLevelChosen;
    case ANCHOR_CHANGE.Shape:
      return ANCHOR_DIFF_STRINGS.shape;
    case ANCHOR_CHANGE.Style:
      return ANCHOR_DIFF_STRINGS.style;
    case ANCHOR_CHANGE.DetailDocument:
      return ANCHOR_DIFF_STRINGS.detailDocument;
  }
}

/** 一覧の行に添える文。年は含まない。変化が無ければ {@link ANCHOR_DIFF_STRINGS.noChange}。 */
export function diffSentence(
  previous: AnchorEntry | null,
  current: AnchorEntry,
  featureId: FeatureId,
  parentNames: ParentNameResolvers = NO_PARENT_NAMES,
): string {
  const changes = changesBetween(previous, current, featureId, parentNames);
  if (changes.length === 0) return ANCHOR_DIFF_STRINGS.noChange(formatThisTime(current.start));
  return changes.map(changeSentence).join(ANCHOR_DIFF_STRINGS.separator);
}

/** 一覧の 1 行。1 つ前の歴史の錨は、ここで 1 度だけ決める。 */
export interface AnchorRow {
  readonly entry: AnchorEntry;
  /** 元の系列での 1 つ前の錨（先頭なら null）。 */
  readonly previous: AnchorEntry | null;
}

/** 系列を行の並びにする（その地物の歴史の錨を全部、並びのまま）。 */
export function anchorRowsOf(entries: readonly AnchorEntry[]): readonly AnchorRow[] {
  const out: AnchorRow[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry === undefined) continue;
    const previous = i === 0 ? null : (entries[i - 1] ?? null);
    out.push({ entry, previous });
  }
  return out;
}
