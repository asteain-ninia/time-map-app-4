// 1 つの地物の歴史の錨の系列と、その時間の操作。時刻の比較は、必ず `compare` と暦を通す。
//
// 系列が守る条件:
//   - INV-1: 開始が真に昇順（同じ開始は無い）。
//   - INV-2: 終わりがあれば、次の錨の開始以前。
//   - INV-3: 終わりがあれば、自分の開始より後。
//   - INV-4: 途切れ（存在しない期間）があってよい。
//   - INV-5: 錨が 1 つ以上ある。
//   - INV-6: 錨の id が重ならない。

import { createAnchor, type Anchor, type AnchorSnapshot } from './anchor';
import { asAnchorId, idToString, type AnchorId, type FeatureId } from './ids';
import type { Calendar } from './time/calendar';
import type { TimePoint, TimeValue } from './time/time-point';
import { compare, compareNormalized, normalize, type Normalized } from './time/normalized';
import { validate as validateTimePoint, type TimeValidationError } from './time/validate';
import { addsSecondary, isUserWrite, type WriteReason } from './anchor-write-reason';

/**
 * 年表の上の錨 1 つ。`end` が `null` なら、終わりは決まっていない。
 *
 * 実際に効く区間は、次の錨の開始にもよるので、ここには持たない（{@link effectiveEnd}）。
 *
 * `secondary` は二次錨（隣との境を 1 本に保つためにアプリが足した錨）の印で、偽なら歴史の錨。
 * 印は「その地物のその年の記録」の性質なので、錨や開始の値ではなく、ここに持つ。中身から推測
 * しない。記録を写す所は、元の記録から {@link copyAnchorEntry} か `withEntry…` で作り、印を運ぶ。
 * 記録を足す所は、理由（`anchor-write-reason.ts`）を言って {@link createEntryFor} か
 * {@link splitOffEntry} で作る。ユーザーが編集した記録は {@link withWriteMark} で歴史の錨にする。
 */
export interface AnchorEntry {
  readonly anchor: Anchor;
  readonly start: TimePoint;
  readonly end: AnchorEnd | null;
  readonly secondary: boolean;
}

/**
 * 歴史の錨の終わり。`withChildren` は「この終わりで、下位領域も一緒に終わる」の印。
 *
 * 印を錨ではなく終わりの値に付けるのは、系列を分ける・つなぐ・切る処理が、どれも元の終わりの値を
 * 引き継ぐ形で、印が元の終わりにだけ残るため。終わりを外せば、印も無くなる。終わりをほかの時刻に
 * 使うときは、{@link endTime} か {@link effectiveEnd} を通す（印が外れる。通さないと型の検査で
 * 止まる）。
 */
export type AnchorEnd = TimeValue & { readonly withChildren?: true };

/** 終わりに、下位領域も一緒に終わる印が付いているか。 */
export function endsWithChildren(end: AnchorEnd | null): boolean {
  return end?.withChildren === true;
}

/** 終わりの時刻だけを取り出す（下位領域も一緒に終わる印は外す）。印が無ければ同じ値を返す。 */
export function endTime(end: AnchorEnd): TimePoint;
export function endTime(end: AnchorEnd | null): TimePoint | null;
export function endTime(end: AnchorEnd | null): TimePoint | null {
  if (end === null || !('withChildren' in end)) return end as TimePoint | null;
  const time: TimeValue & { withChildren?: true } = { ...end };
  delete time.withChildren;
  return time as TimePoint;
}

/** `marked` に合わせて印を付けた・外した終わり。変わらなければ同じ値を返す。 */
export function endMarked(time: AnchorEnd, marked: boolean): AnchorEnd {
  if (endsWithChildren(time) === marked) return time;
  return marked ? { ...time, withChildren: true } : endTime(time);
}

/**
 * 歴史の錨の系列。{@link normalizeSeries} か、下の操作だけで作る。手で並べると、
 * 上の条件が崩れることがある。
 */
export interface AnchorSeries {
  readonly entries: readonly AnchorEntry[];
}

/**
 * 新しい歴史の錨を作る。`end` を省くと、終わりの無い錨になる。ユーザーが作った地物の最初の記録と、
 * 読み込み・検査の材料に使う。
 *
 * - 元の記録がある所（分ける・切る・つなぐ・戻す・移す）では使わない。二次錨の印が落ちる。
 *   {@link copyAnchorEntry} か `withEntry…` を使う。
 * - アプリの都合で足す記録は、理由を言って {@link createEntryFor} で作る。
 *
 * 本体で呼んでよい所は、`scripts/test-lesson-rules.mjs` の `NEW_HISTORY_ANCHOR_FILES` に理由つきで
 * 並べる。
 */
export function createAnchorEntry(
  anchor: Anchor,
  start: TimePoint,
  end: AnchorEnd | null = null,
): AnchorEntry {
  return { anchor, start, end, secondary: false };
}

