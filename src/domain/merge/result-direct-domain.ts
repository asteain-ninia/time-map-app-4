// 集約地物を含む合体（結合）で、**結果地物の直轄領をどの年でも 1 つにまとめる** 1 本。確定（`editing/apply-merge-proposal.ts` の
// `applyMergeProposal`）が直轄領の歴史を作るのと、結合のダイアログが作れない年を先に断り、形の変わる年を言うの（`later-events.ts`）が、
// 確定の前の記録に当てて数える（教訓 5.26）。純粋（id の採番は渡された口に任せる）。
//
// **決まり**
// - 結果地物の直轄領の形は、その年に続いている主体の自分の土地を合わせた形。自分の土地は、主体が集約地物の年はその直轄領、
//   主体が 1 枚の面（末端地物）へ戻っている年はその面（B358）。どの主体も自分の土地を持たない年には、直轄領は居ない。
//   数える主体は、結合で消えるものと、主体に選んだ末端地物のうち別の国の直轄領である年の分（{@link directDomainTargetRuns}。
//   B254・B977）。混在の合体（結合）の
//   ほかの末端地物は、結果地物の下位領域として続く（FR-51）。
// - 形は末端地物どうしの合体（結合）と同じ 1 本（`result-series.ts` の `walkMergedLand`）で、主体の記録から年ごとに作る。
//   合体した年に直しても、頂点の番号は主体の記録と同じなので、より古い年の主体の直しが届く。
// - **作り直すのは要るときだけ**。どの年にも自分の土地が 1 つ以下で、その全部が合体した年から主体の下に居る直轄領か、主体に選んだ直轄領なら、
//   直轄領はほかの下位領域と同じ付け替え（確定の手順 0c）で、番号も記録もそのまま結果地物の下へ移る（{@link planMergeDirectDomain}
//   は undefined を返す）。
// - **番号**: 主体の直轄領が全部の年を通して 1 つなら、その番号のまま続く。2 つ以上なら、結果地物と同じく新しい番号になり、
//   元の直轄領は合体した年で終わる（時間的飛び地の後に主体が戻れば、元の番号のまま主体の下に戻る。どちらかの番号を
//   使い続けると、戻った年に同じ番号の直轄領が 2 つの上位領域の下に居ることになる）。
// - **名前・色・種別・作業メモなど**: 手本の直轄領 1 つの、その年の記録から取る。手本は、合体した年に居る直轄領のうち、
//   プロパティの引き継ぎ元に選んだ主体のもの。無ければ結合の主体の並びで最初のもの。利用者が付けた名前・直した色の印も一緒に
//   引き継ぐ。印の無い名前・色は結果地物に従う（`promotion/direct-domain-follow.ts` と同じ決まり）。手本が無ければ結果地物から。
// - 歴史の錨は、形か、手本から取る中身が変わる年にだけ作る。

import { dissolvedStayAt } from '../affiliation/dissolved-direct-domain';
import { directDomainIntervalsIn, directDomainIntervalsOf } from '../affiliation/direct-domain-records';
import type { CarryAcrossAbsence, ParentCarryPlan } from '../affiliation/parent-carry';
import type { SourceReturns } from '../affiliation/return-anchors';
import {
  featurePresence,
  insideAny,
  intersectIntervals,
  mergeIntervals,
  subtractIntervals,
  type TimeInterval,
} from '../affiliation/series-intervals';
import { effectiveEnd } from '../anchor-series';
import { withName } from '../attributes';
import { createLeafFeature, FEATURE_KIND, isDirectDomainLeaf, withColor, withLeafShape, type Feature, type LeafFeature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { PieceIdPorts } from '../piece-vertices';
import { defaultDirectDomainName } from '../promotion/direct-domain';
import type { Shape } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, type Vertex } from '../vertex';
import { createMergeVertexReuseCheck } from '../vertex-reuse';

import { movesWithParent } from './later-anchors';
import { createNeighbourBorders } from './neighbour-borders';
import { mergeRunAt } from './result-period';
import {
  createLandReader,
  directDomainHistoriesOf,
  outlineKey,
  previewIds,
  reusableAt,
  walkMergedLand,
  withReturnTimes,
  type MergeSeriesLand,
  type MergeSeriesRemap,
  type TargetLand,
} from './result-series';

