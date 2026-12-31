// 頂点の付け替えの記録（書き置き）。「この年に頂点 `from` を `to` へ付け替えた」ことを残す。
//
// より新しい年に吸着先がまた吸着し直されたとき、より古い年に吸着した地物も一緒に付いて行く。
// 地物を後から足しても同じ結果にするには、この記録が要る（追うのは
// `editing/vertex-track-follow.ts` の `vertexTracksAfter`）。歴史の錨の形から吸着を推し量る方法は
// 採らない。描き直しや頂点の削除からも同じ形ができ、操作の順で結果が変わる。
//
// 主に次の確定で残す。
//
// - 別の頂点への吸着と、競合の解決などで同じ座標の角を 1 つにする付け替え（`applyWeldSnap`）。
// - 頂点の移動や合体（結合）で、同じ角の id を替えたとき（`editing/rename-marks.ts`）。残さないと、
//   より古い年にその角へ吸着した地物が、より新しい年の動きに付いて行けない。
//
// 置き場はプロジェクトの `snapMarks`。付け替えはその年の全部の記録に及ぶ。歴史の錨は多くの確定が
// 中身から組み直すので、そこに置くと知らないうちに失われる。
//
// 指す頂点が無くなっても、編集の間は消さない。消すと、地物の存続期間を延ばしてその頂点を
// また参照するようになったときに、操作の順で結果が変わる。採番は書き置きの id も避ける（`collectRawIds`）。
// 使わない書き置きは、保存するファイルからだけ落とす（`persistence/prune-snap-marks.ts`）。

import type { Calendar } from './time/calendar';
import { compare as compareTime, compareNormalized, normalize, type Normalized } from './time/normalized';
import type { TimePoint } from './time/time-point';
import { stringTupleKey, type VertexId } from './ids';
import type { RenamedSpan } from './editing/shape-neutral-vertex';

/** `at` の年に、頂点 `from` が頂点 `to` へ付け替わった。 */
export interface SnapMark {
  readonly at: TimePoint;
  readonly from: VertexId;
  readonly to: VertexId;
  /**
   * 付け替えの種類。
   *
   * - 省略: 別の頂点への吸着。
   * - `null`: 同じ角の id の変更。どの地物の角にも当てる。
   * - 年: 分割・穴あけをした年より新しい年に、元の地物の側の角だけが元の id へ戻る（{@link renameInSnapMarks}）。
   *   当てる角は {@link snapMarkApplies} が決める。
   */
  readonly trackedBefore?: TimePoint | null;
  /**
   * 吸着した角が、この年に吸着の前の頂点へ戻る記録。`from` は吸着先、`to` は戻る先で、`to` から
   * 離れた角にだけ当てる（{@link snapMarkApplies}）。もともと `from` を参照する地物と、`from` へ直接
   * 吸着した地物は、そのまま残る。別の頂点へ移る記録なので、`trackedBefore` は付けない。
   */
  readonly undoesSnap?: true;
}

/** 年ごとの id の組を答える。同じ組なら同じ集合の値を返す。 */
export type VertexNamesAt = (when: TimePoint) => ReadonlySet<VertexId>;

/**
 * `at` の年に `ids` で参照される角が、ほかの年に持つ id（`ids` も含む）を答える関数を返す。
 * 辺の両端を id で探して、ほかの年の歴史の錨へ頂点を入れるときに使う。その歴史の錨の始まる年の
 * id で探す。
 *
 * - `at` より新しい書き置きは `from` → `to` に、その年から足す。`at` の年とそれより古い書き置きは
 *   `to` → `from` に、その年より古い年にだけ足す。
 * - 向きと年を見ないと、別の角を同じ角と読む。2000 年の合体が同じ点の 2 つの角 b・c を 1 つにすると、
 *   書き置きは「2000 年に c → b」になる。b と c が同じ角なのは 2000 年からで、1000 年には別の角である。
 * - 別の頂点への吸着（`trackedBefore` が無いもの）は、同じ角ではないので数えない。
 * - 元の地物の側の角だけが元の id へ戻る書き置き（`trackedBefore` が年のもの）は、どちらの側の角かを
 *   調べずにたどる。`at` の年の切り口は両側が同じ id で共有するので、id だけでは決められない。
 *   たどらないと、切り口に足した頂点が、元の地物のより新しい年の歴史の錨に入らない。入れてよい
 *   歴史の錨かは、呼ぶ側が辺の位置で決める。
 *
 * `marks` は年の昇順で渡す（{@link appendSnapMarks} がこの順に保つ）。
 */