/** `source` の写し。錨・開始・終わりを替え、ほかの欄（二次錨の印）は `source` のまま運ぶ。 */
export function copyAnchorEntry(
  source: AnchorEntry,
  anchor: Anchor,
  start: TimePoint,
  end: AnchorEnd | null,
): AnchorEntry {
  return { ...source, anchor, start, end };
}

export function withEntryStart(entry: AnchorEntry, start: TimePoint): AnchorEntry {
  return { ...entry, start };
}

export function withEntryEnd(entry: AnchorEntry, end: AnchorEnd | null): AnchorEntry {
  return { ...entry, end };
}

export function withEntryAnchor(entry: AnchorEntry, anchor: Anchor): AnchorEntry {
  return { ...entry, anchor };
}

export function withEntrySnapshot(
  entry: AnchorEntry,
  snapshot: AnchorSnapshot,
): AnchorEntry {
  return { ...entry, anchor: { id: entry.anchor.id, snapshot } };
}

/** 二次錨の印を `secondary` にした記録。変わらなければ同じ値を返す。 */
export function withEntrySecondary(entry: AnchorEntry, secondary: boolean): AnchorEntry {
  return entry.secondary === secondary ? entry : { ...entry, secondary };
}

/** 理由 `reason` で、記録の無い年に足す記録。歴史の錨か二次錨かは、理由の表で決まる。 */
export function createEntryFor(
  reason: WriteReason,
  anchor: Anchor,
  start: TimePoint,
  end: AnchorEnd | null = null,
): AnchorEntry {
  return withEntrySecondary(createAnchorEntry(anchor, start, end), addsSecondary(reason));
}

/**
 * `source` を分けてできた新しい側の記録。中身と終わりの印は `source` から引き継ぎ、歴史の錨か
 * 二次錨かは、分けた理由 `reason` で決める。
 */
export function splitOffEntry(
  reason: WriteReason,
  source: AnchorEntry,
  anchor: Anchor,
  start: TimePoint,
  end: AnchorEnd | null,
): AnchorEntry {
  return withEntrySecondary(copyAnchorEntry(source, anchor, start, end), addsSecondary(reason));
}

/**
 * 既存の記録 `entry` に、理由 `reason` で書き込んだ後の記録。ユーザーの編集なら歴史の錨にする
 * （二次錨からの昇格）。アプリ側の都合なら印を変えない。
 */
export function withWriteMark(entry: AnchorEntry, reason: WriteReason): AnchorEntry {
  return isUserWrite(reason) ? withEntrySecondary(entry, false) : entry;
}

/** {@link resolveAt} の結果。存在しない年は `'absent'`。 */
export type Resolution =
  | { readonly kind: 'present'; readonly entry: AnchorEntry }
  | { readonly kind: 'absent' };

const ABSENT: Resolution = { kind: 'absent' };

/** 操作を断る理由。 */
export type RejectReason =
  /** 錨が 1 つも無くなる（INV-5）。 */
  | { readonly code: 'wouldBeEmpty' }
  /** その id の錨が無い。 */
  | { readonly code: 'anchorNotFound'; readonly id: AnchorId }
  /** 終わりが、自分の開始より後でない（INV-3）。 */
  | { readonly code: 'endNotAfterStart' }
  /** 終わりが、次の錨の開始より後。次の錨の開始に切り詰めると、指定された年と違う値になるため拒否する。 */
  | { readonly code: 'endBeyondNextEnd' }
  /**
   * 開始を、ほかの錨の開始と同じか、それをまたいだ時点へ動かそうとした。そのまま実行すると、錨の
   * 順序が入れ替わるか、ほかの錨が消える。`anchorStart` は、衝突する隣の錨の開始。`side` は、その
   * 錨が 1 つ古い（older）か 1 つ新しい（newer）かを表す。
   */
  | {
      readonly code: 'startCrossesAnchor';
      readonly side: 'older' | 'newer';
      readonly anchorStart: TimePoint;
    }
  /**
   * 開始を、その錨から途切れずに続く記録全体の終わり以降へ動かそうとした。通すと、終わるはずの
   * 地物が、その後にまた現れる（INV-3・FR-56）。`runEnd` は全体の終わり。
   */
  | { readonly code: 'startNotBeforeEnd'; readonly runEnd: TimePoint }
  /**
   * 時刻が暦に合わない（存在しない月や日など）。`normalize` は 2024 年 13 月を 2025 年 1 月と
   * 解釈するため、そのまま処理すると別の錨と重なり、片方が消える。
   */
  | { readonly code: 'invalidTime'; readonly error: TimeValidationError }
  /**
   * 集約地物の存続期間を延ばして、下位領域の無い区間を末端地物にしようとしたが、その形（隣の年の
   * 下位領域を合わせた形）を作れない。
   */
  | { readonly code: 'leafPeriodShapeUnresolved' }
  /**
   * 集約地物の開始をより古い年へ動かして、下位領域の無い区間を末端地物にしようとしたが、形の
   * 元になる下位領域（`featureIds`）が、その区間にすでに存在する。コピーすると、自分の下位領域と
   * 重なる。
   */
  | { readonly code: 'leafPeriodChildrenPresent'; readonly featureIds: readonly FeatureId[] }
  /**
   * 集約地物の終わりを延ばして、下位領域の無い区間を末端地物にしようとしたが、形の生成元となる元の
   * 下位領域（`featureIds`）が、その区間にほかの上位領域の配下か最上位で存在する。
   */
  | { readonly code: 'leafPeriodFormerChildrenPresent'; readonly featureIds: readonly FeatureId[] }
  /** 存続期間の編集で、集約地物の歴史の錨が、下位領域の無い年へ広がる。`from` は、その最初の年。 */
  | { readonly code: 'aggregateWithoutChildren'; readonly from: TimePoint }
  /**
   * 延ばした期間の末端地物の歴史の錨（`at` 年から）を消すと、その年から地物が存在しなくなるが、
   * 形が、下位領域を合わせて写したときの形と違う。
   */
  | { readonly code: 'extendedShapeDiffers'; readonly at: TimePoint }
  /**
   * 存続期間の編集で、上位領域になる地物（`parentId`）が、同じ年にこの地物の配下になる。
   * `at` はそうなる最初の年、`parentName` はその年の `parentId` の表示名。
   */
  | {
      readonly code: 'parentBelowSelf';
      readonly at: TimePoint;
      readonly parentId: FeatureId;
      readonly parentName: string;
    }
  /**
   * 上位領域の開始を新しい年へ動かしても、記録が変わらない。古い年にも下位領域があるので
   * 上位領域を集約地物に戻すことになり、同じ内容の歴史の錨が 1 つ増えるだけになる。
   * `at` は動かした先の年。
   */
  | { readonly code: 'startChangesNothing'; readonly at: TimePoint }
  /**
   * 存続期間の編集で、1 枚の面の上位領域（`parentId`）が下位領域を持つことになるが、集約地物＋
   * 直轄領に作り替えられない。`at` はその最初の年、`parentName` はその年の上位領域の表示名。
   */
  | {
      readonly code: 'parentLeafWithChildren';
      readonly at: TimePoint;
      readonly parentId: FeatureId;
      readonly parentName: string;
    };

