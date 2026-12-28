// 修復の板の既定（各行の先頭）に、効かない方法を出さない（現状.md B79）。
//
//   1. 一度も子を持たない集約地物では、選べるのは「そのまま残す」だけ（年を区切る直し方は問 2 の段 Q2-3 で
//      無くなった。下位領域の居ない年は、その年に存在しないだけで行にならない）。
//   2. 1 回目で解消しなかった板が出直すとき、いま効かなかった方法をまた既定にしない
//      （2 回目も同じ結果になり、読み込みが止まる）。
//   3. どちらの場合も、捨てる方法を既定に繰り上げない（所有者の裁定「削除以外でデータが勝手に
//      消えるのは良くない」・B91）。
//
//   npx vitest run src/ui/file-ops/repair-flow-no-effect.test.ts

import { describe, expect, it, vi } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { HIERARCHY_VIOLATION } from '../../domain/hierarchy/validate';
import {
  INCONSISTENCY,
  NEVER_EXISTS_DETAIL,
  PARSE_OUTCOME,
  REPAIR_OPTION,
  checkConsistency,
  manifestToProject,
  parseManifest,
  serialize,
  type DomainProject,
  type Inconsistency,
} from '../../domain/persistence/index';
import { SHAPE_DETAIL_LEAF_WITH_CHILDREN } from '../../domain/persistence/consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { dropLoadCommand, type FileCommandPorts } from './file-commands';
import {
  REPAIR_OUTCOME,
  applyChosenRepairs,
  buildRepairRows,
  defaultRepairChoices,
} from './repair-flow';

const CAL = getCalendar('gregorian');
const y = timePointYear;

function project(histories: readonly FeatureHistory[]): DomainProject {
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}

function reopen(p: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(p))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

/** 一度も子を持たない集約地物。 */
function lonely(): DomainProject {
  return project([
    {
      featureId: fid('L'),
      series: { entries: [{ anchor: anchorOf('anchor-L', [aggregate('L')], []), start: y(1000), end: null }] },
    },
  ]);
}

/** 自分の系列では親が無いのに、別の錨の写しだけが、どの年にも存在しない親 P を指す形。 */
function danglingCopy(): DomainProject {
  const c = leafTile('c', 0, 0, 10, 10);
  const copy = leafTile('c', 0, 0, 10, 10, 'P');
  const x = leafTile('x', 20, 0, 10, 10);
  return project([
    {
      featureId: fid('c'),
      series: { entries: [{ anchor: anchorOf('anchor-c', [c.feature], c.vertices), start: y(1000), end: null }] },
    },
    {
      featureId: fid('x'),
      series: {
        entries: [
          {
            anchor: anchorOf('anchor-x', [x.feature, copy.feature], [...x.vertices, ...copy.vertices]),
            start: y(1000),
            end: null,
          },
        ],
      },
    },
  ]);
}

function optionIdsOf(p: DomainProject): string[][] {
  const report = checkConsistency(p, CAL);
  return buildRepairRows(report, { project: p, calendar: CAL }).map((r) => r.options.map((o) => o.id));
}

describe('効かない方法を既定にしない（B79）', () => {
  // 「読み込みから除外」は表示しない（所有者の裁定 2026-11-03「読み込みの修復で、下位領域をどの年にも
  // 持たない集約地物の行: 『読み込みから除外』は要らない。選べるのは『そのまま残す』か
  // 『末端地物にする』」）。「末端地物にする」は形の出どころが無いため未実装（docs/現状.md の B151）。
  it('一度も子を持たない集約地物: 除外も出さず、選べるのは「そのまま残す」だけ（既定）', () => {
    expect(optionIdsOf(lonely())).toEqual([[REPAIR_OPTION.KeepEmptyAggregate]]);
  });

  it('外した方法が無いので、理由の 1 行は出ない', () => {
    const p = lonely();
    const rows = buildRepairRows(checkConsistency(p, CAL), { project: p, calendar: CAL });
    expect(rows[0]!.note).toBeUndefined();
  });

  it('何も触らずに押すと読み込める。記録は消えない。保存して開き直すと同じ行を聞かれるだけ', () => {
    const p = reopen(lonely());
    const rows = buildRepairRows(checkConsistency(p, CAL), { project: p, calendar: CAL });
    const applied = applyChosenRepairs(p, rows, defaultRepairChoices(rows), CAL);
    expect(applied.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (applied.outcome !== REPAIR_OUTCOME.Applied) return;
    expect(applied.project.histories.map((h) => h.featureId)).toEqual([fid('L')]);
    expect(applied.kept).toHaveLength(1);
    const again = checkConsistency(reopen(applied.project), CAL);
    expect(again.inconsistencies.map((i) => i.detail)).toEqual([NEVER_EXISTS_DETAIL.Aggregate]);
  });

  it('何も触らずに押すと「そのまま残す」で読み込む。除外は板の行に無い', () => {
    const p = reopen(lonely());
    const rows = buildRepairRows(checkConsistency(p, CAL), { project: p, calendar: CAL });
    expect(rows[0]!.options.some((o) => o.id === REPAIR_OPTION.DropShapeRoleFeature)).toBe(false);
    expect(defaultRepairChoices(rows).get(0)).toBe(REPAIR_OPTION.KeepEmptyAggregate);
  });

  it('子の居た年がある集約地物の、子の居ない年は行にならない（ほかの地物の歴史の錨の中にだけ書かれた揃っていないファイルでも）', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'R');
    const p = project([
      {
        featureId: fid('a'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-a', [a.feature, aggregate('R')], a.vertices), start: y(1000), end: y(1200) },
            { anchor: anchorOf('anchor-a2', [aggregate('R')], []), start: y(1200), end: null },
          ],
        },
      },
    ]);
    expect(optionIdsOf(p).some((ids) => ids.includes(REPAIR_OPTION.KeepEmptyAggregate))).toBe(false);
  });

  it('自分の歴史の錨を持つ集約地物の、子の居ない年も行にならない', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const old = project([
      {
        featureId: fid('F'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-F-1200', [aggregate('F')], []), start: y(1200), end: null },
            { anchor: anchorOf('anchor-F-1400', [aggregate('F')], []), start: y(1400), end: null },
          ],
        },
      },
      {
        featureId: fid('a'),
        series: { entries: [{ anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: y(1200), end: y(1400) }] },
      },
    ]);
    expect(optionIdsOf(old)).toEqual([]);
  });

  it('どの年にも存在しない親の行: 全部の年で外す方法が先頭（期間で外す方法は無い。B191 の段階 2）', () => {
    const p = danglingCopy();
    const rows = buildRepairRows(checkConsistency(p, CAL), { project: p, calendar: CAL });
    const row = rows.find((r) => r.inconsistency.detail === HIERARCHY_VIOLATION.DanglingParent);
    expect(row?.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.DetachToTopLevel,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
  });
});

