// B219: 所属変更で、行き先が確定の年に形を持つ末端でも、行き先がほかの年に持つ直轄領を使い回す（所有者の答え
// 2026-11-22）。板で付けた名前は、その年からの改名。アプリと同じ所属変更の束ね（createLiveAffiliationBinding）を
// 通し、取り消し 1 回で確定の前へ戻り、やり直しで同じ結果に戻ること、保存して開き直しても同じで、読み込みの検査が
// 何も言わないことを固定する。
//
//   npx vitest run src/ui/reparent/b219-reuse-direct-domain.test.tsx

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { parentExisting } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/types';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import { createAggregateFeature, createLeafFeature, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  serialize,
} from '../../domain/persistence/index';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { createLiveAffiliationBinding, type DomainRoot } from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';

import { useReparentTool } from './useReparentTool';

const calendar = getCalendar('gregorian');
const y = timePointYear;
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const P = asFeatureId('P');
const D = asFeatureId('D');
const X = asFeatureId('X');

function rect(
  id: string,
  name: string,
  [w, s, e, n]: readonly [number, number, number, number],
  optional: { parentId?: FeatureId; directDomain?: true; directDomainNamedByUser?: true; directDomainColorByUser?: true } = {},
) {
  const vertices = [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
  ].map(([lon, lat], i) => createVertex(asVertexId(`${id.toLowerCase()}${String(i)}`), { lon: lon!, lat: lat! }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 1000, 1000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    optional,
  );
  return { feature, vertices };
}

function entry(owner: string, features: readonly Feature[], vertices: ReturnType<typeof rect>['vertices'], start: number, end: number | null) {
  return createAnchorEntry(
    createAnchor(asAnchorId(`a-${owner}-${String(start)}`), { features, vertices: createVertexStore(vertices) }),
    y(start),
    end === null ? null : y(end),
  );
}

/**
 * 国 P は 1000〜2500 年に集約地物（直轄領 D「王領」だけ）、2500 年から形を持つ末端。3000 年に P の北半分の中に
 * 最上位の面 X がある。
 */
function root(): DomainRoot {
  const p = rect('P', 'P', [0, 0, 40, 40]);
  const d = rect('D', '王領', [0, 0, 40, 20], { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
  const x = rect('X', 'X', [20, 25, 30, 35]);
  return {
    histories: [
      {
        featureId: P,
        series: {
          entries: [
            entry('P', [createAggregateFeature(P, createBasicAttributes('P', 1000, 1000), COLOR, [D])], [], 1000, 2500),
            entry('P', [p.feature], p.vertices, 2500, null),
          ],
        },
      },
      { featureId: D, series: { entries: [entry('D', [d.feature], d.vertices, 1000, 2500)] } },
      { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 3000, null)] } },
    ],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

function directDomainIds(state: DomainRoot): FeatureId[] {
  const out = new Set<FeatureId>();
  for (const h of state.histories) {
    for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) if (isDirectDomainLeaf(f)) out.add(f.id);
  }
  return [...out];
}

const nameAt = (state: DomainRoot, id: FeatureId, year: number): string | undefined =>
  featuresAt(state, y(year)).find((f) => f.id === id)?.attributes.name;

describe('B219: 所属変更で行き先のほかの年の直轄領を使い回す（束ね・取り消し・開き直し）', () => {
  it('3000 年に X を P の下へ移し、名前を付けると、D を 3000 年から改名する。取り消し 1 回で戻り、やり直しで同じ', () => {
    const before = root();
    const at = y(3000);
    const built = buildAffiliationProposalForTargets(featuresAt(before, at), [X], parentExisting(P), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: verticesAt(before, at),
      reservedIds: collectRawIds(before),
      directDomainNameOverride: '新王領',
    });
    if (built.status !== 'proposal') throw new Error(built.status);
    let n = 0;
    const binding = createLiveAffiliationBinding({
      getRoot: () => before,
      nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
      nextRingId: () => asRingId(`nr-${String((n += 1))}`),
    });
    const result = binding.startProcess(toAffiliationEditProposal(built.proposal, at));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const after = result.state;
    expect(directDomainIds(after)).toEqual([D]);
    expect(featuresAt(after, at).find((f) => f.id === P)?.kind).toBe('aggregate');
    expect(nameAt(after, D, 3000)).toBe('新王領');
    expect(nameAt(after, D, 2000)).toBe('王領');
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);

    const undone = result.command.undo(after).state;
    expect(undone).toEqual(before);
    const redone = result.command.redo(undone).state;
    expect(redone).toEqual(after);

    // 保存して開き直しても同じ。
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(after))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
    const reopened = manifestToProject(parsed.manifest);
    expect(directDomainIds(reopened)).toEqual([D]);
    expect(nameAt(reopened, D, 3000)).toBe('新王領');
    expect(nameAt(reopened, D, 2000)).toBe('王領');
    expect(checkConsistency(reopened, calendar).inconsistencies).toEqual([]);
  });

  it('画面の道（所属変更の道具の確定）でも、板で付けた名前が確定まで届き、D を改名する', () => {
    const before = root();
    const at = y(3000);
    const live = createLiveAffiliationBinding({ getRoot: () => before });
    let committed: ProcessResult<DomainRoot> | undefined;
    const { result } = renderHook(() =>
      useReparentTool<DomainRoot>({
        resolveFeatures: () => featuresAt(before, at),
        resolveStore: () => verticesAt(before, at),
        resolveReservedIds: () => collectRawIds(before),
        anchorTime: () => at,
        startProcess: live.startProcess,
        onCommitted: (r) => {
          committed = r;
        },
      }),
    );
    act(() => result.current.start());
    act(() => result.current.pick(X));
    let ok = false;
    act(() => {
      ok = result.current.confirmWith(parentExisting(P), { directDomainNameOverride: '新王領' });
    });
    expect(ok).toBe(true);
    if (committed?.status !== PROCESS_STATUS.Committed) throw new Error(String(committed?.status));
    const after = committed.state;
    expect(directDomainIds(after)).toEqual([D]);
    expect(nameAt(after, D, 3000)).toBe('新王領');
    expect(nameAt(after, D, 2000)).toBe('王領');
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('確定の年は X が P を覆い尽くして分け残しが無く、3500 年にできるときも、付けた名前が 3500 年の D に届く（審査 2）', () => {
    // X は 3000〜3500 年に P を覆い尽くし、3500 年から P の北半分の中へ縮む。
    const cover = rect('X', 'X', [-5, -5, 45, 45]);
    const small = rect('X', 'X', [20, 25, 30, 35]);
    const base = root();
    const before: DomainRoot = {
      ...base,
      histories: [
        ...base.histories.filter((h) => h.featureId !== X),
        {
          featureId: X,
          series: {
            entries: [
              entry('X', [cover.feature], cover.vertices, 3000, 3500),
              entry('X', [small.feature], small.vertices, 3500, null),
            ],
          },
        },
      ],
    };
    const at = y(3000);
    const live = createLiveAffiliationBinding({ getRoot: () => before });
    let committed: ProcessResult<DomainRoot> | undefined;
    const { result } = renderHook(() =>
      useReparentTool<DomainRoot>({
        resolveFeatures: () => featuresAt(before, at),
        resolveStore: () => verticesAt(before, at),
        resolveReservedIds: () => collectRawIds(before),
        anchorTime: () => at,
        startProcess: live.startProcess,
        onCommitted: (r) => {
          committed = r;
        },
      }),
    );
    act(() => result.current.start());
    act(() => result.current.pick(X));
    act(() => {
      result.current.confirmWith(parentExisting(P), { directDomainNameOverride: '新王領' });
    });
    if (committed?.status !== PROCESS_STATUS.Committed) throw new Error(String(committed?.status));
    const after = committed.state;
    expect(directDomainIds(after)).toEqual([D]);
    expect(nameAt(after, D, 3200)).toBeUndefined();
    expect(nameAt(after, D, 3600)).toBe('新王領');
    expect(nameAt(after, D, 2000)).toBe('王領');
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });
});
