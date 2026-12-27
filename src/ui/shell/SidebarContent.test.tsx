// U20 / shell — SidebarContent wiring tests (HB-3 regression).
//
// HB-3: the sidebar slots were never wired in the composition root, so the
// PropertyPanel / 地物一覧 / イベント一覧 never mounted. These tests assert the slots
// build over the LIVE store + domain root: the property panel resolves the active
// feature, the 地物一覧 lists committed features and promotes one through the SAME
// store.setActiveFeature path, and the property panel then re-resolves to it.

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

// FR-20 perf (bughunt #6): spy on the LIVE `featuresAt` lookup so a test can COUNT
// how many O(histories × anchors) scans the area resolver runs. The real
// implementation is preserved (delegated to) — only the call count is observed.
// `featureByIdAt` is ONE `featuresAt` scan inside live-lookup (an internal call the module
// mock cannot see), so it is counted as one scan too.
// A holder object survives `vi.mock` hoisting (the factory captures it by reference).
const featuresAtCalls = { count: 0 };
vi.mock('../live-lookup', async (importActual) => {
  const actual = await importActual<typeof import('../live-lookup')>();
  return {
    ...actual,
    featuresAt: (...args: Parameters<typeof actual.featuresAt>) => {
      featuresAtCalls.count += 1;
      return actual.featuresAt(...args);
    },
    featureByIdAt: (...args: Parameters<typeof actual.featureByIdAt>) => {
      featuresAtCalls.count += 1;
      return actual.featureByIdAt(...args);
    },
  };
});

import { createCommandResult } from '../../domain/command/result';
import { applyEditProposal } from '../../domain/editing/apply-proposal';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import { createEditProposal } from '../../domain/consistency/index';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  withAttributes,
  type AggregateFeature,
  type LeafFeature,
} from '../../domain/feature';
import type { FeatureSnapshot } from '../../domain/editing/edit-flow';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, type Vertex } from '../../domain/vertex';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createGeoParams } from '../../domain/geo/geo-params';
import { multiPolygonAreaKm2 } from '../../domain/geo/geodesy';
import { buildForest } from '../../domain/hierarchy/forest';
import { resolveFeatureArea } from '../../domain/hierarchy/resolve-shape';
import { FEATURE_KIND } from '../../domain/feature';
import type { AddSnapshot } from '../../domain/add/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';

import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { formatAreaKm2 } from '../property/messages';
import { AddDraftStore } from '../add/add-draft-store';
import { LEDGER_ROW_HEIGHT } from '../discovery/ledger';
import { LEDGER_STRINGS } from '../discovery/strings';
import { ORIGIN_KIND } from '../../domain/feature-origin';
import { ORIGIN_STRINGS } from '../property/origin-strings';
import { PropertyDraftStatusStore } from '../property/draft-status';
import { PropertyDraftConfirm } from '../property/PropertyDraftConfirm';
import { Sidebar } from './Sidebar';
import { buildSidebarContent } from './SidebarContent';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

function emptyProject(): DomainRoot {
  return {
    histories: [],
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

function squareLeaf(
  idRaw: string,
  name: string,
  lonOffset = 0,
  latOffset = 0,
  side = 2,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [0, 0],
    [side, 0],
    [side, side],
    [0, side],
  ];
  const vertices = corners.map((c, i) =>
    createVertex(asVertexId(`${idRaw}-v${i}`), {
      lon: c[0]! + lonOffset,
      lat: c[1]! + latOffset,
    }),
  );
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(idRaw),
    createBasicAttributes(name, 1000, 1100),
    color,
    createShape([ring]),
  );
  return { feature, vertices };
}

function withLeaf(
  root: DomainRoot,
  leaf: { feature: LeafFeature; vertices: Vertex[] },
  year: number,
): DomainRoot {
  const snapshot: AddSnapshot = {
    feature: leaf.feature,
    vertices: leaf.vertices,
    sharedCandidateIds: new Map(),
  };
  return applyAddProposal(
    root,
    createEditProposal(leaf.feature.id, timePointYear(year), snapshot),
  );
}

/**
 * Add a SECOND history anchor to `leaf`'s series at `year` that renames it to
 * `newName` (a past-edit on its own series — FR-55). The renamed feature carries
 * the SAME id, so the event list has two anchors for one feature whose effective
 * snapshot names differ by anchor time.
 */
function renameLeafAt(
  root: DomainRoot,
  leaf: { feature: LeafFeature; vertices: Vertex[] },
  newName: string,
  year: number,
): DomainRoot {
  const renamed = withAttributes(
    leaf.feature,
    createBasicAttributes(newName, 1000, 1100),
  );
  const snapshot: FeatureSnapshot = { feature: renamed, vertices: [] };
  return applyEditProposal(
    root,
    createEditProposal(leaf.feature.id, timePointYear(year), snapshot),
    calendar,
  );
}

function renderWith(root: DomainRoot) {
  const store = createSessionStore<DomainRoot>({
    initialDomain: root,
    initial: { currentTime: timePointYear(1000) },
  });
  const sidebar = buildSidebarContent<DomainRoot>({
    store,
    getRoot: () => store.getState().domain,
    getTime: () => store.getState().currentTime,
    calendar,
  });
  const utils = render(<Sidebar {...sidebar} />);
  return { store, ...utils };
}

