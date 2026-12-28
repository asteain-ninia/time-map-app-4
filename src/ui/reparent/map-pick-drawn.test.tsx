// 所属変更の地図のクリックは、いま描かれている地物を選ぶ（要件定義書の原則 11、B221）。深さ 0 なら国、深さを開けば
// 州や直轄領。対象も行き先も同じで、地図の強調も同じ地物を塗る。
//
// 道具の準備（`useToolHost`）・画面部品（`ReparentToolController`）・3 択のダイアログ・確定の口は本物をつなぐ。差し替えるのは
// カメラと画面の座標（押した位置 = 経度・緯度）だけ。

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PROCESS_STATUS } from '../../domain/consistency/index';
import { fid } from '../../domain/deletion/fixtures';
import type { FeatureId } from '../../domain/ids';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { DrawPrimitive } from '../../render/map-renderer';
import { buildReparentHighlight } from '../../render/reaffiliation-batch';
import type { DomainRoot } from '../consistency-context';
import { featureShapesAt } from '../discovery/marked-shapes';
import { featuresAt } from '../live-lookup';
import * as selectionPath from '../map/always-drawn';
import { OptionBar } from '../shell/OptionBar';
import { OptionBarStore } from '../shell/option-bar';
import { TOOL_ID } from '../shell/tools';
import { EDIT_MODE } from '../state/session';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { createSharedIdMint } from '../tool-bootstraps';
import { useToolHost } from '../useToolHost';

import { AT, P_END, world } from './fixtures-map-pick-drawn';
import { ReparentToolController } from './ReparentToolController';
import { REPARENT_STRINGS } from './strings';

const calendar = getCalendar('gregorian');

function mount(options: { readonly marked?: readonly string[]; readonly centerLon?: number } = {}) {
  const store = createSessionStore<DomainRoot>({
    initialDomain: world(),
    initial: { mode: EDIT_MODE.Edit, activeTool: null },
  });
  const mint = createSharedIdMint(() => store.getState().domain);
  const optionBar = new OptionBarStore();
  let highlight: readonly DrawPrimitive[] = [];
  const drawSink = { drawHighlight: (primitives: readonly DrawPrimitive[]) => { highlight = primitives; } };
  const marked = options.marked?.map(fid);
  const view = {
    camera: { centerLon: options.centerLon ?? 60, centerLat: 0, zoom: 4 },
    viewport: { widthCss: 1200, heightCss: 700, devicePixelRatio: 1 },
  };
  const readCamera = () => view;
  const recordCommit: Parameters<typeof useToolHost>[0]['recordCommit'] = (result) => {
    if (result.status !== PROCESS_STATUS.Committed) return '';
    const outcome = result.command.execute(store.getState().domain);
    store.getState().applyCommandResult(outcome.state, outcome.result);
    return '';
  };
  const announceResult = (): void => {};
  function Host(): JSX.Element {
    const { reparentBootstrap: b, onReparentCommitted } = useToolHost({
      store, sharedMint: mint, recordCommit, calendar, announceResult, announceAfterResult: announceResult, readCamera,
    });
    return (
      <>
        <OptionBar store={optionBar} />
        <ReparentToolController<DomainRoot>
          store={store}
          startProcess={b.startProcess}
          resolveFeatures={b.resolveFeatures}
          resolveRecordedFeatures={b.resolveRecordedFeatures}
          resolveStore={b.resolveStore}
          resolveReservedIds={b.resolveReservedIds}
          anchorTime={() => store.getState().currentTime}
          screenToWorld={(lon, lat) => ({ lon, lat })}
          featureAtPoint={b.featureAtPoint}
          targetAtPoint={b.targetAtPoint}
          resolveShapes={b.resolveShapes}
          drawSink={drawSink}
          optionBar={optionBar}
          onCommitted={onReparentCommitted}
          commitScheduler={(run) => run()}
          {...(marked ? { markedFeatureIds: marked } : {})}
        />
      </>
    );
  }
  render(<Host />);
  const s = store.getState;
  const moveTo = (year: number): void => act(() => s().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump));
  moveTo(1500);
  act(() => s().setActiveTool(TOOL_ID.EditReparent));
  const shapesOf = (id: string) => (id === '' ? [] : featureShapesAt(s().domain, s().currentTime, fid(id)));
  const text = (testId: string): string => screen.getByTestId(testId).textContent ?? '';
  return {
    store,
    moveTo,
    depth: (n: number): void => act(() => s().setGlobalDepth(n)),
    select: (id: string | null): void => act(() => s().setActiveFeature(id === null ? null : fid(id))),
    hide: (id: string): void => act(() => s().setFeatureHidden(fid(id), true)),
    click: ([lon, lat]: readonly [number, number]): void => {
      fireEvent.pointerDown(screen.getByTestId('reparent-input-layer'), { clientX: lon, clientY: lat, button: 0 });
    },
    /** 選んでいる対象と行き先。地図の強調が、その 2 つの形と同じことも見る。 */
    picked: (): readonly [string, string] => {
      const target = text('reparent-target');
      const parent = text('reparent-parent');
      expect(highlight).toEqual(buildReparentHighlight({ targetShapes: shapesOf(target), newParentShapes: shapesOf(parent) }));
      return [target, parent];
    },
    openOptions: (): void => { fireEvent.click(screen.getByTestId('reparent-confirm')); },
    confirm: (): DomainRoot => {
      expect(screen.getByTestId('reparent-options-confirm')).toBeEnabled();
      fireEvent.click(screen.getByTestId('reparent-options-confirm'));
      expect(screen.queryByTestId('reparent-options-dialog')).toBeNull();
      return s().domain;
    },
  };
}

