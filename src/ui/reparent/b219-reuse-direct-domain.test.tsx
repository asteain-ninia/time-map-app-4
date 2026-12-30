// B219: 所属変更で、行き先が確定の年に形を持つ末端でも、行き先がほかの年に持つ直轄領を使い回す（所有者の答え
// 2026-11-22）。板で付けた名前は、その年からの改名。アプリと同じ所属変更の束ね（createLiveAffiliationBinding）を
// 通し、取り消し 1 回で確定の前へ戻り、やり直しで同じ結果に戻ること、保存して開き直しても同じで、読み込みの検査が
// 何も言わないことを固定する。
//
//   npx vitest run src/ui/reparent/b219-reuse-direct-domain.test.tsx

import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { affiliationRejectMessage, destinationCandidateFeatures, isLegalNewParent, reusedDirectDomainName } from '../../domain/affiliation/index';
import { absentAggregates } from '../../domain/hierarchy/existence';
import { buildForest } from '../../domain/hierarchy/forest';
import { parentExisting } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/types';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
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
import { createLiveAffiliationBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, recordedFeaturesAt, verticesAt } from '../live-lookup';

import { ReparentOptionsDialog, REPARENT_CHOICE } from './ReparentOptionsDialog';
import { useReparentTool } from './useReparentTool';
import { presentPreviewTrial } from './preview-decision';
import { affiliationRecordPresentation } from './record-preview';
import { affiliationRecordPreview } from './fixtures-record-preview';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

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
 * 国 P は 1000〜2500 年は集約地物（直轄領 D「王領」のみ）で、2500 年から形を持つ末端地物になる。3000 年に P の
 * 北半分の中に最上位の面 X がある。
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
            entry('P', [createAggregateFeature(P, createBasicAttributes('P', 1000, 1000), COLOR)], [], 1000, 2500),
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
    uiSettings: DEFAULT_UI_SETTINGS,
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
    expect(nameAt(after, D, 2000)).toBeUndefined();
    expect(recordedFeaturesAt(after, y(2000)).find(f => f.id === D)?.attributes.name).toBe('王領');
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
    expect(nameAt(reopened, D, 2000)).toBeUndefined();
    expect(recordedFeaturesAt(reopened, y(2000)).find(f => f.id === D)?.attributes.name).toBe('王領');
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
    expect(nameAt(after, D, 2000)).toBeUndefined();
    expect(recordedFeaturesAt(after, y(2000)).find(f => f.id === D)?.attributes.name).toBe('王領');
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it.each([{input:'新王領',expected:'新王領'},{input:'',expected:'王領'},{input:'P 直轄領',expected:'P 直轄領'}])('確定の年は X が P を覆い尽くして分け残しが無く、3500 年にできるときも、入力=$input が実際の D の差分と一致する（審査 2）', async ({input,expected}) => {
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
    expect(checkConsistency(before, calendar).inconsistencies.some((issue) =>
      issue.kind === 'terminal-exclusion' && issue.featureIds.includes(X) && issue.featureIds.includes(P),
    )).toBe(true);
    const { applyChosenRepairs, buildRepairRows, defaultRepairChoices, REPAIR_OUTCOME } = await import('../file-ops/repair-flow');
    const report = checkConsistency(before, calendar);
    const rows = buildRepairRows(report, { project: before, calendar });
    const repaired = applyChosenRepairs(before, rows, defaultRepairChoices(rows), calendar);
    expect(repaired.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (repaired.outcome !== REPAIR_OUTCOME.Applied) return;
    expect(repaired.project).toBe(before);
    expect(repaired.kept?.some((issue) => issue.kind === 'terminal-exclusion')).toBe(true);
    const at = y(3000);
    const opened = repaired.project;
    const features = featuresAt(opened, at);
    const recorded = recordedFeaturesAt(opened, at);
    const forest = buildForest(destinationCandidateFeatures(features, absentAggregates(recorded)));
    const live = createLiveAffiliationBinding({ getRoot: () => opened });
    let committed: ProcessResult<DomainRoot> | undefined;
    const { result } = renderHook(() =>
      useReparentTool<DomainRoot>({
        resolveFeatures: () => featuresAt(opened, at),
        resolveRecordedFeatures: () => recordedFeaturesAt(opened, at),
        resolveStore: () => verticesAt(opened, at),
        resolveReservedIds: () => collectRawIds(opened),
        anchorTime: () => at,
        startProcess: live.startProcess,
        readPreviewRoot: () => opened,
        onCommitted: (r) => {
          committed = r;
        },
      }),
    );
    act(() => result.current.start());
    act(() => result.current.pick(X));
    const plan = result.current.plan;
    expect(plan.movedIds).toEqual([X]);
    expect(isLegalNewParent(forest, X, P).ok).toBe(true);
    const nameOf = (ownerId: FeatureId, targetIds: readonly FeatureId[]) =>
      reusedDirectDomainName(opened.histories, ownerId, targetIds, at, calendar);
    expect(nameOf(P, plan.movedIds)).toBe('王領');
    render(
      <ReparentOptionsDialog
        at={at}
        features={features}
        recordedFeatures={recorded}
        plan={plan}
        initialChoice={REPARENT_CHOICE.Existing}
        initialParentId={P}
        eligibility={(candidateId) => {
          for (const movedId of plan.movedIds) {
            const verdict = isLegalNewParent(forest, movedId, candidateId);
            if (!verdict.ok) return affiliationRejectMessage(verdict.reason);
          }
          return null;
        }}
        message={null}
        committing={false}
        reusedDirectDomainName={nameOf}
        recordPreview={(decision,options)=>{
          return presentPreviewTrial(result.current.previewTrialWith(decision,options),
            (trial) => affiliationRecordPresentation(opened,trial,calendar));
        }}
        onConfirm={(decision, options) => { result.current.confirmWith(decision, options); }}
        onCancel={() => {}}
      />,
    );
    const field = screen.getByTestId('reparent-direct-domain-name');
    expect(field).toHaveAttribute('placeholder', '王領');
    expect(screen.getByTestId('reparent-direct-domain')).toHaveTextContent('残りの領域が生じる場合');
    fireEvent.change(field, { target: { value: input } });
    expect(screen.getByTestId('reparent-preview')).toHaveTextContent('残りの領域が生じる場合');
    await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    const preview=screen.getByTestId('reparent-preview').textContent ?? '';
    // 試しが済めば、確定の年は州が国を覆い尽くすと分かる（B469。下の 3200 年の直轄領の有無と同じ）。
    expect(preview).toContain('この年には、残りの領域は生じません。');
    expect(preview).not.toContain('残りの領域が生じる場合');
    expect(committed).toBeUndefined();
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    if (committed?.status !== PROCESS_STATUS.Committed) throw new Error(String(committed?.status));
    const after = committed.state;
    expect(affiliationRecordPreview(opened,after,calendar)).not.toBeNull();
    for(const line of affiliationRecordPreview(opened,after,calendar) ?? []) expect(preview).toContain(line);
    expect(preview).toContain(expected);
    expect(directDomainIds(after)).toEqual([D]);
    expect(nameAt(after, D, 3200)).toBeUndefined();
    expect(nameAt(after, D, 3600)).toBe(expected);
    expect(nameAt(after, D, 2000)).toBeUndefined();
    expect(recordedFeaturesAt(after, y(2000)).find(f => f.id === D)?.attributes.name).toBe('王領');
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    const serialized = serialize(after);
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialized)) as unknown);
    expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) return;
    const reopened = manifestToProject(parsed.manifest);
    expect(serialize(reopened)).toEqual(serialized);
    expect(nameAt(reopened, D, 3200)).toBeUndefined();
    expect(nameAt(reopened, D, 3600)).toBe(expected);
  });
});