/** 結果地物の直轄領の、歴史の錨 1 つ分。 */
export interface MergedDirectDomainPiece {
  readonly start: TimePoint;
  /** 書く終わり（次の片へ途切れずに続くか、終わりが無ければ null）。 */
  readonly end: TimePoint | null;
  readonly feature: LeafFeature;
  /** `feature` の形が引く頂点の体を全部含む。 */
  readonly vertices: readonly Vertex[];
}

export type MergeDirectDomainPlan =
  | {
      readonly kind: 'ok';
      /** 結果地物の直轄領の番号。 */
      readonly id: FeatureId;
      /** 古い順。 */
      readonly pieces: readonly MergedDirectDomainPiece[];
      /** 和が出した頂点の番号の付け替え（古い順。確定が隣にも当てる）。 */
      readonly remaps: readonly MergeSeriesRemap[];
      /** 主体の直轄領。結果地物の下に居る間の記録を {@link pieces} が置き換える。 */
      readonly foldedIds: readonly FeatureId[];
    }
  | {
      /** 合わせた形を作れない時点があった（最初の 1 つ）。 */
      readonly kind: 'refused';
      readonly at: TimePoint;
      /** その時点に続いている主体。 */
      readonly featureIds: readonly FeatureId[];
    };

export interface MergeDirectDomainInput {
  /** **確定の前の** 記録。 */
  readonly histories: readonly FeatureHistory[];
  /** 結合で消える主体（結合の主体の並び）。 */
  readonly endingIds: readonly FeatureId[];
  /** 主体に選んだ末端地物の、別の国の直轄領である区間（{@link directDomainTargetRuns}）。 */
  readonly directDomainTargets: readonly TargetRun[];
  /** プロパティの引き継ぎ元に選んだ主体（新しく入力したなら undefined）。 */
  readonly propertySourceId: FeatureId | undefined;
  /** 結果地物（集約地物）。 */
  readonly result: Feature;
  /** 合体した年。 */
  readonly at: TimePoint;
  readonly calendar: Calendar;
  readonly ids: () => PieceIdPorts;
  readonly nextFeatureId: () => FeatureId;
  /** 形だけ無い期間を越えて再び現れる主体も、結果地物へ入れるか（結合のダイアログの選択）。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence | undefined;
  /** 結果地物が上位領域と一緒に終わったままの間の、主体の戻り。 */
  readonly returns?: SourceReturns | undefined;
}

/** 主体と、自分の土地を合わせる区間（結合で消える主体は合体した年からの続き。主体に選んだ末端地物は、直轄領である区間ごと）。 */
export interface TargetRun {
  readonly featureId: FeatureId;
  readonly run: TimeInterval;
}

/**
 * 結合の後も続く主体（末端地物）が、結果地物の下にあり、別の国の直轄領と記録されている区間。合体した年には通常の
 * 州で、より新しい年に直轄領へ変わる面も入る。その逆の年は、通常の下位領域のまま続くので入れない。`carryPlans` は、
 * 続く主体の引き継ぎの計画（`later-anchors.ts` の `planMergeLater`）。上位領域が終わったより新しい年の直轄領は通常の
 * 面なので、入れない。
 */
export function directDomainTargetRuns(
  histories: readonly FeatureHistory[],
  carryPlans: readonly ParentCarryPlan[],
  at: TimePoint,
  calendar: Calendar,
): readonly TargetRun[] {
  return carryPlans.flatMap(({ targetId, window }): TargetRun[] => {
    const series = histories.find((h) => h.featureId === targetId)?.series;
    if (series === undefined || dissolvedStayAt(histories, targetId, at, calendar) !== undefined) return [];
    const parents = new Set(
      series.entries.flatMap((e) =>
        e.anchor.snapshot.features.flatMap((f) => (f.id === targetId && isDirectDomainLeaf(f) && f.parentId !== undefined ? [f.parentId] : [])),
      ),
    );
    const marked = [...parents].flatMap((parentId) => directDomainIntervalsIn(series, targetId, parentId, calendar));
    return intersectIntervals(window, mergeIntervals(marked, calendar), calendar).map((run) => ({ featureId: targetId, run }));
  });
}

