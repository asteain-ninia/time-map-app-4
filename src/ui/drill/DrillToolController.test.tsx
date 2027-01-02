// 穴あけツールを実際のコンポーネントで配置し、対象選択から領域描画・確定・属性入力・保存までを通す
// テスト。拒否された場合と、下書きの破棄・重ね描きの消去も確認する。描画の変換と受け口だけ差し
// 替える。

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import {
  PROCESS_STATUS,
  type EditProposal,
  type ProcessResult,
} from '../../domain/consistency/index';
import type { Command } from '../../domain/command/command';
import { EMPTY_COMMAND_RESULT } from '../../domain/command/result';
import { createAggregateFeature, createLeafFeature, type Feature, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, createVertexStore, type VertexStore } from '../../domain/vertex';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';
import type { DrillEditProposal } from '../../domain/drill/index';

import type { DrawPrimitive } from '../../render/map-renderer';
import { AddDraftForm } from '../add/AddPropertyForm';
import { AddDraftStore } from '../add/add-draft-store';
import { ADD_STRINGS } from '../add/strings';
import { OptionBar } from '../shell/OptionBar';
import { OptionBarStore } from '../shell/option-bar';
import { createSessionStore, TIME_CHANGE_SOURCE, type SessionStore } from '../state/store';
import { EDIT_MODE } from '../state/session';
import { DRILL_FLOW } from './useDrillTool';
import { TOOL_ID } from '../shell/tools';
import { EDIT_TOOL_STRINGS } from '../shell/strings';

import {
  DrillToolController,
  type DrillDrawSink,
} from './DrillToolController';
import type { ScreenToWorld, FeatureAtPoint } from '../shell/tool-ports';
import { DRILL_STRINGS } from './strings';

type S = { tag: string };
const NEXT_STATE: S = { tag: 'committed' };

const noopCommand: Command<S> = {
  label: 'drill',
  execute: () => ({ state: NEXT_STATE, result: EMPTY_COMMAND_RESULT }),
  undo: () => ({ state: NEXT_STATE, result: EMPTY_COMMAND_RESULT }),
  redo: () => ({ state: NEXT_STATE, result: EMPTY_COMMAND_RESULT }),
};

const committed: ProcessResult<S> = {
  status: PROCESS_STATUS.Committed,
  state: NEXT_STATE,
  command: noopCommand,
};

const rejectedResult: ProcessResult<S> = {
  status: PROCESS_STATUS.Rejected,
  kind: 'time-violation',
  message: 'この穴あけは受け付けられません。',
};

const conflictsPending: ProcessResult<S> = {
  status: PROCESS_STATUS.ConflictsPending,
  conflicts: [],
  trialState: NEXT_STATE,
};

const ATTRS = createBasicAttributes('target', 0, 100);
const COLOR = createColorInfo(true, '#fff', '#0f0', '#000');

const TARGET_ID = asFeatureId('leaf');
const GONE_ID = asFeatureId('gone');

function leafFrom(
  outer: readonly ReturnType<typeof createCoordinate>[],
): { feature: LeafFeature; store: VertexStore } {
  const outerVids = outer.map((_, i) => asVertexId(`ov-${i}`));
  const vertices = outer.map((c, i) => createVertex(outerVids[i]!, c));
  const territory = createTerritoryRing(asRingId('tr-0'), outerVids);
  const feature = createLeafFeature(TARGET_ID, ATTRS, COLOR, createShape([territory]));
  return { feature, store: createVertexStore(vertices) };
}

function targetLeaf(): { feature: LeafFeature; store: VertexStore } {
  return leafFrom([
    createCoordinate(0, 0),
    createCoordinate(20, 0),
    createCoordinate(20, 20),
    createCoordinate(0, 20),
  ]);
}

/**
 * 経度-170度から170度に広がる面。穴をあけると集合演算が外周の途中の頂点を消し、
 * 穴と無関係な外周が1本で340度の辺になってしまう形。
 */
function wideTargetLeaf(): { feature: LeafFeature; store: VertexStore } {
  return leafFrom([
    createCoordinate(-170, 0),
    createCoordinate(-90, 0),
    createCoordinate(0, 0),
    createCoordinate(90, 0),
    createCoordinate(170, 0),
    createCoordinate(170, 20),
    createCoordinate(90, 20),
    createCoordinate(0, 20),
    createCoordinate(-90, 20),
    createCoordinate(-170, 20),
  ]);
}

const screenToWorld: ScreenToWorld = (clientX, clientY) => ({ lon: clientX, lat: clientY });

let counter = 0;
const ids = () => ({
  nextFeatureId: () => asFeatureId(`nf-${counter++}`),
  nextRingId: () => asRingId(`nr-${counter++}`),
  nextVertexId: () => asVertexId(`nv-${counter++}`),
});

interface Harness {
  readonly store: StoreApi<SessionStore<S>>;
  readonly startProcess: ReturnType<typeof vi.fn>;
  readonly drawSink: DrillDrawSink & { batches: number[] };
  /** 確定欄・次の一手・対象欄が出る帯。 */
  readonly optionBar: OptionBarStore;
  /** 新地物の素性入力が通る右パネルへの橋。 */
  readonly addDraft: AddDraftStore;
  readonly unmount: () => void;
}

