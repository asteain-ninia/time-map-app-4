// 直轄領の名前と色を、上位領域のその年の名前と色に付いて行かせる（B303。所有者の答え 2026-12-11「上位領域の改名に付いて
// 行く。利用者が自分で付けた直轄領の名前は守る」「色も上位領域に付いて行く。利用者が右の欄で直轄領の色を直したときは
// それを守る」）。
//
// 決まりは 1 つ: **直轄領の記録の名前は、利用者が名前を付けた印（`directDomainNamedByUser`）が無ければ
// 「<上位領域のその年の名前> 直轄領」**（既定の名前 `defaultDirectDomainName`）。**色は、利用者が色を直した印
// （`directDomainColorByUser`）が無ければ上位領域のその年の色**。上位領域が記録の途中の年に名前・色を変えていれば、
// 直轄領の記録をその年で割る。印のある方は書き換えない。
//
// 色は、自動の塗り分けが上位領域と違う色を付けることがある（隣と色がぶつかったとき）。その色は、上位領域の色が変わるまで
// 守る（所有者の答え 2026-12-13「改名では色を変えない」）。記録だけからは、塗り分けの付けた色と、上位領域の色に付いて行き
// 損ねた色を見分けられないので、記録の途中の年も含めて、編集の前の同じ年と比べて決める（{@link keepsOwnColor}）。
//
// 直す前は作り方で違った: 所属変更・合体でできた直轄領は作った年の名前・色のまま続き、面情報を描いてできた直轄領と読み込みの
// 修復でできた直轄領は、作るときだけ区間ごとにその年の上位領域の名前・色から作った。直轄領ができた後で上位領域を改名しても、
// どの作り方の直轄領も付いて行かなかった。この 1 本（{@link syncDirectDomainLooks}）を、直轄領を作る確定
// （`materialize-over-time.ts`）、右の欄の保存（`editing/apply-proposal.ts` の `applyEditProposal`）、存続期間の編集
// （`affiliation/interval-edit.ts`）、合体の確定（`editing/apply-merge-proposal.ts`。結果地物の下へ移った直轄領）、
// 後の年の歴史の錨へも書く色の書き込み（`editing/recolor-at-time.ts`。合体の結果地物が後の年に持つ直轄領）が、
// 結果の記録に当てる（教訓 §5.44）。純粋。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { deriveAnchorId } from '../anchor-id';
import {
  effectiveEnd,
  normalizeSeries,
  withEntrySnapshot,
  withUniqueAnchorId,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { colorInfoEqual, withName, withSelectedColor, type ColorInfo } from '../attributes';
import { recordInSeriesAt } from '../editing/containing-history';
import {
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
  return f === undefined ? undefined : { name: f.attributes.name, color: f.color };
}

/**
 * 上位領域 `parentId` の、年 `at` の名前と色（自分の系列から取得する。その年に存在しなければ undefined）。所属変更の
 * ダイアログが使い回す直轄領の名前を表示する所（`affiliation/preview.ts`）も、この関数で取得する。
 */
export function parentLookAt(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): ParentLook | undefined {
  const parent = histories.find((h) => h.featureId === parentId)?.series;
  return parent === undefined ? undefined : lookInSeries(parent, parentId, at, calendar);
}

/** 直轄領の記録のうち、上位領域に揃える側（名前・色）。上位領域 `parentId` の直轄領でなければ、または両方とも印があれば undefined。 */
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
 * 直轄領の記録 `entry`（終わりは `end`）の色を、年 `at`（始まりか、記録の途中の年）で、上位領域と違っていてもそのまま残すか。
 *
 * 編集の前の同じ年に、直轄領の色も上位領域の色も同じだったなら残す。どちらかが変わった・前に直轄領が無かったなら残さない。
 * 編集の前の同じ年にどちらかの記録が無いときは、この記録の中で、その後に両方の記録がある最初の年と比べる。始まりを動かした
 * 記録の始まりは、同じ id の歴史の錨の、編集の前の始まりとも比べる。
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
 * 直轄領の系列 `series`（持ち主 `ddId`）のうち、上位領域 `parentId` の直轄領に該当する記録を、上位領域の名前・色に
 * 揃える。`parentBefore` は編集前の上位領域の系列、`changeYears` は上位領域の名前・色が変わりうる年（古い順）。
 * 変わらなければ同じ値を返す。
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
        // 残せない年は、上位領域の色が編集で変わったか、前の片と違えば、上位領域の色にする。どちらでもなければ前の片の色のまま。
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
      // 書かれた終わりは最後の片が持つ（前の片は次の片の始まりで区切られる）。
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
        out.push({ anchor: createAnchor(entry.anchor.id, snapshot), start: entry.start, end: pieceEnd });
        return;
      }
      split = true;
      const anchor = withUniqueAnchorId([...entries, ...out], createAnchor(deriveAnchorId(ddId, piece.start), snapshot));
      out.push({ anchor, start: piece.start, end: pieceEnd });
    });
  });
  if (!changed) return series;
  return split ? normalizeSeries(out, calendar) : { entries: out };
}

