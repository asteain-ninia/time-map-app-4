// 保存した属性を、その属性が次に変わる錨の手前まで引き継ぐ。
//
// 歴史の錨はその年の地物の全部を持つので、より新しい錨には、T で直した値の古い写しが残っている。
// そのままでは「1000 年に改名したのに 2000 年で元に戻る」ことになる。
//
// T より後の錨を順に見て、属性が T の直前の値と同じ間は新しい値に書き換え、違う値の錨で止める。
// 止まる所は属性ごとに決まる。地物が載っていない錨でも止まる。
//
// 引き継ぐのは、名前・種別ラベル・参照名・見た目・作業メモだけ。飾りの開始年と終了年は引き
// 継がない。所属は別の処理（`affiliation/parent-carry.ts`）で引き継ぐ。
//
// 地物がいったん終わった後の記録へも引き継ぐ（所有者の決定）。所属の引き継ぎは、そこで止まる。

import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import { withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { withName } from '../attributes';
import {
  FEATURE_KIND,
  isAreaFeature,
  withAttributes,
  withColorValues,
  withDetailDocument,
  withKindLabel,
  withPointAppearance,
  withReferenceName,
  type Feature,
} from '../feature';
import type { FeatureId } from '../ids';
import { pointIconOf, pointSizeOf, type PointAppearance } from '../point-appearance';
import type { Calendar } from '../time/calendar';
import { compare, compareNormalized, normalize, type Normalized } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

/**
 * 引き継ぐ属性。無いものは空文字で表す。画面の `PropertyEditValues` もこの形を含むので、
 * 画面の予告と実際に書く範囲が同じ計算になる。
 */
export interface CarriedAttributes extends PointAppearance {
  readonly name: string;
  readonly kindLabel: string;
  readonly referenceName: string;
  readonly detailDocument: string;
  /** 面情報だけが持つ。 */
  readonly autoColorEnabled?: boolean;
  readonly fillColor: string;
  readonly fillOpacity: number;
  readonly selectedColor: string;
  readonly selectedOpacity: number;
  /** 面情報だけが持つ。 */
  readonly borderColor?: string;
}

/** 引き継ぐ属性の種類。 */
export const CARRIED_ATTRIBUTE = {
  Name: 'name',
  KindLabel: 'kindLabel',
  ReferenceName: 'referenceName',
  DetailDocument: 'detailDocument',
  AutoColorEnabled: 'autoColorEnabled',
  FillColor: 'fillColor',
  FillOpacity: 'fillOpacity',
  SelectedColor: 'selectedColor',
  SelectedOpacity: 'selectedOpacity',
  BorderColor: 'borderColor',
  PointIcon: 'pointIcon',
  PointSize: 'pointSize',
} as const;

export type CarriedAttributeKey =
  (typeof CARRIED_ATTRIBUTE)[keyof typeof CARRIED_ATTRIBUTE];

/** 全部の種類（抜けは `Record<CarriedAttributeKey, ...>` の型が防ぐ）。 */
const ALL_KEYS: readonly CarriedAttributeKey[] = Object.values(CARRIED_ATTRIBUTE);

/**
 * 地物から引き継ぐ属性を取り出す。無いものを空文字にそろえないと、比べるときに undefined と
 * '' が食い違う。
 */
export function carriedAttributesOf(feature: Feature): CarriedAttributes {
  return {
    name: feature.attributes.name,
    kindLabel: feature.kindLabel ?? '',
    referenceName: feature.referenceName ?? '',
    detailDocument: feature.detailDocument ?? '',
    ...(isAreaFeature(feature) ? { autoColorEnabled: feature.color.autoColorEnabled } : {}),
    fillColor: feature.color.fillColor,
    fillOpacity: feature.color.fillOpacity,
    selectedColor: feature.color.selectedColor,
    selectedOpacity: feature.color.selectedOpacity,
    ...(isAreaFeature(feature) ? { borderColor: feature.color.borderColor } : {}),
    ...(feature.kind === FEATURE_KIND.Point ? { pointIcon: pointIconOf(feature), pointSize: pointSizeOf(feature) } : {}),
  };
}

/** その属性が 2 つの値のあいだで違うか。 */
function differs(
  key: CarriedAttributeKey,
  a: CarriedAttributes,
  b: CarriedAttributes,
): boolean {
  return a[key] !== b[key];
}

/** 保存で変わった属性の一覧（{@link CARRIED_ATTRIBUTE} の順）。 */
export function changedCarriedAttributes(
  before: CarriedAttributes,
  after: CarriedAttributes,
): readonly CarriedAttributeKey[] {
  return ALL_KEYS.filter((k) => differs(k, before, after));
}

/** スナップショットからその地物を引く（居なければ null）。 */
function featureIn(snapshot: AnchorSnapshot, featureId: FeatureId): Feature | null {
  return snapshot.features.find((f) => f.id === featureId) ?? null;
}

/**
 * 引き継ぎの歩き方。{@link carryForwardTargets} と {@link applyCarryForward} が使う。
 * `visit` に、書き換える錨と属性を渡す。
 */
function walkCarryForward(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  featureId: FeatureId,
  before: CarriedAttributes,
  after: CarriedAttributes,
  calendar: Calendar,
  visit: (entry: AnchorEntry, keys: readonly CarriedAttributeKey[]) => void,
): void {
  const carrying = new Set<CarriedAttributeKey>(changedCarriedAttributes(before, after));
  if (carrying.size === 0) return;

  for (const entry of entries) {
    // 「T より後ろ」だけ。T ちょうどの錨は保存そのものが書いている。
    if (compare(entry.start, baseTime, calendar) <= 0) continue;
    const feature = featureIn(entry.anchor.snapshot, featureId);
    // 地物が記録されていない歴史の錨で止める。飛ばして進むと、消えて再び現れた地物まで書き
    // 換えてしまう。
    if (feature === null) return;

    const current = carriedAttributesOf(feature);
    const applicable: CarriedAttributeKey[] = [];
    for (const key of [...carrying]) {
      if (differs(key, current, before)) {
        // 属性が変わる錨。この属性の引き継ぎはここで終わる。
        carrying.delete(key);
      } else {
        applicable.push(key);
      }
    }
    if (applicable.length > 0) visit(entry, applicable);
    if (carrying.size === 0) return;
  }
}

/** 保存が書き換える錨を、古い順に返す（画面の予告に使う）。 */
export function carryForwardTargets(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  featureId: FeatureId,
  before: CarriedAttributes,
  after: CarriedAttributes,
  calendar: Calendar,
): readonly AnchorEntry[] {
  const out: AnchorEntry[] = [];
  walkCarryForward(entries, baseTime, featureId, before, after, calendar, (entry) => {
    out.push(entry);
  });
  return out;
}

// 右サイドバーの予告のたびに長い系列を最後まで読まないよう、属性のどれかが変わる境目だけを
// 覚えておく。使うのは、長くて、時刻が昇順だと確かめた系列だけ。配列は、書き換えられて古い結果を
// 返さないよう凍結する。
const DIVERGENCE_INDEX_MIN_ENTRIES = 128;
interface DivergenceIndex {
  readonly boundaries: readonly number[];
}
const divergenceIndexes = new WeakMap<
  readonly AnchorEntry[],
  WeakMap<Calendar, Map<FeatureId, DivergenceIndex | null>>
>();

function buildDivergenceIndex(
  entries: readonly AnchorEntry[],
  featureId: FeatureId,
  calendar: Calendar,
): DivergenceIndex | null {
  const boundaries: number[] = [];
  let previousStart: Normalized | undefined;
  let previous: CarriedAttributes | null = null;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    let start: Normalized;
    try {
      start = normalize(entry.start, calendar);
    } catch {
      // 途中で答えが出れば、その後ろの壊れた時刻は読まない。
      return null;
    }
    if (!Number.isSafeInteger(start) ||
      (previousStart !== undefined && compareNormalized(previousStart, start) >= 0)) return null;
    previousStart = start;
    const feature = featureIn(entry.anchor.snapshot, featureId);
    const current = feature === null ? null : carriedAttributesOf(feature);
    if (i > 0 && (current === null || previous === null
      ? current !== previous
      : ALL_KEYS.some((key) => differs(key, current, previous!)))) {
      boundaries.push(i);
    }
    previous = current;
  }
  return { boundaries };
}