function mountDrill(
  outcome: ProcessResult<S> = committed,
  fixture: { feature: LeafFeature; store: VertexStore } = targetLeaf(),
  reusableVertex?: () => VertexReuseCheck,
  resolveTarget?: (feature: LeafFeature) => Feature | undefined,
): Harness {
  const { feature, store: vstore } = fixture;
  const store = createSessionStore<S>({
    initialDomain: { tag: 'initial' },
    initial: { mode: EDIT_MODE.Edit, activeTool: null },
  });

  const startProcess = vi.fn((): ProcessResult<S> => outcome);

  const batches: number[] = [];
  const drawSink: DrillDrawSink & { batches: number[] } = {
    batches,
    drawDrill(prims) {
      batches.push(prims.length);
    },
  };

  const resolveFeature = (fid: typeof TARGET_ID): Feature | undefined =>
    fid === TARGET_ID ? (resolveTarget === undefined ? feature : resolveTarget(feature)) : undefined;
  const resolveStore = (): VertexStore => vstore;
  const featureAtPoint: FeatureAtPoint = (p) =>
    p.lon >= 0 && p.lon <= 20 && p.lat >= 0 && p.lat <= 20 ? TARGET_ID : null;

  // 確定の列はオプションバーの確定欄に出るので、オプションバーも一緒に配置する（実際の構成と
  // 同じ）。
  const optionBar = new OptionBarStore();
  // 素性入力は右パネルの「新規の姿」で受ける。`AddDraftForm` を一緒に載せないと入力欄が現れず、
  // 実機には無い「入力の口が無い」状態を固定してしまう（実物では同じ入れ物を道具と右パネルへ渡す）。
  const addDraft = new AddDraftStore();
  const utils = render(
    <>
      <OptionBar store={optionBar} />
      <AddDraftForm store={addDraft} />
      <DrillToolController<S>
        onCommitted={() => {}}
        optionBar={optionBar}
        store={store}
        addDraft={addDraft}
        startProcess={startProcess}
        ids={ids()}
        {...(reusableVertex === undefined ? {} : { reusableVertex })}
        resolveFeature={resolveFeature}
        describeAbsent={(_d, _t, id) => (id === GONE_ID ? { name: '消えた面' } : null)}
        resolveStore={resolveStore}
        anchorTime={() => timePointYear(1000)}
        screenToWorld={screenToWorld}
        featureAtPoint={featureAtPoint}
        drawSink={drawSink}
      />
    </>,
  );

  return { store, startProcess, drawSink, optionBar, addDraft, unmount: utils.unmount };
}

function activateDrill(store: StoreApi<SessionStore<S>>): void {
  act(() => {
    store.getState().setMode(EDIT_MODE.Edit);
    store.getState().setActiveTool(TOOL_ID.EditDrill);
  });
}

function clickInput(lon: number, lat: number): void {
  const layer = screen.getByTestId('drill-input-layer');
  fireEvent.pointerDown(layer, { clientX: lon, clientY: lat, button: 0 });
}

function selectAndDrawRegion(): void {
  clickInput(5, 5); // phase 1 (N725-2): picks the target末端 face ONLY — no region vertex
  clickInput(2, 2);
  clickInput(10, 2);
  clickInput(6, 10);
}

