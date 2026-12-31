// 「錨編集」の項目の一覧と見比べ。歴史の錨 1 つの項目を、1 つ古い錨か 1 つ新しい錨から写す。
//
// 錨はいつもその年の地物の全部を持つので、改名しただけの錨も形を固定する。その形だけを隣の錨と
// 同じに戻す、といった直し方に使う。写すのは 1 回きりで、後から写し元を変えても付いて行かない。
//
// 項目は、地物の型の全部の欄を {@link FIELD_ROLE} で分類して決める。欄を足すと型検査が止まるので、
// 漏れない。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { singleArea, soleDirectDomainAt } from '../hierarchy/sole-direct-domain';
import type { AnchorEntry, AnchorSeries } from '../anchor-series';
import { colorInfoEqual, pointLineColorOf, type BasicAttributes } from '../attributes';
import { FEATURE_KIND, isAreaFeature, isDirectDomainLeaf, withVanishedParentDetached, type Feature } from '../feature';
import { isDissolvedAt } from '../hierarchy/existence';
import { pointIconOf, pointSizeOf } from '../point-appearance';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { samePointAcrossSeam } from '../geo/seam';
import type { AnchorId, FeatureId, VertexId } from '../ids';
import { sameRecordedShape } from '../shape-record';
import { getVertex, type VertexStore } from '../vertex';

/** 写せる項目。並びは {@link ANCHOR_EDIT_ITEMS}。 */
export const ANCHOR_EDIT_ITEM = {
  Name: 'name',
  KindLabel: 'kindLabel',
  Shape: 'shape',
  Parent: 'parent',
  Color: 'color',
  PointIcon: 'pointIcon',
  PointSize: 'pointSize',
  ReferenceName: 'referenceName',
  DetailDocument: 'detailDocument',
} as const;

export type AnchorEditItem = (typeof ANCHOR_EDIT_ITEM)[keyof typeof ANCHOR_EDIT_ITEM];

export const ANCHOR_EDIT_ITEMS: readonly AnchorEditItem[] = Object.values(ANCHOR_EDIT_ITEM);

/** 写し元。 */
export const ANCHOR_EDIT_SOURCE = {
  /** 1 つ古い錨（途切れを挟んでいてもよい）。 */
  Older: 'older',
  /** 1 つ新しい錨（途切れを挟んでいてもよい）。 */
  Newer: 'newer',
} as const;

export type AnchorEditSource = (typeof ANCHOR_EDIT_SOURCE)[keyof typeof ANCHOR_EDIT_SOURCE];

/** 項目ごとの写し元。書いていない項目はそのまま。 */
export type AnchorEditChoices = Partial<Readonly<Record<AnchorEditItem, AnchorEditSource>>>;

/** 写さない欄の理由。 */
export const NOT_COPIED = {
  /** 地物を見分ける値。どの錨でも同じ。 */
  Identity: 'identity',
  /** ほかの記録から決まる値（直轄領の印）。写すと、決める側の記録と食い違う。 */
  Derived: 'derived',
  /** 読む所の無い飾りの値（存在期間は歴史の錨の区間が決める）。 */
  Unused: 'unused',
} as const;

type FieldRole = AnchorEditItem | (typeof NOT_COPIED)[keyof typeof NOT_COPIED];
type KeysOfUnion<T> = T extends unknown ? keyof T : never;

/** 地物の全部の欄の役割。`attributes` は {@link ATTRIBUTE_ROLE} で分ける。 */
export const FIELD_ROLE: Readonly<Record<Exclude<KeysOfUnion<Feature>, 'attributes'>, FieldRole>> = {
  id: NOT_COPIED.Identity,
  kind: NOT_COPIED.Identity,
  color: ANCHOR_EDIT_ITEM.Color,
  pointIcon: ANCHOR_EDIT_ITEM.PointIcon,
  pointSize: ANCHOR_EDIT_ITEM.PointSize,
  kindLabel: ANCHOR_EDIT_ITEM.KindLabel,
  parentId: ANCHOR_EDIT_ITEM.Parent,
  // 上位領域と一緒に写す。比べるのは上位領域だけなので、この値だけが違う錨どうしは「同じ」になる。
  topLevelByUser: ANCHOR_EDIT_ITEM.Parent,
  detailDocument: ANCHOR_EDIT_ITEM.DetailDocument,
  referenceName: ANCHOR_EDIT_ITEM.ReferenceName,
  directDomain: NOT_COPIED.Derived,
  // 直轄領の名前と色を写したときは、写した値と上位領域の値から決め直す
  // （`promotion/direct-domain-follow.ts`）。
  directDomainNamedByUser: NOT_COPIED.Derived,
  directDomainColorByUser: NOT_COPIED.Derived,
  vertexId: ANCHOR_EDIT_ITEM.Shape,
  vertexIds: ANCHOR_EDIT_ITEM.Shape,
  shape: ANCHOR_EDIT_ITEM.Shape,
};