/**
 * 上位領域 `parentIds` の直轄領の名前・色を、上位領域のその年の名前・色に揃えた記録（このモジュールの先頭の注記）。
 * `before` は編集前の記録（自動の塗り分けの色を残すかを決める）。変わらなければ同じ値を返す。純粋。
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

/** 系列 `series` の中で、地物 `id` が直轄領として指している上位領域（どこかの記録で）。 */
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
  /** 上位領域の名前・色と違う（＝利用者が付けた）か。`before` は保存の前の同じ年の記録（無ければ undefined）。 */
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
 * 保存した直轄領の色 `own` から、自動配色が残した選択表示色を除いた色（除く分は上位領域の値にする。B539）。
 *
 * 自動配色は選択表示色も書き、許可を外すとその値が残る。保存の前の記録が自動配色で、選択表示色がそのままなら、利用者が
 * 選んだ値ではない（自動配色の間は選択表示色を直せない）。保存の前から手動の色なら、残った値か利用者が直した値かを
 * 記録から見分けられないので、直した値として扱う。
 */
function colorWithoutAutoLeftover(own: ColorInfo, look: ColorInfo, before: ColorInfo | undefined): ColorInfo {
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
 * 直轄領 `ddId` の名前・色を変えた系列 `after` に、利用者が名前を付けた印・色を直した印を立てる・外す
 * （B303）。年 `from` から後ろの記録のうち、保存の前の系列 `before` の同じ年の値から変わった記録（保存した年の記録と、後ろへ
 * 引き継いだ記録）だけを見る。保存した年の値が上位領域のその年の値（名前は「<上位領域の名前> 直轄領」）と違えば印を立て、
 * 同じなら外す（上位領域の値に戻すと、また付いて行く）。後ろへ引き継いだ記録も、保存した年と同じに決める。
 *
 * 印を立てたなら、その値を `from` より後ろの、同じ上位領域の直轄領の記録のうち印の無いもの（上位領域の改名で割れた記録など）
 * にも運ぶ（直轄領の枝の審査の低い指摘 2: 上位領域を先に改名してから名前を付けると、改名の年から先が既定の名前に戻った）。
 * 別の値の印のある記録で止める。上位領域の値は `histories`（保存の前の記録）から引く。直轄領でなければ `after` のまま。純粋。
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
    /** 保存した年の記録で決めた印（後ろへ引き継いだ記録も同じ。利用者が選んだのは保存した年の値）。 */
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
          // 錨からは選択表示色も含めて写す。自動配色が残した値を除くのは右サイドバーでの編集だけ。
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
 * 所属変更で上位領域から離れた直轄領を、ふつうの末端地物にする（B-2 の仮決定 30。直轄領そのものを選んで移したとき。印を持った
 * まま行き先の下位領域になると、行き先の名前に揃えられて元の名前が変わる。国を移したときは、直轄領は国の下に残るので外さない）。
 * 直轄領は「元の上位領域の形 − 下位領域」なので、元の上位領域から離れればもう直轄領ではない。
 *
 * 移した地物 `movedIds` のうち、確定の前の記録 `before` の年 `at` で直轄領だったものについて、確定の後の記録 `after` の自分の
 * 系列の、`at` から後ろに始まる記録で、元の上位領域と違う上位領域を指す（最上位を含む）記録から、直轄領の印と、名前・色を
 * 付けた印を外す。名前・色はそのまま（元の名前のまま残る）。変わらなければ `after` を返す。純粋。
 *
 * 年 `at` に上位領域の無い直轄領（上位領域が終わった後の年へ、直轄領の記録だけを延ばした形。`docs/現状.md` の B349 の残り）を
 * 移すときは、前は上位領域が無く、この確定で上位領域を得た記録から印を外す。もっと後ろで元の上位領域を指す記録は直轄領のまま。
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