const parentAt = (root: DomainRoot, id: string, year = 1500): FeatureId | undefined =>
  featuresAt(root, timePointYear(year)).find((f) => f.id === fid(id))?.parentId;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('深さ 0: 国の土地を押すと、国が選ばれる', () => {
  it.each(['P', 'Q', 'D'] as const)('対象: %s の土地を押すと国 A。離れた州も直轄領も含めて強調する', (id) => {
    const h = mount();
    h.click(AT[id]);
    expect(h.picked()).toEqual(['A', '']);
    expect(featureShapesAt(h.store.getState().domain, timePointYear(1500), fid('A'))).toHaveLength(3);
  });

  it('続けて別の国を押すと行き先が国になり、確定すると国が丸ごと移る', () => {
    const h = mount();
    h.click(AT.P);
    h.click(AT.Z);
    expect(h.picked()).toEqual(['A', 'U']);
    h.openOptions();
    const after = h.confirm();
    expect([parentAt(after, 'A'), parentAt(after, 'P'), parentAt(after, 'D')]).toEqual(['U', 'A', 'A']);
    expect(parentAt(after, 'A', 1499)).toBeUndefined();
  });

  it('行き先の国の直轄領の土地を押しても、行き先は国で、断られずに確定できる', () => {
    const h = mount();
    h.click(AT.Z);
    h.click(AT.D);
    expect(h.picked()).toEqual(['U', 'A']);
    h.openOptions();
    expect(screen.queryByTestId('reparent-options-ineligible')).toBeNull();
    expect(parentAt(h.confirm(), 'U')).toBe('A');
  });

  it('同じ国の別の州の土地を続けて押すと、対象の国は残り、同じ地物だと知らせる', () => {
    const h = mount();
    h.click(AT.P);
    h.click(AT.Q);
    expect(h.picked()).toEqual(['A', '']);
    expect(screen.getByTestId('reparent-message').textContent).toBe(REPARENT_STRINGS.samePickNotice);
  });

  it('保存される記録は、同じ国を一覧とダイアログの一覧から選んだときと同じ', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000 });
    const byMap = mount();
    byMap.click(AT.P);
    byMap.click(AT.Z);
    byMap.openOptions();
    const fromMap = byMap.confirm();
    cleanup();
    const byList = mount({ marked: ['A'] });
    byList.openOptions();
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-item-U'));
    expect(fromMap).toEqual(byList.confirm());
    expect(fromMap).not.toEqual(world());
  });
});

describe('深さ 1: 描かれている州と直轄領が選ばれる', () => {
  it('同じ国の州 2 つを続けて押すと、対象と行き先に分かれる', () => {
    const h = mount();
    h.depth(1);
    h.click(AT.P);
    h.click(AT.Q);
    expect(h.picked()).toEqual(['P', 'Q']);
  });

  it('直轄領を押すと直轄領だけが対象になり、別の国の州の所を押すとその州が行き先になる', () => {
    const h = mount();
    h.depth(1);
    h.click(AT.D);
    h.click(AT.Z);
    expect(h.picked()).toEqual(['D', 'Z']);
  });

  it('州を選んでから深さを 0 に戻すと、行き先に国を選べる', () => {
    const h = mount();
    h.depth(1);
    h.click(AT.P);
    h.depth(0);
    expect(h.picked()).toEqual(['P', '']);
    h.click(AT.Z);
    expect(h.picked()).toEqual(['P', 'U']);
    h.openOptions();
    expect(parentAt(h.confirm(), 'P')).toBe('U');
  });
});