describe('SidebarContent — HB-3 wiring', () => {
  it('mounts the PropertyPanel inside the sidebar properties panel', () => {
    renderWith(emptyProject());
    const panel = screen.getByTestId('sidebar-panel-properties');
    expect(within(panel).getByTestId('property-panel')).toBeInTheDocument();
  });

  it('lists committed features in the 一覧 現在時刻 mode (旧地物一覧)', () => {
    const a = squareLeaf('f-a', '織田領');
    const root = withLeaf(emptyProject(), a, 1000);
    renderWith(root);
    // 現在時刻 mode is the default; the unified list holds the feature rows.
    const list = screen.getByTestId('unified-list');
    expect(within(list).getByText('織田領')).toBeInTheDocument();
  });

  // 増分 4 の手直し B1 / 司令塔の決定 (2)。**隠しても行は消さない。**
  //
  // 旧版は「非表示は一覧からも消える」を不変条件にしていたが、一覧は「探す」ための
  // 場所なので、消えると **隠したこと自体を取り消せなくなる**（設計書 §C.5「設定も
  // 解除もこの 1 か所」／ N-40 の再発）。いまは行に 🚫 が付き、同じボタンで戻せる。
  // 描画・当たり判定の母集合は変わっていない（隠したものは地図には出ない）。
  it('個別非表示にしても行は残り、🚫 が付いて同じボタンで戻せる（決定 (2)）', () => {
    const a = squareLeaf('f-a', '織田領', 0, 0);
    const b = squareLeaf('f-b', '徳川領', 10, 0);
    let root = withLeaf(emptyProject(), a, 1000);
    root = withLeaf(root, b, 1000);
    const { store } = renderWith(root);
    expect(screen.getByTestId('feature-list-item-f-a')).toBeInTheDocument();
    expect(screen.getByTestId('feature-list-item-f-b')).toBeInTheDocument();

    act(() => store.getState().setFeatureHidden(a.feature.id, true));
    // 行は残る。印が 🚫 に変わり、押されている状態になる。
    expect(screen.getByTestId('feature-list-item-f-a')).toBeInTheDocument();
    expect(screen.getByTestId('ledger-row-f-a')).toHaveAttribute('data-hidden', 'true');
    expect(screen.getByTestId('ledger-eye-f-a')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('ledger-eye-f-a')).toHaveTextContent('🚫');
    expect(screen.getByTestId('ledger-row-f-b')).toHaveAttribute('data-hidden', 'false');

    // **同じボタンで戻せる。**（表示制御の一括解除へ行かなくてよい）
    fireEvent.click(screen.getByTestId('ledger-eye-f-a'));
    expect(store.getState().filter.individual.get(a.feature.id)?.hidden ?? false).toBe(false);
    expect(screen.getByTestId('ledger-row-f-a')).toHaveAttribute('data-hidden', 'false');
  });

  // 旧 BUG#9（検索の結果が時刻の変更で古びない）の後継（増分 4 の手直し F4）。
  // 検索モーダルは無くなったが、「**年を動かしたら一覧の母集団も動く**」ことは
  // 一覧側で固定しておく必要がある ―― 一覧は毎回組み直すので古びない、という説明は
  // 検査が 1 本も無ければただの主張である。
  it('年を動かすと、その年に居ない地物の行は一覧から消える（母集団は毎回組み直す）', () => {
    const a = squareLeaf('f-a', '織田領', 0, 0);
    const root = withLeaf(emptyProject(), a, 1000);
    const { store } = renderWith(root);
    expect(screen.getByTestId('feature-list-item-f-a')).toBeInTheDocument();

    // 錨より前の年には居ない。
    act(() => store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.NumericJump));
    expect(screen.queryByTestId('feature-list-item-f-a')).not.toBeInTheDocument();

    // 戻すとまた出る（検査が空振りしていない証）。
    act(() => store.getState().setCurrentTime(timePointYear(1000), TIME_CHANGE_SOURCE.NumericJump));
    expect(screen.getByTestId('feature-list-item-f-a')).toBeInTheDocument();
  });

  it('selecting a feature row promotes it through the store and the panel shows its fields', () => {
    const a = squareLeaf('f-a', '織田領');
    const root = withLeaf(emptyProject(), a, 1000);
    const { store } = renderWith(root);

    // Empty selection: the property panel shows guidance, not a form.
    expect(screen.getByTestId('property-guidance')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));

    // The single selection truth was promoted through the store (no second source).
    expect(store.getState().activeFeature).toBe(a.feature.id);
    // The property panel re-resolved to the feature: its basic-info form (a field
    // host) is now visible INSIDE the properties panel.
    const panel = screen.getByTestId('sidebar-panel-properties');
    expect(within(panel).getByTestId('basic-info')).toBeInTheDocument();
  });

  it('B731: 分割でできた地物を選ぶと、元の地物と年を右サイドバーに出す。記録の無い地物には出さない', () => {
    let root = withLeaf(emptyProject(), squareLeaf('f-a', '織田領'), 1000);
    root = withLeaf(root, squareLeaf('f-b', '徳川領', 10), 1050);
    root = withLeaf(root, squareLeaf('f-c', '武田領', 20), 1000);
    root = {
      ...root,
      origins: [{
        featureId: asFeatureId('f-b'),
        kind: ORIGIN_KIND.Split,
        sources: [{ id: asFeatureId('f-a'), name: '織田領' }],
      }],
    };
    const { store } = renderWith(root);
    act(() => store.getState().setCurrentTime(timePointYear(1060), TIME_CHANGE_SOURCE.NumericJump));
    fireEvent.click(screen.getByTestId('feature-list-item-f-b'));
    expect(screen.getByTestId('origin-line')).toHaveTextContent(
      ORIGIN_STRINGS.phrase.result.split('1050年', '「織田領」'),
    );
    fireEvent.click(screen.getByTestId('feature-list-item-f-c'));
    expect(screen.getByTestId('basic-info')).toBeInTheDocument();
    expect(screen.queryByTestId('origin-row')).not.toBeInTheDocument();
  });

  it('shows the empty-state guidance when there are no features / events (both modes)', () => {
    renderWith(emptyProject());
    // 現在時刻 (default): 地物 0件 → the shared empty state.
    expect(screen.getByTestId('unified-list-empty')).toBeInTheDocument();
    // 通史: 錨 0件 → same empty state after switching mode.
    fireEvent.click(screen.getByTestId('list-mode-history'));
    expect(screen.getByTestId('unified-list-empty')).toBeInTheDocument();
  });

  it('B582: 表示中の年に地物が無く、別の年にあるときは、無いのはこの時点だけだと言い［通史］を案内する', () => {
    const { store } = renderWith(withLeaf(emptyProject(), squareLeaf('f-a', '織田領'), 1000));
    const at = (time: TimePoint): string | null => {
      act(() => store.getState().setCurrentTime(time, TIME_CHANGE_SOURCE.NumericJump));
      return screen.queryByTestId('unified-list-empty')?.textContent ?? null;
    };
    expect(at(timePointYear(0))).toBe(LEDGER_STRINGS.emptyFeaturesAt('0年'));
    expect(at(timePointYearMonthDay(999, 7, 1))).toBe(LEDGER_STRINGS.emptyFeaturesAt('999年7月1日'));
    expect(at(timePointYear(1000))).toBeNull();
    at(timePointYear(0));
    fireEvent.click(screen.getByTestId('list-mode-history'));
    expect(screen.getByTestId('event-list-item-anchor:f-a@1000')).toBeInTheDocument();
  });

  it('B582: 時間軸の範囲の外の年にだけ地物があるときも、［通史］を案内する', () => {
    renderWith(withLeaf(emptyProject(), squareLeaf('f-a', '織田領'), 20000));
    expect(screen.getByTestId('unified-list-empty')).toHaveTextContent(LEDGER_STRINGS.emptyFeaturesAt('1000年'));
    fireEvent.click(screen.getByTestId('list-mode-history'));
    expect(screen.getByTestId('event-list-item-anchor:f-a@20000')).toBeInTheDocument();
  });

  it('B582: どの年にも地物が無ければ、追加を案内する', () => {
    renderWith(emptyProject());
    expect(screen.getByTestId('unified-list-empty')).toHaveTextContent(LEDGER_STRINGS.emptyFeatures);
  });

  it('通史の行は錨 1 本につき 1 行で、**年と名前の両方**を載せる（増分 2 / N-45）', () => {
    // 以前は名前しか載せていなかったので、**どの年の記録なのかが読めなかった**
    // （同じ名前の行が錨の数だけ並ぶ）。
    const a = squareLeaf('f-a', '織田領');
    const root = withLeaf(emptyProject(), a, 1000);
    renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const row = screen.getByTestId('event-list-item-anchor:f-a@1000');
    expect(row).toHaveTextContent('織田領');
    expect(row).toHaveTextContent('1000年');
  });

  it('B170: 通史の絞り込みから結果へ、矢印で移り、選択前は年を動かさない', () => {
    const a = squareLeaf('f-a', '記録・旧');
    let root = withLeaf(emptyProject(), a, 1000);
    root = renameLeafAt(root, a, '記録・新', 1100);
    root = withLeaf(root, squareLeaf('f-b', '別地域', 20, 0), 1200);
    const { store } = renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const filter = screen.getByTestId('unified-list-filter');
    act(() => filter.focus());
    fireEvent.change(filter, { target: { value: '記録' } });
    const first = screen.getByTestId('event-list-item-anchor:f-a@1000');
    const second = screen.getByTestId('event-list-item-anchor:f-a@1100');
    const { currentTime, selection, camera } = store.getState();

    expect(fireEvent.keyDown(filter, { key: 'ArrowDown' })).toBe(false);
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: 'ArrowDown' });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: 'ArrowUp' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'ArrowUp' });
    expect(filter).toHaveFocus();
    expect(store.getState().currentTime).toBe(currentTime);
    expect(store.getState().selection).toBe(selection);
    expect(store.getState().camera).toBe(camera);
    expect(filter).toHaveValue('記録');
  });

  it('B170: 通史の一覧で Tab が止まるのは一覧の 1 か所だけで、そこから矢印で行へ移る', () => {
    const a = squareLeaf('f-a', '記録・旧');
    let root = withLeaf(emptyProject(), a, 1000);
    root = renameLeafAt(root, a, '記録・新', 1100);
    renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const scroller = screen.getByTestId('ledger-scroller');
    const first = screen.getByTestId('event-list-item-anchor:f-a@1000');
    const second = screen.getByTestId('event-list-item-anchor:f-a@1100');
    expect(scroller.tabIndex).toBe(0);
    expect([first.tabIndex, second.tabIndex]).toEqual([-1, -1]);

    act(() => scroller.focus());
    expect(fireEvent.keyDown(scroller, { key: 'ArrowDown' })).toBe(false);
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(second).toHaveFocus();
  });

  it('B170: 通史の一覧を送った後に一覧で ↓ を押すと、見えている先頭の行へ移る', () => {
    let root = emptyProject();
    for (let i = 0; i < 80; i += 1) root = withLeaf(root, squareLeaf(`f-${String(i)}`, `記録${String(i)}`, i % 40, 0), 1000 + i);
    renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const scroller = screen.getByTestId('ledger-scroller');
    scroller.scrollTop = LEDGER_ROW_HEIGHT * 40;
    fireEvent.scroll(scroller);
    act(() => scroller.focus());
    fireEvent.keyDown(scroller, { key: 'ArrowDown' });
    expect(document.activeElement?.getAttribute('data-history-row-index')).toBe('40');
  });

  it.each([
    ['行の境目ちょうど', 0, 39, 40],
    // 画面の拡大率によっては、境目で止めても 1px 未満の端数が残る。
    ['行の境目から 1px 未満', 0.4, 39, 40],
    ['行の途中', LEDGER_ROW_HEIGHT / 2, 40, 41],
  ])('B905: 通史の一覧を%sで止めて一覧で矢印を押すと、↑はすぐ上の行、↓は見えている先頭の行へ移る', (_label, offset, up, down) => {
    let root = emptyProject();
    for (let i = 0; i < 80; i += 1) root = withLeaf(root, squareLeaf(`f-${String(i)}`, `記録${String(i)}`, i % 40, 0), 1000 + i);
    renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const scroller = screen.getByTestId('ledger-scroller');
    for (const [key, index] of [['ArrowUp', up], ['ArrowDown', down]] as const) {
      scroller.scrollTop = LEDGER_ROW_HEIGHT * 40 + offset;
      fireEvent.scroll(scroller);
      act(() => scroller.focus());
      fireEvent.keyDown(scroller, { key });
      expect(document.activeElement, key).toHaveAttribute('data-history-row-index', String(index));
    }
  });

  it('B905: 通史の一覧の先頭で ↑ を押すと、先頭の行で押したときと同じく絞り込み欄へ移る', () => {
    renderWith(withLeaf(emptyProject(), squareLeaf('f-a', '記録'), 1000));
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const scroller = screen.getByTestId('ledger-scroller');
    act(() => scroller.focus());
    fireEvent.keyDown(scroller, { key: 'ArrowUp' });
    expect(screen.getByTestId('unified-list-filter')).toHaveFocus();
  });

  it('B170: 通史の絞り込みで変換中・修飾キー付き・結果なしなら焦点を移さない', () => {
    renderWith(withLeaf(emptyProject(), squareLeaf('f-a', '記録'), 1000));
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const filter = screen.getByTestId('unified-list-filter');
    act(() => filter.focus());
    fireEvent.compositionStart(filter);
    expect(fireEvent.keyDown(filter, { key: 'ArrowDown' })).toBe(true);
    expect(filter).toHaveFocus();
    fireEvent.compositionEnd(filter);
    expect(fireEvent.keyDown(filter, { key: 'ArrowDown', keyCode: 229 })).toBe(true);
    expect(fireEvent.keyDown(filter, { key: 'ArrowDown', altKey: true })).toBe(true);
    expect(filter).toHaveFocus();
    fireEvent.change(filter, { target: { value: '不一致' } });
    expect(fireEvent.keyDown(filter, { key: 'ArrowDown' })).toBe(true);
    expect(filter).toHaveFocus();
  });

  it('B170: 通史の矢印は押せない行を飛ばし、窓の外の結果も表示して焦点を当てる', () => {
    const leaves = Array.from({ length: 16 }, (_, i) =>
      squareLeaf(`f-${String(i)}`, `記録 ${String(i)}`, i * 3, 0, 1),
    );
    const root = leaves.reduce((project, leaf) => withLeaf(project, leaf, 1000), emptyProject());
    const { store } = renderWith(root);
    act(() => {
      for (const { feature } of leaves.slice(0, 14)) store.getState().setFeatureHidden(feature.id, true);
    });
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const filter = screen.getByTestId('unified-list-filter');
    const scroller = screen.getByTestId('ledger-scroller');
    expect(screen.getByTestId('event-list-item-anchor:f-0@1000')).toBeDisabled();
    expect(screen.queryByTestId('event-list-item-anchor:f-14@1000')).not.toBeInTheDocument();

    act(() => filter.focus());
    fireEvent.keyDown(filter, { key: 'ArrowDown' });

    const firstEnabled = screen.getByTestId('event-list-item-anchor:f-14@1000');
    expect(firstEnabled).toHaveFocus();
    expect(scroller.scrollTop).toBeGreaterThan(0);
    fireEvent.keyDown(firstEnabled, { key: 'ArrowDown' });
    const final = screen.getByTestId('event-list-item-anchor:f-15@1000');
    expect(final).toHaveFocus();
    fireEvent.keyDown(final, { key: 'ArrowUp' });
    expect(firstEnabled).toHaveFocus();
    fireEvent.keyDown(firstEnabled, { key: 'ArrowUp' });
    expect(filter).toHaveFocus();
  });

  it('B170: 矢印のスクロールを阻まれたら、後から手でスクロールしても焦点を奪わない', () => {
    const leaves = Array.from({ length: 16 }, (_, i) =>
      squareLeaf(`f-${String(i)}`, `記録 ${String(i)}`, i * 3, 0, 1),
    );
    const root = leaves.reduce((project, leaf) => withLeaf(project, leaf, 1000), emptyProject());
    const { store } = renderWith(root);
    act(() => {
      for (const { feature } of leaves.slice(0, 14)) store.getState().setFeatureHidden(feature.id, true);
    });
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const filter = screen.getByTestId('unified-list-filter');
    const scroller = screen.getByTestId('ledger-scroller');
    const target = 'event-list-item-anchor:f-14@1000';
    expect(screen.queryByTestId(target)).not.toBeInTheDocument();
    let requested = 0;
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true, get: () => 0, set: (value: number) => { requested = value; },
    });
    act(() => filter.focus());
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    expect(requested).toBeGreaterThan(0);
    expect(filter).toHaveFocus();
    expect(screen.queryByTestId(target)).not.toBeInTheDocument();

    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: requested });
    fireEvent.scroll(scroller);
    expect(screen.getByTestId(target)).toBeInTheDocument();
    expect(filter).toHaveFocus();
  });

  it('B170: 窓が移って元の行が消えても、矢印で進んだ行に焦点を当てる', () => {
    const leaves = Array.from({ length: 46 }, (_, i) =>
      squareLeaf(`f-${String(i)}`, `記録 ${String(i)}`, i * 3, 0, 1),
    );
    const root = leaves.reduce((project, leaf) => withLeaf(project, leaf, 1000), emptyProject());
    const { store } = renderWith(root);
    act(() => {
      for (const { feature } of leaves.slice(1, -1)) store.getState().setFeatureHidden(feature.id, true);
    });
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const origin = screen.getByTestId('event-list-item-anchor:f-0@1000');
    const target = 'event-list-item-anchor:f-45@1000';
    expect(screen.queryByTestId(target)).not.toBeInTheDocument();
    act(() => origin.focus());
    fireEvent.keyDown(origin, { key: 'ArrowDown' });
    expect(origin).not.toBeInTheDocument();
    expect(screen.getByTestId(target)).toHaveFocus();
  });

  it('B170: 通史の行は矢印で移り、Tab は一覧の外へ出る。Enter は時刻の関門を通る', async () => {
    const a = squareLeaf('f-a', '記録・旧');
    const root = renameLeafAt(withLeaf(emptyProject(), a, 1000), a, '記録・新', 1100);
    const { store } = renderWith(root);
    const gate = vi.fn(() => true);
    const release = store.getState().addTimeChangeGate(gate);
    const keyboard = userEvent.setup();
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const first = screen.getByTestId('event-list-item-anchor:f-a@1000');
    const second = screen.getByTestId('event-list-item-anchor:f-a@1100');
    act(() => first.focus());
    await keyboard.tab();
    expect(second).not.toHaveFocus();
    act(() => first.focus());
    await keyboard.keyboard('{ArrowDown}');
    expect(second).toHaveFocus();
    expect(gate).not.toHaveBeenCalled();

    await keyboard.keyboard('{Enter}');
    expect(gate).toHaveBeenCalledTimes(1);
    expect(store.getState().currentTime.year).toBe(1000);
    expect(store.getState().activeFeature).toBeNull();
    release();

    await keyboard.keyboard('{Enter}');
    expect(store.getState().currentTime.year).toBe(1100);
    expect(store.getState().activeFeature).toBe(a.feature.id);
  });

  it('B170: プロジェクトを開き直しても古い通史結果へ焦点を戻さない', () => {
    const oldProject = withLeaf(emptyProject(), squareLeaf('old', '古い'), 1000);
    const nextProject = withLeaf(emptyProject(), squareLeaf('new', '新しい'), 1100);
    const { store } = renderWith(oldProject);
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const filter = screen.getByTestId('unified-list-filter');
    act(() => filter.focus());
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    expect(screen.getByTestId('event-list-item-anchor:old@1000')).toHaveFocus();

    act(() => store.getState().reflectLoadedProject(nextProject, {}));
    expect(screen.queryByTestId('event-list-item-anchor:old@1000')).not.toBeInTheDocument();
    expect(screen.getByTestId('list-mode-current')).toHaveAttribute('aria-pressed', 'true');
    act(() => filter.focus());
    expect(fireEvent.keyDown(filter, { key: 'ArrowDown' })).toBe(true);
    expect(filter).toHaveFocus();
  });

  // Regression (BUGHUNT4): each event row must resolve its label from ITS OWN
  // anchor's effective snapshot at that anchor time, not from the FIRST anchor for
  // the whole feature. A rename committed at a NON-first anchor (a past-edit that
  // inserts a later anchor with a new name) was invisible because every row reused
  // the first anchor's label. The first anchor's row must keep the OLD name and the
  // renamed anchor's row must show the NEW name (single source of truth, 教訓 5.29).
  it('resolves each event row label from its own anchor (a non-first rename shows on its row)', () => {
    const a = squareLeaf('f-a', '織田領');
    let root = withLeaf(emptyProject(), a, 1000); // anchor 1 @1000: 織田領
    root = renameLeafAt(root, a, '豊臣領', 1100); // anchor 2 @1100: 豊臣領
    renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history')); // 通史 mode holds the anchor rows.

    // The two anchor rows are keyed by anchor id (feature id @ anchor year).
    const firstRow = screen.getByTestId('event-list-item-anchor:f-a@1000');
    const secondRow = screen.getByTestId('event-list-item-anchor:f-a@1100');

    // The OLD name shows on the first anchor's row; the NEW name on the second.
    // (The bug rendered the first name '織田領' on BOTH rows.)
    // 増分 2 で行に年が付いたので、名前は含まれるかどうかで見る。
    expect(firstRow).toHaveTextContent('織田領');
    expect(firstRow).not.toHaveTextContent('豊臣領');
    expect(firstRow).toHaveTextContent('1000年');
    expect(secondRow).toHaveTextContent('豊臣領');
    expect(secondRow).not.toHaveTextContent('織田領');
    expect(secondRow).toHaveTextContent('1100年');
  });

  // Regression (BUGHUNT R3): an unnamed feature is the DEFAULT (the add form
  // commits an empty name), so its attributes.name is present-but-blank (''). A
  // bare `name ?? id` never fires for '' and the イベント一覧 row rendered as a
  // blank, illegible button. The row must defer to the domain fallback rule and
  // show the feature id — matching the 地物一覧 — so every row is identifiable.
  it('falls back to the feature id when an event owner feature is unnamed', () => {
    const a = squareLeaf('f-5-4', ''); // unnamed (default) — present-but-blank name.
    const root = withLeaf(emptyProject(), a, 1000);
    renderWith(root);

    // 現在時刻 (default) already shows the id fallback…
    const features = screen.getByTestId('unified-list');
    expect(within(features).getByText('f-5-4')).toBeInTheDocument();

    // …and the 通史 row must show the SAME visible id, never a blank button.
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const row = screen.getByTestId('event-list-item-anchor:f-5-4@1000');
    expect(row).toHaveTextContent('f-5-4');
    expect(row.textContent?.trim()).not.toBe('');
  });
});

