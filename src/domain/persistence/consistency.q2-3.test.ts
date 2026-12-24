// 問 2 の段 Q2-3: データ整合性チェック・保存の前の確認・開き直しを、その年に存在する地物の断面で見る
// （所有者の答え 2026-12-11「自動の消滅は記録せず、表示のたびに読み取る」と問 19「確定・保存の前・開くときで同じ判定」）。
//
// - 下位領域が 1 つも居ない年の集約地物と、上位領域の記録がその年に集約地物として無い直轄領は、その年に存在しない
//   だけで、食い違いではない。年ごとには何も言わない。
// - どの年にも存在しない記録（どの年にも下位領域の無い集約地物・どの年にも存在しない直轄領）だけを、年を持たない
//   1 行で言う。保存の前の確認も同じ 1 本で聞く。
//
// 材料は全部の地物が自分の歴史の錨を持つ形で書く。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { shareCorners } from '../deletion/fixtures';
import { createAggregateFeature, createLeafFeature, type Feature, type OptionalCommonFields } from '../feature';
import { b191Root } from '../hierarchy/fixtures-b191';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { checkConsistency, NEVER_EXISTS_DETAIL } from './consistency';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize } from './index';
import { autoRepairOnLoad, REPAIR_OPTION, repairOptionsInContext } from './repair';
import { repairAndRecheck } from './fixtures-repair';
import { checkBeforeSave, isBlockingPreSaveProblem, preSaveConfirmLines, PRE_SAVE_PROBLEM } from './pre-save';
import type { DomainProject, FeatureHistory } from './serialize';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

/** 報告を「種類:細目@年:地物」の文字列にする（並びは報告の順のまま）。 */
function issues(project: DomainProject): string[] {
  return checkConsistency(project, calendar).inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}@${i.atTime === undefined ? '' : String(i.atTime.year)}:${i.featureIds.map(String).join(',')}`,
  );
}

/** 保存して開き直したときの読み込みの検査（開く流れと同じく、置き場を揃えてから検査する）。 */
function issuesAfterReopen(project: DomainProject): string[] {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(project))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('読み直せない');
  return issues(autoRepairOnLoad(manifestToProject(parsed.manifest), calendar).project);
}

function square(
  id: string,
  x: number,
  y: number,
  optional: OptionalCommonFields = {},
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): { feature: Feature; vertices: Vertex[] } {
  return area(id, [[x, y], [x + 10, y], [x + 10, y + 10], [x, y + 10]], optional, shareWith);
}

/** 面情報 `id`。`corners` は外周の［経度, 緯度］。 */
function area(
  id: string,
  corners: readonly (readonly [number, number])[],
  optional: OptionalCommonFields = {},
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): { feature: Feature; vertices: Vertex[] } {
  const vertices = shareCorners(
    corners.map(([lon, lat], i) => createVertex(asVertexId(`${id}${String(i)}`), { lon, lat })),
    shareWith,
  );
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 1000, 1000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    optional,
  );
  return { feature, vertices };
}

function aggregate(id: string, childIds: readonly string[], optional: OptionalCommonFields = {}): Feature {
  return createAggregateFeature(asFeatureId(id), createBasicAttributes(id, 1000, 1000), COLOR, childIds.map(asFeatureId), optional);
}

function history(owner: string, spans: readonly (readonly [number, number | null, Feature, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: spans.map(([start, end, feature, vertices]) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(start)}`), { features: [feature], vertices: createVertexStore(vertices) }),
          timePointYear(start),
          end === null ? null : timePointYear(end),
        ),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return { ...b191Root(), histories };
}

/** 国 N だけを 1500 年に終わらせ、連合 U の記録は切っていない（U は 1500 年から下位領域の一覧が空の記録で続く）。 */
function unionNotCut(): DomainProject {
  const n = square('N', 0, 0, { parentId: asFeatureId('U') });
  return project([
    history('U', [
      [1000, 1500, aggregate('U', ['N']), []],
      [1500, null, aggregate('U', []), []],
    ]),
    history('N', [[1000, 1500, n.feature, n.vertices]]),
  ]);
}

/** 上位領域 P だけを 1500 年に終わらせ、下位領域 C と直轄領 D の記録は切っていない。 */
function directDomainNotCut(): DomainProject {
  const d = square('D', 10, 0, { parentId: asFeatureId('P'), directDomain: true });
  const c = square('C', 0, 0, { parentId: asFeatureId('P') }, [d]);
  return project([
    history('P', [[1100, 1500, aggregate('P', ['C', 'D']), []]]),
    history('C', [[1100, null, c.feature, c.vertices]]),
    history('D', [[1100, null, d.feature, d.vertices]]),
  ]);
}

