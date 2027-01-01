// 一覧の件数に左右されず、選んだ残し方が変わった行だけを描き直す。
import { fireEvent, render, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { asFeatureId, type FeatureId } from '../../domain/ids';
import { createCoordinate } from '../../domain/coordinate';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { timePointYear } from '../../domain/time/time-point';
import { PROCESS_STATUS, type Conflict, type ConflictsPendingResult } from '../../domain/consistency/index';
import { FakeContext2D } from '../../render/fake-canvas';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';
import { ConflictResolutionModal } from './ConflictResolutionModal';
import type { ConflictShapes } from './preview';

const TRI: GeoMultiPolygon = [[[createCoordinate(0, 0), createCoordinate(1, 0), createCoordinate(1, 1)]]];
const A = asFeatureId('a');

function conflictsOf(count: number): Conflict[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `c${i}`, kind: 'terminal-overlap', time: { kind: 'point', at: timePointYear(800 + i) },
    a: { featureId: A, displayName: 'A' },
    b: { featureId: asFeatureId(`b${i}`), displayName: `B${i}` },
    overlap: TRI,
  }));
}

function shapesFor(c: Conflict): ConflictShapes {
  return { aFeatureId: c.a.featureId, aShape: TRI, bFeatureId: c.b.featureId, bShape: TRI };
}

it.each([5, 855])('%i 件: 残す側を選んだ行だけが色を読み直し、関係ない下見は描かない', (count) => {
  const conflicts = conflictsOf(count);
  const colorFor = vi.fn((_c: Conflict, id: FeatureId) => id === A ? '#ff0000' : '#00ff00');
  const lookupShape = vi.fn(shapesFor);
  const ctx = new FakeContext2D();
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  try {
    const r = render(
      <ConflictResolutionModal
        pending={{ status: PROCESS_STATUS.ConflictsPending, conflicts, trialState: {} }}
        applyResolutionsWithProgress={() => { throw new Error('適用は対象外'); }}
        shapesFor={lookupShape}
        colorFor={colorFor}
        mapSettings={DEFAULT_PROJECT_SETTINGS}
        showGuide={false}
        devicePixelRatio={1}
      />,
    );
    const rows = Array.from(r.getByTestId('conflict-rows').children);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(conflicts.map((c) => `conflict-row-${c.id}`));
    expect(new Set(colorFor.mock.calls.map(([c]) => c.id))).toEqual(new Set(conflicts.map((c) => c.id)));
    expect(lookupShape).toHaveBeenCalledTimes(1);
    expect(canvas.mock.calls.length).toBeGreaterThan(0);

    const last = conflicts[count - 1]!;
    const row = r.getByTestId(`conflict-row-${last.id}`);
    const radio = within(row).getByTestId(`policy-${last.id}-a`);
    const other = within(row).getByTestId(`policy-${last.id}-${last.b.featureId}`);
    const still = r.getByTestId('conflict-row-c0');
    const preview = r.getByTestId('conflict-preview-c0');
    const prior = still.outerHTML;

    const reset = () => { colorFor.mockClear(); lookupShape.mockClear(); canvas.mockClear(); };
    const readIds = () => [...new Set(colorFor.mock.calls.map(([c]) => c.id))].sort();

    reset();
    fireEvent.click(radio);
    expect(radio).toBeChecked();
    expect(row).toHaveAttribute('data-state', 'resolved');
    expect(r.getByTestId('conflict-remaining')).toHaveTextContent(`未選択${count - 1}件`);
    expect(readIds()).toEqual([last.id]);
    expect(lookupShape).not.toHaveBeenCalled();
    expect(canvas).not.toHaveBeenCalled();
    expect(r.getByTestId('conflict-row-c0')).toBe(still);
    expect(still.outerHTML).toBe(prior);
    expect(r.getByTestId('conflict-preview-c0')).toBe(preview);
    expect(r.getByTestId('conflict-apply')).toBeDisabled();

    reset();
    fireEvent.click(other);
    expect(other).toBeChecked();
    expect(radio).not.toBeChecked();
    expect(readIds()).toEqual([last.id]);
    expect(canvas).not.toHaveBeenCalled();

    reset();
    fireEvent.click(r.getByTestId(`conflict-row-select-${last.id}`));
    expect(readIds()).toEqual(['c0', last.id].sort());
    expect(lookupShape).toHaveBeenCalledTimes(1);
    expect(lookupShape.mock.calls[0]?.[0]).toBe(last);
    expect(canvas.mock.calls.length).toBeGreaterThan(0);
    expect(r.getByTestId(`conflict-preview-${last.id}`)).toBeInTheDocument();
    expect(r.getByTestId(`conflict-row-select-${last.id}`)).toHaveAttribute('aria-pressed', 'true');
    expect(other).toBeChecked();

    reset();
    fireEvent.click(radio);
    expect(radio).toBeChecked();
    expect(readIds()).toEqual([last.id]);
    expect(lookupShape).not.toHaveBeenCalled();
    // 下見を選んでいる行の残す側が変わったときだけ、下見も描き直す。
    expect(canvas.mock.calls.length).toBeGreaterThan(0);
  } finally {
    canvas.mockRestore();
  }
});

