// 画面の所属変更は、選んだ地物そのものを移す（国を丸ごと移す段 S2）。
//
// 道具の本体（`useReparentTool`）・3 択のダイアログ（`ReparentOptionsDialog`）・確定の口（`createLiveAffiliationBinding`）を
// 本物のままつなぎ、ダイアログの予告と、確定した後の姿が同じことを固定する。材料は、州 P・州 Q と「A 直轄領」を束ねる国 A、
// 下位領域 Z を持つ連合 U、最上位の W。

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { isLegalNewParent } from '../../domain/affiliation/candidates';
import { affiliationRejectMessage } from '../../domain/affiliation/messages';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { createAnchorEntry } from '../../domain/anchor-series';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { createLeafFeature, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import { buildForest } from '../../domain/hierarchy/forest';
import { createIdGeneratorState } from '../../domain/id-generator';
import type { FeatureId } from '../../domain/ids';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding } from '../consistency-binding';
import { featureShapesAt } from '../discovery/marked-shapes';
import { featuresAt, verticesAt } from '../live-lookup';

import { reparentCarryNotice, reparentCycleNotice } from './carry-notice';
import { REPARENT_CHOICE, ReparentOptionsDialog, type ReparentChoice } from './ReparentOptionsDialog';
import { REPARENT_STRINGS } from './strings';
import { useReparentTool } from './useReparentTool';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

const history = (feature: Feature, vertices: readonly Vertex[] = []): FeatureHistory => ({
  featureId: feature.id,
  series: { entries: [createAnchorEntry(anchorOf(`a-${String(feature.id)}`, [feature], vertices), Y(0))] },
});
const tile = (id: string, x: number, y: number, parent?: string): FeatureHistory => {
  const t = leafTile(id, x, y, 10, 10, parent);
  return history(t.feature, t.vertices);
};
function domainTile(id: string, x: number, parent: string): FeatureHistory {
  const t = leafTile(id, x, 0, 10, 10, parent);
  if (t.feature.kind !== 'leaf') throw new Error('面情報ではない');
  return history(
    createLeafFeature(t.feature.id, t.feature.attributes, t.feature.color, t.feature.shape, { parentId: fid(parent), directDomain: true }),
    t.vertices,
  );
}
/** 国 A（州 P・州 Q・「A 直轄領」D）、連合 U（Z）、最上位の W。どれも 0 年から。 */
const ROOT: DomainProject = {
  histories: [
    history(aggregate('A')),
    tile('P', 0, 0, 'A'),
    tile('Q', 20, 0, 'A'),
    domainTile('D', 40, 'A'),
    history(aggregate('U')),
    tile('Z', 60, 0, 'U'),
    tile('W', 80, 0),
  ],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
};

