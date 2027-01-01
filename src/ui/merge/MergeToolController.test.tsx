// 結合の道具・束ね・確定の結線が切れると地物の数が減らない（UIから最後まで通す）。
// Mounts the real MergeToolController with the real createLiveMergeBinding;
// screenToWorld and featureAtPoint are faked for determinism.

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createLeafFeature, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, type Vertex } from '../../domain/vertex';
import { timePointYear } from '../../domain/time/time-point';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';

import { createSessionStore, TIME_CHANGE_SOURCE, type SessionStore } from '../state/store';
import { EDIT_MODE } from '../state/session';
import { OptionBar } from '../shell/OptionBar';
import { OptionBarStore } from '../shell/option-bar';
import { TOOL_ID } from '../shell/tools';
import { AppShellForTest } from '../shell/fixtures-app-shell';
import { CommandRegistry, COMMAND_ID } from '../shell/commands';
import { createLiveMergeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { featureShapesAt } from '../discovery/marked-shapes';
import { project as projectOf } from '../fixtures-project';
import { createSharedIdMint } from '../tool-bootstraps';
import { PROCESS_STATUS, REJECTION_KIND, type ProcessResult } from '../../domain/consistency/index';

import type { DrawPrimitive } from '../../render/map-renderer';
import { DEFAULT_MERGE_TARGET_STYLE } from '../../render/reaffiliation-batch';

import {
  MergeToolController,
  type MergeDrawSink,
} from './MergeToolController';
import type { ScreenToWorld, FeatureAtPoint, ResolveShapes } from '../shell/tool-ports';
import { MERGE_STRINGS } from './strings';
import { MSG_MERGE_NOT_PRESENT, MSG_MERGE_VERTICAL } from '../../domain/merge/messages';
import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createAggregateFeature } from '../../domain/feature';
import { asAnchorId } from '../../domain/ids';
import { createVertexStore } from '../../domain/vertex';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const ANCHOR = timePointYear(1000);

function rectLeaf(
  idRaw: string,
  vPrefix: string,
  ox: number,
  w: number,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [ox, 0],
    [ox + w, 0],
    [ox + w, 2],
    [ox, 2],
  ];
  return leafFromCorners(idRaw, vPrefix, corners);
}

function leafFromCorners(
  idRaw: string,
  vPrefix: string,
  corners: readonly (readonly number[])[],
): { feature: LeafFeature; vertices: Vertex[] } {
  const vertices = corners.map((c, i) =>
    createVertex(asVertexId(`${vPrefix}-${i}`), { lon: c[0]!, lat: c[1]! }),
  );
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(idRaw),
    createBasicAttributes(idRaw, 1000, 1000),
    color,
    createShape([ring]),
  );
  return { feature, vertices };
}

function twoAdjacentLeaves(): DomainRoot {
  const a = rectLeaf('leaf-a', 'va', 0, 2); // [0,2]×[0,2]
  const b = rectLeaf('leaf-b', 'vb', 2, 2); // [2,4]×[0,2] — adjacent on x=2
  let project = applyAddProposal(projectOf([]), {
    featureId: a.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: a.feature, vertices: a.vertices, sharedCandidateIds: new Map() },
  });
  project = applyAddProposal(project, {
    featureId: b.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: b.feature, vertices: b.vertices, sharedCandidateIds: new Map() },
  });
  return project;
}

/** 横長の 2 面（[-170,0] と [0,170]、緯度は [0,2]）。途中の頂点があるので 1 辺は 90 度以下だが、
 * 論理和は一直線上の頂点を落として上下の辺を 340 度にするため、結合で挿し直す必要がある。 */