/** 操作の結果。新しい系列か、断る理由。 */
export type SeriesResult =
  | { readonly ok: true; readonly series: AnchorSeries }
  | { readonly ok: false; readonly reason: RejectReason };

function ok(series: AnchorSeries): SeriesResult {
  return { ok: true, series };
}

function reject(reason: RejectReason): SeriesResult {
  return { ok: false, reason };
}

/**
 * `time` が暦に合わなければ `invalidTime` を返す。渡された時刻は、`normalize` や `compare` に
 * 渡す前にここを通す。
 */
function rejectIfInvalidTime(
  time: AnchorEnd,
  calendar: Calendar,
): SeriesResult | undefined {
  const result = validateTimePoint(time, calendar);
  return result.ok ? undefined : reject({ code: 'invalidTime', error: result.error });
}

/** 破れた条件の番号。 */
export type InvariantId = 'INV-1' | 'INV-2' | 'INV-3' | 'INV-5' | 'INV-6';

/** 破れた条件 1 つ。分かれば、錨の id も持つ。 */
export interface InvariantViolation {
  readonly invariant: InvariantId;
  readonly anchorIds: readonly AnchorId[];
}

/** {@link validateSeries} の結果。 */
export type ValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly violations: readonly InvariantViolation[] };

/** 系列が守る条件（先頭の一覧）をすべて検査する。INV-4 は途切れを許すものなので、検査は無い。 */
export function validateSeries(series: AnchorSeries, calendar: Calendar): ValidationResult {
  const violations: InvariantViolation[] = [];
  const entries = series.entries;

  if (entries.length === 0) {
    violations.push({ invariant: 'INV-5', anchorIds: [] });
    return { ok: false, violations };
  }

  // INV-6: 操作は、id が最初に一致した錨を対象にする。id が重なると、指定したのと違う錨が変わる。
  const firstSeenById = new Map<AnchorId, number>();
  for (let i = 0; i < entries.length; i++) {
    const id = entries[i]!.anchor.id;
    const firstSeen = firstSeenById.get(id);
    if (firstSeen === undefined) {
      firstSeenById.set(id, i);
    } else {
      violations.push({ invariant: 'INV-6', anchorIds: [id] });
    }
  }

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;

    if (entry.end !== null && compare(entry.start, entry.end, calendar) >= 0) {
      violations.push({ invariant: 'INV-3', anchorIds: [entry.anchor.id] });
    }

    const next = entries[i + 1];
    if (next !== undefined) {
      if (compare(entry.start, next.start, calendar) >= 0) {
        violations.push({
          invariant: 'INV-1',
          anchorIds: [entry.anchor.id, next.anchor.id],
        });
      }
      if (entry.end !== null && compare(entry.end, next.start, calendar) > 0) {
        violations.push({
          invariant: 'INV-2',
          anchorIds: [entry.anchor.id, next.anchor.id],
        });
      }
    }
  }

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

