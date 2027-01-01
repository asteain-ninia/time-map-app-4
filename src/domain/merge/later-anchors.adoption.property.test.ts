// 合体で消える地物を上位領域に指す記録の決まりを、でたらめな操作の列の後の合体で確かめる。
// 世界は国 N・R・M、州 S、連合 U、最上位の面から作り、合体でない操作を数手当ててから合体を 1 回当てる。
// 画面の検査は通さないが、画面の確定が記録の直前に通す `settleVacatedAggregates` は当てる。
// 合体の前の記録がデータ整合性チェックを通る例だけを見る。
//
// 結ぶ対象でない地物は年ごとに比べる。合体した年より古い年は変えない。ただし、どの年からも消えた地物への
// 参照は、その地物がその年に居なかった範囲では外してよく（残すと dangling-parent になる）、
// どの年にも存在しなくなった上位領域の記録は、存在しなかった年の分も含めて無くなってよい。
// 消える地物の居なくなる区間では結果地物を指し、直轄領は結果地物のものが 1 つだけ居る
// （末端地物どうしでは消える地物の直轄領が残らない）。それ以外の年は書かれた上位領域のままで、
// 指す先がどの年にも居なくなれば外れ、上位領域が終わった年より新しい年の直轄領は所属の無い面になってよい。
// 合体の後の記録に上位・下位の食い違い等が無いこと、ダイアログの予告が確定した記録と合うこと、
// 画面が読む地物の存在と姿も比べる。存在しない期間を経て再び存在する主体を残す選択でも同じで、
// 選択を出すのは存在する地物かその上位領域が変わるときだけである。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { changeStart, createAnchorEntry, deleteAnchor, resolveAt, setEnd, type AnchorSeries, type SeriesResult } from '../anchor-series';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../affiliation/decision';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import { CARRY_ACROSS_ABSENCE, type CarryAcrossAbsence } from '../affiliation/parent-carry';
import { editFeatureInterval } from '../affiliation/interval-edit';
import { cutSeries, insideAny, type TimeInterval } from '../affiliation/series-intervals';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { createBasicAttributes } from '../attributes';
import { createEditProposal } from '../consistency/index';
import { aggregate, anchorOf, leafTile } from '../deletion/fixtures';
import { applyEditProposal } from '../editing/apply-proposal';
import { applyMergeProposal } from '../editing/apply-merge-proposal';
import {
  applyAffiliationProposal,
  toAffiliationEditProposal,
} from '../editing/apply-affiliation-proposal';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, withAttributes, type Feature, type LeafFeature } from '../feature';
import { createIdGeneratorState } from '../id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { existenceDiff, existenceIndexOf, existingSliceAt } from '../hierarchy/existence';
import { recordsLeftWithoutExistence } from '../hierarchy/fixtures-existence';
import { checkConsistency, NEVER_EXISTS_DETAIL } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import { collectRawIds } from '../project-ids';
import { timePointYear } from '../time/time-point';
import type { Vertex } from '../vertex';

import { propertyInherit } from './decision';
import { plannedLaterEvents, recordedLaterEvents, type RecordedLaterEvents } from './fixtures-later-events';
import { planMergeAbsenceCrossings, planMergeLaterEvents } from './later-events';
import { MergeParentCycleError } from './parent-cycle-refusal';
import { planMergeLater, planMergeTargetFates } from './later-anchors';
import { NOWHERE_RECORD } from '../affiliation/emptied-parents';
import { aggregatesGoneBetween } from '../affiliation/interval-edit';
import { settleVacatedAggregates } from '../affiliation/vacated-aggregates';
import { planMergeParentChanges } from './moved-records';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal, type MergeProposal } from './proposal';

const y = timePointYear;
const YEARS = [50, 100, 150, 200, 250, 300] as const;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: () => number, n: number): number => Math.floor(r() * n);
const pick = <T>(r: () => number, items: readonly T[]): T | undefined => (items.length === 0 ? undefined : items[int(r, items.length)]);

const COLS = 4;
const ROWS = 2;
const SIZE = 10;

function ownHistory(feature: Feature, vertices: readonly Vertex[], renamedAt: number | null): FeatureHistory {
  const id = String(feature.id);
  const first = createAnchorEntry(anchorOf(`${id}@0`, [feature], vertices), y(0), null);
  if (renamedAt === null) return { featureId: feature.id, series: { entries: [first] } };
  const later = withAttributes(feature, createBasicAttributes(`${feature.attributes.name} 改`, 0, 1));
  return {
    featureId: feature.id,
    series: { entries: [first, createAnchorEntry(anchorOf(`${id}@${String(renamedAt)}`, [later], vertices), y(renamedAt), null)] },
  };
}

