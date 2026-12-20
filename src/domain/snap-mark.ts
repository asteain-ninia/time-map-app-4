// 吸着の書き置き（B213。所有者の答え 2026-11-22、案 A）。
//
// 利用者が頂点 `from` を頂点 `to` へ吸着して確定すると、その年に `from` を引いていた記録は全部 `to` を引くように
// 付け替わる。後の年に吸着先が吸着し直されたとき、前の年に吸着した地物も一緒に付け替え先を引く（2026-11-08 の
// 裁定）。後からその地物を足した場合も同じ記録にするには、「この年に `from` を `to` へ吸着した」ことを知る
// 必要がある。以前は記録の形（前の錨に居た頂点が消え、同じ隣に別の頂点が入った）から推し量っていたが、同じ形が
// 描き直しや頂点の削除からも生まれ、面地物を描いた順番で結果が変わった。そこで吸着の確定がこの書き置きを残し、
// 後追い（`editing/vertex-track-follow.ts` の `vertexTracksAfter`）はこれだけを読む。重なりの競合解決で削った面情報の
// 角を同じ座標の相手の角に揃えたときも、吸着と同じ扱いなので残す（`applyWeldSnap`）。
//
// 置き場はプロジェクトの欄（`DomainProject.snapMarks`）である。吸着の付け替えはその年の全部の記録に及ぶので、
// どの錨にも属さない。錨や履歴は多くの確定が中身から組み直すので、そこに置くと黙って落ちる。プロジェクトは
// 確定が `{ ...root, histories }` で引き継ぎ、取り消しはプロジェクトを丸ごと戻すので、一緒に戻る。
//
// 書き置きは、指す頂点が後で消えても残す（その年に `to` を引く記録が無ければ、読む側は何もしない）。消すと、
// 後で地物の存続期間を延ばして `to` をその年に引くようになったときに、前の年に吸着した地物を後から足した場合と
// 先に足した場合とで記録が違う。書き置きの id は採番で避ける（`promotion/materialize-over-time.ts` の
// `collectRawIds`）ので、別の頂点に同じ id が付いて書き置きが取り違えることはない。

import type { Calendar } from './time/calendar';
import { compare as compareTime } from './time/normalized';
import type { TimePoint } from './time/time-point';
import type { VertexId } from './ids';
import type { RenamedSpan } from './editing/shape-neutral-vertex';

/** `at` の年に、頂点 `from` が頂点 `to` へ付け替わった。 */
export interface SnapMark {
  readonly at: TimePoint;
  readonly from: VertexId;
  readonly to: VertexId;
  /**
   * 省略は別の頂点への吸着、`null` は同じ角の呼び名の変更（年による制限なし）。
   * 年が入るのは、分割・穴あけの後に元の地物の側だけが元の呼び名へ戻る記録（{@link renameInSnapMarks}）。
   * `from` をこの年より前から持つか、最後に吸着した角が前に `to` だったときだけ当てる（{@link snapMarkApplies}）。
   */
  readonly trackedBefore?: TimePoint | null;
}

/** 2 つの書き置きが同じか（同じ年に、同じ頂点を同じ頂点へ、同じ範囲で）。列に同じ書き置きを 2 つ置かないための判定。純粋。 */
export function sameSnapMark(a: SnapMark, b: SnapMark, calendar: Calendar): boolean {
  if (a.from !== b.from || a.to !== b.to || compareTime(a.at, b.at, calendar) !== 0) return false;
  if (!a.trackedBefore || !b.trackedBefore) return a.trackedBefore === b.trackedBefore;
  return compareTime(a.trackedBefore, b.trackedBefore, calendar) === 0;
}

/** 後追いが追っている頂点 1 つの、呼び名の来歴。 */
export interface TrackedName {
  /**
   * 今の頂点へ吸着した年（まだ吸着し直されていなければ、追い始めた年）。印 {@link SnapMark.trackedBefore} の付いた
   * 書き置きは呼び名を替えるだけなので、当てても変わらない。
   */
  readonly since: TimePoint;
  /** 最後に吸着した角が、呼び名だけを替える前に持っていた id。 */
  readonly former: ReadonlySet<VertexId>;
  /**
   * 追い始めてから持っていた id の全部（吸着で離れた角の id も入る）。もう誰も引いていない id への書き置きを当てるかだけに
   * 使う（{@link followsOverwrittenSnap}）。`former` に入れると、離れた角の呼び名の付け替えまで追ってしまう。
   */
  readonly passed: ReadonlySet<VertexId>;
}

/**
 * その書き置きを、今 `mark.from` を持つ追っている頂点に当てるか（{@link SnapMark.trackedBefore}）。追い始めた年でなく、
 * **今の頂点になった年** で決める: 分けた年より後に角へ吸着した K の頂点を、前の年から追っている地物は、角になったのが K と
 * 同じ年なので、K と一緒に残る。最後の吸着から追っている名前に `mark.to` があれば、元の地物の側の角なので当てる。純粋。
 */