/**
 * 錨を開始の順に並べ、INV-1〜INV-3・INV-5・INV-6 を満たすように直す。途切れは残す。
 *
 * - 同じ id の錨は、後のものだけを残す。
 * - 同じ開始の錨は、後のものだけを残す。
 * - 上の 2 つで残す錨の二次錨の印は、落とすほうが歴史の錨なら歴史の錨にする。
 * - 終わりが自分の開始より後でない錨は、落とす。終わりを消すと、終わるはずの地物がずっと
 *   存在することになる。
 * - 終わりが次の開始より後なら、次の開始に縮める。
 *
 * 全部の錨が落ちるときだけ、最初の錨を終わりの無い形で残す。
 */
export function normalizeSeries(
  entries: readonly AnchorEntry[],
  calendar: Calendar,
): AnchorSeries {
  // 並べ替えの前に行う。編集した錨は最後に足されるので、後のものが優先される。
  const byId = new Map<AnchorId, AnchorEntry>();
  for (const entry of entries) {
    const earlier = byId.get(entry.anchor.id);
    byId.set(entry.anchor.id, earlier === undefined ? entry : replacing(earlier, entry));
  }
  const unique = [...byId.values()];

  const sorted = [...unique].sort((a, b) => compare(a.start, b.start, calendar));

  // 同じ開始の錨は、後のものを残す。
  const deduped: AnchorEntry[] = [];
  for (const entry of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev !== undefined && compare(prev.start, entry.start, calendar) === 0) {
      deduped[deduped.length - 1] = replacing(prev, entry);
    } else {
      deduped.push(entry);
    }
  }

  // 縮める前に取り除く。後で取り除くと、無くなる錨の開始で、1 つ古い錨が縮んでしまう。
  const valid = deduped.filter(
    (entry) => entry.end === null || compare(entry.start, entry.end, calendar) < 0,
  );

  const result: AnchorEntry[] = [];
  for (let i = 0; i < valid.length; i++) {
    const entry = valid[i]!;
    const next = valid[i + 1];
    let end = entry.end;
    if (next !== undefined && end !== null) {
      const past = compare(end, next.start, calendar);
      if (past > 0) end = next.start;
      // 途切れずに次の錨へ続く境は地物の終わりではないので、下位領域も終わる印を残さない。
      else if (past === 0) end = endTime(end);
    }
    result.push(end === entry.end ? entry : withEntryEnd(entry, end));
  }

  // 壊れたファイルで、すべての錨が取り除かれた場合。系列を空にはできないので、最初の錨を残す。
  if (result.length === 0 && deduped.length > 0) {
    const first = deduped[0]!;
    result.push(first.end === null ? first : withEntryEnd(first, null));
  }

  return { entries: result };
}

/**
 * 同じ id か同じ開始で衝突した `dropped` の代わりに残す `kept`。`dropped` が歴史の錨なら、`kept` も
 * 歴史の錨にする。二次錨と誤判定すると、より古い年の編集で書き換わるため、迷う場合は
 * 歴史の錨にする。
 */
function replacing(dropped: AnchorEntry, kept: AnchorEntry): AnchorEntry {
  return dropped.secondary ? kept : withEntrySecondary(kept, false);
}

function indexOfAnchor(series: AnchorSeries, id: AnchorId): number {
  return series.entries.findIndex((e) => e.anchor.id === id);
}

/**
 * 錨 `i` が実際に効く終わり。自分の終わりと、次の錨の開始の早いほう。どちらも無いか、
 * `i` が範囲の外なら null。下位領域も終わる印は付けない。
 *
 * 直していない系列（終わりが次の開始より後）でも、次の錨の開始で切る。
 */
export function effectiveEnd(
  entries: readonly AnchorEntry[],
  i: number,
  calendar: Calendar,
): TimePoint | null {
  const entry = entries[i];
  if (entry === undefined) return null;
  const next = entries[i + 1];
  if (entry.end === null) return next?.start ?? null;
  const end = endTime(entry.end);
  if (next === undefined) return end;
  return compare(end, next.start, calendar) <= 0 ? end : next.start;
}

// 途切れとは、錨 i に終わりがあり、錨 i+1 の開始がそれより後であること。終わりの無い錨の後に別の
// 錨が続くのは、途切れていない。

/** 錨 i と i+1 の間に途切れがあるか（締め A）。 */
export function hasGapAfter(
  entries: readonly AnchorEntry[],
  i: number,
  calendar: Calendar,
): boolean {
  const entry = entries[i];
  const next = entries[i + 1];
  if (entry === undefined || next === undefined) return false;
  return !continuesTo(entry, next, calendar);
}

// 長い系列は、すべての開始が昇順だと確かめた結果を覚え、二分探索を使う。開いた直後の記録は順に
// 並んでいないことがあるので、型からは決めない。
//
// 覚えは配列そのものに結び付ける。後で配列を書き換えると古い答えを返すので、覚えるときに凍結し、
// 書き換えを例外にする。
const ORDER_PROOF_MIN_ENTRIES = 128;
const startOrders = new WeakMap<readonly AnchorEntry[], WeakMap<Calendar, boolean>>();
interface StartOrderProof { ordered: boolean }

