// 子を持つ末端を、**全部の年で** 集約地物 ＋ 直轄領（分け残し）に作り替える（FR-37）。
//
// 読み込みの修復（`persistence/repair.ts` の MaterializeDirectDomain）と、面の中に下位領域を描いた
// 確定の後始末（`editing/settle-after-add.ts`。B39）が共有する 1 本（開発ガイド §5.44）。2026-11-08 に
// 修復の中から切り出した。中身は修復が 2026-10-04 に直した形のまま（B92・再検証 3-1）:
//
//   - 子が **現れる年** と **居なくなる年** で親（末端）の錨を割ってから、錨ごとに見る。親の錨の途中から
//     居る子も見落とさず（1000 年に親・1100 年に子）、子の居なくなった年から後ろの片は元の末端のまま残る。
//   - 直轄領の各区間の終わりは、親のその片が **実際に効いている終わり**（書かれた終わりと、親の次の錨の
//     始まりの早いほう）。親の後ろの記録の上に古い直轄領が居残らない。
//   - 形が解けない・面積が保てないときは、入力を **そのまま** 返す（壊すより残す。教訓 5.22）。
//
// 直轄領の形は promotion の `buildDirectDomainForLeaf`（元の形 − 子の和。元の頂点 id を座標の一致で引き継ぐ）、
// 末端 → 集約地物の遷移は `promoteFeature` で作る。集合演算はここでは書かない。
//
// 採番（教訓 5.37 / 5.20）: プロジェクトの全部の id を避ける決定的な採番（時刻は 0 で固定）なので、同じ入力から
// 同じ出力になる（確定の試し当てが何度呼ばれても同じ id になる）。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import {
  createAnchorEntry,
  normalizeSeries,
  resolveAt,
  withUniqueAnchorId,
  type AnchorEntry,
} from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import { cutSeries, type TimeInterval } from '../affiliation/interval-edit';
import {
  FEATURE_KIND,
  commonOptionalOf,
  createLeafFeature,
  isDirectDomainLeaf,
  pruneVertexStore,
  type Feature,
  type LeafFeature,
} from '../feature';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { resolveFeatureArea } from '../hierarchy/resolve-shape';
import { areasEqualWithinTolerance } from '../hierarchy/validate';
import { createIdGeneratorState, nextRawId } from '../id-generator';
import {
  asAnchorId,
  asFeatureId,
  asRingId,
  asVertexId,
  idToString,
  type FeatureId,
} from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';

import { buildDirectDomainForLeaf, promoteFeature, type DirectDomainMintPorts } from './promote';

/** プロジェクトのどこかにある地物・頂点・輪の id を全部（採番で避ける）。 */
export function collectRawIds(project: DomainProject): Set<string> {
  const ids = new Set<string>();
  for (const history of project.histories) {
    ids.add(idToString(history.featureId));
    for (const entry of history.series.entries) {
      const snap = entry.anchor.snapshot;
      for (const v of snap.vertices.byId.keys()) ids.add(idToString(v));
      for (const f of snap.features) {
        ids.add(idToString(f.id));
        if (f.kind === FEATURE_KIND.Point) ids.add(idToString(f.vertexId));
        else if (f.kind === FEATURE_KIND.Line) {
          for (const vid of f.vertexIds) ids.add(idToString(vid));
        } else if (f.kind === FEATURE_KIND.Leaf) {
          for (const ring of f.shape.rings) {
            ids.add(idToString(ring.id));
            for (const vid of ring.vertexIds) ids.add(idToString(vid));
          }
        }
      }
    }
  }
  return ids;
}

/**
 * プロジェクトの id を避ける決定的な採番（時刻は 0 で固定）。返す関数は呼ぶたびに `reserved` へ
 * 足すので、続けて呼んでも同じ id を 2 度出さない。
 */
export function deterministicMint(project: DomainProject): (prefix: string) => string {
  const reserved = collectRawIds(project);
  let gen = createIdGeneratorState();
  const now = (): number => 0;
  return (prefix) => {
    const r = nextRawId(prefix, gen, now, reserved);
    gen = r.state;
    reserved.add(r.value);
    return r.value;
  };
}

/** その年に効いている全部の地物と頂点（読み込みの検査と同じ見方。同じ id の地物は先に見えたほう）。 */
export function effectiveStateAt(
  project: DomainProject,
  atTime: TimePoint,
  calendar: Calendar,
): { readonly features: readonly Feature[]; readonly store: VertexStore } {
  const features: Feature[] = [];
  const seen = new Set<FeatureId>();
  const vertices: Vertex[] = [];
  for (const h of project.histories) {
    const res = resolveAt(h.series, atTime, calendar);
    if (res.kind !== 'present') continue;
    const snap = res.entry.anchor.snapshot;
    for (const f of snap.features) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      features.push(f);
    }
    for (const v of snap.vertices.byId.values()) vertices.push(v);
  }
  return { features, store: createVertexStore(vertices) };
}