// HB5-3 — the錨一覧 row is the ONLY selection導線 that also focuses the camera. It must
// (a) still promote the feature + sync the time through the SAME store path, and (b)
// then invoke the host's camera-focus callback with the row's feature AFTER the time
// sync, so the host resolves the shape at the錨の開始 time. A map-click selection goes
// through the live-selection-port (not this component) so it never focuses — that is
// guaranteed by construction (only this row calls the callback).
describe('SidebarContent — HB5-3 錨起点の視点合わせ', () => {
  function renderWithFocus(root: DomainRoot, startTime = timePointYear(1500)) {
    const store = createSessionStore<DomainRoot>({
      initialDomain: root,
      initial: { currentTime: startTime },
    });
    const focusCalls: { id: string; timeYearAtCall: number }[] = [];
    const sidebar = buildSidebarContent<DomainRoot>({
      store,
      getRoot: () => store.getState().domain,
      getTime: () => store.getState().currentTime,
      calendar,
      onFocusFeatureCamera: (id) => {
        // Capture the time AT THE MOMENT the focus fires to prove ordering.
        focusCalls.push({
          id: id as unknown as string,
          timeYearAtCall: store.getState().currentTime.year,
        });
      },
    });
    const utils = render(<Sidebar {...sidebar} />);
    return { store, focusCalls, ...utils };
  }

  it('clicking an錨 row selects the feature, syncs the time, THEN focuses the camera', () => {
    const a = squareLeaf('f-a', '織田領');
    const root = withLeaf(emptyProject(), a, 1000);
    const { store, focusCalls } = renderWithFocus(root, timePointYear(1500));

    fireEvent.click(screen.getByTestId('list-mode-history')); // 通史 mode holds the 錨 rows.
    fireEvent.click(screen.getByTestId('event-list-item-anchor:f-a@1000'));

    // (a) selection + time synced through the store (single truth source, unchanged).
    expect(store.getState().activeFeature).toBe(a.feature.id);
    expect(store.getState().currentTime.year).toBe(1000);
    // (b) camera focus fired ONCE, for the row's feature, AFTER the time sync (sees 1000).
    expect(focusCalls).toHaveLength(1);
    expect(focusCalls[0]!.id).toBe('f-a');
    expect(focusCalls[0]!.timeYearAtCall).toBe(1000);
  });

  it('still selects + syncs time when NO camera-focus callback is wired (honest absence)', () => {
    const a = squareLeaf('f-a', '織田領');
    const root = withLeaf(emptyProject(), a, 1000);
    // The default renderWith wires NO onFocusFeatureCamera.
    const { store } = renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history'));
    fireEvent.click(screen.getByTestId('event-list-item-anchor:f-a@1000'));
    expect(store.getState().activeFeature).toBe(a.feature.id);
    expect(store.getState().currentTime.year).toBe(1000);
  });

  // A1 (ユーザー要望「地物一覧にも視点移動が欲しい」): a 地物一覧 row must ALSO focus the
  // camera through the SAME onFocusFeatureCamera path 錨一覧 uses. The feature is effective
  // NOW, so it selects + fits WITHOUT a time sync (unlike錨一覧, which snaps the time first).
  it('clicking a 地物一覧 row selects the feature AND focuses the camera, with no time sync (A1)', () => {
    const a = squareLeaf('f-a', '織田領'); // effective [1000,1100]
    const root = withLeaf(emptyProject(), a, 1000);
    // Start the session WITHIN the feature's interval so it appears in the 地物一覧.
    const { store, focusCalls } = renderWithFocus(root, timePointYear(1050));

    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));

    // Selection promoted through the single store path; the time is UNCHANGED (no sync).
    expect(store.getState().activeFeature).toBe(a.feature.id);
    expect(store.getState().currentTime.year).toBe(1050);
    // The camera focus fired ONCE for the row's feature, at the current (unchanged) time.
    expect(focusCalls).toHaveLength(1);
    expect(focusCalls[0]!.id).toBe('f-a');
    expect(focusCalls[0]!.timeYearAtCall).toBe(1050);
  });
});

