import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';

import { createAnchorEntry, resolveAt, type AnchorEntry } from '../../domain/anchor-series';
import { parentExisting, type ParentDecision } from '../../domain/affiliation/decision';
import { CARRY_ACROSS_ABSENCE } from '../../domain/affiliation/parent-carry';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { applyAffiliationProposal, toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import type { Feature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { checkConsistency } from '../../domain/persistence/consistency';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore, type Vertex } from '../../domain/vertex';
import { createSessionStore } from '../state/store';
import { useToolPreviewNotices } from '../useToolPreviewNotices';
import type { ReparentCommitOptions } from './preview-decision';
import { REPARENT_CHOICE, ReparentOptionsDialog } from './ReparentOptionsDialog';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const cal = getCalendar('gregorian');
const y = timePointYear;
const at = y(2100);

function entry(id: string, start: number, end: number | null, feature: Feature, vertices: Vertex[] = []): AnchorEntry {
  return createAnchorEntry(anchorOf(`${id}@${start}`, [feature], vertices), y(start), end === null ? null : y(end));
}

function history(id: string, entries: AnchorEntry[]): FeatureHistory {
  return { featureId: fid(id), series: { entries } };
}

function fixture(parentEnd = 2350, gap = true): DomainProject {
  const ac = leafTile('AC', -30, 0, 2, 2, 'A');
  const pc = leafTile('PC', 10, 0, 2, 2, 'P');
  return {
    histories: [
      history('A', gap ? [
        entry('A', 2000, 2150, aggregate('A')),
        entry('A', 2150, 2250, aggregate('A')),
        entry('A', 2250, null, aggregate('A')),
      ] : [entry('A', 2000, null, aggregate('A'))]),
      history('AC', gap ? [
        entry('AC', 2000, 2150, ac.feature, ac.vertices),
        entry('AC', 2250, null, ac.feature, ac.vertices),
      ] : [entry('AC', 2000, null, ac.feature, ac.vertices)]),
      history('P', [entry('P', 2000, parentEnd, aggregate('P'))]),
      history('PC', [entry('PC', 2000, parentEnd, pc.feature, pc.vertices)]),
    ],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: false },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function rawParent(root: DomainProject, year: number) {
  const a = root.histories.find((h) => h.featureId === fid('A'))!;
  const r = resolveAt(a.series, y(year), cal);
  if (r.kind !== 'present') throw new Error('A has no recorded anchor');
  return r.entry.anchor.snapshot.features.find((f) => f.id === fid('A'))?.parentId;
}

function mount(root: DomainProject) {
  expect(checkConsistency(root, cal).inconsistencies).toEqual([]);
  const store = createSessionStore({ initialDomain: root, initial: { currentTime: at } });
  const { result } = renderHook(() => useToolPreviewNotices(store, cal));
  const entries = root.histories.flatMap((h) => {
    const r = resolveAt(h.series, at, cal);
    return r.kind === 'present' ? [r.entry] : [];
  });
  const features = entries.flatMap((e) => e.anchor.snapshot.features);
  const confirmed = vi.fn((decision: ParentDecision, options: ReparentCommitOptions) => {
    expect(decision).toEqual(parentExisting(fid('P')));
    const built = buildAffiliationProposalForTargets(features, [fid('A')], decision, {
      idState: createIdGeneratorState(0, 0), now: () => 1,
      vertexStore: createVertexStore(entries.flatMap((e) => [...e.anchor.snapshot.vertices.byId.values()])),
      ...(options.carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence: options.carryAcrossAbsence }),
    });
    if (built.status !== 'proposal') throw new Error(built.status);
    const after = applyAffiliationProposal(root, toAffiliationEditProposal(built.proposal, at), cal);
    expect(checkConsistency(after, cal).inconsistencies).toEqual([]);
    return after;
  });
  render(<ReparentOptionsDialog
    at={at}
    features={features} plan={{ movedIds: [fid('A')], dropped: [] }}
    initialChoice={REPARENT_CHOICE.Existing} initialParentId={fid('P')}
    eligibility={() => null} message={null} committing={false}
    onConfirm={confirmed} onCancel={() => {}}
    parentAbsenceNotice={result.current.parentAbsenceNoticeOf}
    carryNotice={result.current.reparentCarryNoticeOf}
    absenceCrossingNotice={result.current.reparentAbsenceCrossingNoticeOf}
  />);
  return {
    preview: () => screen.getByTestId('reparent-preview').textContent ?? '',
    confirmed,
    confirm: () => {
      fireEvent.click(screen.getByTestId('reparent-options-confirm'));
      expect(confirmed).toHaveBeenCalledTimes(1);
      return confirmed.mock.results[0]!.value;
    },
  };
}

describe('B561: 親の不在予告は形のない期間を越える選択と一致する', () => {
  const notice = '2350年で終了して存在しなくなるため';
  it.each([false, true])('形を失って同じ国の州として戻る場合にも所属を選べる（B1101、引き継ぎ %s）', (carry) => {
    const base = fixture();
    const a = leafTile('A', -30, 0, 2, 2, 'Q');
    const q = leafTile('QC', -20, 0, 2, 2, 'Q');
    const h = mount({
      ...base,
      histories: [
        ...base.histories.filter(({ featureId }) => featureId === fid('P') || featureId === fid('PC')),
        history('Q', [entry('Q', 2000, null, aggregate('Q'))]),
        history('QC', [entry('QC', 2000, null, q.feature, q.vertices)]),
        history('A', [
          entry('A', 2000, null, a.feature, a.vertices),
          createAnchorEntry(anchorOf('A@2150', [], []), y(2150), null),
          entry('A', 2250, null, a.feature, a.vertices),
        ]),
      ],
    });
    expect(screen.getByTestId('reparent-absence-stop')).toBeChecked();
    expect(h.preview()).not.toContain(notice);
    if (carry) {
      fireEvent.click(screen.getByTestId('reparent-absence-carry'));
      expect(h.preview()).toContain(notice);
    }
    const after = h.confirm();
    expect(rawParent(after, 2100)).toBe(fid('P'));
    expect(rawParent(after, 2250)).toBe(fid(carry ? 'P' : 'Q'));
  });

  it('止める→越える→止めると予告も切り替わり、止める確定と一致する', () => {
    const h = mount(fixture());
    expect(screen.getByTestId('reparent-absence-stop')).toBeChecked();
    expect(h.preview()).not.toContain(notice);
    fireEvent.click(screen.getByTestId('reparent-absence-carry'));
    expect(h.preview()).toContain(notice);
    fireEvent.click(screen.getByTestId('reparent-absence-stop'));
    expect(h.preview()).not.toContain(notice);
    const after = h.confirm();
    expect(h.confirmed.mock.calls[0]![1].carryAcrossAbsence).toBe(CARRY_ACROSS_ABSENCE.Stop);
    expect(rawParent(after, 2100)).toBe(fid('P'));
    expect(rawParent(after, 2250)).toBeUndefined();
    expect(rawParent(after, 2400)).toBeUndefined();
  });

  it('越えるを選んで確定すると、予告された年にも記録は親を指す', () => {
    const h = mount(fixture());
    fireEvent.click(screen.getByTestId('reparent-absence-carry'));
    expect(h.preview()).toContain(notice);
    const after = h.confirm();
    expect(h.confirmed.mock.calls[0]![1].carryAcrossAbsence).toBe(CARRY_ACROSS_ABSENCE.Carry);
    expect(rawParent(after, 2250)).toBe(fid('P'));
    expect(rawParent(after, 2400)).toBe(fid('P'));
  });

  it('止まる前に親が終わる場合は、止めるを選んでも予告を残す', () => {
    const h = mount(fixture(2125));
    expect(screen.getByTestId('reparent-absence-stop')).toBeChecked();
    expect(h.preview()).toContain('2125年で終了して存在しなくなるため');
    const after = h.confirm();
    expect(rawParent(after, 2130)).toBe(fid('P'));
    expect(rawParent(after, 2400)).toBeUndefined();
  });

  it('不在を越える選択が不要な地物の予告は変わらない', () => {
    const h = mount(fixture(2350, false));
    expect(screen.queryByTestId('reparent-absence-stop')).not.toBeInTheDocument();
    expect(h.preview()).toContain(notice);
    const after = h.confirm();
    expect(h.confirmed.mock.calls[0]![1].carryAcrossAbsence).toBeUndefined();
    expect(rawParent(after, 2400)).toBe(fid('P'));
  });
});
