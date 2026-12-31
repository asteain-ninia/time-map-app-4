// B1116: 共有頂点を選択したあとで表示条件を変えたとき、時間軸は選択時の持ち主ではなく、
// 右の欄と同じ、いま見えている持ち主の歴史の錨を購読する。
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';

import { fid, history, leafTile } from '../../domain/deletion/fixtures';
import { asVertexId } from '../../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createLiveGrabbabilityResolver } from '../live-grabbability';
import { selectedPropertyTarget } from '../property/live-selection-target';
import { TOOL_ID } from '../shell/tools';
import { EDIT_MODE } from '../state/session';
import { createSessionStore } from '../state/store';
import { viewFromTimePoints } from '../time/timebar';

import { useAnchorLane } from './useAnchorLane';

it('共有角の選択を残して最初の持ち主を隠すと、帯の系列と名前が見えている持ち主へ切り替わる', () => {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 20, 0, 20, 20, undefined, [a]);
  const corner = asVertexId('v-a-1');
  expect(a.vertices.some(v => v.id === corner)).toBe(true);
  expect(b.vertices.some(v => v.id === corner)).toBe(true);
  const root: DomainProject = {
    histories: [
      history('a', [900, 1200].map((year, i) => ({
        year,
        features: [{ ...a.feature, attributes: { ...a.feature.attributes, name: `甲${String(i + 1)}` } }],
        vertices: a.vertices,
      }))),
      history('b', [1000, 1500, 1700].map((year, i) => ({
        year,
        features: [{ ...b.feature, attributes: { ...b.feature.attributes, name: `乙${String(i + 1)}` } }],
        vertices: b.vertices,
      }))),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  const calendar = getCalendar('gregorian');
  const getRoot = (): DomainProject => store.getState().domain;
  const store = createSessionStore<DomainProject>({
    initialDomain: root,
    initial: { mode: EDIT_MODE.Edit, activeTool: TOOL_ID.EditVertex, currentTime: timePointYear(1100) },
    grabbability: createLiveGrabbabilityResolver(getRoot),
  });
  store.getState().replaceVertexSelection(fid('a'), [corner]);
  const view = viewFromTimePoints(timePointYear(0), timePointYear(2000), 1000, calendar);
  const { result } = renderHook(() => useAnchorLane(store, view, calendar, timePointYear(0), getRoot));
  const selection = store.getState().selection;
  expect(selection.activeFeature).toBeNull();
  expect(selection.vertexOwner).toBe(fid('a'));
  expect([...selection.vertexIds]).toEqual([corner]);
  expect(result.current.featureId).toBe(fid('a'));
  expect(result.current.governingSeries).toBe(root.histories[0]!.series);
  expect(result.current.entries.map(e => e.start.year)).toEqual([900, 1200]);
  expect(result.current.names).toEqual(['甲1', '甲2']);

  // 頂点を選び直さずに表示条件だけ変更する。購読先は選択時の vertexOwner を読み続けてはいけない。
  act(() => store.getState().setFeatureHidden(fid('a'), true));
  expect(store.getState().selection).toBe(selection);
  expect(store.getState().domain).toBe(root);
  expect(selectedPropertyTarget(store.getState())).toBe(fid('b'));
  expect(result.current.featureId).toBe(fid('b'));
  expect(result.current.governingSeries).toBe(root.histories[1]!.series);
  expect(result.current.entries.map(e => e.start.year)).toEqual([1000, 1500, 1700]);
  expect(result.current.names).toEqual(['乙1', '乙2', '乙3']);
  expect(result.current.stats().featureId).toBe('b');
  expect(result.current.stats().anchorCount).toBe(3);

  act(() => store.getState().setFeatureHidden(fid('b'), true));
  expect(store.getState().selection).toBe(selection);
  expect(selectedPropertyTarget(store.getState())).toBeNull();
  expect(result.current.featureId).toBeNull();
  expect(result.current.governingSeries).toBeNull();
  expect(result.current.entries).toHaveLength(0);
  expect(result.current.stats().anchorCount).toBe(0);

  act(() => store.getState().setFeatureHidden(fid('a'), false));
  expect(store.getState().selection).toBe(selection);
  expect(result.current.featureId).toBe(fid('a'));
  expect(result.current.governingSeries).toBe(root.histories[0]!.series);
  expect(result.current.entries.map(e => e.start.year)).toEqual([900, 1200]);
  expect(result.current.names).toEqual(['甲1', '甲2']);
  expect(store.getState().domain).toBe(root);
});
