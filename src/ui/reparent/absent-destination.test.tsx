// その年に存在しない集約地物（記録はあるが下位領域が居ない）を、所属変更の行き先に選べる（問 2 の段 Q2-11a。所有者の
// 答え 2026-12-11「出す。地図に居ないことが分かる添え書きを付ける。選ぶと、移した年からその集約地物が存在する」）。
//
// 国 R の省 1〜3 が 1949 年に全部 P の下へ移り、R の記録は切れずに続いている形（自動の消滅を記録に書かない形。今の
// 確定はまだ R の記録を切るので、材料は記録を手で組む）。1955 年を見ると R は地図・一覧に居ない。省 3 を所属変更フローで
// R の下へ移すと、R は 1955 年から存在する。
//
// 確定は画面と同じ道（道具 `useReparentTool` → 提案 → 本物の束ね `createLiveAffiliationBinding`）を通す。
//
//   npx vitest run src/ui/reparent/absent-destination.test.tsx

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import {
  destinationCandidateFeatures,
  featuresWithDestination,
  isLegalNewParent,
} from '../../domain/affiliation/candidates';
import {
  CREATE_TERMINAL,
  parentCreateWithTerminal,
  parentExisting,
  parentNone,
  type ParentDecision,
} from '../../domain/affiliation/decision';
import { aggregatesEmptiedByMove, planEmptiedParents } from '../../domain/affiliation/emptied-parents';
import { CARRY_DESTINATION, planParentCarry } from '../../domain/affiliation/parent-carry';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { absentAggregates, existenceIndexOf, existenceIntervals } from '../../domain/hierarchy/existence';
import { buildForest } from '../../domain/hierarchy/forest';
import { checkHierarchyOverTime } from '../../domain/persistence/consistency';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  projectsEqual,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, recordedFeaturesAt, verticesAt } from '../live-lookup';

import { reparentCarryNotice } from './carry-notice';
import { REPARENT_FLOW, useReparentTool } from './useReparentTool';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

function own(id: string, records: ReadonlyArray<readonly [number, Feature, readonly Vertex[]]>): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, feature, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, [feature], vertices), Y(start), null),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

/** 国 R の省 1〜3 が 1949 年に全部 P の下へ移った後も、R の記録が続いている形。P にはもとからの省 PA が居る。 */
function republic(): DomainProject {
  const s = (n: number, parent: string) => leafTile(`S${String(n)}`, n * 10, 0, 10, 10, parent);
  const pa = leafTile('PA', 0, 20, 10, 10, 'P');
  return project([
    own('R', [
      [1900, aggregate('R', ['S1', 'S2', 'S3']), []],
      [1949, aggregate('R', []), []],
    ]),
    own('P', [
      [1900, aggregate('P', ['PA']), []],
      [1949, aggregate('P', ['PA', 'S1', 'S2', 'S3']), []],
    ]),
    own('PA', [[1900, pa.feature, pa.vertices]]),
    ...[1, 2, 3].map((n) =>
      own(`S${String(n)}`, [
        [1900, s(n, 'R').feature, s(n, 'R').vertices],
        [1949, s(n, 'P').feature, s(n, 'P').vertices],
      ]),
    ),
  ]);
}

/** P（存在）＞ B（存在しない）＞ A（存在しない）。P の下の末端地物は L だけ。 */
function nested(): DomainProject {
  const l = leafTile('L', 0, 0, 10, 10, 'P');
  return project([
    own('P', [[1900, aggregate('P', ['L', 'B']), []]]),
    own('B', [[1900, aggregate('B', ['A'], 'P'), []]]),
    own('A', [[1900, aggregate('A', [], 'B'), []]]),
    own('L', [[1900, l.feature, l.vertices]]),
  ]);
}

/**
 * 連合 P（存在）の下に、1500 年から 2500 年まで下位領域が無くて存在しない国 R・Q と、州 S・S2 が居る。P の外に、
 * 最上位の末端地物 A と、国 T（州 TT）。
 */