describe('存在しない年は食い違いと言わない', () => {
  it('国 N だけを終わらせて連合 U を切っていない記録: 読み込み・保存の前・開き直しが何も言わない', () => {
    const root = unionNotCut();
    expect(issues(root)).toEqual([]);
    expect(checkBeforeSave(root, calendar)).toEqual([]);
    expect(issuesAfterReopen(root)).toEqual([]);
  });

  it('上位領域だけを終わらせて直轄領を切っていない記録: 読み込み・保存の前・開き直しが何も言わない', () => {
    const root = directDomainNotCut();
    expect(issues(root)).toEqual([]);
    expect(checkBeforeSave(root, calendar)).toEqual([]);
    expect(issuesAfterReopen(root)).toEqual([]);
  });

  it('上位領域が途切れて戻る年のあいだに残る直轄領も言わない（上位領域が戻る年からまた直轄領として存在する）', () => {
    const d = square('D', 10, 0, { parentId: asFeatureId('P'), directDomain: true });
    const c = square('C', 0, 0, { parentId: asFeatureId('P') }, [d]);
    const root = project([
      history('P', [
        [1100, 1500, aggregate('P', ['C', 'D']), []],
        [1600, null, aggregate('P', ['C', 'D']), []],
      ]),
      history('C', [[1100, null, c.feature, c.vertices]]),
      history('D', [[1100, null, d.feature, d.vertices]]),
    ]);
    expect(issues(root)).toEqual([]);
    expect(checkBeforeSave(root, calendar)).toEqual([]);
  });

  it('直轄領の開始年だけを上位領域より前へ動かした記録: 上位領域が居る年に存在するので、前の年は言わない', () => {
    const d = square('D', 10, 0, { parentId: asFeatureId('P'), directDomain: true });
    const c = square('C', 0, 0, { parentId: asFeatureId('P') }, [d]);
    const root = project([
      history('P', [[1500, null, aggregate('P', ['C', 'D']), []]]),
      history('C', [[1500, null, c.feature, c.vertices]]),
      history('D', [[1000, null, d.feature, d.vertices]]),
    ]);
    expect(issues(root)).toEqual([]);
    expect(checkBeforeSave(root, calendar)).toEqual([]);
  });

  it('途中の年だけ下位領域の居ない州（上位領域の国はほかの下位領域で存在する）: 何も言わない', () => {
    const k = square('K', 0, 0, { parentId: asFeatureId('S') });
    const l = square('L', 20, 0, { parentId: asFeatureId('P') });
    const root = project([
      history('P', [[1000, null, aggregate('P', ['S', 'L']), []]]),
      history('S', [
        [1000, 1200, aggregate('S', ['K'], { parentId: asFeatureId('P') }), []],
        [1200, null, aggregate('S', [], { parentId: asFeatureId('P') }), []],
      ]),
      history('K', [[1000, 1200, k.feature, k.vertices]]),
      history('L', [[1000, null, l.feature, l.vertices]]),
    ]);
    expect(issues(root)).toEqual([]);
    expect(checkBeforeSave(root, calendar)).toEqual([]);
  });
});