/** ダイアログを通さずに確定する（材料を作る）。 */
function moved(root: DomainProject, ids: readonly string[], decision: ParentDecision, year: number): DomainProject {
  const built = buildAffiliationProposalForTargets(featuresAt(root, Y(year)), ids.map(fid), decision, {
    idState: createIdGeneratorState(0, 500),
    now: () => 1,
    vertexStore: verticesAt(root, Y(year)),
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error(built.message);
  const result = createLiveAffiliationBinding({ getRoot: () => root }).startProcess(toAffiliationEditProposal(built.proposal, Y(year)));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

/** 道具の本体と 3 択のダイアログを、合成ルートと同じ口でつないだもの。 */
function Screen(props: {
  readonly root: DomainProject;
  readonly year: number;
  readonly targets: readonly string[];
  readonly choice: ReparentChoice;
  readonly parent: string | null;
  readonly onState: (root: DomainProject) => void;
}): JSX.Element {
  const { root, year } = props;
  const at = Y(year);
  const tool = useReparentTool<DomainProject>({
    resolveFeatures: () => featuresAt(root, at),
    anchorTime: () => at,
    resolveStore: () => verticesAt(root, at),
    resolveReservedIds: () => collectRawIds(root),
    startProcess: createLiveAffiliationBinding({ getRoot: () => root }).startProcess,
    onCommitted: (result) => {
      if (result.status === PROCESS_STATUS.Committed) props.onState(result.state);
    },
  });
  if (tool.targetIds.length === 0) {
    return (
      <button type="button" data-testid="arm" onClick={() => { tool.start(); tool.setTargets(props.targets.map(fid)); }}>
        {'構える'}
      </button>
    );
  }
  const forest = buildForest(featuresAt(root, at));
  return (
    <ReparentOptionsDialog
      at={at}
      features={featuresAt(root, at)}
      plan={tool.plan}
      initialChoice={props.choice}
      initialParentId={props.parent === null ? null : fid(props.parent)}
      eligibility={(candidate: FeatureId) => {
        for (const id of tool.plan.movedIds) {
          const verdict = isLegalNewParent(forest, id, candidate);
          if (!verdict.ok) return affiliationRejectMessage(verdict.reason);
        }
        return null;
      }}
      message={tool.message}
      committing={false}
      carryNotice={(destination, ids, features) => reparentCarryNotice(root.histories, features, ids, destination, at, calendar)}
      cycleNotice={(destination, ids, features) => reparentCycleNotice(root.histories, features, ids, destination, at, calendar)}
      onConfirm={(decision, options) => tool.confirmWith(decision, options)}
      onCancel={() => {}}
    />
  );
}

function open(root: DomainProject, year: number, targets: readonly string[], choice: ReparentChoice, parent: string | null) {
  let state: DomainProject | null = null;
  render(<Screen {...{ root, year, targets, choice, parent }} onState={(next) => { state = next; }} />);
  act(() => screen.getByTestId('arm').click());
  return {
    title: screen.getByTestId('reparent-options-title').textContent,
    preview: screen.getByTestId('reparent-preview').textContent ?? '',
    confirmButton: screen.getByTestId('reparent-options-confirm'),
    confirm: (): DomainProject => {
      fireEvent.click(screen.getByTestId('reparent-options-confirm'));
      if (state === null) throw new Error('確定しない');
      return state;
    },
  };
}

/** 道具が対象を地図に塗る形の数（`resolveShapes` に渡しているもの）。 */
const shapeCount = (id: string): number => featureShapesAt(ROOT, Y(1500), fid(id)).length;

const parentAt = (root: DomainProject, id: string, year: number): string | null => {
  const f = featuresAt(root, Y(year)).find((x) => x.id === fid(id));
  return f === undefined ? '居ない' : f.parentId === undefined ? null : String(f.parentId);
};
const issues = (root: DomainProject): number => checkConsistency(root, calendar).inconsistencies.length;
const A = aggregate('A').attributes.name;
const U = aggregate('U').attributes.name;
const P = leafTile('P', 0, 0, 10, 10).feature.attributes.name;

describe('国を選んで所属を変えると、予告も確定も「国を残したまま行き先の下に入れる」になる', () => {
  it('連合 U の下へ: 対象は 1 件、下位領域 3 件ごと移ると言い、国が消えるとは言わない。確定の後も同じ姿', () => {
    expect(issues(ROOT)).toBe(0);
    const h = open(ROOT, 1500, ['A'], REPARENT_CHOICE.Existing, 'U');
    expect(h.title).toBe(REPARENT_STRINGS.optionsTitleWithCount(1));
    expect(h.preview).toContain(REPARENT_STRINGS.previewInto(1, U));
    expect(h.preview).toContain(REPARENT_STRINGS.previewMovesWhole(A, 3));
    expect(h.preview).not.toContain('存在しなくなります');
    expect(h.preview).not.toContain(REPARENT_STRINGS.previewDirectDomainLandLoss);
    const s = h.confirm();
    expect(['A', 'P', 'Q', 'D'].map((id) => parentAt(s, id, 1500))).toEqual(['U', 'A', 'A', 'A']);
    expect(parentAt(s, 'A', 1499)).toBeNull();
    expect(isDirectDomainLeaf(featuresAt(s, Y(1500)).find((f) => f.id === fid('D'))!)).toBe(true);
    expect(issues(s)).toBe(0);
  });

  it('地図の強調は、国の土地の全部（州と直轄領）を塗る', () => {
    expect(['A', 'U', 'W'].map(shapeCount)).toEqual([3, 1, 1]);
  });

  it('最上位へ: 国が連合から独立し、州は国の下のまま。国しか持たない連合だけが自動で消えると言う', () => {
    const under = moved(moved(ROOT, ['A'], parentExisting(fid('U')), 500), ['Z'], parentNone, 600);
    const h = open(under, 1500, ['A'], REPARENT_CHOICE.None, null);
    expect(h.preview).toContain(REPARENT_STRINGS.previewAutoRemoved(U, 'この年'));
    expect(h.preview).not.toContain(REPARENT_STRINGS.previewAutoRemoved(A, 'この年'));
    const s = h.confirm();
    expect(['A', 'P', 'U'].map((id) => parentAt(s, id, 1500))).toEqual([null, 'A', '居ない']);
    expect(issues(s)).toBe(0);
  });

  it('国と、その州を両方選ぶと、州は国と一緒に移ると言い、州は国の下のまま', () => {
    const h = open(ROOT, 1500, ['P', 'A'], REPARENT_CHOICE.Existing, 'U');
    expect(h.title).toBe(REPARENT_STRINGS.optionsTitleWithCount(1));
    expect(h.preview).toContain(REPARENT_STRINGS.previewMovesAlong(P, 1, A));
    const s = h.confirm();
    expect(['A', 'P'].map((id) => parentAt(s, id, 1500))).toEqual(['U', 'A']);
  });

  it('国と、別の国の州を選ぶと、2 件が行き先の下に並ぶ', () => {
    const h = open(ROOT, 1500, ['A', 'Z'], REPARENT_CHOICE.Create, null);
    expect(h.title).toBe(REPARENT_STRINGS.optionsTitleWithCount(2));
    fireEvent.change(screen.getByTestId('reparent-parent-create-name'), { target: { value: '連邦' } });
    const s = h.confirm();
    const fed = String(featuresAt(s, Y(1500)).find((f) => f.attributes.name === '連邦')!.id);
    expect(['A', 'P', 'Z'].map((id) => parentAt(s, id, 1500))).toEqual([fed, 'A', fed]);
  });

  it('すでに行き先の下に居る国: 理由を言って、押せない', () => {
    const h = open(moved(ROOT, ['A'], parentExisting(fid('U')), 500), 1500, ['A'], REPARENT_CHOICE.Existing, 'U');
    expect(h.preview).toContain(`「${A}」はすでに「${U}」の下位領域です。`);
    expect(h.confirmButton).toBeDisabled();
  });

  it('その国の州を行き先にすると、理由を言って、押せない', () => {
    const h = open(ROOT, 1500, ['A'], REPARENT_CHOICE.Existing, 'P');
    expect(screen.getByTestId('reparent-options-ineligible').textContent).toContain('対象の下位領域を、新しい上位領域に指定することはできません');
    expect(h.confirmButton).toBeDisabled();
  });

  it('後の年に行き先が国の下へ入り、止める歴史の錨が無い: 年と名前を言って、押せない', () => {
    // 州 P を集約地物にし（W を P の下へ）、2000 年に連合 U ごと P の下へ。A の歴史の錨は 0 年の 1 本のまま。
    const before = moved(moved(ROOT, ['W'], parentExisting(fid('P')), 0), ['U'], parentExisting(fid('P')), 2000);
    const h = open(before, 1500, ['A'], REPARENT_CHOICE.Existing, 'U');
    expect(screen.getByTestId('reparent-options-ineligible').textContent).toBe(
      `2000年から「${U}」が「${A}」の下位領域になるため、「${A}」を「${U}」の下位領域にはできません。別の上位領域を選んでください。`,
    );
    expect(h.confirmButton).toBeDisabled();
  });
});

describe('B254: 直轄領を別の国へ移すときの予告', () => {
  const landLoss = REPARENT_STRINGS.previewDirectDomainLandLoss;

  it('直轄領を連合 U へ移すと、国 A の土地が減ると先に言う', () => {
    expect(issues(ROOT)).toBe(0);
    const h = open(ROOT, 1500, ['D'], REPARENT_CHOICE.Existing, 'U');
    expect(h.confirmButton).toBeEnabled();
    const next = h.confirm();
    // 予告した年にだけ、元の国の土地から直轄領が外れる。
    expect(parentAt(next, 'D', 1499)).toBe('A');
    expect(parentAt(next, 'D', 1500)).toBe('U');
    expect(isDirectDomainLeaf(featuresAt(next, Y(1500)).find((f) => f.id === fid('D'))!)).toBe(false);
    expect(featureShapesAt(next, Y(1499), fid('A'))).toHaveLength(3);
    expect(featureShapesAt(next, Y(1500), fid('A'))).toHaveLength(2);
    expect(issues(next)).toBe(0);
    expect(h.preview).toContain(landLoss);
  });

  it('最上位に移しても、元の国の土地が減ると先に言う', () => {
    const h = open(ROOT, 1500, ['D'], REPARENT_CHOICE.None, null);
    expect(h.preview).toContain(landLoss);
    const next = h.confirm();
    expect(parentAt(next, 'D', 1500)).toBeNull();
    expect(featureShapesAt(next, Y(1500), fid('A'))).toHaveLength(2);
    expect(issues(next)).toBe(0);
  });

  it('置き場所を A の中に変えると、予告が消える', () => {
    open(ROOT, 1500, ['D'], REPARENT_CHOICE.Existing, 'U');
    expect(screen.getByTestId('reparent-preview')).toHaveTextContent(landLoss);
    fireEvent.click(screen.getByTestId('reparent-parent-open-list'));
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-expand-A'));
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-item-P'));
    expect(screen.getByTestId('reparent-preview')).not.toHaveTextContent(landLoss);
  });

  it('同じ国の下位領域へ移すときは、国の土地が減るとは言わない', () => {
    const h = open(ROOT, 1500, ['D'], REPARENT_CHOICE.Existing, 'P');
    expect(h.confirmButton).toBeEnabled();
    const next = h.confirm();
    expect(parentAt(next, 'D', 1500)).toBe('P');
    expect(featureShapesAt(next, Y(1500), fid('A'))).toHaveLength(3);
    expect(issues(next)).toBe(0);
    expect(h.preview).not.toContain(landLoss);
  });

  it('普通の州を移す場合に直轄領の警告は出さない', () => {
    const province = open(ROOT, 1500, ['P'], REPARENT_CHOICE.Existing, 'U');
    expect(province.preview).not.toContain(landLoss);
  });

  it('すでに選んだ国の下にある場合は確定できず、土地が減るとは言わない', () => {
    const h = open(ROOT, 1500, ['D'], REPARENT_CHOICE.Existing, 'A');
    expect(h.confirmButton).toBeDisabled();
    expect(h.preview).not.toContain(landLoss);
  });
});