describe('DrillToolController — 穴あけによる新地物生成 (FR-45)', () => {
  it('starting the tool shows the select-target guide and pushes an overlay batch', () => {
    const h = mountDrill();
    activateDrill(h.store);
    expect(screen.getByTestId('drill-guide').textContent).toContain('末端地物');
    expect(h.drawSink.batches.length).toBeGreaterThan(0);
    h.unmount();
  });

  it('selecting a leaf target promotes it into the store selection and places NO vertex (N725-2)', () => {
    const h = mountDrill();
    activateDrill(h.store);
    expect(h.store.getState().activeFeature).toBeNull();
    clickInput(2, 2); // phase 1: the click in the solid fill picks the target ONLY
    expect(h.store.getState().activeFeature).toBe(TARGET_ID);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('0');
    h.unmount();
  });

  it('confirm is disabled below 3 region vertices and enabled at 3', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(5, 5); // phase 1: target selection only
    clickInput(2, 2);
    clickInput(10, 2);
    expect(screen.getByTestId('drill-confirm')).toBeDisabled();
    clickInput(6, 10);
    expect(screen.getByTestId('drill-confirm')).not.toBeDisabled();
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('3');
    h.unmount();
  });

  it('くり抜く領域の案内は、足りない点の数を言い、3 点目から［穴あけを確定］と Enter キーを言う', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(5, 5);
    const guide = (): string => h.optionBar.get().nextStep ?? '';
    const confirm = `［${DRILL_STRINGS.confirmRegion}］`;
    expect(guide()).toContain('クリックして配置');
    clickInput(2, 2);
    expect(guide()).toContain('あと 2 点');
    clickInput(10, 2);
    expect(guide()).toContain('あと 1 点');
    expect(guide()).not.toContain(confirm);
    expect(guide()).not.toContain('Enter');
    clickInput(6, 10);
    expect(guide()).toContain(confirm);
    expect(guide()).toContain('Enter キー');
    fireEvent.click(screen.getByTestId('drill-undo'));
    expect(guide()).toContain('あと 1 点');
    h.unmount();
  });

  it('B593: Enter でくり抜く形を確定する。点が足りない間・文字の欄・押しっぱなし・捨てる前の確認では確定しない', () => {
    const h = mountDrill();
    activateDrill(h.store);
    const press = (target: Element | Window = window, repeat = false): boolean =>
      fireEvent.keyDown(target, { key: 'Enter', repeat });
    const naming = (): boolean => screen.queryByTestId('add-property-form') !== null;
    clickInput(5, 5);
    clickInput(2, 2);
    clickInput(10, 2);
    // 焦点のあるボタンも押さない（打鍵を止める）。
    expect(press()).toBe(false);
    clickInput(6, 10);
    const input = document.body.appendChild(document.createElement('input'));
    expect(press(input)).toBe(true);
    input.remove();
    press(window, true);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId('drill-draft-discard-confirm')).toBeInTheDocument();
    press();
    expect(naming()).toBe(false);
    fireEvent.click(screen.getByTestId('drill-draft-discard-no'));
    press();
    expect(naming()).toBe(true);
    // 名前を入れる段の Enter は、欄のもの。
    expect(press()).toBe(true);
    h.unmount();
  });

  it('undo removes the last placed region vertex (FR-78)', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(5, 5); // phase 1: target selection only
    clickInput(2, 2);
    clickInput(10, 2);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('2');
    fireEvent.click(screen.getByTestId('drill-undo'));
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('1');
    h.unmount();
  });

  it('確定したあとは、カーソルを追う辺と仮の頂点を地図に残さない（確定のボタンへ向かって地図を出た所）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    selectAndDrawRegion();
    const placedOnly = h.drawSink.batches[h.drawSink.batches.length - 1]!;
    const layer = screen.getByTestId('drill-input-layer');
    fireEvent.pointerMove(layer, { clientX: 97, clientY: -13 });
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBeGreaterThan(placedOnly);
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(screen.getByTestId('drill-props')).toBeInTheDocument();
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBe(placedOnly);
    fireEvent.pointerMove(layer, { clientX: 2, clientY: 2 });
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBe(placedOnly);
    h.unmount();
  });

  it('B338: 描いている途中でポインタが地図を出たら、カーソルを追う辺と仮の頂点を消し、戻ればまた出す', () => {
    const h = mountDrill();
    activateDrill(h.store);
    selectAndDrawRegion();
    const last = (): number => h.drawSink.batches[h.drawSink.batches.length - 1]!;
    const placedOnly = last();
    const vertices = screen.getByTestId('drill-vertex-count').textContent;
    const layer = screen.getByTestId('drill-input-layer');
    fireEvent.pointerMove(layer, { clientX: 2, clientY: 2 });
    expect(last()).toBeGreaterThan(placedOnly);
    fireEvent.pointerLeave(layer);
    expect(last()).toBe(placedOnly);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe(vertices);
    fireEvent.pointerMove(layer, { clientX: 2, clientY: 2 });
    expect(last()).toBeGreaterThan(placedOnly);
    h.unmount();
  });

  it('confirm region opens the新地物プロパティ form; save drives U13 with a 2-feature DrillEditProposal', () => {
    const h = mountDrill();
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(screen.getByTestId('drill-props')).toBeInTheDocument();
    expect(screen.getByTestId('add-property-form')).toBeInTheDocument();
    // 保存で、穴のあいた元の地物と新地物の両方を含む編集案が渡る。
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    const proposal = h.startProcess.mock.calls[0]![0] as EditProposal<DrillEditProposal>;
    expect(proposal.snapshot.originalFeatureId).toBe(TARGET_ID);
    expect(proposal.snapshot.newFeature).toBeDefined();
    expect(proposal.snapshot.newFeature.id).not.toBe(TARGET_ID);
    expect(proposal.snapshot.holedShape.rings.length).toBeGreaterThan(1);
    // 保存後は下書きを捨て、次の穴あけに備えて対象選択へ戻る。
    expect(screen.getByTestId('drill-tool')).toHaveAttribute('data-flow', 'selecting-target');
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('0');
    h.unmount();
  });
});

