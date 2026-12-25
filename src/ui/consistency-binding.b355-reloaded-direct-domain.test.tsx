// B355: 集約地物の開始年を往復させる、または形を無くした記録の開始年を後ろへ動かしてからその歴史の錨を削除すると、
// 2 手目の後に下位領域の一覧が食い違っていた。上位領域が居なくなる年にも直轄領の記録は切らないので、上位領域が再び載る
// 年には直轄領もそのまま居る（`interval-edit.ts` の `coreEdit`）。
//
// ここでは画面と同じ道（存続期間の編集の束ね `createLiveIntervalBinding`）で、2 手目の後に保存の前の確認も、開き直した
// 後の読み込みの検査も何も言わないことと、戻った直轄領がほかの面情報と重なるときは確定せずに競合解決を聞くことを固定する。
// 見本も画面と同じ道で作る: 所属変更は本物の束ね `createLiveAffiliationBinding`、形を無くすのは確定の関数
// `applyEditProposal`（削除の写し）。
//
//   npx vitest run src/ui/consistency-binding.b355-reloaded-direct-domain.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { parentExisting } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { FEATURE_KIND, isDirectDomainLeaf, type Feature } from '../domain/feature';
import { createIdGeneratorState } from '../domain/id-generator';
import { asRingId, asVertexId, type AnchorId, type FeatureId } from '../domain/ids';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { checkConsistency } from '../domain/persistence/consistency';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, projectsEqual, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import type { Vertex } from '../domain/vertex';
import { createLiveAffiliationBinding } from './consistency-binding';
import { createLiveIntervalBinding, previewAnchorIntervalForRoot } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { featuresAt, verticesAt } from './live-lookup';
import { buildChangeStartIntent, buildDeleteAnchorIntent, type AnchorIntervalEditIntent } from './property/index';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

function hist(id: string, year: number, features: readonly Feature[], vertices: readonly Vertex[], end: number | null = null): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: [createAnchorEntry(anchorOf(`anc-${id}-${String(year)}`, features, vertices), Y(year), end === null ? null : Y(end))],
    },
  };
}

/**
 * 末端地物 B と、その隣の面情報 A（どちらも 0 年から最上位）。2500 年に A を B の下へ移し（B は 2500 年から集約地物で、
 * 下位領域は A と直轄領）、1500 年に B の形を無くした記録。
 */
function material(): DomainRoot {
  const b = leafTile('B', 0, 0, 20, 10);
  const a = leafTile('A', 20, 0, 10, 10, undefined, [b]);
  const root: DomainRoot = {
    histories: [hist('B', 0, [b.feature], b.vertices), hist('A', 0, [a.feature], a.vertices)],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
  const t = Y(2500);
  const built = buildAffiliationProposalForTargets(featuresAt(root, t), [fid('A')], parentExisting(fid('B')), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: verticesAt(root, t),
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(built)}`);
  let n = 0;
  const moved = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`av-${String((n += 1))}`),
    nextRingId: () => asRingId(`ar-${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(built.proposal, t));
  if (moved.status !== PROCESS_STATUS.Committed) throw new Error(`所属変更が確定しなかった: ${JSON.stringify(moved)}`);
  return vanishedAt(moved.state, 1500);
}

/** B の形を `year` 年に無くした記録。 */
function vanishedAt(root: DomainRoot, year: number): DomainRoot {
  return applyEditProposal(root, createEditProposal(fid('B'), Y(year), { vertices: [], deletedFeatureId: fid('B') }), calendar);
}

/** B の直轄領の id（3000 年の記録から引く）。 */
function directDomainIdOf(root: DomainRoot, year: number): FeatureId {
  const found = featuresAt(root, Y(year)).find((f) => f.parentId === fid('B') && isDirectDomainLeaf(f));
  if (found === undefined) throw new Error(`${String(year)} 年に B の直轄領が居ない`);
  return found.id;
}

function startInterval(root: DomainRoot, intent: AnchorIntervalEditIntent) {
  let n = 0;
  return createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`iv-${String((n += 1))}`),
    nextRingId: () => asRingId(`ir-${String((n += 1))}`),
  }).start(intent);
}

