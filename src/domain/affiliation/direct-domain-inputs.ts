// 直轄領の記録と一緒に消える **利用者の入力**（名前・色・種別ラベル・作業メモ・参照名）を算出する処理（B380・B762）。
// 下位領域の開始年をより新しい年へ動かしたり歴史の錨を削除したりすると、その年の上位領域は 1 枚の面に戻り、直轄領の
// 記録は削除される（`promotion/return-land.ts`）。上位領域が 1 枚の面の年に終わると、その後の直轄領はどの年にも
// 存在しなくなり、系列ごと削除される（`vacated-aggregates.ts` の `dropVacatedDirectDomains`）。実行前の確認では、
// 確定時と同じドライランの前後の記録を渡して使用する。純粋関数。

import { effectiveEnd } from '../anchor-series';
import { FEATURE_KIND, isDirectDomainLeaf, type Feature } from '../feature';
import { directDomainReading, existenceIndexOf, existenceIntervals, type ExistenceIndex } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

import { intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from './series-intervals';

/** 利用者が直轄領に付けられる入力（言う順）。 */
export const DIRECT_DOMAIN_INPUT = {
  Name: 'name',
  Color: 'color',
  KindLabel: 'kindLabel',
  DetailDocument: 'detailDocument',
  ReferenceName: 'referenceName',
} as const;
export type DirectDomainInput = (typeof DIRECT_DOMAIN_INPUT)[keyof typeof DIRECT_DOMAIN_INPUT];

/** 直轄領 1 件の、無くなる入力とその区間。 */
export interface LostDirectDomainInputs {
  /** その区間の直轄領の姿（名前を引く）。 */
  readonly directDomain: Feature;
  /** 直轄領の上位領域。 */
  readonly ownerId: FeatureId;
  /** 上位領域が 1 枚の面に戻って無くなる区間（古い順）。直轄領が系列ごと無くなるのが、それだけでないときは `null`。 */
  readonly intervals: readonly TimeInterval[] | null;
  /** 系列ごと無くなるとき（`intervals` が `null`）の、名前ごとの姿と直轄領だった区間（名前の古い順。B912）。 */
  readonly names?: readonly DirectDomainName[];
  readonly inputs: readonly DirectDomainInput[];
}

/** 直轄領の名前 1 つと、その名前だった区間（古い順）。 */
export interface DirectDomainName {
  readonly feature: Feature;
  readonly intervals: readonly TimeInterval[];
}

/**
 * 利用者が直轄領 `feature` に設定した入力を返す。名前と色は上位領域に合わせて自動設定されるため、利用者が付けた
 * フラグのあるものだけを対象とする（`promotion/direct-domain-follow.ts`）。種別ラベル・作業メモ・参照名は
 * 自動設定されないため、値があれば利用者の入力として扱う。
 */
function userInputsOf(feature: Feature): readonly DirectDomainInput[] {
  return [
    ...(feature.directDomainNamedByUser === true ? [DIRECT_DOMAIN_INPUT.Name] : []),
    ...(feature.directDomainColorByUser === true ? [DIRECT_DOMAIN_INPUT.Color] : []),
    ...(feature.kindLabel === undefined ? [] : [DIRECT_DOMAIN_INPUT.KindLabel]),
    ...(feature.detailDocument === undefined ? [] : [DIRECT_DOMAIN_INPUT.DetailDocument]),
    ...(feature.referenceName === undefined ? [] : [DIRECT_DOMAIN_INPUT.ReferenceName]),
  ];
}

/**
 * 確定の前の記録 `before` では直轄領として存在し、後の記録 `after` では、上位領域が 1 枚の面になって直轄領が存在しない年の、
 * 利用者の入力。直轄領・上位領域・無くなる入力・名前が同じ区間は 1 件にまとめる（古い順）。直轄領が系列ごと無くなり、上位領域が
 * 1 枚の面になるのでない年も失うときは、全部の年の入力を 1 件にまとめる。無ければ空。
 */
export function lostDirectDomainInputs(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly LostDirectDomainInputs[] {
  const kept = new Set(after);
  let indexes: { readonly was: ExistenceIndex; readonly now: ExistenceIndex } | undefined;
  const remaining = new Set(after.map((h) => h.featureId));
  return before.flatMap((history): readonly LostDirectDomainInputs[] => {
    if (kept.has(history)) return [];
    const { featureId: id, series } = history;
    const found = new Map<string, LostDirectDomainInputs & { readonly intervals: readonly TimeInterval[] }>();
    /** 系列ごと無くなり、上位領域が 1 枚の面になるのでない年も失う直轄領。 */
    let whole: LostDirectDomainInputs | undefined;
    const names = new Map<string, DirectDomainName>();
    series.entries.forEach((entry, i) => {
      const own = entry.anchor.snapshot.features.find((f) => f.id === id);
      if (own === undefined || !isDirectDomainLeaf(own) || own.parentId === undefined) return;
      const inputs = userInputsOf(own);
      // 系列ごと無くなるときは、入力の無い記録の名前も言う。
      if (inputs.length === 0 && remaining.has(id)) return;
      indexes ??= { was: existenceIndexOf(before, calendar), now: existenceIndexOf(after, calendar) };
      const { was, now } = indexes;
      const record: TimeInterval = { start: entry.start, end: effectiveEnd(series.entries, i, calendar) };
      const present = intersectIntervals([record], directDomainReading(was, id, own.parentId).attached, calendar);
      if (!remaining.has(id) && present.length > 0) {
        const { name } = own.attributes;
        const same = names.get(name);
        names.set(name, {
          feature: same?.feature ?? own,
          intervals: mergeIntervals([...(same?.intervals ?? []), ...present], calendar),
        });
      }
      if (inputs.length === 0) return;
      const face = mergeIntervals(
        (now.spansOf.get(own.parentId) ?? []).flatMap((s) => (s.kind === FEATURE_KIND.Leaf ? [s.interval] : [])), calendar,
      );
      if (!remaining.has(id) && subtractIntervals(present, face, calendar).length > 0) {
        whole ??= { directDomain: own, ownerId: own.parentId, intervals: null, inputs };
      }
      const lost = subtractIntervals(intersectIntervals(present, face, calendar), existenceIntervals(now, id), calendar);
      if (lost.length === 0) return;
      const key = JSON.stringify([own.parentId, own.attributes.name, inputs]);
      const same = found.get(key);
      found.set(key, {
        directDomain: same?.directDomain ?? own,
        ownerId: own.parentId,
        inputs,
        intervals: mergeIntervals([...(same?.intervals ?? []), ...lost], calendar),
      });
    });
    if (whole === undefined) return [...found.values()];
    const all = new Set(series.entries.flatMap(({ anchor }) =>
      anchor.snapshot.features.flatMap((f) => (f.id === id && isDirectDomainLeaf(f) ? userInputsOf(f) : []))));
    return [{ ...whole, names: [...names.values()], inputs: Object.values(DIRECT_DOMAIN_INPUT).filter((input) => all.has(input)) }];
  });
}