/** 配列を凍結し、`proofs` に答えを覚える。 */
function remember(
  proofs: WeakMap<readonly AnchorEntry[], WeakMap<Calendar, boolean>>,
  entries: readonly AnchorEntry[],
  calendar: Calendar,
  answer: boolean,
): void {
  if (!Object.isFrozen(entries)) Object.freeze(entries);
  let perCalendar = proofs.get(entries);
  if (perCalendar === undefined) proofs.set(entries, (perCalendar = new WeakMap()));
  perCalendar.set(calendar, answer);
}

// 長い系列が、正規化しても変わらないと確かめた結果。`startOrders` より厳しく、同じ開始が並ぶ系列は
// 含まない。重なりの解決は、新しい年ごとに 1 本ずつ書き込むので、毎回すべての錨を並べ直さずに
// 済ませる。
const normalProofs = new WeakMap<readonly AnchorEntry[], WeakMap<Calendar, boolean>>();

/** {@link normalizeSeries} を通しても変わらないか。短い系列の答えは覚えない。 */
function isProvenNormal(entries: readonly AnchorEntry[], calendar: Calendar): boolean {
  const long = entries.length >= ORDER_PROOF_MIN_ENTRIES;
  const known = long ? normalProofs.get(entries)?.get(calendar) : undefined;
  if (known !== undefined) return known;
  const starts = entries.map((e) => normalize(e.start, calendar));
  const normal =
    new Set(entries.map((e) => e.anchor.id)).size === entries.length &&
    entries.every(({ end }, i) => {
      const start = starts[i]!;
      const next = starts[i + 1];
      if (!Number.isSafeInteger(start) || (next !== undefined && compareNormalized(start, next) >= 0)) return false;
      if (end === null) return true;
      const e = normalize(end, calendar);
      return (
        Number.isSafeInteger(e) &&
        compareNormalized(start, e) < 0 &&
        (next === undefined || compareNormalized(e, next) < (endsWithChildren(end) ? 0 : 1))
      );
    });
  if (long) {
    remember(normalProofs, entries, calendar, normal);
    if (normal) remember(startOrders, entries, calendar, true);
  }
  return normal;
}

