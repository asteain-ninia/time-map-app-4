// Domain layer (U09): history-anchor series — temporal-axis logic.
//
// This unit establishes the time-axis management for a single feature's history
// anchors (FR-54〜FR-59). It is PURE: every operation takes an input series (and
// arguments) and returns a NEW series, never mutating the input (lesson 5.22).
// No I/O, randomness, or system clock is referenced. Time comparison is ALWAYS
// routed through the U02 contract (`compare` over TimePoint + Calendar), never
// by decomposing year/month/day here (FR-72, lesson 5.16).
//
// Scope (per spec §2):
//   - The anchor's full-state snapshot (shape / attributes / parent-child) is
//     held OPAQUELY (it rides on the U03 `Anchor`); this unit never interprets
//     it. A whole anchor is replaced as one snapshot (FR-59: no partial commit).
//   - Spatial / hierarchy validity, undo/redo stacks, and UI are out of scope.
//
// Invariants enforced on every output (§4.4):
//   INV-1 ascending: strictly increasing start times (no duplicate starts).
//   INV-2 no overlap: each entry's end (if any) is <= the next entry's start.
//   INV-3 positive span: each end (if any) is strictly after its own start.
//   INV-4 gaps allowed: temporal enclaves (non-existence periods) are valid.
//   INV-5 non-empty: the series always holds at least one anchor.
//   INV-6 unique ids: no two entries share an AnchorId (the id is the routing
//     key for every by-id edit; see validateSeries / indexOfAnchor below).

import { createAnchor, type Anchor, type AnchorSnapshot } from './anchor';
import { asAnchorId, idToString, type AnchorId, type FeatureId } from './ids';
import type { Calendar } from './time/calendar';
import type { TimePoint, TimeValue } from './time/time-point';
import { compare, compareNormalized, normalize, type Normalized } from './time/normalized';
import { validate as validateTimePoint, type TimeValidationError } from './time/validate';

// --- Core value types -------------------------------------------------------

/**
 * One history anchor placed on the time axis. Couples the U03 full-state
 * snapshot (held opaquely via {@link Anchor}) with its start time (mandatory)
 * and end time (optional; `null` == open-ended / indefinite continuation).
 *
 * The "effective interval" of an entry is a DERIVED value (computed from the
 * whole series, §4.2) and is intentionally NOT stored on the entry — it is
 * recomputed so it can never drift out of sync.
 */
export interface AnchorEntry {
  readonly anchor: Anchor;
  readonly start: TimePoint;
  readonly end: AnchorEnd | null;
}

/**
 * 歴史の錨の終わり。`withChildren` は「この終わりで、下位領域も一緒に終わる」の印（B730。読み方は
 * `hierarchy/existence.ts` の決まり 6）。
 *
 * 印を錨ではなく終わりの値に付けるのは、系列を割る・つなぐ・切る・揃える処理が、どれも「元の終わりを引き継ぐ片には
 * 終わりの値をそのまま渡し、新しくできた境には別の時刻を書く」形なので、印が元の終わりの境にだけ残るため。終わりを
 * 外せば印も無くなる。始まり・表示中の年・ほかの地物の終わりに使う時刻は {@link endTime} か {@link effectiveEnd} から取る
 * （印は付いて来ない。{@link TimePoint} は印を持てないので、終わりの値をそのまま渡すと型の検査で止まる）。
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

/** `time` に、下位領域も一緒に終わる印を付けた（`marked` が偽なら外した）終わり。変わらなければ同じ値を返す。 */
export function endMarked(time: AnchorEnd, marked: boolean): AnchorEnd {
  if (endsWithChildren(time) === marked) return time;
  return marked ? { ...time, withChildren: true } : endTime(time);
}

/**
 * A single feature's anchor series: a non-empty list of entries that always
 * satisfies INV-1〜INV-5. Construct it only via {@link normalizeSeries} (or the
 * operations below), which restore the invariants; do not assemble the entry
 * array by hand.
 */
export interface AnchorSeries {
  readonly entries: readonly AnchorEntry[];
}

// --- Derived constructors (immutable; lesson 5.17) --------------------------

/** Builds an anchor entry. `end` defaults to open-ended (`null`). */
export function createAnchorEntry(
  anchor: Anchor,
  start: TimePoint,
  end: AnchorEnd | null = null,
): AnchorEntry {
  return { anchor, start, end };
}

/** Returns a copy of the entry with a new start time (other fields preserved). */
export function withEntryStart(entry: AnchorEntry, start: TimePoint): AnchorEntry {
  return { anchor: entry.anchor, start, end: entry.end };
}

/** Returns a copy of the entry with a new end time (or `null` to clear it). */
export function withEntryEnd(entry: AnchorEntry, end: AnchorEnd | null): AnchorEntry {
  return { anchor: entry.anchor, start: entry.start, end };
}

/**
 * Returns a copy of the entry with a replaced full-state snapshot. The whole
 * snapshot is replaced as one unit (FR-59); there is no per-field setter, so a
 * partial / attribute-only commit cannot be expressed.
 */
export function withEntrySnapshot(
  entry: AnchorEntry,
  snapshot: AnchorSnapshot,
): AnchorEntry {
  return {
    anchor: { id: entry.anchor.id, snapshot },
    start: entry.start,
    end: entry.end,
  };
}

