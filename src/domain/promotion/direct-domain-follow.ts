// 直轄領の名前と色を、上位領域のその年の名前と色に付いて行かせる。
//
// - 名前は、利用者が名前を付けた印（`directDomainNamedByUser`）が無ければ「<上位領域のその年の名前>
//   直轄領」。
// - 色は、利用者が色を直した印（`directDomainColorByUser`）が無ければ、上位領域のその年の色。
// - 上位領域が途中の年に名前や色を変えていれば、直轄領の記録をその年で分ける。
// - 編集の前から上位領域と違う色の記録は、上位領域の色が変わるまで、そのまま残す
//   （{@link keepsOwnColor}）。
//
// 自動配色だけの書き込みは `editing/recolor-at-time.ts` の `followParentRecolor` が揃える。
// 今回色を書いた部分だけを変え、別の年の色や名前を巻き込まないためである。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { deriveAnchorId } from '../anchor-id';
import {
  effectiveEnd,
  normalizeSeries,
  withEntrySnapshot,
  withUniqueAnchorId,
  splitOffEntry,
  withEntryEnd,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { colorInfoEqual, withName, withSelectedColor, type ColorInfo, type FeatureColorInfo } from '../attributes';
import { recordInSeriesAt } from '../editing/containing-history';
import {
  isAreaFeature,
  isDirectDomainLeaf,
  withAttributes,
  withColor,
  withDirectDomainColorByUser,
  withDirectDomainNamedByUser,
  withoutDirectDomainMark,
  type Feature,
} from '../feature';
import { type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { defaultDirectDomainName } from './direct-domain';

/** 上位領域のある年の名前と色。 */
export interface ParentLook {
  readonly name: string;
  readonly color: ColorInfo;
}

function lookInSeries(parent: AnchorSeries, parentId: FeatureId, at: TimePoint, calendar: Calendar): ParentLook | undefined {
  const f = recordInSeriesAt(parent, parentId, at, calendar)?.feature;
  return f === undefined || !isAreaFeature(f) ? undefined : { name: f.attributes.name, color: f.color };
}

/** 上位領域 `parentId` の、年 `at` の名前と色。その年に存在しなければ undefined。 */
export function parentLookAt(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): ParentLook | undefined {
  const parent = histories.find((h) => h.featureId === parentId)?.series;
  return parent === undefined ? undefined : lookInSeries(parent, parentId, at, calendar);
}

/**
 * 直轄領の記録のうち、上位領域に揃える項目（名前・色）。上位領域 `parentId` の直轄領でないか、
 * 両方に印があれば undefined。
 */
function followedAspects(
  feature: Feature | undefined,
  parentId: FeatureId,
): { readonly name: boolean; readonly color: boolean } | undefined {
  if (feature === undefined || !isDirectDomainLeaf(feature) || feature.parentId !== parentId) return undefined;
  const name = feature.directDomainNamedByUser !== true;
  const color = feature.directDomainColorByUser !== true;
  return name || color ? { name, color } : undefined;
}

/**
 * 直轄領の記録 `entry`（終わりは `end`）の年 `at` の色を、上位領域と違っていてもそのまま残すか。
 *
 * 編集の前の同じ年に、直轄領の色も上位領域の色も同じだったなら残す。編集の前のその年にどちらかの
 * 記録が無ければ、この記録の中で、その後に両方の記録がある最初の年と比べる。始まりを動かした
 * 記録は、同じ id の歴史の錨の、編集の前の始まりとも比べる。
 */
function keepsOwnColor(
  entry: AnchorEntry,
  end: TimePoint | null,
  own: Feature,
  at: TimePoint,
  parentNow: ParentLook,
  ownBefore: AnchorSeries | undefined,
  parentBefore: AnchorSeries | undefined,
  parentId: FeatureId,
  calendar: Calendar,
): boolean {
  if (ownBefore === undefined || parentBefore === undefined) return false;
  const pairAt = (year: TimePoint): { readonly own: Feature; readonly parent: ParentLook } | undefined => {
    const f = recordInSeriesAt(ownBefore, own.id, year, calendar)?.feature;
    const look = lookInSeries(parentBefore, parentId, year, calendar);
    return f === undefined || look === undefined ? undefined : { own: f, parent: look };
  };
  const unchanged = (pair: ReturnType<typeof pairAt>): boolean =>
    pair !== undefined &&
    followedAspects(pair.own, parentId)?.color === true &&
    colorInfoEqual(pair.own.color, own.color) &&
    colorInfoEqual(pair.parent.color, parentNow.color);
  if (compare(at, entry.start, calendar) === 0) {
    const same = ownBefore.entries.find((e) => e.anchor.id === entry.anchor.id);
    if (same !== undefined && unchanged(pairAt(same.start))) return true;
  }
  const now = pairAt(at);
  if (now !== undefined) return unchanged(now);
  const next = [...ownBefore.entries, ...parentBefore.entries]
    .map((e) => e.start)
    .filter((y) => compare(y, at, calendar) > 0 && (end === null || compare(y, end, calendar) < 0) && pairAt(y) !== undefined)
    .sort((a, b) => compare(a, b, calendar))[0];
  return next !== undefined && unchanged(pairAt(next));
}

/** 揃えた後の 1 本の記録の片: 始まりと、その片の直轄領。 */
interface Piece {
  readonly start: TimePoint;
  readonly feature: Feature;
}

/**
 * 直轄領 `ddId` の系列 `series` のうち、上位領域 `parentId` の直轄領である記録を、
 * 上位領域の名前・色に揃える。`parentBefore` は編集前の上位領域の系列、`changeYears` は
 * 上位領域の名前・色が変わりうる年（古い順）。変わらなければ同じ値を返す。
 */
function syncSeries(
  series: AnchorSeries,
  ddId: FeatureId,
  parentId: FeatureId,
  parent: AnchorSeries,
  parentBefore: AnchorSeries | undefined,
  changeYears: readonly TimePoint[],
  before: readonly FeatureHistory[],
  calendar: Calendar,
): AnchorSeries {
  const entries = series.entries;
  if (!entries.some((e) => followedAspects(e.anchor.snapshot.features.find((f) => f.id === ddId), parentId))) return series;
  const ownBefore = before.find((h) => h.featureId === ddId)?.series;
  const out: AnchorEntry[] = [];
  let changed = false;
  let split = false;
  entries.forEach((entry, i) => {
    const own = entry.anchor.snapshot.features.find((f) => f.id === ddId);
    const aspects = followedAspects(own, parentId);
    if (own === undefined || aspects === undefined) {
      out.push(entry);
      return;
    }
    const end = effectiveEnd(entries, i, calendar);
    const years = [
      entry.start,
      ...changeYears.filter(
        (y) => compare(y, entry.start, calendar) > 0 && (end === null || compare(y, end, calendar) < 0),
      ),
    ];
    const pieces: Piece[] = [];
    let color = own.color;
    let lastLook: ParentLook | undefined;
    for (const start of years) {
      const look = lookInSeries(parent, parentId, start, calendar);
      // 上位領域が途切れている間は、前の片のまま続ける。
      if (look === undefined && pieces.length > 0) continue;
      let feature: Feature = own;
      if (look !== undefined && aspects.name) {
        const wanted = defaultDirectDomainName(look.name);
        if (wanted !== feature.attributes.name) feature = withAttributes(feature, withName(feature.attributes, wanted));
      }
      if (look !== undefined && aspects.color) {
        // 残せない年は、上位領域の色が編集で変わったか、前の区間と違えば、上位領域の色にする。
        // どちらでもなければ前の区間の色のまま。
        const lookBefore = parentBefore === undefined ? undefined : lookInSeries(parentBefore, parentId, start, calendar);
        if (keepsOwnColor(entry, end, own, start, look, ownBefore, parentBefore, parentId, calendar)) color = own.color;
        else if (
          lastLook === undefined ||
          !colorInfoEqual(lastLook.color, look.color) ||
          (lookBefore !== undefined && !colorInfoEqual(lookBefore.color, look.color))
        ) {
          color = look.color;
        }
        if (!colorInfoEqual(color, feature.color)) feature = withColor(feature, color);
      }
      lastLook = look;
      // 割る年は、直轄領の名前か色が変わる年だけ。
      const last = pieces[pieces.length - 1]?.feature;
      if (
        last === undefined ||
        last.attributes.name !== feature.attributes.name ||
        !colorInfoEqual(last.color, feature.color)
      ) {
        pieces.push({ start, feature });
      }
    }
    pieces.forEach((piece, k) => {
      const next = piece.feature;
      // 記録された終わりは最後の分割片が持つ（それより手前の分割片は次の分割片の始まりで
      // 区切られる）。
      const pieceEnd = k === pieces.length - 1 ? entry.end : null;
      if (k === 0 && next === own && pieceEnd === entry.end) {
        out.push(entry);
        return;
      }
      changed = true;
      const snapshot = createAnchorSnapshot(
        entry.anchor.snapshot.features.map((f) => (f.id === ddId ? next : f)),
        entry.anchor.snapshot.vertices,
      );
      if (k === 0) {
        out.push(withEntryEnd(withEntrySnapshot(entry, snapshot), pieceEnd));
        return;
      }
      split = true;
      const anchor = withUniqueAnchorId([...entries, ...out], createAnchor(deriveAnchorId(ddId, piece.start), snapshot));
      out.push(splitOffEntry('directDomainRecord', entry, anchor, piece.start, pieceEnd));
    });
  });
  if (!changed) return series;
  return split ? normalizeSeries(out, calendar) : { entries: out };
}

/**
 * 上位領域 `parentIds` の直轄領の名前・色を揃えた記録。`before` は編集前の記録で、色を残すかを
 * 決めるのに使う。変わらなければ同じ値を返す。
 */
export function syncDirectDomainLooks(
  histories: readonly FeatureHistory[],
  parentIds: Iterable<FeatureId>,
  before: readonly FeatureHistory[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const parentId of new Set(parentIds)) {
    const parent = out.find((h) => h.featureId === parentId)?.series;
    if (parent === undefined) continue;
    const parentBefore = before.find((h) => h.featureId === parentId)?.series;
    // 編集の前だけにある年でも、直轄領の色を残すかどうかが変わる。
    const changeYears = [...parent.entries, ...(parentBefore?.entries ?? [])]
      .map((e) => e.start)
      .sort((a, b) => compare(a, b, calendar));
    let changedAny = false;
    const next = out.map((h) => {
      if (h.featureId === parentId) return h;
      const series = syncSeries(h.series, h.featureId, parentId, parent, parentBefore, changeYears, before, calendar);
      if (series === h.series) return h;
      changedAny = true;
      return { featureId: h.featureId, series };
    });
    if (changedAny) out = next;
  }
  return out;
}

/** 系列 `series` の中で、直轄領 `id` が上位領域として指している地物。 */
export function directDomainParentsIn(series: AnchorSeries, id: FeatureId): FeatureId[] {
  const out = new Set<FeatureId>();
  for (const e of series.entries) {
    for (const f of e.anchor.snapshot.features) {
      if (f.id === id && isDirectDomainLeaf(f) && f.parentId !== undefined) out.add(f.parentId);
    }
  }
  return [...out];
}

/** 直轄領の記録の、利用者の印を決める 1 つの側（名前か色）。 */
interface MarkAspect {
  readonly differs: (a: Feature, b: Feature) => boolean;
  /** 上位領域の名前・色と違う（利用者が付けた）か。`before` は、保存の前の同じ年の記録。 */
  readonly ownChoice: (own: Feature, look: ParentLook, before: Feature | undefined) => boolean;
  readonly marked: (f: Feature) => boolean;
  readonly mark: (f: Feature, on: boolean) => Feature;
  /** `from` の記録の値を写す。 */
  readonly copy: (to: Feature, from: Feature) => Feature;
}

const NAME_ASPECT: MarkAspect = {
  differs: (a, b) => a.attributes.name !== b.attributes.name,
  ownChoice: (own, look) => own.attributes.name !== defaultDirectDomainName(look.name),
  marked: (f) => f.directDomainNamedByUser === true,
  mark: (f, on) => withDirectDomainNamedByUser(f, on),
  copy: (to, from) => withAttributes(to, withName(to.attributes, from.attributes.name)),
};

/**
 * 保存した直轄領の色 `own` から、自動配色が残した選択表示色を除いた色。除く分は上位領域の
 * 値にする。
 *
 * 自動配色は選択表示色も書き、自動配色を外してもその値が残る。保存の前の記録が自動配色で、
 * 選択表示色が同じなら、利用者が選んだ値ではない。保存の前から手動の色なら見分けられないので、
 * 利用者が直した値として扱う。
 */
function colorWithoutAutoLeftover(own: FeatureColorInfo, look: ColorInfo, before: FeatureColorInfo | undefined): FeatureColorInfo {
  return before?.autoColorEnabled === true && before.selectedColor === own.selectedColor
    ? withSelectedColor(own, look.selectedColor)
    : own;
}

const COLOR_ASPECT: MarkAspect = {
  differs: (a, b) => !colorInfoEqual(a.color, b.color),
  ownChoice: (own, look, before) =>
    !colorInfoEqual(colorWithoutAutoLeftover(own.color, look.color, before?.color), look.color),
  marked: (f) => f.directDomainColorByUser === true,
  mark: (f, on) => withDirectDomainColorByUser(f, on),
  copy: (to, from) => withColor(to, from.color),
};

/**
 * 直轄領 `ddId` の名前・色を変えた系列 `after` に、利用者が付けた印を立てる・外す。
 *
 * - 年 `from` から後の記録のうち、保存の前の系列 `before` から変わった記録だけを見る。
 * - 保存した年の値が上位領域のその年の値と違えば印を立て、同じなら外す。後の年へ引き継いだ
 *   記録も、同じに決める。
 * - 印を立てたら、`from` より後の印の無い記録にも、その値を運ぶ。上位領域の改名で分かれた
 *   記録が、既定の名前に戻らないようにするため。別の値の印がある記録で止める。
 *
 * 上位領域の値は `histories`（保存の前の記録）から取る。
 */
export function markDirectDomainEdits(
  before: AnchorSeries,
  after: AnchorSeries,
  ddId: FeatureId,
  histories: readonly FeatureHistory[],
  from: TimePoint,
  calendar: Calendar,
  source: 'sidebar' | 'anchorCopy' = 'sidebar',
): AnchorSeries {
  const ownOf = (entry: AnchorEntry): Feature | undefined => entry.anchor.snapshot.features.find((f) => f.id === ddId);
  let entries = after.entries;
  for (const aspect of [NAME_ASPECT, COLOR_ASPECT]) {
    let carried: Feature | undefined;
    let parentOfCarried: FeatureId | undefined;
    /** 保存した年の記録で決めた印。後の年へ引き継いだ記録にも使う。 */
    let decided: boolean | undefined;
    entries = entries.map((entry) => {
      if (compare(entry.start, from, calendar) < 0) return entry;
      const own = ownOf(entry);
      if (own === undefined || !isDirectDomainLeaf(own) || own.parentId === undefined) return entry;
      const prevOwn = recordInSeriesAt(before, ddId, entry.start, calendar)?.feature;
      let next: Feature = own;
      if (prevOwn === undefined || aspect.differs(prevOwn, own)) {
        if (decided === undefined) {
          const look = parentLookAt(histories, own.parentId, entry.start, calendar);
          // 歴史の錨からは選択表示色も含めて写す。自動配色が残した値を除くのは右サイドバーでの
          // 編集だけ。
          decided = look === undefined || aspect.ownChoice(own, look, source === 'sidebar' ? prevOwn : undefined);
        }
        next = aspect.mark(own, decided);
        if (carried === undefined && aspect.marked(next)) {
          carried = next;
          parentOfCarried = own.parentId;
        }
      } else if (carried !== undefined) {
        if (own.parentId !== parentOfCarried) {
          carried = undefined;
        } else if (!aspect.marked(own)) {
          next = aspect.mark(aspect.copy(own, carried), true);
        } else if (aspect.differs(own, carried)) {
          carried = undefined;
        }
      }
      if (next === own) return entry;
      return withEntrySnapshot(
        entry,
        createAnchorSnapshot(
          entry.anchor.snapshot.features.map((f) => (f.id === ddId ? next : f)),
          entry.anchor.snapshot.vertices,
        ),
      );
    });
  }
  return entries.some((e, i) => e !== after.entries[i]) ? { entries } : after;
}

/**
 * 所属変更で上位領域から離れた直轄領を、ふつうの末端地物にする。印が残ると、行き先の上位領域の
 * 名前に揃えられて、元の名前が変わる。
 *
 * 移した地物 `movedIds` のうち、確定の前の記録 `before` の年 `at` で直轄領だったものが対象。
 * 確定の後の系列の `at` から後の記録で、元の上位領域と違う上位領域を指すもの（最上位を
 * 含む）から、直轄領の印と、名前・色を付けた印を外す。名前と色は変えない。
 *
 * 年 `at` に上位領域の無い直轄領は、この確定で上位領域を得た記録から印を外す。もっと新しい年に
 * 元の上位領域を指す記録は、直轄領のまま。
 */
export function releaseMovedDirectDomains(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  movedIds: Iterable<FeatureId>,
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const formerParent = new Map<FeatureId, FeatureId | undefined>();
  const recordAt = (series: AnchorSeries, id: FeatureId, t: TimePoint): Feature | undefined =>
    recordInSeriesAt(series, id, t, calendar)?.feature;
  for (const id of movedIds) {
    const own = before.find((h) => h.featureId === id);
    if (own === undefined) continue;
    const f = recordAt(own.series, id, at);
    if (f !== undefined && isDirectDomainLeaf(f)) formerParent.set(id, f.parentId);
  }
  if (formerParent.size === 0) return after;
  let changedAny = false;
  const out = after.map((h) => {
    if (!formerParent.has(h.featureId)) return h;
    const parentId = formerParent.get(h.featureId);
    const previous = before.find((x) => x.featureId === h.featureId)!;
    let changed = false;
    const entries = h.series.entries.map((entry) => {
      if (compare(entry.start, at, calendar) < 0) return entry;
      const own = entry.anchor.snapshot.features.find((f) => f.id === h.featureId);
      if (own === undefined || !isDirectDomainLeaf(own) || own.parentId === parentId) return entry;
      if (parentId === undefined && recordAt(previous.series, h.featureId, entry.start)?.parentId !== undefined) return entry;
      changed = true;
      const released = withoutDirectDomainMark(own);
      return withEntrySnapshot(
        entry,
        createAnchorSnapshot(
          entry.anchor.snapshot.features.map((f) => (f.id === h.featureId ? released : f)),
          entry.anchor.snapshot.vertices,
        ),
      );
    });
    if (!changed) return h;
    changedAny = true;
    return { featureId: h.featureId, series: { entries } };
  });
  return changedAny ? out : after;
}
