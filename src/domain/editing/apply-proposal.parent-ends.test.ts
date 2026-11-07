// 親が後の年に終わるときの所属変更・結ぶ（B135 の直しの審査で出た指摘）。
//
// A の錨は [3000, 無期限)、既存の子を持つ親候補 P の錨は [3400, 3600)。3500 年に A を P の下へ
// 移す（または A と B を結んで上位領域に P を選ぶ）と、3500 年の切り口には両方居るので受理
// される。ところが親の参照を書き込む `applyPastEdit` は A 自身の終わり（無期限）を引き継ぐので、
// 3600 年以降に「A.parentId = P」だけが残り、読み込みの検査が「上位領域が居ない」
// （dangling-parent）と言っていた。
//
// 決めた動き: **親が居ない区間では所属を外して最上位にする**。既存の動きに揃えた ――
// 集約地物を「○年に終わったことにする」と下位領域はその年から最上位になり（B139）、読み込みの
// 修復も「その年に居ない親を指している区間だけ所属を外す」（`repair.ts` の
// DetachToTopLevelWithin）。同じ 1 本（`detachWhereParentAbsent`）を確定の経路でも通す。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { parentExisting } from '../affiliation/decision';
import { buildAffiliationProposal } from '../affiliation/proposal';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../merge/proposal';
import { propertyInherit } from '../merge/decision';
import {
  createAggregateFeature,
  createLeafFeature,
  type Feature,
  type LeafFeature,
} from '../feature';
import { createIdGeneratorState } from '../id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createGeoParams } from '../geo/geo-params';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import {
  applyAffiliationProposal,
  applyMergeProposal,
  toAffiliationEditProposal,
} from './apply-proposal';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const AT = 3500;
const PARENT_END = 3600;

function square(
  id: string,
  ox: number,
  parentId?: string,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [ox, 0],
    [ox + 10, 0],
    [ox + 10, 10],
    [ox, 10],
  ];
  const vertices = corners.map((c, i) =>
    createVertex(asVertexId(`${id}-v${i}`), { lon: c[0]!, lat: c[1]! }),
  );
  const ring = createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    color,
    createShape([ring]),
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
  return { feature, vertices };
}

function history(
  id: string,
  features: readonly Feature[],
  vertices: readonly Vertex[],
  start: number,
  end: number | null,
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-anc`), createAnchorSnapshot(features, createVertexStore(vertices))),
          timePointYear(start),
          end === null ? null : timePointYear(end),
        ),
      ],
    },
  };
}

/** A・B は 3000 年から無期限。P は既存の子 C を持ち、3400 年から 3600 年で終わる。 */
function project(): DomainProject {
  const a = square('A', 0);
  const b = square('B', 10); // A と辺を接する（結ぶ用）
  const c = square('C', 40, 'P');
  const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), color, [c.feature.id]);
  return {
    histories: [
      history('A', [a.feature], a.vertices, 3000, null),
      history('B', [b.feature], b.vertices, 3000, null),
      history('P', [p, c.feature], c.vertices, 3400, PARENT_END),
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

/** `year` の切り口（錨を引いて、その年に居る地物）。 */
function featuresAtYear(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

function verticesAtYear(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

function parentAt(root: DomainProject, id: FeatureId, year: number): FeatureId | undefined | 'absent' {
  const f = featuresAtYear(root, year).find((x) => x.id === id);
  return f === undefined ? 'absent' : f.parentId;
}

describe('親が後の年に終わる相手への所属変更・結ぶ', () => {
  it('所属変更: 親が居る年は親の下、親が終わった年からは最上位になり、読み込みの検査が通る', () => {
    const root = project();
    const features = featuresAtYear(root, AT);
    const r = buildAffiliationProposal(features, asFeatureId('A'), parentExisting(asFeatureId('P')), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: createVertexStore(verticesAtYear(root, AT)),
    });
    expect(r.status).toBe('proposal');
    if (r.status !== 'proposal') return;
    const next = applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, timePointYear(AT)), calendar);

    expect(parentAt(next, asFeatureId('A'), AT)).toBe(asFeatureId('P'));
    expect(parentAt(next, asFeatureId('A'), PARENT_END - 1)).toBe(asFeatureId('P'));
    // 親が終わった年から、A は最上位（居なくなった親を指したままにしない）。
    expect(parentAt(next, asFeatureId('A'), PARENT_END)).toBeUndefined();
    expect(parentAt(next, asFeatureId('A'), 3700)).toBeUndefined();
    // 親の子の並びにも A が載る（親が居る年だけ）。
    const p = featuresAtYear(next, AT).find((f) => f.id === asFeatureId('P'));
    expect(p?.kind === 'aggregate' && p.childIds.includes(asFeatureId('A'))).toBe(true);
    // 3000〜3500 年の所属（最上位）は変わらない。
    expect(parentAt(next, asFeatureId('A'), 3200)).toBeUndefined();

    const report = checkConsistency(next, calendar);
    expect(report.inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  });

  it('結ぶ: 上位領域に後で終わる親を選ぶと、結んだ地物は親が終わった年から最上位になる', () => {
    const root = project();
    const features = featuresAtYear(root, AT);
    let n = 0;
    const ids = {
      nextFeatureId: () => asFeatureId(`nf-${n++}`),
      nextVertexId: () => asVertexId(`nv-${n++}`),
      nextRingId: () => asRingId(`nr-${n++}`),
    };
    const r = buildMergeProposal({
      features,
      vertices: createVertexStore(verticesAtYear(root, AT)),
      targetIds: [asFeatureId('A'), asFeatureId('B')],
      parentDecision: parentExisting(asFeatureId('P')),
      propertyDecision: propertyInherit(asFeatureId('A')),
      ids,
    });
    expect(r.status).toBe(MERGE_STATUS.Proposal);
    if (r.status !== MERGE_STATUS.Proposal) return;
    const resultId = r.proposal.resultFeatureId;
    const next = applyMergeProposal(root, toMergeEditProposal(r.proposal, timePointYear(AT)), calendar);

    expect(parentAt(next, resultId, AT)).toBe(asFeatureId('P'));
    expect(parentAt(next, resultId, PARENT_END)).toBeUndefined();
    expect(parentAt(next, resultId, 3700)).toBeUndefined();
    const report = checkConsistency(next, calendar);
    expect(report.inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  });
});
