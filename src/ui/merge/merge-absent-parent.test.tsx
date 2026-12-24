// その年に存在しない集約地物（記録はあるが下位領域が居ない）を、合体（結合）の結果地物の置き場に選べる（問 2 の段
// Q2-11a。所有者の答え 2026-12-11「出す。地図に居ないことが分かる添え書きを付ける」。所属変更の行き先と同じ扱い）。
//
// 確定は画面と同じ道（道具 `useMergeTool` → 提案 `buildMergeProposal` → 本物の束ね `createLiveMergeBinding`）を通す。
//
//   npx vitest run src/ui/merge/merge-absent-parent.test.tsx

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { parentExisting, parentNone } from '../../domain/affiliation/decision';
import { MSG_AFFILIATION_CYCLE } from '../../domain/affiliation/messages';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { absentAggregates } from '../../domain/hierarchy/existence';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts } from '../../domain/ids';
import { propertyInherit } from '../../domain/merge/index';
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
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';
import { createLiveMergeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, recordedFeaturesAt, verticesAt } from '../live-lookup';
import { mergeParentAbsenceNotice } from '../shell/parent-absence-notice';

import { MERGE_FLOW, useMergeTool } from './useMergeTool';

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

/** 隣り合う最上位の末端地物 A・B と、下位領域の無い集約地物 R・Q（どちらもその年に存在しない）。 */
function lonePair(): DomainProject {
  const a = leafTile('A', 0, 0, 10, 10);
  const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
  return project([
    own('A', [[1900, a.feature, a.vertices]]),
    own('B', [[1900, b.feature, b.vertices]]),
    own('R', [[1900, aggregate('R', []), []]]),
    own('Q', [[1900, aggregate('Q', []), []]]),
  ]);
}

/**
 * 国 T（州 T1）と国 U（州 U1）が隣り合う。T の下に存在しない集約地物 B、B の下に存在しない集約地物 A
 * （T ＞ B ＞ A。B・A は下位領域が無い）。
 */
function nestedUnderTarget(): DomainProject {
  const t1 = leafTile('T1', 0, 0, 10, 10, 'T');
  const u1 = leafTile('U1', 10, 0, 10, 10, 'U', [t1]);
  return project([
    own('T', [[1900, aggregate('T', ['T1', 'B']), []]]),
    own('U', [[1900, aggregate('U', ['U1']), []]]),
    own('T1', [[1900, t1.feature, t1.vertices]]),
    own('U1', [[1900, u1.feature, u1.vertices]]),
    own('B', [[1900, aggregate('B', ['A'], 'T'), []]]),
    own('A', [[1900, aggregate('A', [], 'B'), []]]),
  ]);
}

/**
 * 連合 P（存在）の下に、下位領域が無くて存在しない国 R・Q と、隣り合う州 S・S2・S3 が居る。P の外に、隣り合う最上位の
 * 末端地物 A・B。
 */
function union(): DomainProject {
  const a = leafTile('A', 0, 0, 10, 10);
  const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
  const s = leafTile('S', 0, 20, 10, 10, 'P');
  const s2 = leafTile('S2', 10, 20, 10, 10, 'P', [s]);
  const s3 = leafTile('S3', 20, 20, 10, 10, 'P', [s2]);
  return project([
    ...[a, b, s, s2, s3].map((t) => own(String(t.feature.id), [[1900, t.feature, t.vertices]])),
    own('P', [[1900, aggregate('P', ['R', 'Q', 'S', 'S2', 'S3']), []]]),
    own('R', [[1900, aggregate('R', [], 'P'), []]]),
    own('Q', [[1900, aggregate('Q', [], 'P'), []]]),
  ]);
}