// 範囲の角を元の地物の角に重ねると、新地物もその角を使う。より新しい年の錨に出る頂点は使い回さない判定が、
// 確定の時点でツールからコアへ渡ること。判定が抜けると、画面からの操作でだけより新しい年の記録が崩れる。
describe('DrillToolController — 元の頂点の使い回しの判定を中核へ渡す (B281)', () => {
  /** 対象を選び、角を元の地物の角 (0,0)〔頂点 ov-0〕に重ねた三角を描いて、確定まで進める。 */
  function drillTouchingCorner(h: Harness): EditProposal<DrillEditProposal> {
    activateDrill(h.store);
    clickInput(5, 5);
    clickInput(0, 0);
    clickInput(10, 2);
    clickInput(2, 10);
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    return h.startProcess.mock.calls[0]![0] as EditProposal<DrillEditProposal>;
  }
  const newFeatureIds = (proposal: EditProposal<DrillEditProposal>): string[] =>
    proposal.snapshot.newFeature.shape.rings.flatMap((r) => r.vertexIds.map(String));

  it('判定が「使い回さない」と言う角は、新しくできた地物が新しい頂点で引き、元の頂点からの対応が編集案に載る', () => {
    const refused: string[] = [];
    const h = mountDrill(committed, targetLeaf(), () => (vertex) => {
      refused.push(String(vertex.id));
      return false;
    });
    const proposal = drillTouchingCorner(h);
    expect(refused).toContain('ov-0');
    expect(newFeatureIds(proposal)).not.toContain('ov-0');
    const mapped = proposal.snapshot.vertexRemap.get(asVertexId('ov-0'));
    expect(mapped).toBeDefined();
    expect(newFeatureIds(proposal)).toContain(String(mapped));
    h.unmount();
  });

  it('判定を渡さなければ、角は元の頂点のまま引く（対応は空）', () => {
    const h = mountDrill();
    const proposal = drillTouchingCorner(h);
    expect(newFeatureIds(proposal)).toContain('ov-0');
    expect(proposal.snapshot.vertexRemap.size).toBe(0);
    h.unmount();
  });
});

// 属性欄を地図の中央に出すと、くり抜いた形に重なって形を見ながら名前を入れられない。ここでは
// レイアウトを測れないため、属性欄がツールの覆いの外にあること（ツリー上の位置）を確認する。実際に
// 重なっていないことは、実寸を測るテストで確認する。
describe('DrillToolController — 新地物の素性は右パネルで受ける (司令塔の決定 (5))', () => {
  function enterProperties(): void {
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
  }

  it('素性欄は道具の覆いの外に出る（地図の中央に押せる板を作らない）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();

    const form = screen.getByTestId('add-property-form');
    // わざと壊すなら: `DrillToolController` の返り値に `<AddPropertyForm>` を戻すと、覆いの中に入って赤くなる。
    expect(screen.getByTestId('drill-tool')).not.toContainElement(form);
    // 上位領域は元の地物から引き継ぐので欄を出さない。わざと壊すなら: `showParent: false` を外すと
    // テストが失敗する。
    expect(screen.queryByTestId('add-parent')).not.toBeInTheDocument();
    h.unmount();
  });

  it('覆いに残る `drill-props` は hidden の観測ミラーだけ（T-1 / T-2）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();

    const mirror = screen.getByTestId('drill-props');
    expect(mirror).not.toBeVisible();
    expect(screen.getByTestId('drill-tool')).toContainElement(mirror);
    h.unmount();
  });

  it('素性入力中の確定欄は［キャンセル］だけ、［1 つ戻す］も引っ込む', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();

    expect(screen.queryByTestId('drill-confirm')).not.toBeInTheDocument();
    expect(screen.getByTestId('drill-cancel')).toBeInTheDocument();
    // わざと壊すなら: `drillExtras` の `drillEntering` の条件を外して素性入力中に［1つ戻す］を出すと、確定済みの形から頂点が黙って減る。
    expect(screen.queryByTestId('drill-undo')).not.toBeInTheDocument();
    // わざと壊すなら: `nextStep` の状態の分岐を外すと、どこで入力するかを示さない文に戻る。
    expect(h.optionBar.get().nextStep).toBe(DRILL_STRINGS.nextStepEnterProperties);
    h.unmount();
  });

  it('［キャンセル］で入力待ちは片付く（次に素性欄を開いた人が前の道具のフォームを見ない）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();
    expect(h.addDraft.get()).not.toBeNull();

    fireEvent.click(screen.getByTestId('drill-cancel'));
    // わざと壊すなら: `addDraft` の effect の後片付け（`set(null)`）を外すと、ツールを解除したあとも右パネルに
    // 残る。
    expect(h.addDraft.get()).toBeNull();
    expect(screen.queryByTestId('add-property-form')).not.toBeInTheDocument();
    h.unmount();
  });

  it('アンマウントでも入力待ちは片付く（教訓 5.2 全経路で破棄）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();
    expect(h.addDraft.get()).not.toBeNull();
    h.unmount();
    expect(h.addDraft.get()).toBeNull();
  });
});