/** undefined は索引を使えないこと、null は「違う錨が無い」という答え。 */
function indexedDivergingEntry(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  featureId: FeatureId,
  after: CarriedAttributes,
  calendar: Calendar,
): AnchorEntry | null | undefined {
  if (entries.length < DIVERGENCE_INDEX_MIN_ENTRIES) return undefined;
  const time = normalize(baseTime, calendar);
  if (!Number.isSafeInteger(time)) return undefined;
  let perCalendar = divergenceIndexes.get(entries);
  if (perCalendar === undefined) {
    perCalendar = new WeakMap();
    divergenceIndexes.set(entries, perCalendar);
  }
  let perFeature = perCalendar.get(calendar);
  if (perFeature === undefined) {
    perFeature = new Map();
    perCalendar.set(calendar, perFeature);
  }
  let index = perFeature.get(featureId);
  if (index === undefined) {
    if (!Object.isFrozen(entries)) Object.freeze(entries);
    index = buildDivergenceIndex(entries, featureId, calendar);
    perFeature.set(featureId, index);
  }
  if (index === null) return undefined;

  // T より後の最初の歴史の錨を見つける。基準の値と違うか、地物が記録されていなければ、それを返す。
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (compareNormalized(normalize(entries[mid]!.start, calendar), time) <= 0) low = mid + 1;
    else high = mid;
  }
  const first = entries[low];
  if (first === undefined) return null;
  const feature = featureIn(first.anchor.snapshot, featureId);
  if (feature === null || changedCarriedAttributes(carriedAttributesOf(feature), after).length > 0) return first;

  // 最初の錨は基準と同じなので、その次の境目が答え。
  const firstIndex = low;
  low = 0;
  high = index.boundaries.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (index.boundaries[mid]! <= firstIndex) low = mid + 1;
    else high = mid;
  }
  const boundary = index.boundaries[low];
  return boundary === undefined ? null : entries[boundary]!;
}