function union(): DomainProject {
  const f = leafTile('F', 0, 0, 5, 5, 'R');
  const g = leafTile('G', 10, 0, 5, 5, 'R');
  const h = leafTile('H', 20, 0, 5, 5, 'Q');
  const j = leafTile('J', 30, 0, 5, 5, 'Q');
  const s = leafTile('S', 40, 0, 5, 5, 'P');
  const s2 = leafTile('S2', 50, 0, 5, 5, 'P');
  const a = leafTile('A', 60, 0, 5, 5);
  const tt = leafTile('TT', 70, 0, 5, 5, 'T');
  const until1500 = (id: string, tile: ReturnType<typeof leafTile>): FeatureHistory => ({
    featureId: fid(id),
    series: { entries: [createAnchorEntry(anchorOf(`anc-${id}-1000`, [tile.feature], tile.vertices), Y(1000), Y(1500))] },
  });
  return project([
    until1500('F', f),
    own('G', [[2500, g.feature, g.vertices]]),
    until1500('H', h),
    own('J', [[2500, j.feature, j.vertices]]),
    own('S', [[1000, s.feature, s.vertices]]),
    own('S2', [[1000, s2.feature, s2.vertices]]),
    own('A', [[1000, a.feature, a.vertices]]),
    own('TT', [[1000, tt.feature, tt.vertices]]),
    own('P', [[1000, aggregate('P', ['R', 'Q', 'S', 'S2']), []]]),
    own('R', [
      [1000, aggregate('R', ['F'], 'P'), []],
      [1500, aggregate('R', [], 'P'), []],
      [2500, aggregate('R', ['G'], 'P'), []],
    ]),
    own('Q', [
      [1000, aggregate('Q', ['H'], 'P'), []],
      [1500, aggregate('Q', [], 'P'), []],
      [2500, aggregate('Q', ['J'], 'P'), []],
    ]),
    own('T', [[1000, aggregate('T', ['TT']), []]]),
  ]);
}

function idsAt(root: DomainProject, year: number): string[] {
  return featuresAt(root, Y(year)).map((f) => String(f.id));
}

function at(root: DomainProject, year: number, id: string): Feature | undefined {
  return featuresAt(root, Y(year)).find((f) => String(f.id) === id);
}

/**
 * データ整合性チェック（年ごと・年をまたぐ所属）と、保存の前の確認が言うこと。
 */
function said(root: DomainProject): string[] {
  const line = (i: { detail?: string; featureIds: readonly unknown[]; atTime?: { year: number } }): string =>
    `${String(i.detail)}|${i.featureIds.map(String).join(',')}|${String(i.atTime?.year)}`;
  return [
    ...checkConsistency(root, calendar).inconsistencies.map((i) => `開くとき: ${line(i)}`),
    ...checkHierarchyOverTime(root.histories, calendar).map((i) => `年をまたぐ所属: ${line(i)}`),
    ...checkBeforeSave(root, calendar).map((p) => `保存の前: ${JSON.stringify(p)}`),
  ].sort();
}

/** 保存 → 開き直し。 */
function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

/**
 * 確定の後の記録 `next` について、3 つの検査の指摘が確定の前 `before` より増えず、保存して開き直しても同じ記録で、
 * 開いたときの指摘も増えない（開き直すと修復を聞かれる形を作らない。問 19）。
 */
function expectNoNewComplaints(before: DomainProject, next: DomainProject): void {
  const was = said(before);
  expect(said(next).filter((l) => !was.includes(l))).toEqual([]);
  const reopened = reopen(next);
  expect(projectsEqual(reopened, next)).toBe(true);
  expect(said(reopened).filter((l) => !was.includes(l))).toEqual([]);
}