/** 続きの中の、主体の直轄領の記録 1 つ（主体に選んだ直轄領なら、`targetId` は自分）。 */
interface DirectDomainRecord {
  readonly targetId: FeatureId;
  readonly start: TimePoint;
  readonly feature: LeafFeature;
}

/** 続きの中の、主体の直轄領の記録（主体の並び・古い順）と、自分の土地が変わりうる時点。 */
function recordsAndTimes(
  histories: readonly FeatureHistory[],
  runs: readonly TargetRun[],
  directDomainTargets: ReadonlySet<FeatureId>,
  at: TimePoint,
  calendar: Calendar,
): { readonly records: readonly DirectDomainRecord[]; readonly times: readonly TimePoint[] } {
  const records: DirectDomainRecord[] = [];
  const times: TimePoint[] = [at];
  for (const { featureId: targetId, run } of runs) {
    if (run.end !== null) times.push(run.end);
    const own = histories.find((h) => h.featureId === targetId);
    own?.series.entries.forEach((entry, i) => {
      if (insideAny(entry.start, [run], calendar)) times.push(entry.start);
      const self = entry.anchor.snapshot.features.find((f) => f.id === targetId);
      if (self?.kind !== FEATURE_KIND.Leaf || !directDomainTargets.has(targetId)) return;
      const [within] = intersectIntervals([{ start: entry.start, end: effectiveEnd(own.series.entries, i, calendar) }], [run], calendar);
      if (within !== undefined) records.push({ targetId, start: within.start, feature: self });
    });
    for (const { featureId, series } of directDomainHistoriesOf(histories, targetId)) {
      series.entries.forEach((entry, i) => {
        const [within] = intersectIntervals([{ start: entry.start, end: effectiveEnd(series.entries, i, calendar) }], [run], calendar);
        if (within === undefined) return;
        times.push(within.start);
        if (within.end !== null) times.push(within.end);
        for (const feature of entry.anchor.snapshot.features) {
          if (feature.id !== featureId || feature.kind !== 'leaf' || feature.directDomain !== true) continue;
          if (feature.parentId === targetId) records.push({ targetId, start: within.start, feature });
        }
      });
    }
  }
  return { records, times: sortUniqueTimes(times, calendar) };
}

/** 手本の直轄領（先頭の決まり）の記録。 */
function modelRecords(
  records: readonly DirectDomainRecord[],
  { propertySourceId, at, calendar }: MergeDirectDomainInput,
): readonly DirectDomainRecord[] {
  const atMerge = records.filter((r) => compare(r.start, at, calendar) === 0);
  const candidates = atMerge.length > 0 ? atMerge : records;
  const model = candidates.find((r) => r.targetId === propertySourceId) ?? candidates[0];
  return records.filter((r) => r.targetId === model?.targetId && r.feature.id === model.feature.id);
}

/**
 * 時点 `t` の直轄領の、形状以外の内容。`models` は手本の記録（古い順。直前まで有効だった記録、無ければ最初の記録を
 * コピーする）。
 */
function dressedAt(
  models: readonly DirectDomainRecord[],
  id: FeatureId,
  result: Feature,
  t: TimePoint,
  shape: Shape,
  calendar: Calendar,
): LeafFeature {
  const name = defaultDirectDomainName(result.attributes.name);
  const model = (models.filter((r) => compare(r.start, t, calendar) <= 0).at(-1) ?? models[0])?.feature;
  if (model === undefined) {
    return createLeafFeature(id, withName(result.attributes, name), result.color, shape, { parentId: result.id, directDomain: true });
  }
  const named: LeafFeature = {
    ...withLeafShape(model, shape),
    id,
    parentId: result.id,
    attributes: model.directDomainNamedByUser === true ? model.attributes : withName(model.attributes, name),
  };
  return model.directDomainColorByUser === true ? named : withColor(named, result.color);
}

