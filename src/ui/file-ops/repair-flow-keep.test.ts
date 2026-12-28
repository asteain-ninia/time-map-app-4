// 修復のダイアログで「そのまま残す」を選ぶと、子を持つ末端地物のまま（記録を変えずに）読み込める
// （2026-10-04、B39 の再検証 3-1。分け残しを作る修復で解消できない形でも、親を消さずに開ける
// 手段）。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { deriveAnchorId } from '../../domain/anchor-id';
import { FEATURE_KIND, createLeafFeature } from '../../domain/feature';
import { alignMultiPolygon } from '../../domain/geo/index';
import { buildForest } from '../../domain/hierarchy/forest';
import { resolveFeatureArea } from '../../domain/hierarchy/resolve-shape';
import { netLonLatArea } from '../../domain/promotion/subtract-across-seam';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import {
  KEEP_LEAF_WITH_CHILDREN_NOTE,
  LEAF_DEFAULT,
  REPAIR_OPTION,
  applyRepair,
  checkConsistency,
  leafWithChildrenCannotSettle,
  repairOptionsInContext,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';

import {
  EMPTY_REPAIR_CHOICES,
  REPAIR_OUTCOME,
  applyChosenRepairs,
  buildRepairRows,
  defaultRepairChoices,
  setRepairChoice,
  type RepairChoices,
} from './repair-flow';
import { featuresAt, verticesAt } from '../live-lookup';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

function leafHistory(id: string, x0: number, x1: number, year: number, parentId?: FeatureId): FeatureHistory {
  const vs = [
    createVertex(asVertexId(`${id}-0`), createCoordinate(x0, x0)),
    createVertex(asVertexId(`${id}-1`), createCoordinate(x1, x0)),
    createVertex(asVertexId(`${id}-2`), createCoordinate(x1, x1)),
    createVertex(asVertexId(`${id}-3`), createCoordinate(x0, x1)),
  ];
  const f = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, year, year),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vs.map((v) => v.id))]),
    parentId === undefined ? {} : { parentId },
  );
  const t = timePointYear(year);
  return {
    featureId: f.id,
    series: {
      entries: [
        createAnchorEntry(createAnchor(deriveAnchorId(f.id, t), createAnchorSnapshot([f], createVertexStore(vs))), t, null),
      ],
    },
  };
}