it('次の試行状態では、同じ id の行も名前・時刻・色・番号札を更新する', () => {
  const conflicts = conflictsOf(2);
  const first = conflicts[0]!;
  const last = conflicts[1]!;
  const following = { ...first, time: { kind: 'point' as const, at: timePointYear(1500) },
    a: { ...first.a, displayName: '更新A' }, b: { ...first.b, displayName: '更新B' } };
  const initial: ConflictsPendingResult<number> = {
    status: PROCESS_STATUS.ConflictsPending, conflicts, trialState: 0,
  };
  const colorFor = (c: Conflict, id: FeatureId, round: number) =>
    round === 0 ? (id === c.a.featureId ? '#ff0000' : '#00ff00') : '#0000ff';
  const r = render(
    <ConflictResolutionModal
      pending={initial}
      applyResolutionsWithProgress={(_resolutions, request) => request.onFinished({
        status: PROCESS_STATUS.ConflictsPending, conflicts: [last, following], trialState: 1,
      })}
      shapesFor={shapesFor}
      colorFor={colorFor}
      mapSettings={DEFAULT_PROJECT_SETTINGS}
      showGuide={false}
      devicePixelRatio={1}
    />,
  );
  fireEvent.click(r.getByTestId('policy-c0-a'));
  fireEvent.click(r.getByTestId('policy-c1-b1'));
  fireEvent.click(r.getByTestId('conflict-apply'));
  const rows = Array.from(r.getByTestId('conflict-rows').children);
  expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['conflict-row-c1', 'conflict-row-c0']);
  const renewed = within(r.getByTestId('conflict-row-c0'));
  expect(rows[1]).toHaveTextContent('1500年');
  expect(rows[1]).not.toHaveTextContent('800年');
  expect(renewed.getByTestId('conflict-row-features')).toHaveTextContent('更新A');
  expect(renewed.getByTestId('conflict-row-features')).toHaveTextContent('更新B');
  expect(renewed.getAllByTestId('conflict-participant-swatch').map((s) => s.getAttribute('data-color')))
    .toEqual(['#0000ff', '#0000ff', '#0000ff', '#0000ff']);
  expect(renewed.getAllByTestId('conflict-participant-tag').map((t) => t.textContent)).toEqual(['①', '②', '①', '②']);
  expect(r.getByTestId('conflict-preview-c0')).toHaveAttribute('data-tags', '①②');
  expect(r.getByTestId('policy-c0-a')).toBeChecked();
  expect(r.getByTestId('policy-c1-b1')).toBeChecked();
});