/** 保存した状態が続かなくなる最初の錨。無ければ null。 */
export function nextDivergingEntry(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  featureId: FeatureId,
  before: CarriedAttributes,
  after: CarriedAttributes,
  calendar: Calendar,
  allowUnchangedIndex = false,
): AnchorEntry | null {
  // 引き継ぎで新しい値になる錨は、変わる錨に数えない。
  const carrying = new Set<CarriedAttributeKey>(changedCarriedAttributes(before, after));
  // 呼び手が下書き無しと確認した場合でも、実際に属性が同じことをここで確認する。
  if (allowUnchangedIndex && carrying.size === 0) {
    const indexed = indexedDivergingEntry(entries, baseTime, featureId, after, calendar);
    if (indexed !== undefined) return indexed;
  }
  for (const entry of entries) {
    if (compare(entry.start, baseTime, calendar) <= 0) continue;
    const feature = featureIn(entry.anchor.snapshot, featureId);
    if (feature === null) return entry;
    const current = carriedAttributesOf(feature);
    const post: Record<string, unknown> = { ...current };
    for (const key of [...carrying]) {
      if (differs(key, current, before)) carrying.delete(key);
      else post[key] = after[key];
    }
    if (changedCarriedAttributes(post as unknown as CarriedAttributes, after).length > 0) {
      return entry;
    }
  }
  return null;
}