function buildWorld(r: () => number): DomainProject {
  const withUnion = r() < 0.35;
  const owners = ['N', 'R', 'M', 'S', undefined, 'N', 'R'] as const;
  const parentOf: (string | undefined)[] = [];
  for (let i = 0; i < COLS * ROWS; i += 1) parentOf.push(owners[int(r, owners.length)]);
  const tiles: { readonly feature: Feature; readonly vertices: Vertex[] }[] = [];
  for (let i = 0; i < COLS * ROWS; i += 1) {
    tiles.push(leafTile(`t${String(i)}`, (i % COLS) * SIZE, Math.floor(i / COLS) * SIZE, SIZE, SIZE, parentOf[i], tiles));
  }
  const kidsOf = (p: string): string[] => tiles.filter((_, i) => parentOf[i] === p).map((t) => String(t.feature.id));
  const sKids = kidsOf('S');
  const renameAt = (): number | null => (r() < 0.3 ? YEARS[int(r, YEARS.length)]! : null);
  const histories: FeatureHistory[] = tiles.map((t) => ownHistory(t.feature, t.vertices, renameAt()));
  const underU = (id: string): string | undefined => (withUnion && (id === 'N' || id === 'R') ? 'U' : undefined);
  const aggregates: [string, string[], string | undefined][] = [
    ['N', [...kidsOf('N'), ...(sKids.length > 0 ? ['S'] : [])], underU('N')],
    ['S', sKids, 'N'],
    ['R', kidsOf('R'), underU('R')],
    ['M', kidsOf('M'), undefined],
  ];
  const uKids: string[] = [];
  for (const [id, kids, parent] of aggregates) {
    if (kids.length === 0) continue;
    histories.push(ownHistory(aggregate(id, parent), [], renameAt()));
    if (parent === 'U') uKids.push(id);
  }
  if (uKids.length > 0) histories.push(ownHistory(aggregate('U'), [], renameAt()));
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}

/**
 * 下位領域が存在しない期間を作る。州は終了する・途中から始まる・その両方のいずれかにし、
 * 両方の場合の空白は終了年か内容の無い歴史の錨で表す。国の記録自体は続く。
 */
function withAbsences(root: DomainProject, r: () => number): DomainProject {
  const gaps = new Map<string, readonly [number, number]>();
  const gapOf = (owner: string): readonly [number, number] => {
    let gap = gaps.get(owner);
    if (gap === undefined) {
      const from = pick(r, [125, 150, 200] as const)!;
      gaps.set(owner, (gap = [from, from + pick(r, [25, 50, 100] as const)!]));
    }
    return gap;
  };
  const histories = root.histories.map((history): FeatureHistory => {
    const id = history.featureId;
    const self = history.series.entries[0]?.anchor.snapshot.features[0];
    if (self?.kind !== FEATURE_KIND.Leaf) return history;
    const owner = parentOf(self);
    if (owner === null && r() < 0.5) return history;
    const [from, back] = gapOf(owner ?? String(id));
    const side = int(r, 3);
    const cut: TimeInterval = { start: y(side === 1 ? 0 : from), end: side === 0 ? null : y(back) };
    const series = cutSeries(history.series, id, [cut], CAL);
    if (side !== 2 || r() < 0.4) return { featureId: id, series };
    const empty = createAnchorEntry(anchorOf(`${String(id)}@empty`, [], []), y(from), null);
    const entries = [...series.entries, empty].sort((a, b) => a.start.year - b.start.year);
    return { featureId: id, series: { entries } };
  });
  return { ...root, histories };
}

function idMinter() {
  let n = 0;
  const next = (prefix: string): string => `${prefix}-${String((n += 1))}`;
  return {
    nextFeatureId: () => asFeatureId(next('nf')),
    nextVertexId: () => asVertexId(next('nv')),
    nextRingId: () => asRingId(next('nr')),
    counter: () => n,
  };
}
type Minter = ReturnType<typeof idMinter>;

const stateAt = (root: DomainProject, year: number) => effectiveStateAt(root, y(year), CAL);
const leavesOf = (features: readonly Feature[]): LeafFeature[] =>
  features.filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf && f.shape.rings.length > 0);

