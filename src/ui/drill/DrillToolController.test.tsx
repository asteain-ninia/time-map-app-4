// U27 — CROSS-LAYER INTEGRATION test (FR-45 穴あけによる新地物生成).
//
// The domain core (checkDrillable / drillRegion / assembleDrillProposal / toEditProposal)
// is covered in isolation under src/domain/drill. THIS test is the layer-crossing
// verification the lens flags as missing: it mounts the REAL DrillToolController over
// ONE session store and drives the whole flow through the actual UI —
//   - FR-45: tool select → target末端 click (LEAF gate + selection promotion) → region
//     vertex clicks → 穴あけを確定 → 新地物プロパティ入力 (U23 AddPropertyForm re-use) →
//     save runs drillRegion, adapts the proposal to EditProposal<DrillEditProposal>, and
//     drives the injected U13 process (the COMPLETE trigger is wired and fires — 教訓 5.7);
//     the snapshot carries BOTH the holed original AND the new feature (2 地物 1 undo);
//   - a DrillRejected surfaces the domain's Japanese message and does NOT confirm (教訓 5.22);
//   - the transient draft is discarded on every exit path (Escape / tool switch) and the
//     region overlay is pushed to the sink + cleared on discard (教訓 5.2).
// The commit through the REAL createLiveDrillBinding is covered by drill-binding.test.tsx.
//
// Runs in jsdom: the renderer transform + draw sink are faked; the WIRING under test is
// the production component graph.

/// <reference types="@testing-library/jest-dom" />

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

// --- Fixtures ---------------------------------------------------------------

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

/** A U13 outcome that REJECTS the drill (増分 5 の手直し B3 の断りの経路)。 */
const rejectedResult: ProcessResult<S> = {
  status: PROCESS_STATUS.Rejected,
  kind: 'time-violation',
  message: 'この穴あけは受け付けられません。',
};

/** A U13 outcome that pauses the session for the U35 conflict flow (FR-62). */
const conflictsPending: ProcessResult<S> = {
  status: PROCESS_STATUS.ConflictsPending,
  conflicts: [],
  trialState: NEXT_STATE,
};

const ATTRS = createBasicAttributes('target', 0, 100);
const COLOR = createColorInfo(true, '#fff', '#0f0', '#000');

const TARGET_ID = asFeatureId('leaf');
const GONE_ID = asFeatureId('gone');

/** Build a single-territory leaf on TARGET_ID from an explicit coordinate ring. */
function leafFrom(
  outer: readonly ReturnType<typeof createCoordinate>[],
): { feature: LeafFeature; store: VertexStore } {
  const outerVids = outer.map((_, i) => asVertexId(`ov-${i}`));
  const vertices = outer.map((c, i) => createVertex(outerVids[i]!, c));
  const territory = createTerritoryRing(asRingId('tr-0'), outerVids);
  const feature = createLeafFeature(TARGET_ID, ATTRS, COLOR, createShape([territory]));
  return { feature, store: createVertexStore(vertices) };
}

/** A solid [0,20]² territory leaf + its store (no hole, so an inside region drills). */
function targetLeaf(): { feature: LeafFeature; store: VertexStore } {
  return leafFrom([
    createCoordinate(0, 0),
    createCoordinate(20, 0),
    createCoordinate(20, 20),
    createCoordinate(0, 20),
  ]);
}

/**
 * 経度 −170°〜170° に広がる横長の面 (緯度は [0,20])。途中に頂点があるので 1 辺はどれも 90
 * 度以下で、この面自体は保存できる。だが穴をあけると、集合演算が一直線上に並ぶ途中の頂点を
 * 削除するため、穴と無関係な外周が「1 本で 340 度」になってしまう (N-51)。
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

// Identity screen→world so a click at (clientX, clientY) lands at world (x, y).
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
  /** 帯（オプションバー）―― 確定欄・次の一手・対象欄はここに出る（設計書 §C.4）。 */
  readonly optionBar: OptionBarStore;
  /** 右パネルへの橋 ―― 新地物の素性入力はここを通って「新規の姿」になる。 */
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
  // Clicking anywhere inside [0,20]² resolves the target; outside → miss.
  const featureAtPoint: FeatureAtPoint = (p) =>
    p.lon >= 0 && p.lon <= 20 && p.lat >= 0 && p.lat <= 20 ? TARGET_ID : null;

  // **増分 5d: 確定の列はオプションバーの確定欄に出る**ので、帯も一緒に載せる
  // （検査の都合ではなく、実物がそうなっている）。
  const optionBar = new OptionBarStore();
  // **司令塔の決定 (5): 新地物の素性入力は右パネルの「新規の姿」で受ける**（設計書
  // §B.5 の台帳 #9 / §C.2 の 27）。地図の中央の板（`drill-props` の中身）は消したので、
  // **`AddDraftForm` を一緒に載せないと `add-property-form` が DOM に現れない** ――
  // これは検査の都合ではなく、**実物がそうなっている**（合成ルート `App.tsx` は
  // `addDraftStore` を 1 つ持ち、道具と右パネルの両方へ渡している）。渡さない形で
  // 検査すると「素性を入れる局面なのに入力の口が無い」という、実機には存在しない
  // 状態を固定してしまう。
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