// A1 一覧フィルタ (ユーザー要望「一覧に検索が欲しい」): the shared list core adds a name
// partial-match filter with a live count, to BOTH the 地物一覧 and the 錨一覧 (共通コア). The
// filter folds width/case identically to the FR-99 search so the two agree (整合).
describe('SidebarContent — A1 一覧フィルタ (検索)', () => {
  it('filters the 地物一覧 by name (partial match) and shows the 一致/全件 count', () => {
    let root = withLeaf(emptyProject(), squareLeaf('f-oda', '織田領'), 1000);
    root = withLeaf(root, squareLeaf('f-toku', '徳川領'), 1000);
    renderWith(root); // currentTime = 1000 → both features effective (現在時刻 mode default).

    // Both rows present; the count shows the total (no filter yet).
    expect(screen.getByTestId('feature-list-item-f-oda')).toBeInTheDocument();
    expect(screen.getByTestId('feature-list-item-f-toku')).toBeInTheDocument();
    expect(screen.getByTestId('unified-list-count').textContent).toBe('2件');

    // A partial name keeps only the matching row; the count reflects 一致 / 全件.
    fireEvent.change(screen.getByTestId('unified-list-filter'), {
      target: { value: '織田' },
    });
    expect(screen.getByTestId('feature-list-item-f-oda')).toBeInTheDocument();
    expect(screen.queryByTestId('feature-list-item-f-toku')).not.toBeInTheDocument();
    expect(screen.getByTestId('unified-list-count').textContent).toBe('1 / 2件');
  });

  it('shows the no-match message (not the empty state) when the filter excludes all rows', () => {
    const root = withLeaf(emptyProject(), squareLeaf('f-oda', '織田領'), 1000);
    renderWith(root);
    fireEvent.change(screen.getByTestId('unified-list-filter'), {
      target: { value: 'zzzz' },
    });
    // The rows are gone, a distinct no-match message shows (NOT unified-list-empty,
    // which means「0件」— here there IS data, it is just filtered out).
    expect(screen.getByTestId('unified-list-no-match')).toBeInTheDocument();
    expect(screen.queryByTestId('unified-list-empty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('feature-list-item-f-oda')).not.toBeInTheDocument();
    expect(screen.getByTestId('unified-list-count').textContent).toBe('0 / 1件');
  });

  it('filters the 通史 mode by name too (shared core, same behaviour)', () => {
    let root = withLeaf(emptyProject(), squareLeaf('f-oda', '織田領'), 1000);
    root = withLeaf(root, squareLeaf('f-toku', '徳川領'), 1000);
    renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history'));

    expect(screen.getByTestId('unified-list-count').textContent).toBe('2件');
    fireEvent.change(screen.getByTestId('unified-list-filter'), {
      target: { value: '徳川' },
    });
    expect(
      screen.getByTestId('event-list-item-anchor:f-toku@1000'),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId('event-list-item-anchor:f-oda@1000'),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('unified-list-count').textContent).toBe('1 / 2件');
  });

  // **増分 4 で挙動を変えた（意図的）。** 旧版はモードを切り替えると絞り込みが消えた
  // （モードごとに別の React state を持ち、key で作り直していた）。増分 4 は
  // 「地物を検索」を絞り込み欄へ統合した（E-6）ので、**絞り込みは 1 本**になり、
  // セッションの状態（`store.ledger.query`）が持つ。母集団を切り替えても打った語は
  // 残る ―― 同じ語で「いまの年」と「通史」を見比べるのが自然な使い方だからである。
  it('母集団を切り替えても絞り込みの語は残る（絞り込みは 1 本＝E-6）', () => {
    let root = withLeaf(emptyProject(), squareLeaf('f-oda', '織田領'), 1000);
    root = withLeaf(root, squareLeaf('f-toku', '徳川領'), 1000);
    renderWith(root);
    fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value: '織田' } });
    expect(screen.getByTestId('unified-list-count').textContent).toBe('1 / 2件');
    fireEvent.click(screen.getByTestId('list-mode-history'));
    expect(screen.getByTestId('unified-list-count').textContent).toBe('1 / 2件');
    expect((screen.getByTestId('unified-list-filter') as HTMLInputElement).value).toBe('織田');
  });

  it('folds full-width / case so the 一覧フィルタ matches like the FR-99 検索 (整合)', () => {
    const root = withLeaf(emptyProject(), squareLeaf('f-rome', 'ROMA'), 1000);
    renderWith(root);
    // A full-width ｒ + lowercase query still matches 'ROMA' (NFKC + lowercase fold).
    fireEvent.change(screen.getByTestId('unified-list-filter'), {
      target: { value: 'ｒoma' },
    });
    expect(screen.getByTestId('feature-list-item-f-rome')).toBeInTheDocument();
    expect(screen.getByTestId('unified-list-count').textContent).toBe('1 / 1件');
  });
});