export const ATTRIBUTE_ROLE: Readonly<Record<keyof BasicAttributes, FieldRole>> = {
  name: ANCHOR_EDIT_ITEM.Name,
  startYear: NOT_COPIED.Unused,
  endYear: NOT_COPIED.Unused,
};

/** 錨 1 つと、その錨に載る地物。 */
export interface AnchorEditRecord {
  readonly entry: AnchorEntry;
  readonly feature: Feature;
}

/** 隣の錨のその項目を写せるか。 */
export const ANCHOR_EDIT_CELL = {
  /** 値が違い、写せる。 */
  Differs: 'differs',
  /** 値が同じで、写しても変わらない。 */
  Same: 'same',
  /** その側に錨が無い。 */
  NoAnchor: 'noAnchor',
  /** その錨では、この項目を持たない種類の地物になっている（形を持たない集約地物・直轄領）。 */
  NotHeld: 'notHeld',
} as const;

export type AnchorEditCell = (typeof ANCHOR_EDIT_CELL)[keyof typeof ANCHOR_EDIT_CELL];

export interface AnchorEditRow {
  readonly item: AnchorEditItem;
  readonly cells: Readonly<Record<AnchorEditSource, AnchorEditCell>>;
}

/** 選んだ錨と両隣の錨の見比べ。 */
export interface AnchorEditTable {
  readonly target: AnchorEditRecord;
  readonly sources: Readonly<Record<AnchorEditSource, AnchorEditRecord | undefined>>;
  readonly rows: readonly AnchorEditRow[];
}

/** 地物がその項目を持つ種類か。直轄領の上位領域は、直轄領である間は変えられない。 */
function holds(feature: Feature, item: AnchorEditItem): boolean {
  if (item === ANCHOR_EDIT_ITEM.Shape) return feature.kind !== FEATURE_KIND.Aggregate;
  if (item === ANCHOR_EDIT_ITEM.Parent) return isAreaFeature(feature) && !isDirectDomainLeaf(feature);
  if (item === ANCHOR_EDIT_ITEM.PointIcon || item === ANCHOR_EDIT_ITEM.PointSize) return feature.kind === FEATURE_KIND.Point;
  return true;
}

function samePoints(
  a: readonly VertexId[], aStore: VertexStore, b: readonly VertexId[], bStore: VertexStore,
): boolean {
  return a.length === b.length && a.every((id, i) => {
    const [p, q] = [getVertex(aStore, id)?.coordinate, getVertex(bStore, b[i]!)?.coordinate];
    return id === b[i] && p !== undefined && q !== undefined && samePointAcrossSeam(p, q);
  });
}

function sameValue(a: AnchorEditRecord, b: AnchorEditRecord, item: AnchorEditItem): boolean {
  const [f, g] = [a.feature, b.feature];
  switch (item) {
    case ANCHOR_EDIT_ITEM.Name:
      return f.attributes.name === g.attributes.name;
    case ANCHOR_EDIT_ITEM.KindLabel:
      return f.kindLabel === g.kindLabel;
    case ANCHOR_EDIT_ITEM.ReferenceName:
      return f.referenceName === g.referenceName;
    case ANCHOR_EDIT_ITEM.DetailDocument:
      return f.detailDocument === g.detailDocument;
    case ANCHOR_EDIT_ITEM.Color:
      // 種類が異なる記録では、両方が持つ色だけを写す。
      return isAreaFeature(f) === isAreaFeature(g) ? colorInfoEqual(f.color, g.color)
        : colorInfoEqual(pointLineColorOf(f.color), pointLineColorOf(g.color));
    case ANCHOR_EDIT_ITEM.PointIcon:
      return f.kind === FEATURE_KIND.Point && g.kind === FEATURE_KIND.Point && pointIconOf(f) === pointIconOf(g);
    case ANCHOR_EDIT_ITEM.PointSize:
      return f.kind === FEATURE_KIND.Point && g.kind === FEATURE_KIND.Point && pointSizeOf(f) === pointSizeOf(g);
    case ANCHOR_EDIT_ITEM.Parent:
      return f.parentId === g.parentId;
    case ANCHOR_EDIT_ITEM.Shape: {
      const [s, t] = [a.entry.anchor.snapshot.vertices, b.entry.anchor.snapshot.vertices];
      if (f.kind === FEATURE_KIND.Leaf && g.kind === FEATURE_KIND.Leaf) return sameRecordedShape(f, s, g, t);
      if (f.kind === FEATURE_KIND.Line && g.kind === FEATURE_KIND.Line) return samePoints(f.vertexIds, s, g.vertexIds, t);
      if (f.kind === FEATURE_KIND.Point && g.kind === FEATURE_KIND.Point) return samePoints([f.vertexId], s, [g.vertexId], t);
      return false;
    }
  }
}

