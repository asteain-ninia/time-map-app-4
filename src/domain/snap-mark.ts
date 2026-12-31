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
// 頂点を動かして新しい番号へ付け替える確定も残す（`trackedBefore: null`。同じ角の呼び名の変更）。残さないと、
// 後の年に動かした角へ前の年で吸着・追加・結合した面が、動きを「同じ番号で座標が違う錨」として読めず取り残される
// （要件定義書「吸着してから動かしても、逆の順でも、同じ記録になる」）。付け替えの引き継ぎが本当に動く記録で
// 止まる年には新しい番号から旧番号へ、再開する年には旧番号から新しい番号へも残し、その年から先の呼び名を揃える。
// 結合が角の番号を作り直す確定も、同じ形で残す（足し方は `editing/rename-marks.ts` の 1 本）。
//
// 置き場はプロジェクトの欄（`DomainProject.snapMarks`）である。吸着の付け替えはその年の全部の記録に及ぶので、
// どの錨にも属さない。錨や履歴は多くの確定が中身から組み直すので、そこに置くと黙って落ちる。プロジェクトは
// 確定が `{ ...root, histories }` で引き継ぎ、取り消しはプロジェクトを丸ごと戻すので、一緒に戻る。
//
// 書き置きは、指す頂点が後で消えても残す（その年に `to` を引く記録が無ければ、読む側は何もしない）。消すと、
// 後で地物の存続期間を延ばして `to` をその年に引くようになったときに、前の年に吸着した地物を後から足した場合と
// 先に足した場合とで記録が違う。保存するファイルからだけ、つながった頂点のどれも記録に残っていない書き置きを落とす
// （B500。`persistence/prune-snap-marks.ts`）。書き置きの id は採番で避ける（`promotion/materialize-over-time.ts` の
// `collectRawIds`）ので、別の頂点に同じ id が付いて書き置きが取り違えることはない。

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
   * 省略時は別の頂点への吸着、`null` の場合は同じ角の id の変更（年による制限なし）。年が入るのは、分割・穴あけの
   * 後に元の地物の側だけが元の id に戻る記録（{@link renameInSnapMarks}）。`from` をこの年より古い時点から持つか、
   * 最後に吸着した角が以前に `to` だったときだけ適用する（{@link snapMarkApplies}）。
   */
  readonly trackedBefore?: TimePoint | null;
  /**
   * 吸着した角が、この年に吸着前の頂点へ戻る記録。`from` は吸着先、`to` は戻る先で、`to` から離れた角にだけ適用する
   * （{@link snapMarkApplies}）。もともと `from` を参照する地物と、`from` へ直接吸着した地物はそのまま残る。別の
   * 頂点へ移る記録なので、`trackedBefore` は付けない。残すのは、変更内容が途中の年で止まる確定
   * （`affiliation/dissolved-direct-domain.ts`）。
   */
  readonly undoesSnap?: true;
}

/** 年ごとの呼び名を答える。同じ組なら同じ集合の値を返す。 */
export type VertexNamesAt = (when: TimePoint) => ReadonlySet<VertexId>;

/**
 * `at` の年に `ids` と呼ばれる角が、ほかの年に持つ呼び名（`ids` 自身を含む）。頂点を動かして新しい番号へ付け替えた角・
 * 合体（結合）や分割で番号を作り直した角は、年によって旧番号でも新しい番号でも引かれる。辺の両端を番号で突き合わせる所
 * （辺に足した頂点・分割の切り口をほかの年の錨へ入れる所）は、その錨の始まる年の呼び名で探す。
 *
 * - `at` より新しい書き置きは `from` → `to` に、その書き置きの年から足す。`at` までの書き置きは `to` → `from` に、その
 *   書き置きの年より前だけに足す。途中で向きを変えない。
 * - 向きと年を見ないと、別の角が同じ角になる。同じ点の 2 つの角 b・c を 2000 年の結合が 1 つにすると、書き置きは
 *   「2000 年に c → b」（b を使い回さなければ b → v と c → v）になる。b と c が同じ角なのは 2000 年からで、1000 年の b は
 *   c でなく、1000 年の c から見ても、b がその角なのは 2000 年からである。
 * - 別の頂点への吸着（`trackedBefore` 省略）は同じ角ではないので数えない。
 * - 分割の後に元の地物の側だけが元の番号へ戻る書き置き（`trackedBefore` に年がある）は、期限（{@link snapMarkApplies}）を見ずに
 *   たどる。`at` の年の切り口は片と元の地物が同じ番号で共有しているので、番号だけではどちらの側かを決められない。ここで止めると、
 *   切り口に足した頂点が、元の地物のより新しい年の錨に入らず T 字が残る。入れてよい錨かは、呼び手が辺の位置で決める。
 *
 * `marks` は年の昇順（{@link appendSnapMarks} の約束）。純粋。
 */