/** 開始が `t` 以前で最も新しい錨の番号（無ければ -1）。開始が昇順の系列だけに使う。 */
function lastStartAtOrBefore(
  startAt: (index: number) => Normalized,
  length: number,
  t: Normalized,
): number {
  // 開始が `t` より後の最初の錨を探す。その 1 つ前が答えになる。
  let low = 0;
  let high = length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (compareNormalized(startAt(mid), t) <= 0) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

function orderedStarts(starts: readonly Normalized[]): boolean {
  return starts.every((start, i) =>
    Number.isSafeInteger(start) &&
    (i === 0 || compareNormalized(starts[i - 1]!, start) <= 0),
  );
}

/**
 * `time` に効いている錨。開始が `time` 以前で最も新しい錨を取り、その終わりが `time` 以前なら
 * `absent`。開始の年は含み、終わりの年は含まない。
 */
export function resolveAt(
  series: AnchorSeries,
  time: TimePoint,
  calendar: Calendar,
): Resolution {
  const entries = series.entries;
  const t = normalize(time, calendar);
  if (entries.length < ORDER_PROOF_MIN_ENTRIES) return effectiveEntry(entries, undefined, t, calendar);
  const known = startOrders.get(entries)?.get(calendar);
  // 最初の 1 回は全部を見るので、ついでに昇順かどうかを確かめる。
  const proof = known === undefined ? { ordered: true } : undefined;
  const result = effectiveEntry(entries, undefined, t, calendar, known === true, proof);
  if (proof !== undefined) remember(startOrders, entries, calendar, proof.ordered);
  return result;
}

/**
 * `time` より後に始まる最初の錨の番号（無ければ錨の数）。正規化しても変わらないと確かめた長い
 * 系列でのみ値を返し、それ以外は undefined を返す（呼び出し側がすべてを確認する）。
 */
export function positionAfter({ entries }: AnchorSeries, time: TimePoint, calendar: Calendar): number | undefined {
  if (entries.length < ORDER_PROOF_MIN_ENTRIES || !isProvenNormal(entries, calendar)) return undefined;
  return lastStartAtOrBefore((i) => normalize(entries[i]!.start, calendar), entries.length, normalize(time, calendar)) + 1;
}

/**
 * 同じ系列を何度も参照するときの {@link resolveAt}。開始の正規化を 1 度で済ませる。参照する時刻は、
 * 正規化した値で渡す。
 */
export function createSeriesResolver(
  series: AnchorSeries,
  calendar: Calendar,
): (time: Normalized) => Resolution {
  const entries = series.entries;
  const starts = entries.map((e) => normalize(e.start, calendar));
  const ordered = entries.length >= ORDER_PROOF_MIN_ENTRIES && orderedStarts(starts);
  // 正規化した開始を保持するため、配列が書き換わらないように凍結する。
  if (entries.length >= ORDER_PROOF_MIN_ENTRIES && !Object.isFrozen(entries)) Object.freeze(entries);
  return (time) => effectiveEntry(entries, starts, time, calendar, ordered);
}

/**
 * {@link resolveAt} の本体。`starts` は `entries` と同じ並びの、正規化した開始（無ければその場で
 * 正規化する）。
 */
function effectiveEntry(
  entries: readonly AnchorEntry[],
  starts: readonly Normalized[] | undefined,
  t: Normalized,
  calendar: Calendar,
  ordered = false,
  proof?: StartOrderProof,
): Resolution {
  // 同じ開始が並ぶときは、後の錨を取る。{@link normalizeSeries} が残す錨と揃える。
  //
  // 二分探索は、昇順だと確かめた系列だけに使う。開いた直後の記録は、正規化の前に
  // 読まれることがある。
  let idx = -1;
  if (ordered && Number.isSafeInteger(t)) {
    idx = lastStartAtOrBefore(
      (i) => (starts === undefined ? normalize(entries[i]!.start, calendar) : starts[i]!),
      entries.length,
      t,
    );
  } else {
    let best: Normalized | null = null;
    let previous: Normalized | null = null;
    for (let i = 0; i < entries.length; i++) {
      const start = starts === undefined ? normalize(entries[i]!.start, calendar) : starts[i]!;
      if (proof !== undefined && proof.ordered) {
        proof.ordered = Number.isSafeInteger(start) &&
          (previous === null || compareNormalized(previous, start) <= 0);
        previous = start;
      }
      if (compareNormalized(start, t) > 0) continue;
      if (best === null || compareNormalized(start, best) >= 0) {
        best = start;
        idx = i;
      }
    }
  }
  // 終わりを過ぎていても、重なった 1 つ古い錨へは戻らない。
  if (idx < 0) return ABSENT;
  const candidate = entries[idx]!;
  if (candidate.end !== null && compareNormalized(t, normalize(candidate.end, calendar)) >= 0) {
    return ABSENT;
  }
  return { kind: 'present', entry: candidate };
}

/**
 * 編集する年 `baseTime` に、地物の状態を書き込む。`baseTime` に始まる錨があれば、
 * 中身だけを替える。無ければ、`baseTime` に始まる錨を足す。新しい年の錨は変えない。
 *
 * - `makeAnchor` は、足す錨を作る関数。`baseTime` に効いている錨を渡す（途切れの中なら
 *   `absent`）。
 * - 足した錨は、`baseTime` に効いていた錨の終わりを引き継ぐ。引き継がないと、終わったはずの
 *   地物がずっと存在することになる。
 * - `reason` は書き込む理由。ユーザーの編集なら、足す錨も、もうある錨も歴史の錨にする。
 *   アプリの都合なら、足す錨の印は理由の表で決まり、もうある錨の印は変えない。
 *
 * `baseTime` は暦に合う時刻であること。合わなければ `RangeError` を投げる。
 */
export function applyPastEdit(
  series: AnchorSeries,
  baseTime: TimePoint,
  makeAnchor: (effective: Resolution) => Anchor,
  calendar: Calendar,
  reason: WriteReason,
): AnchorSeries {
  const timeCheck = validateTimePoint(baseTime, calendar);
  if (!timeCheck.ok) {
    throw new RangeError(`applyPastEdit: invalid baseTime (${timeCheck.error})`);
  }

  if (isProvenNormal(series.entries, calendar)) return editNormalSeries(series.entries, baseTime, makeAnchor, calendar, reason);

  // 同じ年に始まる錨が 2 つある壊れた系列では、後の錨を書き換える。画面に出ているのも、
  // 修復で残るのも、後の錨だからである。
  let existingIndex = -1;
  series.entries.forEach((e, i) => {
    if (compare(e.start, baseTime, calendar) === 0) existingIndex = i;
  });

  if (existingIndex >= 0) {
    const target = series.entries[existingIndex]!;
    const replacement = makeAnchor({ kind: 'present', entry: target });
    const updated = withWriteMark(withEntrySnapshot(target, replacement.snapshot), reason);
    // 編集した錨を最後に置く。同じ id の錨があっても、正規化で編集したほうが残る。
    const others = series.entries.filter((_, i) => i !== existingIndex);
    return normalizeSeries([...others, updated], calendar);
  }

  const effective = resolveAt(series, baseTime, calendar);
  const anchor = makeAnchor(effective);
  // id は開始の年から作るため、開始を動かした錨は元の年の id を持ったまま残る。その年に新しい錨を
  // 作ると id が重複し、正規化の際に動かしたほうの錨が消えてしまうため、重複した場合は採番し直す。
  const anchorWithUniqueId = withUniqueAnchorId(series.entries, anchor);
  // 効いている錨の終わりを引き継ぐ。
  const inheritedEnd = effective.kind === 'present' ? effective.entry.end : null;
  const inserted = createEntryFor(reason, anchorWithUniqueId, baseTime, inheritedEnd);
  return normalizeSeries([...series.entries, inserted], calendar);
}

/**
 * {@link applyPastEdit} の、正規化しても変わらない系列向けの版。変わるのは `baseTime` の錨と 1 つ
 * 古い錨だけなので、並べ直さない。結果は、書き込んだ後に {@link normalizeSeries} を通したものと
 * 同じ。
 */
function editNormalSeries(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  makeAnchor: (effective: Resolution) => Anchor,
  calendar: Calendar,
  reason: WriteReason,
): AnchorSeries {
  const t = normalize(baseTime, calendar);
  const index = lastStartAtOrBefore((i) => normalize(entries[i]!.start, calendar), entries.length, t);
  const older = entries[index];
  const next = [...entries];
  if (older !== undefined && compare(older.start, baseTime, calendar) === 0) {
    next[index] = withWriteMark(withEntrySnapshot(older, makeAnchor({ kind: 'present', entry: older }).snapshot), reason);
  } else {
    const olderEnds = older === undefined ? null : older.end;
    const present = older !== undefined && (olderEnds === null || compare(baseTime, olderEnds, calendar) < 0);
    const anchor = withUniqueAnchorId(entries, makeAnchor(present ? { kind: 'present', entry: older } : ABSENT));
    // 効いている錨の終わりを引き継ぎ、その錨は `baseTime` で終わらせる。終わりの無い錨には、
    // 終わりを書かない。
    next.splice(index + 1, 0, createEntryFor(reason, anchor, baseTime, present ? olderEnds : null));
    if (present && olderEnds !== null) next[index] = withEntryEnd(older, baseTime);
    // 下位領域も終わる印のある終わりの年に錨ができたら、そこはもう地物の終わりではないので、
    // 印を外す。
    else if (older !== undefined && olderEnds !== null && endsWithChildren(olderEnds) && compare(olderEnds, baseTime, calendar) === 0) {
      next[index] = withEntryEnd(older, endTime(olderEnds));
    }
  }
  if (next.length >= ORDER_PROOF_MIN_ENTRIES) {
    remember(normalProofs, next, calendar, true);
    remember(startOrders, next, calendar, true);
  }
  return { entries: next };
}

/**
 * 系列の中で重ならない id にした錨を返す。重なるときだけ `#2`、`#3` … を付ける。同じ系列からは
 * 同じ id になる。
 */
export function withUniqueAnchorId(
  entries: readonly AnchorEntry[],
  anchor: Anchor,
): Anchor {
  if (!entries.some((e) => e.anchor.id === anchor.id)) return anchor;
  const used = new Set<string>(entries.map((e) => idToString(e.anchor.id)));
  const base = idToString(anchor.id);
  for (let n = 2; ; n += 1) {
    const candidate = `${base}#${String(n)}`;
    if (!used.has(candidate)) return createAnchor(asAnchorId(candidate), anchor.snapshot);
  }
}

/**
 * 歴史の錨 `id` の開始を `newStart` へ動かす。動かせるのは、1 つ古い錨の開始より新しく、
 * 1 つ新しい錨の開始より古い所だけ。同じ時点も断る。
 *
 * - 1 つ古い錨から途切れずに続いていたなら、その錨が新しい開始まで続く。
 * - 途切れの後の錨を、1 つ古い錨の終わりより古い所へ動かすと、1 つ古い錨は新しい開始で終わり、
 *   つながる。
 * - 途切れずに続く記録全体の終わり以降へは動かせない（`startNotBeforeEnd`）。
 *
 * 終わりの無い錨には、終わりを書き込まない。動かした錨は、ユーザーが年を決めた記録なので、
 * 歴史の錨にする。
 */
export function changeStart(
  series: AnchorSeries,
  id: AnchorId,
  newStart: TimePoint,
  calendar: Calendar,
): SeriesResult {
  const invalid = rejectIfInvalidTime(newStart, calendar);
  if (invalid !== undefined) return invalid;

  const index = indexOfAnchor(series, id);
  if (index < 0) return reject({ code: 'anchorNotFound', id });

  const target = series.entries[index]!;
  const olderIndex = olderNeighborIndex(series.entries, target, calendar);
  const older = series.entries[olderIndex];
  if (older !== undefined && compare(newStart, older.start, calendar) <= 0) {
    return reject({ code: 'startCrossesAnchor', side: 'older', anchorStart: older.start });
  }
  const newer = findNextFuture(series, target, calendar);
  if (newer !== undefined && compare(newStart, newer.start, calendar) >= 0) {
    return reject({ code: 'startCrossesAnchor', side: 'newer', anchorStart: newer.start });
  }
  if (target.end !== null && compare(newStart, target.end, calendar) >= 0) {
    return reject({ code: 'startNotBeforeEnd', runEnd: endTime(target.end) });
  }

  const others = series.entries.flatMap((e, i) => {
    if (i === index) return [];
    const follows = i === olderIndex && e.end !== null && continuesTo(e, target, calendar);
    return [follows ? withEntryEnd(e, target.end) : e];
  });
  return ok(normalizeSeries([...others, withWriteMark(withEntryStart(target, newStart), 'userEdit')], calendar));
}

/**
 * 錨の終わりを変える。`null` なら終わりを外す。
 *
 * - 自分の開始より後でなければ断る（INV-3）。
 * - 次の錨の開始より後なら断る。同じ年ならよい。
 *
 * 終わりを動かしても、下位領域も一緒に終わる印は付いたまま。印の付け外しは
 * {@link setEndWithChildren}。
 */
export function setEnd(
  series: AnchorSeries,
  id: AnchorId,
  newEnd: AnchorEnd | null,
  calendar: Calendar,
): SeriesResult {
  if (newEnd !== null) {
    const invalid = rejectIfInvalidTime(newEnd, calendar);
    if (invalid !== undefined) return invalid;
  }

  const index = indexOfAnchor(series, id);
  if (index < 0) return reject({ code: 'anchorNotFound', id });

  const target = series.entries[index]!;

  if (newEnd !== null) {
    if (compare(target.start, newEnd, calendar) >= 0) {
      return reject({ code: 'endNotAfterStart' });
    }
    const nextFuture = findNextFuture(series, target, calendar);
    if (
      nextFuture !== undefined &&
      compare(newEnd, nextFuture.start, calendar) > 0
    ) {
      return reject({ code: 'endBeyondNextEnd' });
    }
  }

  const updated = withEntryEnd(target, newEnd === null ? null : endMarked(newEnd, endsWithChildren(newEnd) || endsWithChildren(target.end)));
  // 編集した錨を最後に置く。同じ id の錨があっても、正規化で編集したほうが残る。
  const others = series.entries.filter((_, i) => i !== index);
  const next = normalizeSeries([...others, updated], calendar);
  if (next.entries.length === 0) return reject({ code: 'wouldBeEmpty' });
  return ok(next);
}

/**
 * `at` ちょうどの終了に、下位領域も一緒に終了する印を付ける・外す。その位置に終了が無いか、
 * 途切れずに次の歴史の錨へ続くなら、同じ系列を返す。
 */
export function setEndWithChildren(series: AnchorSeries, at: TimePoint, marked: boolean, calendar: Calendar): AnchorSeries {
  let changed = false;
  const entries = series.entries.map((entry, i) => {
    const next = series.entries[i + 1];
    if (entry.end === null || compare(entry.end, at, calendar) !== 0) return entry;
    if (next !== undefined && continuesTo(entry, next, calendar)) return entry;
    const end = endMarked(entry.end, marked);
    if (end === entry.end) return entry;
    changed = true;
    return withEntryEnd(entry, end);
  });
  return changed ? { entries } : series;
}

/** `entry` より始まりが古い錨のうち、いちばん新しいものの番号。無ければ -1。 */
function olderNeighborIndex(
  entries: readonly AnchorEntry[],
  entry: AnchorEntry,
  calendar: Calendar,
): number {
  let best = -1;
  entries.forEach((e, i) => {
    if (compare(e.start, entry.start, calendar) >= 0) return;
    if (best < 0 || compare(e.start, entries[best]!.start, calendar) > 0) best = i;
  });
  return best;
}

/** 1 つ古い錨 `older` から `entry` まで、途切れずに続いているか。 */
function continuesTo(older: AnchorEntry, entry: AnchorEntry, calendar: Calendar): boolean {
  return older.end === null || compare(older.end, entry.start, calendar) >= 0;
}

/** `entry` より後に始まる最初の錨。 */
function findNextFuture(
  series: AnchorSeries,
  entry: AnchorEntry,
  calendar: Calendar,
): AnchorEntry | undefined {
  let best: AnchorEntry | undefined;
  for (const e of series.entries) {
    if (compare(e.start, entry.start, calendar) > 0) {
      if (best === undefined || compare(e.start, best.start, calendar) < 0) {
        best = e;
      }
    }
  }
  return best;
}

/** 錨を消す。最後の 1 つは消せない（INV-5）。 */
export function deleteAnchor(
  series: AnchorSeries,
  id: AnchorId,
  calendar: Calendar,
): SeriesResult {
  const index = indexOfAnchor(series, id);
  if (index < 0) return reject({ code: 'anchorNotFound', id });
  if (series.entries.length <= 1) return reject({ code: 'wouldBeEmpty' });

  return ok(normalizeSeries(withoutEntry(series.entries, index, calendar), calendar));
}

/**
 * 歴史の錨 `index` を外した並び。1 つ古いものから途切れずに続いていたなら、外した錨の終了を引き
 * 継ぎ、地物の終了を変えない。途切れていたなら、外した錨の区間は存在しなくなる。正規化はしない。
 */
function withoutEntry(
  entries: readonly AnchorEntry[],
  index: number,
  calendar: Calendar,
): readonly AnchorEntry[] {
  const target = entries[index]!;
  const olderIndex = olderNeighborIndex(entries, target, calendar);
  return entries.flatMap((e, i) => {
    if (i === index) return [];
    if (i === olderIndex && continuesTo(e, target, calendar)) return [withEntryEnd(e, target.end)];
    return [e];
  });
}
