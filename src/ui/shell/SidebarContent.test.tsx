// SidebarContentの検査。右の欄と一覧は実際の記録・状態から組み立て、
// 一覧で選んだ地物を右の欄にも出す。組み立てが無ければ部品自体が出ない。

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

// 面積の計算で `featuresAt` が何回呼ばれるか数えるため、実際の処理を通しながら回数だけ記録する。
// `featureByIdAt` の中の1回は外から見えないので、こちらも1回として数える。カウンタ用の
// オブジェクトは `vi.mock` の hoisting を越えて残るよう、参照で渡す。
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
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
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
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';

import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { formatAreaKm2 } from '../property/messages';
import { AddDraftStore } from '../add/add-draft-store';
import { LEDGER_ROW_HEIGHT } from '../discovery/ledger';
import { LEDGER_STRINGS } from '../discovery/strings';
import { withAdded } from '../fixtures-added-shapes';
import { project as projectOf } from '../fixtures-project';
import { ORIGIN_KIND } from '../../domain/feature-origin';
import { ORIGIN_STRINGS } from '../property/origin-strings';
import { PropertyDraftStatusStore } from '../property/draft-status';
import { PropertyDraftConfirm } from '../property/PropertyDraftConfirm';
import { Sidebar } from './Sidebar';
import { buildSidebarContent } from './SidebarContent';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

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