// FR-20 / FR-35 — the property panel's 面積（km²）row over the LIVE host wiring. The
// host resolves the area from the CURRENT domain + time + FR-109 store settings, so
// it must (穴1) re-derive after a structural edit that keeps the same feature id, and
// (穴2) show a 集約 feature's child-union area, not just a 末端's own shape.
describe('SidebarContent — 面積表示 (FR-20 / FR-35, bughunt review)', () => {
  /** GeoParams the host derives from the store's default projectSettings (FR-109). */
  function hostGeoParams(store: ReturnType<typeof renderWith>['store']) {
    const s = store.getState().projectSettings;
    return createGeoParams(s.equatorLengthKm, s.flattening);
  }

  /** The area the host WOULD compute for `featureId` at the current time (single truth
   * source: the SAME resolveFeatureArea + geodesy kernel the host uses). */
  function expectedAreaKm2(
    store: ReturnType<typeof renderWith>['store'],
    featureId: ReturnType<typeof asFeatureId>,
  ): number {
    const root = store.getState().domain;
    const time = store.getState().currentTime;
    const areaFeatures = featuresAt(root, time).filter(
      (f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Aggregate,
    );
    const forest = buildForest(areaFeatures);
    const resolution = resolveFeatureArea(forest, verticesAt(root, time), featureId);
    if (resolution.status === 'failed') throw new Error('fixture resolution failed');
    return multiPolygonAreaKm2(resolution.area, hostGeoParams(store));
  }

  it('re-derives the leaf 面積 after a structural (shape) edit — no stale value (穴1)', () => {
    const a = squareLeaf('f-a', '尾張国', 0, 0, 2); // 2×2 square
    const root = withLeaf(emptyProject(), a, 1000);
    const { store } = renderWith(root);

    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));
    const before = screen.getByTestId('area-value').textContent;
    expect(before).toBe(formatAreaKm2(expectedAreaKm2(store, a.feature.id)));

    // Commit a STRUCTURAL edit: the SAME feature id, a LARGER 4×4 shape (new vertex
    // coordinates). This swaps the committed `domain` reference; the panel keys its
    // resolved feature to the id (教訓 5.2), so ONLY a live re-resolution reflects the
    // new area. A stale memo (bughunt review 穴1) would keep the old 2×2 value.
    const bigger = squareLeaf('f-a', '尾張国', 0, 0, 4); // same id, 4×4 square
    const nextRoot = applyEditProposal(
      store.getState().domain,
      createEditProposal(bigger.feature.id, timePointYear(1000), {
        feature: bigger.feature,
        vertices: bigger.vertices,
      }),
      calendar,
    );
    act(() => {
      store.getState().applyCommandResult(
        nextRoot,
        createCommandResult({ survived: [bigger.feature.id] }),
      );
    });

    const after = screen.getByTestId('area-value').textContent;
    expect(after).not.toBe(before);
    expect(after).toBe(formatAreaKm2(expectedAreaKm2(store, bigger.feature.id)));
  });

  it('shows an 集約 feature 面積 = child union, not just 末端 (FR-35, 穴2)', () => {
    // Two edge-adjacent child leaves [0,2]² and [2,4]×[0,2] under one aggregate parent.
    const a = squareLeaf('child-a', 'ca', 0, 0, 2); // [0,2]×[0,2]
    const b = squareLeaf('child-b', 'cb', 2, 0, 2); // [2,4]×[0,2] — adjacent on x=2
    const childA: LeafFeature = { ...a.feature, parentId: asFeatureId('agg') };
    const childB: LeafFeature = { ...b.feature, parentId: asFeatureId('agg') };
    const aggregate: AggregateFeature = createAggregateFeature(
      asFeatureId('agg'),
      createBasicAttributes('尾張＋三河', 1000, 1100),
      color,
    );
    let root = withLeaf(emptyProject(), { feature: childA, vertices: a.vertices }, 1000);
    root = withLeaf(root, { feature: childB, vertices: b.vertices }, 1000);
    root = applyAddProposal(
      root,
      createEditProposal(aggregate.id, timePointYear(1000), {
        feature: aggregate,
        vertices: [],
        sharedCandidateIds: new Map(),
      }),
    );
    const { store } = renderWith(root);

    // Select the AGGREGATE (via the store, the same path the 地物一覧 uses).
    act(() => {
      store.getState().setActiveFeature(aggregate.id);
    });

    // The 面積 row is present for the aggregate (穴2: NOT leaf-only) and equals the
    // child UNION area — the two adjacent squares union to a 4×2 rectangle, which is
    // what resolveFeatureArea returns and the geodesy kernel measures (単一真実源).
    expect(screen.getByTestId('area-row')).toBeInTheDocument();
    const shown = screen.getByTestId('area-value').textContent;
    expect(shown).toBe(formatAreaKm2(expectedAreaKm2(store, aggregate.id)));
    // Sanity: the union area exceeds a single child's area (it spans both children).
    expect(expectedAreaKm2(store, aggregate.id)).toBeGreaterThan(
      expectedAreaKm2(store, childA.id),
    );
  });

  it('世界を一周する輪を持つ面の面積は、輪の種類と極の側から測る', () => {
    const vertices = [[0, 60], [120, 60], [-120, 60]].map(([lon, lat], i) =>
      createVertex(asVertexId(`cap-${String(i)}`), { lon: lon!, lat: lat! }));
    const square = squareLeaf('cap', '北の地', 0, 0, 2).feature;
    const cap: LeafFeature = {
      ...square,
      shape: createShape([createTerritoryRing(asRingId('cap-r'), vertices.map((v) => v.id), undefined, 'north')]),
    };
    const { store } = renderWith(withLeaf(emptyProject(), { feature: cap, vertices }, 1000));
    fireEvent.click(screen.getByTestId('feature-list-item-cap'));
    const { equatorLengthKm } = store.getState().projectSettings;
    const shown = Number(screen.getByTestId('area-value').textContent!.replace(/[^0-9.]/g, ''));
    // 球なら、半径 R の (1 − sin 60°) × 2πR²。扁平率のぶん（1% 未満）だけ違う。
    const sphere = (1 - Math.sin(Math.PI / 3)) * (equatorLengthKm ** 2 / (2 * Math.PI));
    expect(shown / sphere).toBeGreaterThan(0.99);
    expect(shown / sphere).toBeLessThan(1.01);
  });

  it('世界の全部の面と、下位領域の和が世界の全部になる集約地物に、同じ世界の全部の面積を表示する', () => {
    const half = (id: string, side: 'north' | 'south', points: readonly number[], parentId?: string) => {
      const vertices = points.map((lon) => createVertex(asVertexId(`${id}-${String(lon)}`), { lon, lat: 0 }));
      const feature: LeafFeature = {
        ...squareLeaf(id, id, 0, 0, 2).feature,
        shape: createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id), undefined, side)]),
        ...(parentId === undefined ? {} : { parentId: asFeatureId(parentId) }),
      };
      return { feature, vertices };
    };
    const shownFor = (root: Parameters<typeof renderWith>[0], id: string): number => {
      const { store, unmount } = renderWith(root);
      act(() => { store.getState().setActiveFeature(asFeatureId(id)); });
      const shown = Number(screen.getByTestId('area-value').textContent!.replace(/[^0-9.]/g, ''));
      const { equatorLengthKm } = store.getState().projectSettings;
      unmount();
      return shown / (equatorLengthKm ** 2 / Math.PI);
    };
    const alone = shownFor(withLeaf(emptyProject(), half('whole', 'north', []), 1000), 'whole');
    expect(alone).toBeGreaterThan(0.99);
    expect(alone).toBeLessThan(1.01);
    const agg = createAggregateFeature(asFeatureId('agg'), createBasicAttributes('世界', 1000, 1100), color);
    let root = withLeaf(emptyProject(), half('n', 'north', [0], 'agg'), 1000);
    root = withLeaf(root, half('s', 'south', [10], 'agg'), 1000);
    root = applyAddProposal(root, createEditProposal(agg.id, timePointYear(1000), { feature: agg, vertices: [], sharedCandidateIds: new Map() }));
    expect(shownFor(root, 'agg')).toBeCloseTo(alone, 6);
  });

  it('普通の輪の下位領域だけで世界を一周する集約地物の面積は、下位領域の面積の合計になる（B726）', () => {
    const agg = createAggregateFeature(asFeatureId('agg'), createBasicAttributes('帯', 1000, 1100), color);
    let root = emptyProject();
    const states = [-180, -60, 60].map((west) => {
      const id = `state${String(west)}`;
      const vertices = [[west, -20], [west + 120, -20], [west + 120, 40], [west, 40]].map(([lon, lat], i) =>
        createVertex(asVertexId(`${id}-${String(i)}`), { lon: lon!, lat: lat! }));
      const feature: LeafFeature = {
        ...squareLeaf(id, id, 0, 0, 2).feature,
        parentId: agg.id,
        shape: createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id), undefined)]),
      };
      root = withLeaf(root, { feature, vertices }, 1000);
      return asFeatureId(id);
    });
    root = applyAddProposal(root, createEditProposal(agg.id, timePointYear(1000), { feature: agg, vertices: [], sharedCandidateIds: new Map() }));
    const { store } = renderWith(root);
    act(() => { store.getState().setActiveFeature(agg.id); });
    const shown = Number(screen.getByTestId('area-value').textContent!.replace(/[^0-9.]/g, ''));
    expect(shown / states.reduce((sum, id) => sum + expectedAreaKm2(store, id), 0)).toBeCloseTo(1, 6);
  });

  it('shows NO 面積 row for a CHILDLESS 集約 — no fabricated 0 (集約穴)', () => {
    // A childless aggregate (or one whose only children are point / line) resolves via
    // resolveFeatureArea to status 'ok' + EMPTY_MULTI_POLYGON, so the km² kernel would
    // yield 0. The panel must show NO 面積 row (parity with the map, which draws nothing)
    // rather than a fabricated '0.00 km²' — the honest-stub contract (bughunt review 集約穴).
    const aggregate: AggregateFeature = createAggregateFeature(
      asFeatureId('agg-empty'),
      createBasicAttributes('空集約', 1000, 1100),
      color, // no children → empty derived shape
    );
    const root = applyAddProposal(
      emptyProject(),
      createEditProposal(aggregate.id, timePointYear(1000), {
        feature: aggregate,
        vertices: [],
        sharedCandidateIds: new Map(),
      }),
    );
    const { store } = renderWith(root);

    act(() => {
      store.getState().setActiveFeature(aggregate.id);
    });

    // No fabricated value: the 面積 row is ABSENT (not '0.00 km²').
    expect(screen.queryByTestId('area-row')).not.toBeInTheDocument();
  });
});