describe('修復の板の「そのまま残す」', () => {
  it('子を持つ末端の行で選ぶと、記録を変えずに Applied（残した行を kept で返す）', () => {
    const project: DomainProject = {
      histories: [leafHistory('P', 0, 100, 0), leafHistory('C', 10, 30, 0, asFeatureId('P'))],
      settings: {
        calendarId: 'gregorian',
        gridSpacingDeg: 10,
        snapDistancePx: 50,
        autoColorDefault: true,
      },
      baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const rows = buildRepairRows(checkConsistency(project, CAL));
    expect(rows).toHaveLength(1);
    const choices = setRepairChoice(EMPTY_REPAIR_CHOICES, rows[0]!.index, REPAIR_OPTION.KeepLeafWithChildren);
    const result = applyChosenRepairs(project, rows, choices, CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (result.outcome !== REPAIR_OUTCOME.Applied) return;
    expect(result.project).toBe(project);
    expect(result.kept?.map((k) => k.featureIds[0])).toEqual([asFeatureId('P')]);
  });
});

// ---------------------------------------------------------------------------
// ガード（2026-10-04、B39 の戻しの再検証）: 勧められるまま押して記録が消えないこと
// ---------------------------------------------------------------------------

/** 系列を錨の並びから作る（各錨: 年・地物・頂点・書かれた終わり）。 */
function seriesHistory(
  ownerId: string,
  anchors: readonly {
    year: number;
    features: ReturnType<typeof createLeafFeature>[];
    vertices: ReturnType<typeof createVertex>[];
    end?: number;
  }[],
): FeatureHistory {
  return {
    featureId: asFeatureId(ownerId),
    series: {
      entries: anchors.map((a) =>
        createAnchorEntry(
          createAnchor(
            deriveAnchorId(asFeatureId(ownerId), timePointYear(a.year)),
            createAnchorSnapshot(a.features, createVertexStore(a.vertices)),
          ),
          timePointYear(a.year),
          a.end === undefined ? null : timePointYear(a.end),
        ),
      ),
    },
  };
}

function rect(id: string, x0: number, y0: number, x1: number, y1: number, ids: readonly string[], parentId?: string) {
  const vs = [
    createVertex(asVertexId(ids[0]!), createCoordinate(x0, y0)),
    createVertex(asVertexId(ids[1]!), createCoordinate(x1, y0)),
    createVertex(asVertexId(ids[2]!), createCoordinate(x1, y1)),
    createVertex(asVertexId(ids[3]!), createCoordinate(x0, y1)),
  ];
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r-${ids[0]!}`), vs.map((v) => v.id))]),
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
  return { feature, vertices: vs };
}

/**
 * 再検証の重 3 の形: 0 年に親（100×100）を置き、100 年に親の中へ子を追加し、300 年で子を終了させ、
 * 500 年に親の東の帯（20×100）を手放して隣 Q に渡す。
 */
function heavy3Project(): DomainProject {
  const p0 = rect('P', 0, 0, 100, 100, ['p0', 'p1', 'p2', 'p3']);
  const p500 = rect('P', 0, 0, 80, 100, ['p0', 'e1', 'e2', 'p3']);
  const q = rect('Q', 80, 0, 100, 100, ['e1', 'q1', 'q2', 'e2']);
  const c = rect('C', 10, 10, 30, 30, ['c0', 'c1', 'c2', 'c3'], 'P');
  return {
    histories: [
      seriesHistory('P', [
        { year: 0, features: [p0.feature], vertices: p0.vertices },
        { year: 500, features: [p500.feature], vertices: p500.vertices },
      ]),
      seriesHistory('C', [{ year: 100, features: [c.feature], vertices: c.vertices, end: 300 }]),
      seriesHistory('Q', [{ year: 500, features: [q.feature], vertices: q.vertices }]),
    ],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('勧められるまま押して記録が消えない（ガード）', () => {
  it('B93: 解ける形（重 3）は既定が「分け残しを作る」で理由を出さない。勧められるまま押して 1 枚で解け、誰も消えない', () => {
    const project = heavy3Project();
    const report = checkConsistency(project, CAL);
    const rows = buildRepairRows(report, { project, calendar: CAL });
    const lwc = rows.find(
      (r) => r.inconsistency.kind === 'shape-preservation' && r.inconsistency.detail === 'leaf-with-children',
    );
    expect(lwc).toBeDefined();
    expect(lwc!.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.MaterializeDirectDomain,
      REPAIR_OPTION.KeepLeafWithChildren,
      REPAIR_OPTION.DropShapeRoleFeature,
    ]);
    expect(lwc!.note).toBeUndefined();
    const result = applyChosenRepairs(project, rows, defaultRepairChoices(rows), CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (result.outcome !== REPAIR_OUTCOME.Applied) return;
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
    // 元の地物は 1 つも消えない（隣 Q も、500 年の親の記録も）。分け残しが 1 つ増えるだけ。
    const ids = new Set(result.project.histories.map((h) => String(h.featureId)));
    for (const id of ['P', 'Q', 'C']) expect(ids.has(id)).toBe(true);
    expect(result.project.histories).toHaveLength(project.histories.length + 1);
  });

  it('B93: 修復が何も変えられない形だけ、既定が「そのまま残す」で理由が付く。除外は既定にならない', () => {
    const healthy: DomainProject = {
      ...heavy3Project(),
      histories: [leafHistory('P', 0, 100, 0), leafHistory('C', 10, 30, 0, asFeatureId('P'))],
    };
    const inc = checkConsistency(healthy, CAL).inconsistencies.find(
      (i) => i.kind === 'shape-preservation' && i.detail === 'leaf-with-children',
    )!;
    // 親の頂点の体を 1 つ落とす: 面積が解決できないので、修復は入力をそのまま返す。
    const parent = healthy.histories[0]!;
    const entry = parent.series.entries[0]!;
    const snapshot = entry.anchor.snapshot;
    const broken: DomainProject = {
      ...healthy,
      histories: [
        {
          featureId: parent.featureId,
          series: {
            entries: [
              {
                ...entry,
                anchor: {
                  ...entry.anchor,
                  snapshot: createAnchorSnapshot(
                    snapshot.features,
                    createVertexStore(
                      [...snapshot.vertices.byId.values()].filter((v) => v.id !== asVertexId('P-0')),
                    ),
                  ),
                },
              },
            ],
          },
        },
        healthy.histories[1]!,
      ],
    };
    expect(applyRepair(broken, inc, REPAIR_OPTION.MaterializeDirectDomain, CAL)).toBe(broken);

    const inContext = repairOptionsInContext(inc, LEAF_DEFAULT.KeepUnsolvable);
    expect(inContext.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.KeepLeafWithChildren,
      REPAIR_OPTION.MaterializeDirectDomain,
      REPAIR_OPTION.DropShapeRoleFeature,
    ]);
    expect(inContext.note).toBe(KEEP_LEAF_WITH_CHILDREN_NOTE);
    // 解ける側でも、既定は記録を消す選択肢にならない。
    expect(leafWithChildrenCannotSettle(broken, inc, CAL)).toBe(true);
    expect(leafWithChildrenCannotSettle(healthy, inc, CAL)).toBe(false);
    expect(repairOptionsInContext(inc, LEAF_DEFAULT.Materialize).options[0]!.id).toBe(
      REPAIR_OPTION.MaterializeDirectDomain,
    );
  });

  it('同じ年に描いた子（居続ける）も、既定は「分け残しを作る」のまま', () => {
    const p = rect('P', 0, 0, 100, 100, ['p0', 'p1', 'p2', 'p3']);
    const c = rect('C', 10, 10, 30, 30, ['c0', 'c1', 'c2', 'c3'], 'P');
    const project: DomainProject = {
      ...heavy3Project(),
      histories: [
        seriesHistory('P', [{ year: 0, features: [p.feature], vertices: p.vertices }]),
        seriesHistory('C', [{ year: 0, features: [c.feature], vertices: c.vertices }]),
      ],
    };
    const rows = buildRepairRows(checkConsistency(project, CAL), { project, calendar: CAL });
    expect(rows[0]!.options[0]!.id).toBe(REPAIR_OPTION.MaterializeDirectDomain);
    expect(rows[0]!.note).toBeUndefined();
  });

  it('ガード A: 重なりの行の既定は「そのまま残す」で、勧められるまま押しても地物が消えない', () => {
    const a = rect('A', 0, 0, 60, 60, ['a0', 'a1', 'a2', 'a3']);
    const b = rect('B', 40, 40, 100, 100, ['b0', 'b1', 'b2', 'b3']);
    const project: DomainProject = {
      ...heavy3Project(),
      histories: [
        seriesHistory('A', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
        seriesHistory('B', [{ year: 0, features: [b.feature], vertices: b.vertices }]),
      ],
    };
    const rows = buildRepairRows(checkConsistency(project, CAL), { project, calendar: CAL });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.options[0]!.id).toBe(REPAIR_OPTION.KeepOverlap);
    const result = applyChosenRepairs(project, rows, defaultRepairChoices(rows), CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (result.outcome !== REPAIR_OUTCOME.Applied) return;
    expect(result.project).toBe(project);
    // 記録を変えていないので、修復した件数には数えない（B470）。
    expect(result.repairedRows).toBe(0);
  });
});

// 「子が途中で終わる」形を、ダイアログの流れ（行・既定・適用）で開く（2026-11-08。B39 の
// 修正でアプリの操作ではこの形のファイルを作れなくなったため、実アプリの E2E `b39-nest-flat` の 3 本目を
// 外した。代わりに同じ検証をダイアログの流れの関数で固定する。審査 review-b39 の指摘 3）。
describe('子が途中で終わる形（1000 年に親・1100 年に子・1200 年に子が終わる）', () => {
  const oldFile = (): DomainProject => ({
    ...heavy3Project(),
    histories: [
      leafHistory('P', 0, 100, 1000),
      {
        ...leafHistory('C', 10, 30, 1100, asFeatureId('P')),
        series: {
          entries: leafHistory('C', 10, 30, 1100, asFeatureId('P')).series.entries.map((e) =>
            createAnchorEntry(e.anchor, e.start, timePointYear(1200)),
          ),
        },
      },
    ],
  });
  const areaOf = (project: DomainProject, id: string, year: number): number => {
    const t = timePointYear(year);
    const r = resolveFeatureArea(buildForest(featuresAt(project, t)), verticesAt(project, t), asFeatureId(id));
    if (r.status !== 'ok') throw new Error(`形が解けない: ${id}@${String(year)}`);
    return netLonLatArea(alignMultiPolygon(r.area));
  };

  it('既定は「分け残しを作る」で理由の 1 行は出ない。「そのまま残す」を選ぶと記録を変えずに開く', () => {
    const project = oldFile();
    const rows = buildRepairRows(checkConsistency(project, CAL), { project, calendar: CAL });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.options[0]!.id).toBe(REPAIR_OPTION.MaterializeDirectDomain);
    expect(rows[0]!.note).toBeUndefined();
    const kept = applyChosenRepairs(
      project,
      rows,
      setRepairChoice(EMPTY_REPAIR_CHOICES, rows[0]!.index, REPAIR_OPTION.KeepLeafWithChildren),
      CAL,
    );
    expect(kept.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (kept.outcome !== REPAIR_OUTCOME.Applied) return;
    expect(kept.project).toBe(project);
    expect(kept.kept).toHaveLength(1);
  });

  it('勧められるまま押すと 1 回で解け、子の居る年だけ 親 →［子, 直轄領］。子の居なくなった年から親は元の形', () => {
    const project = oldFile();
    const rows = buildRepairRows(checkConsistency(project, CAL), { project, calendar: CAL });
    const result = applyChosenRepairs(project, rows, defaultRepairChoices(rows), CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (result.outcome !== REPAIR_OUTCOME.Applied) return;
    const at = (year: number) => featuresAt(result.project, timePointYear(year));
    expect(at(1150).find((f) => f.id === asFeatureId('P'))?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(at(1150).filter((f) => f.parentId === asFeatureId('P')).map((f) => f.attributes.name).sort()).toEqual(
      ['C', 'P 直轄領'].sort(),
    );
    expect(at(1300).find((f) => f.id === asFeatureId('P'))?.kind).toBe(FEATURE_KIND.Leaf);
    expect(areaOf(result.project, 'P', 1300)).toBeCloseTo(areaOf(result.project, 'P', 1050), 6);
    expect(areaOf(result.project, 'P', 1150)).toBeCloseTo(areaOf(result.project, 'P', 1050), 6);
  });
});

describe('同じ行を、修復した件数と残した件数の両方に数えない（B470）', () => {
  /** P は 0 年と 500 年の記録で形を持ったまま下位領域 C を持つ。X と Y は 2 つの期間で重なる。 */
  const project = (): DomainProject => {
    const at = (id: string, year: number, x: number, end?: number, parent?: string, size = 20) => {
      const { feature, vertices } = rect(id, x, x, x + size, x + size, [0, 1, 2, 3].map((i) => `${id}-${String(i)}`), parent);
      return { year, features: [feature], vertices, ...(end === undefined ? {} : { end }) };
    };
    return {
      ...heavy3Project(),
      histories: [
        seriesHistory('P', [at('P', 0, 0, undefined, undefined, 100), at('P', 500, 0, undefined, undefined, 60)]),
        seriesHistory('C', [at('C', 0, 10, undefined, 'P')]),
        seriesHistory('X', [at('X', 0, 110)]),
        seriesHistory('Y', [at('Y', 0, 120, 200), at('Y', 600, 120)]),
      ],
    };
  };

  it('選び方のどの組み合わせでも、修復した行と、後に残る行は重ならない', () => {
    const before = project();
    const rows = buildRepairRows(checkConsistency(before, CAL), { project: before, calendar: CAL });
    const keyOf = ({ inconsistency: { kind, detail, featureIds, atTime, timeRange } }: (typeof rows)[number]): string =>
      JSON.stringify([kind, detail, featureIds, atTime, timeRange]);
    // P の 4 つの年（歴史の錨の始まりと終わりのそれぞれ）と、X と Y の 2 つの期間。
    expect(rows.map((row) => row.inconsistency.featureIds.map(String).join('+')).sort()).toEqual(['P', 'P', 'P', 'P', 'X+Y', 'X+Y']);
    let combos: RepairChoices[] = [EMPTY_REPAIR_CHOICES];
    for (const row of rows) {
      const options = [
        ...row.options.map((option) => option.id),
        ...(row.inconsistency.featureIds.length === 2 ? [{ adjust: asFeatureId('Y') }] : []),
      ];
      combos = combos.flatMap((choices) => options.map((option) => setRepairChoice(choices, row.index, option)));
    }
    /** 実際に起きた「修復した件数/残った行の数」。 */
    const seen = new Set<string>();
    for (const choices of combos) {
      const result = applyChosenRepairs(before, rows, choices, CAL);
      if (result.outcome !== REPAIR_OUTCOME.Applied) continue;
      const left = new Set(buildRepairRows(checkConsistency(result.project, CAL), { project: result.project, calendar: CAL }).map(keyOf));
      const gone = rows.filter((row) => !left.has(keyOf(row)));
      expect(result.repairedRows).toBeLessThanOrEqual(gone.length);
      expect(result.kept?.length).toBe(left.size);
      seen.add(`${String(result.repairedRows)}/${String(left.size)}`);
    }
    // 全部を残す・一部を直して一部を残す・全部を直す、のどれも通っている。
    expect([...seen]).toEqual(expect.arrayContaining(['0/6', '1/5', '6/0']));
  });
});