function selfAndDescendants(features: readonly Feature[], id: FeatureId): Set<FeatureId> {
  const out = new Set<FeatureId>([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of features) {
      if (f.parentId !== undefined && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

function applyPreOp(root: DomainProject, r: () => number, ids: Minter): DomainProject | null {
  const year = YEARS[int(r, YEARS.length)]!;
  const at = y(year);
  const kind = int(r, 10);
  try {
    if (kind <= 3) {
      const { features, store } = stateAt(root, year);
      const movable: readonly Feature[] = r() < 0.8 ? leavesOf(features) : features.filter((f) => f.kind === FEATURE_KIND.Aggregate);
      const target = pick(r, movable);
      if (target === undefined) return null;
      const excluded = selfAndDescendants(features, target.id);
      const destinations = features.filter((f) => !excluded.has(f.id) && (f.kind === FEATURE_KIND.Aggregate || r() < 0.15));
      const choice = int(r, 6);
      let decision: ParentDecision;
      if (choice === 0) decision = parentNone;
      else if (choice === 1) decision = parentCreate({ name: '新しい国' }, parentNone);
      else {
        const to = pick(r, destinations);
        if (to === undefined) return null;
        decision = parentExisting(to.id);
      }
      const built = buildAffiliationProposalForTargets(features, [target.id], decision, {
        idState: createIdGeneratorState(0, 1000 + ids.counter()),
        now: () => 1,
        vertexStore: store,
        reservedIds: collectRawIds(root),
      });
      if (built.status !== 'proposal') return null;
      ids.nextFeatureId();
      return applyAffiliationProposal(root, toAffiliationEditProposal(built.proposal, at), CAL);
    }
    if (kind === 4) {
      const target = pick(r, stateAt(root, year).features);
      if (target === undefined) return null;
      const renamed = withAttributes(target, createBasicAttributes(`${target.attributes.name}'`, 0, 1));
      return applyEditProposal(root, createEditProposal(target.id, at, { feature: renamed, vertices: [] }), CAL);
    }
    const history = pick(r, root.histories);
    if (history === undefined || history.series.entries.length === 0) return null;
    const id = history.featureId;
    const entries = history.series.entries;
    let edit: (series: AnchorSeries) => SeriesResult;
    if (kind <= 7) {
      const resolved = resolveAt(history.series, at, CAL);
      if (resolved.kind !== 'present') return null;
      const anchorId = resolved.entry.anchor.id;
      edit = (series) => setEnd(series, anchorId, at, CAL);
    } else {
      const anchorId = entries[int(r, entries.length)]!.anchor.id;
      const sub = int(r, 4);
      edit =
        sub === 0
          ? (series) => changeStart(series, anchorId, y(year + (r() < 0.5 ? 0 : 25)), CAL)
          : sub === 1
            ? (series) => setEnd(series, anchorId, at, CAL)
            : sub === 2
              ? (series) => setEnd(series, anchorId, null, CAL)
              : (series) => deleteAnchor(series, anchorId, CAL);
    }
    const result = editFeatureInterval(root.histories, id, edit, CAL);
    return result.ok ? { ...root, histories: result.histories } : null;
  } catch {
    return null;
  }
}

interface MergePlan {
  readonly year: number;
  readonly proposal: MergeProposal;
}

/** 合体を選ぶ。合体する年はより古い年に寄せる。 */
function planMerge(root: DomainProject, r: () => number, ids: Minter, carryAcrossAbsence?: CarryAcrossAbsence): MergePlan | null {
  const year = r() < 0.75 ? YEARS[int(r, 3)]! : YEARS[int(r, YEARS.length)]!;
  const { features, store } = stateAt(root, year);
  const leaves = leavesOf(features);
  const aggregates = features.filter((f) => f.kind === FEATURE_KIND.Aggregate);
  const shape = int(r, 10);
  let first: Feature | undefined;
  let second: Feature | undefined;
  if (shape <= 4) {
    first = pick(r, aggregates);
    second = pick(r, aggregates.filter((f) => f.id !== first?.id));
  } else if (shape <= 6) {
    first = pick(r, aggregates);
    second = pick(r, leaves);
  } else {
    first = pick(r, leaves);
    if (first !== undefined) {
      const mine = new Set(referencedVertexIds(first));
      const one = first;
      second = pick(r, leaves.filter((l) => l.id !== one.id && referencedVertexIds(l).some((v) => mine.has(v))));
    }
  }
  if (first === undefined || second === undefined) return null;
  // 選択できるのはその年に存在する地物だけ。記録があっても、下位領域が存在しない年の集約地物は選べない。
  const existing = existingIdsAt(root, year);
  if (!existing.has(first.id) || !existing.has(second.id)) return null;
  const parentChoice = int(r, 4);
  const parentDecision =
    parentChoice <= 1
      ? parentNone
      : parentChoice === 2 && first.parentId !== undefined
        ? parentExisting(first.parentId)
        : (() => {
            const to = pick(r, aggregates);
            return to === undefined ? parentNone : parentExisting(to.id);
          })();
  const built = buildMergeProposal({
    features,
    vertices: store,
    targetIds: [first.id, second.id],
    parentDecision,
    propertyDecision: propertyInherit(first.id),
    ids,
    ...(carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }),
  });
  return built.status === MERGE_STATUS.Proposal ? { year, proposal: built.proposal } : null;
}

const existingIdsAt = (root: DomainProject, year: number): ReadonlySet<FeatureId> =>
  new Set(existingSliceAt(root.histories, y(year), CAL).features.map((f) => f.id));

/** その年に存在する地物の姿。上位領域が終わった年より新しい年の直轄領は、印と所属の無い面として読む。 */
const standingAt = (root: DomainProject, year: number): Map<string, Feature> =>
  new Map(existingSliceAt(root.histories, y(year), CAL).features.map((f) => [String(f.id), f]));

/** 画面が読む姿の要約。その年に存在しない上位領域は最上位として読む。 */
const standingSummary = (f: Feature | undefined, standing: ReadonlyMap<string, Feature>): string => {
  const parent = parentOf(f);
  return summaryOf(f, { vanished: new Set(parent === null ? [] : [parent]), present: new Set(standing.keys()) });
};

/** `whole` なら姿の全部を比べ、偽なら `skip` と集約地物のほかの地物の存在だけを比べる。 */
function standingChanges(
  pre: ReadonlyMap<string, Feature>, post: ReadonlyMap<string, Feature>, whole: boolean, skip: (f: Feature) => boolean,
): string[] {
  return [...new Set([...pre.keys(), ...post.keys()])].flatMap((id) => {
    const was = pre.get(id);
    const now = post.get(id);
    if (whole) return standingSummary(was, pre) === standingSummary(now, post) ? [] : [`、画面が読む ${id} が変わった（合体の前の年）`];
    if ((was === undefined) === (now === undefined)) return [];
    const one = (was ?? now)!;
    if (one.kind === FEATURE_KIND.Aggregate || skip(one)) return [];
    if (was === undefined && isDirectDomainLeaf(one) && pre.get(parentOf(one) ?? '')?.kind === FEATURE_KIND.Leaf) return [];
    return [was === undefined ? `、存在しなかった ${id} が現れた` : `、存在していた ${id} が居なくなった`];
  });
}

/** その年に記録に載っている地物（存在するかどうかは問わない）。 */
function sliceAt(root: DomainProject, year: number): Map<string, Feature> {
  const out = new Map<string, Feature>();
  for (const h of root.histories) {
    const resolved = resolveAt(h.series, y(year), CAL);
    if (resolved.kind !== 'present') continue;
    for (const f of resolved.entry.anchor.snapshot.features) out.set(String(f.id), f);
  }
  return out;
}

/** 記録の始まりと終わりの年。その間は姿が変わらないため、比べる年はこれで足りる。 */
function boundaryYears(...roots: readonly DomainProject[]): number[] {
  const set = new Set<number>([0]);
  for (const root of roots) {
    for (const h of root.histories) {
      for (const e of h.series.entries) {
        set.add(e.start.year);
        if (e.end !== null) set.add(e.end.year);
      }
    }
  }
  return [...set].sort((a, b) => a - b);
}

const parentOf = (f: Feature | undefined): string | null => (f?.parentId === undefined ? null : String(f.parentId));

/**
 * 地物の記録の要約（種類・上位領域・直轄領の印・名前・形の頂点）。
 * `scrub` を渡すと、どの年からも消えた上位領域への参照のうち、その年に存在しなかったものだけを外し、
 * 直轄領の印も外す。
 */
function summaryOf(
  f: Feature | undefined,
  scrub?: { readonly vanished: ReadonlySet<string>; readonly present: ReadonlySet<string> },
): string {
  if (f === undefined) return '';
  const parent = parentOf(f);
  const scrubbedParent =
    scrub !== undefined && parent !== null && scrub.vanished.has(parent) && !scrub.present.has(parent);
  return JSON.stringify([
    f.kind,
    scrubbedParent ? null : parent,
    isDirectDomainLeaf(f) && !scrubbedParent,
    f.attributes.name,
    f.kind === FEATURE_KIND.Leaf ? f.shape.rings.map((ring) => ring.vertexIds.map(String)) : [],
  ]);
}

/**
 * 上位領域と下位領域の関係の違反。重なりは見ない（画面の検査を通さないため、合体前の版でも出る）。
 * 下位領域が存在しない年の集約地物の記録と、上位領域が存在しない年の直轄領の記録は読み込みの検査が
 * 報告しないため、合体処理がそれを削除することは記録で直接確認する。
 */
const HIERARCHY_DETAILS: ReadonlySet<string> = new Set([
  'leaf-with-children',
  'dangling-parent',
  'cycle',
  ...Object.values(NEVER_EXISTS_DETAIL),
]);
/** 存在しない年の直轄領の記録だけ数える。下位領域が無い年の集約地物の記録は存続期間の編集が残すため数えない。 */
const directDomainsLeftWithoutExistence = (root: DomainProject) =>
  recordsLeftWithoutExistence(root.histories, CAL).filter((r) => r.detail === 'direct-domain-parent-absent');
const hierarchyIssues = (root: DomainProject): string[] => [
  ...checkConsistency(root, CAL)
    .inconsistencies.filter((i) => HIERARCHY_DETAILS.has(String(i.detail)))
    .map((i) => `${String(i.detail)}:${i.featureIds.map(String).join(',')}@${i.atTime === undefined || i.atTime === null ? '-' : String(i.atTime.year)}`),
  ...directDomainsLeftWithoutExistence(root).map((r) => `${r.detail}:${r.featureId}@${String(r.year)}`),
];

/** 系列が残る地物で、確定によってなくなった歴史の錨（`地物@年`）。合体で消える主体と直轄領は除く。 */
function recordsCut(before: readonly FeatureHistory[], after: readonly FeatureHistory[], deleted: ReadonlySet<string>): readonly string[] {
  return before
    .flatMap(({ featureId, series }) => {
      const kept = after.find((h) => h.featureId === featureId)?.series.entries;
      if (kept === undefined || deleted.has(String(featureId))) return [];
      return series.entries
        .filter((e) => e.anchor.snapshot.features.some((f) => f.id === featureId && !isDirectDomainLeaf(f)))
        .filter((e) => !kept.some((k) => k.start.year === e.start.year))
        .map((e) => `${String(featureId)}@${String(e.start.year)}`);
    })
    .sort();
}

/** 予告の検査で確認した例の数。`emptied` は存在しなくなる上位領域があった例、`later` はそのうちより新しい年で存在しなくなるもの。 */
const noticed = { emptied: 0, removed: 0, kept: 0, cut: 0, later: 0, changed: 0, asLeaf: 0, ended: 0, end: 0, returns: 0, nothing: 0 };
function countNoticed({ events, end, returns }: RecordedLaterEvents): void {
  if (events.some((e) => e.changed.some((c) => !c.endsWith('~')))) noticed.changed += 1;
  if (events.some((e) => e.changed.some((c) => c.endsWith('~')))) noticed.asLeaf += 1;
  if (events.some((e) => e.ended.length > 0)) noticed.ended += 1;
  if (end !== null) noticed.end += 1;
  if (returns.length > 0) noticed.returns += 1;
  if (events.length === 0 && end === null && returns.length === 0) noticed.nothing += 1;
}

/**
 * いずれかの年に集約地物として記録されているかどうか。
 * 直轄領は番号が変わるため、存在しなくなる上位領域だけを比べる。
 */
const everAggregate = (root: DomainProject, id: FeatureId): boolean =>
  root.histories.some((h) => h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === id && f.kind === FEATURE_KIND.Aggregate)));

/**
 * 種から 1 例を作って合体し、決まりから外れた箇所を返す（例が作れない・合体前の記録が検査を通らない・
 * 確定が拒否される場合は null）。`carry` は存在しない期間を経て再び存在する主体の扱い方、
 * `absences` はその期間がある世界を使うかどうかの指定。
 */
function violationsOf(seed: number, carry?: CarryAcrossAbsence, absences = false): readonly string[] | null {
  const r = rng(seed);
  let before = buildWorld(r);
  if (absences) before = withAbsences(before, r);
  const ids = idMinter();
  const steps = 2 + int(r, 7);
  for (let i = 0; i < steps; i += 1) before = applyPreOp(before, r, ids) ?? before;
  if (checkConsistency(before, CAL).inconsistencies.length > 0 || directDomainsLeftWithoutExistence(before).length > 0) {
    return null;
  }
  // 材料と対象が選べない場合は除くが、整合した材料で提案を組む途中の予期しない例外は反例として残す。
  const plan = planMerge(before, r, ids, carry);
  if (plan === null) return null;

  const at = plan.year;
  let after: DomainProject;
  try {
    const applied = applyMergeProposal(before, toMergeEditProposal(plan.proposal, y(at)), CAL);
    after = { ...applied, histories: settleVacatedAggregates(before.histories, applied.histories, CAL) };
  } catch (error) {
    // 配置先の上位領域がより新しい年に結果地物の下へ入る形と、より新しい年の配置先の形から直轄領を
    // 作れない形は、確定で拒否されるため除く。
    if (error instanceof MergeParentCycleError || error instanceof AffiliationDirectDomainError) return null;
    throw error;
  }
  const deleted = new Set(plan.proposal.deletedIds.map(String));
  const created = new Set(plan.proposal.createdIds.map(String));
  const targets = new Set(plan.proposal.targetIds.map(String));
  const resultId = String(plan.proposal.resultFeatureId);
  const resultKind = plan.proposal.nextFeatures.find((f) => String(f.id) === resultId)?.kind;
  const goneOf = new Map<string, TimeInterval>(
    planMergeTargetFates(before.histories, plan.proposal.deletedIds, y(at), CAL, carry).map((f) => [String(f.featureId), f.gone]),
  );
  const inGone = (parent: string | null, year: number): boolean => {
    const gone = parent === null ? undefined : goneOf.get(parent);
    return gone !== undefined && insideAny(y(year), [gone], CAL);
  };
  const atMerge = sliceAt(before, at);
  const everAfter = new Set<string>(after.histories.flatMap((h) => h.series.entries.flatMap((e) => e.anchor.snapshot.features.map((f) => String(f.id)))));
  // どの年からも消えた地物。参照の掃除で外す相手である。
  const vanished = new Set<string>(
    before.histories
      .flatMap((h) => h.series.entries.flatMap((e) => e.anchor.snapshot.features.map((f) => String(f.id))))
      .filter((id) => !everAfter.has(id)),
  );

  const out: string[] = [];
  for (const year of boundaryYears(before, after)) {
    const pre = sliceAt(before, year);
    const post = sliceAt(after, year);
    const preStanding = standingAt(before, year);
    const postStanding = standingAt(after, year);
    const ownDomains = [...postStanding.values()].filter((f) => isDirectDomainLeaf(f) && parentOf(f) === resultId);
    if (ownDomains.length > 1) out.push(`${String(year)} 年に、結果地物の直轄領が ${String(ownDomains.length)} 件（1 件以下のはず。原則 6）`);
    out.push(...standingChanges(preStanding, postStanding, year < at, (f) =>
      targets.has(String(f.id)) || created.has(String(f.id)) || (isDirectDomainLeaf(f) && [...targets, resultId].includes(parentOf(f) ?? '')),
    ).map((change) => `${String(year)} 年に${change}`));
    for (const [id, was] of pre) {
      if (targets.has(id)) continue;
      const now = post.get(id);
      const parent = parentOf(was);
      if (year < at) {
        if (now === undefined && was.kind === FEATURE_KIND.Aggregate && vanished.has(id) && !preStanding.has(id)) continue;
        const expected = summaryOf(was, { vanished, present: new Set(preStanding.keys()) });
        if (summaryOf(now) !== expected) out.push(`${String(year)} 年（合体の前の年）の ${id} が変わった`);
        continue;
      }
      if (deleted.has(parent ?? '') && inGone(parent, year)) {
        if (isDirectDomainLeaf(was)) {
          if (now !== undefined && parentOf(now) === parent) out.push(`${String(year)} 年に、消える地物 ${String(parent)} の直轄領 ${id} が残った`);
          const heirs = [...post.values()].filter((f) => isDirectDomainLeaf(f) && parentOf(f) === resultId).length;
          if (atMerge.get(parent ?? '')?.kind === FEATURE_KIND.Aggregate && heirs !== 1) {
            out.push(`${String(year)} 年に、結果地物の直轄領が ${String(heirs)} 件（${id} の土地が入るはず）`);
          }
        } else if (now === undefined) {
          // 下位領域が居ない間だけ自動で消える集約地物は、居なくてよい。
          if (was.kind !== FEATURE_KIND.Aggregate) out.push(`${String(year)} 年の ${id} が居なくなった（結果地物の下のはず）`);
        } else if (parentOf(now) !== resultId) {
          out.push(`${String(year)} 年の ${id} の上位領域が ${String(parentOf(now))}（結果地物 ${resultId} のはず。合体の前は ${String(parent)}）`);
        }
        continue;
      }
      if (now === undefined) {
        if (was.kind !== FEATURE_KIND.Aggregate && !isDirectDomainLeaf(was)) out.push(`${String(year)} 年の ${id} が居なくなった`);
        continue;
      }
      const scrubbed = parentOf(now) === null && parent !== null && !everAfter.has(parent);
      const asPlainFace = parentOf(now) === null && isDirectDomainLeaf(was) && preStanding.has(id) && !isDirectDomainLeaf(preStanding.get(id)!);
      if (parentOf(now) !== parent && !scrubbed && !asPlainFace) {
        out.push(`${String(year)} 年の ${id} の上位領域が ${String(parentOf(now))}（合体の前は ${String(parent)}。書かれたままのはず）`);
      }
    }
  }
  const gainingParent = plan.proposal.nextFeatures.find((f) => String(f.id) === resultId)?.parentId;
  const { emptied: said, removed } = planMergeParentChanges(
    before.histories,
    { targetIds: plan.proposal.targetIds, endingIds: plan.proposal.deletedIds, gainingId: gainingParent, carryAcrossAbsence: carry },
    y(at),
    CAL,
  );
  const lost = existenceDiff(
    existenceIndexOf(before.histories, CAL),
    existenceIndexOf(after.histories, CAL),
    before.histories.map((h) => h.featureId).filter((id) => !deleted.has(String(id)) && everAggregate(before, id)),
  ).filter((change) => change.lost.length > 0);
  const lines = (items: readonly (readonly [FeatureId, readonly TimeInterval[]])[]): string =>
    JSON.stringify(items.map(([id, ivs]) => `${String(id)}:${ivs.map((iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`).join(',')}`).sort());
  const saidLines = lines(said.map((p) => [p.featureId, p.lost]));
  const lostLines = lines(lost.map((c) => [c.featureId, c.lost.map((l) => l.interval)]));
  // どの年にも存在しなくなる上位領域と、その記録が残るかどうか。
  const nowhereSaid = said.flatMap((p) => (p.nowhere === undefined ? [] : [`${String(p.featureId)}:${p.nowhere}`])).sort();
  const nowhereDone = aggregatesGoneBetween(before.histories, after.histories, null, CAL)
    .filter((c) => !deleted.has(String(c.featureId)))
    .map((c) => `${String(c.featureId)}:${c.whole ? NOWHERE_RECORD.Removed : NOWHERE_RECORD.Kept}`)
    .sort();
  if (JSON.stringify(nowhereSaid) !== JSON.stringify(nowhereDone)) {
    out.push(`どの年にも存在しなくなる上位領域の予告 ${JSON.stringify(nowhereSaid)} が、確定した記録 ${JSON.stringify(nowhereDone)} と違う`);
  }
  const cutSaid = removed.map((r) => `${String(r.feature.id)}@${String(r.at.year)}`).sort();
  const cutDone = recordsCut(before.histories, after.histories, deleted);
  if (JSON.stringify(cutSaid) !== JSON.stringify(cutDone)) {
    out.push(`記録を削除する年の予告 ${JSON.stringify(cutSaid)} が、確定した記録 ${JSON.stringify(cutDone)} と違う`);
  }
  if (cutSaid.length > 0) noticed.cut += 1;
  if (said.some((p) => p.nowhere === NOWHERE_RECORD.Removed)) noticed.removed += 1;
  if (said.some((p) => p.nowhere === NOWHERE_RECORD.Kept)) noticed.kept += 1;
  if (said.length > 0) noticed.emptied += 1;
  if (said.some((p) => !p.emptiedAtStart)) noticed.later += 1;
  if (saidLines !== lostLines) out.push(`存在しなくなる上位領域の予告 ${saidLines} が、確定した記録 ${lostLines} と違う`);
  if (resultKind === FEATURE_KIND.Aggregate) {
    const { targetIds, deletedIds } = plan.proposal;
    const planned = planMergeLaterEvents(before.histories, targetIds, deletedIds, y(at), CAL, carry);
    const recorded = recordedLaterEvents(before.histories, after.histories, at, targetIds.map(String), deletedIds.map(String), resultId, CAL, carry === CARRY_ACROSS_ABSENCE.Stop);
    countNoticed(recorded);
    const told = planned.kind === 'ok' ? JSON.stringify(plannedLaterEvents(planned)) : planned.kind;
    // 予告はダイアログで選ぶ上位領域を考慮しないため、選んだ上位領域によって続く末端地物が存在する
    // 区間が変わる形だけは比べない。
    const leaving = (gainingId: FeatureId | undefined): string =>
      JSON.stringify([...planMergeLater(before.histories, targetIds, deletedIds, gainingId, y(at), CAL, carry).leaving]);
    const gainingId = plan.proposal.nextFeatures.find((f) => String(f.id) === resultId)?.parentId;
    if (leaving(gainingId) !== leaving(undefined)) return [...out, ...hierarchyIssues(after).map((issue) => `検査: ${issue}`)];
    if (told !== JSON.stringify(recorded)) out.push(`予告 ${told} が、確定した記録 ${JSON.stringify(recorded)} と違う`);
  }
  for (const issue of hierarchyIssues(after)) out.push(`検査: ${issue}`);
  return out;
}

describe('合体（結合）: 消える地物を上位領域に指す記録は、その地物が居なくなる区間の中だけ結果地物を指す（B262・B77 の州 P）', () => {
  // 7721: 主体 S の州が、より新しい年に戻る別の主体 M の下へ移る年に、結果地物が終わる。19474: 下位領域として続く末端地物が、
  // 結果地物の下の別の地物の下へ移ってから終わる。3000934: 途中の年だけ結果地物（末端地物）の下に属する空の国が、より
  // 新しい年に別の国の下へ移る。
  it.each([7721, 19474, 1131934, 3000934])('予告が外れやすい例（種 %i）', (seed) => {
    expect(violationsOf(seed)).toEqual([]);
  });

  // B1517: 合体で下位領域を失って存在が短くなる集約地物について、予告が確定した記録と違う例
  // （FC_SEED_OFFSET +2・+5・+8 の反例）。664397・643351 は起きない追加を言い、787860 は起きる
  // 終わりを言わない。
  it.each([664397, 643351, 787860])('移される集約地物の存在は、合体の後の存在で予告する（種 %i。B1517）', (seed) => {
    expect(violationsOf(seed)).toEqual([]);
  });

  // B1522: 国 N と州 S の上下が、年によって入れ替わる（0 年は S が N の下、250 年からは N が S の下。
  // FC_SEED_OFFSET +17 の反例）。250 年に N は S の下へ移る。「最上位になる」とは言わない。
  it('上下が年によって入れ替わる 2 つの地物でも、移る先を言う（種 535616。B1522）', () => {
    expect(violationsOf(535616)).toEqual([]);
  });

  // B1523: 国 R は、記録では 200 年から結果地物の直下へ移るが、唯一の州が結合に入るので、300 年まで存在しない。
  // 300 年には、別の下位領域の下にまた現れる（FC_SEED_OFFSET +48 の反例）。結合で移された下位領域ではない。
  it('結果地物の直下に一度も存在しない集約地物の追加は言わない（種 907858。B1523）', () => {
    expect(violationsOf(907858)).toEqual([]);
  });

  // 結果地物が 1 枚の面のまま続く年に存在しない国の記録を切る形は、でたらめな列ではまれ。
  it.each([9005699, 9006686])('国の記録を削除する年を言う（種 %i。B259）', (seed) => {
    const cut = noticed.cut;
    expect(violationsOf(seed)).toEqual([]);
    expect(noticed.cut).toBe(cut + 1);
  });

  it('主体に選んだ別の国の直轄領も、結果地物の 1 つの直轄領にまとまる（種 117055。B254）', () => {
    expect(violationsOf(117055)).toEqual([]);
  });

  // 1971942: 国 R は、合体した 150 年にできた州だけを下位領域に持つ。合体でどの年にも存在しなくなり、存在しなかった
  // より古い年の記録も一緒に無くなる。
  it('合体の前から存在しなかった年の国の記録が、国ごと無くなっても、画面が読む姿は変わらない（種 1971942）', () => {
    expect(violationsOf(1971942)).toEqual([]);
  });

  // 主体（1 枚の面から集約地物に変わった地物）が終了した年より新しい年の直轄領。主体の集約地物の記録が合体（結合）で
  // 無くなっても、面として残る。
  it.each([161993, 716258])('主体が終わった後の年に、直轄領だった土地が最上位の面として残る（種 %i）', (seed) => {
    expect(violationsOf(seed)).toEqual([]);
  });

  it('でたらめな操作の列の後の合体で、決まりから外れる所が無い', () => {
    let checked = 0;
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_000_000 }), (seed) => {
        const violations = violationsOf(seed);
        if (violations === null) return;
        checked += 1;
        expect(violations).toEqual([]);
      }),
      { numRuns: 1500 },
    );
    // 例の半分ほどは、合体の提案が作れないか、合体の前の記録が検査を通らないので見ない。
    expect(checked).toBeGreaterThan(300);
    // 主体の終わりと結果地物の終わり等が実際に発生していることを見る。直轄領の形の変化と主体の戻りは、
    // この世界では少ない。
    for (const count of [noticed.ended, noticed.nothing, noticed.emptied, noticed.removed, noticed.later]) expect(count).toBeGreaterThan(20);
    expect(noticed.end).toBeGreaterThan(0);
  });
});

describe('合体（結合）: 存在しない期間の後に再び存在する主体を、元の地物として残す（B389・B558）', () => {
  /**
   * 2 つの選択で合体した記録と、選択肢を出すかどうかを返す（例が作れない・どちらかの確定が拒否される場合は null）。
   */
  function bothChoices(seed: number) {
    const commit = (carry: CarryAcrossAbsence) => {
      const r = rng(seed);
      let before = withAbsences(buildWorld(r), r);
      const ids = idMinter();
      const steps = 2 + int(r, 7);
      for (let i = 0; i < steps; i += 1) before = applyPreOp(before, r, ids) ?? before;
      if (checkConsistency(before, CAL).inconsistencies.length > 0) return null;
      const plan = planMerge(before, r, ids, carry);
      if (plan === null) return null;
      const { targetIds, deletedIds } = plan.proposal;
      return {
        after: applyMergeProposal(before, toMergeEditProposal(plan.proposal, y(plan.year)), CAL),
        asks: planMergeAbsenceCrossings(before.histories, targetIds, deletedIds, y(plan.year), CAL).length > 0,
      };
    };
    try {
      const stop = commit(CARRY_ACROSS_ABSENCE.Stop);
      const carry = commit(CARRY_ACROSS_ABSENCE.Carry);
      return stop === null || carry === null ? null : { stop: stop.after, carry: carry.after, asks: stop.asks };
    } catch (error) {
      if (error instanceof MergeParentCycleError || error instanceof AffiliationDirectDomainError) return null;
      throw error;
    }
  }
  const standingLines = (root: DomainProject, years: readonly number[]): readonly string[] =>
    years.map((year) => {
      const standing = standingAt(root, year);
      const parentIn = (f: Feature): string => (standing.has(parentOf(f) ?? '') ? parentOf(f)! : '-');
      return `${String(year)}: ${[...standing].map(([id, f]) => `${id}^${parentIn(f)}`).sort().join(' ')}`;
    });

  // 1505846: 国 R と末端地物 t1 を 50 年に合体する。R は 150 年で終わり、t1 は 125 年に形を失って 225 年に再び存在する。
  it('下位領域として続く末端地物が形を失って再び存在するなら、結果地物は終わらない（種 1505846）', () => {
    expect(violationsOf(1505846, CARRY_ACROSS_ABSENCE.Carry, true)).toEqual([]);
  });

  // 608672: 国 M の州が 100 年に集約地物へ変わり、下位領域が無いので存在しなくなる（国 R は続く）。
  // 47220: 続く末端地物 t1 が、100 年から国 R の下へ移り、150 年に終わる。R の分としては言わない。
  it.each([608672, 47220])('主体の終わりの予告が、確定した記録と同じ主体を言う（種 %i）', (seed) => {
    for (const carry of [CARRY_ACROSS_ABSENCE.Stop, CARRY_ACROSS_ABSENCE.Carry]) expect(violationsOf(seed, carry, true)).toEqual([]);
  });

  // B1517: 同じ形で、存在しない期間の後に再び存在する主体を残す選択の例
  // （FC_SEED_OFFSET +7・+9 の反例）。1971661 は起きる終わりを言わず、763311 は追加の年を早く言う。
  it.each([1971661, 763311])('移される集約地物の存在は、合体の後の存在で予告する（種 %i。B1517）', (seed) => {
    expect(violationsOf(seed, CARRY_ACROSS_ABSENCE.Carry, true)).toEqual([]);
  });

  // 1708711: 別の国 t3 の直轄領が、国 R の直轄領と 1 つにまとまって新しい番号になり、150 年に終わる
  // （FC_SEED_OFFSET +62 の反例）。元の番号は確定した記録に残らないが、土地は結果地物から外れる。
  it.each([CARRY_ACROSS_ABSENCE.Stop, CARRY_ACROSS_ABSENCE.Carry])('まとめた別の国の直轄領が終わる年を言う（種 1708711、%s）', (carry) => {
    expect(violationsOf(1708711, carry, true)).toEqual([]);
  });

  // B1521: 末端地物 t5 は結果地物の中で 150 年に終わり、175 年に結果地物の中へ戻る。200 年に別の国へ移って
  // 250 年に終わり、300 年にまた現れる（FC_SEED_OFFSET +13 の反例）。300 年は合体による戻りではない。
  it('結果地物の中へ一度戻った末端地物の、その後の再登場は、戻りと言わない（種 1061315。B1521）', () => {
    expect(violationsOf(1061315, CARRY_ACROSS_ABSENCE.Carry, true)).toEqual([]);
  });

  it('B559 州の予告を再現（種18）', () => {
    expect(violationsOf(18, CARRY_ACROSS_ABSENCE.Stop, true)).toEqual([]);
  });

  it.each([CARRY_ACROSS_ABSENCE.Stop, CARRY_ACROSS_ABSENCE.Carry])('でたらめな操作の列の後の合体で、決まりから外れる所が無い（%s）', (carry) => {
    let checked = 0;
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_000_000 }), (seed) => {
        const violations = violationsOf(seed, carry, true);
        if (violations === null) return;
        checked += 1;
        expect(violations).toEqual([]);
      }),
      { numRuns: 1000 },
    );
    expect(checked).toBeGreaterThan(200);
  });

  it('選択を出すのは、2 つの選択で存在する地物かその上位領域が変わるときだけ', () => {
    const seen = { asks: 0, same: 0 };
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_000_000 }), (seed) => {
        const both = bothChoices(seed);
        if (both === null) return;
        const years = boundaryYears(both.stop, both.carry);
        const differs = JSON.stringify(standingLines(both.stop, years)) !== JSON.stringify(standingLines(both.carry, years));
        expect(both.asks, `種 ${String(seed)}`).toBe(differs);
        seen[both.asks ? 'asks' : 'same'] += 1;
      }),
      { numRuns: 1000 },
    );
    expect(seen.asks).toBeGreaterThan(5);
    expect(seen.same).toBeGreaterThan(200);
  });
});
