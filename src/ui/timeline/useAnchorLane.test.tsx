// 時間軸の錨の列の素材（`useAnchorLane`）は、選んでいる地物の **自分の系列** を描く（記録の置き場は自分の系列
// だけ。技術方針 §6.15）。
//
// - B60: 年を大きく動かしても、時間軸と右の欄の錨の一覧が同じ系列を見る。下位領域 C が上位領域 P から Q へ
//   移っても、C の記録は C の系列にあるので、時間軸は年に関わらず C の系列を描き、素材を作り直さない。
// - B58・B31: 下位領域を選んで「この年に歴史の錨を作成」（Ctrl+K）を押すと、時間軸に印が 1 本増える。

import { act, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createCommandResult } from '../../domain/command/result';
import { createEditProposal } from '../../domain/consistency/types';
import { aggregate, anchorOf, leafTile } from '../../domain/deletion/fixtures';
import { applyEditProposal } from '../../domain/editing/apply-proposal';
import { asFeatureId } from '../../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { featuresAt } from '../live-lookup';
import { estimateAnchorFileBytes, formatApproximateBytes } from '../property/edit-plan';
import { EDIT_PLAN_STRINGS } from '../property/edit-plan-strings';
import { EDIT_MODE } from '../state/session';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { resolveGoverningSeries } from '../time/governing-series';
import { viewFromTimePoints } from '../time/timebar';

import { Timeline } from './Timeline';
import { useAnchorLane } from './useAnchorLane';

const calendar = getCalendar('gregorian');
const C = asFeatureId('c');

/** 下位領域 C は 1000〜1100 年は P の下、1200 年からは Q の下にある。どの地物も自分の系列を持つ。 */
function project(): DomainProject {
  const cInP = leafTile('c', 0, 0, 10, 10, 'P');
  const cInQ = leafTile('c', 0, 0, 10, 10, 'Q');
  const d = leafTile('d', 10, 0, 10, 10, 'P');
  const e = leafTile('e', 0, 10, 10, 10, 'Q');
  const histories: readonly FeatureHistory[] = [
    {
      featureId: asFeatureId('P'),
      series: {
        entries: [
          {
            anchor: anchorOf('anchor-P-1000', [aggregate('P')], []),
            start: timePointYear(1000),
            end: timePointYear(1100),
            secondary: false,
          },
        ],
      },
    },
    {
      featureId: C,
      series: {
        entries: [
          { anchor: anchorOf('anchor-c-1000', [cInP.feature], cInP.vertices), start: timePointYear(1000), end: timePointYear(1100), secondary: false },
          { anchor: anchorOf('anchor-c-1200', [cInQ.feature], cInQ.vertices), start: timePointYear(1200), end: null, secondary: false },
        ],
      },
    },
    {
      featureId: asFeatureId('d'),
      series: { entries: [{ anchor: anchorOf('anchor-d', [d.feature], d.vertices), start: timePointYear(1000), end: timePointYear(1100), secondary: false }] },
    },
    {
      featureId: asFeatureId('Q'),
      series: {
        entries: [{ anchor: anchorOf('anchor-Q-1200', [aggregate('Q')], []), start: timePointYear(1200), end: null, secondary: false }],
      },
    },
    {
      featureId: asFeatureId('e'),
      series: { entries: [{ anchor: anchorOf('anchor-e', [e.feature], e.vertices), start: timePointYear(1200), end: null, secondary: false }] },
    },
  ];
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}

function renderLane(root: DomainProject, year: number) {
  const store = createSessionStore<DomainProject>({
    initialDomain: root,
    initial: { activeFeature: C, currentTime: timePointYear(year) },
  });
  const view = viewFromTimePoints(timePointYear(0), timePointYear(2000), 1000, calendar);
  // 合成ルートと同じく、根を引く口は描き直しのあいだ同じ参照（`useCallback`）。
  const getRoot = (): DomainProject => store.getState().domain;
  const hook = renderHook(() => useAnchorLane(store, view, calendar, timePointYear(0), getRoot));
  return { store, ...hook };
}

