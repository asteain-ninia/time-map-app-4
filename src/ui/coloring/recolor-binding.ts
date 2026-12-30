// U33 recolor binding (FR-100 / FR-101): the store/App-INDEPENDENT wiring that
// turns a committed structural Command<DomainRoot> into "structure + auto-recolor
// as ONE undo unit". It adapts the concrete DomainProject root to the domain
// recolor adapter's FeatureColorPort and derives the before/after adjacency graphs (including the countries' constituent leaves)
// at the commit's anchor time. The
// App-side funnel (recordCommand) calls maybeComposeAutoRecolor; everything here
// is pure and unit-driven (no store, no React) so it is exercised in isolation.
//
// TIME SOURCE (critique / integration must-include #5): the anchor time is passed
// IN — the COMMAND's own commit/anchor time — never read from a live store. So
// adjacency is evaluated AND colours are written at the correct time even on paths
// whose commit time differs from store.currentTime.
//
// PALETTE SOURCE (critique HIGH): DomainProject.settings is the narrow
// geodesy/grid/snap surface and carries NO palette. The custom base
// colours live in uiSettings.project (FR-109), and paletteFromRoot reads there —
// reading root.settings would not compile.
//
// SINGLE UNDO UNIT / DETERMINISM: the heavy lifting (one composite, result-state
// recolor trigger, before/after colour capture + replay, manual-colour
// non-interference) is the domain composeWithRecolor's; this module only supplies
// the port, the palette and the two adjacency snapshots (教訓 5.6 / 5.20).