export function vertexNamesOver(
  marks: readonly SnapMark[] | undefined,
  ids: ReadonlySet<VertexId>,
  at: TimePoint,
  calendar: Calendar,
): VertexNamesAt {
  // id の組が変わる年と、その組。`later` は変わった後の組、`earlier` は変わる前の組で、どちらも
  // `at` に近い順に並ぶ。
  type Step = { readonly year: TimePoint; readonly names: ReadonlySet<VertexId> };
  const later: Step[] = [];
  const earlier: Step[] = [];
  const list = marks ?? [];
  let names = ids;
  for (const mark of list) {
    if (mark.trackedBefore === undefined || !names.has(mark.from) || names.has(mark.to)) continue;
    if (compareTime(mark.at, at, calendar) <= 0) continue;
    names = new Set([...names, mark.to]);
    later.push({ year: mark.at, names });
  }
  names = ids;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const mark = list[i]!;
    if (mark.trackedBefore === undefined || !names.has(mark.to) || names.has(mark.from)) continue;
    if (compareTime(mark.at, at, calendar) > 0) continue;
    names = new Set([...names, mark.from]);
    earlier.push({ year: mark.at, names });
  }
  if (later.length === 0 && earlier.length === 0) return () => ids;
  return (when) =>
    later.filter((step) => compareTime(step.year, when, calendar) <= 0).at(-1)?.names ??
    earlier.filter((step) => compareTime(when, step.year, calendar) < 0).at(-1)?.names ??
    ids;
}

export function sameSnapMark(a: SnapMark, b: SnapMark, calendar: Calendar): boolean {
  if (a.from !== b.from || a.to !== b.to || a.undoesSnap !== b.undoesSnap || compareTime(a.at, b.at, calendar) !== 0) return false;
  if (!a.trackedBefore || !b.trackedBefore) return a.trackedBefore === b.trackedBefore;
  return compareTime(a.trackedBefore, b.trackedBefore, calendar) === 0;
}

/** 追っている頂点 1 つの、id の来歴。 */
export interface TrackedName {
  /**
   * 今の頂点へ吸着した年。まだ吸着し直されていなければ、追い始めた年。同じ角の id が変わるだけの
   * 書き置きでは変わらない。
   */
  readonly since: TimePoint;
  /** 最後に吸着した角が、今の id になる前に持っていた id。 */
  readonly former: ReadonlySet<VertexId>;
  /**
   * 追い始めてから持っていた id の全部。吸着で離れた角の id も入る。`former` と分けるのは、離れた角の
   * id の変更まで追わないようにするためである。
   */
  readonly passed: ReadonlySet<VertexId>;
}

/**
 * 今 `mark.from` を持つ、追っている頂点に、その書き置きを当てるか。
 *
 * - 吸着の前の頂点へ戻る書き置き（{@link SnapMark.undoesSnap}）は、その頂点から離れて来た角に
 *   だけ当てる。
 * - `trackedBefore` が年の書き置きは、その年より古くから今の頂点だった角と、最後に吸着してから
 *   `mark.to` を持っていたことのある角に当てる。どちらも元の地物の側の角である。追い始めた年では決めない。
 *   分けた年より新しい年に吸着した角は、より古い年から追っていても、今の id のまま残る。
 * - ほかの書き置きは、いつも当てる。
 */
export function snapMarkApplies(mark: SnapMark, name: TrackedName, calendar: Calendar): boolean {
  if (mark.undoesSnap) return name.passed.has(mark.to);
  if (!mark.trackedBefore) return true;
  return name.former.has(mark.to) || compareTime(name.since, mark.trackedBefore, calendar) < 0;
}