describe('どの年にも存在しない記録は、年を持たない 1 行で言う', () => {
  it('どの年にも下位領域の無い集約地物: 「そのまま残す」だけを出し、保存の前に聞く', () => {
    const root = project([history('Q', [[1000, null, aggregate('Q', []), []]])]);
    expect(issues(root)).toEqual([`shape-preservation:${NEVER_EXISTS_DETAIL.Aggregate}@:Q`]);
    const row = checkConsistency(root, calendar).inconsistencies[0]!;
    const ctx = repairOptionsInContext(row, root, calendar);
    expect(ctx.options.map((o) => o.id)).toEqual([REPAIR_OPTION.KeepEmptyAggregate]);
    expect(ctx.note).toBeUndefined();

    const problems = checkBeforeSave(root, calendar);
    expect(problems).toEqual([{ kind: PRE_SAVE_PROBLEM.NeverExists, featureId: asFeatureId('Q') }]);
    expect(problems.some(isBlockingPreSaveProblem)).toBe(false);
    expect(preSaveConfirmLines(problems, () => '連合', (at) => `${String(at.year)}年`)).toEqual([
      '集約地物「連合」には、どの年にも下位領域がありません → 次回開くときに、対処方法を確認します（既定ではそのまま残します）',
    ]);
  });

  it('どの年にも存在しない直轄領（上位領域が集約地物として居る年より前にだけ記録がある）: 既定は「そのまま残す」で、除外も選べる', () => {
    const d = square('D', 10, 0, { parentId: asFeatureId('P'), directDomain: true });
    const c = square('C', 0, 0, { parentId: asFeatureId('P') }, [d]);
    const root = project([
      history('P', [[1500, null, aggregate('P', ['C']), []]]),
      history('C', [[1500, null, c.feature, c.vertices]]),
      history('D', [[1000, 1400, d.feature, d.vertices]]),
    ]);
    expect(issues(root)).toEqual([`tree-topology:${NEVER_EXISTS_DETAIL.DirectDomain}@:D`]);
    const row = checkConsistency(root, calendar).inconsistencies[0]!;
    expect(repairOptionsInContext(row, root, calendar).options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.KeepDirectDomainWithoutParent,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    const dropped = repairAndRecheck(root, row, REPAIR_OPTION.DropTopologyFeature, calendar);
    expect(dropped.resolved).toBe(true);
    expect(dropped.remaining.inconsistencies).toEqual([]);

    const problems = checkBeforeSave(root, calendar);
    expect(problems).toEqual([{ kind: PRE_SAVE_PROBLEM.NeverExists, featureId: asFeatureId('D'), parentId: asFeatureId('P') }]);
    expect(
      preSaveConfirmLines(problems, (id) => (id === asFeatureId('P') ? '王国' : '王国 直轄領'), (at) => `${String(at.year)}年`),
    ).toEqual([
      '「王国 直轄領」は「王国」の直轄領ですが、「王国」が下位領域を持つ年には、この直轄領の記録がありません → 次回開くときに、対処方法を確認します（既定ではそのまま残します）',
    ]);
  });

  it('どの年にも存在しない上位領域を指す直轄領: 今までどおり年ごとの dangling-parent（全部の年で最上位にできる）で、保存は止める', () => {
    const d = square('D', 10, 0, { parentId: asFeatureId('X'), directDomain: true });
    const root = project([history('D', [[1000, null, d.feature, d.vertices]])]);
    expect(issues(root)).toEqual(['tree-topology:dangling-parent@1000:D']);
    const row = checkConsistency(root, calendar).inconsistencies[0]!;
    expect(repairOptionsInContext(row, root, calendar).options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.DetachToTopLevel,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    const done = repairAndRecheck(root, row, REPAIR_OPTION.DetachToTopLevel, calendar);
    expect(done.resolved).toBe(true);
    expect(done.remaining.inconsistencies).toEqual([]);
    expect(checkBeforeSave(root, calendar).map((p) => p.kind)).toEqual([PRE_SAVE_PROBLEM.DanglingParent]);
  });
});

describe('所属の誤りは、その年に存在しない地物の記録でも、記録で見て言う（段 Q2-3 の審査の止める指摘 1-1・1-2）', () => {
  it('下位領域の居なくなった年の連合が、どの年にも居ない上位領域を指す: 開くときに言って直せ、保存の前は止める', () => {
    const n = square('N', 0, 0, { parentId: asFeatureId('U') });
    const root = project([
      history('U', [
        [1000, 1500, aggregate('U', ['N']), []],
        [1500, null, aggregate('U', [], { parentId: asFeatureId('X') }), []],
      ]),
      history('N', [[1000, 1500, n.feature, n.vertices]]),
    ]);
    expect(issues(root)).toEqual(['tree-topology:dangling-parent@1500:U']);
    const row = checkConsistency(root, calendar).inconsistencies[0]!;
    const done = repairAndRecheck(root, row, REPAIR_OPTION.DetachToTopLevel, calendar);
    expect(done.resolved).toBe(true);
    expect(done.remaining.inconsistencies).toEqual([]);
    expect(checkBeforeSave(root, calendar).map((p) => p.kind)).toEqual([PRE_SAVE_PROBLEM.DanglingParent]);
  });

  it('どの年にも下位領域の無い集約地物が、どの年にも居ない上位領域を指す: 壊れた所属も言い、最上位にすると「どの年にも存在しない」だけが残る', () => {
    const root = project([history('Z', [[1000, null, aggregate('Z', [], { parentId: asFeatureId('X') }), []]])]);
    expect(issues(root)).toEqual([`shape-preservation:${NEVER_EXISTS_DETAIL.Aggregate}@:Z`, 'tree-topology:dangling-parent@1000:Z']);
    const row = checkConsistency(root, calendar).inconsistencies.find((i) => i.detail === 'dangling-parent')!;
    const done = repairAndRecheck(root, row, REPAIR_OPTION.DetachToTopLevel, calendar);
    expect(done.resolved).toBe(true);
    expect(done.remaining.inconsistencies.map((i) => i.detail)).toEqual([NEVER_EXISTS_DETAIL.Aggregate]);
  });

  it('下位領域の居なくなった年にだけある集約地物どうしの所属の輪: 開くときに言い、保存の前に聞く', () => {
    const c = square('C', 0, 0, { parentId: asFeatureId('A') });
    const d = square('D', 20, 0, { parentId: asFeatureId('B') });
    const root = project([
      history('A', [
        [0, 1000, aggregate('A', ['C']), []],
        [1000, null, aggregate('A', ['B'], { parentId: asFeatureId('B') }), []],
      ]),
      history('B', [
        [0, 1000, aggregate('B', ['D']), []],
        [1000, null, aggregate('B', ['A'], { parentId: asFeatureId('A') }), []],
      ]),
      history('C', [[0, 1000, c.feature, c.vertices]]),
      history('D', [[0, 1000, d.feature, d.vertices]]),
    ]);
    expect(issues(root)).toEqual(['tree-topology:cycle@1000:A,B']);
    expect(checkBeforeSave(root, calendar).map((p) => [p.kind, String(p.featureId), p.atTime?.year])).toEqual([
      [PRE_SAVE_PROBLEM.OtherHierarchy, 'A', 1000],
    ]);
  });
});

describe('保存の前の確認は、下位領域を持つ末端地物も聞く（B256。進め役の仮決定。段 Q2-12a の後）', () => {
  it('国 P が 1 枚の面のまま州 C を持つ: 保存の前に聞き、次に開くと聞かれることを言う', () => {
    const p = square('P', 0, 0);
    const c = square('C', 2, 2, { parentId: asFeatureId('P') });
    const root = project([history('P', [[1100, null, p.feature, p.vertices]]), history('C', [[1100, null, c.feature, c.vertices]])]);
    expect(issues(root)).toContain('shape-preservation:leaf-with-children@1100:P');
    const problems = checkBeforeSave(root, calendar);
    expect(problems.map((q) => [q.kind, String(q.featureId), q.atTime?.year])).toEqual([[PRE_SAVE_PROBLEM.LeafWithChildren, 'P', 1100]]);
    expect(problems.some(isBlockingPreSaveProblem)).toBe(false);
    expect(preSaveConfirmLines(problems, () => '王国', (at) => `${String(at.year)}年`)).toEqual([
      '「王国」は、1100年に単独の面のまま下位領域を持っています → 次回開くときに、修復方法を確認します（既定では直轄領を作成し、下位領域と直轄領を集約する地物にします）',
    ]);
  });

  it('直轄領を作れない形なら、読み込みの修復の既定と同じく「そのまま残します」と言う', () => {
    // 州 C は国 P の斜めの辺に外から接する。目盛りに丸めた C の角は辺の線にちょうど乗らず、直轄領を組み立てられない。
    const p = area('P', [[0, 0], [7, 0], [0, 3]]);
    const c = area('C', [[6.8372093, 0.0697674], [9.8372093, 3.0697674], [8.6472093, 3.5797674], [5.6472093, 0.5797674]], { parentId: asFeatureId('P') });
    const root = project([history('P', [[1100, null, p.feature, p.vertices]]), history('C', [[1100, null, c.feature, c.vertices]])]);
    const inc = checkConsistency(root, calendar).inconsistencies.find((i) => i.detail === 'leaf-with-children')!;
    expect(repairOptionsInContext(inc, root, calendar).options[0]?.id).toBe(REPAIR_OPTION.KeepLeafWithChildren);
    expect(preSaveConfirmLines(checkBeforeSave(root, calendar), () => '王国', (at) => `${String(at.year)}年`)).toEqual([
      '「王国」は、1100年に単独の面のまま下位領域を持っています → 次回開くときに、修復方法を確認します（直轄領を自動生成できない形のため、既定ではそのまま残します）',
    ]);
  });
});
