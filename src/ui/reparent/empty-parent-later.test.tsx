// 所属変更で空になって消えた上位領域を、後の年の記録が指したままにしない。
//
// 連合 F の下に国 A、A の下に州 X、X の下に郡 X1。別に国 B（郡 C）があり、3400 年から B は州 X の下位領域に
// なる。3200 年に連合 F を選んで B へ移すと、画面は対象を末端まで畳んで郡 X1 だけを移す。空になった X・A・F は
// 3200 年の記録から消えるが、X の 3400 年の記録（B を下位領域に持つ）は残り、もう居ない A を指していた
// （読み込みの検査は「上位領域が居ない」と言い、次に開いたときに修復を聞かれる）。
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

describe('所属変更: 空になって消えた上位領域を、後の年の記録が指したままにしない', () => {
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
    // 3400 年に再び現れる州 X は、もう居ない国 A から外れて最上位になる。B は X の下、X1 は B の下。
    const at3400 = new Map(featuresAt(next, 3400).map((f) => [String(f.id), f]));
    expect(at3400.has('A')).toBe(false);
    expect(at3400.has('F')).toBe(false);
    expect(at3400.get('X')?.parentId).toBeUndefined();
    expect(at3400.get('B')?.parentId).toBe(fid('X'));
    expect(at3400.get('X1')?.parentId).toBe(fid('B'));
  });
});
