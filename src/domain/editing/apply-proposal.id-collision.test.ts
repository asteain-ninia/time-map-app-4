// 所属変更で新しく作る集約地物の id が、確定の年に居ない地物の id とぶつかる形（B209）。
//
// 提案の採番は、渡された切り口（確定の年に居る地物）の id だけを避けていた。別の年にだけ居る
// 地物 X が採番の最初の候補と同じ id を持っていると、新しい上位領域が X と同じ id になり、確定の
// 手順 3 が X の系列を新しい上位領域の系列で置き換えて、X の記録が丸ごと消えた。
//
// 直し: 提案を組むときに、プロジェクトの全部の年の id（`reservedIds`）を避けて採番する。確定の
// 側は、既にある id の地物を新しく作る提案を断る（置き換えない）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { parentCreate, parentNone } from '../affiliation/decision';
import { buildAffiliationProposal } from '../affiliation/proposal';
import { createLeafFeature, type Feature, type LeafFeature } from '../feature';
import { createIdGeneratorState, nextRawId } from '../id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { collectRawIds } from '../promotion/materialize-over-time';
import { createGeoParams } from '../geo/geo-params';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { applyAffiliationProposal, toAffiliationEditProposal } from './apply-proposal';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const AT = 3500;
const NOW = 7;

/** 新しい採番器が `NOW` の時刻で最初に出す地物の id（提案が新しい上位領域に付けようとする id）。 */
const FIRST_MINTED = nextRawId('f', createIdGeneratorState(), () => NOW).value;

function square(id: string, ox: number): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [ox, 0],
    [ox + 10, 0],
    [ox + 10, 10],
    [ox, 10],
  ];
  const vertices = corners.map((c, i) => createVertex(asVertexId(`${id}-v${i}`), { lon: c[0]!, lat: c[1]! }));
  const ring = createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id));
  const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), color, createShape([ring]));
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

/** A は 3000 年から無期限。X は [100, 200) にだけ居て、id が採番の最初の候補と同じ。 */
function project(): DomainProject {
  const a = square('A', 0);
  const x = square(FIRST_MINTED, 40);
  return {
    histories: [
      history('A', [a.feature], a.vertices, 3000, null),
      history(FIRST_MINTED, [x.feature], x.vertices, 100, 200),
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

describe('所属変更で新しく作る上位領域の id（B209）', () => {
  it('プロジェクトの全部の年の id を避けて採番し、確定の年に居ない地物の記録を残す', () => {
    const root = project();
    const r = buildAffiliationProposal(
      featuresAtYear(root, AT),
      asFeatureId('A'),
      parentCreate({ name: '連邦' }, parentNone),
      {
        idState: createIdGeneratorState(),
        now: () => NOW,
        vertexStore: createVertexStore(verticesAtYear(root, AT)),
        reservedIds: collectRawIds(root),
      },
    );
    expect(r.status).toBe('proposal');
    if (r.status !== 'proposal') return;
    expect(r.proposal.createdIds).toHaveLength(1);
    expect(r.proposal.createdIds).not.toContain(asFeatureId(FIRST_MINTED));

    const next = applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, timePointYear(AT)), calendar);

    // X は 150 年に元の形のまま居る（新しい上位領域に置き換わっていない）。
    const x = featuresAtYear(next, 150).find((f) => f.id === asFeatureId(FIRST_MINTED));
    expect(x?.kind).toBe('leaf');
    expect(x).toEqual(featuresAtYear(root, 150).find((f) => f.id === asFeatureId(FIRST_MINTED)));
    // A は新しい上位領域の下に居る。
    const a = featuresAtYear(next, AT).find((f) => f.id === asFeatureId('A'));
    expect(a?.parentId).toBe(r.proposal.createdIds[0]);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
  });

  it('上位領域を 2 段で作るときも、どちらの id も別の年の id を避け、互いにもぶつからない', () => {
    const root = project();
    const second = nextRawId('f', { counter: 1, time: NOW }, () => NOW).value;
    const r = buildAffiliationProposal(
      featuresAtYear(root, AT),
      asFeatureId('A'),
      parentCreate({ name: '州' }, parentCreate({ name: '連邦' }, parentNone)),
      {
        idState: createIdGeneratorState(),
        now: () => NOW,
        vertexStore: createVertexStore(verticesAtYear(root, AT)),
        reservedIds: new Set([...collectRawIds(root), second]),
      },
    );
    expect(r.status).toBe('proposal');
    if (r.status !== 'proposal') return;
    const created = r.proposal.createdIds;
    expect(created).toHaveLength(2);
    expect(new Set(created).size).toBe(2);
    expect(created).not.toContain(asFeatureId(FIRST_MINTED));
    expect(created).not.toContain(asFeatureId(second));
  });

  it('既にある id の地物を新しく作る提案は、確定で断る（記録を置き換えない）', () => {
    const root = project();
    // 全部の年の id を渡さずに組むと、提案は X と同じ id の上位領域を作ろうとする。
    const r = buildAffiliationProposal(
      featuresAtYear(root, AT),
      asFeatureId('A'),
      parentCreate({ name: '連邦' }, parentNone),
      {
        idState: createIdGeneratorState(),
        now: () => NOW,
        vertexStore: createVertexStore(verticesAtYear(root, AT)),
      },
    );
    expect(r.status).toBe('proposal');
    if (r.status !== 'proposal') return;
    expect(r.proposal.createdIds).toEqual([asFeatureId(FIRST_MINTED)]);
    expect(() =>
      applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, timePointYear(AT)), calendar),
    ).toThrow();
  });
});