export function snapMarkApplies(mark: SnapMark, name: TrackedName, calendar: Calendar): boolean {
  if (!mark.trackedBefore) return true;
  return name.former.has(mark.to) || compareTime(name.since, mark.trackedBefore, calendar) < 0;
}

/** 書き置きを当てた後の来歴（{@link TrackedName}）。純粋。 */
export function nameAfterMark(mark: SnapMark, name: TrackedName): TrackedName {
  // 別の角へ移ったら、前の角の呼び名は捨てる。同じ角の呼び名だけを替えるときは、元の側に付いたと分かるように残す。
  const passed = new Set([...name.passed, mark.from]);
  if (mark.trackedBefore === undefined) return { since: mark.at, former: new Set(), passed };
  return { since: name.since, former: new Set([...name.former, mark.from]), passed };
}

/**
 * 後の年に先に確定してあった吸着 `mark` を、前の年に別の角へ吸着し直した（`mark.from` を離れた）頂点にも当てるか。
 * 例: X の角 x を 2800 年に o へ吸着した後で、2500 年の x を e へ吸着すると、X は 2500 年から e、2800 年から o を引く。
 * x に吸着した地物も同じに追う。`citedJustBefore` は `mark.from` をその年の直前に引く記録があるかで、あれば x はまだ別の
 * 地物の角として残っているので当てない。呼び名だけを替える書き置きは、今の id でだけ読む。純粋。
 */
export function followsOverwrittenSnap(mark: SnapMark, name: TrackedName, citedJustBefore: () => boolean): boolean {
  return mark.trackedBefore === undefined && name.passed.has(mark.from) && !citedJustBefore();
}

/**
 * 書き置きの列に 1 つ足す（年の昇順。同じ年は足した順＝確定の順で、同じ年の d→e・e→f が順に読める）。
 * 同じ書き置き（{@link sameSnapMark}）がもうあれば足さない。純粋。
 */
export function appendSnapMark(
  marks: readonly SnapMark[] | undefined,
  mark: SnapMark,
  calendar: Calendar,
): readonly SnapMark[] {
  const list = marks ?? [];
  if (list.some((m) => sameSnapMark(m, mark, calendar))) return list;
  let i = list.length;
  while (i > 0 && compareTime(list[i - 1]!.at, mark.at, calendar) > 0) i -= 1;
  return [...list.slice(0, i), mark, ...list.slice(i)];
}

/**
 * 頂点 `pair.from` を同じ座標の `pair.to` へ、全部の年の歴史の錨で付け替えた後（B368。`editing/shape-neutral-vertex.ts` の
 * `renameVertexAtSamePoint`）の書き置き。頂点の呼び名は年で変わるので（`spans`: 付け替える前に `from` を引いていた錨の
 * 区間と、付け替えたか）、書き置きもその年の呼び名に揃える。揃えないと、前の年に吸着した地物を後から足したときに、後追いが
 * その年に無い id を探して止まる（B213 の案 A）。`at` は確定の年。
 *
 * 1. **`from` へ吸着した書き置き**は、その年の呼び名が `to` なら `to` へ吸着したことにする。
 * 2. **呼び名が `from` から `to` へ変わる年**に、呼び名だけを替える `from` → `to` の書き置きを足す（`trackedBefore: null`）。
 * 3. `toIsNew`（`to` が分割・穴あけの作り直した id）なら、確定の年から後は `to` を 2 つの側が引く: 元の地物の側（後の年に角が
 *    動けば `from` へ戻る）と、新しくできた地物（動かない）。どちらの側の角かを読めるように、次のとおりにする。
 *    - 確定の年から後に `from` へ吸着した書き置き（元の地物の側の角への吸着）は 1 のように替えず、すぐ後ろに
 *      `from` → `to` を足す（同じ年の書き置きは続けて読む。前に `from` だったことが残る）。
 *    - 呼び名が `to` から `from` へ戻る年と、`from` をほかの頂点へ吸着し直した書き置きの前に、`to` → `from` を、確定の年を
 *      印 {@link SnapMark.trackedBefore} にして足す。
 *    `to` がほかの地物の頂点のとき（競合解決の付け替え）は足さない。`to` へ吸着した地物は、その地物と一緒に残る。
 *
 * 変わらなければ渡された列をそのまま返す。純粋。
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

  // 変わらない書き置きはそのまま写し、変わる・足すものだけを、同じ書き置きが無いか確かめて入れる。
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
      // 同じ年に `from` への吸着が 2 つあれば、どちらの後ろでも読めるように、最後の吸着の後ろに置く。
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
