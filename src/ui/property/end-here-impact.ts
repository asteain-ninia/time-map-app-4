// 「この年で終了する」の前に見せる影響の文。
//
// 確定すると、下位領域はその年から最上位になる。所属の記録は書き換えず、読む側が最上位とみなす。
// 件数は、呼び手が確定と同じ `planEnding` で求める。
//
// - 数えるのは、直接の下位領域のうち、その年に存在するものだけ。先に終わっていたものは姿が
//   変わらない。
// - この地物がより新しい年に再び現れるなら、その年も言う。下位領域が最上位なのは、その年まで。
// - より新しい年に下位領域になる地物は、別のグループで年ごとに言う。

import { LEAF_PERIOD_SOURCE, type LeafPeriod } from '../../domain/affiliation/aggregate-leaf-period';
import { aggregatesGoneBetween, type CascadedEnd } from '../../domain/affiliation/interval-edit';
import type { TimeInterval } from '../../domain/affiliation/series-intervals';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { idToString, type FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-context';
import type { ImpactChoice, ImpactGroup } from '../shell/ImpactConfirmDialog';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';

import { summarizeNames } from './delete-impact';
import { directDomainInputsGroup, rangesText } from './direct-domain-inputs-impact';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './messages';

/** 一緒に終わる集約地物 1 件。`whole` は、どの年にも存在しなくなり、記録も消えるもの。 */
export interface CascadedImpact {
  readonly name: string;
  readonly yearLabel: string;
  readonly whole?: boolean;
  /** `whole` のとき、一緒に消える直轄領の記録の年。無ければ省く。 */
  readonly droppedDirectDomainYears?: readonly TimeInterval[];
  /** 編集した地物自身か。下位領域を失って消えるとは限らないため、理由を示さない文にする。 */
  readonly self?: true;
  /** どの年にも存在しなくなるもの。`whole` でなければ、ほかの地物に影響が出るので記録は残る。 */
  readonly existsNowhere?: boolean;
  /**
   * 下位領域が戻って、再び現れる年。戻らなければ省く。ステータスバーでは、この年の古い順に
   * 並べる。
   */
  readonly returnsAt?: TimePoint;
  /** また現れるときに、形を持つ末端地物として現れるか。 */
  readonly returnsAsLeaf?: boolean;
  /** 再び現れるのではなく、`returnsAt` に始まるか（それより古いどの年にも存在しない）。 */
  readonly startsLater?: boolean;
}

/**
 * 確定処理が返す、一緒に終了する集約地物（`CascadedEnd`）を、表示文を作るためのデータに変換する。
 * 確認画面でもステータスバーでも使う。`nameAt` はその年の名前を返し、取得できなければ空文字を返す。
 * `selfId` は、編集した地物。
 */
export function cascadedImpactsFrom(
  cascaded: readonly CascadedEnd[],
  nameAt: (featureId: FeatureId, at: TimePoint) => string,
  selfId?: FeatureId,
): readonly CascadedImpact[] {
  return cascaded.map((c) => ({
    name: nameAt(c.featureId, c.at),
    yearLabel: formatTimePoint(c.at),
    whole: c.whole,
    ...(c.featureId === selfId ? { self: true as const } : {}),
    ...(c.droppedDirectDomainYears.length === 0 ? {} : { droppedDirectDomainYears: c.droppedDirectDomainYears }),
    existsNowhere: c.existsNowhere,
    ...(c.returnsAt === null ? {} : { returnsAt: c.returnsAt, returnsAsLeaf: c.returnsAsLeaf, startsLater: c.startsLater }),
  }));
}

/**
 * 一緒に終わる集約地物に、名前と年を付ける。名前は {@link featureDisplayNameIn} で決める。
 * その年に存在して名前が無ければ id、存在しなければ記録から引く。
 */
export function cascadedImpactsOf(
  root: DomainRoot,
  cascaded: readonly CascadedEnd[],
  calendar: Calendar,
  selfId?: FeatureId,
): readonly CascadedImpact[] {
  return cascadedImpactsFrom(
    cascaded,
    (featureId, at) => featureDisplayNameIn(root.histories, featureId, at, calendar) ?? idToString(featureId),
    selfId,
  );
}

/**
 * 一緒に終わる集約地物の行。1 つの地物に期間の途切れがいくつもあると同じ文が並ぶので、同じ
 * 行はまとめる。より新しい年に再び現れるなら、終わる行のすぐ後に表示する。
 */
export function cascadedImpactLines(cascaded: readonly CascadedImpact[]): readonly string[] {
  return [
    ...new Set(
      cascaded.flatMap((c) =>
        c.whole === true
          ? [
              (c.self === true ? PROPERTY_STRINGS.endHereImpactSelfWhole : PROPERTY_STRINGS.endHereImpactCascadedWhole)(
                c.name, c.droppedDirectDomainYears === undefined ? undefined : rangesText(c.droppedDirectDomainYears),
              ),
            ]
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
 * 確定した後に、ステータスバーで続けて表示する文。確認と同じ材料（{@link cascadedImpactsFrom}）から
 * 作る。名前を取得できないものは含めず、無ければ空文字。再び現れる文は、戻る年の古い順に並べ、同じ
 * 年なら集約地物として現れるほうを先にする。
 */
export function cascadedDoneStatus(cascaded: readonly CascadedImpact[], calendar: Calendar): string {
  const join = (names: readonly string[]): string => names.join(PROPERTY_TEXT.nameSeparator);
  const gone = (c: CascadedImpact): boolean => c.whole === true || c.existsNowhere === true;
  const ends = namesBy(cascaded, (c) => (gone(c) || c.startsLater === true ? null : c.yearLabel), (c) => c.name).map(([year, names]) =>
    PROPERTY_STRINGS.endHereDoneCascaded(join(names), year),
  );
  const whole = namesBy(
    cascaded, (c) => (c.whole === true && c.self !== true ? String(c.droppedDirectDomainYears !== undefined) : null), (c) => c.name,
  ).map(([withDomains, names]) => PROPERTY_STRINGS.endHereDoneCascadedWhole(join(names), withDomains === String(true)));
  const selfWhole = cascaded.flatMap((c) =>
    c.whole === true && c.self === true && c.name !== ''
      ? [PROPERTY_STRINGS.endHereDoneSelfWhole(c.name, c.droppedDirectDomainYears !== undefined)]
      : []);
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
  return [...ends, ...new Set(selfWhole), ...whole, ...recordKept, ...returns].join('');
}

/**
 * 確定した後に、どの年にも存在しなくなった集約地物を示す文。無ければ空文字。確定の前後の記録を
 * 比べて求めるので、どのツールでも使える。`mergedAway` は、合体（結合）で 1 つになった地物。
 * 下位領域を失ったわけではないので除く。`selfId` は、存続期間の編集で編集した地物。
 */
export function goneAggregatesStatus(
  before: DomainRoot,
  after: DomainRoot,
  mergedAway: readonly FeatureId[],
  calendar: Calendar,
  selfId?: FeatureId,
): string {
  const gone = aggregatesGoneBetween(before.histories, after.histories, null, calendar)
    .filter((c) => !mergedAway.includes(c.featureId));
  return cascadedDoneStatus(cascadedImpactsOf(before, gone, calendar, selfId), calendar);
}

/**
 * 重なりの解決を記録する前に表示する、どの年にも存在しなくなる集約地物の行。無ければ空。解決前の
 * `trial` ですでに存在しないものは、先の確認で表示しているため除く。`before`・`mergedAway`・
 * `selfId` は {@link goneAggregatesStatus} と同じ。
 */
export function goneByResolutionLines(
  before: DomainRoot,
  trial: DomainRoot,
  after: DomainRoot,
  mergedAway: readonly FeatureId[],
  calendar: Calendar,
  selfId?: FeatureId,
): readonly string[] {
  const gone = aggregatesGoneBetween(before.histories, after.histories, null, calendar)
    .filter((c) => !mergedAway.includes(c.featureId));
  if (gone.length === 0) return [];
  const already = new Set(aggregatesGoneBetween(before.histories, trial.histories, null, calendar).map((c) => c.featureId));
  return cascadedImpactLines(cascadedImpactsOf(before, gone.filter((c) => !already.has(c.featureId)), calendar, selfId));
}

/**
 * 集約地物を延ばした期間のうち、下位領域が無いので末端地物にした期間の文（古い順）。どの年の形を
 * 写したかと、どの年で形を直せるかも示す。無ければ空文字。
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
 * 存続期間の編集を確定した後の、ステータスバーの文。次の順につなぐ。どれも無ければ `null` で、
 * 呼び手がふつうの成功の文を出す。
 *
 * 1. 元の所属へ戻した下位領域（`restoredStatus`）。無ければ「存続期間を変更しました。」だけ。
 * 2. 末端地物にした期間（{@link intervalLeafPeriodsStatus}）。
 * 3. 一緒に終わった集約地物（{@link cascadedDoneStatus}）。
 */
export function intervalDoneStatus(
  input: {
    /** 元の所属へ戻した下位領域の文（呼び出し側が名前を取得して作成する）。なければ `null`。 */
    readonly restoredStatus: string | null;
    readonly leafPeriods: readonly LeafPeriod[];
    /** 一緒に終わった集約地物。編集した地物は含まない（{@link cascadedImpactsFrom}）。 */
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

/** 影響の確認へ渡すもの。 */
export interface EndHereImpactView {
  readonly title: string;
  readonly groups: readonly ImpactGroup[];
  /** 下位領域を残すか、同じ年に終わらせるか。どちらでも同じ結果になる場合は省く。 */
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
  /** その年から最上位になる下位領域の件数（名前を取得できないものも含む）。 */
  readonly promotedCount: number;
  /** その名前（引けたものだけ）。 */
  readonly promotedNames: readonly string[];
  readonly promotedDescendantLines?: readonly string[];
  /** その年から最上位の地物として残る直轄領（終わる年の名前と、直轄領に戻る年）。 */
  readonly releasedDirectDomains?: readonly { readonly name: string; readonly returnsAt: TimePoint | null }[];
  /** 終わらせる年に始まるので消える歴史の錨（`removedAnchorNotice`）。無ければ省く。 */
  readonly removedAnchor?: { readonly changes: string | undefined };
  /** より新しい年の歴史の錨で再び存在するならその時点。ずっと終わるなら省く。 */
  readonly reappearsAt?: TimePoint;
  readonly returningPromotedCount?: number;
  /** 下位領域を全て失って、一緒に終わる集約地物。`whole` は、記録も消えるもの。 */
  readonly cascaded?: readonly CascadedImpact[];
  /** 同じ年に終わる下位領域と直轄領の文（`endedTogetherLines`）。 */
  readonly endedTogetherLines?: readonly string[];
  /** 上位領域が 1 枚の面に戻る年に無くなる、利用者が直轄領に付けた名前・色などの文。 */
  readonly directDomainLines?: readonly string[];
  /** より新しい年に、この地物の下位領域になるはずの地物（名前と年。年の古い順）。 */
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
          ...(input.promotedDescendantLines ?? []),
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
    // 右サイドバーのボタンと同じ文にする。
    confirmLabel: PROPERTY_STRINGS.endHereLabel(yearLabel),
    cancelLabel: PROPERTY_STRINGS.impactCancel,
    note: PROPERTY_STRINGS.impactUndoNote,
  };
}
