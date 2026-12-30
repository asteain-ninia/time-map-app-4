// UI layer (素性欄 / 右クリック): **集約地物を「この年で終了する」前に見せる影響**
//（司令塔の決定 (2)。設計書 §A.3 の入口 A）。
//
// 決定 (2) は「子を黙って道連れにしない。押す前に影響（『下位領域 n 件は、この年から
// 最上位になります』）を **削除と同じ影響の器**で見せ、確定したら子はその年から最上位に
// なる」と言っている。確定した後の年は、読む側が子を最上位と読む（所属の記録は書き換えない）
// ので、ここは **押す前の文**だけを作る。
//
// 数え上げは呼び出し側が確定と同じ `planEnding`（`domain/affiliation/interval-edit.ts`。
// 確定の `editFeatureInterval` を空打ちする）から引き、**直接の子のうちその年に居るもの**だけを
// 渡す（孫は数えない。その年より前に終わっていた子は画面上の姿が変わらないので、
// 「この年から最上位になります」と言うと嘘になる）。終わらせる地物が後の年の錨で再び
// 現れるなら、その年も渡す（子が最上位なのはその年まで）。より新しい年に下位領域になる地物は、別の群で年ごとに言う
// （B191）。純粋なので単体で固定できる。

import { LEAF_PERIOD_SOURCE, type LeafPeriod } from '../../domain/affiliation/aggregate-leaf-period';
import { aggregatesGoneBetween, type CascadedEnd } from '../../domain/affiliation/interval-edit';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { idToString, type FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-context';
import type { ImpactChoice, ImpactGroup } from '../shell/ImpactConfirmDialog';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';

import { summarizeNames } from './delete-impact';
import { directDomainInputsGroup } from './direct-domain-inputs-impact';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './messages';

/** 一緒に終わる集約地物 1 件（名前と年。`whole` はどの年にも存在しなくなり、記録も落ちるもの）。 */
export interface CascadedImpact {
  readonly name: string;
  readonly yearLabel: string;
  readonly whole?: boolean;
  /** どの年にも存在しなくなるもの。`whole` でなければ、ほかの地物に影響が出るので記録は残る（B374）。 */
  readonly existsNowhere?: boolean;
  /**
   * 下位領域が戻るため再び現れる年（途中の年だけ存在しない場合。F4）。戻らない場合は省略する。
   * 文には `formatTimePoint` で出力し、画面の一番下の行ではこの年が古い順に並べる（F4 の再審査）。
   */
  readonly returnsAt?: TimePoint;
  /** 再び現れるときに形を持つ末端地物として現れるか（F4 の審査 3）。 */
  readonly returnsAsLeaf?: boolean;
  /** 再び現れるのでなく、`returnsAt` から始まるか（それより前のどの年にも存在しない。B763）。 */
  readonly startsLater?: boolean;
}

/**
 * 終了操作や存続期間の編集を確定したときに返る、一緒に終わる集約地物（`CascadedEnd`）を、表示文を作るための
 * データへ変換する。実行前のダイアログ、歴史の錨を消すダイアログ、確定後の画面の一番下の行のすべてで、この
 * 関数を使う（F4 の審査。教訓 §5.44）。`nameAt` はその地物のその年の名前（取得できなければ空文字）。
 */
export function cascadedImpactsFrom(
  cascaded: readonly CascadedEnd[],
  nameAt: (featureId: FeatureId, at: TimePoint) => string,
): readonly CascadedImpact[] {
  return cascaded.map((c) => ({
    name: nameAt(c.featureId, c.at),
    yearLabel: formatTimePoint(c.at),
    whole: c.whole,
    existsNowhere: c.existsNowhere,
    ...(c.returnsAt === null ? {} : { returnsAt: c.returnsAt, returnsAsLeaf: c.returnsAsLeaf, startsLater: c.startsLater }),
  }));
}

/**
 * 一緒に終わる集約地物に名前と年を付ける（B78）。「この年で終了する」のダイアログ、歴史の錨を消す
 * ダイアログ、重なりの解決後の通知で、この関数を共通して使う（教訓 5.44）。名前は仮決定 74 の
 * 共通関数（{@link featureDisplayNameIn}）で決める（その年に存在して名前が無ければ id、
 * 存在しなければ記録から引く）。
 */
export function cascadedImpactsOf(
  root: DomainRoot,
  cascaded: readonly CascadedEnd[],
  calendar: Calendar,
): readonly CascadedImpact[] {
  return cascadedImpactsFrom(
    cascaded,
    (featureId, at) => featureDisplayNameIn(root.histories, featureId, at, calendar) ?? idToString(featureId),
  );
}

/**
 * 一緒に終わる集約地物の行。「この年で終了する」の確認ダイアログと錨を消す確認ダイアログが同じ
 * 関数を使う（B78、教訓 5.44）。1 つの地物に切れ目がいくつもあると同じ文が並ぶので、同じ
 * 行はまとめる。より新しい年に再び現れるなら、終わる行のすぐ後にその年を表示する（F4）。
 */
export function cascadedImpactLines(cascaded: readonly CascadedImpact[]): readonly string[] {
  return [
    ...new Set(
      cascaded.flatMap((c) =>
        c.whole === true
          ? [PROPERTY_STRINGS.endHereImpactCascadedWhole(c.name)]
          : c.existsNowhere === true
            ? [PROPERTY_STRINGS.endHereImpactCascadedRecordKept(c.name)]
            : c.startsLater === true && c.returnsAt !== undefined
              ? [PROPERTY_STRINGS.endHereImpactCascadedStartsLater(c.name, c.yearLabel, formatTimePoint(c.returnsAt), c.returnsAsLeaf === true)]
              : [
                PROPERTY_STRINGS.endHereImpactCascaded(c.name, c.yearLabel),
                ...(c.returnsAt === undefined
                  ? []
                  : [
                      c.returnsAsLeaf === true
                        ? PROPERTY_STRINGS.endHereImpactCascadedReturnsAsLeaf(c.name, formatTimePoint(c.returnsAt))
                        : PROPERTY_STRINGS.endHereImpactCascadedReturns(c.name, formatTimePoint(c.returnsAt)),
                    ]),
              ],
      ),
    ),
  ];
}

/** `key` ごとに名前を集める（並びは最初に出た順。空の名前と重なりは除く）。 */
function namesBy<T>(items: readonly T[], key: (item: T) => string | null, name: (item: T) => string): [string, string[]][] {
  const out = new Map<string, string[]>();
  for (const item of items) {
    const k = key(item);
    const n = name(item);
    if (k === null || n === '') continue;
    const names = out.get(k) ?? [];
    if (!names.includes(n)) names.push(n);
    out.set(k, names);
  }
  return [...out];
}

/**
 * 確定後の画面の一番下の行に続けて表示する、一緒に終わった集約地物の文（終わる年ごと、記録も落ちるもの、より新しい
 * 年から始まる年ごと、再び現れる年と現れ方ごと）。実行前のダイアログと同じデータ（{@link cascadedImpactsFrom}）から
 * 作る。名前が引けないものは含めず、該当が無ければ空文字を返す（F4 の審査 2・3）。再び現れる文は、入力順や現れ
 * 方によらず戻る年の古い順に並べる（同じ年なら集約地物として現れる文が先。F4 の再審査）。
 */
export function cascadedDoneStatus(cascaded: readonly CascadedImpact[], calendar: Calendar): string {
  const join = (names: readonly string[]): string => names.join(PROPERTY_TEXT.nameSeparator);
  const gone = (c: CascadedImpact): boolean => c.whole === true || c.existsNowhere === true;
  const ends = namesBy(cascaded, (c) => (gone(c) || c.startsLater === true ? null : c.yearLabel), (c) => c.name).map(([year, names]) =>
    PROPERTY_STRINGS.endHereDoneCascaded(join(names), year),
  );
  const whole = namesBy(cascaded, (c) => (c.whole === true ? '' : null), (c) => c.name).map(([, names]) =>
    PROPERTY_STRINGS.endHereDoneCascadedWhole(join(names)),
  );
  const recordKept = namesBy(cascaded, (c) => (gone(c) && c.whole !== true ? '' : null), (c) => c.name).map(([, names]) =>
    PROPERTY_STRINGS.endHereDoneCascadedRecordKept(join(names)),
  );
  const returning = cascaded
    .flatMap((c) =>
      !gone(c) && c.returnsAt !== undefined
        ? [{ name: c.name, at: c.returnsAt, asLeaf: c.returnsAsLeaf === true, lost: c.startsLater === true ? c.yearLabel : null }]
        : [],
    )
    .sort((a, b) => compare(a.at, b.at, calendar) || Number(a.asLeaf) - Number(b.asLeaf));
  const groups = new Map<string, { readonly year: string; readonly asLeaf: boolean; readonly lost: string | null; readonly names: string[] }>();
  for (const r of returning) {
    if (r.name === '') continue;
    const year = formatTimePoint(r.at);
    const key = `${r.lost ?? ''} ${String(r.asLeaf)} ${year}`;
    const group = groups.get(key) ?? { year, asLeaf: r.asLeaf, lost: r.lost, names: [] };
    if (!group.names.includes(r.name)) group.names.push(r.name);
    groups.set(key, group);
  }
  const returns = [...groups.values()].map((g) =>
    g.lost !== null
      ? PROPERTY_STRINGS.endHereDoneCascadedStartsLater(join(g.names), g.lost, g.year, g.asLeaf)
      : g.asLeaf
        ? PROPERTY_STRINGS.endHereDoneCascadedReturnsAsLeaf(join(g.names), g.year)
        : PROPERTY_STRINGS.endHereDoneCascadedReturns(join(g.names), g.year),
  );
  return [...ends, ...whole, ...recordKept, ...returns].join('');
}

/**
 * 確定後の画面の一番下の行に続ける、どの年にも存在しなくなった集約地物の文言（なければ空文字。B572〜B575）。確定前の
 * 記録 `before` と確定後の記録 `after` を比べて数えるため、道具によらない。`mergedAway` は、合体（結合）の対象に
 * 選ばれて 1 つになった地物（下位領域を失ったわけではないので表示しない）。
 */
export function goneAggregatesStatus(
  before: DomainRoot,
  after: DomainRoot,
  mergedAway: readonly FeatureId[],
  calendar: Calendar,
): string {
  const gone = aggregatesGoneBetween(before.histories, after.histories, null, calendar)
    .filter((c) => !mergedAway.includes(c.featureId));
  return cascadedDoneStatus(cascadedImpactsOf(before, gone, calendar), calendar);
}

/**
 * 重なりの解決結果 `after` を記録する前に表示する、どの年にも存在しなくなる集約地物の行（なければ空。B576）。解決前の
 * 試行記録 `trial` の時点で既に存在しないものは、中断していた操作の確認で先に表示しているため除く。`before`・
 * `mergedAway` は{@link goneAggregatesStatus} と同じ。
 */
export function goneByResolutionLines(
  before: DomainRoot,
  trial: DomainRoot,
  after: DomainRoot,
  mergedAway: readonly FeatureId[],
  calendar: Calendar,
): readonly string[] {
  const gone = aggregatesGoneBetween(before.histories, after.histories, null, calendar)
    .filter((c) => !mergedAway.includes(c.featureId));
  if (gone.length === 0) return [];
  const already = new Set(aggregatesGoneBetween(before.histories, trial.histories, null, calendar).map((c) => c.featureId));
  return cascadedImpactLines(cascadedImpactsOf(before, gone.filter((c) => !already.has(c.featureId)), calendar));
}

/**
 * 存続期間の編集で、編集した集約地物の延ばした期間のうち下位領域が存在しない区間を末端地物にした文言（区間ごとに
 * 1 文。年の古い順。B74）。開始年をより古い年へ動かした期間は下位領域ができた最初の年の形、終了年をより新しい年へ
 * 延ばした期間は直前の形をコピーした旨と、どの年で形を修正できるかまで示す。なければ空文字。
 */
export function intervalLeafPeriodsStatus(leafPeriods: readonly LeafPeriod[], calendar: Calendar): string {
  return [...leafPeriods]
    .sort((a, b) => compare(a.interval.start, b.interval.start, calendar))
    .map((p) => {
      const from = formatTimePoint(p.interval.start);
      // 末端地物にする区間には、どちらの側でも終わりの年がある（終了年を消した編集では作らない）。
      const to = formatTimePoint(p.interval.end ?? p.shapeAt);
      if (p.source === LEAF_PERIOD_SOURCE.Following) return PROPERTY_STRINGS.intervalLeafPeriodFollowing(from, to);
      return PROPERTY_STRINGS.intervalLeafPeriodPreceding(from, to);
    })
    .join('');
}

/**
 * 存続期間の欄の編集を確定した後の画面の一番下の行。次の順に続ける。言うことが何も無ければ `null`（呼び手は今までの
 * 成功の文を出す）。
 * 1. 元の所属へ戻した下位領域の文（`restoredStatus`。頭に「存続期間を変えました。」を含む。無ければその頭だけ）
 * 2. 末端地物にした区間（{@link intervalLeafPeriodsStatus}。B74）
 * 3. 一緒に終わったほかの集約地物（{@link cascadedDoneStatus}）
 */
export function intervalDoneStatus(
  input: {
    /** 元の所属へ戻した下位領域の文（呼び手が名前を引いて作る）。無ければ `null`。 */
    readonly restoredStatus: string | null;
    readonly leafPeriods: readonly LeafPeriod[];
    /** 編集した地物以外の、一緒に終わった集約地物（名前を引いたもの。{@link cascadedImpactsFrom}）。 */
    readonly others: readonly CascadedImpact[];
  },
  calendar: Calendar,
): string | null {
  const leafText = intervalLeafPeriodsStatus(input.leafPeriods, calendar);
  const othersText = cascadedDoneStatus(input.others, calendar);
  if (input.restoredStatus !== null) return input.restoredStatus + leafText + othersText;
  const tail = leafText + othersText;
  return tail === '' ? null : PROPERTY_STRINGS.intervalChanged + tail;
}

/** 影響の板へ渡す一式。 */
export interface EndHereImpactView {
  readonly title: string;
  readonly groups: readonly ImpactGroup[];
  /** 下位領域を残すか、同じ年に終わらせるか。どちらでも同じ結果なら無い。 */
  readonly choices?: ImpactChoice;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly note: string;
}

export function buildEndHereImpactView(input: {
  /** 終わらせる地物の名前。 */
  readonly targetName: string;
  /** 確定後、対象の地物にどの年の記録も残らない。 */
  readonly targetHistoryRemoved?: boolean;
  /** 終わる時点。 */
  readonly at: TimePoint;
  /** その年から最上位になる下位領域の件数（名前が引けないものも数える）。 */
  readonly promotedCount: number;
  /** その名前（引けたものだけ）。 */
  readonly promotedNames: readonly string[];
  /** その年から最上位の地物として残る直轄領（終わる年の名前と、直轄領に戻る年）。 */
  readonly releasedDirectDomains?: readonly { readonly name: string; readonly returnsAt: TimePoint | null }[];
  /** 終わらせる年に始まり、削除される歴史の錨（`removedAnchorNotice`）。無ければ省く。 */
  readonly removedAnchor?: { readonly changes: string | undefined };
  /** より新しい年の歴史の錨で再び存在するならその時点。ずっと終わるなら省く。 */
  readonly reappearsAt?: TimePoint;
  readonly returningPromotedCount?: number;
  /**
   * 下位領域を全て失って一緒に終わる集約地物（名前と年。手直し 3 回目 1-1）。`whole` はどの年にも
   * 下位領域が存在しなくなって記録も削除されるもの（4 回目 #1）。
   */
  readonly cascaded?: readonly CascadedImpact[];
  /** 同じ年に終わる下位領域と直轄領の文（`endedTogetherLines`）。 */
  readonly endedTogetherLines?: readonly string[];
  /** 上位領域が 1 枚の面に戻る年に無くなる、利用者が直轄領に付けた名前・色などの文（B380）。 */
  readonly directDomainLines?: readonly string[];
  /** より新しい年にこの地物の下位領域になるはずの地物（その年の名前と年。年の古い順。B191）。 */
  readonly laterChildren?: readonly { readonly name: string; readonly yearLabel: string }[];
  /** そのうち、この地物が再び現れる年に下位領域になる件数。 */
  readonly returningLaterChildCount?: number;
}): EndHereImpactView {
  const { targetName, at, promotedCount, promotedNames, reappearsAt } = input;
  const yearLabel = formatTimePoint(at);
  const reappearsLabel = reappearsAt === undefined ? undefined : formatTimePoint(reappearsAt);
  const returningPromotedCount = input.returningPromotedCount ?? 0;
  const cascaded = input.cascaded ?? [];
  const returningLaterChildCount = input.returningLaterChildCount ?? 0;
  const laterChildrenByYear = new Map<string, string[]>();
  for (const { name, yearLabel: year } of input.laterChildren ?? []) {
    laterChildrenByYear.set(year, [...(laterChildrenByYear.get(year) ?? []), name]);
  }
  return {
    title: PROPERTY_STRINGS.endHereImpactTitle(targetName, yearLabel),
    groups: [
      {
        testId: 'ends',
        heading: PROPERTY_STRINGS.endHereImpactHeadingEnds,
        lines: [
          input.targetHistoryRemoved === true
            ? PROPERTY_STRINGS.impactTitle(targetName)
            : PROPERTY_STRINGS.endHereImpactLineEnds(yearLabel, input.removedAnchor !== undefined),
          ...(input.removedAnchor === undefined ? [] : [PROPERTY_STRINGS.endHereImpactAnchorRemoved(yearLabel, input.removedAnchor.changes)]),
          ...(reappearsLabel === undefined ? [] : [PROPERTY_STRINGS.endHereImpactReappears(reappearsLabel)]),
        ],
      },
      {
        testId: 'promoted',
        heading: PROPERTY_STRINGS.endHereImpactHeadingPromoted,
        lines: [
          ...(promotedCount === 0
            ? []
            : [
                PROPERTY_STRINGS.endHereImpactPromoted(promotedCount, summarizeNames(promotedNames), formatThisTime(at)),
                ...(reappearsAt === undefined || returningPromotedCount === 0
                  ? []
                  : [PROPERTY_STRINGS.endHereImpactChildrenReturn(returningPromotedCount, formatTimePoint(reappearsAt))]),
              ]),
          ...(input.releasedDirectDomains ?? []).map((d) =>
            PROPERTY_STRINGS.endHereImpactDirectDomainStays(
              d.name, formatThisTime(at), d.returnsAt === null ? null : formatTimePoint(d.returnsAt),
            ),
          ),
        ],
      },
      {
        testId: 'later-children',
        heading: PROPERTY_STRINGS.endHereImpactHeadingLaterChildren,
        lines:
          laterChildrenByYear.size === 0
            ? []
            : [
                ...[...laterChildrenByYear].map(([year, names]) =>
                  PROPERTY_STRINGS.endHereImpactLaterChildren(year, names.length, summarizeNames(names)),
                ),
                ...(reappearsLabel === undefined || returningLaterChildCount === 0
                  ? []
                  : [PROPERTY_STRINGS.endHereImpactLaterChildrenReturn(returningLaterChildCount, reappearsLabel)]),
              ],
      },
      {
        testId: 'cascaded',
        heading: PROPERTY_STRINGS.endHereImpactHeadingCascaded,
        lines: [...(input.endedTogetherLines ?? []), ...cascadedImpactLines(cascaded)],
      },
      directDomainInputsGroup(input.directDomainLines ?? []),
    ],
    // 実行ボタンは **素性欄のボタンと同じ文**（「1500年に終わったことにする」）。操作したボタン、
    // 表示されるダイアログ、実行される内容の表現を一致させる。
    confirmLabel: PROPERTY_STRINGS.endHereLabel(yearLabel),
    cancelLabel: PROPERTY_STRINGS.impactCancel,
    note: PROPERTY_STRINGS.impactUndoNote,
  };
}