function idsAt(root: DomainProject, year: number): string[] {
  return featuresAt(root, Y(year)).map((f) => String(f.id));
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
  let n = 0;
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId(`RES${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
  const binding = createLiveMergeBinding({
    getRoot: () => root,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  });
  const hook = renderHook(() =>
    useMergeTool<DomainRoot>({
      resolveFeatures: () => featuresAt(root, Y(year)),
      resolveRecordedFeatures: () => recordedFeaturesAt(root, Y(year)),
      resolveStore: () => verticesAt(root, Y(year)),
      anchorTime: () => Y(year),
      ids,
      startProcess: (proposal) => {
        last = binding.startProcess(proposal);
        if (last.status === PROCESS_STATUS.Committed) root = last.state;
        return last;
      },
    }),
  );
  return { hook, state: () => root, last: () => last };
}

/** 道具を構え、`targets` を選んで、置き場を選ぶダイアログを開く。 */
function openChoosing(tool: ReturnType<typeof mountTool>, targets: readonly string[]): void {
  act(() => tool.hook.result.current.start());
  for (const id of targets) act(() => tool.hook.result.current.toggleTarget(fid(id)));
  act(() => tool.hook.result.current.confirm());
  expect(tool.hook.result.current.flow).toBe(MERGE_FLOW.Choosing);
}

describe('合体（結合）: その年に存在しない集約地物を結果地物の置き場に選べる', () => {
  it('置き場の候補に、存在する地物の後ろへ印付きで並ぶ', () => {
    const root = lonePair();
    expect(idsAt(root, 1950).sort()).toEqual(['A', 'B']);
    const tool = mountTool(root, 1950);
    openChoosing(tool, ['A', 'B']);
    expect(tool.hook.result.current.parentCandidates.map((c) => [String(c.featureId), c.absent])).toEqual([
      ['R', true],
      ['Q', true],
    ]);
  });

  it('R を置き場に選んで確定すると、結果地物は R の下に入り、R は合体した年から存在する', () => {
    const root = lonePair();
    const qBefore = root.histories.find((h) => h.featureId === fid('Q'));
    const tool = mountTool(root, 1950);
    openChoosing(tool, ['A', 'B']);
    act(() => tool.hook.result.current.confirmWith(parentExisting(fid('R')), propertyInherit(fid('A'))));
    expect(tool.hook.result.current.message).toBeNull();
    expect(tool.last()?.status).toBe(PROCESS_STATUS.Committed);

    const next = tool.state();
    expect(idsAt(next, 1950)).toContain('R');
    expect(idsAt(next, 1949)).not.toContain('R');
    const result = featuresAt(next, Y(1950)).find((f) => String(f.id).startsWith('RES'));
    expect(result?.parentId).toBe(fid('R'));
    const r = featuresAt(next, Y(1950)).find((f) => f.id === fid('R'));
    expect(r?.kind === 'aggregate' ? r.childIds : null).toEqual([result?.id]);
    // 選んでいない存在しない集約地物 Q の記録は変わらない。
    expect(next.histories.find((h) => h.featureId === fid('Q'))).toBe(qBefore);
    expect(idsAt(next, 1950)).not.toContain('Q');
    // データ整合性チェック・保存の前の確認の指摘は増えず、保存して開き直しても同じ。
    expectNoNewComplaints(root, next);
  });

  it('結合対象の下に居る存在しない集約地物は、上の存在しない集約地物ごと見て、候補に出さず、確定も断る', () => {
    // T ＞ B ＞ A。結果地物を A の下に置くと、結果地物（T を継ぐ）の上位領域が T の下に入る。
    const root = nestedUnderTarget();
    expect(absentAggregates(recordedFeaturesAt(root, Y(1950))).map((f) => String(f.id)).sort()).toEqual(['A', 'B']);
    const tool = mountTool(root, 1950);
    openChoosing(tool, ['T', 'U']);
    expect(tool.hook.result.current.parentCandidates.map((c) => String(c.featureId))).toEqual([]);
    act(() => tool.hook.result.current.confirmWith(parentExisting(fid('A')), propertyInherit(fid('T'))));
    expect(tool.hook.result.current.message).toBe(MSG_AFFILIATION_CYCLE);
    expect(tool.hook.result.current.flow).toBe(MERGE_FLOW.Rejected);
    expect(tool.last()).toBeNull();
    expect(tool.state()).toBe(root);
  });
});

// 審査の指摘（2026-12-13）。所属変更と同じ形（`reparent/absent-destination.test.tsx`）。
describe('合体（結合）: 連合の下に居る、その年に存在しない国は、連合の下位領域の一覧に残る', () => {
  const historyOf = (r: DomainProject, id: string) => r.histories.find((h) => h.featureId === fid(id));

  it.each([
    ['存在しない国 R の下に置く', ['A', 'B'], parentExisting(fid('R')), ['Q', 'R', 'S', 'S2', 'S3']],
    ['最上位に配置', ['A', 'B'], parentNone, ['Q', 'R', 'S', 'S2', 'S3']],
    ['連合 P の下に置く', ['A', 'B'], parentExisting(fid('P')), ['Q', 'R', 'RES', 'S', 'S2', 'S3']],
    ['P の州どうしを結んで R の下に置く', ['S', 'S2'], parentExisting(fid('R')), ['Q', 'R', 'S3']],
    ['P の州どうしを結んで最上位に置く', ['S', 'S2'], parentNone, ['Q', 'R', 'S3']],
  ] as const)('%s', (_label, targets, decision, expected) => {
    const root = union();
    expect(said(root).filter((l) => l.includes('mismatch'))).toEqual([]);
    const tool = mountTool(root, 1950);
    openChoosing(tool, targets);
    act(() => tool.hook.result.current.confirmWith(decision, propertyInherit(fid(targets[0]))));
    expect(tool.hook.result.current.message).toBeNull();
    expect(tool.last()?.status).toBe(PROCESS_STATUS.Committed);
    const next = tool.state();
    expectNoNewComplaints(root, next);
    const p = featuresAt(next, Y(1950)).find((f) => f.id === fid('P'));
    const childIds = p?.kind === 'aggregate' ? p.childIds.map((c) => String(c).replace(/^RES.*/, 'RES')).sort() : null;
    expect(childIds).toEqual(expected);
    expect(historyOf(next, 'Q')).toBe(historyOf(root, 'Q'));
    // 出入りの無い連合には、歴史の錨が増えない。
    if (expected.length === 5 && !expected.includes('RES' as never)) expect(historyOf(next, 'P')).toBe(historyOf(root, 'P'));
  });
});

// 審査の指摘（2026-12-13）。前は、結果地物が無期限に続くものとして数えていた。
describe('合体（結合）: 置き場が後の年に終わる予告は、結果地物が居る間だけで数える', () => {
  /** 国 R（州 C）が `parentEnd` 年に終わり、結ぶ対象 A・B が 2300 年と `bEnd` 年（null は終わり無し）に終わる。 */
  function ending(parentEnd: number, bEnd: number | null): DomainProject {
    const a = leafTile('A', 0, 0, 10, 10);
    const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
    const c = leafTile('C', 40, 0, 10, 10, 'R');
    const until = (id: string, feature: Feature, vertices: readonly Vertex[], end: number | null): FeatureHistory => ({
      featureId: fid(id),
      series: {
        entries: [createAnchorEntry(anchorOf(`anc-${id}`, [feature], vertices), Y(1000), end === null ? null : Y(end))],
      },
    });
    return project([
      until('A', a.feature, a.vertices, 2300),
      until('B', b.feature, b.vertices, bEnd),
      until('C', c.feature, c.vertices, null),
      until('R', aggregate('R', ['C']), [], parentEnd),
    ]);
  }
  const noticeOf = (root: DomainProject): string | null =>
    mergeParentAbsenceNotice(root.histories, fid('R'), 'R の名', Y(2100), [fid('A'), fid('B')], calendar);

  it.each([
    ['結果地物が 2400 年に終わり、置き場が 2800 年に終わる: 言わない', 2800, 2400, null],
    ['結果地物が 2400 年に終わり、置き場が 2350 年に終わる: 言う', 2350, 2400, 2350],
    ['結果地物が終わらず、置き場が 2800 年に終わる: 言う', 2800, null, 2800],
  ] as const)('%s', (_label, parentEnd, bEnd, said) => {
    const root = ending(parentEnd, bEnd);
    if (said === null) expect(noticeOf(root)).toBeNull();
    else expect(noticeOf(root)).toContain(`${String(said)}年で終了して`);

    // 確定した後の記録で、結果地物が最上位になる年と同じ。
    const tool = mountTool(root, 2100);
    openChoosing(tool, ['A', 'B']);
    act(() => tool.hook.result.current.confirmWith(parentExisting(fid('R')), propertyInherit(fid('A'))));
    expect(tool.last()?.status).toBe(PROCESS_STATUS.Committed);
    const shown = (year: number): { top: boolean } | null => {
      const features = featuresAt(tool.state(), Y(year));
      const result = features.find((f) => String(f.id).startsWith('RES'));
      return result === undefined ? null : { top: !features.some((f) => f.id === result.parentId) };
    };
    expect(shown(parentEnd - 1)).toEqual(said === null ? null : { top: false });
    expect(shown(parentEnd)).toEqual(said === null ? null : { top: true });
  });

  it('対象が後の記録で別の上位領域の下に居る形でも、予告は親を指す地物に限って言い、確定後は結果地物がその親を指して最上位と読む（B395）', () => {
    const a = leafTile('A', 0, 0, 10, 10);
    const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
    const bLater = leafTile('B', 10, 0, 10, 10, 'Q', [a]);
    const c = leafTile('C', 40, 0, 10, 10, 'R');
    const entry = (id: string, feature: Feature, vertices: readonly Vertex[], start: number, end: number | null): FeatureHistory => ({
      featureId: fid(id),
      series: { entries: [createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, [feature], vertices), Y(start), end === null ? null : Y(end))] },
    });
    const root = project([
      entry('A', a.feature, a.vertices, 1000, 2300),
      {
        featureId: fid('B'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-B-1000', [b.feature], b.vertices), Y(1000), Y(2200)),
            createAnchorEntry(anchorOf('anc-B-2200', [bLater.feature], bLater.vertices), Y(2200), Y(2400)),
          ],
        },
      },
      entry('C', c.feature, c.vertices, 1000, null),
      entry('R', aggregate('R', ['C']), [], 1000, 2350),
      entry('Q', aggregate('Q', ['B']), [], 1000, null),
    ]);
    const notice = mergeParentAbsenceNotice(root.histories, fid('R'), 'R の名', Y(2100), [fid('A'), fid('B')], calendar);
    expect(notice).toContain('2350年で終了して');
    expect(notice).toContain('その年も所属先にこの上位領域を指定している地物は最上位になります');
    expect(notice).not.toContain('その年から最上位になります');

    const tool = mountTool(root, 2100);
    openChoosing(tool, ['A', 'B']);
    act(() => tool.hook.result.current.confirmWith(parentExisting(fid('R')), propertyInherit(fid('A'))));
    expect(tool.last()?.status).toBe(PROCESS_STATUS.Committed);
    const resultAt = (year: number) => featuresAt(tool.state(), Y(year)).find((f) => String(f.id).startsWith('RES'));
    // 結ぶときに選んだ置き場は後の記録へも引き継がれるので、2350 年（R が終わる年）の
    // 結果地物は R を指したまま、R が居ないため最上位と読む。予告の言い分けと合う。
    expect(resultAt(2350)?.parentId).toBe(fid('R'));
    const at2350 = featuresAt(tool.state(), Y(2350));
    expect(at2350.some((f) => f.id === fid('R'))).toBe(false);
    // 読む側でも、結果地物の上位領域は居ない（最上位と読む）。
    expect(at2350.some((f) => f.id === resultAt(2350)?.parentId)).toBe(false);
  });
});