/** 錨 i が実際に効く終わり（自分の書かれた終わりか、次の錨の始まりの早いほう）。 */
export function entryEffectiveEnd(
  entries: readonly AnchorEntry[],
  i: number,
  calendar: Calendar,
): TimePoint | null {
  const entry = entries[i];
  if (entry === undefined) return null;
  const next = entries[i + 1];
  if (entry.end === null) return next?.start ?? null;
  if (next === undefined) return entry.end;
  return compare(entry.end, next.start, calendar) <= 0 ? entry.end : next.start;
}

/**
 * `history` の系列を、錨の効いている区間の途中に来る `times` で割る（割った後ろの片は前の片の写しで、
 * 前の片の終わりを引き継ぐ）。`shouldSplit` が偽を返す錨は割らない。帳簿の割り方で、どの年の姿も変えない。
 */
export function splitHistoryAt(
  history: FeatureHistory,
  times: readonly TimePoint[],
  calendar: Calendar,
  shouldSplit: (entry: AnchorEntry) => boolean = () => true,
): FeatureHistory {
  let series = history.series;
  for (const t of times) {
    const r = resolveAt(series, t, calendar);
    if (r.kind !== 'present') continue;
    if (compare(r.entry.start, t, calendar) === 0) continue;
    if (!shouldSplit(r.entry)) continue;
    const copy = withUniqueAnchorId(
      series.entries,
      createAnchor(deriveAnchorId(history.featureId, t), r.entry.anchor.snapshot),
    );
    series = normalizeSeries([...series.entries, createAnchorEntry(copy, t, r.entry.end)], calendar);
  }
  return series === history.series ? history : { featureId: history.featureId, series };
}

/**
 * `targetId` が **末端として** 載っている錨を、`targetId` を親にする地物が **現れる年** と
 * **居なくなる年** で割る。子の居る片だけが「子を持つ末端」として作り替えの対象になり、子の居なく
 * なった年から後ろの片は元の末端のまま残る（2026-10-04、B39 の戻しの再検証 3-1・2-1）。純粋。
 */
function splitLeafAtChildBoundaries(
  project: DomainProject,
  targetId: FeatureId,
  calendar: Calendar,
): DomainProject {
  const boundaries: TimePoint[] = [];
  for (const history of project.histories) {
    const entries = history.series.entries;
    entries.forEach((entry, i) => {
      const hasChild = entry.anchor.snapshot.features.some(
        (f) => f.id !== targetId && f.parentId === targetId,
      );
      if (!hasChild) return;
      boundaries.push(entry.start);
      const end = entryEffectiveEnd(entries, i, calendar);
      if (end !== null) boundaries.push(end);
    });
  }
  if (boundaries.length === 0) return project;
  const isLeafHere = (entry: AnchorEntry): boolean => {
    const here = entry.anchor.snapshot.features.find((f) => f.id === targetId);
    return here !== undefined && here.kind === FEATURE_KIND.Leaf;
  };
  let changed = false;
  const histories = project.histories.map((history) => {
    const split = splitHistoryAt(history, boundaries, calendar, isLeafHere);
    if (split !== history) changed = true;
    return split;
  });
  return changed ? { ...project, histories } : project;
}

/** 修復が作った直轄領の錨の id（直轄領の id と始まりの年で一意）。 */
function directDomainAnchorId(ddId: FeatureId, start: TimePoint): string {
  return `repair-dd:${idToString(ddId)}@${timePointKey(start)}`;
}

function timePointKey(tp: TimePoint): string {
  switch (tp.granularity) {
    case 'year':
      return String(tp.year);
    case 'yearMonth':
      return `${tp.year}-${tp.month}`;
    case 'yearMonthDay':
      return `${tp.year}-${tp.month}-${tp.day}`;
  }
}

/** 1 つの錨の書き換え: その錨の末端を集約地物にする。 */
interface LeafPromotion {
  readonly historyIndex: number;
  readonly entryIndex: number;
  readonly promoted: Feature;
}