// FR-20 perf (bughunt #6): the area resolver must not run its O(histories × anchors)
// `featuresAt` scan TWICE per resolve, and re-renders that leave the area inputs
// (domain / currentTime / geoParams) UNCHANGED must reuse the panel's memoized area
// rather than re-deriving it every frame during a time scrub / playback. The fix
// (a) computes the effective feature set ONCE inside the resolver and (b) memoizes the
// resolver so its reference — the panel's area-memo key — is stable when its inputs are.
describe('SidebarContent — 線情報の長さ（FR-19）', () => {
  it('選んだ線情報の長さを出し、赤道の長さ・扁平率・頂点の移動ですぐに変わる', () => {
    const ends = (lat: number) => [[0, 0], [0, lat]].map(([lon, at], i) =>
      createVertex(asVertexId(`road-${String(i)}`), { lon: lon!, lat: at! }));
    const road = createLineFeature(
      asFeatureId('road'), createBasicAttributes('街道', 1000, 1100), color, ends(90).map((v) => v.id));
    const root = applyAddProposal(emptyProject(), createEditProposal(road.id, timePointYear(1000), {
      feature: road, vertices: ends(90), sharedCandidateIds: new Map(),
    }));
    const { store } = renderWith(root);
    const setting = (key: 'equatorLengthKm' | 'flattening', value: number) => {
      act(() => { store.getState().updateProjectSetting(key, value); });
    };
    const shown = () => Number(screen.getByTestId('length-value').textContent!.replace(/[^0-9.]/g, ''));
    setting('equatorLengthKm', 40_000);
    setting('flattening', 0);
    fireEvent.click(screen.getByTestId('feature-list-item-road'));
    expect(shown()).toBeCloseTo(10_000, 1); // 球なら、赤道から極までは赤道の長さの 1/4
    setting('equatorLengthKm', 20_000);
    expect(shown()).toBeCloseTo(5_000, 1);
    setting('flattening', 0.1);
    expect(shown()).toBeGreaterThan(4_500);
    expect(shown()).toBeLessThan(4_900);
    setting('flattening', 0);
    const next = applyEditProposal(
      store.getState().domain,
      createEditProposal(road.id, timePointYear(1000), { feature: road, vertices: ends(45) }),
      calendar,
    );
    act(() => { store.getState().applyCommandResult(next, createCommandResult({ survived: [road.id] })); });
    expect(shown()).toBeCloseTo(2_500, 1);
  });
});

