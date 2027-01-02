// 形を変えるコマンドに自動配色を足し、1 回の「元に戻す」にまとめる。配色の計算は domain の
// composeWithRecolor が行い、ここでは、色の読み書き・配色の色・前後の隣り合いを渡す。
//
// 年は、必ずコマンドの確定の年を引数で受ける。画面の今の年とは違うことがある。

import { colorInfoEqual, type ColorInfo, type FeatureColorInfo } from '../../domain/attributes';
import { changedHistoryIds } from '../../domain/affiliation/series-intervals';
import type { Command } from '../../domain/command/command';
import {
  type AdjacencyTransition,
  type FeatureColorPort,
  type FeatureColorWrite,
  type Palette,
  type PaletteTransition,
  type PeriodRange,
  composeWithRecolor,
  createPalette,
} from '../../domain/coloring';
import { DEFAULT_PALETTE_THEME } from '../../domain/coloring/palette';
import { buildAdjacencyFromLeaves, createLeafAdjacencyMemo } from '../../domain/coloring/adjacency-from-features';
import { recolorInputChanged } from '../../domain/coloring/recolor-command';
import { countryColorNodes, createCountryAdjacencyMemo, hasCountryRecords } from '../../domain/coloring/country-adjacency';
import { colorPeriodNeighbors } from '../../domain/editing/color-period-neighbors';
import { hasHistoricalCountryRecords } from '../../domain/editing/country-color-period-neighbors';
import {
  colorWriteSpans,
  rewriteFeatureColorAtTime,
  rewriteFeatureColorsAtTime,
} from '../../domain/editing/recolor-at-time';
import { FEATURE_KIND, isAreaFeature, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { existenceIntervals } from '../../domain/hierarchy/existence';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { getCalendar, type Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';

import { existingFeaturesAt, featuresAt, liveExistenceIndex } from '../live-lookup';
import { anchorStartsAt } from '../property/save-result';

export type DomainRoot = DomainProject;

/** 配色に使う色。`uiSettings.project` にある。`root.settings` には無い。 */
export function paletteFromRoot(root: DomainRoot): Palette {
  const project = root.uiSettings.project;
  return createPalette(DEFAULT_PALETTE_THEME, project.customPalette);
}

/** 塗り分ける地物（面情報）の色。地物が無ければ null。 */
function areaColorOf(feature: Feature | undefined): ColorInfo | null {
  return feature !== undefined && isAreaFeature(feature) ? feature.color : null;
}

/**
 * プロジェクトの色を、`time`（確定の年）で読み書きする {@link FeatureColorPort}。
 *
 * `intoLaterAnchors` の地物は、`time` より後の歴史の錨にも同じ色を書く（`recolor-at-time.ts`）。
 * `arrivedUntil` は、この確定で `time` に居るようになった地物が、前から居た最初の年。
 *
 * 色は {@link rewriteFeatureColorAtTime} で `time` から書く。今の歴史の錨をそのまま
 * 書き換えると、`time` より前の色まで変わる。`time` に無い地物なら、何も変えない。
 */
export function domainRootColorPort(
  time: TimePoint,
  calendar: Calendar,
  intoLaterAnchors?: ReadonlySet<FeatureId>,
  arrivedUntil?: ReadonlyMap<FeatureId, TimePoint>,
): FeatureColorPort<DomainRoot> {
  // 地物を id で検索する表を、ルートごとに 1 回だけ作成する。塗り直しでは全件の色を参照するため、
  // 毎回検索すると件数の 2 乗の時間がかかる。
  const byIdOf = createFeatureByIdAt(time);
  return {
    colorOf(root: DomainRoot, id: FeatureId): ColorInfo | null {
      return areaColorOf(byIdOf(root).get(id));
    },
    autoColorEnabledById(root: DomainRoot): ReadonlyMap<FeatureId, boolean> {
      const enabled = new Map<FeatureId, boolean>();
      const features = existingFeaturesAt(root, time);
      if (hasCountryRecords(features)) {
        const nodes = countryColorNodes(features);
        for (const feature of features) if (isAreaFeature(feature) && nodes.has(feature.id)) enabled.set(feature.id, feature.color.autoColorEnabled);
      } else {
        for (const feature of features) if (feature.kind === FEATURE_KIND.Leaf) {
          enabled.set(feature.id, feature.color.autoColorEnabled);
        }
      }
      return enabled;
    },
    recoloredIds(before, after) {
      return changedHistoryIds(before.histories, after.histories);
    },
    withColor(root: DomainRoot, id: FeatureId, color: ColorInfo): DomainRoot {
      // `time` に無い地物なら、同じルートを返す。
      if (!byIdOf(root).has(id)) return root;
      const histories = rewriteFeatureColorAtTime(root.histories, id, color, time, calendar, intoLaterAnchors);
      return histories === root.histories ? root : { ...root, histories };
    },
    // 塗り直しをまとめて書き込む。1 件ずつ書き込むと、そのたびにルートが変わり、歴史全体をたどり
    // 直す（5,000 件で 1〜3 秒）。色を書き換えてもその年に存在する地物は変わらないため、存在確認は
    // 最初に 1 回だけ行う。
    withColors(root: DomainRoot, writes: readonly FeatureColorWrite[]): DomainRoot {
      const present = byIdOf(root);
      const live = writes
        .filter((w) => present.has(w.id))
        .map((w) => ({ featureId: w.id, color: w.color }));
      if (live.length === 0) return root;
      const histories = rewriteFeatureColorsAtTime(root.histories, live, time, calendar, intoLaterAnchors);
      return histories === root.histories ? root : { ...root, histories };
    },
    periodNeighbors(root: DomainRoot, ids: ReadonlySet<FeatureId>, range: PeriodRange) {
      return colorPeriodNeighbors(
        root.histories, ids, time, calendar,
        range === 'arrival' ? { until: arrivedUntil } : { intoLaterAnchors },
      );
    },
  };
}

/**
 * `time` に存在する地物を id で検索する表を返す関数を作成する。同じルートであれば同じ表を返す。同じ
 * id が 2 つある場合は、先のものを採用する。
 */
function createFeatureByIdAt(time: TimePoint): (root: DomainRoot) => ReadonlyMap<FeatureId, Feature> {
  const memo = new WeakMap<DomainRoot, ReadonlyMap<FeatureId, Feature>>();
  return (root) => {
    const known = memo.get(root);
    if (known !== undefined) return known;
    const byId = new Map<FeatureId, Feature>();
    for (const f of existingFeaturesAt(root, time)) if (!byId.has(f.id)) byId.set(f.id, f);
    memo.set(root, byId);
    return byId;
  };
}

/** 自動配色の地物があるか。無ければ、隣り合いも調べずに済む。 */
function hasAutoColorTargetAt(features: readonly Feature[]): boolean {
  if (hasCountryRecords(features)) {
    const nodes = countryColorNodes(features);
    return features.some((f) => isAreaFeature(f) && nodes.has(f.id) && f.color.autoColorEnabled);
  }
  return features.some((f) => f.kind === FEATURE_KIND.Leaf && f.color.autoColorEnabled);
}

const leafAdjacencyMemo = createLeafAdjacencyMemo();
const countryAdjacencyMemo = createCountryAdjacencyMemo();

/**
 * 直轄領だけの国は、表示では国の番号、記録では直轄領の番号なので、形だけを記録の番号に
 * 付け替える。名前・色・所属は記録のものを使う。
 */
function outlinesForActual(
  displayed: readonly Feature[], resolved: readonly Feature[], actual: readonly Feature[],
): readonly Feature[] {
  if (displayed === resolved) return actual;
  if (displayed === actual) return resolved;
  const before = new Map(displayed.map((f) => [f.id, f]));
  const after = new Map(resolved.map((f) => [f.id, f]));
  return actual.flatMap<Feature>((f) => {
    if (f.kind !== FEATURE_KIND.Leaf) return [f];
    const parent = effectiveParentId(f, before);
    const id = !before.has(f.id) && isDirectDomainLeaf(f) && parent !== undefined &&
      before.get(parent)?.kind === FEATURE_KIND.Leaf ? parent : f.id;
    if (!before.has(id)) return [f];
    const projected = after.get(id);
    if (projected === undefined) return [];
    return projected.kind === FEATURE_KIND.Leaf && projected.shape !== f.shape ? [{ ...f, shape: projected.shape }] : [f];
  });
}

/**
 * 形を変えるコマンドに自動配色を足す。塗り直すものが無ければ、そのまま返す。
 *
 * @param command 形を変えるコマンド。
 * @param baseline `command` の前のルート。
 * @param time コマンドの確定の年（画面の今の年ではない）。この年の隣り合いを見て、この年から色を書く。
 * @param outlines 隣り合いを見る形への読み替え。省けば記録のまま。色は、どちらでも記録の側へ書く。
 *
 * 塗り直すかは、隣り合い・自動配色の地物・配色の色・手動の色の変化で決まる
 * （composeWithRecolor）。確定の後に自動配色の地物が 1 つも無ければ、調べずに返す。
 */
export function maybeComposeAutoRecolor(
  command: Command<DomainRoot>,
  baseline: DomainRoot,
  time: TimePoint,
  outlines: (features: readonly Feature[]) => readonly Feature[] = (features) => features,
): Command<DomainRoot> {
  const postRoot = command.execute(baseline).state;
  const actualCurrent = existingFeaturesAt(postRoot, time);
  if (!hasAutoColorTargetAt(actualCurrent)) return command;

  const calendar = getCalendar(baseline.settings.calendarId);
  const actualPrevious = existingFeaturesAt(baseline, time);
  const countries = hasHistoricalCountryRecords(baseline.histories) || hasHistoricalCountryRecords(postRoot.histories);
  const displayedPrevious = featuresAt(baseline, time);
  const displayedCurrent = featuresAt(postRoot, time);
  const resolvedPrevious = outlines(displayedPrevious);
  const resolvedCurrent = outlines(displayedCurrent);
  const previousFeatures = countries ? outlinesForActual(displayedPrevious, resolvedPrevious, actualPrevious) : resolvedPrevious;
  const currentFeatures = countries ? outlinesForActual(displayedCurrent, resolvedCurrent, actualCurrent) : resolvedCurrent;
  const transition: AdjacencyTransition = countries
    ? countryAdjacencyMemo(previousFeatures, currentFeatures)
    : leafAdjacencyMemo(previousFeatures, currentFeatures, buildAdjacencyFromLeaves);
  const palettes: PaletteTransition = {
    previous: paletteFromRoot(baseline),
    current: paletteFromRoot(postRoot),
  };
  const known = new Set<FeatureId>(baseline.histories.map((h) => h.featureId));
  const arrived = arrivedFeatures(known, previousFeatures, currentFeatures);
  const arrivalEnds = arrivedUntil(baseline, arrived, time, calendar);
  // 新しい国境で同じ色になった場合は、できるだけ新しい歴史の錨を作らず、今回の記録の色を合わせる。
  // 条件が同じなら、国の色だけの錨を増やすより、末端の色を変更する。
  const countryPreference = countries ? (() => {
    const priorKind = new Map(actualPrevious.map((f) => [f.id, f.kind]));
    const currentKind = new Map(actualCurrent.map((f) => [f.id, f.kind]));
    const changed = new Set(changedHistoryIds(baseline.histories, postRoot.histories));
    const ranks = new Map<FeatureId, number>();
    return (id: FeatureId): number => {
      const known = ranks.get(id);
      if (known !== undefined) return known;
      const atAnchor = anchorStartsAt(postRoot, id, time, calendar);
      const kindChanged = priorKind.get(id) !== currentKind.get(id);
      const rank = (atAnchor ? 4 : 0) + (changed.has(id) || kindChanged ? 2 : 0) + (currentKind.get(id) === FEATURE_KIND.Leaf ? 1 : 0);
      ranks.set(id, rank);
      return rank;
    };
  })() : undefined;
  // 末端の隣り合いで色を決める操作であれば、国を追加してもその挙動は変えない。末端の隣り合いが
  // 変わらないときは、新しい国境だけを塗り直す。
  const countryScope = countryPreference === undefined ? undefined : {
    preference: countryPreference,
    arrivedDomainParents: parentsOfArrivedDomains(postRoot, previousFeatures, currentFeatures, arrived, arrivalEnds, time, calendar),
    legacyCandidates: (): ReadonlySet<FeatureId> => {
      const before = new Map(displayedPrevious.map((f) => [f.id, f]));
      const after = new Map(displayedCurrent.map((f) => [f.id, f]));
      const legacyPort = {
        colorOf: (root: DomainRoot, id: FeatureId) => areaColorOf((root === baseline ? before : after).get(id)),
        autoColorEnabledById: (root: DomainRoot) => new Map([...(root === baseline ? before : after).values()]
          .filter((f) => f.kind === FEATURE_KIND.Leaf).map((f) => [f.id, f.color.autoColorEnabled] as const)),
      };
      const legacy = leafAdjacencyMemo(resolvedPrevious, resolvedCurrent, buildAdjacencyFromLeaves);
      if (!recolorInputChanged(legacy, palettes, legacyPort, baseline, postRoot)) return new Set();
      return new Set([...legacyPort.autoColorEnabledById(postRoot)].filter(([, enabled]) => enabled).map(([id]) => id));
    },
  };
  return composeWithRecolor(
    command,
    baseline,
    transition,
    palettes,
    domainRootColorPort(time, calendar, bornFeatures(known, postRoot), arrivalEnds),
    undefined,
    new Set([...arrived, ...facesShowingRecordedAutoColor(baseline, previousFeatures, currentFeatures)]),
    countryScope,
  );
}

/**
 * 前からある国の下に、今回初めて出てきた直轄領の色は、国に書く。
 *
 * 開始を古い年へ動かしたときは、元の直轄領がいた年に国の色を持ち込まないよう、国の今の色が効く
 * 期間が直轄領の新しい期間を出ないときだけにする。直轄領が前から別の色を持っていれば、
 * 国には書かない。
 */
function parentsOfArrivedDomains(
  root: DomainRoot, previous: readonly Feature[], current: readonly Feature[],
  arrived: ReadonlySet<FeatureId>, arrivalEnds: ReadonlyMap<FeatureId, TimePoint>,
  time: TimePoint, calendar: Calendar,
): ReadonlySet<FeatureId> {
  if (arrived.size === 0) return new Set();
  const present = new Map(current.map((f) => [f.id, f]));
  const prior = new Set(previous.map((f) => f.id));
  const ends = new Map<FeatureId, TimePoint | null>();
  for (const f of current) {
    if (!arrived.has(f.id) || !isDirectDomainLeaf(f) || f.directDomainColorByUser === true || !f.color.autoColorEnabled) continue;
    const parent = effectiveParentId(f, present);
    const parentColor = parent === undefined ? undefined : present.get(parent)?.color;
    if (parent === undefined || !prior.has(parent) || parentColor?.autoColorEnabled !== true || !colorInfoEqual(f.color, parentColor)) continue;
    const end = arrivalEnds.get(f.id) ?? null;
    const known = ends.get(parent);
    if (known === undefined || (end !== null && (known === null || compare(end, known, calendar) < 0))) ends.set(parent, end);
  }
  if (ends.size === 0) return new Set();
  const writes = colorWriteSpans(root.histories, ends.keys(), time, calendar);
  const eligible = new Set<FeatureId>();
  for (const [id, end] of ends) {
    const spans = writes.get(id);
    if (spans !== undefined && spans.length > 0 && (end === null || spans.every(({ interval }) =>
      interval.end !== null && compare(interval.end, end, calendar) <= 0))) eligible.add(id);
  }
  return eligible;
}

/**
 * 手動の色だった面のうち、この確定で、前から歴史の錨にある自動配色の色が効くようになったもの
 * （錨編集で色を写した・手動の色の歴史の錨を消した・開始年を動かした）。
 *
 * 色の情報が、記録と同じオブジェクトかで見分ける。値で比べると、右サイドバーで自動配色を
 * 許可しただけの面（すぐ配色し直す）が混ざる。
 */
function facesShowingRecordedAutoColor(
  baseline: DomainRoot,
  previous: readonly Feature[],
  current: readonly Feature[],
): ReadonlySet<FeatureId> {
  const manual = new Set<FeatureId>();
  for (const f of previous) if (isAreaFeature(f) && !f.color.autoColorEnabled) manual.add(f.id);
  const turned = current.filter((f) => isAreaFeature(f) && f.color.autoColorEnabled && manual.has(f.id));
  if (turned.length === 0) return new Set();
  // 直轄領の色は上位領域の記録から写すので、ほかの地物の記録も見る。
  const recorded = new Set<FeatureColorInfo>();
  for (const { series } of baseline.histories) {
    for (const { anchor } of series.entries) for (const f of anchor.snapshot.features) recorded.add(f.color);
  }
  return new Set(turned.filter((f) => recorded.has(f.color)).map((f) => f.id));
}

/**
 * この確定で `time` に存在するようになり、以前からほかの年に記録がある地物。`known` は、以前から
 * 記録がある地物。
 */
function arrivedFeatures(
  known: ReadonlySet<FeatureId>,
  previous: readonly Feature[],
  current: readonly Feature[],
): ReadonlySet<FeatureId> {
  const present = new Set<FeatureId>(previous.map((f) => f.id));
  const arrived = new Set<FeatureId>();
  for (const f of current) if (!present.has(f.id) && known.has(f.id)) arrived.add(f.id);
  return arrived;
}

/**
 * `arrived` の地物が、前の記録で `time` より後に初めて存在する年。無ければ（終了年を延ばしたなど）
 * 入れない。
 */
function arrivedUntil(
  baseline: DomainRoot,
  arrived: ReadonlySet<FeatureId>,
  time: TimePoint,
  calendar: Calendar,
): ReadonlyMap<FeatureId, TimePoint> {
  const until = new Map<FeatureId, TimePoint>();
  for (const id of arrived) {
    const next = existenceIntervals(liveExistenceIndex(baseline, calendar), id)
      .find((interval) => compare(interval.start, time, calendar) > 0);
    if (next !== undefined) until.set(id, next.start);
  }
  return until;
}

/**
 * この確定でできた地物。塗り直しの色を、確定した年より後の歴史の錨にも付ける。それらも、
 * この確定が作ったものなので。
 *
 * 前から歴史のある地物には付けない。後の歴史の錨の色は、利用者がその年に決めたもの。合体で番号が
 * 続く直轄領も、前からある歴史の錨と見分けられないので、付けない。
 */
function bornFeatures(known: ReadonlySet<FeatureId>, postRoot: DomainRoot): ReadonlySet<FeatureId> | undefined {
  let born: Set<FeatureId> | undefined;
  for (const { featureId } of postRoot.histories) if (!known.has(featureId)) (born ??= new Set()).add(featureId);
  return born;
}
