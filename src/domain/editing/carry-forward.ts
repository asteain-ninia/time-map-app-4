// Domain layer (U44 / 編集): 保存した属性を「次にその属性が本当に変わる錨」まで
// 前へ引き継ぐ（増分 2 の手直し A1。反証 F1）。
//
// **なぜ要るのか。** 錨は「その時点の全体の写し」である。だから T より後ろにある錨は、
// T で直したはずの値の **古い写し** をそのまま持っている。錨が 1 本しか無いうちは
// 気づかないが、集約地物の下では兄弟を直すたびに親の系列へ錨が立つので、
// 「2000 年に兄弟を直した」あとで「1000 年に改名」すると、2000 年の錨が持つ旧名が
// **その年から復活する**。利用者から見れば「1000 年に改名したのに 2000 年で元に戻る」
// であり、国名変更というイベントを正しく扱えていない。
//
// **規則**（所有者の裁定「保存は必ずいま見ている年に効く」から司令塔が導いた決定。
// 裁定で覆せる）:
//
// > T で属性 X を「旧値 → 新値」に保存したら、系列の T より後ろの錨を順に見て、
// > X が **T の直前で効いていた旧値** と等しい間は新値に書き換え、**最初に異なる値を
// > 持つ錨で止める**。止まる位置は属性ごとに独立に決まる。
//
// つまり「意図しない巻き戻し」だけを消し、「本当の変更」は 1 つも壊さない。
// 書き換えた錨が何本あっても **1 回の押下＝1 つの取り消し単位** である（この module は
// 系列を丸ごと作り替えて返すので、呼び出し側の 1 コマンドに収まる）。
//
// **引き継ぐのは保存の対象（名前・種別ラベル・参照名・見た目・作業メモ）だけ**である
// （設計書 §C.6「保存の対象」。参照名は FR-98 の改定〔2026-11-03〕で足した）。形（頂点）と親（所属）はこの module では
// 引き継がない — 形の編集は別の意味を持つし、親の変更は古い親と新しい親の両方に錨を立てる別経路（所属変更）
// である。**所属変更も同じ考え方で後ろの記録へ引き継ぐ**（B160。`affiliation/parent-carry.ts`。元の上位領域が
// その年に居ないので最上位になっている記録も続きとみなす点だけが、この module の規則と違う）。
// 飾りの開始年／終了年も引き継がない（保存の対象ではない、GPT#8）。
//
// **途切れの扱いは所属と違う**（所有者裁定 2026-12-22 復活裁定 2=(ア)。現行の動きを
// 仕様として固定したもので、動きは変えていない）。名前・色・種別ラベル・参照名・
// 作業メモなど地物そのものの性質は、明示の終わりで途切れた後の記録へも引き継ぐ —
// この module は途切れ（`hasGapAfter`）を見ずに越える。所属の引き継ぎは途切れで
// 止まる（途切れの後の記録は元の所属に戻る）。ただし、空の錨（その地物が載って
// いない錨）を挟むと、名前・色などもそこで止まり、それより後の記録は書き換えない
// （下の歩き方で、地物が居ない錨に当たったら止める）。
//
// 純粋（I/O・時計・乱数なし）。時刻比較は U02 の `compare` 1 本を通す（教訓 5.16）。

