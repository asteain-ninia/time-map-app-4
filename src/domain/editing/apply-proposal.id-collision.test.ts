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
import { parentCreate, parentExisting, parentNone } from '../affiliation/decision';
import { aggregatesAbsentAfterMove } from '../affiliation/preview';
import { buildAffiliationProposal } from '../affiliation/proposal';
import { createAggregateFeature, createLeafFeature, type Feature, type LeafFeature } from '../feature';
import { createIdGeneratorState, nextRawId } from '../id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { collectRawIds, materializeDirectDomainOverTime } from '../promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { applyAffiliationProposal, toAffiliationEditProposal } from './apply-affiliation-proposal';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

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
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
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

// 同じ確定で消える地物の id を、後の年に新しく作る直轄領が使う形。
//
// 行き先 P は確定の年（3500）には集約地物で、4000 年から形を持つ末端へ戻る（それまでの子 C は 4000 年に終わる）。
// 移す地物 A の元の上位領域 G は、3500 年に始まる錨 1 本だけの集約地物で、A を失うと系列ごと無くなる。G の id は
// 時刻 0 の採番の最初の候補と同じ。確定は G を消した後で、4000 年からの P の直轄領を時刻 0 の採番で作るので、
// 避ける id を確定の途中の記録だけから集めると、直轄領が G と同じ id になった。
describe('所属変更で後の年に新しく作る直轄領の id', () => {
  /** 時刻 0 の採番が最初に出す地物の id（後の年の直轄領に付けようとする id）。 */
  const FIRST_DETERMINISTIC = nextRawId('f', createIdGeneratorState(), () => 0).value;
  const G = asFeatureId(FIRST_DETERMINISTIC);
  const P = asFeatureId('P');

  function laterLeafProject(): DomainProject {
    const base = project();
    const a = square('A', 20);
    const c = square('C', 0);
    const pLeaf = square('P', 0);
    const wide = [
      [0, 0],
      [40, 0],
      [40, 40],
      [0, 40],
    ].map((xy, i) => createVertex(asVertexId(`P-w${i}`), { lon: xy[0]!, lat: xy[1]! }));
    const pLater = createLeafFeature(
      P,
      pLeaf.feature.attributes,
      color,
      createShape([createTerritoryRing(asRingId('P-r'), wide.map((v) => v.id))]),
    );
    const attrs = (name: string) => createBasicAttributes(name, 0, 9999);
    const entry = (owner: string, features: readonly Feature[], vertices: readonly Vertex[], start: number, end: number | null) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`${owner}-anc-${String(start)}`), createAnchorSnapshot(features, createVertexStore(vertices))),
        timePointYear(start),
        end === null ? null : timePointYear(end),
      );
    const withParent = (leaf: LeafFeature, parentId: typeof P): LeafFeature =>
      createLeafFeature(leaf.id, leaf.attributes, leaf.color, leaf.shape, { parentId });
    return {
      ...base,
      histories: [
        {
          featureId: P,
          series: {
            entries: [
              entry('P', [createAggregateFeature(P, attrs('P'), color)], [], 3000, 4000),
              entry('P', [pLater], wide, 4000, null),
            ],
          },
        },
        history('C', [withParent(c.feature, P)], c.vertices, 3000, 4000),
        history(FIRST_DETERMINISTIC, [createAggregateFeature(G, attrs('G'), color)], [], AT, null),
        history('A', [withParent(a.feature, G)], a.vertices, AT, null),
      ],
    };
  }

  function confirm(root: DomainProject): DomainProject {
    const r = buildAffiliationProposal(featuresAtYear(root, AT), asFeatureId('A'), parentExisting(P), {
      idState: createIdGeneratorState(),
      now: () => NOW,
      vertexStore: createVertexStore(verticesAtYear(root, AT)),
      reservedIds: collectRawIds(root),
    });
    if (r.status !== 'proposal') throw new Error(`提案が組めない: ${r.status}`);
    expect(aggregatesAbsentAfterMove(featuresAtYear(root, AT), [asFeatureId('A')], P)).toEqual([G]);
    return applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, timePointYear(AT)), calendar);
  }

  /** どこかの年の記録に集約地物として居る地物の id。 */
  const aggregateIdsEver = (root: DomainProject) =>
    root.histories.flatMap((h) =>
      h.series.entries.flatMap((e) => e.anchor.snapshot.features.filter((f) => f.kind === 'aggregate').map((f) => f.id)),
    );

  it('同じ確定で消えた上位領域の id を使わない', () => {
    const root = laterLeafProject();
    const next = confirm(root);

    // G はどの年にも居なくなり、4000 年からの P は集約地物 ＋ 直轄領 ＋ A。
    expect(aggregateIdsEver(next)).not.toContain(G);
    const at4000 = featuresAtYear(next, 4000);
    expect(at4000.find((f) => f.id === P)?.kind).toBe('aggregate');
    const directDomain = at4000.find((f) => f.kind === 'leaf' && f.directDomain === true);
    expect(directDomain?.parentId).toBe(P);
    // 新しい直轄領の id は、編集の前のどの id とも違う。
    const before = collectRawIds(root);
    expect(before.has(String(directDomain?.id))).toBe(false);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
  });

  it('同じ記録から 2 回確定しても同じ結果になる（やり直しで id が食い違わない）', () => {
    const root = laterLeafProject();
    expect(confirm(root)).toEqual(confirm(root));
  });

  it('確定の年に形を持つ末端の行き先（子が覆い尽くし、後の年に縮む）でも、消えた上位領域の id を使わない', () => {
    // P は 3000 年から (0,0)-(10,10) の末端地物。A は 3500 年に P と同じ形で、4000 年に (0,0)-(5,5) へ縮む。確定の
    // 年は直轄領が不要で（提案は直轄領を作らない）、4000 年からの直轄領は時刻 0 の採番で作る。
    const base = project();
    const p = square('P', 0);
    const big = square('A', 0);
    const small = [
      [0, 0],
      [5, 0],
      [5, 5],
      [0, 5],
    ].map((xy, i) => createVertex(asVertexId(`A-s${i}`), { lon: xy[0]!, lat: xy[1]! }));
    const attrs = createBasicAttributes('A', 0, 9999);
    const aAt = (ring: readonly Vertex[]): LeafFeature =>
      createLeafFeature(asFeatureId('A'), attrs, color, createShape([createTerritoryRing(asRingId('A-r'), ring.map((v) => v.id))]), {
        parentId: G,
      });
    const entry = (features: readonly Feature[], vertices: readonly Vertex[], start: number) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`A-anc-${String(start)}`), createAnchorSnapshot(features, createVertexStore(vertices))),
        timePointYear(start),
        null,
      );
    const root: DomainProject = {
      ...base,
      histories: [
        history('P', [p.feature], p.vertices, 3000, null),
        history(
          FIRST_DETERMINISTIC,
          [createAggregateFeature(G, createBasicAttributes('G', 0, 9999), color)],
          [],
          AT,
          null,
        ),
        {
          featureId: asFeatureId('A'),
          series: { entries: [entry([aAt(big.vertices)], big.vertices, AT), entry([aAt(small)], small, 4000)] },
        },
      ],
    };
    const next = confirm(root);

    // G はどの年にも居なくなる（残っていれば、採番は直しが無くても G の id を避ける）。
    expect(aggregateIdsEver(next)).not.toContain(G);
    expect(featuresAtYear(next, AT).some((f) => f.kind === 'leaf' && f.directDomain === true)).toBe(false);
    const at4000 = featuresAtYear(next, 4000);
    expect(at4000.find((f) => f.id === asFeatureId('A'))?.parentId).toBe(P);
    const directDomain = at4000.find((f) => f.kind === 'leaf' && f.directDomain === true);
    expect(directDomain?.parentId).toBe(P);
    expect(collectRawIds(root).has(String(directDomain?.id))).toBe(false);
  });

  it('型の id が避ける id にあれば、名前はそのままで id だけ採番し直す', () => {
    // 末端 P（3000 年から）の中に子 A が居る記録を、直轄領の型つきで作り替える。
    const p = square('P', 0);
    const inner = [
      [2, 2],
      [6, 2],
      [6, 6],
      [2, 6],
    ].map((xy, i) => createVertex(asVertexId(`A-i${i}`), { lon: xy[0]!, lat: xy[1]! }));
    const a = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('A', 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId('A-r'), inner.map((v) => v.id))]),
      { parentId: P },
    );
    const root: DomainProject = {
      ...project(),
      histories: [history('P', [p.feature], p.vertices, 3000, null), history('A', [a], inner, 3000, null)],
    };
    const template = createLeafFeature(asFeatureId('gone'), createBasicAttributes('王領', 0, 9999), color, p.feature.shape, {
      parentId: P,
      directDomain: true,
    });
    const directDomainWith = (options: { avoidIds?: ReadonlySet<string> }) =>
      featuresAtYear(
        materializeDirectDomainOverTime(root, P, calendar, { directDomainTemplate: template, ...options }),
        3000,
      ).find((f) => f.kind === 'leaf' && f.directDomain === true);
    expect(directDomainWith({})?.id).toBe(asFeatureId('gone'));
    const avoided = directDomainWith({ avoidIds: new Set(['gone']) });
    expect(avoided?.id).toBe(asFeatureId(FIRST_DETERMINISTIC));
    // 名前は id を採番し直さないときと同じ（型は id だけを運ぶ。名前は区間ごとの P から作る。B303）。
    expect(avoided?.attributes.name).toBe(directDomainWith({})?.attributes.name);
  });
});