/** `year` 年を見ている道具（画面と同じ口をつなぐ）。確定した記録は `state()` で読む。 */
function mountTool(initial: DomainProject, year: number) {
  let root: DomainRoot = initial;
  let last: ProcessResult<DomainRoot> | null = null;
  const binding = createLiveAffiliationBinding({ getRoot: () => root });
  const hook = renderHook(() =>
    useReparentTool<DomainRoot>({
      resolveFeatures: () => featuresAt(root, Y(year)),
      resolveRecordedFeatures: () => recordedFeaturesAt(root, Y(year)),
      resolveStore: () => verticesAt(root, Y(year)),
      resolveReservedIds: () => collectRawIds(root),
      anchorTime: () => Y(year),
      startProcess: (proposal) => {
        last = binding.startProcess(proposal);
        if (last.status === PROCESS_STATUS.Committed) root = last.state;
        return last;
      },
    }),
  );
  return { hook, state: () => root, last: () => last };
}

describe('所属変更: その年に存在しない集約地物を行き先に選べる', () => {
  it('1955 年に R は地図・一覧に居ないが、行き先の候補の母集団には居て、選べると判定される', () => {
    const root = republic();
    expect(idsAt(root, 1940)).toContain('R');
    expect(idsAt(root, 1955)).not.toContain('R');
    const existing = featuresAt(root, Y(1955));
    const absent = absentAggregates(recordedFeaturesAt(root, Y(1955)));
    expect(absent.map((f) => String(f.id))).toEqual(['R']);
    const forest = buildForest(destinationCandidateFeatures(existing, absent));
    expect(isLegalNewParent(forest, fid('S3'), fid('R'))).toEqual({ ok: true });
  });

  it('1955 年に省 3 を R の下へ移すと確定し、R は 1955 年から存在する', () => {
    const root = republic();
    const tool = mountTool(root, 1955);
    act(() => tool.hook.result.current.start());
    act(() => tool.hook.result.current.setTargets([fid('S3')]));
    let accepted = false;
    act(() => {
      accepted = tool.hook.result.current.confirmWith(parentExisting(fid('R')));
    });
    expect(tool.hook.result.current.message).toBeNull();
    expect(accepted).toBe(true);
    expect(tool.last()?.status).toBe(PROCESS_STATUS.Committed);
    expect(tool.hook.result.current.flow).toBe(REPARENT_FLOW.PickTarget);

    const next = tool.state();
    // 移した年から R が居て、省 3 はその下。省 1・2 は P の下のまま。
    expect(idsAt(next, 1955)).toContain('R');
    expect(at(next, 1955, 'S3')?.parentId).toBe(fid('R'));
    expect(at(next, 1955, 'S1')?.parentId).toBe(fid('P'));
    expect(at(next, 1955, 'S2')?.parentId).toBe(fid('P'));
    const r = at(next, 1955, 'R');
    expect(r?.kind === 'aggregate' ? r.childIds.map(String) : null).toEqual(['S3']);
    const p = at(next, 1955, 'P');
    expect(p?.kind === 'aggregate' ? p.childIds.map(String).sort() : null).toEqual(['PA', 'S1', 'S2']);
    // 1949 年から 1955 年の手前までは、今までどおり居ない。
    expect(idsAt(next, 1954)).not.toContain('R');
    expect(at(next, 1954, 'S3')?.parentId).toBe(fid('P'));
    const intervals = existenceIntervals(existenceIndexOf(next.histories, calendar), fid('R'));
    expect(intervals.map((iv) => [iv.start.year, iv.end?.year ?? null])).toEqual([
      [1900, 1949],
      [1955, null],
    ]);
    // データ整合性チェック・保存の前の確認の指摘は増えず、保存して開き直しても同じ。
    expectNoNewComplaints(root, next);
  });

  it('新しく作る上位領域の置き場にも選べる（R の下に新しい上位領域を作り、省 3 をその下へ）', () => {
    const root = republic();
    const tool = mountTool(root, 1955);
    act(() => tool.hook.result.current.start());
    act(() => tool.hook.result.current.setTargets([fid('S3')]));
    let accepted = false;
    act(() => {
      accepted = tool.hook.result.current.confirmWith(
        parentCreateWithTerminal({ name: '新しい道' }, { kind: CREATE_TERMINAL.ExistingTop, topId: fid('R') }),
      );
    });
    expect(tool.hook.result.current.message).toBeNull();
    expect(accepted).toBe(true);
    const next = tool.state();
    expect(idsAt(next, 1955)).toContain('R');
    const created = at(next, 1955, 'S3')?.parentId;
    expect(created).toBeDefined();
    expect(featuresAt(next, Y(1955)).find((f) => f.id === created)?.parentId).toBe(fid('R'));
    expectNoNewComplaints(root, next);
  });

  it('行き先の上の存在しない集約地物も一緒に読むので、その上の存在する上位領域を「下位領域を全て失う」と数えない', () => {
    const root = nested();
    const existing = featuresAt(root, Y(1950));
    const absent = absentAggregates(recordedFeaturesAt(root, Y(1950)));
    expect(existing.map((f) => String(f.id)).sort()).toEqual(['L', 'P']);
    expect(absent.map((f) => String(f.id)).sort()).toEqual(['A', 'B']);
    const features = featuresWithDestination(existing, recordedFeaturesAt(root, Y(1950)), fid('A'));
    expect(features.map((f) => String(f.id)).sort()).toEqual(['A', 'B', 'L', 'P']);
    expect(aggregatesEmptiedByMove(features, [fid('L')], fid('A'))).toEqual([]);

    const tool = mountTool(root, 1950);
    act(() => tool.hook.result.current.start());
    act(() => tool.hook.result.current.setTargets([fid('L')]));
    let accepted = false;
    act(() => {
      accepted = tool.hook.result.current.confirmWith(parentExisting(fid('A')));
    });
    expect(tool.hook.result.current.message).toBeNull();
    expect(accepted).toBe(true);
    const next = tool.state();
    // P ＞ B ＞ A ＞ L。P の記録は切れず、B・A は 1950 年から存在する。
    expect(idsAt(next, 1950).sort()).toEqual(['A', 'B', 'L', 'P']);
    expect(idsAt(next, 1940).sort()).toEqual(['L', 'P']);
    expect(at(next, 1950, 'L')?.parentId).toBe(fid('A'));
    expect(at(next, 1950, 'A')?.parentId).toBe(fid('B'));
    expect(at(next, 1950, 'B')?.parentId).toBe(fid('P'));
    expect(at(next, 2000, 'P')).toBeDefined();
    expectNoNewComplaints(root, next);
  });

  it('同じ連合 P の中で、国 N の最後の州を存在しない国の下へ移すと、N だけが存在しなくなり、P は行き先を下位領域に持って残る', () => {
    const l = leafTile('L', 0, 0, 10, 10, 'N');
    const root = project([
      own('P', [
        [1900, aggregate('P', ['N', 'B']), []],
        [1970, aggregate('P', ['N', 'B']), []],
      ]),
      own('N', [[1900, aggregate('N', ['L'], 'P'), []]]),
      own('B', [[1900, aggregate('B', ['A'], 'P'), []]]),
      own('A', [[1900, aggregate('A', [], 'B'), []]]),
      own('L', [[1900, l.feature, l.vertices]]),
    ]);
    const tool = mountTool(root, 1950);
    act(() => tool.hook.result.current.start());
    act(() => tool.hook.result.current.setTargets([fid('L')]));
    act(() => {
      tool.hook.result.current.confirmWith(parentExisting(fid('A')));
    });
    expect(tool.hook.result.current.message).toBeNull();
    const next = tool.state();
    const destination = { kind: CARRY_DESTINATION.Existing, parentId: fid('A') } as const;
    const carry = planParentCarry(root.histories, [fid('L')], destination, Y(1950), calendar);
    expect(planEmptiedParents(root.histories, carry, destination, Y(1950), calendar).map((p) => p.featureId)).toEqual([fid('N')]);
    // N の記録は切らない（下位領域の一覧だけが空になり、1950 年から存在しないと読む）。連合 P の記録は、N を一覧に
    // 載せたまま変わらない。P は 2000 年にも居る。
    expect(next.histories.find((h) => h.featureId === fid('P'))).toBe(root.histories.find((h) => h.featureId === fid('P')));
    expect(at(next, 1950, 'N')).toBeUndefined();
    expect(idsAt(next, 1940).sort()).toEqual(['L', 'N', 'P']);
    for (const year of [1950, 2000]) expect(idsAt(next, year).sort()).toEqual(['A', 'B', 'L', 'P']);
    expectNoNewComplaints(root, next);
  });

  it('行き先の上の存在しない集約地物が、選んでいない存在しない集約地物も下位領域に持つとき、その記録は変わらない', () => {
    // P（存在）＞ B（存在しない）＞ A・X（どちらも存在しない）。L を A へ移す。B の記録（子の並び [A, X]）はそのまま。
    const l = leafTile('L', 0, 0, 10, 10, 'P');
    const root = project([
      own('P', [[1900, aggregate('P', ['L', 'B']), []]]),
      own('B', [[1900, aggregate('B', ['A', 'X'], 'P'), []]]),
      own('A', [[1900, aggregate('A', [], 'B'), []]]),
      own('X', [[1900, aggregate('X', [], 'B'), []]]),
      own('L', [[1900, l.feature, l.vertices]]),
    ]);
    const historyOf = (r: DomainProject, id: string) => r.histories.find((h) => h.featureId === fid(id));
    const tool = mountTool(root, 1950);
    act(() => tool.hook.result.current.start());
    act(() => tool.hook.result.current.setTargets([fid('L')]));
    act(() => {
      tool.hook.result.current.confirmWith(parentExisting(fid('A')));
    });
    expect(tool.hook.result.current.message).toBeNull();
    expect(tool.last()?.status).toBe(PROCESS_STATUS.Committed);
    const next = tool.state();
    expect(idsAt(next, 1950).sort()).toEqual(['A', 'B', 'L', 'P']);
    expect(historyOf(next, 'B')).toBe(historyOf(root, 'B'));
    expect(historyOf(next, 'X')).toBe(historyOf(root, 'X'));
    expectNoNewComplaints(root, next);
  });

  it('行き先の上の存在する上位領域の記録は変わらない（子の並びの写しの順が、記録のままになる）', () => {
    // P（存在）＞ R（存在しない）・S。R の系列は S より前に並ぶ。最上位の L を、P の錨の年でない 1950 年に R へ移す。
    const s = leafTile('S', 0, 0, 10, 10, 'P');
    const l = leafTile('L', 20, 0, 10, 10);
    const root = project([
      own('R', [[1900, aggregate('R', [], 'P'), []]]),
      own('P', [[1900, aggregate('P', ['R', 'S']), []]]),
      own('S', [[1900, s.feature, s.vertices]]),
      own('L', [[1900, l.feature, l.vertices]]),
    ]);
    const historyOf = (r: DomainProject, id: string) => r.histories.find((h) => h.featureId === fid(id));
    const tool = mountTool(root, 1950);
    act(() => tool.hook.result.current.start());
    act(() => tool.hook.result.current.setTargets([fid('L')]));
    act(() => {
      tool.hook.result.current.confirmWith(parentExisting(fid('R')));
    });
    expect(tool.hook.result.current.message).toBeNull();
    expect(tool.last()?.status).toBe(PROCESS_STATUS.Committed);
    const next = tool.state();
    expect(idsAt(next, 1950).sort()).toEqual(['L', 'P', 'R', 'S']);
    expect(historyOf(next, 'P')).toBe(historyOf(root, 'P'));
    expect(historyOf(next, 'S')).toBe(historyOf(root, 'S'));
    expectNoNewComplaints(root, next);
  });

  it('選んでいない存在しない集約地物の記録は、確定で変わらない', () => {
    // R のほかに、下位領域の無い集約地物 Q が居る。省 3 を R へ移しても、Q の記録はそのまま。
    const base = republic();
    const root = project([...base.histories, own('Q', [[1900, aggregate('Q', []), []]])]);
    const qBefore = root.histories.find((h) => h.featureId === fid('Q'));
    const tool = mountTool(root, 1955);
    act(() => tool.hook.result.current.start());
    act(() => tool.hook.result.current.setTargets([fid('S3')]));
    act(() => {
      tool.hook.result.current.confirmWith(parentExisting(fid('R')));
    });
    expect(tool.last()?.status).toBe(PROCESS_STATUS.Committed);
    expect(tool.state().histories.find((h) => h.featureId === fid('Q'))).toBe(qBefore);
  });
});