import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import { withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { createColorInfo, withName } from '../attributes';
import {
  FEATURE_KIND,
  withAttributes,
  withColor,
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
 * 引き継ぐ属性の平たい形。**保存の対象**（名前・種別ラベル・参照名・見た目・作業メモ）を
 * 1 つずつ独立に持つ。「無い」は空文字で表す（ドメイン側の absent と 1 対 1、教訓 5.18）。
 *
 * UI の `PropertyEditValues` はこの形をそのまま含むので、画面側は下書きを変換せずに
 * 渡せる（＝画面が出す「効く範囲」の予告と、ドメインが実際に書く範囲が同じ計算になる、
 * 教訓 5.29 単一の真実源）。
 */
export interface CarriedAttributes extends PointAppearance {
  readonly name: string;
  readonly kindLabel: string;
  readonly referenceName: string;
  readonly detailDocument: string;
  readonly autoColorEnabled: boolean;
  readonly fillColor: string;
  readonly fillOpacity: number;
  readonly selectedColor: string;
  readonly selectedOpacity: number;
  readonly borderColor: string;
  readonly paletteTheme: string;
}

/** 引き継ぎの単位（分岐識別子は定数を経由する、教訓 5.19）。 */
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
  PaletteTheme: 'paletteTheme',
  PointIcon: 'pointIcon',
  PointSize: 'pointSize',
} as const;

export type CarriedAttributeKey =
  (typeof CARRIED_ATTRIBUTE)[keyof typeof CARRIED_ATTRIBUTE];

/** 全部の鍵（網羅性は `Record<CarriedAttributeKey, ...>` の型で守られる）。 */
const ALL_KEYS: readonly CarriedAttributeKey[] = Object.values(CARRIED_ATTRIBUTE);

/**
 * 地物から引き継ぐ属性を取り出す。種別ラベル・参照名・作業メモは「無い」を空文字で表す（地物側では
 * absent）。空の表現を統一しておかないと、一致判定が undefined と '' で食い違う（教訓 5.18: 空文字も
 * 値である）。
 */
export function carriedAttributesOf(feature: Feature): CarriedAttributes {
  return {
    name: feature.attributes.name,
    kindLabel: feature.kindLabel ?? '',
    referenceName: feature.referenceName ?? '',
    detailDocument: feature.detailDocument ?? '',
    autoColorEnabled: feature.color.autoColorEnabled,
    fillColor: feature.color.fillColor,
    fillOpacity: feature.color.fillOpacity,
    selectedColor: feature.color.selectedColor,
    selectedOpacity: feature.color.selectedOpacity,
    borderColor: feature.color.borderColor,
    paletteTheme: feature.color.paletteTheme,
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

/** 保存で実際に変わった属性の一覧（順序は {@link CARRIED_ATTRIBUTE} の並び）。 */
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
 * 引き継ぎの歩き方（{@link carryForwardTargets} と {@link applyCarryForward} が
 * **同じ 1 つ**を使う、教訓 5.29）。`visit` には書き換える錨と、その錨で書き換える
 * 属性の一覧を渡す。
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
    // その地物がもう存在しない歴史の錨から先は、対象外とする。**黙って飛ばさず止める**（飛ばすと、
    // いったん消えて再び現れた地物の状態を意図せず書き換えてしまう）。
    if (feature === null) return;

    const current = carriedAttributesOf(feature);
    const applicable: CarriedAttributeKey[] = [];
    for (const key of [...carrying]) {
      if (differs(key, current, before)) {
        // **ここでその属性が本当に変わっている。** これは意図しない巻き戻しではなく
        // 記録された歴史なので、この属性の引き継ぎはここで終わり。
        carrying.delete(key);
      } else {
        applicable.push(key);
      }
    }
    if (applicable.length > 0) visit(entry, applicable);
    if (carrying.size === 0) return;
  }
}

/**
 * その保存が **書き換える先の錨** を古い順に返す（画面が押す前に見せるための予告）。
 * 空なら「この保存はこの年より後ろに触らない」。
 */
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

// B59: 右の欄が入力の無い状態を予告するたび、同じ不変の系列を最後まで読んでいたため、全属性（保存の
// 対象）のどれかが変わる境目だけを記録する。空の錨も一つの状態として扱う。長い系列だけを対象にし、
// 記録の全件が安全な整数の時刻で厳密に昇順であることを実際に確認する。並びを保証できない読み込み
// 直後などの記録には従来の走査方法を使う。錨・写し・地物は不変の値であり、系列の編集や Undo/Redo
// では新しい配列（または元の配列）を渡す。resolveAt と同様、配列を凍結して書き換えにより古い結果が
// 返るのを防ぐ。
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
      // 従来は途中で答えが出れば、その後ろの壊れた時刻を読まなかった。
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

/** undefined は索引を使えないという印。null は「後ろに異なる錨が無い」という答え。 */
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

  // T ちょうどは保存そのものの対象なので、まず T より新しい最初の歴史の錨を見つける。予告の
  // 基準値がその錨の状態と異なる（または地物が存在しない）なら、その錨を返す。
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

  // 最初の錨と基準値は同じなので、最初の錨より後ろの最初の境目が旧走査の答え。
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

/**
 * その保存の後、**この状態が続かなくなる最初の歴史の錨**（＝引き継ぎが止まった先で、実際に何かが
 * 変わる錨）。無ければ null（＝この先ずっと同じ状態）。画面の「この姿は 1500 年まで」の表示に使う。
 */
export function nextDivergingEntry(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  featureId: FeatureId,
  before: CarriedAttributes,
  after: CarriedAttributes,
  calendar: Calendar,
  allowUnchangedIndex = false,
): AnchorEntry | null {
  // **引き継ぎが済んだあとの姿**で見る。引き継ぎで新値になる錨は「姿が変わる」に
  // 数えない（数えると、保存の直後に「この姿は 2000 年まで」と嘘をつく）。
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
    CARRIED_ATTRIBUTE.PaletteTheme,
  ];
  if (colorKeys.some((k) => set.has(k))) {
    const c = next.color;
    next = withColor(
      next,
      createColorInfo(
        set.has(CARRIED_ATTRIBUTE.AutoColorEnabled) ? after.autoColorEnabled : c.autoColorEnabled,
        set.has(CARRIED_ATTRIBUTE.FillColor) ? after.fillColor : c.fillColor,
        set.has(CARRIED_ATTRIBUTE.SelectedColor) ? after.selectedColor : c.selectedColor,
        set.has(CARRIED_ATTRIBUTE.BorderColor) ? after.borderColor : c.borderColor,
        set.has(CARRIED_ATTRIBUTE.PaletteTheme) ? after.paletteTheme : c.paletteTheme,
        set.has(CARRIED_ATTRIBUTE.FillOpacity) ? after.fillOpacity : c.fillOpacity,
        set.has(CARRIED_ATTRIBUTE.SelectedOpacity) ? after.selectedOpacity : c.selectedOpacity,
      ),
    );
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

/**
 * 引き継ぎを実際に適用した系列を返す（入力は変えない）。書き換えが 1 本も無ければ
 * **入力をそのまま返す**（同一性を保つので、呼び出し側の memo が無駄に外れない）。
 */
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