describe('DrillToolController — 断りと対象欄はオプションバーが出す (増分 5 の手直し B3)', () => {
  it('断られたら、地図に押せないボタンを出さず、帯の「次の一手」に理由と［キャンセル］が出る', () => {
    const h = mountDrill(rejectedResult);
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.submit(screen.getByTestId('add-property-form'));

    const mirror = screen.getByTestId('drill-rejected');
    expect(mirror).not.toBeVisible();
    expect(screen.queryByTestId('drill-rejected-dismiss')).not.toBeInTheDocument();
    expect(screen.queryByTestId('drill-confirm')).not.toBeInTheDocument();
    expect(screen.getByTestId('drill-cancel')).toBeInTheDocument();
    expect(h.optionBar.get().nextStep).toContain('受け付けられません');
    h.unmount();
  });

  it('断られた後も描きかけとして数える: 道具を替える前に聞き、Esc で形の描き直しへ戻ると点も名前も残る', () => {
    const h = mountDrill(rejectedResult);
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '穴の面' } });
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(screen.getByTestId('drill-rejected')).toBeInTheDocument();

    act(() => h.store.getState().setActiveTool(TOOL_ID.EditSelect));
    expect(screen.getByTestId('drill-draft-discard-confirm')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('drill-draft-discard-no'));
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditDrill);

    act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(screen.queryByTestId('drill-draft-discard-confirm')).toBeNull();
    expect(screen.getByTestId('drill-tool')).toHaveAttribute('data-flow', DRILL_FLOW.DrawingRegion);
    expect(screen.getByTestId('drill-vertex-count')).toHaveTextContent('3');
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(screen.getByTestId('add-name')).toHaveValue('穴の面');
    h.unmount();
  });

  it('B508: 断られた画面の［戻って編集］は、Esc と同じく点も名前も残して形の描き直しへ戻る', () => {
    const h = mountDrill(rejectedResult);
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(screen.queryByTestId('drill-rejected-back')).toBeNull();
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '穴の面' } });
    fireEvent.submit(screen.getByTestId('add-property-form'));

    const back = screen.getByTestId('drill-rejected-back');
    expect(back).toHaveTextContent(ADD_STRINGS.backToDrawing);
    fireEvent.click(back);
    expect(screen.queryByTestId('drill-rejected-back')).toBeNull();
    expect(screen.queryByTestId('drill-draft-discard-confirm')).toBeNull();
    expect(screen.getByTestId('drill-tool')).toHaveAttribute('data-flow', DRILL_FLOW.DrawingRegion);
    expect(screen.getByTestId('drill-vertex-count')).toHaveTextContent('3');
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(screen.getByTestId('add-name')).toHaveValue('穴の面');
    h.unmount();
  });

  it('B617: 断られた段では［1 つ戻す］を出さず、断った理由と点を残す。描き直しへ戻れば押せる', () => {
    const h = mountDrill(rejectedResult);
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(screen.queryByTestId('drill-undo')).not.toBeInTheDocument();
    expect(h.optionBar.get().nextStep).toContain('受け付けられません');
    fireEvent.click(screen.getByTestId('drill-rejected-back'));
    fireEvent.click(screen.getByTestId('drill-undo'));
    expect(screen.getByTestId('drill-vertex-count')).toHaveTextContent('2');
    h.unmount();
  });

  it('断られた後に年を動かすと聞き、［破棄する］なら対象を掴んだまま空の形へ戻る', () => {
    const h = mountDrill(rejectedResult);
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '捨てる穴' } });
    fireEvent.submit(screen.getByTestId('add-property-form'));
    act(() => h.store.getState().setCurrentTime(timePointYearMonthDay(1200, 1, 1), TIME_CHANGE_SOURCE.NumericJump));
    fireEvent.click(screen.getByTestId('drill-draft-discard-yes'));
    expect(h.store.getState().currentTime).toEqual(timePointYearMonthDay(1200, 1, 1));
    expect(screen.getByTestId('drill-tool')).toHaveAttribute('data-flow', DRILL_FLOW.DrawingRegion);
    expect(screen.getByTestId('drill-vertex-count')).toHaveTextContent('0');
    for (const [x, y] of [[2, 2], [10, 2], [6, 10]] as const) clickInput(x, y);
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(screen.getByTestId('add-name')).toHaveValue('');
    h.unmount();
  });

  it('対象欄は道具が自分で押し込む ―― 掴む前は空、掴んだら名前と「手順 n/3」が出る', () => {
    const h = mountDrill();
    activateDrill(h.store);
    expect(h.optionBar.get().target).toEqual({ stage: DRILL_STRINGS.stage(1), name: null });

    clickInput(5, 5);
    expect(h.optionBar.get().target).toEqual({
      stage: DRILL_STRINGS.stage(2),
      name: 'target（末端地物）',
    });
    h.unmount();
  });

  it('一覧で地物を選んでから構えても、押していない対象の名前は出ない（バグ狩り #6）', () => {
    const h = mountDrill();
    // `setMode` を挟まないのは、同じモードへの `setMode` が選択を捨てる契約だから。
    act(() => h.store.getState().setActiveFeature(TARGET_ID));
    act(() => h.store.getState().setActiveTool(TOOL_ID.EditDrill));
    expect(h.store.getState().activeFeature).toBe(TARGET_ID);
    expect(h.optionBar.get().target.name).toBeNull();
    h.unmount();
  });

  it('選んだままその年に存在しない面は、対象欄が「存在しません」と言う（B158）', () => {
    const h = mountDrill();
    act(() => h.store.getState().setActiveFeature(GONE_ID));
    act(() => h.store.getState().setActiveTool(TOOL_ID.EditDrill));
    expect(h.optionBar.get().target.name).toBe(EDIT_TOOL_STRINGS.targetAbsent('消えた面'));
    h.unmount();
  });

  it('素性を入力している局面は「手順 3/3」になる', () => {
    const h = mountDrill();
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(h.optionBar.get().target.stage).toBe(DRILL_STRINGS.stage(3));
    h.unmount();
  });

  it('対象を離すと対象欄も空へ戻り、道具を降りると帯から消える', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(5, 5);
    expect(h.optionBar.get().target.name).toBe('target（末端地物）');

    act(() => fireEvent.keyDown(window, { key: 'Escape' })); // 対象を離す
    expect(h.optionBar.get().target).toEqual({ stage: DRILL_STRINGS.stage(1), name: null });

    act(() => h.store.getState().setActiveTool(null));
    expect(h.optionBar.get().target).toEqual({ stage: null, name: null });
    h.unmount();
  });
});