import { colorInfoEqual, type ColorInfo } from '../../domain/attributes';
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
import { FEATURE_KIND, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { existenceIntervals } from '../../domain/hierarchy/existence';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { getCalendar, type Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';

import { existingFeaturesAt, featuresAt, liveExistenceIndex } from '../live-lookup';
import { anchorStartsAt } from '../property/save-result';

/** The concrete live root the recolor is wired against (== consistency-context's DomainRoot). */
export type DomainRoot = DomainProject;

/**
 * Resolve the palette to colour from (FR-100 / FR-109). The custom base
 * colours live in `uiSettings.project`; B892 leaves one fixed theme.
 * NEVER read from `root.settings` — that surface has no palette fields.
 */
export function paletteFromRoot(root: DomainRoot): Palette {
  const project = root.uiSettings.project;
  return createPalette(DEFAULT_PALETTE_THEME, project.customPalette);
}

/**
 * Adapt the DomainRoot to the recolor adapter's {@link FeatureColorPort}, resolving
 * every read/write at `time` (the commit anchor time) with `calendar`.
 *
 * `intoLaterAnchors` の地物は、`time` より後の歴史の錨にも同じ色を書く（`recolor-at-time.ts` の先頭の注記）。
 * `arrivedUntil` は、この確定で `time` に居るようになった地物が、確定の前から居た最初の年（新しく居るようになった期間の終わり）。
 *
 * `withColor` writes the colour into the feature's history FROM `time` via the
 * narrow {@link rewriteFeatureColorAtTime} (a past-edit: it updates the anchor
 * starting at `time` or inserts one there, leaving earlier anchors untouched — an
 * in-place effective-entry swap would retro-pollute the colour before `time`). That
 * helper takes only a `ColorInfo` (never a whole Feature), so a foreign id or a
 * dangling reference cannot be smuggled in. The new root is `{ ...root, histories }`
 * so every other field of the root SURVIVES. When the feature is not effective at
 * `time` the root is returned unchanged — colorOf reports `null` for exactly those,
 * so the planner never targets one, keeping plan and state in agreement.
 */
export function domainRootColorPort(
  time: TimePoint,
  calendar: Calendar,
  intoLaterAnchors?: ReadonlySet<FeatureId>,
  arrivedUntil?: ReadonlyMap<FeatureId, TimePoint>,
): FeatureColorPort<DomainRoot> {
  // その年に存在する地物を id で引く表を、ルートごとに 1 度だけ作る（`featureByIdAt` と同じく、同じ
  // id が 2 つあれば先のもの）。塗り直しの計画は対象すべての色を読むので、毎回先頭から探すと件数の
  // 2 乗になる（4 回目のバグ狩りの 1-2。5,000 件で 1 回に約 20ms）。
  const byIdOf = createFeatureByIdAt(time);
  return {
    colorOf(root: DomainRoot, id: FeatureId): ColorInfo | null {
      const feature = byIdOf(root).get(id);
      return feature === undefined ? null : feature.color;
    },
    autoColorEnabledById(root: DomainRoot): ReadonlyMap<FeatureId, boolean> {
      const enabled = new Map<FeatureId, boolean>();
      const features = existingFeaturesAt(root, time);
      if (hasCountryRecords(features)) {
        const nodes = countryColorNodes(features);
        for (const feature of features) if (nodes.has(feature.id)) enabled.set(feature.id, feature.color.autoColorEnabled);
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
      // Guard the lossless no-op identity contract: an absent feature returns the
      // SAME root (colorOf reports null for it, so it is never planned anyway).
      if (!byIdOf(root).has(id)) return root;
      const histories = rewriteFeatureColorAtTime(root.histories, id, color, time, calendar, intoLaterAnchors);
      return histories === root.histories ? root : { ...root, histories };
    },
    // 塗り直しの数千件をまとめて書く（4 回目のバグ狩りの 1-2）。1 件ずつの withColor は、書くたびに
    // 根が新しくなるので `featuresAt` のキャッシュが無効になり、存在確認のたびに全系列を走査し
    // 直していた（件数 × 系列数。5,000 件で 1 件消すと 0 年で約 1 秒、3000 年で約 3 秒）。
    // 存在確認は最初の根で 1 度だけ行う。色だけの書き込みはその年に存在する地物の一覧を
    // 変えないので、1 件ずつ書いて毎回確認したのと同じ結果になる。存在しない地物は 1 件ずつのときと
    // 同じく書かない。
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
 * `time` に存在する地物を id で引くマップを、ルートごとにキャッシュして返す関数を作る（純粋関数。
 * ルートは不変な値なので、同じルートには同じマップを返す）。中身は `existingFeaturesAt(root, time)` の
 * 並びで、同じ id は先の要素を採用する（`featureByIdAt`（live-lookup）の `find` と同じ結果）。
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

/**
 * Whether ANY independently colored area or country is auto-color-enabled. The recolor
 * short-circuit: an all-manual project (e.g. every one of the 722 DERLE features
 * with autoColorEnabled=false) has nothing to colour, so the adjacency graph is
 * never even built (a per-commit perf gate).
 */
function hasAutoColorTargetAt(features: readonly Feature[]): boolean {
  if (hasCountryRecords(features)) {
    const nodes = countryColorNodes(features);
    return features.some((f) => nodes.has(f.id) && f.color.autoColorEnabled);
  }
  return features.some((f) => f.kind === FEATURE_KIND.Leaf && f.color.autoColorEnabled);
}

const leafAdjacencyMemo = createLeafAdjacencyMemo();
const countryAdjacencyMemo = createCountryAdjacencyMemo();

/**
 * 解決後の形を読む既存の口は表示の地物番号で渡される。直轄領だけの国は表示では国の番号、実記録では
 * 直轄領の番号なので、形の読み替えだけを実記録側へ移す。名前・色・所属は実記録を使う。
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
 * Wrap a committed structural command so its auto-recolor side-effect (FR-100 /
 * FR-101) rides in the SAME undo unit — or return it unchanged when there is
 * nothing to recolour.
 *
 * @param command   the structural command (add / knife / merge / reparent / drill /
 *                  edit-confirm …), already built against the DomainRoot.
 * @param baseline  the root BEFORE `command` (its undo target).
 * @param time      the command's commit/anchor time (NOT store.currentTime): the
 *                  time adjacency is evaluated at and colours are written from.
 *
 * Flow: apply the command to get the post-structure root; if no auto-color target
 * is effective there, return the command untouched (no adjacency work). Otherwise
 * derive the before/after same-layer adjacency graphs + before/after palettes and
 * hand them to the domain composeWithRecolor, which recolours IFF a recolor INPUT
 * changed — adjacency, the auto-target set (FR-100 OFF→ON), the palette (FR-109), or
 * a manual neighbour's fixed colour — and packs structure + recolor into one
 * composite (教訓 5.6 / 5.20 / 5.25).
 *
 * The short-circuit here keys on the POST root having any auto target: an OFF→ON /
 * palette-change commit makes `postRoot` carry a target, so it is not skipped; only
 * an all-manual project (every DERLE feature autoColorEnabled=false) is skipped.
 *
 * @param outlines  隣り合いを見る形への読み替え（省略すれば記録のまま）。色はどちらでも記録の側へ書く。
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
  // 同色の新しい国境では、できる限り新しい歴史の錨を作らず、今回の記録に色を合わせる。
  // 同じ条件なら集約地物の色だけの錨を増やすより、末端の色を選ぶ。優先度が必要な辺だけ錨を引く。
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
  // 従来の葉の隣接について実際に色を決める操作なら、国の追加でその動きを狭めない。
  // その入力が変わらない（国の節点が消えた・増えただけなど）ときは新しい国境の必要な箇所だけを塗る。
  const countryScope = countryPreference === undefined ? undefined : {
    preference: countryPreference,
    arrivedDomainParents: parentsOfArrivedDomains(postRoot, previousFeatures, currentFeatures, arrived, arrivalEnds, time, calendar),
    legacyCandidates: (): ReadonlySet<FeatureId> => {
      const before = new Map(displayedPrevious.map((f) => [f.id, f]));
      const after = new Map(displayedCurrent.map((f) => [f.id, f]));
      const legacyPort = {
        colorOf: (root: DomainRoot, id: FeatureId) => (root === baseline ? before : after).get(id)?.color ?? null,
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
 * 以前から存在する国の下で、今回初めて有効になった直轄領の色の書き込み先は国（B587）。
 * B1000 のように開始を早めた年で国境を塗り分ける場合、元の直轄領が存在していた年に国の色を
 * 持ち込まないよう、国の現在の色を書いてよい期間が直轄領の新しい期間を出ない場合だけ優先する。
 * 直轄領が以前の別の色を引き継いでいれば、今回新しく国の色を写した場合とは区別する。
 * 手動色、既に現れていた直轄領は従来の条件のまま扱う。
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
 * 手動の色だった面のうち、この確定で、確定の前から歴史の錨に記録されている自動配色の色が効くようになったもの
 * （錨編集で色を写した面・手動の色の歴史の錨の削除や開始年の移動で 1 つ古い歴史の錨が効くようになった面と、その色に揃う
 * 直轄領）。
 *
 * 記録の色情報がそのまま使われているか（同じオブジェクトか）で見分ける。右サイドバーで自動配色を許可した面は、色情報を
 * 新しく作るので入らない（FR-100 のとおり、すぐに配色し直す）。色の値で比べると、以前の歴史の錨と同じ色のまま許可した面が混ざる。
 */
function facesShowingRecordedAutoColor(
  baseline: DomainRoot,
  previous: readonly Feature[],
  current: readonly Feature[],
): ReadonlySet<FeatureId> {
  const manual = new Set<FeatureId>();
  for (const f of previous) if (!f.color.autoColorEnabled) manual.add(f.id);
  const turned = current.filter((f) => f.color.autoColorEnabled && manual.has(f.id));
  if (turned.length === 0) return new Set();
  // 直轄領の色は上位領域の記録から写すので、ほかの地物の記録も見る。
  const recorded = new Set<ColorInfo>();
  for (const { series } of baseline.histories) {
    for (const { anchor } of series.entries) for (const f of anchor.snapshot.features) recorded.add(f.color);
  }
  return new Set(turned.filter((f) => recorded.has(f.color)).map((f) => f.id));
}

/**
 * この確定で `time` に存在するようになった地物のうち、確定の前から（ほかの年に）記録があるもの。`known` は確定の
 * 前から記録がある地物。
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
 * `arrived` の地物が新しく存在するようになった期間の終わり。確定前の記録において、`time` より新しい年で最初に存在し
 * 始める年を返す。そのような年が無い地物（終了年を延ばした地物）は含めない（色が効く期間のすべてが新しく存在する
 * 期間になる）。開始年をより古い年へ変更した地物は、元の開始年が入る。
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
 * この確定で作成された地物（確定の前に自分の歴史が無い地物）。塗り直しの色を、確定した年より後の歴史の錨にも付ける
 * （分割・追加・穴あけ・所属変更・合体（結合）でできた地物）。その歴史の錨は全部この確定が作ったもので、確定した年の色を
 * 写している。
 *
 * 前から歴史のある地物には付けない。その後の年の歴史の錨は、利用者がその年に決めた色を持つ。合体（結合）で番号が続く直轄領
 * （まとめる直轄領が 1 つ）の後の年の歴史の錨は合体が作り直すが、前からある歴史の錨と見分けられないので同じ扱いになる。
 */
function bornFeatures(known: ReadonlySet<FeatureId>, postRoot: DomainRoot): ReadonlySet<FeatureId> | undefined {
  let born: Set<FeatureId> | undefined;
  for (const { featureId } of postRoot.histories) if (!known.has(featureId)) (born ??= new Set()).add(featureId);
  return born;
}