/**
 * 同じidのまま `year` に改名の錨を足し、錨ごとに名前が違う状態を作る。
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
    editDispatch: { dispatchEdit: () => {} },
  });
  const utils = render(<Sidebar {...sidebar} />);
  return { store, ...utils };
}

describe('SidebarContent — HB-3 wiring', () => {
  it('mounts the PropertyPanel inside the sidebar properties panel', () => {
    renderWith(projectOf([]));
    const panel = screen.getByTestId('sidebar-panel-properties');
    expect(within(panel).getByTestId('property-panel')).toBeInTheDocument();
  });

  it('lists committed features in the 一覧 現在時刻 mode (旧地物一覧)', () => {
    const a = squareLeaf('f-a', '織田領');
    const root = withAdded(projectOf([]), a, 1000);
    renderWith(root);
    const list = screen.getByTestId('unified-list');
    expect(within(list).getByText('織田領')).toBeInTheDocument();
  });

  // 隠しても行は消さない。消すと隠したこと自体を取り消せなくなるためで、🚫の同じボタンで戻せる。
  // 地図の描画・当たり判定では、隠したものは出ない。
  it('個別非表示にしても行は残り、🚫 が付いて同じボタンで戻せる（決定 (2)）', () => {
    const a = squareLeaf('f-a', '織田領', 0, 0);
    const b = squareLeaf('f-b', '徳川領', 10, 0);
    let root = withAdded(projectOf([]), a, 1000);
    root = withAdded(root, b, 1000);
    const { store } = renderWith(root);
    expect(screen.getByTestId('feature-list-item-f-a')).toBeInTheDocument();
    expect(screen.getByTestId('feature-list-item-f-b')).toBeInTheDocument();

    act(() => store.getState().setFeatureHidden(a.feature.id, true));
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

  it('年を動かすと、その年に居ない地物の行は一覧から消える（母集団は毎回組み直す）', () => {
    const a = squareLeaf('f-a', '織田領', 0, 0);
    const root = withAdded(projectOf([]), a, 1000);
    const { store } = renderWith(root);
    expect(screen.getByTestId('feature-list-item-f-a')).toBeInTheDocument();

    act(() => store.getState().setCurrentTime(timePointYear(500), TIME_CHANGE_SOURCE.NumericJump));
    expect(screen.queryByTestId('feature-list-item-f-a')).not.toBeInTheDocument();

    // 戻すとまた出る（検査が空振りしていない証）。
    act(() => store.getState().setCurrentTime(timePointYear(1000), TIME_CHANGE_SOURCE.NumericJump));
    expect(screen.getByTestId('feature-list-item-f-a')).toBeInTheDocument();
  });

  it('selecting a feature row promotes it through the store and the panel shows its fields', () => {
    const a = squareLeaf('f-a', '織田領');
    const root = withAdded(projectOf([]), a, 1000);
    const { store } = renderWith(root);

    expect(screen.getByTestId('property-guidance')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));

    expect(store.getState().activeFeature).toBe(a.feature.id);
    const panel = screen.getByTestId('sidebar-panel-properties');
    expect(within(panel).getByTestId('basic-info')).toBeInTheDocument();
  });

  it('B731: 分割でできた地物を選ぶと、元の地物と年を右サイドバーに出す。記録の無い地物には出さない', () => {
    let root = withAdded(projectOf([]), squareLeaf('f-a', '織田領'), 1000);
    root = withAdded(root, squareLeaf('f-b', '徳川領', 10), 1050);
    root = withAdded(root, squareLeaf('f-c', '武田領', 20), 1000);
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
    renderWith(projectOf([]));
    expect(screen.getByTestId('unified-list-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('list-mode-history'));
    expect(screen.getByTestId('unified-list-empty')).toBeInTheDocument();
  });

  it('B582: 表示中の年に地物が無く、別の年にあるときは、無いのはこの時点だけだと言い［通史］を案内する', () => {
    const { store } = renderWith(withAdded(projectOf([]), squareLeaf('f-a', '織田領'), 1000));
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
    renderWith(withAdded(projectOf([]), squareLeaf('f-a', '織田領'), 20000));
    expect(screen.getByTestId('unified-list-empty')).toHaveTextContent(LEDGER_STRINGS.emptyFeaturesAt('1000年'));
    fireEvent.click(screen.getByTestId('list-mode-history'));
    expect(screen.getByTestId('event-list-item-anchor:f-a@20000')).toBeInTheDocument();
  });

  it('B582: どの年にも地物が無ければ、追加を案内する', () => {
    renderWith(projectOf([]));
    expect(screen.getByTestId('unified-list-empty')).toHaveTextContent(LEDGER_STRINGS.emptyFeatures);
  });

  it('通史の行は錨 1 本につき 1 行で、**年と名前の両方**を載せる（増分 2 / N-45）', () => {
    // 名前だけだと、同じ名前の行が錨の数だけ並んで年の区別が付かない。
    const a = squareLeaf('f-a', '織田領');
    const root = withAdded(projectOf([]), a, 1000);
    renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const row = screen.getByTestId('event-list-item-anchor:f-a@1000');
    expect(row).toHaveTextContent('織田領');
    expect(row).toHaveTextContent('1000年');
  });

  it('B170: 通史の絞り込みから結果へ、矢印で移り、選択前は年を動かさない', () => {
    const a = squareLeaf('f-a', '記録・旧');
    let root = withAdded(projectOf([]), a, 1000);
    root = renameLeafAt(root, a, '記録・新', 1100);
    root = withAdded(root, squareLeaf('f-b', '別地域', 20, 0), 1200);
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
    let root = withAdded(projectOf([]), a, 1000);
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
    let root = projectOf([]);
    for (let i = 0; i < 80; i += 1) root = withAdded(root, squareLeaf(`f-${String(i)}`, `記録${String(i)}`, i % 40, 0), 1000 + i);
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
    let root = projectOf([]);
    for (let i = 0; i < 80; i += 1) root = withAdded(root, squareLeaf(`f-${String(i)}`, `記録${String(i)}`, i % 40, 0), 1000 + i);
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
    renderWith(withAdded(projectOf([]), squareLeaf('f-a', '記録'), 1000));
    fireEvent.click(screen.getByTestId('list-mode-history'));
    const scroller = screen.getByTestId('ledger-scroller');
    act(() => scroller.focus());
    fireEvent.keyDown(scroller, { key: 'ArrowUp' });
    expect(screen.getByTestId('unified-list-filter')).toHaveFocus();
  });

  it('B170: 通史の絞り込みで変換中・修飾キー付き・結果なしなら焦点を移さない', () => {
    renderWith(withAdded(projectOf([]), squareLeaf('f-a', '記録'), 1000));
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
    const root = leaves.reduce((project, leaf) => withAdded(project, leaf, 1000), projectOf([]));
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
    const root = leaves.reduce((project, leaf) => withAdded(project, leaf, 1000), projectOf([]));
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
    const root = leaves.reduce((project, leaf) => withAdded(project, leaf, 1000), projectOf([]));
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

  it('B170: 通史の行は矢印で移り、Tab は一覧の外へ出る。Enter は年移動の確認を通る', async () => {
    const a = squareLeaf('f-a', '記録・旧');
    const root = renameLeafAt(withAdded(projectOf([]), a, 1000), a, '記録・新', 1100);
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
    const oldProject = withAdded(projectOf([]), squareLeaf('old', '古い'), 1000);
    const nextProject = withAdded(projectOf([]), squareLeaf('new', '新しい'), 1100);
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

  // 行の名前は、その行の錨の年の状態から取る。最初の錨の名前を使い回すと、新しい錨での改名がどの
  // 行にも出ない。
  it('resolves each event row label from its own anchor (a non-first rename shows on its row)', () => {
    const a = squareLeaf('f-a', '織田領');
    let root = withAdded(projectOf([]), a, 1000); // anchor 1 @1000: 織田領
    root = renameLeafAt(root, a, '豊臣領', 1100); // anchor 2 @1100: 豊臣領
    renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history')); // 通史 mode holds the anchor rows.

    const firstRow = screen.getByTestId('event-list-item-anchor:f-a@1000');
    const secondRow = screen.getByTestId('event-list-item-anchor:f-a@1100');

    // 行には年も載るので、名前は含まれるかどうかで見る。
    expect(firstRow).toHaveTextContent('織田領');
    expect(firstRow).not.toHaveTextContent('豊臣領');
    expect(firstRow).toHaveTextContent('1000年');
    expect(secondRow).toHaveTextContent('豊臣領');
    expect(secondRow).not.toHaveTextContent('織田領');
    expect(secondRow).toHaveTextContent('1100年');
  });

  // 名前が空の地物では `name ?? id` が効かず、行が空のボタンになる。
  // そのため名前の代わりにidを出す。
  it('falls back to the feature id when an event owner feature is unnamed', () => {
    const a = squareLeaf('f-5-4', ''); // unnamed (default) — present-but-blank name.
    const root = withAdded(projectOf([]), a, 1000);
    renderWith(root);

    const features = screen.getByTestId('unified-list');
    expect(within(features).getByText('f-5-4')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('list-mode-history'));
    const row = screen.getByTestId('event-list-item-anchor:f-5-4@1000');
    expect(row).toHaveTextContent('f-5-4');
    expect(row.textContent?.trim()).not.toBe('');
  });
});

// 錨一覧の行は、選択に加えて視点合わせもする。選択と年の移動を先に済ませ、
// その後で視点合わせを呼ぶ（錨の開始年の形で合わせるため）。
// 地図をクリックした選択では視点合わせを呼ばない。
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
      editDispatch: { dispatchEdit: () => {} },
      onFocusFeatureCamera: (id) => {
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
    const root = withAdded(projectOf([]), a, 1000);
    const { store, focusCalls } = renderWithFocus(root, timePointYear(1500));

    fireEvent.click(screen.getByTestId('list-mode-history')); // 通史 mode holds the 錨 rows.
    fireEvent.click(screen.getByTestId('event-list-item-anchor:f-a@1000'));

    expect(store.getState().activeFeature).toBe(a.feature.id);
    expect(store.getState().currentTime.year).toBe(1000);
    expect(focusCalls).toHaveLength(1);
    expect(focusCalls[0]!.id).toBe('f-a');
    expect(focusCalls[0]!.timeYearAtCall).toBe(1000);
  });

  it('still selects + syncs time when NO camera-focus callback is wired (honest absence)', () => {
    const a = squareLeaf('f-a', '織田領');
    const root = withAdded(projectOf([]), a, 1000);
    // The default renderWith wires NO onFocusFeatureCamera.
    const { store } = renderWith(root);
    fireEvent.click(screen.getByTestId('list-mode-history'));
    fireEvent.click(screen.getByTestId('event-list-item-anchor:f-a@1000'));
    expect(store.getState().activeFeature).toBe(a.feature.id);
    expect(store.getState().currentTime.year).toBe(1000);
  });

  // 地物一覧の行も視点合わせをする。いま居る地物なので、年は動かさずに選んで合わせる。
  it('clicking a 地物一覧 row selects the feature AND focuses the camera, with no time sync (A1)', () => {
    const a = squareLeaf('f-a', '織田領'); // effective [1000,1100]
    const root = withAdded(projectOf([]), a, 1000);
    // Start the session WITHIN the feature's interval so it appears in the 地物一覧.
    const { store, focusCalls } = renderWithFocus(root, timePointYear(1050));

    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));

    expect(store.getState().activeFeature).toBe(a.feature.id);
    expect(store.getState().currentTime.year).toBe(1050);
    expect(focusCalls).toHaveLength(1);
    expect(focusCalls[0]!.id).toBe('f-a');
    expect(focusCalls[0]!.timeYearAtCall).toBe(1050);
  });
});

// 絞り込みは地物一覧と通史の両方に設け、一致件数も表示する。全角・半角と大文字・小文字の正規化は
// 検索と同じにする。
describe('SidebarContent — A1 一覧フィルタ (検索)', () => {
  it('filters the 地物一覧 by name (partial match) and shows the 一致/全件 count', () => {
    let root = withAdded(projectOf([]), squareLeaf('f-oda', '織田領'), 1000);
    root = withAdded(root, squareLeaf('f-toku', '徳川領'), 1000);
    renderWith(root); // currentTime = 1000 → both features effective (現在時刻 mode default).

    expect(screen.getByTestId('feature-list-item-f-oda')).toBeInTheDocument();
    expect(screen.getByTestId('feature-list-item-f-toku')).toBeInTheDocument();
    expect(screen.getByTestId('unified-list-count').textContent).toBe('2件');

    fireEvent.change(screen.getByTestId('unified-list-filter'), {
      target: { value: '織田' },
    });
    expect(screen.getByTestId('feature-list-item-f-oda')).toBeInTheDocument();
    expect(screen.queryByTestId('feature-list-item-f-toku')).not.toBeInTheDocument();
    expect(screen.getByTestId('unified-list-count').textContent).toBe('1 / 2件');
  });

  it('shows the no-match message (not the empty state) when the filter excludes all rows', () => {
    const root = withAdded(projectOf([]), squareLeaf('f-oda', '織田領'), 1000);
    renderWith(root);
    fireEvent.change(screen.getByTestId('unified-list-filter'), {
      target: { value: 'zzzz' },
    });
    // 一致なしの文言を出す（0件のときの文言とは別。地物自体はあるため）。
    expect(screen.getByTestId('unified-list-no-match')).toBeInTheDocument();
    expect(screen.queryByTestId('unified-list-empty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('feature-list-item-f-oda')).not.toBeInTheDocument();
    expect(screen.getByTestId('unified-list-count').textContent).toBe('0 / 1件');
  });

  it('filters the 通史 mode by name too (shared core, same behaviour)', () => {
    let root = withAdded(projectOf([]), squareLeaf('f-oda', '織田領'), 1000);
    root = withAdded(root, squareLeaf('f-toku', '徳川領'), 1000);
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

  // 絞り込み条件は1つだけで、状態として保持する。対象を切り替えても検索語を残し、同じ語で「いまの
  // 年」と「通史」を見比べられるようにする。
  it('母集団を切り替えても絞り込みの語は残る（絞り込みは 1 本＝E-6）', () => {
    let root = withAdded(projectOf([]), squareLeaf('f-oda', '織田領'), 1000);
    root = withAdded(root, squareLeaf('f-toku', '徳川領'), 1000);
    renderWith(root);
    fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value: '織田' } });
    expect(screen.getByTestId('unified-list-count').textContent).toBe('1 / 2件');
    fireEvent.click(screen.getByTestId('list-mode-history'));
    expect(screen.getByTestId('unified-list-count').textContent).toBe('1 / 2件');
    expect((screen.getByTestId('unified-list-filter') as HTMLInputElement).value).toBe('織田');
  });

  it('folds full-width / case so the 一覧フィルタ matches like the FR-99 検索 (整合)', () => {
    const root = withAdded(projectOf([]), squareLeaf('f-rome', 'ROMA'), 1000);
    renderWith(root);
    // A full-width ｒ + lowercase query still matches 'ROMA' (NFKC + lowercase fold).
    fireEvent.change(screen.getByTestId('unified-list-filter'), {
      target: { value: 'ｒoma' },
    });
    expect(screen.getByTestId('feature-list-item-f-rome')).toBeInTheDocument();
    expect(screen.getByTestId('unified-list-count').textContent).toBe('1 / 1件');
  });
});

// 面積は今の記録・年・設定から求める。形を直したら同じidでも求め直し、
// 集約地物では下位領域を合わせた面積を出す。
describe('SidebarContent — 面積表示 (FR-20 / FR-35, bughunt review)', () => {
  function hostGeoParams(store: ReturnType<typeof renderWith>['store']) {
    const s = store.getState().projectSettings;
    return createGeoParams(s.equatorLengthKm, s.flattening);
  }

  /** ホストと同じ求め方で、期待する面積を出す。 */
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
    const root = withAdded(projectOf([]), a, 1000);
    const { store } = renderWith(root);

    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));
    const before = screen.getByTestId('area-value').textContent;
    expect(before).toBe(formatAreaKm2(expectedAreaKm2(store, a.feature.id)));

    // 同じidのまま形を大きくする。記録が替わってもidで引くため、
    // その場で求め直さないと古い面積が残る。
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
    const a = squareLeaf('child-a', 'ca', 0, 0, 2); // [0,2]×[0,2]
    const b = squareLeaf('child-b', 'cb', 2, 0, 2); // [2,4]×[0,2] — adjacent on x=2
    const childA: LeafFeature = { ...a.feature, parentId: asFeatureId('agg') };
    const childB: LeafFeature = { ...b.feature, parentId: asFeatureId('agg') };
    const aggregate: AggregateFeature = createAggregateFeature(
      asFeatureId('agg'),
      createBasicAttributes('尾張＋三河', 1000, 1100),
      color,
    );
    let root = withAdded(projectOf([]), { feature: childA, vertices: a.vertices }, 1000);
    root = withAdded(root, { feature: childB, vertices: b.vertices }, 1000);
    root = applyAddProposal(
      root,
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

    // 集約地物にも面積の行を出し、下位領域を合わせた面積と一致することを確認する。
    expect(screen.getByTestId('area-row')).toBeInTheDocument();
    const shown = screen.getByTestId('area-value').textContent;
    expect(shown).toBe(formatAreaKm2(expectedAreaKm2(store, aggregate.id)));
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
    const { store } = renderWith(withAdded(projectOf([]), { feature: cap, vertices }, 1000));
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
    const alone = shownFor(withAdded(projectOf([]), half('whole', 'north', []), 1000), 'whole');
    expect(alone).toBeGreaterThan(0.99);
    expect(alone).toBeLessThan(1.01);
    const agg = createAggregateFeature(asFeatureId('agg'), createBasicAttributes('世界', 1000, 1100), color);
    let root = withAdded(projectOf([]), half('n', 'north', [0], 'agg'), 1000);
    root = withAdded(root, half('s', 'south', [10], 'agg'), 1000);
    root = applyAddProposal(root, createEditProposal(agg.id, timePointYear(1000), { feature: agg, vertices: [], sharedCandidateIds: new Map() }));
    expect(shownFor(root, 'agg')).toBeCloseTo(alone, 6);
  });

  it('普通の輪の下位領域だけで世界を一周する集約地物の面積は、下位領域の面積の合計になる（B726）', () => {
    const agg = createAggregateFeature(asFeatureId('agg'), createBasicAttributes('帯', 1000, 1100), color);
    let root = projectOf([]);
    const states = [-180, -60, 60].map((west) => {
      const id = `state${String(west)}`;
      const vertices = [[west, -20], [west + 120, -20], [west + 120, 40], [west, 40]].map(([lon, lat], i) =>
        createVertex(asVertexId(`${id}-${String(i)}`), { lon: lon!, lat: lat! }));
      const feature: LeafFeature = {
        ...squareLeaf(id, id, 0, 0, 2).feature,
        parentId: agg.id,
        shape: createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id), undefined)]),
      };
      root = withAdded(root, { feature, vertices }, 1000);
      return asFeatureId(id);
    });
    root = applyAddProposal(root, createEditProposal(agg.id, timePointYear(1000), { feature: agg, vertices: [], sharedCandidateIds: new Map() }));
    const { store } = renderWith(root);
    act(() => { store.getState().setActiveFeature(agg.id); });
    const shown = Number(screen.getByTestId('area-value').textContent!.replace(/[^0-9.]/g, ''));
    expect(shown / states.reduce((sum, id) => sum + expectedAreaKm2(store, id), 0)).toBeCloseTo(1, 6);
  });

  it('shows NO 面積 row for a CHILDLESS 集約 — no fabricated 0 (集約穴)', () => {
    // 下位領域が無い集約地物は面積が0になるが、
    // 0と表示せず、面積の行自体を出さない。
    const aggregate: AggregateFeature = createAggregateFeature(
      asFeatureId('agg-empty'),
      createBasicAttributes('空集約', 1000, 1100),
      color, // no children → empty derived shape
    );
    const root = applyAddProposal(
      projectOf([]),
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

    expect(screen.queryByTestId('area-row')).not.toBeInTheDocument();
  });
});