describe('DrillToolController — rejection surfaces the domain message (教訓 5.22 / 5.26)', () => {
  it('a region off the target末端 is rejected with the domain Japanese文言', () => {
    const h = mountDrill();
    activateDrill(h.store);
    // 対象の外に3点を置き、土地に重ならない形にする。
    clickInput(5, 5); // phase 1: target selection only
    clickInput(22, 2);
    clickInput(30, 2);
    clickInput(25, 25); // outside the featureAtPoint gate does not matter — draft adds it
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(h.startProcess).not.toHaveBeenCalled();
    expect(screen.getByTestId('drill-message').textContent).toContain('土地に重なるように');
    h.unmount();
  });

  it.each(['［戻って編集］', 'Esc'])('B616: 形の検証で断られても、%s で点と名前を残して形の描き直しへ戻り、直して保存できる', (how) => {
    const h = mountDrill();
    activateDrill(h.store);
    for (const [x, y] of [[5, 5], [22, 2], [30, 2], [25, 25]] as const) clickInput(x, y);
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新領' } });
    fireEvent.submit(screen.getByTestId('add-property-form'));
    if (how === 'Esc') fireEvent.keyDown(document.body, { key: 'Escape' });
    else fireEvent.click(screen.getByTestId('drill-rejected-back'));

    expect(screen.queryByTestId('drill-draft-discard-confirm')).toBeNull();
    expect(screen.getByTestId('drill-tool')).toHaveAttribute('data-flow', DRILL_FLOW.DrawingRegion);
    expect(screen.getByTestId('drill-vertex-count')).toHaveTextContent('3');
    expect(h.optionBar.get().nextStep).toContain('土地に重なるように');
    fireEvent.click(screen.getByTestId('drill-undo'));
    clickInput(6, 10);
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(screen.getByTestId('add-name')).toHaveValue('新領');
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    h.unmount();
  });
});

describe('DrillToolController — 集合演算が消した頂点を挿し直し、横長の面にも穴をあけられる (N-51・B273)', () => {
  it('横長の面にも穴をあけられる（集合演算が消した外周の頂点を挿し直す。B273）', () => {
    const h = mountDrill(committed, wideTargetLeaf());
    activateDrill(h.store);
    clickInput(5, 5); // 対象の面を選ぶ (頂点は置かれない)
    clickInput(-5, 5);
    clickInput(5, 5);
    clickInput(5, 15);
    clickInput(-5, 15);
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('drill-message')).not.toBeInTheDocument();
    h.unmount();
  });
});

describe('DrillToolController — フォームの入力を落とさない', () => {
  it('種別ラベルを入れると新しい地物に載る', () => {
    const h = mountDrill();
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    act(() =>
      fireEvent.change(screen.getByTestId('add-kind-label'), { target: { value: '国' } }),
    );
    fireEvent.submit(screen.getByTestId('add-property-form'));
    const proposal = h.startProcess.mock.calls[0]![0] as EditProposal<DrillEditProposal>;
    expect(proposal.snapshot.newFeature.kindLabel).toBe('国');
    h.unmount();
  });
});

describe('DrillToolController — transient state discarded on every exit path', () => {
  it('Escape はくり抜く形の頂点列だけを捨て、対象も道具も保つ（階段 1 段目）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(5, 5); // 対象を掛む
    clickInput(2, 2);
    clickInput(10, 2);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('2');
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.getByTestId('drill-tool')).toBeInTheDocument();
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('0');
    expect(screen.getByTestId('drill-tool').dataset['flow']).toBe('drawing-region');
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditDrill);
    h.unmount();
  });

  it('Escape 2 回目で対象だけを離し、道具は持ったまま（階段 2 段目）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(5, 5);
    clickInput(2, 2);
    act(() => fireEvent.keyDown(window, { key: 'Escape' })); // 1 段目: 頂点列
    act(() => fireEvent.keyDown(window, { key: 'Escape' })); // 2 段目: 対象
    expect(screen.getByTestId('drill-tool')).toBeInTheDocument();
    expect(screen.getByTestId('drill-tool').dataset['flow']).toBe('selecting-target');
    expect(h.store.getState().activeFeature).toBeNull();
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditDrill);
    h.unmount();
  });

  it('Escape 3 回目は道具が何もせず、大域の階段へ譲る（preventDefault しない）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(5, 5);
    act(() => fireEvent.keyDown(window, { key: 'Escape' })); // 対象を離す
    const ev = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditDrill);
    h.unmount();
  });

  it('switching away from the drill tool discards a draft and clears the overlay', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(5, 5); // phase 1: target selection only
    clickInput(2, 2);
    clickInput(10, 2);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('2');
    act(() => h.store.getState().setActiveTool(TOOL_ID.EditSelect));
    expect(screen.queryByTestId('drill-tool')).not.toBeInTheDocument();
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBe(0);
    activateDrill(h.store);
    clickInput(5, 5);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('0');
    clickInput(2, 2);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('1');
    h.unmount();
  });
});