/** Select the target (phase 1, no vertex) then draw a valid inside region ([2,2]-[10,2]-[6,10]). */
function selectAndDrawRegion(): void {
  clickInput(5, 5); // phase 1 (N725-2): picks the target末端 face ONLY — no region vertex
  clickInput(2, 2);
  clickInput(10, 2);
  clickInput(6, 10);
}

// --- FR-45: select target末端 → draw region → confirm → props → save drives U13 ------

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
    // 2-phase (ring-edit と同型): the selection click is NOT the first region vertex.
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

  // B594: 面を描くときと同じく、足りない数 → 確定の方法、と段ごとに変わる。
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
    // 確定の前は、置いた形にカーソルへの辺と仮の頂点が足されている。
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBeGreaterThan(placedOnly);
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(screen.getByTestId('drill-props')).toBeInTheDocument();
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBe(placedOnly);
    // 名前を入れている間にポインタが地図を通っても、下見は戻らない。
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
    // Confirm the region → the property form appears (U23 AddPropertyForm re-use).
    fireEvent.click(screen.getByTestId('drill-confirm'));
    expect(screen.getByTestId('drill-props')).toBeInTheDocument();
    expect(screen.getByTestId('add-property-form')).toBeInTheDocument();
    // Save → drillRegion runs and the injected U13 process is called with a proposal
    // carrying BOTH the holed original AND the new feature (2 地物 1 undo unit, FR-94).
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(h.startProcess).toHaveBeenCalledTimes(1);
    const proposal = h.startProcess.mock.calls[0]![0] as EditProposal<DrillEditProposal>;
    expect(proposal.snapshot.originalFeatureId).toBe(TARGET_ID);
    expect(proposal.snapshot.newFeature).toBeDefined();
    expect(proposal.snapshot.newFeature.id).not.toBe(TARGET_ID);
    // holedShape is the original with the region carved out (a hole ring appears).
    expect(proposal.snapshot.holedShape.rings.length).toBeGreaterThan(1);
    // On commit the transient draft is discarded (教訓 5.2) and the tool re-arms fresh
    // for another drill — the chrome stays mounted (like knife/ring-edit) but the
    // region draft is empty and the flow returns to selecting a target.
    expect(screen.getByTestId('drill-tool')).toHaveAttribute('data-flow', 'selecting-target');
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('0');
    h.unmount();
  });
});

// --- 元の頂点の使い回しの判定は、確定の時点で道具から中核へ渡る（B281） ------------------------
//
// 範囲の角を元の地物の外周の角に重ねると、新しくできた地物もその角を引く。後の年の歴史の錨に出てくる頂点は、
// 新しくできた地物に使い回さない（分割の道具と同じ判定。合成ルートが `createVertexReuseCheck` を渡す）。判定が
// 道具の途中で落ちると、単体では常に使い回す既定で通り、画面でだけ後の年の記録が崩れる。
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