/** 直轄領の 1 区間: 作った直轄領とその頂点、[start, end)。 */
interface DirectDomainInterval {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly directDomain: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/**
 * `parentId` の直轄領のうち、**自分の系列を持つ**ものの系列（最初に見つかったもの）。直轄領は
 * 作られるときに必ず自分の系列を持つ（所属変更・読み込みの修復・追加の後始末）。
 */
export function ownDirectDomainHistoryOf(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
): FeatureHistory | undefined {
  return histories.find((h) =>
    h.series.entries.some((e) =>
      e.anchor.snapshot.features.some(
        (f) => f.id === h.featureId && isDirectDomainLeaf(f) && f.parentId === parentId,
      ),
    ),
  );
}

export interface MaterializeOverTimeOptions {
  /**
   * **既にある直轄領を使い回す**（B39。所有者の裁定 2026-11-03「直轄領を 1 つに保つ」）。`targetId` が
   * ほかの年に直轄領（自分の系列を持つもの）を既に持っていれば、その id のまま、作り替えた年の区間を
   * その系列へ足す（名前・色などはその直轄領のもの）。無ければ新しく作る。読み込みの修復は渡さない
   * （いままでどおり毎回新しく作る）。
   */
  readonly reuseExistingDirectDomain?: boolean;
}

/**
 * `targetId` が「子を持つ末端」として載っている **全部の錨** で、末端を集約地物に作り替え、直轄領
 * （元の形 − 子の和）を下位領域として足す。直轄領は 1 つの id で、作り替えた区間ごとに錨を持つ自分の系列。
 * 子を持つ末端の錨が無ければ、または形が解けない・面積が保てない錨が 1 つでもあれば、入力を **そのまま**
 * 返す。純粋。
 */
export function materializeDirectDomainOverTime(
  input: DomainProject,
  targetId: FeatureId,
  calendar: Calendar,
  options: MaterializeOverTimeOptions = {},
): DomainProject {
  const project = splitLeafAtChildBoundaries(input, targetId, calendar);

  const mint = deterministicMint(project);
  // 使い回すのは、**どの年も** `targetId` の直轄領のままの系列だけ。別の上位領域へ所属変更された年がある直轄領を
  // 使い回すと、その年からの記録（別の上位領域の下位領域としての記録）を新しい区間で上書きしてしまう
  // （2026-11-08 の GPT の審査 1）。そのときは新しい直轄領を採番する（直轄領が 2 つになるが、記録は残る）。
  const candidate =
    options.reuseExistingDirectDomain === true
      ? ownDirectDomainHistoryOf(project.histories, targetId)
      : undefined;
  const existing =
    candidate !== undefined &&
    candidate.series.entries.every((e) => {
      const own = e.anchor.snapshot.features.find((f) => f.id === candidate.featureId);
      return own !== undefined && isDirectDomainLeaf(own) && own.parentId === targetId;
    })
      ? candidate
      : undefined;
  const template = existing?.series.entries
    .flatMap((e) => e.anchor.snapshot.features)
    .find((f): f is LeafFeature => f.id === existing.featureId && isDirectDomainLeaf(f));
  // 1 つの末端につき直轄領の id は 1 つ（どの錨でも同じ id）。
  const ddId = existing !== undefined && template !== undefined ? existing.featureId : asFeatureId(mint('f'));
  const ports: DirectDomainMintPorts = {
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
    nextFeatureId: () => asFeatureId(mint('f')),
  };

  const promotions: LeafPromotion[] = [];
  const intervals: DirectDomainInterval[] = [];

  for (let hi = 0; hi < project.histories.length; hi += 1) {
    const history = project.histories[hi]!;
    for (let ei = 0; ei < history.series.entries.length; ei += 1) {
      const entry = history.series.entries[ei]!;
      const here = entry.anchor.snapshot.features.find((f) => f.id === targetId);
      if (here === undefined || here.kind !== FEATURE_KIND.Leaf) continue; // この錨では末端でない。

      const atTime = entry.start;
      const state = effectiveStateAt(project, atTime, calendar);
      // 使い回す直轄領がこの年にも（古い区間の続きとして）居たら、子には数えない。作り直す。
      const features =
        template === undefined ? state.features : state.features.filter((f) => f.id !== ddId);
      const store = state.store;
      const forest = buildForest(features);
      const childIds = directChildIds(forest, targetId);
      if (childIds.length === 0) continue; // この錨では子を持たない。

      const leaf = features.find((f) => f.id === targetId);
      if (leaf === undefined || leaf.kind !== FEATURE_KIND.Leaf) return input; // 守り。

      // 作り替える前の面積: 子を持つ末端は「元の形 ∪ 子の和」に解ける（resolve-shape）。
      const areaBefore = resolveFeatureArea(forest, store, targetId);
      if (areaBefore.status !== 'ok') return input;

      const built = buildDirectDomainForLeaf(leaf, forest, childIds, store, ports);
      if (built.kind === 'unresolved') return input; // 差分が解けない → 何もしない（元の形を黙って失わない）。

      let directDomain: LeafFeature | undefined;
      let newVertices: readonly Vertex[] = [];
      let promotedChildIds: readonly FeatureId[] = childIds;
      if (built.kind === 'domain') {
        // どの錨でも同じ id で作り直す。分け残しの印は生成元（buildDirectDomainForLeaf）に従う
        // （所属変更・細分と同じ印。裁定 2026-09-07）。使い回すときは名前・色などをその直轄領から取る。
        const source = template ?? built.directDomain;
        directDomain = createLeafFeature(ddId, source.attributes, source.color, built.directDomain.shape, {
          ...(template === undefined ? {} : commonOptionalOf(template)),
          parentId: targetId,
          ...(built.directDomain.directDomain === true ? { directDomain: true as const } : {}),
        });
        newVertices = built.newVertices;
        promotedChildIds = [...childIds, ddId];
      }
      // built.kind === 'empty' → 子が親を覆い尽くす → 直轄領の要らない集約地物。

      const promoted = promoteFeature(leaf, promotedChildIds);

      // 作り替えた後の面積 = 直轄領 ∪ 子 = 元の形 ∪ 子の和。前と同じであることを確かめる（面積の守りは
      // ここだけ。読み込みの検査は集約地物を前の末端の形と比べない）。
      const afterFeatures: Feature[] = features.map((f) => (f.id === targetId ? promoted : f));
      if (directDomain !== undefined) afterFeatures.push(directDomain);
      const afterStore =
        directDomain !== undefined ? createVertexStore([...store.byId.values(), ...newVertices]) : store;
      const areaAfter = resolveFeatureArea(buildForest(afterFeatures), afterStore, targetId);
      if (areaAfter.status !== 'ok') return input;
      if (!areasEqualWithinTolerance(areaBefore.area, areaAfter.area)) return input; // 面積が減る → 何もしない。

      promotions.push({ historyIndex: hi, entryIndex: ei, promoted });
      if (directDomain !== undefined) {
        // 直轄領の区間は、親のこの片が実際に効いている区間（B92）。
        const end = entryEffectiveEnd(history.series.entries, ei, calendar);
        intervals.push({ start: entry.start, end, directDomain, vertices: newVertices });
      }
    }
  }

  if (promotions.length === 0) return input; // どの錨でも子を持つ末端ではなかった。

  const promotionByKey = new Map<string, Feature>();
  for (const p of promotions) promotionByKey.set(`${p.historyIndex}:${p.entryIndex}`, p.promoted);

  // 作り替えた錨: 末端を集約地物に差し替え、引かなくなった形の頂点を落とす（教訓 5.21。元の形は直轄領の
  // 系列が持つ）。触らない錨は同じ参照のまま（FR-55）。
  const histories: FeatureHistory[] = project.histories.map((history, hi) => {
    if (!promotions.some((p) => p.historyIndex === hi)) return history;
    const entries = history.series.entries.map((entry, ei) => {
      const promoted = promotionByKey.get(`${hi}:${ei}`);
      if (promoted === undefined) return entry;
      const snap = entry.anchor.snapshot;
      const features = snap.features.map((f) => (f.id === targetId ? promoted : f));
      return {
        anchor: {
          id: entry.anchor.id,
          snapshot: createAnchorSnapshot(features, pruneVertexStore(snap.vertices, features)),
        },
        start: entry.start,
        end: entry.end,
      };
    });
    return { featureId: history.featureId, series: { entries } };
  });

  if (intervals.length > 0) {
    // 直轄領は自分の系列（所属変更の作った地物と同じ）。作り替えた区間ごとに 1 本の錨。
    const sorted = [...intervals].sort((a, b) => compare(a.start, b.start, calendar));
    const existingIndex =
      template === undefined ? -1 : histories.findIndex((h) => h.featureId === ddId);
    // 使い回すときは、作り替えた区間を古い系列から先に抜いてから足す（古い区間の続きが新しい区間の
    // 中に居残らない）。
    const base: readonly AnchorEntry[] =
      existingIndex < 0
        ? []
        : cutSeries(
            histories[existingIndex]!.series,
            ddId,
            sorted.map((iv): TimeInterval => ({ start: iv.start, end: iv.end })),
            calendar,
          ).entries;
    const added: AnchorEntry[] = [];
    for (const iv of sorted) {
      const store = pruneVertexStore(createVertexStore([...iv.vertices]), [iv.directDomain]);
      const anchor = withUniqueAnchorId(
        [...base, ...added],
        createAnchor(
          asAnchorId(directDomainAnchorId(ddId, iv.start)),
          createAnchorSnapshot([iv.directDomain], store),
        ),
      );
      added.push(createAnchorEntry(anchor, iv.start, iv.end));
    }
    if (existingIndex < 0) {
      histories.push({ featureId: ddId, series: { entries: added } });
    } else {
      histories[existingIndex] = { featureId: ddId, series: normalizeSeries([...base, ...added], calendar) };
    }
  }

  return { ...project, histories };
}
