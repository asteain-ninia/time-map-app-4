// 所属変更で空になって消えた上位領域は、下位領域が戻る年に戻る（B229）。
//
// 連合 F の下に国 A、A の下に州 X、X の下に郡 X1。別に国 B（郡 C）があり、3400 年から B は州 X の下位領域に
// なる。3200 年に郡 X1（連合 F の下のただ 1 つの末端地物）を B へ移すと、空になった X・A・F は 3200 年から消える。
// X の 3400 年の記録（B を下位領域に持つ）は残るので、X が再び現れる 3400 年に A・F も戻る
// （直す前は A・F が戻らず、X の記録は居ない A を指して、読み込みの検査が「上位領域が居ない」と言っていた）。
// X・A・F の記録は切らない。下位領域が居ない間、その年に存在しないと読む（問 2 の段 Q2-8）。
//
// 確定は画面と同じ道（提案 `buildAffiliationProposalForTargets` →
// 本物の束ね `createLiveAffiliationBinding`）を通す。細かい形は
// `src/domain/editing/apply-proposal.later-records.test.ts` が見る。
//
//   npx vitest run src/ui/reparent/empty-parent-later.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import type { Feature } from '../../domain/feature';
import { existingSliceAt } from '../../domain/hierarchy/existence';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asRingId, asVertexId } from '../../domain/ids';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding } from '../consistency-binding';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

function own(
  id: string,
  records: ReadonlyArray<readonly [number, Feature, readonly Vertex[], (number | null)?]>,
): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, feature, vertices, end]) =>
        createAnchorEntry(
          anchorOf(`anc-${id}-${String(start)}`, [feature], vertices),
          Y(start),
          end === undefined || end === null ? null : Y(end),
        ),
      ),
    },
  };
}