export function nameAfterMark(mark: SnapMark, name: TrackedName): TrackedName {
  // 別の角へ移ったら、元の角の id は `former` から外す。
  const passed = new Set([...name.passed, mark.from]);
  if (mark.trackedBefore === undefined) return { since: mark.at, former: new Set(), passed };
  return { since: name.since, former: new Set([...name.former, mark.from]), passed };
}

/**
 * より古い年に別の角へ吸着し直して `mark.from` を離れた頂点にも、先に確定してあった、より新しい年の
 * 吸着 `mark` を当てるか。
 *
 * 例: 角 x を 2800 年に o へ吸着した後で、2500 年の x を e へ吸着すると、x の地物は 2500 年から e、
 * 2800 年から o を参照する。x に吸着した地物も同じように追う。
 *
 * `citedJustBefore` は、その年のすぐ手前まで `mark.from` を参照する記録があるかを答える。あれば、x は別の
 * 地物の角として残っているので当てない。
 */
export function followsOverwrittenSnap(mark: SnapMark, name: TrackedName, citedJustBefore: () => boolean): boolean {
  return mark.trackedBefore === undefined && !mark.undoesSnap && name.passed.has(mark.from) && !citedJustBefore();
}

/** 書き置きを 1 つ足す。並びと重複の扱いは {@link appendSnapMarks} と同じ。 */
export function appendSnapMark(
  marks: readonly SnapMark[] | undefined,
  mark: SnapMark,
  calendar: Calendar,
): readonly SnapMark[] {
  return appendSnapMarks(marks, [mark], calendar);
}

/**
 * 書き置きをまとめて足す。結果は年の昇順で、同じ年では既にあるものを先に置き、足すものは渡した順
 * （確定の順）に並べる。同じ年の d → e、e → f を、この順に読むためである。既にある書き置きと、足す
 * ものどうしの重複は足さない。`marks` は年の昇順で渡す。
 *
 * 付け替えが何千件もある確定では、{@link appendSnapMark} を繰り返さず、こちらを使う。1 件ずつ足すと、
 * 手間が件数の 2 乗になる。
 */
export function appendSnapMarks(
  marks: readonly SnapMark[] | undefined,
  additions: readonly SnapMark[],
  calendar: Calendar,
): readonly SnapMark[] {
  if (additions.length === 0) return marks ?? [];
  const list = marks ?? [];
  // 数千件の書き置きが同じ年の値を指すので、時刻の正規化は同じオブジェクトにつき 1 回にする。
  const times = new Map<TimePoint, Normalized>();
  const atOf = (at: TimePoint): Normalized => {
    const held = times.get(at);
    if (held !== undefined) return held;
    const value = normalize(at, calendar);
    times.set(at, value);
    return value;
  };
  const keyOf = (m: SnapMark): string =>
    stringTupleKey([
      atOf(m.at),
      m.from,
      m.to,
      m.undoesSnap ? 'b' : m.trackedBefore === undefined ? 'u' : m.trackedBefore === null ? 'n' : atOf(m.trackedBefore),
    ]);
  const seen = new Set(list.map(keyOf));
  const fresh: SnapMark[] = [];
  for (const mark of additions) {
    const key = keyOf(mark);
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(mark);
  }
  if (fresh.length === 0) return list;
  fresh.sort((a, b) => compareNormalized(atOf(a.at), atOf(b.at)));
  const out: SnapMark[] = [];
  let i = 0;
  for (const mark of fresh) {
    while (i < list.length && compareNormalized(atOf(list[i]!.at), atOf(mark.at)) <= 0) {
      out.push(list[i]!);
      i += 1;
    }
    out.push(mark);
  }
  // `push` の引数に展開すると、書き置きが約 12 万件を超えたときに引数の数の上限で落ちる。
  for (; i < list.length; i += 1) out.push(list[i]!);
  return out;
}