export function vertexNamesOver(
  marks: readonly SnapMark[] | undefined,
  ids: ReadonlySet<VertexId>,
  at: TimePoint,
  calendar: Calendar,
): VertexNamesAt {
  // その年の名前の組が変わる年と、変わった後（`at` より前へは、変わる前）の組。`at` から遠ざかる順。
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

/** 2 つの書き置きが同じか（同じ年に、同じ頂点を同じ頂点へ、同じ範囲で）。列に同じ書き置きを 2 つ置かないための判定。純粋。 */
export function sameSnapMark(a: SnapMark, b: SnapMark, calendar: Calendar): boolean {
  if (a.from !== b.from || a.to !== b.to || a.undoesSnap !== b.undoesSnap || compareTime(a.at, b.at, calendar) !== 0) return false;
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
   * 追い始めてから持っていた id の全部（吸着で離れた角の id も入る）。もう誰も引いていない id への書き置きを当てるか
   * （{@link followsOverwrittenSnap}）と、吸着の前の頂点へ戻るか（{@link SnapMark.undoesSnap}）だけに使う。`former` に入れると、離れた角の呼び名の付け替えまで追ってしまう。
   */
  readonly passed: ReadonlySet<VertexId>;
}

/**
 * その書き置きを、今 `mark.from` を持つ追っている頂点に当てるか（{@link SnapMark.trackedBefore}）。追い始めた年でなく、
 * **今の頂点になった年** で決める: 分けた年より後に角へ吸着した K の頂点を、前の年から追っている地物は、角になったのが K と
 * 同じ年なので、K と一緒に残る。最後の吸着から追っている名前に `mark.to` があれば、元の地物の側の角なので当てる。
 * 吸着の前の頂点へ戻る書き置き（{@link SnapMark.undoesSnap}）は、その頂点から離れて来た角にだけ当てる。純粋。
 */
export function snapMarkApplies(mark: SnapMark, name: TrackedName, calendar: Calendar): boolean {
  if (mark.undoesSnap) return name.passed.has(mark.to);
  if (!mark.trackedBefore) return true;
  return name.former.has(mark.to) || compareTime(name.since, mark.trackedBefore, calendar) < 0;
}

/** 書き置きを当てた後の来歴（{@link TrackedName}）。純粋。 */
export function nameAfterMark(mark: SnapMark, name: TrackedName): TrackedName {
  // 別の角へ移った場合は、元の角の id は破棄する。同じ角の id だけを変更する場合は、元の側に付いていたことが
  // 分かるように残す。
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
  return mark.trackedBefore === undefined && !mark.undoesSnap && name.passed.has(mark.from) && !citedJustBefore();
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
  return appendSnapMarks(marks, [mark], calendar);
}

/**
 * 書き置きの配列にまとめて追加する（年の昇順。同じ年では既存の要素が先で、追加する要素は渡した順＝
 * 確定順になる）。同じ書き置き（{@link sameSnapMark}）が既に存在する場合や、追加する要素の中で重複する
 * 分は追加しない。{@link appendSnapMark} を 1 つずつ呼び出すと、集約地物の移動のように付け替えが
 * 何千件もある確定処理で、配列のコピーと重複チェックの計算量が件数の二乗になるため、まとめて追加する
 * 関数をこちらに用意する。既存の配列は年の昇順である前提とする（この関数と {@link renameInSnapMarks}
 * が維持する）。追加する要素が無ければ渡された配列をそのまま返す。純粋関数である。
 */
export function appendSnapMarks(
  marks: readonly SnapMark[] | undefined,
  additions: readonly SnapMark[],
  calendar: Calendar,
): readonly SnapMark[] {
  if (additions.length === 0) return marks ?? [];
  const list = marks ?? [];
  // 同じ確定で追加される数千件が同じ年の値を指す。時刻の正規化はこの呼び出しの間、同じ値の
  // 参照ごとに一度だけ行う（別の精度や別の年も既存の正規化で判定する）。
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
  // 残りを引数へ展開すると、書き置きが約12万件を超えたときに呼び出しの引数の上限で落ちる。
  for (; i < list.length; i += 1) out.push(list[i]!);
  return out;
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

  // 変更のない記録はそのままコピーし、変更または追加する記録だけ、重複がないか確認して追加する。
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