// ［キャンセル］はツールを解除する。対象選択だけ解除すると、押下状態が残って同じボタンを押しても
// 再選択できないため、ツールの選択解除に一本化する。

describe('DrillToolController — キャンセルはツール選択も解除して再アームできる (W3-B)', () => {
  // 取りやめたあと同じボタンをもう一度押せば再選択できることを確認する。
  it('キャンセル（［キャンセル］）で activeTool が null になり、同じツールの再選択で復活する', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(2, 2);
    expect(screen.getByTestId('drill-tool')).toBeInTheDocument();

    act(() => {
      fireEvent.click(screen.getByTestId('drill-cancel'));
    });
    expect(screen.queryByTestId('drill-tool')).not.toBeInTheDocument();
    expect(h.store.getState().activeTool).toBeNull();

    act(() => h.store.getState().setActiveTool(TOOL_ID.EditDrill));
    expect(screen.getByTestId('drill-tool')).toBeInTheDocument();
    clickInput(2, 2);
    expect(h.store.getState().activeFeature).toBe(TARGET_ID);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('0');
    h.unmount();
  });

  it('キャンセルボタンも同じくツール選択を解除する (単一の解除経路)', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(2, 2);
    clickInput(10, 2);
    fireEvent.click(screen.getByTestId('drill-cancel'));
    expect(h.store.getState().activeTool).toBeNull();
    expect(screen.queryByTestId('drill-tool')).not.toBeInTheDocument();
    h.unmount();
  });

  // 競合解決の画面が開いている間、Escape キーはその画面で処理する。ツール側で受け取ると、その画面の
  // 下でツールが解除され、戻す先が無くなる。
  it('ConflictPaused 中の Escape はツールを解除しない (競合モーダルが Esc の持ち主)', () => {
    const h = mountDrill(conflictsPending);
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(screen.getByTestId('drill-conflict-paused')).toBeInTheDocument();

    // 編集できない要素から送る（属性欄の入力にフォーカスがあると、フォーカス保護の判定に
    // 掛かるため）。
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditDrill);
    expect(screen.getByTestId('drill-conflict-paused')).toBeInTheDocument();
    h.unmount();
  });
});

// ツール自身のキー入力イベントの受信処理も、入力欄にフォーカスがある間は反応しない。入力欄での
// 文字編集を優先し、頂点の取り消しやツールの解除を行わない。編集できない要素にフォーカスがあれば
// 従来どおり反応する。
describe('DrillToolController — バグハント第11波 (#3/#6): focus guard on the keydown listener', () => {
  function focusedInput(type = 'text'): HTMLInputElement {
    const input = document.createElement('input');
    input.type = type;
    document.body.appendChild(input);
    input.focus();
    return input;
  }

  function drawTwoRegionVertices(): void {
    clickInput(5, 5); // phase 1 (N725-2): picks the target末端 face only
    clickInput(2, 2);
    clickInput(10, 2);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('2');
  }

  it('Ctrl+Z with a text input focused does NOT undo a vertex and does NOT preventDefault (#3)', () => {
    const h = mountDrill();
    activateDrill(h.store);
    drawTwoRegionVertices();
    const input = focusedInput('number');
    const ev = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    act(() => {
      input.dispatchEvent(ev);
    });
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('2');
    expect(ev.defaultPrevented).toBe(false);
    input.remove();
    h.unmount();
  });

  it('Escape with a text input focused does NOT cancel the drill and does NOT preventDefault (#6)', () => {
    const h = mountDrill();
    activateDrill(h.store);
    drawTwoRegionVertices();
    const input = focusedInput('text');
    const ev = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
      bubbles: true,
    });
    act(() => {
      input.dispatchEvent(ev);
    });
    expect(screen.getByTestId('drill-tool')).toBeInTheDocument();
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('2');
    expect(ev.defaultPrevented).toBe(false);
    input.remove();
    h.unmount();
  });

  it('Escape / Ctrl+Z from a NON-editable focus still undoes / cancels (no regression)', () => {
    const h = mountDrill();
    activateDrill(h.store);
    drawTwoRegionVertices();
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    act(() => fireEvent.keyDown(button, { key: 'z', ctrlKey: true }));
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('1');
    // Escapeは1段目で、残りの頂点列を捨てる（道具は降りない）。
    act(() => fireEvent.keyDown(button, { key: 'Escape' }));
    expect(screen.getByTestId('drill-tool')).toBeInTheDocument();
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('0');
    button.remove();
    h.unmount();
  });
});