function twoWideLeaves(): DomainRoot {
  const a = leafFromCorners('leaf-a', 'va', [
    [-170, 0],
    [-90, 0],
    [0, 0],
    [0, 2],
    [-90, 2],
    [-170, 2],
  ]);
  const b = leafFromCorners('leaf-b', 'vb', [
    [0, 0],
    [90, 0],
    [170, 0],
    [170, 2],
    [90, 2],
    [0, 2],
  ]);
  let project = applyAddProposal(projectOf([]), {
    featureId: a.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: a.feature, vertices: a.vertices, sharedCandidateIds: new Map() },
  });
  project = applyAddProposal(project, {
    featureId: b.feature.id,
    anchorTime: ANCHOR,
    snapshot: { feature: b.feature, vertices: b.vertices, sharedCandidateIds: new Map() },
  });
  return project;
}

const screenToWorld: ScreenToWorld = (clientX, clientY) => ({ lon: clientX, lat: clientY });

interface Harness {
  readonly store: StoreApi<SessionStore<DomainRoot>>;
  /** 最後に描画先へ渡された強調表示。 */
  readonly lastHighlight: () => readonly DrawPrimitive[];
  /** オプションバー（設計書 §C.4）。対象欄への押し込みを見るために持たせる。 */
  readonly optionBar: OptionBarStore;
  readonly unmount: () => void;
}

const adjacentFeatureAtPoint: FeatureAtPoint = (p) => {
  if (p.lat < 0 || p.lat > 2) return null;
  if (p.lon >= 0 && p.lon <= 2) return asFeatureId('leaf-a');
  if (p.lon > 2 && p.lon <= 4) return asFeatureId('leaf-b');
  return null;
};

const wideFeatureAtPoint: FeatureAtPoint = (p) => {
  if (p.lat < 0 || p.lat > 2) return null;
  if (p.lon >= -170 && p.lon < 0) return asFeatureId('leaf-a');
  if (p.lon >= 0 && p.lon <= 170) return asFeatureId('leaf-b');
  return null;
};

function mountMerge(
  project: DomainRoot = twoAdjacentLeaves(),
  featureAtPoint: FeatureAtPoint = adjacentFeatureAtPoint,
  refuseProcess?: () => boolean,
): Harness {
  const store = createSessionStore<DomainRoot>({
    initialDomain: project,
    initial: { mode: EDIT_MODE.Edit, activeTool: null },
  });
  // 錨の年（1000 年）に合わせる。確定に使う時刻は store.currentTime である。
  act(() => {
    store.getState().setCurrentTime(ANCHOR, TIME_CHANGE_SOURCE.NumericJump);
  });

  // createSharedIdMint で作る id が、読み込んだ id と衝突しないようにする。
  const mint = createSharedIdMint(() => store.getState().domain);
  const ids = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };

  const live = createLiveMergeBinding({
    getRoot: () => store.getState().domain,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  });

  const resolveFeatures = () => featuresAt(store.getState().domain, store.getState().currentTime);
  const resolveStore = () => verticesAt(store.getState().domain, store.getState().currentTime);

  // 当たり判定は最上位の面だけを返す代役で、本番の選び方は別の検査で見る。
  // 並びが違う組は独自の当たり判定を渡す。

  const resolveShapes: ResolveShapes = (id) =>
    featureShapesAt(store.getState().domain, store.getState().currentTime, id);

  let highlight: readonly DrawPrimitive[] = [];
  const drawSink: MergeDrawSink = {
    drawHighlight(primitives): void {
      highlight = primitives;
    },
  };

  // 確定した結果は applyCommandResult でストアへ戻す。
  const onCommitted = (result: ProcessResult<DomainRoot>): void => {
    if (result.status !== PROCESS_STATUS.Committed) return;
    const outcome = result.command.execute(store.getState().domain);
    act(() => {
      store.getState().applyCommandResult(outcome.state, outcome.result);
    });
  };

  // オプションバーは外から渡す。この道具は対象欄だけを追加する（設計書 §C.4）。
  const optionBar = new OptionBarStore();

  // 確定ボタンはオプションバーの確定欄に出るので、帯も一緒に載せる。
  const utils = render(
    <>
      <OptionBar store={optionBar} />
      <MergeToolController<DomainRoot>
        neighbourBorders={() => () => true}
        store={store}
        describeAbsent={(_d, _t, id) => (id === asFeatureId('gone') ? { name: '消えた面' } : null)}
        startProcess={(proposal) => refuseProcess?.() === true
          ? { status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: 'U13の断り' }
          : live.startProcess(proposal)}
        ids={ids}
        resolveFeatures={resolveFeatures}
        resolveStore={resolveStore}
        anchorTime={() => store.getState().currentTime}
        screenToWorld={screenToWorld}
        featureAtPoint={featureAtPoint}
        resolveShapes={resolveShapes}
        drawSink={drawSink}
        optionBar={optionBar}
        onCommitted={onCommitted}
      />
    </>,
  );

  return { store, lastHighlight: () => highlight, optionBar, unmount: utils.unmount };
}