// --- 司令塔の決定 (5): 新地物の素性は **右パネルの「新規の姿」**で受ける -------------
//
// 設計書 §B.5 の台帳 #9 / §C.2 の 27。地図の真ん中にダイアログを出すと、いまくり抜いた形の真上に重なり、穴を
// 見ながら名前を入れられない。
//
// jsdom はレイアウトを計算しない（`getBoundingClientRect()` が常に 0）ので「覆っているか」
// は測れない（開発ガイド §5.49）。**代わりに木の位置を見る** ―― 素性欄が道具の覆い
// （`drill-tool`。地図セルの中に inset:0 で敷かれている）の**外**に居ることは、「地図の
// 上に出ていない」の必要条件であり、jsdom で嘘をつかずに測れる形である。覆っていない
// ことそのものは E2E（`e2e/inc5-shell.spec.ts`）が実寸で見る。
describe('DrillToolController — 新地物の素性は右パネルで受ける (司令塔の決定 (5))', () => {
  /** 対象を掴む → くり抜く形を描く → 確定、で素性入力の局面まで進める。 */
  function enterProperties(): void {
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
  }

  it('素性欄は道具の覆いの外に出る（地図の中央に押せる板を作らない）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();

    const form = screen.getByTestId('add-property-form');
    // **わざと壊すなら**: `DrillToolController` の返り値に `<AddPropertyForm>` を戻すと、
    // 素性欄が覆いの中に入ってここが赤くなる。
    expect(screen.getByTestId('drill-tool')).not.toContainElement(form);
    // 上位領域の欄は出さない ―― 新地物の上位領域はドメインが元の末端地物から継ぐ
    //（FR-45）ので、選ばせると「選んだのに反映されない欄」になる。
    // **わざと壊すなら**: 押し込みの `showParent: false` を外すと選択欄が出て赤くなる。
    expect(screen.queryByTestId('add-parent')).not.toBeInTheDocument();
    h.unmount();
  });

  it('覆いに残る `drill-props` は hidden の観測ミラーだけ（T-1 / T-2）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();

    const mirror = screen.getByTestId('drill-props');
    // 役割（「素性入力の局面に居る」の観測）は持ち越すが、**見えてはいけない**。
    expect(mirror).not.toBeVisible();
    expect(screen.getByTestId('drill-tool')).toContainElement(mirror);
    h.unmount();
  });

  it('素性入力中の確定欄は［キャンセル］だけ、［1 つ戻す］も引っ込む', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();

    // 保存は右パネルの［保存］が持つので、帯に［確定］は出さない。
    expect(screen.queryByTestId('drill-confirm')).not.toBeInTheDocument();
    expect(screen.getByTestId('drill-cancel')).toBeInTheDocument();
    // **わざと壊すなら**: `drillExtras` の `drillEntering ? null : …` を外すと
    // ［1 つ戻す］が出て赤くなる ―― 押せると **確定済みのくり抜く形から頂点が黙って
    // 1 つ減り**、戻したはずの頂点を含まない形が保存される。
    expect(screen.queryByTestId('drill-undo')).not.toBeInTheDocument();
    // **わざと壊すなら**: `nextStep` の局面分岐を外すと、どこで入れるのかを言っていない
    // 案内文に戻ってここが赤くなる。
    expect(h.optionBar.get().nextStep).toBe(DRILL_STRINGS.nextStepEnterProperties);
    h.unmount();
  });

  it('［キャンセル］で入力待ちは片付く（次に素性欄を開いた人が前の道具のフォームを見ない）', () => {
    const h = mountDrill();
    activateDrill(h.store);
    enterProperties();
    expect(h.addDraft.get()).not.toBeNull();

    fireEvent.click(screen.getByTestId('drill-cancel'));
    // **わざと壊すなら**: `addDraft` の effect の後片付け（`set(null)`）を外すと、
    // 道具を降りたあとも「新規の姿」が右パネルに居座ってここが赤くなる。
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

// --- 増分 5 の手直し B3: 断り・対象欄・段階表示はオプションバーへ ---------------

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
    // 断られた局面では［確定］を出さず、［キャンセル］だけを確定欄に置く。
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
    // 名前を入れている間は、まだ断られていないので出さない。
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
    // 捨てた名前は、描き直した形の欄へ出てこない。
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

// --- 妥当性検証拒否: a bad region surfaces the domain message and does NOT confirm ----

describe('DrillToolController — rejection surfaces the domain message (教訓 5.22 / 5.26)', () => {
  it('a region off the target末端 is rejected with the domain Japanese文言', () => {
    const h = mountDrill();
    activateDrill(h.store);
    // Phase 1 picks the target; then place three vertices, all OUTSIDE the target ([0,20]²)
    // so the region covers no land → NoLand reject.
    clickInput(5, 5); // phase 1: target selection only
    clickInput(22, 2);
    clickInput(30, 2);
    clickInput(25, 25); // outside the featureAtPoint gate does not matter — draft adds it
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.submit(screen.getByTestId('add-property-form'));
    // startProcess is NOT reached (drillRegion rejected before U13); a message shows.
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
    // 断った理由は、直す手がかりなので残す。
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
    // 集合演算は穴と関係のない外周の途中の頂点を消し、「1 本で 340 度」の辺にする。元の頂点を挿入し
    // 直すので長い辺は残らず、拒否されずに確定へ進む。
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

// --- 新地物プロパティ入力の取りこぼし防止 -------------------------------------

describe('DrillToolController — フォームの入力を落とさない', () => {
  it('種別ラベルを入れると新しい地物に載る', () => {
    // 入力は、追加ツールと同じく、すべてそのまま渡す。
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

// --- 一時状態全経路破棄 (教訓 5.2) --------------------------------------------

describe('DrillToolController — transient state discarded on every exit path', () => {
  // Escape は 1 回で 1 段だけ戻る（設計書 §D.4）。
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
    // The render sink got a final EMPTY batch on discard (overlay cleared).
    expect(h.drawSink.batches[h.drawSink.batches.length - 1]).toBe(0);
    // Re-activating starts a FRESH session (no carried-over target/vertices): the
    // first click is phase-1 target selection again, then a vertex lands as #1.
    activateDrill(h.store);
    clickInput(5, 5);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('0');
    clickInput(2, 2);
    expect(screen.getByTestId('drill-vertex-count').textContent).toBe('1');
    h.unmount();
  });
});

// --- W3-B: キャンセル後の再アーム (ring-edit 8950639 / knife と対称) ---------------
//
// CANCEL = ツールから出る. 対象選択の解除だけでは toolbar の aria-pressed が true のまま
// セッションだけ武装解除された状態が残り、同じボタンをもう一度押すとストアの press-toggle
// (tool → null) が走って「何も起きない」= 別ツールを経由しないと復活できなかった。
// `setActiveTool(null)` に一本化して toolbar の押下状態と session の armed を単一真実源に
// する (教訓 5.2 全経路で破棄 + 単一の真実源)。

describe('DrillToolController — キャンセルはツール選択も解除して再アームできる (W3-B)', () => {
  // ツールを降りるのは［キャンセル］だけで、Escape は 1 段ずつ戻る（設計書 §D.4）。ここは、取りやめたあと同じボタンを
  // もう一度押せば構え直せることを固定する。
  it('キャンセル（［キャンセル］）で activeTool が null になり、同じツールの再選択で復活する', () => {
    const h = mountDrill();
    activateDrill(h.store);
    clickInput(2, 2);
    expect(screen.getByTestId('drill-tool')).toBeInTheDocument();

    act(() => {
      fireEvent.click(screen.getByTestId('drill-cancel'));
    });
    expect(screen.queryByTestId('drill-tool')).not.toBeInTheDocument();
    // The toolbar's aria-pressed mirrors `activeTool`; it must NOT stay pressed.
    expect(h.store.getState().activeTool).toBeNull();

    // Re-selecting the SAME tool re-arms a fresh session (the 実機 repro). The first
    // click is phase-1 target selection (N725-2: no vertex placed).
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

  // W3-AB fix-forward (レビュー LOW): while the U35 conflict modal is open the MODAL owns
  // Escape. The tool-side listener stayed live through ConflictPaused, so an Escape that
  // missed the dialog ran `drill.cancel()` → `setActiveTool(null)` UNDER the open modal and
  // the host's later reArmActiveTool had `activeTool === null` — nothing to restore. Mirrors
  // the knife regression.
  it('ConflictPaused 中の Escape はツールを解除しない (競合モーダルが Esc の持ち主)', () => {
    const h = mountDrill(conflictsPending);
    activateDrill(h.store);
    selectAndDrawRegion();
    fireEvent.click(screen.getByTestId('drill-confirm'));
    fireEvent.submit(screen.getByTestId('add-property-form'));
    expect(screen.getByTestId('drill-conflict-paused')).toBeInTheDocument();

    // Fire from a NON-editable element: the property form is still mounted while paused
    // and its autofocused text input would otherwise trip the focus guard.
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditDrill);
    expect(screen.getByTestId('drill-conflict-paused')).toBeInTheDocument();
    h.unmount();
  });
});

// バグハント第11波 #3/#6 — the drill controller's OWN window keydown listener (Escape /
// Ctrl+Z, live while a session runs) MUST honour the SAME focus guard the global
// dispatcher does (教訓 5.13 single predicate). The timeline year field / sidebar inputs
// are live even while a drill region is drawn; a Ctrl+Z / Escape with a text input focused
// must edit the TEXT natively, NOT undo a region vertex (#3) or cancel the drill (#6). A
// non-editable focus still cancels / undoes as before.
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
    // Escape は階段の 1 段目 ―― 残りの頂点列をまとめて捨てる（道具は降りない。
    // 増分 5 の手直し B1 / 設計書 §D.4.1）。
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
    // **わざと壊すなら**: 橋の条件から `drillEntering` を外すと、幕が消えてここが赤くなる
    // （背後の地図の左クリックが素通りして、地物を選んだり動かしたりできる）。
    const layer = screen.getByTestId('drill-input-layer');
    expect(layer).toHaveAttribute('data-locked', 'true');
    const before = h.store.getState().activeFeature;
    fireEvent.pointerDown(layer, { clientX: 15, clientY: 15, button: 0 });
    expect(h.store.getState().activeFeature).toBe(before);
    expect(h.optionBar.get().nextStep).toBe(DRILL_STRINGS.mapLockedWhileNaming);
    // 素性欄はそのまま使える。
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

// 地図の上の端より外は北極、下の端より外は南極と読む（面の輪郭・分断線と同じ。技術方針 §6.27）。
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