function cellOf(target: AnchorEditRecord, source: AnchorEditRecord | undefined, item: AnchorEditItem): AnchorEditCell {
  if (source === undefined) return ANCHOR_EDIT_CELL.NoAnchor;
  if (!holds(source.feature, item)) return ANCHOR_EDIT_CELL.NotHeld;
  if (item === ANCHOR_EDIT_ITEM.Shape && source.feature.kind !== target.feature.kind) return ANCHOR_EDIT_CELL.NotHeld;
  return sameValue(target, source, item) ? ANCHOR_EDIT_CELL.Same : ANCHOR_EDIT_CELL.Differs;
}

/** 解散した直轄領を、地図と同じふつうの地物として見比べるための記録。 */
interface AnchorEditReading {
  readonly histories: readonly FeatureHistory[];
  readonly calendar: Calendar;
}

function recordOf(
  entry: AnchorEntry | undefined, featureId: FeatureId, reading: AnchorEditReading,
): AnchorEditRecord | undefined {
  const feature = entry?.anchor.snapshot.features.find((f) => f.id === featureId);
  if (entry === undefined || feature === undefined) return undefined;
  if (feature.kind === FEATURE_KIND.Aggregate) {
    const { histories, calendar } = reading;
    const sole = soleDirectDomainAt(histories, featureId, entry.start, calendar);
    if (sole !== undefined) {
      // 見比べる年と名前は国の錨、形と頂点はその年の直轄領から取る。
      const leaf = singleArea(feature, sole.domain);
      const snapshot = createAnchorSnapshot([leaf], sole.vertices);
      return { entry: { ...entry, anchor: createAnchor(entry.anchor.id, snapshot) }, feature: leaf };
    }
  }
  // 上位領域が終わった後の年では、直轄領の印と所属を外した状態で表示する。記録は書き換えない。
  const released = isDirectDomainLeaf(feature) && feature.parentId !== undefined &&
    isDissolvedAt(reading.histories, entry.start, reading.calendar)(feature.parentId);
  return { entry, feature: released ? withVanishedParentDetached(feature) : feature };
}

/** 錨 `anchorId` と両隣の錨を見比べる。錨が無ければ undefined。 */
export function anchorEditTable(
  series: AnchorSeries,
  featureId: FeatureId,
  anchorId: AnchorId,
  reading: AnchorEditReading,
): AnchorEditTable | undefined {
  const index = series.entries.findIndex((e) => e.anchor.id === anchorId);
  const target = recordOf(series.entries[index], featureId, reading);
  if (target === undefined) return undefined;
  const sources = {
    [ANCHOR_EDIT_SOURCE.Older]: recordOf(series.entries[index - 1], featureId, reading),
    [ANCHOR_EDIT_SOURCE.Newer]: recordOf(series.entries[index + 1], featureId, reading),
  };
  return {
    target,
    sources,
    rows: ANCHOR_EDIT_ITEMS.filter((item) => holds(target.feature, item)).map((item) => ({
      item,
      cells: {
        [ANCHOR_EDIT_SOURCE.Older]: cellOf(target, sources.older, item),
        [ANCHOR_EDIT_SOURCE.Newer]: cellOf(target, sources.newer, item),
      },
    })),
  };
}

/** `choices` のうち、いまの記録で本当に写せる項目（値が違う項目）だけを残す。 */
export function effectiveAnchorEditChoices(table: AnchorEditTable, choices: AnchorEditChoices): AnchorEditChoices {
  const out: Partial<Record<AnchorEditItem, AnchorEditSource>> = {};
  for (const { item, cells } of table.rows) {
    const source = choices[item];
    if (source !== undefined && cells[source] === ANCHOR_EDIT_CELL.Differs) out[item] = source;
  }
  return out;
}