/** `year` 年に `targetId` の所属を `decision` へ変えて確定した記録。 */
function commit(root: DomainProject, year: number, targetId: string, decision: ParentDecision): DomainProject {
  const tool = mountTool(root, year);
  act(() => tool.hook.result.current.start());
  act(() => tool.hook.result.current.setTargets([fid(targetId)]));
  act(() => {
    tool.hook.result.current.confirmWith(decision);
  });
  expect(tool.hook.result.current.message).toBeNull();
  expect(tool.last()?.status).toBe(PROCESS_STATUS.Committed);
  return tool.state();
}

// 審査の指摘（2026-12-13）。確定は上位領域の一覧を、渡された（その年に存在する）地物だけから作り直していたので、選んで
// いない存在しない国が、P を指したまま一覧から落ちていた。行き先が存在する地物のときも、関係の無い所属変更でも起きていた。
describe('所属変更: 連合の下に居る、その年に存在しない国は、連合の下位領域の一覧に残る', () => {
  const historyOf = (r: DomainProject, id: string) => r.histories.find((h) => h.featureId === fid(id));
  const childIdsOf = (r: DomainProject, year: number, id: string): string[] | null => {
    const f = at(r, year, id);
    return f?.kind === 'aggregate' ? f.childIds.map(String).sort() : null;
  };

  it('材料: 2100 年に R・Q は存在せず、検査は何も言わない', () => {
    const root = union();
    expect(said(root)).toEqual([]);
    expect(absentAggregates(recordedFeaturesAt(root, Y(2100))).map((f) => String(f.id)).sort()).toEqual(['Q', 'R']);
  });

  it.each([
    ['存在しない国 R へ移す', parentExisting(fid('R'))],
    ['R の下に新しく作る', parentCreateWithTerminal({ name: '新しい州' }, { kind: CREATE_TERMINAL.ExistingTop, topId: fid('R') })],
    ['連合と関係の無い国 T へ移す', parentExisting(fid('T'))],
    ['新しい最上位の国を作る', parentCreateWithTerminal({ name: '新しい国' }, { kind: CREATE_TERMINAL.NewTop })],
  ] as const)('%s: P と Q の記録は変わらない', (_label, decision) => {
    const root = union();
    const next = commit(root, 2100, 'A', decision);
    expectNoNewComplaints(root, next);
    expect(historyOf(next, 'P')).toBe(historyOf(root, 'P'));
    expect(historyOf(next, 'Q')).toBe(historyOf(root, 'Q'));
  });

  it.each([
    ['連合 P へ移す', 'A', parentExisting(fid('P')), ['A', 'Q', 'R', 'S', 'S2']],
    ['P の州 S2 を最上位にする', 'S2', parentNone, ['Q', 'R', 'S']],
    ['P の州 S2 を R へ移す', 'S2', parentExisting(fid('R')), ['Q', 'R', 'S']],
  ] as const)('%s: P の一覧は、出入りした地物だけが変わる', (_label, targetId, decision, expected) => {
    const root = union();
    const next = commit(root, 2100, targetId, decision);
    expectNoNewComplaints(root, next);
    expect(childIdsOf(next, 2100, 'P')).toEqual(expected);
    expect(childIdsOf(next, 2600, 'P')).toEqual(expected);
    expect(historyOf(next, 'Q')).toBe(historyOf(root, 'Q'));
  });

  it.each(['R', 'P'])('%s へ移すとき、選んでいない国 Q が 2500 年から再び現れるとは予告しない', (parentId) => {
    const root = union();
    const features = featuresWithDestination(
      featuresAt(root, Y(2100)),
      recordedFeaturesAt(root, Y(2100)),
      fid(parentId),
    );
    const destination = { kind: CARRY_DESTINATION.Existing, parentId: fid(parentId) } as const;
    expect(reparentCarryNotice(root.histories, features, [fid('A')], destination, Y(2100), calendar)).toEqual([]);
  });
});