function project(histories: FeatureHistory[]): DomainProject {
  return {
    histories,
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

/** 画面と同じ道（提案 → 本物の束ね）で所属変更を確定し、確定後の記録を返す。 */
function commitMove(root: DomainProject, year: number, targetId: string, decision: ParentDecision): DomainProject {
  const r = buildAffiliationProposalForTargets(featuresAt(root, year), [fid(targetId)], decision, {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: createVertexStore(verticesAt(root, year)),
  });
  if (r.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(r)}`);
  let n = 0;
  const result = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
    nextRingId: () => asRingId(`nr-${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(r.proposal, Y(year)));
  expect(result.status).toBe(PROCESS_STATUS.Committed);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error('確定しなかった');
  return result.state;
}

function union(): DomainProject {
  const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
  const c = leafTile('C', 20, 0, 10, 10, 'B');
  return {
    histories: [
      own('F', [[0, aggregate('F'), []]]),
      own('A', [[0, aggregate('A', 'F'), []]]),
      own('X', [
        [0, aggregate('X', 'A'), []],
        [3400, aggregate('X', 'A'), []],
      ]),
      own('X1', [[0, x1.feature, x1.vertices]]),
      own('B', [
        [0, aggregate('B'), []],
        [3400, aggregate('B', 'X'), []],
      ]),
      own('C', [[0, c.feature, c.vertices]]),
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

/** その年に存在する地物（下位領域の居ない集約地物は、記録があっても存在しない。問 2）。 */
function featuresAt(root: DomainProject, year: number): readonly Feature[] {
  return existingSliceAt(root.histories, Y(year), calendar).features;
}

function verticesAt(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

describe('所属変更: 空になって消えた上位領域は、下位領域が戻る年に戻る', () => {
  it('3200 年に郡 X1（連合 F の下のただ 1 つの末端地物）を B へ移すと確定し、確定した記録に読み込みの検査は何も言わない', () => {
    const root = union();
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const r = buildAffiliationProposalForTargets(featuresAt(root, 3200), [fid('X1')], parentExisting(fid('B')), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: createVertexStore(verticesAt(root, 3200)),
    });
    if (r.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(r)}`);
    let n = 0;
    const result = createLiveAffiliationBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
      nextRingId: () => asRingId(`nr-${String((n += 1))}`),
    }).startProcess(toAffiliationEditProposal(r.proposal, Y(3200)));

    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const next = result.state;
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    // 3200 年から 3400 年の手前まで、X・A・F は居ない。
    const at3399 = new Set(featuresAt(next, 3399).map((f) => String(f.id)));
    expect(['X', 'A', 'F'].filter((id) => at3399.has(id))).toEqual([]);
    // 3400 年に州 X が再び現れ、国 A・連合 F も戻る（連合 F ＞ 国 A ＞ 州 X）。B は X の下、X1 は B の下。
    const at3400 = new Map(featuresAt(next, 3400).map((f) => [String(f.id), f]));
    expect(at3400.has('F')).toBe(true);
    expect(at3400.get('F')?.parentId).toBeUndefined();
    expect(at3400.get('A')?.parentId).toBe(fid('F'));
    expect(at3400.get('X')?.parentId).toBe(fid('A'));
    expect(at3400.get('B')?.parentId).toBe(fid('X'));
    expect(at3400.get('X1')?.parentId).toBe(fid('B'));
  });

  it('上位領域が居ない年にただ 1 つの下位領域を最上位へ移すと、上位領域は戻る年から居ない（B271）', () => {
    // 集約地物 P は 1100〜1500 年と 1600 年から存在し、下位領域は州 C だけ。1550 年（P のいない年）に
    // C を最上位へ移す。P は 1600 年に下位領域を持たずに戻るので、その年からいなくなる。押す前の
    // パネルも同じ計画で「1600年から自動で消えます」と表示する（carry-notice.test.tsx）。
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const root = project([
      own('P', [
        [1100, aggregate('P'), [], 1500],
        [1600, aggregate('P'), []],
      ]),
      own('C', [[1100, c.feature, c.vertices]]),
    ]);
    const next = commitMove(root, 1550, 'C', parentNone);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    const at1600 = new Map(featuresAt(next, 1600).map((f) => [String(f.id), f]));
    expect(at1600.has('P')).toBe(false);
    expect(at1600.get('C')?.parentId).toBeUndefined();
    // P が居た年の記録はそのまま残る。
    expect(featuresAt(next, 1400).some((f) => String(f.id) === 'P')).toBe(true);
  });

  it('兄弟が終わって途中の年だけ空になる上位領域は、その間だけ居なくなり、下位領域が入る年に戻る（B271）', () => {
    // 国 P の州 A・B。B は 2000 年で終わり、州 S が 2500 年に P へ入る。1500 年に A を最上位へ移すと、
    // P は 2000〜2500 年だけ下位領域がない（直す前は下位領域のない集約地物がその間残っていた）。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 20, 0, 10, 10, 'P');
    const sTop = leafTile('S', 40, 0, 10, 10);
    const sInP = leafTile('S', 40, 0, 10, 10, 'P');
    const root = project([
      own('P', [
        [1000, aggregate('P'), []],
        [2000, aggregate('P'), []],
        [2500, aggregate('P'), []],
      ]),
      own('A', [[1000, a.feature, a.vertices]]),
      own('B', [[1000, b.feature, b.vertices, 2000]]),
      own('S', [
        [1000, sTop.feature, sTop.vertices],
        [2500, sInP.feature, sInP.vertices],
      ]),
    ]);
    const next = commitMove(root, 1500, 'A', parentNone);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(featuresAt(next, 1900).some((f) => String(f.id) === 'P')).toBe(true);
    expect(featuresAt(next, 2200).some((f) => String(f.id) === 'P')).toBe(false);
    const at2600 = new Map(featuresAt(next, 2600).map((f) => [String(f.id), f]));
    expect(at2600.has('P')).toBe(true);
    expect(at2600.get('S')?.parentId).toBe(fid('P'));
    expect(at2600.get('A')?.parentId).toBeUndefined();
  });
});