describe('SidebarContent — 線情報の長さ（FR-19）', () => {
  it('選んだ線情報の長さを出し、赤道の長さ・扁平率・頂点の移動ですぐに変わる', () => {
    const ends = (lat: number) => [[0, 0], [0, lat]].map(([lon, at], i) =>
      createVertex(asVertexId(`road-${String(i)}`), { lon: lon!, lat: at! }));
    const road = createLineFeature(
      asFeatureId('road'), createBasicAttributes('街道', 1000, 1100), pointLineColorOf(color), ends(90).map((v) => v.id));
    const root = applyAddProposal(projectOf([]), createEditProposal(road.id, timePointYear(1000), {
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

// 面積は入力が替わらない再描画では使い回し、1回の計算で全部の記録を調べるのは1度だけにする。
describe('SidebarContent — 面積 resolve is not recomputed per frame (FR-20 perf, bughunt #6)', () => {
  it('runs featuresAt ONCE per area resolve (no double scan) on a same-interval scrub', () => {
    const a = squareLeaf('f-a', '尾張国', 0, 0, 2);
    const root = withAdded(projectOf([]), a, 1000);
    const { store } = renderWith(root);
    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));
    expect(screen.getByTestId('area-value').textContent).not.toBe('');

    // 同じ錨の区間内で年を動かし、記録は替えない。このとき全部の記録を調べるのは4回だけのはずである
    // （一覧で1回、面積で1回、地物の状態の再取得で1回、上位領域の表示で1回）。地物の状態は錨ごとに
    // 違うので、年を動かしたら再取得する必要がある（再取得しないと、古い錨の状態を今の錨へ
    // 保存してしまう）。上位領域の表示は本番では描画側と共有されるが、ここではこの1回がその
    // 計算になる。面積の中で2度調べると合計は5回になる。
    featuresAtCalls.count = 0;
    act(() => {
      store.getState().setCurrentTime(timePointYear(1050), TIME_CHANGE_SOURCE.NumericJump);
    });
    expect(screen.getByTestId('area-value').textContent).not.toBe('');
    expect(featuresAtCalls.count).toBe(4);
  });

  it('reuses the memoized area (no resolve) on a re-render that leaves area inputs unchanged', () => {
    const a = squareLeaf('f-a', '尾張国', 0, 0, 2);
    const root = withAdded(projectOf([]), a, 1000);
    const { store } = renderWith(root);
    fireEvent.click(screen.getByTestId('feature-list-item-f-a'));

    // 同じidを選び直しても面積の入力は替わらないので、
    // 面積は使い回され、全部の記録を調べ直さない。
    featuresAtCalls.count = 0;
    act(() => {
      store.getState().setActiveFeature(a.feature.id);
    });
    expect(featuresAtCalls.count).toBe(0);
  });
});

// 名前の入力中は右の欄が隠れているだけなので、捨てる確認が右の欄の中で開くと押せない。
// 確認は右の欄の外に出るため、隠れていても見えて押せる。
describe('SidebarContent — 名前の入力中に立った捨てる確認（B415）', () => {
  it('右の欄が隠れていても確認は見え、答えても名前の入力と打ちかけは両方残る', async () => {
    const user = userEvent.setup();
    const featureName = '織田領';
    const a = squareLeaf('f-a', featureName);
    const root = withAdded(projectOf([]), a, 1000);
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
      editDispatch: { dispatchEdit: () => {} },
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