// --- Resolution result (discriminated union; §5.3, lesson 5.18) -------------

/**
 * Result of resolving an effective anchor at a given time. The caller is forced
 * to branch on `kind`: `'present'` carries the live entry, `'absent'` means the
 * feature does not exist at that time (before first start, or inside a temporal
 * enclave / after a set end). Non-existence is NOT a `null` short-circuit.
 */
export type Resolution =
  | { readonly kind: 'present'; readonly entry: AnchorEntry }
  | { readonly kind: 'absent' };

const ABSENT: Resolution = { kind: 'absent' };

// --- Operation result (discriminated union; §6, lesson 5.26) ----------------

/** Reasons an operation can be rejected, returned as testable values. */
export type RejectReason =
  /** The operation would leave the series with zero anchors (INV-5). */
  | { readonly code: 'wouldBeEmpty' }
  /** The target anchor id is not present in the series. */
  | { readonly code: 'anchorNotFound'; readonly id: AnchorId }
  /** A requested end time is not strictly after its own start (INV-3). */
  | { readonly code: 'endNotAfterStart' }
  /**
   * A requested end time reaches INTO the next future anchor — i.e. it is at or
   * after that anchor's start. Such an end cannot be honoured exactly: it would
   * be clamped down to the next start by normalization, so it is rejected rather
   * than silently coerced (the code name is historical; the guard now keys on the
   * next anchor's START, not its end — bughunt2).
   */
  | { readonly code: 'endBeyondNextEnd' }
  /**
   * 開始を、同じ系列のほかの錨の開始と同じ時点か、それをまたいだ時点へ動かそうとした（FR-58）。許可すると、錨の順序が
   * 入れ替わるか、ほかの錨を置き換えて消してしまう。`anchorStart` は衝突する隣の錨の開始、`side` はその錨が 1 つ古い
   * （older）か 1 つ新しい（newer）かを表す。
   */
  | {
      readonly code: 'startCrossesAnchor';
      readonly side: 'older' | 'newer';
      readonly anchorStart: TimePoint;
    }
  /**
   * 開始を、その錨から途切れずに続いている記録の全体の終わり以降へ動かそうとした。通すと、終わるはずの地物が
   * 終わりの後に再び現れるので断る（INV-3・FR-56）。`runEnd` は、その全体の終わり。
   */
  | { readonly code: 'startNotBeforeEnd'; readonly runEnd: TimePoint }
  /**
   * A caller-supplied TimePoint is not valid for the calendar (out-of-range
   * month/day, non-integer, or year beyond ±MAX_YEAR). Such a point MUST be
   * rejected at the operation boundary rather than normalized: `normalize`
   * assumes a validated point and an out-of-range month silently ALIASES onto a
   * real date (e.g. 2024-13 → 2025-01), so a genuine neighbouring anchor would
   * collide with it under the dedup and one anchor would be silently lost. This
   * mirrors the persistence boundary, which already routes loaded TimePoints
   * through the same domain `validate` (timePointSchema.superRefine), so the only
   * remaining entry path is an unvalidated in-memory (UI) edit.
   */
  | { readonly code: 'invalidTime'; readonly error: TimeValidationError }
  /**
   * 集約地物の存続期間を延ばした期間のうち、下位領域が存在しない区間を末端地物にしようとしたが、コピーする形
   * （隣の年の下位領域を合わせた形）を作れない（B74。`affiliation/aggregate-leaf-period.ts`）。
   */
  | { readonly code: 'leafPeriodShapeUnresolved' }
  /**
   * 集約地物の開始年をより古い年へ動かした期間のうち、下位領域が存在しない区間を末端地物にしようとしたが、
   * コピー元となるより新しい年の下位領域（`featureIds`）がその区間にすでに地物として存在する（コピーすると
   * 自分の下位領域と完全に重なる。B74 の質問 b、README の B-2 の仮決定 4）。
   */
  | { readonly code: 'leafPeriodChildrenPresent'; readonly featureIds: readonly FeatureId[] }
  /**
   * 集約地物の終了年を外す・より新しい年へ延ばした期間のうち、下位領域を戻した後に残る下位領域が存在しない区間を
   * 末端地物にしようとしたが、コピー元となる元の下位領域（`featureIds`）が、その区間にほかの上位領域の配下や
   * 最上位としてまだ存在する（B74。開始年側と同じく拒否する。進め役の決定 2026-12-11）。
   */
  | { readonly code: 'leafPeriodFormerChildrenPresent'; readonly featureIds: readonly FeatureId[] }
  /**
   * 存続期間の編集で、集約地物の歴史の錨が、同じ地物が集約地物ではなかった年（末端地物の期間・存在しなかった年）へ
   * 広がり、そこに下位領域が存在しない（`affiliation/interval-edit.ts` の `editFeatureInterval`）。`from` は、
   * 下位領域の無い集約地物になる最初の年。
   */
  | { readonly code: 'aggregateWithoutChildren'; readonly from: TimePoint }
  /**
   * 集約地物の存続期間を延ばした期間の、末端地物の歴史の錨（`at` 年から）を削除すると、その年からこの地物は
   * 存在しなくなるが、形が下位領域を合わせてコピーしたときの形と異なる（`affiliation/aggregate-leaf-period.ts` の
   * `copiesFormerChildren`）。
   */
  | { readonly code: 'extendedShapeDiffers'; readonly at: TimePoint }
  /**
   * 存続期間の編集で、この地物の上位領域になる地物（`parentId`）が、同じ年にこの地物の配下（下位領域、
   * またはさらにその配下）に属することになる（B346。互いを上位領域にする記録を作らない。
   * `affiliation/interval-parent-cycle.ts`）。`at` はそうなる最初の年、`parentName` はその年の `parentId` の表示名。
   */
  | {
      readonly code: 'parentBelowSelf';
      readonly at: TimePoint;
      readonly parentId: FeatureId;
      readonly parentName: string;
    }
  /**
   * 存続期間の編集で、上位領域の歴史の錨の開始年をより新しい年へ動かすと、前の年にも下位領域が存在するため上位領域を
   * 集約地物に戻すことになる。その結果、動かした歴史の錨が、戻すためにアプリが分割した歴史の錨と同じ内容になる（問 2
   * の段 Q2-12a。記録は変わらず、同じ内容の歴史の錨が 1 本増えるだけ。原則 1「アプリは歴史の錨を増やさない」）。`at`
   * は動かした先の年。
   */
  | { readonly code: 'startChangesNothing'; readonly at: TimePoint }
  /**
   * 存続期間の編集で、上位領域（`parentId`）が、その年に末端地物（1 枚の面）であるにもかかわらず下位領域から
   * 参照されることになり、その年の上位領域を集約地物 ＋ 直轄領に変換できない（問 2 の段 Q2-12a。
   * `affiliation/leaf-parent-settle.ts`）。形が求められないときと、上位領域を参照するのが直轄領だけのときが該当する。
   * `at` は変換できない最初の年、`parentName` はその年の上位領域の表示名。
   */
  | {
      readonly code: 'parentLeafWithChildren';
      readonly at: TimePoint;
      readonly parentId: FeatureId;
      readonly parentName: string;
    };