describe('useAnchorLane — 下位領域の時間軸は自分の系列を描く', () => {
  it('B60: 年を大きく動かしても同じ系列を描き、素材を作り直さない', () => {
    const root = project();
    const own = root.histories[1]!.series;
    const { store, result } = renderLane(root, 1000);
    expect(result.current.governingSeries).toBe(own);
    expect(result.current.entries.map((e) => e.start.year)).toEqual([1000, 1200]);
    const built = result.current.stats().sourceCount;

    for (const year of [1150, 1200, 1900, 500]) {
      act(() => store.getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump));
      expect(result.current.governingSeries).toBe(own);
      expect(result.current.entries.map((e) => e.start.year)).toEqual([1000, 1200]);
    }
    expect(result.current.stats().sourceCount).toBe(built);
  });

  it('B315: 歴史の錨 1 本の規模は、選んだ年ではなく、引く年に効いている歴史の錨のもの（右の欄と同じ）', () => {
    const { store, result } = renderLane(project(), 1150);
    const sizeHere = (): unknown => result.current.snapshotSizeAt(store.getState().currentTime);
    // 1150 年（歴史の錨の効いていない年）に選んだ。
    expect(sizeHere()).toBeNull();
    for (const year of [1250, 1050, 1150, 500, 1900]) {
      const at = timePointYear(year);
      act(() => store.getState().setCurrentTime(at, TIME_CHANGE_SOURCE.NumericJump));
      expect(sizeHere()).toEqual(resolveGoverningSeries(store.getState().domain, C, at, calendar)?.effectiveSize ?? null);
    }
    expect(sizeHere()).toEqual({ featureCount: 1, vertexCount: 4 });
  });

  it('B315: 歴史の錨の効いていない年に選んでから居る年へ動かしても、編集の時刻の表示が規模を添える', () => {
    const { store, unmount } = renderLane(project(), 1150);
    unmount();
    act(() => store.getState().setMode(EDIT_MODE.Edit));
    render(<Timeline store={store} getRoot={() => store.getState().domain} />);
    act(() => store.getState().setCurrentTime(timePointYear(1250), TIME_CHANGE_SOURCE.NumericJump));
    const size = resolveGoverningSeries(store.getState().domain, C, timePointYear(1250), calendar)!.effectiveSize!;
    expect(screen.getByTestId('rail-edit-time-note').textContent).toBe(
      EDIT_PLAN_STRINGS.noteNewAnchorWithCost(formatApproximateBytes(estimateAnchorFileBytes(size))),
    );
  });

  it('B776: 「閲覧のみ」のときは、編集の時刻の表示が、表示している歴史の錨を言う', () => {
    const { store, unmount } = renderLane(project(), 1250);
    unmount();
    render(<Timeline store={store} getRoot={() => store.getState().domain} />);
    expect(screen.getByTestId('rail-edit-time-note').textContent).toBe(EDIT_PLAN_STRINGS.noteViewing('1200年'));
  });

  it('B58・B31: 下位領域で「この年に歴史の錨を作成」を押すと、時間軸に印が 1 本増える', () => {
    const root = project();
    const { store, result } = renderLane(root, 1500);
    expect(result.current.source.starts).toHaveLength(2);

    // Ctrl+K と同じ確定（その年の姿をそのまま新しい錨にする編集案）。
    const at = timePointYear(1500);
    const feature = featuresAt(root, at).find((f) => f.id === C)!;
    const next = applyEditProposal(root, createEditProposal(C, at, { feature, vertices: [] }), calendar);
    // 増えたのは下位領域の系列（上位領域の系列は変わらない）。
    expect(next.histories.map((h) => [String(h.featureId), h.series.entries.length])).toEqual([
      ['P', 1],
      ['c', 3],
      ['d', 1],
      ['Q', 1],
      ['e', 1],
    ]);
    act(() => store.getState().applyCommandResult(next, createCommandResult({})));
    expect(result.current.entries.map((e) => e.start.year)).toEqual([1000, 1200, 1500]);
    expect(result.current.source.starts).toHaveLength(3);
  });
});