/**
 * 頂点 `pair.from` を、同じ座標の `pair.to` へ歴史の錨で付け替えた（`renameVertexAtSamePoint`）後の
 * 書き置きを返す。`spans` は、付け替える前に `from` を参照していた歴史の錨の期間と、付け替えたか。
 * `at` は確定の年。書き置きも、その年に使う id にそろえる。そろえないと、より古い年に吸着した地物を
 * 後から足したときに、その年に無い id を探して追えなくなる。
 *
 * 1. `from` へ吸着した書き置きは、その年に `from` が `to` に替わっていれば、`to` へ吸着したことにする。
 * 2. 参照する id が `from` から `to` へ変わる年に、`from` → `to`（`trackedBefore: null`）を足す。
 * 3. `toIsNew`（`to` は分割・穴あけで作り直した id）なら、確定の年から `to` を 2 つの側が参照する。
 *    元の地物の側の角は、より新しい年に動くと `from` へ戻り、新しくできた地物の角は動かない。
 *    どちらの側の角かを読めるように、次のようにする。
 *    - 確定の年か、より新しい年に `from` へ吸着した書き置きは 1 のように替えず、その後ろに `from` → `to` を足す。
 *      元の地物の側の角だったことが残る。
 *    - id が `to` から `from` へ戻る年と、`from` をほかの頂点へ吸着し直した書き置きの手前に、
 *      `trackedBefore` を確定の年にした `to` → `from` を足す。
 *
 *    `to` がほかの地物の頂点のとき（競合の解決の付け替え）は 3 を行わない。`to` へ吸着した地物は、
 *    その地物と一緒に残る。
 *
 * 変わらなければ、渡された列をそのまま返す。
 */
export function renameInSnapMarks(
  marks: readonly SnapMark[],
  pair: { readonly from: VertexId; readonly to: VertexId },
  spans: readonly RenamedSpan[],
  at: TimePoint,
  toIsNew: boolean,
  calendar: Calendar,
): readonly SnapMark[] {
  const renamedAt = (t: TimePoint): boolean =>
    spans.some(
      (s) =>
        s.renamed && compareTime(s.start, t, calendar) <= 0 && (s.end === null || compareTime(t, s.end, calendar) < 0),
    );
  const renamedJustBefore = (t: TimePoint): boolean =>
    spans.some(
      (s) =>
        s.renamed && compareTime(s.start, t, calendar) < 0 && (s.end === null || compareTime(t, s.end, calendar) <= 0),
    );
  const toNew = (year: TimePoint): SnapMark => ({ at: year, from: pair.from, to: pair.to, trackedBefore: null });
  const toOriginal = (year: TimePoint): SnapMark => ({ at: year, from: pair.to, to: pair.from, trackedBefore: at });

  let changed = false;
  let next: SnapMark[] = [];
  const put = (mark: SnapMark): void => {
    changed = true;
    if (mark.from !== mark.to && !next.some((m) => sameSnapMark(m, mark, calendar))) next.push(mark);
  };
  for (const mark of marks) {
    const order = compareTime(mark.at, at, calendar);
    if (toIsNew && mark.from === pair.from && order > 0 && renamedJustBefore(mark.at)) put(toOriginal(mark.at));
    if (mark.to !== pair.from || !renamedAt(mark.at)) next.push(mark);
    else if (!toIsNew || order < 0) put({ ...mark, to: pair.to });
    else {
      next.push(mark);
      // 同じ年に `from` への吸着が 2 つあれば、どちらからも読めるように、最後の吸着の後ろに置く。
      next = next.filter((m) => !sameSnapMark(m, toNew(mark.at), calendar));
      put(toNew(mark.at));
    }
  }
  let previous: boolean | undefined;
  for (const span of spans) {
    if (previous !== undefined && previous !== span.renamed) {
      if (span.renamed) {
        changed = true;
        next = [...appendSnapMark(next, toNew(span.start), calendar)];
      } else if (toIsNew) {
        changed = true;
        next = [...appendSnapMark(next, toOriginal(span.start), calendar)];
      }
    }
    previous = span.renamed;
  }
  return changed ? next : marks;
}
