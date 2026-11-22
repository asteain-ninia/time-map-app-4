// 所属変更で空になって消えた上位領域は、下位領域が戻る年に戻る（B229）。
//
// 連合 F の下に国 A、A の下に州 X、X の下に郡 X1。別に国 B（郡 C）があり、3400 年から B は州 X の下位領域に
// なる。3200 年に連合 F を選んで B へ移すと、画面は対象を末端まで畳んで郡 X1 だけを移す。空になった X・A・F は
// 3200 年から消える。X の 3400 年の記録（B を下位領域に持つ）は残るので、X が再び現れる 3400 年に A・F も戻る
// （直す前は A・F が戻らず、X の記録は居ない A を指して、読み込みの検査が「上位領域が居ない」と言っていた）。
//
// 確定は画面と同じ道（対象を畳む `planAffiliationTargets` → 提案 `buildAffiliationProposalForTargets` →
// 本物の束ね `createLiveAffiliationBinding`）を通す。細かい形は
// `src/domain/editing/apply-proposal.later-records.test.ts` が見る。
//
//   npx vitest run src/ui/reparent/empty-parent-later.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentExisting } from '../../domain/affiliation/decision';
import { planAffiliationTargets } from '../../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import type { Feature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asRingId, asVertexId } from '../../domain/ids';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding } from '../consistency-binding';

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

function union(): DomainProject {
  const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
  const c = leafTile('C', 20, 0, 10, 10, 'B');
  return {
    histories: [
      own('F', [[0, aggregate('F', ['A']), []]]),
      own('A', [[0, aggregate('A', ['X'], 'F'), []]]),
      own('X', [
        [0, aggregate('X', ['X1'], 'A'), []],
        [3400, aggregate('X', ['B', 'X1'], 'A'), []],
      ]),
      own('X1', [[0, x1.feature, x1.vertices]]),
      own('B', [
        [0, aggregate('B', ['C']), []],
        [3400, aggregate('B', ['C'], 'X'), []],
      ]),
      own('C', [[0, c.feature, c.vertices]]),
    ],
    settings: {
      calendarId: 'gregorian',
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

function featuresAt(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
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
  it('3200 年に連合 F を選んで B へ移すと確定し、確定した記録に読み込みの検査は何も言わない', () => {
    const root = union();
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const leaves = planAffiliationTargets(featuresAt(root, 3200), [fid('F')]).leafIds;
    expect(leaves).toEqual([fid('X1')]);
    const r = buildAffiliationProposalForTargets(featuresAt(root, 3200), leaves, parentExisting(fid('B')), {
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
});

// 記録が自分の系列とほかの地物の錨の中に分かれている地物（年が重ならないので読み込みの検査は何も言わない）。
// 直す前は、計画が見る記録と確定が切る記録が食い違い、消えるはずの国が残るか、「内部エラー」の断りで止まった
// （B229 の審査）。
describe('所属変更: 記録が自分の系列と上位領域の錨の中に分かれていても確定する', () => {
  function commit(root: DomainProject, targetId: string, parentId: string) {
    const r = buildAffiliationProposalForTargets(featuresAt(root, 3200), [fid(targetId)], parentExisting(fid(parentId)), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: createVertexStore(verticesAt(root, 3200)),
    });
    if (r.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(r)}`);
    let n = 0;
    return createLiveAffiliationBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
      nextRingId: () => asRingId(`nr-${String((n += 1))}`),
    }).startProcess(toAffiliationEditProposal(r.proposal, Y(3200)));
  }
  function withNationD(histories: readonly FeatureHistory[]): DomainProject {
    const d1 = leafTile('D1', 0, 40, 10, 10, 'D');
    return { ...union(), histories: [...histories, own('D', [[0, aggregate('D', ['D1']), []]]), own('D1', [[0, d1.feature, d1.vertices]])] };
  }

  it('移す州 P が 3300 年までは国 A の錨の中、3300 年からは自分の系列でも、内部エラーにならず確定する', () => {
    const p = leafTile('P', 0, 0, 10, 10, 'A');
    const a = aggregate('A', ['P']);
    const root = withNationD([
      {
        featureId: fid('A'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-A-0', [a, p.feature], p.vertices), Y(0), Y(3300)),
            createAnchorEntry(anchorOf('anc-A-3300', [a], []), Y(3300), null),
          ],
        },
      },
      own('P', [[3300, p.feature, p.vertices]]),
    ]);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const result = commit(root, 'P', 'D');
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(checkConsistency(result.state, calendar).inconsistencies).toEqual([]);
    for (const year of [3200, 3300]) {
      const at = new Map(featuresAt(result.state, year).map((f) => [String(f.id), f]));
      expect(at.get('P')?.parentId).toBe(fid('D'));
      expect(at.has('A')).toBe(false);
    }
  });

  it('消える国 A が 3100 年までは自分の系列、3100 年からは連合 F の錨の中でも、A は 3200 年から消える', () => {
    const p = leafTile('P', 0, 0, 10, 10, 'A');
    const k1 = leafTile('K1', 20, 0, 10, 10, 'K');
    const a = aggregate('A', ['P'], 'F');
    const f = aggregate('F', ['A', 'K']);
    const root = withNationD([
      {
        featureId: fid('F'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-F-0', [f], []), Y(0), null),
            createAnchorEntry(anchorOf('anc-F-3100', [f, a], []), Y(3100), null),
          ],
        },
      },
      { featureId: fid('A'), series: { entries: [createAnchorEntry(anchorOf('anc-A-0', [a], []), Y(0), Y(3100))] } },
      own('P', [[0, p.feature, p.vertices]]),
      own('K', [[0, aggregate('K', ['K1'], 'F'), []]]),
      own('K1', [[0, k1.feature, k1.vertices]]),
    ]);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const result = commit(root, 'P', 'D');
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(checkConsistency(result.state, calendar).inconsistencies).toEqual([]);
    expect(featuresAt(result.state, 3150).some((x) => x.id === fid('A'))).toBe(true);
    expect(featuresAt(result.state, 3200).some((x) => x.id === fid('A'))).toBe(false);
  });
});