/**
 * 直轄領 `id` が、`life` のどこかで `targets` の直轄領ではない記録を持つかどうか（時間的飛び地の後に戻った主体の
 * 下にある、または別の上位領域へ移っている）。持つ場合は、同じ ID を結果地物の直轄領に使えない。
 */
function busyElsewhere(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  targets: readonly TargetRun[],
  life: readonly TimeInterval[],
  calendar: Calendar,
): boolean {
  const replaced = targets.flatMap(({ featureId, run }) =>
    featureId === id ? [run] : intersectIntervals(directDomainIntervalsOf(histories, id, featureId, calendar), [run], calendar),
  );
  const kept = subtractIntervals(featurePresence(histories, id, calendar), mergeIntervals(replaced, calendar), calendar);
  return intersectIntervals(kept, life, calendar).length > 0;
}

/** 主体の自分の土地を、合体した年から時点ごとにたどる口。 */
interface OwnLands {
  readonly runs: readonly TargetRun[];
  readonly records: readonly DirectDomainRecord[];
  /** 自分の土地が変わりうる時点（合体した年から、古い順）。 */
  readonly times: readonly TimePoint[];
  readonly foldedIds: readonly FeatureId[];
  readonly landsAt: (t: TimePoint) => readonly TargetLand[];
  /** 作り直さず、主体の直轄領がそのまま結果地物の下へ移るか（先頭の決まり）。 */
  readonly movesAsIs: () => boolean;
  /** 時点ごとに合わせた形。 */
  readonly walk: (ids: () => PieceIdPorts) => ReturnType<typeof walkMergedLand>;
}

function ownLandsOf(
  histories: readonly FeatureHistory[],
  endingIds: readonly FeatureId[],
  directDomainTargets: readonly TargetRun[],
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence: CarryAcrossAbsence | undefined,
  returns?: SourceReturns,
): OwnLands {
  const chosen = new Set(directDomainTargets.map((t) => t.featureId));
  const endingRuns = [...new Set(endingIds)].flatMap((featureId): TargetRun[] => {
    const run = mergeRunAt(histories, featureId, at, calendar, carryAcrossAbsence);
    return run === undefined ? [] : [{ featureId, run }];
  });
  const runs = [...endingRuns, ...directDomainTargets];
  const { records, times: recorded } = recordsAndTimes(histories, runs, chosen, at, calendar);
  const times = withReturnTimes(recorded, returns, calendar);
  const foldedIds = [...new Set(records.map((r) => r.feature.id))];
  const landOf = createLandReader(histories, calendar, false);
  const cache = new Map<TimePoint, readonly TargetLand[]>();
  const landsAt = (t: TimePoint): readonly TargetLand[] => {
    let lands = cache.get(t);
    if (lands === undefined) {
      lands = runs
        .filter(({ featureId, run }) => insideAny(t, [run], calendar) && returns?.counts(featureId, t) !== false)
        .map(({ featureId }) => landOf(featureId, t));
      cache.set(t, lands);
    }
    return lands;
  };
  const moves = movesWithParent(histories, at, calendar);
  const landMovesAsIs = (land: TargetLand): boolean =>
    land.leaves.every(
      ({ feature }) => chosen.has(feature.id) || (feature.id !== land.featureId && moves(feature)),
    );
  return {
    runs,
    records,
    times,
    foldedIds,
    landsAt,
    movesAsIs: () => times.every((t) => landsAt(t).flatMap((l) => l.leaves).length <= 1 && landsAt(t).every(landMovesAsIs)),
    walk: (ids) =>
      walkMergedLand({
        times,
        landsAt,
        reusable: (t) =>
          compare(t, at, calendar) === 0
            ? createMergeVertexReuseCheck(histories, at, calendar)
            : reusableAt(histories, t, calendar),
        neighbours: createNeighbourBorders(histories, endingIds),
        ...(foldedIds.length === 1 && records[0] !== undefined ? { ringsOf: records[0].feature.shape } : {}),
        ids,
      }),
  };
}