describe('出直した板で、いま効かなかった方法を既定にしない（B79）', () => {
  const inc = (detail: string): Inconsistency => ({
    kind: INCONSISTENCY.TreeTopology,
    featureIds: [fid('c')],
    featureNames: [],
    detail,
  });
  // 1 枚の面 c・d が、それぞれの中の 1 枚を下位領域に持つ（直轄領を作れる形）。
  const leavesWithChildren = project(
    [
      leafTile('c', 0, 0, 20, 20),
      leafTile('c1', 0, 0, 10, 10, 'c'),
      leafTile('d', 30, 0, 20, 20),
      leafTile('d1', 30, 0, 10, 10, 'd'),
    ].map((t) => ({
      featureId: t.feature.id,
      series: {
        entries: [{ anchor: anchorOf(`anchor-${String(t.feature.id)}`, [t.feature], t.vertices), start: y(1000), end: null }],
      },
    })),
  );

  it('前回選んだ方法は先頭から外れ、次の方法が既定になる。理由の 1 行が出る', () => {
    const target: Inconsistency = { ...inc(SHAPE_DETAIL_LEAF_WITH_CHILDREN), kind: INCONSISTENCY.ShapePreservation };
    const rows = buildRepairRows(
      { ok: false, inconsistencies: [target] },
      {
        project: leavesWithChildren,
        calendar: CAL,
        tried: [{ inconsistency: target, optionId: REPAIR_OPTION.MaterializeDirectDomain }],
      },
    );
    expect(rows[0]!.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.KeepLeafWithChildren,
      REPAIR_OPTION.MaterializeDirectDomain,
      REPAIR_OPTION.DropShapeRoleFeature,
    ]);
    expect(rows[0]!.note).toBeTruthy();
  });

  it('残りが捨てる方法だけなら、捨てる方法を既定に繰り上げない。理由の 1 行で別の方法を促す', () => {
    const target = inc(HIERARCHY_VIOLATION.TopLevelMismatch);
    const rows = buildRepairRows(
      { ok: false, inconsistencies: [target] },
      {
        project: project([]),
        calendar: CAL,
        tried: [{ inconsistency: target, optionId: REPAIR_OPTION.DetachToTopLevel }],
      },
    );
    expect(rows[0]!.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.DetachToTopLevel,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    expect(rows[0]!.note).toBeTruthy();
  });

  it('別の地物の行には効かない', () => {
    const target: Inconsistency = { ...inc(SHAPE_DETAIL_LEAF_WITH_CHILDREN), kind: INCONSISTENCY.ShapePreservation };
    const other: Inconsistency = { ...target, featureIds: [fid('d')] };
    const rows = buildRepairRows(
      { ok: false, inconsistencies: [other] },
      {
        project: leavesWithChildren,
        calendar: CAL,
        tried: [{ inconsistency: target, optionId: REPAIR_OPTION.MaterializeDirectDomain }],
      },
    );
    expect(rows[0]!.options[0]!.id).toBe(REPAIR_OPTION.MaterializeDirectDomain);
    expect(rows[0]!.note).toBeUndefined();
  });

  it('読み込みの流れは、1 回目に選んだ方法を出直しの板へ渡す', async () => {
    const p = lonely();
    const seen: unknown[][] = [];
    const promptRepair = vi.fn((...args: unknown[]) => {
      seen.push(args);
      // 1 回目は（板には出ない）効かない方法を押した形。2 回目はやめる。
      return Promise.resolve(
        seen.length === 1 ? new Map([[0, REPAIR_OPTION.DropShapeRoleFeature]]) : null,
      );
    });
    const ports = {
      guard: { isDirty: () => false, promptUnsaved: vi.fn(), save: vi.fn(), settleSaves: () => Promise.resolve() },
      loadDropped: () =>
        Promise.resolve({ ok: true, path: 'x.gimoza', parse: { outcome: PARSE_OUTCOME.Ok, manifest: {} } }),
      toProject: () => p,
      checkConsistency,
      calendar: CAL,
      promptRepair,
      reflectProject: vi.fn(),
      notify: vi.fn(),
    } as unknown as FileCommandPorts;
    await dropLoadCommand(ports, 'x.gimoza');
    expect(promptRepair).toHaveBeenCalledTimes(2);
    const tried = seen[1]![3] as readonly { readonly optionId: string }[];
    expect(tried.map((t) => t.optionId)).toEqual([REPAIR_OPTION.DropShapeRoleFeature]);
  });
});