describe('選んだ後に表示を変えても、選んだ地物と強調が揃っている', () => {
  it('深さを開いても、対象と行き先は国のまま', () => {
    const h = mount();
    h.click(AT.P);
    h.click(AT.Z);
    h.depth(1);
    expect(h.picked()).toEqual(['A', 'U']);
    h.depth(0);
    expect(h.picked()).toEqual(['A', 'U']);
  });

  it('年を動かすと、強調はその年の国の土地になる（州 P が終わった後は 2 か所）', () => {
    const h = mount();
    h.click(AT.P);
    h.moveTo(P_END + 100);
    expect(h.picked()).toEqual(['A', '']);
    expect(featureShapesAt(h.store.getState().domain, timePointYear(P_END + 100), fid('A'))).toHaveLength(2);
  });

  it('対象の国を非表示にしても、対象のまま', () => {
    const h = mount();
    h.click(AT.P);
    h.hide('A');
    expect(h.picked()).toEqual(['A', '']);
  });
});

describe('描かれていないものは選ばれず、描かれているものは選ばれる', () => {
  it('集約地物でない国は、深さに関わらずその国。穴の中と、何も無い所は選ばれない', () => {
    const h = mount();
    h.click([90, 10]);
    h.click([150, 50]);
    expect(h.picked()).toEqual(['', '']);
    h.click(AT.W);
    expect(h.picked()).toEqual(['W', '']);
    h.depth(3);
    h.click(AT.P);
    expect(h.picked()).toEqual(['W', 'P']);
  });

  it('形を持ったまま下位領域を持つ面情報: 下位領域の土地を押しても上位領域が選ばれ、押した所も強調する', () => {
    const h = mount();
    h.click([135, 5]);
    expect(h.picked()).toEqual(['V', '']);
    const lons = featureShapesAt(h.store.getState().domain, timePointYear(1500), fid('V')).map((shape) => ('world' in shape ? shape.range : shape)[0]![0]![0]!.lon);
    expect(lons).toEqual([110, 130]);
  });

  it('非表示の国の土地を押しても選ばれない', () => {
    const h = mount();
    h.hide('A');
    h.click(AT.P);
    expect(h.picked()).toEqual(['', '']);
  });

  it('深さ 0 でも、選択中の州は一番上に描かれているので、押すとその州。隣は国のまま', () => {
    const h = mount();
    h.select('P');
    h.click(AT.P);
    expect(h.picked()).toEqual(['P', '']);
    h.click(AT.Z);
    expect(h.picked()).toEqual(['P', 'U']);
  });

  it('点情報・線情報の真上を押すと、それが対象になる。行き先は、その下に描かれている面情報から選ぶ', () => {
    const h = mount();
    h.click([5, 5]);
    expect(h.picked()).toEqual(['town', '']);
    // 同じ点をもう一度押しても、下の国を行き先にしない。
    h.click([5, 5]);
    expect(h.picked()).toEqual(['town', '']);
    expect(screen.getByTestId('reparent-message').textContent).toBe(REPARENT_STRINGS.samePickNotice);
    h.click([25, 5]);
    expect(h.picked()).toEqual(['town', 'A']);
    h.click(AT.Z);
    expect(h.picked()).toEqual(['town', 'U']);
    h.openOptions();
    expect(parentAt(h.confirm(), 'town')).toBe('U');
    cleanup();
    const deep = mount();
    deep.depth(1);
    deep.click([25, 5]);
    expect(deep.picked()).toEqual(['road', '']);
    deep.click([5, 5]);
    expect(deep.picked()).toEqual(['road', 'P']);
  });

  it('点情報だけを対象に新しい上位領域を作ろうとすると、確定せずに理由を表示する（B577）', () => {
    const h = mount();
    h.click([5, 5]);
    expect(h.picked()).toEqual(['town', '']);
    const before = h.store.getState().domain;
    fireEvent.click(screen.getByTestId('reparent-create-parent'));
    fireEvent.change(screen.getByTestId('reparent-parent-create-name'), { target: { value: '王国' } });
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(screen.getByTestId('reparent-options-message').textContent).toContain('「都市」だけを「王国」の下位領域にすることはできません');
    expect(h.store.getState().domain).toBe(before);
  });

  it('面情報と余白を押したとき、面情報の当たり判定は 1 回だけ走る', () => {
    const h = mount();
    for (const at of [AT.P, [150, 50], AT.Z] as const) {
      const spy = vi.spyOn(selectionPath, 'selectionPathFor');
      h.click(at);
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
    }
    expect(h.picked()).toEqual(['A', 'U']);
  });

  it('非表示の点情報は選ばれず、その下の面情報が選ばれる', () => {
    const h = mount();
    h.hide('town');
    h.click([5, 5]);
    expect(h.picked()).toEqual(['A', '']);
  });

  it.each([0, 360, 720, -720])('経度 180 度をまたぐ国は、地図を %d 度ずらしていても、線のどちら側でも選べる', (turn) => {
    for (const lon of [178, 182]) {
      const h = mount({ centerLon: 180 + turn });
      h.click([lon + turn, 5]);
      expect(h.picked()).toEqual(['T', '']);
      cleanup();
    }
  });
});