describe('SidebarContent — 面積 resolve is not recomputed per frame (FR-20 perf, bughunt #6)', () => {
  it('runs featuresAt ONCE per area resolve (no double scan) on a same-interval scrub', () => {
    const a = squareLeaf('f-a', '尾張国', 0, 0, 2);
    const root = withLeaf(emptyProject(), a, 1000);
    const { store } = renderWith(root);
    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));
    // The 面積 row is shown, so the resolver DID run and produced a value.
    expect(screen.getByTestId('area-value').textContent).not.toBe('');

    // Now count the scans of a SINGLE fresh area resolution: scrub the time to a new
    // instant WITHIN the same anchor interval (1000..1100) with the SAME committed
    // domain. This re-renders the 地物一覧 (FeaturesSection, exactly ONE featuresAt scan),
    // the property host (a fresh area resolve, exactly ONE scan — the bughunt #6 no-
    // double-scan invariant this test protects), and the panel's `feature` memo, which is
    // keyed to [featureLookup, targetFeatureId, currentTime]. That currentTime dep is the
    // bughunt 第12波 #1 data-safety fix: a多錨 feature shows a DIFFERENT snapshot at each
    // anchor, so `feature` MUST re-resolve on a time move (via featureLookup.featureAt →
    // one more featuresAt scan) — otherwise a stale earlier-anchor snapshot is written
    // onto the current anchor on save. イベント一覧 subscribes only to `domain` (no scan).
    // The host's FR-81 ownerLookup (S4b 結線) ALSO re-derives on a time move — ONE
    // resolveDisplayFor compute for the NEW (root, time, control) generation = ONE more
    // featuresAt scan here. (In the shipped app that generation is SHARED with the
    // renderer / hit-test via the display-resolution memo — a cache hit, not an extra
    // pipeline run; under jsdom no renderer resolved it first, so the host's compute IS
    // the generation's single run.)
    // So the delta MUST be exactly: FeaturesSection(1) + area resolver(1) + feature
    // re-resolve(1) + ownerLookup display resolution(1) = 4. The bughunt #6 regression
    // this test guards (a DOUBLE scan inside the area resolver) would make the delta 5.
    featuresAtCalls.count = 0;
    act(() => {
      store.getState().setCurrentTime(timePointYear(1050), TIME_CHANGE_SOURCE.Slider);
    });
    // The area is unchanged (same shape at the new instant) but the row is still shown.
    expect(screen.getByTestId('area-value').textContent).not.toBe('');
    expect(featuresAtCalls.count).toBe(4);
  });

  it('reuses the memoized area (no resolve) on a re-render that leaves area inputs unchanged', () => {
    const a = squareLeaf('f-a', '尾張国', 0, 0, 2);
    const root = withLeaf(emptyProject(), a, 1000);
    const { store } = renderWith(root);
    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));

    // A selection re-validation (setActiveFeature to the SAME id) re-renders the panel
    // via its selection subscription WITHOUT changing the area inputs (domain / time /
    // geoParams). The host does NOT re-render (it subscribes to none of those slices),
    // so its `resolveAreaKm2` reference is stable and the panel's area memo — keyed to
    // [targetFeatureId, resolveAreaKm2] — is REUSED: the resolver runs zero times.
    featuresAtCalls.count = 0;
    act(() => {
      store.getState().setActiveFeature(a.feature.id);
    });
    expect(featuresAtCalls.count).toBe(0);
  });
});