/** 画面と同じ道（存続期間の編集の束ね）で確定した記録。押す前の空打ちは確定と同じ記録を返す。 */
function commitInterval(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const started = startInterval(root, intent);
  if (!started.ok) throw new Error(`組み立てが断った: ${started.reason.code}`);
  if (started.result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${started.result.status}`);
  expect(projectsEqual(started.result.command.undo(started.result.state).state, root)).toBe(true);
  const preview = previewAnchorIntervalForRoot(root, intent);
  expect(preview.ok && projectsEqual(preview.finalState, started.result.state)).toBe(true);
  return started.result.state;
}

function reopened(root: DomainRoot): DomainRoot {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

function anchorIdOf(root: DomainRoot, id: string, year: number): AnchorId {
  const entry = root.histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

/** `year` 年の `id` の下位領域の一覧（記録に書かれた並び）。居なければ null。 */
function listAt(root: DomainRoot, id: string, year: number): string[] | null {
  const f = featuresAt(root, Y(year)).find((x) => x.id === fid(id));
  if (f === undefined) return null;
  return f.kind === FEATURE_KIND.Aggregate ? f.childIds.map(String).sort() : [];
}

/** `year` 年に `id` を所属に書いている地物（実際の下位領域）。 */
function actualAt(root: DomainRoot, id: string, year: number): string[] {
  return featuresAt(root, Y(year))
    .filter((f) => f.parentId === fid(id))
    .map((f) => String(f.id))
    .sort();
}

const issuesOf = (root: DomainRoot): unknown[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => [i.detail, i.featureIds.map(String), i.atTime?.year]);
const preSaveOf = (root: DomainRoot): unknown[] =>
  checkBeforeSave(root, calendar).map((p) => [p.kind, String(p.featureId), p.atTime?.year, p.relatedIds?.map(String)]);

/** 保存の前の確認も、開き直した後の読み込みの検査も何も言わない。 */
function expectQuiet(root: DomainRoot): void {
  expect(preSaveOf(root)).toEqual([]);
  expect(issuesOf(root)).toEqual([]);
  const again = reopened(root);
  expect(projectsEqual(again, root)).toBe(true);
  expect(issuesOf(again)).toEqual([]);
}

/** 地物の系列。 */
const seriesOf = (root: DomainRoot, id: FeatureId) => root.histories.find((h) => h.featureId === id)?.series;

describe('B355: 集約地物が再び載る年に、直轄領も戻る（画面と同じ道）', () => {
  it('見本は食い違いを持たず、B は 2500 年から集約地物で、下位領域は A と直轄領', () => {
    const root = material();
    expectQuiet(root);
    const dd = String(directDomainIdOf(root, 2500));
    expect(listAt(root, 'B', 2500)).toEqual(['A', dd].sort());
    expect(listAt(root, 'B', 2000)).toBeNull();
    expect(listAt(root, 'B', 1000)).toEqual([]);
  });

  it('例 1: 集約地物の開始年を 3000 年へ動かしてから 2500 年へ戻すと、直轄領も 2500 年から居て、元の記録に戻る', () => {
    const root = material();
    const dd = directDomainIdOf(root, 2500);
    const moved = commitInterval(root, buildChangeStartIntent(fid('B'), anchorIdOf(root, 'B', 2500), Y(3000)));
    expectQuiet(moved);
    // 直轄領の記録は切らず、2600 年に存在しないだけ。
    expect(seriesOf(moved, dd)).toEqual(seriesOf(root, dd));
    expect(featuresAt(moved, Y(2600)).some((f) => f.id === dd)).toBe(false);
    const back = commitInterval(moved, buildChangeStartIntent(fid('B'), anchorIdOf(moved, 'B', 3000), Y(2500)));
    expectQuiet(back);
    for (const year of [2500, 2600, 2999, 3000, 3500]) {
      expect([year, listAt(back, 'B', year)]).toEqual([year, ['A', String(dd)].sort()]);
      expect([year, actualAt(back, 'B', year)]).toEqual([year, ['A', String(dd)].sort()]);
    }
    expect(projectsEqual(back, root)).toBe(true);
  });

  it('例 2: 形を無くした記録（3000 年）の開始年を 2700 年へ動かしてからその歴史の錨を削除すると、直轄領は 2700 年からも 3000 年からも居る', () => {
    const root = vanishedAt(material(), 3000);
    const dd = directDomainIdOf(root, 2500);
    expectQuiet(root);
    const moved = commitInterval(root, buildChangeStartIntent(fid('B'), anchorIdOf(root, 'B', 3000), Y(2700)));
    expectQuiet(moved);
    expect(seriesOf(moved, dd)).toEqual(seriesOf(root, dd));
    expect(listAt(moved, 'B', 2700)).toBeNull();
    // B が居なくなる年からは、記録はそのままで、ふつうの最上位の地物として居る。
    expect(featuresAt(moved, Y(2700)).filter((f) => f.id === dd).map((f) => [isDirectDomainLeaf(f), f.parentId])).toEqual([[false, undefined]]);
    const deleted = commitInterval(moved, buildDeleteAnchorIntent(fid('B'), anchorIdOf(moved, 'B', 2700)));
    expectQuiet(deleted);
    for (const year of [2500, 2699, 2700, 3000, 3500]) {
      expect([year, listAt(deleted, 'B', year)]).toEqual([year, ['A', String(dd)].sort()]);
      expect([year, actualAt(deleted, 'B', year)]).toEqual([year, ['A', String(dd)].sort()]);
    }
  });

  it('戻った直轄領が、その年に居るほかの面情報と重なるなら、確定せずに競合解決を聞く', () => {
    const root = material();
    const moved = commitInterval(root, buildChangeStartIntent(fid('B'), anchorIdOf(root, 'B', 2500), Y(3000)));
    // B と直轄領の居ない 2600〜2900 年に、直轄領の土地の中に居る面情報 X。
    const x = leafTile('X', 5, 2, 5, 5);
    const withX: DomainRoot = { ...moved, histories: [...moved.histories, hist('X', 2600, [x.feature], x.vertices, 2900)] };
    expectQuiet(withX);
    const started = startInterval(withX, buildChangeStartIntent(fid('B'), anchorIdOf(withX, 'B', 3000), Y(2500)));
    if (!started.ok) throw new Error(`組み立てが断った: ${started.reason.code}`);
    expect(started.result.status).toBe(PROCESS_STATUS.ConflictsPending);
  });
});