/** 1 つの地物に、引き継ぐ属性だけを流し込む。 */
function withCarried(
  feature: Feature,
  after: CarriedAttributes,
  keys: readonly CarriedAttributeKey[],
): Feature {
  let next = feature;
  const set = new Set<CarriedAttributeKey>(keys);
  if (set.has(CARRIED_ATTRIBUTE.Name)) {
    next = withAttributes(next, withName(next.attributes, after.name));
  }
  if (set.has(CARRIED_ATTRIBUTE.KindLabel)) {
    next = withKindLabel(next, after.kindLabel);
  }
  if (set.has(CARRIED_ATTRIBUTE.ReferenceName)) {
    next = withReferenceName(next, after.referenceName);
  }
  if (set.has(CARRIED_ATTRIBUTE.DetailDocument)) {
    next = withDetailDocument(next, after.detailDocument);
  }
  const colorKeys: readonly CarriedAttributeKey[] = [
    CARRIED_ATTRIBUTE.AutoColorEnabled,
    CARRIED_ATTRIBUTE.FillColor,
    CARRIED_ATTRIBUTE.FillOpacity,
    CARRIED_ATTRIBUTE.SelectedColor,
    CARRIED_ATTRIBUTE.SelectedOpacity,
    CARRIED_ATTRIBUTE.BorderColor,
  ];
  if (colorKeys.some((k) => set.has(k))) {
    const c = next.color;
    next = withColorValues(next, {
      autoColorEnabled: set.has(CARRIED_ATTRIBUTE.AutoColorEnabled) ? after.autoColorEnabled : c.autoColorEnabled,
      fillColor: set.has(CARRIED_ATTRIBUTE.FillColor) ? after.fillColor : c.fillColor,
      fillOpacity: set.has(CARRIED_ATTRIBUTE.FillOpacity) ? after.fillOpacity : c.fillOpacity,
      selectedColor: set.has(CARRIED_ATTRIBUTE.SelectedColor) ? after.selectedColor : c.selectedColor,
      selectedOpacity: set.has(CARRIED_ATTRIBUTE.SelectedOpacity) ? after.selectedOpacity : c.selectedOpacity,
      borderColor: set.has(CARRIED_ATTRIBUTE.BorderColor) ? after.borderColor : c.borderColor,
    });
  }
  if (next.kind === FEATURE_KIND.Point && (set.has(CARRIED_ATTRIBUTE.PointIcon) || set.has(CARRIED_ATTRIBUTE.PointSize))) {
    next = withPointAppearance(
      next,
      set.has(CARRIED_ATTRIBUTE.PointIcon) ? after.pointIcon ?? pointIconOf(next) : pointIconOf(next),
      set.has(CARRIED_ATTRIBUTE.PointSize) ? after.pointSize ?? pointSizeOf(next) : pointSizeOf(next),
    );
  }
  return next;
}

/** 引き継ぎを適用した系列を返す。書き換えが無ければ入力をそのまま返す。 */
export function applyCarryForward(
  series: AnchorSeries,
  baseTime: TimePoint,
  featureId: FeatureId,
  before: CarriedAttributes,
  after: CarriedAttributes,
  calendar: Calendar,
): AnchorSeries {
  const rewrites = new Map<AnchorEntry, readonly CarriedAttributeKey[]>();
  walkCarryForward(series.entries, baseTime, featureId, before, after, calendar, (entry, keys) => {
    rewrites.set(entry, keys);
  });
  if (rewrites.size === 0) return series;

  const entries = series.entries.map((entry) => {
    const keys = rewrites.get(entry);
    if (keys === undefined) return entry;
    const snapshot = entry.anchor.snapshot;
    const features = snapshot.features.map((f) =>
      f.id === featureId ? withCarried(f, after, keys) : f,
    );
    // 開始・終了・錨 ID は動かさない（引き継ぎは「その錨が持つ写しの中身」だけを直す）。
    return withEntrySnapshot(entry, createAnchorSnapshot(features, snapshot.vertices));
  });
  return { entries };
}