// B415: 名前の入力の間、右の欄は隠れているだけである。その間に右の欄で
// 「捨てる前に聞く」確認が立つと、隠れた器の中で開いてボタンに届かなかった。
// 確認は右の欄の外で画面全体を覆って出るので、右の欄が隠れていても見えて押せる。
// 選択解除の入口（askBeforeDeselect）から通して固定する。
describe('SidebarContent — 名前の入力中に立った捨てる確認（B415）', () => {
  it('右の欄が隠れていても確認は見え、答えても名前の入力と打ちかけは両方残る', async () => {
    const user = userEvent.setup();
    const featureName = '織田領';
    const a = squareLeaf('f-a', featureName);
    const root = withLeaf(emptyProject(), a, 1000);
    const store = createSessionStore<DomainRoot>({
      initialDomain: root,
      initial: { currentTime: timePointYear(1000) },
    });
    const addDraft = new AddDraftStore();
    const draftStatus = new PropertyDraftStatusStore();
    const sidebar = buildSidebarContent<DomainRoot>({
      store,
      getRoot: () => store.getState().domain,
      getTime: () => store.getState().currentTime,
      calendar,
      addDraft,
      draftStatus,
    });
    render(
      <>
        <Sidebar {...sidebar} />
        <PropertyDraftConfirm draftStatus={draftStatus} />
      </>,
    );
    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));
    const panel = screen.getByTestId('sidebar-panel-properties');
    const propertyName = within(panel).getByDisplayValue(featureName);
    fireEvent.change(propertyName, { target: { value: '右の欄の打ちかけ' } });

    act(() => {
      addDraft.set({
        tool: 'face',
        showParent: false,
        parentCandidates: [],
        defaultParentId: null,
        currentTime: timePointYear(1000),
        onChooseParent: vi.fn(),
        onSave: vi.fn(),
        onCancel: vi.fn(),
      });
    });
    const addName = screen.getByTestId('add-name');
    await user.type(addName, '新しい名前');
    expect(addName).toBeVisible();
    expect(propertyName).not.toBeVisible();

    const proceed = vi.fn(() => true);
    act(() => {
      expect(
        draftStatus.askBeforeDeselect(a.feature.id, { proceed }),
      ).toBe(true);
    });
    // 確認は見える場所に開く。名前の入力も、隠れた右の欄も、そのまま。
    expect(screen.getByTestId('draft-discard-confirm')).toBeVisible();
    expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeVisible();
    expect(addName).toBeVisible();
    expect(addName).toHaveValue('新しい名前');
    expect(propertyName).not.toBeVisible();
    expect(propertyName).toHaveValue('右の欄の打ちかけ');

    fireEvent.click(screen.getByTestId('draft-discard-confirm-cancel'));
    expect(proceed).not.toHaveBeenCalled();
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect(addName).toBeVisible();
    expect(addName).toHaveValue('新しい名前');
    expect(propertyName).not.toBeVisible();
    expect(propertyName).toHaveValue('右の欄の打ちかけ');
  });
});