/** Outcome of a mutating operation: a new series, or a rejection reason. */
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
 * Returns an `invalidTime` rejection if `time` is not valid for the calendar,
 * otherwise `undefined`. This is the SINGLE guard the calendar-aware edit
 * operations call on every caller-supplied TimePoint before it ever reaches
 * `normalize` / `compare`. It routes through the same domain `validate` the
 * persistence boundary uses (単一真実源), so an in-memory UI edit cannot feed an
 * out-of-range TimePoint (e.g. month 13) that would silently alias onto a real
 * date and collide with a genuine anchor during dedup.
 */
function rejectIfInvalidTime(
  time: AnchorEnd,
  calendar: Calendar,
): SeriesResult | undefined {
  const result = validateTimePoint(time, calendar);
  return result.ok ? undefined : reject({ code: 'invalidTime', error: result.error });
}

// --- Validation (single source of truth; §5.4) ------------------------------

/** Identifies which invariant a violation pertains to. */
export type InvariantId = 'INV-1' | 'INV-2' | 'INV-3' | 'INV-5' | 'INV-6';

/** A single invariant violation, with the offending anchor id(s) when known. */
export interface InvariantViolation {
  readonly invariant: InvariantId;
  readonly anchorIds: readonly AnchorId[];
}

/** Result of validating a series against INV-1〜INV-5. */
export type ValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly violations: readonly InvariantViolation[] };

/**
 * Validates a series against all invariants (§4.4). This is the SINGLE place
 * the invariants are decided; every operation funnels its output through here
 * (§5.4). INV-4 (gaps allowed) is not a violation and so has no check.
 */