/** 結果地物の直轄領の計画（先頭の決まり）。作り直さなくてよければ undefined。 */
export function planMergeDirectDomain(input: MergeDirectDomainInput): MergeDirectDomainPlan | undefined {
  const { histories, result, at, calendar } = input;
  const own = ownLandsOf(histories, input.endingIds, input.directDomainTargets, at, calendar, input.carryAcrossAbsence, input.returns);
  if (own.movesAsIs()) return undefined;
  const { runs, records, times, foldedIds } = own;
  const walked = own.walk(input.ids);
  if (walked.kind !== 'ok') return walked;

  const { steps, remaps } = walked;
  const life = steps.flatMap((step, i): TimeInterval[] =>
    step.land === undefined ? [] : [{ start: step.at, end: steps[i + 1]?.at ?? null }],
  );
  const [only] = foldedIds;
  const id =
    only !== undefined && foldedIds.length === 1 && !busyElsewhere(histories, only, runs, life, calendar)
      ? only
      : input.nextFeatureId();

  const models = modelRecords(records, input);
  const pieces: MergedDirectDomainPiece[] = [];
  let lastLook: string | undefined;
  let step = -1;
  for (const t of times) {
    const next = steps[step + 1];
    const moved = next !== undefined && compare(next.at, t, calendar) === 0;
    if (moved) step += 1;
    const land = steps[step]?.land;
    if (land === undefined) {
      const last = pieces.at(-1);
      if (moved && last !== undefined) pieces[pieces.length - 1] = { ...last, end: t };
      lastLook = undefined;
      continue;
    }
    const feature = dressedAt(models, id, result, t, land.shape, calendar);
    const look = JSON.stringify({ ...feature, shape: null });
    if (!moved && look === lastLook) continue;
    lastLook = look;
    pieces.push({ start: t, end: null, feature, vertices: land.vertices });
  }
  return { kind: 'ok', id, pieces, remaps, foldedIds };
}

/** 結果地物の直轄領の形の変化の、元の主体 1 つ。 */
export interface DirectDomainChange {
  readonly featureId: FeatureId;
  /** 主体がその時点に 1 枚の面（末端地物）か（偽なら、変わったのは主体の直轄領）。 */
  readonly asLeaf: boolean;
}

/** 結果地物の直轄領の形（座標）が変わる時点 1 つ。 */
export interface DirectDomainStep {
  readonly at: TimePoint;
  /** 土地の形が変わった主体。主体が終わっただけの時点では空。 */
  readonly changed: readonly DirectDomainChange[];
}

/**
 * 集約地物を含む合体（結合）を `at` に確定する前の下見（結合のダイアログ用）。結果地物の直轄領の形が変わる、`at` より
 * 新しい時点を古い順で返す。形を作れない時点があれば、その失敗理由を返す。主体の直轄領がそのまま移るときも、確定時と
 * 同じ土地をたどって読み込む。
 */
export function previewMergeDirectDomain(
  histories: readonly FeatureHistory[],
  endingIds: readonly FeatureId[],
  directDomainTargets: readonly TargetRun[],
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): { readonly kind: 'ok'; readonly steps: readonly DirectDomainStep[] } | Extract<MergeDirectDomainPlan, { readonly kind: 'refused' }> {
  const own = ownLandsOf(histories, endingIds, directDomainTargets, at, calendar, carryAcrossAbsence);
  const ids = previewIds();
  const walked = own.walk(() => ids);
  if (walked.kind !== 'ok') return walked;
  const outlineOf = (land: MergeSeriesLand | undefined): string | undefined =>
    land === undefined ? undefined : outlineKey(land.shape, createVertexStore(land.vertices));
  const steps = walked.steps.flatMap((step, i): DirectDomainStep[] => {
    if (compare(step.at, at, calendar) <= 0) return [];
    // 番号だけが替わった時点は、`changed` が空で、輪郭も同じ。
    if (step.changed.length === 0 && outlineOf(step.land) === outlineOf(walked.steps[i - 1]?.land)) return [];
    const lands = own.landsAt(step.at);
    const asLeaf = (id: FeatureId): boolean =>
      lands.some((l) => l.featureId === id && l.leaves.some(({ feature }) => feature.id === id));
    return [{ at: step.at, changed: step.changed.map((featureId) => ({ featureId, asLeaf: asLeaf(featureId) })) }];
  });
  return { kind: 'ok', steps };
}
