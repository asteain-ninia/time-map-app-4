// B191: 上位領域 P が存在しない年にも、記録は P を指したまま残る。P が削除の連鎖（下位領域を全て失う）でどの年
// からも消えたとき、P の存在しない年の記録が P を指して残らない（削除の確定の最後の掃除が外す）ことを、画面の確定の
// 束ね（consistency-binding）と全部の年からの削除を通して確かめる。
import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { parentExisting, type ParentDecision } from '../domain/affiliation/decision';
import { planAffiliationTargets } from '../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { deleteFeatureFromHistories } from '../domain/deletion/bundle';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-proposal';
import { FEATURE_KIND, type Feature } from '../domain/feature';
import { createGeoParams } from '../domain/geo/geo-params';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../domain/persistence/index';
import { checkBeforeSave, isBlockingPreSaveProblem } from '../domain/persistence/pre-save';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import type { Vertex } from '../domain/vertex';

import { createLiveAffiliationBinding, createLiveKnifeBinding } from './consistency-binding';
import { featuresAt, verticesAt } from './live-lookup';

const calendar = getCalendar('gregorian');
const Y = timePointYear;
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

type Rec = readonly [number, number | null, readonly Feature[], readonly Vertex[]];

function hist(id: string, records: readonly Rec[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, end, features, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, features, vertices), Y(start), end === null ? null : Y(end)),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', geo: createGeoParams(40000, 0.0034), gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

let seq = 0;

function split(root: DomainProject, id: string, year: number, lon: number): { state: DomainProject; piece: FeatureId } {
  const t = Y(year);
  const feature = featuresAt(root, t).find((f) => f.id === fid(id));
  if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) throw new Error(`not-leaf ${id}`);
  const store = verticesAt(root, t);
  const result = executeSplit(feature, store, createOpenKnifeLine([createCoordinate(lon, -80), createCoordinate(lon, 80)]));
  if (result === undefined) throw new Error('cannot-split');
  const p = `s${String((seq += 1))}`;
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`${p}K${String((n += 1))}`),
    nextVertexId: () => asVertexId(`${p}kv${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}kr${String((n += 1))}`),
  };
  const proposal = assembleSplitProposal({
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: createBasicAttributes(`${p}片`, year, year), color: COLOR },
    ids,
  });
  const res = createLiveKnifeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId }).startProcess(
    toEditProposal(proposal, t),
  );
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}`);
  return { state: res.state, piece: proposal.newFeatures[0]!.id };
}

function reparent(root: DomainProject, year: number, targets: readonly string[], decision: ParentDecision): DomainProject {
  const t = Y(year);
  const features = featuresAt(root, t);
  const plan = planAffiliationTargets(features, targets.map(fid));
  const r = buildAffiliationProposalForTargets(features, plan.leafIds, decision, {
    idState: createIdGeneratorState(),
    now: () => 0,
    reservedIds: collectRawIds(root),
    vertexStore: verticesAt(root, t),
  });
  if (r.status !== 'proposal') throw new Error(`proposal:${JSON.stringify(r)}`);
  const p = `r${String((seq += 1))}`;
  let n = 0;
  const res = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`${p}v${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}r${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(r.proposal, t));
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`process:${res.status}`);
  return res.state;
}

function del(root: DomainProject, id: string): DomainProject {
  const out = deleteFeatureFromHistories(root.histories, fid(id), calendar);
  if (out === null) throw new Error(`削除できない ${id}`);
  return { ...root, histories: out.histories };
}

const problems = (root: DomainProject): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}:${i.featureIds.map(String).join(',')}`);

describe('B191: 削除の連鎖でどの年からも消えた上位領域を、その上位領域が存在しない年の記録が指して残らない', () => {
  it('P（K を持ち 1100〜1500 年）の下へ 1200 年に C を移し、1550 年に C を分割し、K と C を全部の年から削除する', () => {
    // K は P の下位領域（P の錨に居候）。C は 1000 年から最上位。K・C・Q は東西に並ぶ。
    const k = leafTile('K', -10, 0, 10, 10, 'P');
    const c = leafTile('C', 0, 0, 10, 10);
    const q = leafTile('Q', 10, 0, 10, 10);
    const root = project([
      hist('P', [[1100, 1500, [aggregate('P', ['K']), k.feature], k.vertices]]),
      hist('C', [[1000, null, [c.feature], c.vertices]]),
      hist('Q', [[1000, null, [q.feature], q.vertices]]),
    ]);
    expect(problems(root)).toEqual([]);
    const moved = reparent(root, 1200, ['C'], parentExisting(fid('P')));
    expect(problems(moved)).toEqual([]);
    const { state: cut } = split(moved, 'C', 1550, 5);
    expect(problems(cut)).toEqual([]);
    const noK = del(cut, 'K');
    expect(problems(noK)).toEqual([]);
    const noC = del(noK, 'C');
    // P がどの年からも消えたなら、それを指す記録は残らない（保存が止まらない）。
    expect(checkBeforeSave(noC, calendar).filter(isBlockingPreSaveProblem).map((p) => `${p.kind}:${String(p.featureId)}`)).toEqual([]);
    expect(problems(noC)).toEqual([]);
  });
});