function activateMerge(store: StoreApi<SessionStore<DomainRoot>>): void {
  act(() => {
    store.getState().setMode(EDIT_MODE.Edit);
    store.getState().setActiveTool(TOOL_ID.EditMerge);
  });
}

function clickInput(lon: number, lat: number): void {
  const layer = screen.getByTestId('merge-input-layer');
  fireEvent.pointerDown(layer, { clientX: lon, clientY: lat, button: 0 });
}

function effectiveCount(store: StoreApi<SessionStore<DomainRoot>>): number {
  return featuresAt(store.getState().domain, store.getState().currentTime).length;
}

describe('MergeToolController — 結合 actually merges (bughunt3 merge-no-reduction 回帰防止)', () => {
  it('arming the tool shows the select guide and the disabled confirm button', () => {
    const h = mountMerge();
    activateMerge(h.store);
    expect(screen.getByTestId('merge-guide').textContent).toContain('2 つ以上');
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
  });

  it('clicking two adjacent faces then 結合を確定 → options dialog → 結合を実行 folds them into ONE (count 2→1)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    expect(effectiveCount(h.store)).toBe(2);

    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
    expect(screen.getByTestId('merge-confirm')).not.toBeDisabled();

    // 確定では直接結合せず、選択肢のダイアログが開く。
    fireEvent.click(screen.getByTestId('merge-confirm'));
    expect(screen.getByTestId('merge-options-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(effectiveCount(h.store)).toBe(1);
  });

  it('clicking the same face twice toggles it OUT (no merge possible with <2)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1); // add leaf-a
    clickInput(1, 1); // remove leaf-a
    expect(screen.getByTestId('merge-target-count').textContent).toBe('0');
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
  });

  it('toggled targets render a tool-specific highlight; clearing empties it (HB3-15(c))', () => {
    const h = mountMerge();
    activateMerge(h.store);
    expect(h.lastHighlight()).toEqual([]);

    // 選んだ対象ごとに、結合ツールの色の強調表示が出る。
    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    const shapes = h.lastHighlight().filter((p) => p.kind === 'shape');
    expect(shapes).toHaveLength(2);
    for (const s of shapes) {
      expect(s.kind).toBe('shape');
      if (s.kind === 'shape') expect(s.fill).toBe(DEFAULT_MERGE_TARGET_STYLE.fill);
    }

    clickInput(1, 1); // remove leaf-a
    expect(h.lastHighlight().filter((p) => p.kind === 'shape')).toHaveLength(1);
  });

  it('leaving the merge tool discards the transient target set (教訓 5.2 全経路で破棄)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');
    act(() => {
      h.store.getState().setActiveTool(TOOL_ID.EditSelect);
    });
    expect(screen.queryByTestId('merge-tool')).not.toBeInTheDocument();
    act(() => {
      h.store.getState().setActiveTool(TOOL_ID.EditMerge);
    });
    expect(screen.getByTestId('merge-target-count').textContent).toBe('0');
  });
});