export function validateSeries(series: AnchorSeries, calendar: Calendar): ValidationResult {
  const violations: InvariantViolation[] = [];
  const entries = series.entries;

  // INV-5 non-empty.
  if (entries.length === 0) {
    violations.push({ invariant: 'INV-5', anchorIds: [] });
    return { ok: false, violations };
  }

  // INV-6 unique ids: the AnchorId is the routing key for every by-id edit
  // (changeStart / setEnd / deleteAnchor all locate the target via the FIRST
  // entry matching the id; see indexOfAnchor). Two entries sharing an id would
  // make every such edit silently act on the earlier occurrence regardless of
  // which one the caller meant, and the later one would be unreachable by id.
  // Validate uniqueness here (the single source of truth) rather than relying on
  // the start-time check (INV-1): distinct-start duplicates pass INV-1 yet still
  // misroute. The earliest entry of each duplicated id is the canonical one; the
  // violation names the duplicated id so the caller can locate every collision.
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

    // INV-3 positive span (end strictly after start).
    if (entry.end !== null && compare(entry.start, entry.end, calendar) >= 0) {
      violations.push({ invariant: 'INV-3', anchorIds: [entry.anchor.id] });
    }

    const next = entries[i + 1];
    if (next !== undefined) {
      // INV-1 strictly ascending starts (no duplicate / out-of-order starts).
      if (compare(entry.start, next.start, calendar) >= 0) {
        violations.push({
          invariant: 'INV-1',
          anchorIds: [entry.anchor.id, next.anchor.id],
        });
      }
      // INV-2 no overlap: this end (if any) must be <= next start.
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

// --- Normalization (§5.6 / §6: the entry point for invariant recovery) ------

/**
 * Sorts entries by start time and shortens any entry whose end overruns the
 * next entry's start, restoring INV-1〜INV-3 while preserving gaps (INV-4).
 * Entries sharing an AnchorId are collapsed first by keeping the LAST one given
 * (INV-6: an id is the routing key for by-id edits and must be unique), then
 * entries with equal start times are collapsed by keeping the LAST one given
 * (deterministic, §9.... determinism), so the result has strictly ascending
 * starts and unique ids. An entry that carries a degenerate bounded interval
 * (its own end is
 * not strictly after its start, INV-3) is DROPPED entirely rather than silently
 * reopened to null: reopening would resurrect a feature meant to stop existing
 * as one that exists forever, contradicting the guarded edit paths (changeStart
 * / setEnd) and FR-56. The result is non-empty unless the input was empty: if
 * every input entry is degenerate (a fully corrupt history reachable only from
 * persistence repair, never from this unit's operations), the earliest entry is
 * kept as open-ended as the least-bad INV-5 fallback.
 *
 * This is deterministic: identical input always yields identical output.
 */
export function normalizeSeries(
  entries: readonly AnchorEntry[],
  calendar: Calendar,
): AnchorSeries {
  // Collapse duplicate AnchorIds (INV-6) FIRST, keeping the LAST entry for each
  // id (consistent with the keep-last duplicate-start collapse below, and with
  // the guarded edit paths that append the explicitly-edited entry last so it
  // wins). An id is the routing key for every by-id edit; two entries sharing it
  // make those edits misroute, so a series carrying duplicates (only reachable
  // from corrupt / hand-edited persistence — this unit's operations never mint a
  // duplicate) must be repaired here before validation, not just flagged. Done
  // before the sort so the surviving entry keeps its own start for the dedup and
  // overrun passes. This preserves input order among distinct ids (Map iteration
  // order), so the subsequent stable sort is deterministic.
  const byId = new Map<AnchorId, AnchorEntry>();
  for (const entry of entries) {
    byId.set(entry.anchor.id, entry);
  }
  const unique = [...byId.values()];

  // Stable sort by start time. Array.prototype.sort is stable in modern V8.
  const sorted = [...unique].sort((a, b) => compare(a.start, b.start, calendar));

  // Collapse duplicate starts: keep the last entry for each distinct start.
  const deduped: AnchorEntry[] = [];
  for (const entry of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev !== undefined && compare(prev.start, entry.start, calendar) === 0) {
      deduped[deduped.length - 1] = entry;
    } else {
      deduped.push(entry);
    }
  }

  // Drop entries that carry their OWN degenerate bounded interval (end <= start,
  // INV-3) BEFORE shortening. Do NOT silently clear such an end to null — that
  // would resurrect a feature meant to stop existing as one that exists forever,
  // contradicting the guarded edit paths (changeStart's `startNotBeforeEnd`,
  // setEnd's `endNotAfterStart`, INV-3 / FR-56). The entry has no valid
  // existence (§5.6: "fully covered" → removed). Dropping first matters: a
  // dropped entry must not act as the "next start" that shortens its
  // predecessor, or the predecessor's span would be cut for an anchor that no
  // longer exists.
  const valid = deduped.filter(
    (entry) => entry.end === null || compare(entry.start, entry.end, calendar) < 0,
  );

  // Shorten overruns so each end <= next (surviving) start (INV-2, §5.6 "短縮").
  // The starts are strictly ascending, so a shortened end is strictly after this
  // entry's start and INV-3 holds.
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

  // INV-5: a series may never be empty. If the only entries on input were all
  // degenerate (a fully corrupt history — not producible by this unit's guarded
  // operations, but reachable from persistence repair), recovery must still
  // yield a non-empty series. As the least-bad fallback, keep the earliest such
  // entry as open-ended: there is no valid bounded interpretation of any entry,
  // and an empty series is forbidden. A mixed input (some valid entries) never
  // reaches this branch because the valid entries survive the drop above.
  if (result.length === 0 && deduped.length > 0) {
    const first = deduped[0]!;
    result.push(first.end === null ? first : withEntryEnd(first, null));
  }

  return { entries: result };
}

// --- Lookup helpers ---------------------------------------------------------

function indexOfAnchor(series: AnchorSeries, id: AnchorId): number {
  return series.entries.findIndex((e) => e.anchor.id === id);
}

/**
 * 錨 `i` が実際に効く終わり（自分の書かれた終わりか、次の錨の始まりの早いほう。同じ時刻なら自分の終わり）。
 * どちらも無ければ null（ずっと先まで）。`i` が範囲の外でも null。下位領域も終わる印は付けない（{@link AnchorEnd}）。
 *
 * 記録の断面を区間で数える所は、どこもこの 1 本を使う（写しを作らない。開発ガイド §5.44）。次の錨の始まりより
 * 後ろに終わりが書かれた系列（INV-2 の破れ。開いたあと正規化を通していない系列）でも、次の錨の始まりで切る。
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

// --- 記録の続き（途切れ） ---------------------------------------------------
//
// **途切れの定義**（増分 7 の手直し 3 回目。相談役との合議の締め A）: 錨 i と i+1 の間に途切れがある
// ⇔ 錨 i が明示の終わり E を持ち、かつ i+1 の始まりが E より後。終わりの無い錨のあとに別の錨が
// 続くのは「途切れずに続いている」。帳簿のために割られた錨（B76 の終わりの引き継ぎなど）はこの定義で「続いている」側に入り、利用者がわざと作った「復活」は
// 途切れの後にしか作れない。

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

// --- §5.8 resolution: effective anchor at a time ----------------------------

// B59: short per-feature series stay on the simple scan. For long immutable
// entry arrays, remember only whether ALL normalized starts are safe integers
// in nondecreasing order under this exact immutable calendar. Weak keys do not
// retain old arrays reachable only through discarded undo frames. Never infer
// order from the AnchorSeries type: the persistence checker reads raw series.
// The proof is keyed by array identity, so a long array is frozen when first
// read here: `entries` is already `readonly` in the type, and freezing makes
// an in-place rewrite (which would silently stale the proof) throw instead
// of returning an old answer.
const ORDER_PROOF_MIN_ENTRIES = 128;
const startOrders = new WeakMap<readonly AnchorEntry[], WeakMap<Calendar, boolean>>();
interface StartOrderProof { ordered: boolean }

/** 覚えを付ける長い配列を凍らせ、`proofs` に答えを書く（凍らせる理由は上の B59 の注記）。 */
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

// B490: 長い系列が「正規化しても何も変わらない」と確認できたかどうかの記録（始まりが安全な整数で真に昇順・id が
// 一意・自分の終わりが始まりより後で次の始まりを越えない）。`startOrders` より強い条件で、同じ始まりが並ぶ系列は
// 含まれない。後の年ごとに 1 本ずつ書き込む処理（重なりの解決）で、書き込むたびにすべての錨を並べ直すのを
// 避けるために使う。保持するのは真偽値だけ。
const normalProofs = new WeakMap<readonly AnchorEntry[], WeakMap<Calendar, boolean>>();

/** {@link normalizeSeries} を通しても何も変わらないか。短い系列の判定はその場限り。 */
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

/** 始まりが `t` 以前で最も新しい錨の番号（無ければ -1）。始まりが昇順と分かっている並びだけに使う。 */
function lastStartAtOrBefore(
  startAt: (index: number) => Normalized,
  length: number,
  t: Normalized,
): number {
  // Upper bound: first start strictly later than t. The immediately previous
  // entry is therefore the greatest start <= t and the last of any ties.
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
 * Resolves the anchor effective at `time` (§5.8). The result is the entry with
 * the greatest start <= time; if that entry has an end and time >= end, the
 * feature is in a temporal enclave / past its end -> `absent`. Times before the
 * first start are `absent` (existence has not begun). Boundary rules: start is
 * inclusive (effective AT the start), end is exclusive (absent AT the end).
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
  // The first read still needs the raw scan, and can prove order during that
  // same pass without allocating a normalized array for every historical state.
  const proof = known === undefined ? { ordered: true } : undefined;
  const result = effectiveEntry(entries, undefined, t, calendar, known === true, proof);
  if (proof !== undefined) remember(startOrders, entries, calendar, proof.ordered);
  return result;
}

/**
 * `time` より後に始まる最初の錨の番号（無ければ錨の数）。正規化しても変わらないと確認できた長い系列の場合だけ値を
 * 返し、短い系列や並びが壊れた系列では undefined を返す（呼び出し側ですべての錨を確認する）。
 */
export function positionAfter({ entries }: AnchorSeries, time: TimePoint, calendar: Calendar): number | undefined {
  if (entries.length < ORDER_PROOF_MIN_ENTRIES || !isProvenNormal(entries, calendar)) return undefined;
  return lastStartAtOrBefore((i) => normalize(entries[i]!.start, calendar), entries.length, normalize(time, calendar)) + 1;
}

/**
 * 同じ系列を何度も引く呼び手のための {@link resolveAt}（B177）。錨の始まりを **1 度だけ**正規化して
 * 持ち、引くたびの答えは resolveAt と同じ 1 か所（`effectiveEntry`）で出す。引く時刻は正規化した値で
 * 渡す（同じ時刻で多くの系列を引く呼び手が、時刻の正規化も 1 度で済ませられるように）。
 *
 * 削除の束（`deletion/bundle.ts`）は、相異なる始まりの時刻ごとに全部の系列を引く。resolveAt を
 * そのまま呼ぶと、引くたびに系列の全部の錨の始まりを正規化し直していた。
 */
export function createSeriesResolver(
  series: AnchorSeries,
  calendar: Calendar,
): (time: Normalized) => Resolution {
  const entries = series.entries;
  const starts = entries.map((e) => normalize(e.start, calendar));
  const ordered = entries.length >= ORDER_PROOF_MIN_ENTRIES && orderedStarts(starts);
  // Same guard as resolveAt: the captured starts would stale if the array were rewritten in place.
  if (entries.length >= ORDER_PROOF_MIN_ENTRIES && !Object.isFrozen(entries)) Object.freeze(entries);
  return (time) => effectiveEntry(entries, starts, time, calendar, ordered);
}

/**
 * {@link resolveAt} の規則の 1 か所。`starts` は `entries` と同じ並びの正規化した始まり
 * （無ければその場で正規化する）。
 */
function effectiveEntry(
  entries: readonly AnchorEntry[],
  starts: readonly Normalized[] | undefined,
  t: Normalized,
  calendar: Calendar,
  ordered = false,
  proof?: StartOrderProof,
): Resolution {
  // The greatest start <= time wins, with the last occurrence winning a tie.
  // The last of a tie wins so this agrees with normalizeSeries, which folds
  // equal starts by keeping the last entry (bughunt2): the anchor seen at a
  // year must be the one repair would keep.
  // A valid (INV-1) series is sorted, but deserializeHistory restores the
  // file's original order and consistency.checkTimeSlice reads it BEFORE any
  // normalization. Binary search is safe only after a complete order proof,
  // not on raw starts such as [100,0,200]. Non-safe normalized times also use
  // the original comparator-driven scan (NaN, for instance, compares as a tie).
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
  // Keep the winning entry's exclusive end check common to both paths, with
  // no fallback to an earlier overlapping anchor when the winner has expired.
  if (idx < 0) return ABSENT;
  const candidate = entries[idx]!;
  if (candidate.end !== null && compareNormalized(t, normalize(candidate.end, calendar)) >= 0) {
    return ABSENT;
  }
  return { kind: 'present', entry: candidate };
}

// --- §5.7 past-edit application ---------------------------------------------

/**
 * Applies a past edit at the editing base time (§5.7, FR-55/FR-57). If an entry
 * already starts exactly at `baseTime`, its full-state snapshot is REPLACED and
 * the count does not change. Otherwise a NEW anchor (built by `makeAnchor`) is
 * inserted with `baseTime` as its start; its effective interval is naturally
 * bounded by the next future anchor's start, so the future anchor's content is
 * never auto-rewritten (FR-55).
 *
 * `makeAnchor` is the caller's factory for the new anchor's snapshot; for the
 * insert case it is given the entry effective at `baseTime` (`Resolution`) so
 * the new anchor can inherit it (§5.7 step 3) — in a temporal enclave that is
 * `absent`, and the caller supplies a fresh full state.
 *
 * The new entry **inherits the END of the entry effective at `baseTime`**
 * (増分 7 の手直し 2 回目 / `docs/実装済み.md` の B76). Before, it inherited NO end, which is
 * only right when the effective entry is bounded by the next anchor's start: when the
 * effective entry carries its OWN end (the feature stops existing at e.g. 1500), the
 * inserted entry (e.g. at 1300) ran open-ended, so normalization cut the old entry at
 * 1300 and the feature silently existed FOREVER after 1500 — a past rename or Ctrl+K
 * resurrected an ended feature (所有者の原則: 削除以外でデータが勝手に変わらない).
 * Copying the end keeps the existence interval exactly as it was; the older entry is
 * shortened to `baseTime` by normalization as before. In a temporal enclave (`absent`)
 * the caller supplies a fresh state and the entry stays open within its slot, as before.
 * Because the only structural change is at `baseTime`, this never alters any future
 * entry's start or snapshot.
 *
 * `baseTime` MUST be a TimePoint valid for the calendar. Unlike the guarded
 * `SeriesResult`-returning operations (changeStart / setEnd), this returns a
 * series directly and cannot surface a rejection reason, so an invalid base time
 * throws a `RangeError` rather than being normalized: an out-of-range month
 * aliases onto a real date (e.g. 2024-13 → 2025-01) and would collide with a
 * genuine anchor under the dedup, silently dropping one. All in-tree callers
 * pass a resolved/validated time, so this is a defensive boundary assertion.
 */
export function applyPastEdit(
  series: AnchorSeries,
  baseTime: TimePoint,
  makeAnchor: (effective: Resolution) => Anchor,
  calendar: Calendar,
): AnchorSeries {
  const timeCheck = validateTimePoint(baseTime, calendar);
  if (!timeCheck.ok) {
    throw new RangeError(`applyPastEdit: invalid baseTime (${timeCheck.error})`);
  }

  if (isProvenNormal(series.entries, calendar)) return editNormalSeries(series.entries, baseTime, makeAnchor, calendar);

  // 同じ年に始まる錨が 2 つある壊れた系列（INV-1 違反。開くときの検査で「時間の矛盾」として扱う）では、**後ろの**錨を
  // 書き換える。その年に表示されている錨（resolveAt の `effectiveEntry`）と、修復で残る錨（normalizeSeries の
  // keep-last）がどちらも後ろの錨のため、前の錨を元にすると見えていない形を書き換えてしまい、その年の地物が前の錨に
  // 無ければ呼び出し側で例外が発生する。
  let existingIndex = -1;
  series.entries.forEach((e, i) => {
    if (compare(e.start, baseTime, calendar) === 0) existingIndex = i;
  });

  if (existingIndex >= 0) {
    // Update in place: replace the snapshot, keep start/end and ordering.
    const target = series.entries[existingIndex]!;
    const replacement = makeAnchor({ kind: 'present', entry: target });
    const updated = withEntrySnapshot(target, replacement.snapshot);
    // Place the explicitly-edited entry LAST so the duplicate-id dedup in
    // normalizeSeries (keep-last) lets it win, matching changeStart / setEnd. On
    // a duplicate-AnchorId series (reachable only from corrupt / hand-
    // edited persistence, INV-6) the in-place `map` form would keep the edited
    // entry at the FIRST occurrence and the keep-last dedup would drop it,
    // silently retaining the UNEDITED later occurrence (bughunt2).
    const others = series.entries.filter((_, i) => i !== existingIndex);
    return normalizeSeries([...others, updated], calendar);
  }

  // Insert a new anchor; inherit the state effective at baseTime.
  const effective = resolveAt(series, baseTime, calendar);
  const anchor = makeAnchor(effective);
  // INV-6 を挿入の時点で守る。呼び出し側の id は「地物 × 開始時刻」から決定的に
  // 導かれる（anchor-id.ts の deriveAnchorId）ので、**存続期間の編集で開始を
  // 動かした錨**が、その錨がもともと居た年の id を持ったまま系列に残る。そこへ
  // 同じ年で新しい錨を作ると id が衝突し、normalizeSeries の keep-last が
  // **動かしたほうの錨を黙って消す**（反証 F4）。ここで決定的に採番し直せば、
  // 取り消し／やり直しの再生でも同じ id になる（教訓 5.20）。
  const anchorWithUniqueId = withUniqueAnchorId(series.entries, anchor);
  // 効いている錨の終わりを引き継ぐ（上の注記。B76）。終わりの無い錨なら null のまま
  // （次の錨の始まりで自然に区切られる）。
  const inheritedEnd = effective.kind === 'present' ? effective.entry.end : null;
  const inserted = createAnchorEntry(anchorWithUniqueId, baseTime, inheritedEnd);
  return normalizeSeries([...series.entries, inserted], calendar);
}

/**
 * {@link applyPastEdit} のうち、正規化しても変わらないと分かっている系列向けの更新処理。変わるのは `baseTime`
 * の錨 1 本（と、挿入したときに終わりが切り詰められる 1 つ前の錨）だけなので、並べ直さずに配列のコピーへ書き
 * 込む。戻り値は、書き込んだ後に {@link normalizeSeries} を通したものと同じであり、書き込み後の系列も
 * 正規化しても変わらない。
 */
function editNormalSeries(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  makeAnchor: (effective: Resolution) => Anchor,
  calendar: Calendar,
): AnchorSeries {
  const t = normalize(baseTime, calendar);
  const index = lastStartAtOrBefore((i) => normalize(entries[i]!.start, calendar), entries.length, t);
  const older = entries[index];
  const next = [...entries];
  if (older !== undefined && compare(older.start, baseTime, calendar) === 0) {
    next[index] = withEntrySnapshot(older, makeAnchor({ kind: 'present', entry: older }).snapshot);
  } else {
    const olderEnds = older === undefined ? null : older.end;
    const present = older !== undefined && (olderEnds === null || compare(baseTime, olderEnds, calendar) < 0);
    const anchor = withUniqueAnchorId(entries, makeAnchor(present ? { kind: 'present', entry: older } : ABSENT));
    // 効いている錨の終わりを引き継ぎ、その錨は書き込む年で終了させる（終わりの無い錨には終わりを書き
    // 込まない）。
    next.splice(index + 1, 0, createAnchorEntry(anchor, baseTime, present ? olderEnds : null));
    if (present && olderEnds !== null) next[index] = withEntryEnd(older, baseTime);
    // 印のある終わりちょうどに錨ができたら、そこはもう地物の終わりではない（{@link normalizeSeries} と同じ）。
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
 * 系列の中で一意な錨 ID を持つ {@link Anchor} を返す（INV-6）。既存の id と衝突する
 * ときだけ `#2`, `#3` … を足す。**決定的**（入力の系列が同じなら結果も同じ）なので、
 * redo は同じ id を再生する（教訓 5.20）。衝突しなければ入力をそのまま返す。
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

// --- §5.6 start-time change --------------------------------------------------

/**
 * 歴史の錨 `id` の開始を `newStart` へ動かす（§5.6）。動かせるのは、1 つ古い錨の開始より新しく、1 つ新しい錨の開始より
 * 古い所だけで、同じ時点も断る（`startCrossesAnchor`）。だから錨の順・数・ほかの錨の開始は変わらない。
 *   - 1 つ古い錨から途切れずに続いていたなら、その錨が新しい開始まで続く（空いた所も埋める）。錨を消すとき（
 *     {@link withoutEntry}）と同じく動かす錨の終わりを渡し、正規化が新しい開始で切る。
 *   - 時間的飛び地の後の錨を、1 つ古い錨の終わりより古い所へ動かすと、1 つ古い錨は新しい開始で終わり、つながる。
 *   - 自分の終わり以降へは動かせない（`startNotBeforeEnd`。INV-3・FR-56）。1 つ新しい錨へ続いているなら、その錨の開始で
 *     先に断るので、ここで断るのは、自分の終わりが続いている記録の全体の終わりでもあるときだけ。
 *
 * 終わりの書かれていなかった錨には終わりを書き込まない（原則 1。次の錨の始まりまで効くので、書かなくても同じ）。
 */
export function changeStart(
  series: AnchorSeries,
  id: AnchorId,
  newStart: TimePoint,
  calendar: Calendar,
): SeriesResult {
  // Reject an out-of-range start before it can be normalized (an invalid month
  // aliases onto a real date and would collide with a genuine anchor on dedup).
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
  return ok(normalizeSeries([...others, withEntryStart(target, newStart)], calendar));
}

// --- §4.5 / §5.6 end-time set / change / clear ------------------------------

/**
 * Sets, changes, or clears (`null`) the end time of the target anchor (§4.5).
 * Constraints (rejected with a testable reason rather than silently clamped):
 *   - end must be strictly after the entry's own start (INV-3).
 *   - end must NOT pass into the next future anchor: it must not be after
 *     that anchor's start (an end EQUAL to the next start is allowed: the spans
 *     abut, [start,end) leaves no overlap). §4.5 offers two resolutions for an overrun
 *     ("自動再編で解消するか、超過を拒否する") — for an EXPLICIT setEnd we choose
 *     REJECT, because the alternative (auto-reorg) would clamp the requested end
 *     down to the next start and report ok:true with a DIFFERENT stored value
 *     than the caller asked for (silent data loss / a lie). Previously the guard
 *     only rejected `newEnd > nextFuture.end`, so a `newEnd` landing inside the
 *     next anchor's [start,end) span passed the guard and was then silently
 *     clamped to the next start by normalization (bughunt2). The auto-reorg
 *     "短縮" still applies as a SIDE EFFECT of a structural move (changeStart),
 *     where no single requested end value is being misreported.
 * Clearing the end (open-ended) is always allowed.
 *
 * 終わりの年を動かしても、下位領域も一緒に終わる印は付いたまま。付け外しは {@link setEndWithChildren}。
 */
export function setEnd(
  series: AnchorSeries,
  id: AnchorId,
  newEnd: AnchorEnd | null,
  calendar: Calendar,
): SeriesResult {
  // Reject an out-of-range end before it can be normalized (clearing the end via
  // `null` is always valid and skips this guard).
  if (newEnd !== null) {
    const invalid = rejectIfInvalidTime(newEnd, calendar);
    if (invalid !== undefined) return invalid;
  }

  const index = indexOfAnchor(series, id);
  if (index < 0) return reject({ code: 'anchorNotFound', id });

  const target = series.entries[index]!;

  if (newEnd !== null) {
    // INV-3: end strictly after this entry's start.
    if (compare(target.start, newEnd, calendar) >= 0) {
      return reject({ code: 'endNotAfterStart' });
    }
    // Must not reach into the next future anchor (§4.5). The "next future
    // anchor" is the entry with the smallest start strictly greater than this
    // entry's start. Reject when `newEnd` is AFTER that anchor's START (not only
    // when it passes its end): a `newEnd` inside the next anchor's [start,end)
    // span would otherwise pass this guard and then be silently clamped down to
    // `nextFuture.start` by normalizeSeries, so the caller would be told ok:true
    // with a stored end different from the one requested (bughunt2 silent data
    // loss). An end at or before `nextFuture.start` stays valid (equal abuts).
    const nextFuture = findNextFuture(series, target, calendar);
    if (
      nextFuture !== undefined &&
      compare(newEnd, nextFuture.start, calendar) > 0
    ) {
      return reject({ code: 'endBeyondNextEnd' });
    }
  }

  const updated = withEntryEnd(target, newEnd === null ? null : endMarked(newEnd, endsWithChildren(newEnd) || endsWithChildren(target.end)));
  // Build the new array with all other entries first and the explicitly-edited
  // entry LAST, so the duplicate-id dedup in normalizeSeries (keep-last) lets the
  // edited entry win. A duplicate-AnchorId series is only reachable from corrupt /
  // hand-edited persistence (INV-6), but on such a series the in-place
  // `map` form would keep the edited entry at the FIRST occurrence's position and
  // the keep-last dedup would then drop it, silently retaining the UNEDITED later
  // occurrence. Appending last mirrors changeStart and keeps the two guarded edit
  // paths consistent (bughunt2).
  const others = series.entries.filter((_, i) => i !== index);
  const next = normalizeSeries([...others, updated], calendar);
  if (next.entries.length === 0) return reject({ code: 'wouldBeEmpty' });
  return ok(next);
}

/**
 * 系列の `at` ちょうどに書かれた終わりに、下位領域も一緒に終わる印を付ける・外す（B730）。そこに終わりが無い、または
 * 途切れずに次の錨へ続くなら、同じ系列を返す（印は、地物が居なくなる終わりにだけ付く）。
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

/** 1 つ古い錨 `older` から `entry` まで、途切れずに続いているか（途切れの定義は {@link hasGapAfter} の節）。 */
function continuesTo(older: AnchorEntry, entry: AnchorEntry, calendar: Calendar): boolean {
  return older.end === null || compare(older.end, entry.start, calendar) >= 0;
}

/** The entry with the smallest start strictly greater than `entry`'s start. */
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

// --- §5.6 delete (with the 0-entry guard) -----------------------------------

/**
 * Removes the target anchor (§5.6). Rejected if it is the last remaining anchor
 * (INV-5: a series may never become empty — that is a different concept than
 * deleting the feature itself, §9.1). Deleting one of several anchors leaves the
 * rest re-validated by normalization (gaps that open up are allowed, INV-4).
 */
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
 * 錨 `index` を外した並び。**外した錨の終わりは、途切れずに続いていた 1 つ前の錨が引き継ぐ**（B175。所有者の裁定
 * 2026-11-08）。外した錨が覆っていた年は 1 つ前の状態に戻り、地物がいつ終わるかは変わらない。1 つ前の錨が先に
 * 終わっている（隙間がある）なら、その終わりはそのままになり、外した錨の区間は存在しなくなる。正規化はしない。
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