describe('DrillToolController — 素性を入れている最終段階の幕（N-13 の穴あけの半分。増分 8B の手直し）', () => {
  function enterProperties(): void {
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
  }

  it('地図の上に幕（入力の橋）が残り、押しても背後の地物は選ばれず理由が出る', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();
    // わざと壊すなら: 入力の橋の条件から `drillEntering` を外すと、背後の地図を押せてしまう。
    const layer = screen.getByTestId('drill-input-layer');
    expect(layer).toHaveAttribute('data-locked', 'true');
    const before = h.store.getState().activeFeature;
    fireEvent.pointerDown(layer, { clientX: 15, clientY: 15, button: 0 });
    expect(h.store.getState().activeFeature).toBe(before);
    expect(h.optionBar.get().nextStep).toBe(DRILL_STRINGS.mapLockedWhileNaming);
    expect(screen.getByTestId('add-property-form')).toBeInTheDocument();
    h.unmount();
  });

  it('名前を打って幕を押し（焦点が欄から外れる）、Escape を押しても、捨てる前に聞く', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();
    const name = screen.getByTestId('add-name') as HTMLInputElement;
    name.focus();
    fireEvent.change(name, { target: { value: '湖' } });
    fireEvent.pointerDown(screen.getByTestId('drill-input-layer'), {
      clientX: 15,
      clientY: 15,
      button: 0,
    });
    name.blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId('drill-draft-discard-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('add-property-form')).toBeInTheDocument();
    h.unmount();
  });
});

// 地図の端より外は極と読む（面の輪郭・分断線と同じ）。
describe('DrillToolController — 地図の端の外', () => {
  it('緯度 ±90 度の外を押すと、極の頂点になる', () => {
    const h = mountDrill();
    let drawn: readonly DrawPrimitive[] = [];
    h.drawSink.drawDrill = (prims) => { drawn = prims; };
    activateDrill(h.store);
    clickInput(5, 5); // 対象を選ぶ（頂点は置かない）
    clickInput(5, 120);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('1');
    clickInput(5, -95);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('2');
    expect(screen.queryByTestId('drill-message')).toBeNull();
    expect(drawn.flatMap((p) => (p.kind === 'point' ? [p.at.lat] : []))).toEqual([90, -90]);
    h.unmount();
  });
});

describe('グリッドに吸着しているときの仮の線（B665）', () => {
  it('吸着した後の位置へ引く。そこに点を置いた形と同じになる', () => {
    const h = mountDrill();
    let drawn: readonly DrawPrimitive[] = [];
    h.drawSink.drawDrill = (prims) => { drawn = prims; };
    act(() => h.store.getState().updateProjectSetting('gridSpacingDeg', 1));
    activateDrill(h.store);
    clickInput(5, 5);
    fireEvent.click(screen.getByTestId('option-snap-button'));
    fireEvent.click(screen.getByTestId('add-grid-snap'));
    clickInput(1, 1);
    clickInput(3, 1);
    fireEvent.pointerMove(screen.getByTestId('drill-input-layer'), { clientX: 2.6, clientY: 3.4 });
    expect(drawn.flatMap((p) => (p.kind === 'point' ? [p.at] : []))).toContainEqual({ lon: 3, lat: 3 });
    expect(drawn.flatMap((p) => (p.kind === 'line' ? [p.points] : []))).toContainEqual([{ lon: 3, lat: 1 }, { lon: 3, lat: 3 }]);
    h.unmount();
  });
});

describe('B1301: 選択した対象がクリック時に末端面でなくなったとき', () => {
  it.each(['missing', 'aggregate'] as const)('%s: 下書きを破棄し理由を帯に残す', (gone) => {
    let changed = false;
    const h = mountDrill(committed, targetLeaf(), undefined, (feature) => !changed
      ? feature
      : gone === 'missing' ? undefined : createAggregateFeature(feature.id, feature.attributes, feature.color));
    activateDrill(h.store);
    clickInput(5, 5);
    clickInput(2, 2);
    expect(screen.getByTestId('drill-vertex-count')).toHaveTextContent('1');
    expect(h.optionBar.get().nextStep).not.toBe(DRILL_STRINGS.targetGone);
    // 監視の通知より先に次のクリックが届いた場合の live lookup。
    changed = true;
    clickInput(6, 4);
    expect(screen.getByTestId('drill-vertex-count')).toHaveTextContent('0');
    expect(h.optionBar.get().target.name).toBeNull();
    expect(h.startProcess).not.toHaveBeenCalled();
    expect(h.optionBar.get().nextStep).toBe(DRILL_STRINGS.targetGone);
    expect(h.optionBar.get().nextStepIsRefusal).toBe(true);
    changed = false;
    clickInput(5, 5);
    expect(h.optionBar.get().target.name).not.toBeNull();
    expect(h.optionBar.get().nextStep).not.toBe(DRILL_STRINGS.targetGone);
  });
});