// 存在は錨で決まる。飾りの開始年・終了年（ここでは 1000 年／1000 年）で確定を止めず、
// 止めるときは理由を案内に出す。錨が 1000 年から続く面は 1200 年でも結べる。

/** 1000 年に始まる 2 面のうち、leaf-b だけ 1100 年で終わる（錨の終わり）。 */
function twoLeavesOneEnding(): DomainRoot {
  const a = rectLeaf('leaf-a', 'va', 0, 2);
  const b = rectLeaf('leaf-b', 'vb', 2, 2);
  const historyOf = (
    id: string,
    feature: LeafFeature,
    vertices: Vertex[],
    end: ReturnType<typeof timePointYear> | null,
  ) => ({
    featureId: feature.id,
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${id}`), { features: [feature], vertices: createVertexStore(vertices) }),
          ANCHOR,
          end,
        ),
      ],
    },
  });
  return projectOf([
    historyOf('a', a.feature, a.vertices, null),
    historyOf('b', b.feature, b.vertices, timePointYear(1100)),
  ]);
}

/** 集約地物 agg と下位 leaf-a。aggregateFeatureAtPoint と組で使う。 */
function aggregateWithChild(): DomainRoot {
  const a = rectLeaf('leaf-a', 'va', 0, 2);
  const child: LeafFeature = { ...a.feature, parentId: asFeatureId('agg') };
  const agg = createAggregateFeature(asFeatureId('agg'), createBasicAttributes('agg', 1000, 1000), color);
  return projectOf([
    {
      featureId: agg.id,
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-agg'), {
              features: [agg, child],
              vertices: createVertexStore(a.vertices),
            }),
            ANCHOR,
          ),
        ],
      },
    },
  ]);
}

const aggregateFeatureAtPoint: FeatureAtPoint = (p) => {
  if (p.lat < 0 || p.lat > 2) return null;
  if (p.lon >= 0 && p.lon <= 2) return asFeatureId('leaf-a');
  if (p.lon > 2 && p.lon <= 4) return asFeatureId('agg');
  return null;
};

function moveTimeTo(h: Harness, year: number): void {
  act(() => {
    h.store.getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump);
  });
}

function nextStepText(): string {
  return screen.getByTestId('option-bar-next-step').textContent ?? '';
}

describe('MergeToolController — 存在の正本は錨で、飾りの年では確定を止めない (B135)', () => {
  it('飾りの年が 1000 / 1000 の 2 面を 1200 年で結べる（切った年より後の年で片を結ぶ形）', () => {
    const h = mountMerge();
    activateMerge(h.store);
    moveTimeTo(h, 1200);
    expect(effectiveCount(h.store)).toBe(2); // 錨は 1000 年から続くので 1200 年にも居る。

    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
    expect(screen.getByTestId('merge-confirm')).not.toBeDisabled();
    expect(screen.queryByTestId('merge-message')).not.toBeInTheDocument();
    expect(nextStepText()).toBe(MERGE_STRINGS.guideReady);

    fireEvent.click(screen.getByTestId('merge-confirm'));
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(effectiveCount(h.store)).toBe(1);
  });

  it('選んだあとで時間を動かして対象の 1 つが終わっていたら、確定が押せず、その理由が案内に出る', () => {
    const h = mountMerge(twoLeavesOneEnding());
    activateMerge(h.store);
    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b（1100 年で終わる）
    expect(screen.getByTestId('merge-confirm')).not.toBeDisabled();

    moveTimeTo(h, 1200); // leaf-b はもう居ない。
    expect(effectiveCount(h.store)).toBe(1);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
    expect(screen.getByTestId('merge-message').textContent).toBe(MSG_MERGE_NOT_PRESENT);
    expect(nextStepText()).toBe(MSG_MERGE_NOT_PRESENT);

    moveTimeTo(h, 1050);
    expect(screen.getByTestId('merge-confirm')).not.toBeDisabled();
    expect(screen.queryByTestId('merge-message')).not.toBeInTheDocument();
  });

  it('上位と下位を一緒に選んだら、確定が押せず、その理由が案内に出る', () => {
    const h = mountMerge(aggregateWithChild(), aggregateFeatureAtPoint);
    activateMerge(h.store);
    clickInput(1, 1); // leaf-a（下位）
    clickInput(3, 1); // agg（上位）
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
    expect(screen.getByTestId('merge-message').textContent).toBe(MSG_MERGE_VERTICAL);
    expect(nextStepText()).toBe(MSG_MERGE_VERTICAL);

    clickInput(3, 1);
    expect(screen.queryByTestId('merge-message')).not.toBeInTheDocument();
    expect(nextStepText()).toBe(MERGE_STRINGS.guideSelect);
  });
});

// セッションだけ畳んで activeTool を EditMerge のまま残すと、同じボタンの次の押下が
// 解除に使われて構え直せないため、キャンセルではツール選択も解除する。
describe('MergeToolController — キャンセルはツール選択も解除して再アームできる (W3-AB)', () => {
  // 道具を降りるのは［キャンセル］だけである。Escape は 1 回で 1 段戻る階段で、
  // 道具を降りるのは大域の階段のいちばん下である（設計書 §D.4）。
  it('キャンセル（［キャンセル］）で activeTool が null になり、同じツールの再選択で復活する', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');

    act(() => {
      fireEvent.click(screen.getByTestId('merge-cancel'));
    });
    expect(screen.queryByTestId('merge-tool')).not.toBeInTheDocument();
    expect(h.store.getState().activeTool).toBeNull();

    act(() => h.store.getState().setActiveTool(TOOL_ID.EditMerge));
    expect(screen.getByTestId('merge-tool')).toBeInTheDocument();
    expect(screen.getByTestId('merge-target-count').textContent).toBe('0');
  });

  it('キャンセルボタンも同じ経路 (単一の解除経路)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    fireEvent.click(screen.getByTestId('merge-cancel'));
    expect(h.store.getState().activeTool).toBeNull();
    expect(screen.queryByTestId('merge-tool')).not.toBeInTheDocument();
  });

  it('B1321: U13からの断りでも選択を戻し、再確定できる', () => {
    let refuse = true;
    const h = mountMerge(undefined, undefined, () => refuse);
    activateMerge(h.store);
    clickInput(1, 1);
    clickInput(3, 1);
    fireEvent.click(screen.getByTestId('merge-confirm'));
    fireEvent.click(screen.getByTestId('merge-property-new'));
    fireEvent.change(screen.getByTestId('merge-property-new-name'), { target: { value: '新しい面' } });
    const before = h.store.getState().domain;
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(h.store.getState().domain).toBe(before);
    expect(screen.getByTestId('merge-message')).toHaveTextContent('U13の断り');
    expect(screen.queryByTestId('merge-options-dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('merge-confirm'));
    expect(screen.getByTestId('merge-property-new-name')).toHaveValue('新しい面');
    refuse = false;
    fireEvent.click(screen.getByTestId('merge-options-confirm'));
    expect(effectiveCount(h.store)).toBe(1);
    expect(h.store.getState().domain).not.toBe(before);
    expect(screen.queryByTestId('merge-options-dialog')).not.toBeInTheDocument();
  });
  it('FR-52 ダイアログの取消 (cancelChoose) はツールを解除しない (対象選択へ戻るだけ)', () => {
    // cancelChoose は「セッションを畳む」ではなく「選択へ戻る」なので cancel とは別経路。
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    clickInput(3, 1);
    fireEvent.click(screen.getByTestId('merge-confirm'));
    expect(screen.getByTestId('merge-options-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('merge-options-cancel'));
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditMerge);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');
  });
});

// MergeOptionsDialog が開いている間は onDrawingChange(true) で大域の近道を止める。
// 止めないと Ctrl+Z の EditUndo がダイアログを通り抜けて、確定済みの操作を取り消す。
describe('MergeToolController bughunt-review: Ctrl+Z does NOT leak through the merge flow', () => {
  function mountWithGlobalUndo(): {
    store: StoreApi<SessionStore<DomainRoot>>;
    globalUndo: ReturnType<typeof vi.fn>;
  } {
    const store = createSessionStore<DomainRoot>({
      initialDomain: twoAdjacentLeaves(),
      initial: { mode: EDIT_MODE.Edit, activeTool: null },
    });
    act(() => {
      store.getState().setCurrentTime(ANCHOR, TIME_CHANGE_SOURCE.NumericJump);
    });

    const registry = new CommandRegistry();
    const globalUndo = vi.fn();
    registry.register(COMMAND_ID.EditUndo, { run: globalUndo });

    const mint = createSharedIdMint(() => store.getState().domain);
    const ids = {
      nextFeatureId: () => asFeatureId(mint('f')),
      nextVertexId: () => asVertexId(mint('v')),
      nextRingId: () => asRingId(mint('r')),
    };
    const live = createLiveMergeBinding({
      getRoot: () => store.getState().domain,
      nextVertexId: ids.nextVertexId,
      nextRingId: ids.nextRingId,
    });
    const resolveFeatures = () =>
      featuresAt(store.getState().domain, store.getState().currentTime);
    const resolveStore = () =>
      verticesAt(store.getState().domain, store.getState().currentTime);
    const featureAtPoint: FeatureAtPoint = (p) => {
      if (p.lat < 0 || p.lat > 2) return null;
      if (p.lon >= 0 && p.lon <= 2) return asFeatureId('leaf-a');
      if (p.lon > 2 && p.lon <= 4) return asFeatureId('leaf-b');
      return null;
    };

    // 結合中かどうかを suspended としてシェルへ渡し、確定欄のある帯も載せる。
    // 確定ボタンはオプションバーの確定欄に出るためである。
    const optionBar = new OptionBarStore();
    function Host(): JSX.Element {
      const [mergeDrawing, setMergeDrawing] = useState(false);
      return (
        <AppShellForTest
          store={store}
          registry={registry}
          suspended={mergeDrawing}
          optionBar={<OptionBar store={optionBar} />}
          overlay={
            <MergeToolController<DomainRoot>
              onCommitted={() => {}}
              neighbourBorders={() => () => true}
              store={store}
              optionBar={optionBar}
              startProcess={live.startProcess}
              ids={ids}
              resolveFeatures={resolveFeatures}
              resolveStore={resolveStore}
              anchorTime={() => store.getState().currentTime}
              screenToWorld={screenToWorld}
              featureAtPoint={featureAtPoint}
              onDrawingChange={setMergeDrawing}
            />
          }
        />
      );
    }
    render(<Host />);
    return { store, globalUndo };
  }

  it('the global EditUndo never fires while the MergeOptionsDialog is open', () => {
    const { store, globalUndo } = mountWithGlobalUndo();
    activateMerge(store);

    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    act(() => {
      fireEvent.click(screen.getByTestId('merge-confirm'));
    });
    expect(screen.getByTestId('merge-options-dialog')).toBeInTheDocument();

    act(() => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }));
    expect(globalUndo).not.toHaveBeenCalled();
  });

  it('the global EditUndo re-arms once the merge session ends (back to Idle)', () => {
    const { store, globalUndo } = mountWithGlobalUndo();
    activateMerge(store);
    clickInput(1, 1); // a session is now active (Selecting) → suspended
    act(() => store.getState().setActiveTool(TOOL_ID.EditSelect));
    act(() => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }));
    expect(globalUndo).toHaveBeenCalledTimes(1);
  });
});

// この道具自身の Escape 受け口も、大域の振り分けと同じフォーカス判定を使う。
// 文字入力にフォーカスがあるときの Escape は文字編集に譲り、結合を取りやめない。
describe('MergeToolController — バグハント第11波 (#6): focus guard on the Escape listener', () => {
  function focusedInput(type = 'text'): HTMLInputElement {
    const input = document.createElement('input');
    input.type = type;
    document.body.appendChild(input);
    input.focus();
    return input;
  }

  it('Escape with a text input focused does NOT cancel the merge and does NOT preventDefault', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1); // one target → Selecting
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');
    const input = focusedInput('text');
    const ev = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
      bubbles: true,
    });
    act(() => {
      input.dispatchEvent(ev);
    });
    expect(screen.getByTestId('merge-tool')).toBeInTheDocument();
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');
    expect(ev.defaultPrevented).toBe(false);
    input.remove();
  });

  // Escape は道具を終了せず、**対象を全部外す** ―― 結合ツールは対象の
  // 集合そのものが下書きなので、戻る段階は 1 段しか無い（設計書 §D.4）。
  it('Escape from a NON-editable focus still clears the merge targets (no regression)', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(screen.getByTestId('merge-target-count').textContent).toBe('1');
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    act(() => fireEvent.keyDown(button, { key: 'Escape' }));
    expect(screen.getByTestId('merge-tool')).toBeInTheDocument();
    expect(screen.getByTestId('merge-target-count').textContent).toBe('0');
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditMerge);
    button.remove();
  });

  // 1 段目を降りたあとの Escape は、**道具が何もせず大域の階段へ譲る**。
  it('対象が 0 件の Escape は preventDefault せず、大域の階段へ譲る', () => {
    const h = mountMerge();
    activateMerge(h.store);
    const ev = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditMerge);
  });
});

describe('MergeToolController — 和が消した頂点を挿し直し、横長の面どうしも結合できる (B265)', () => {
  it('横長の面どうしの結合は断られずに確定し、地物が 1 つになる', () => {
    const h = mountMerge(twoWideLeaves(), wideFeatureAtPoint);
    activateMerge(h.store);
    expect(effectiveCount(h.store)).toBe(2);

    clickInput(-50, 1); // leaf-a
    clickInput(50, 1); // leaf-b
    expect(screen.getByTestId('merge-target-count').textContent).toBe('2');

    fireEvent.click(screen.getByTestId('merge-confirm'));
    fireEvent.click(screen.getByTestId('merge-options-confirm'));

    expect(effectiveCount(h.store)).toBe(1);
    expect(screen.queryByTestId('merge-message')).not.toBeInTheDocument();
    // 結合後の輪に 340 度の辺が残っていないこと。元の 1 辺は 90 度以下なので、
    // 隣り合う頂点（閉じる辺を含む）の経度の差も 90 度以下のはず。
    const { domain, currentTime } = h.store.getState();
    const merged = featuresAt(domain, currentTime)[0]!;
    expect(merged.kind).toBe('leaf');
    if (merged.kind === 'leaf') {
      const vertices = verticesAt(domain, currentTime);
      for (const ring of merged.shape.rings) {
        const lons = ring.vertexIds.map((id) => vertices.byId.get(id)!.coordinate.lon);
        for (let i = 0; i < lons.length; i += 1) {
          const next = lons[(i + 1) % lons.length]!;
          expect(Math.abs(next - lons[i]!)).toBeLessThanOrEqual(90 + 1e-9);
        }
      }
    }
  });
});

// この道具は自前の選択（targetIds）を持ち activeFeature を書かないため、
// ToolOptionBar からは見えない。対象欄へはこの道具が自分で押し込み、
// 2 件以上では件数が読める文にする（設計書 §C.4）。

/** 横に並んだ 3 つの面。件数の文を見るための材料。 */
function threeAdjacentLeaves(): DomainRoot {
  const parts = [
    rectLeaf('leaf-a', 'va', 0, 2),
    rectLeaf('leaf-b', 'vb', 2, 2),
    rectLeaf('leaf-c', 'vc', 4, 2),
  ];
  let project = projectOf([]);
  for (const part of parts) {
    project = applyAddProposal(project, {
      featureId: part.feature.id,
      anchorTime: ANCHOR,
      snapshot: { feature: part.feature, vertices: part.vertices, sharedCandidateIds: new Map() },
    });
  }
  return project;
}

const threeFeatureAtPoint: FeatureAtPoint = (p) => {
  if (p.lat < 0 || p.lat > 2) return null;
  if (p.lon >= 0 && p.lon <= 2) return asFeatureId('leaf-a');
  if (p.lon > 2 && p.lon <= 4) return asFeatureId('leaf-b');
  if (p.lon > 4 && p.lon <= 6) return asFeatureId('leaf-c');
  return null;
};

describe('MergeToolController — オプションバーの対象欄（設計書 §C.4）', () => {
  it('何も掴む前でも、選んだままの地物がその年に存在しなければ「存在しません」と言う（B158）', () => {
    const h = mountMerge();
    activateMerge(h.store);
    act(() => h.store.getState().setActiveFeature(asFeatureId('gone')));
    expect(h.optionBar.get().target.name).toBe('消えた面（この年には存在しません）');
  });

  it('1 件だけ選んだときは、その地物の名前と種類だけが出る', () => {
    const h = mountMerge();
    activateMerge(h.store);
    expect(h.optionBar.get().target.name).toBeNull();

    clickInput(1, 1); // leaf-a
    // 段階表示は「手順 1/2」（設計書 §C.4）。「2 件中 1 件」と
    // 誤読されないよう「手順」の 2 文字を含む。
    expect(h.optionBar.get().target).toEqual({
      stage: MERGE_STRINGS.stage(1),
      name: 'leaf-a（末端地物）',
    });
  });

  it('2 件以上選ぶと、何件選んだかが分かる文になる', () => {
    const h = mountMerge(threeAdjacentLeaves(), threeFeatureAtPoint);
    activateMerge(h.store);

    clickInput(1, 1); // leaf-a
    clickInput(3, 1); // leaf-b
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物） ほか 1 件');

    clickInput(5, 1); // leaf-c
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物） ほか 2 件');

    clickInput(5, 1); // leaf-c を外す
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物） ほか 1 件');
  });

  it('「選択を外す」で対象欄が空へ戻る', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    clickInput(3, 1);
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物） ほか 1 件');

    fireEvent.click(screen.getByTestId('merge-clear'));
    expect(h.optionBar.get().target.name).toBeNull();
  });

  it('道具を降りると対象欄が空へ戻る', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物）');

    act(() => {
      h.store.getState().setActiveTool(null);
    });
    expect(h.optionBar.get().target.name).toBeNull();
  });

  it('Escape で対象を外しても対象欄が空へ戻る（道具は持ったまま）', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物）');

    act(() => fireEvent.keyDown(window, { key: 'Escape' }));
    expect(h.optionBar.get().target.name).toBeNull();
    // 帯はまだこの道具のものなので、段階表示は残る（「手順 1/2」へ戻る）。
    expect(h.optionBar.get().target.stage).toBe(MERGE_STRINGS.stage(1));
  });

  it('部品ごと外れても対象欄が空へ戻る（教訓 5.2 全経路で破棄）', () => {
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(h.optionBar.get().target.name).toBe('leaf-a（末端地物）');

    h.unmount();
    expect(h.optionBar.get().target.name).toBeNull();
  });

  it('帯を奪わない（`claim` しない）― 持ち主は ToolOptionBar のまま', () => {
    // claim すると ToolOptionBar が入れたツール名まで消えるため、帯は奪わない。
    const h = mountMerge();
    activateMerge(h.store);
    clickInput(1, 1);
    expect(h.optionBar.hasOwner()).toBe(false);
  });
});
