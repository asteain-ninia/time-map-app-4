// U32: PropertyPanel React operation tests (FR-83 / FR-84 / FR-97 / FR-99,
// 受け入れ基準 1/2/3/5, 教訓 5.10 / 5.12 / 5.13 / 5.15 / 5.24).

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useMemo, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PropertyDraftStatusStore } from './draft-status';
import { useStore } from 'zustand';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createCommandResult } from '../../domain/command/result';
import {
  type AnchorSeries,
  createAnchorEntry,
  setEnd,
} from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { createGeoParams } from '../../domain/geo/geo-params';
import { shapeAreaKm2 } from '../../domain/world-ring/recorded-shape';
import {
  createAggregateFeature,
  createLeafFeature,
  createPointFeature,
  type Feature, type LeafFeature,
} from '../../domain/feature';
import {
  B191_ABSENT_YEAR,
  B191_CHILD,
  B191_PARENT_NAME,
  B191_RETURNED_YEAR,
  b191Root,
} from '../../domain/hierarchy/fixtures-b191';
import {
  asAnchorId,
  asFeatureId,
  asRingId,
  asVertexId,
  type FeatureId,
  type VertexId,
} from '../../domain/ids';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { ownerLookupFromMap } from '../../domain/selection';
import { getCalendar } from '../../domain/time/calendar';
import {
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
  type TimePoint,
} from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

import { REVEAL_SCROLLER_ATTRIBUTE } from '../shell/sidebar-focus';
import { TOOL_ID } from '../shell/tools';
import { EDIT_MODE } from '../state/session';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';

import type {
  AnchorIntervalEditDispatch,
  AnchorIntervalEditIntent,
  AnchorSeriesLookup,
  EditDispatch,
  FeatureLookup,
  PropertyEditIntent,
  PropertySaveStep,
} from './contracts';
import { ANCHOR_INTERVAL_OP } from './contracts';
import { existenceIndexOfSeries } from './fixtures-existence-lookup';
import { existenceIndexOf } from '../../domain/hierarchy/existence';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { createEditProposal } from '../../domain/consistency/types';
import { applyEditProposal } from '../../domain/editing/apply-proposal';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import { featuresAt } from '../live-lookup';
import { resolveGoverningSeries } from '../time/governing-series';
import { PropertyDraftConfirm } from './PropertyDraftConfirm';
import { PropertyPanel as BarePropertyPanel, type PropertyPanelProps } from './PropertyPanel';

/** 捨てる前の確認は素性欄の外（`PropertyDraftConfirm`）が出すので、検査では並べて出す。 */
function PropertyPanel<S>(props: PropertyPanelProps<S>): JSX.Element {
  const [fallback] = useState(() => new PropertyDraftStatusStore());
  const draftStatus = props.draftStatus ?? fallback;
  return (
    <>
      <BarePropertyPanel {...props} draftStatus={draftStatus} />
      <PropertyDraftConfirm draftStatus={draftStatus} />
    </>
  );
}
import { intervalRejectionMessage } from './interval-edit';
import { PROPERTY_STRINGS, PROPERTY_TEXT, formatAreaKm2 } from './messages';
import { STYLE_STRINGS } from './style-section';

const cal = getCalendar('gregorian');
const color = createColorInfo(true, '#111111', '#222222', '#333333');

const fA = asFeatureId('A');
const vA1 = asVertexId('A-v1');
const fB = asFeatureId('B');
const vB1 = asVertexId('B-v1');

function featureA(): LeafFeature {
  return createLeafFeature(
    fA,
    createBasicAttributes('織田領', 1560, 1582),
    color,
    createShape([createTerritoryRing(asRingId('A-r1'), [vA1, asVertexId('A-v2'), asVertexId('A-v3')])]),
  );
}

function featureB(): Feature {
  return createPointFeature(fB, createBasicAttributes('武田領', 1540, 1582), color, vB1);
}

// FR-20 area fixtures: a 面 (leaf) feature `L` whose single territory ring is a
// unit square in world coordinates (0,0)-(1,1)-(1,0)... resolved through a vertex
// lookup.
const fL = asFeatureId('L');
const vL1 = asVertexId('L-v1');
const vL2 = asVertexId('L-v2');
const vL3 = asVertexId('L-v3');
const vL4 = asVertexId('L-v4');

const LEAF_VERTICES: ReadonlyMap<VertexId, WorldCoordinate> = new Map([
  [vL1, createCoordinate(0, 0)],
  [vL2, createCoordinate(1, 0)],
  [vL3, createCoordinate(1, 1)],
  [vL4, createCoordinate(0, 1)],
]);

function resolveLeafVertex(id: VertexId): WorldCoordinate | undefined {
  return LEAF_VERTICES.get(id);
}

function featureL(): LeafFeature {
  const ring = createTerritoryRing(asRingId('L-r1'), [vL1, vL2, vL3, vL4]);
  return createLeafFeature(
    fL,
    createBasicAttributes('尾張国', 1560, 1582),
    color,
    createShape([ring]),
  );
}

function seriesFor(): AnchorSeries {
  const snap = createAnchorSnapshot([], createVertexStore([]));
  return {
    entries: [
      createAnchorEntry(createAnchor(asAnchorId('a1'), snap), timePointYearMonthDay(1560, 1, 1), timePointYearMonthDay(1573, 1, 1)),
      createAnchorEntry(createAnchor(asAnchorId('a2'), snap), timePointYearMonthDay(1573, 1, 1), null),
    ],
  };
}

function makeStore(opts?: { active?: boolean; vertices?: boolean; mode?: 'view' | 'edit' }) {
  return createSessionStore<Record<string, never>>({
    initialDomain: {},
    initial: {
      mode: opts?.mode === 'view' ? EDIT_MODE.View : EDIT_MODE.Edit,
      ...(opts?.active ? { activeFeature: fA } : {}),
      ...(opts?.vertices && opts.mode !== 'view' ? { activeTool: TOOL_ID.EditVertex } : {}),
      ...(opts?.vertices
        ? { vertexSelection: { ownerFeatureId: fA, vertexIds: new Set([vA1]) } }
        : {}),
    },
  });
}

// NOTE: each call returns a FRESH feature/series object (id-equal but
// reference-NEW), mirroring the real domain lookups. This is load-bearing for the
// regression tests below: it proves the panel/form key their reset to the feature
// ID, not the value object, so a re-resolve of the SAME feature does not churn the
// draft / message.
const featureLookup: FeatureLookup = {
  featureAt: (id) =>
    id === fA ? featureA() : id === fB ? featureB() : id === fL ? featureL() : null,
};
const anchorLookup: AnchorSeriesLookup = {
  anchorSeriesOf: (id) => (id === fA || id === fB || id === fL ? seriesFor() : null),
  existenceIndex: () => existenceIndexOfSeries(cal, [seriesFor()]),
};
const ownerLookup = ownerLookupFromMap(
  new Map([
    [vA1, fA],
    [vB1, fB],
  ]),
);

function renderPanel(
  store: ReturnType<typeof makeStore>,
  dispatch: EditDispatch = { dispatchEdit: () => {} },
  onOpenDetail?: (id: FeatureId) => void,
) {
  return render(
    <PropertyPanel
      store={store}
      featureLookup={featureLookup}
      anchorLookup={anchorLookup}
      editDispatch={dispatch}
      calendar={cal}
      ownerLookup={ownerLookup}
      {...(onOpenDetail ? { onOpenDetail } : {})}
    />,
  );
}

describe('PropertyPanel — selection-display (FR-83, 教訓 5.10)', () => {
  it('empty selection shows the empty guidance', () => {
    renderPanel(makeStore());
    expect(screen.getByTestId('property-guidance')).toHaveTextContent(
      PROPERTY_STRINGS.emptySelection,
    );
  });

  it('active feature shows its basic info form', () => {
    renderPanel(makeStore({ active: true }));
    expect(screen.getByTestId('basic-info')).toBeInTheDocument();
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('織田領');
  });

  it('context-single (no active, one owner) shows the feature', () => {
    renderPanel(makeStore({ vertices: true }));
    expect(screen.getByTestId('basic-info')).toBeInTheDocument();
  });
});

describe('PropertyPanel — anchor selection (FR-84, 教訓 5.6 / 5.15)', () => {
  it('selecting an anchor syncs current time to its start via setCurrentTime', () => {
    const store = makeStore({ active: true });
    const setCurrentTime = vi.spyOn(store.getState(), 'setCurrentTime');
    renderPanel(store);
    fireEvent.click(screen.getByTestId('anchor-row-a2'));
    expect(setCurrentTime).toHaveBeenCalledTimes(1);
    const [time, source] = setCurrentTime.mock.calls[0]!;
    expect((time as TimePoint).year).toBe(1573);
    expect(source).toBe(TIME_CHANGE_SOURCE.AnchorSync);
  });

  it('saving after anchor select dispatches an intent with the anchor start as edit time', () => {
    const intents: PropertyEditIntent[] = [];
    const store = makeStore({ active: true });
    renderPanel(store, { dispatchEdit: (i) => intents.push(i) });

    fireEvent.click(screen.getByTestId('anchor-row-a2')); // edit target = a2 (1573)
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '羽柴領' },
    });
    fireEvent.click(screen.getByTestId('save-button'));

    expect(intents).toHaveLength(1);
    expect(intents[0]!.editTime.year).toBe(1573); // 教訓 5.15: context time, not Date.now
    expect(intents[0]!.attributes.name).toBe('羽柴領');
  });

  it('a no-op save (unchanged values) does not dispatch (教訓 5.24)', () => {
    const intents: PropertyEditIntent[] = [];
    const store = makeStore({ active: true });
    renderPanel(store, { dispatchEdit: (i) => intents.push(i) });
    fireEvent.click(screen.getByTestId('anchor-row-a1'));
    fireEvent.click(screen.getByTestId('save-button')); // no field changed
    expect(intents).toHaveLength(0);
  });
});

describe('PropertyPanel — view-only mode (FR-99前段, 教訓 5.13)', () => {
  it('disables every edit input and hides the save button in view mode', () => {
    renderPanel(makeStore({ active: true, mode: 'view' }));
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toBeDisabled();
    expect(screen.getByLabelText(PROPERTY_STRINGS.borderColorLabel)).toBeDisabled();
    // U33 style section is part of the U32 panel; view mode disables it whole.
    expect(screen.getByTestId('style-section').querySelectorAll('select')).toHaveLength(0);
    expect(screen.getByLabelText(STYLE_STRINGS.autoColorLabel)).toBeDisabled();
    expect(screen.getByLabelText(STYLE_STRINGS.fillColorLabel)).toBeDisabled();
    expect(screen.queryByTestId('save-button')).not.toBeInTheDocument();
    expect(screen.getByTestId('view-only-notice')).toBeInTheDocument();
  });

  it('N-03: 「地物を削除」も同じ関門で無効になる（K-6 の抜け道を塞ぐ）', () => {
    // かつてはこのボタンだけが権限チェックを通っていなかった（DeleteFeatureButton に権限の入力が
    // 無く、PropertyPanel が onDeleteFeature を直接渡していた）。値を変更する入力がすべて disabled
    // なのに、最も取り返しのつかない操作だけが有効な状態だった。
    const onDeleteFeature = vi.fn();
    render(
      <PropertyPanel
        store={makeStore({ active: true, mode: 'view' })}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
        onDeleteFeature={onDeleteFeature}
      />,
    );
    // **増分 7 の中身 5**: 削除の入口が 2 本になり、この節は「すべての年から削除」側になった
    // （目立つ位置には「この年で終了する」が立つ）。ラベルは画面と同じ 1 本
    // （`PROPERTY_STRINGS.deleteAllYearsLabel`）から取る（開発ガイド §5.64）。
    const button = within(screen.getByTestId('delete-feature')).getByRole('button', {
      name: PROPERTY_STRINGS.deleteAllYearsLabel,
    });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onDeleteFeature).not.toHaveBeenCalled();
  });

  it('編集モードでは「地物を削除」が押せる（検査が空振りしていない証）', () => {
    const onDeleteFeature = vi.fn();
    render(
      <PropertyPanel
        store={makeStore({ active: true })}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
        onDeleteFeature={onDeleteFeature}
      />,
    );
    expect(
      within(screen.getByTestId('delete-feature')).getByRole('button', {
        name: PROPERTY_STRINGS.deleteAllYearsLabel,
      }),
    ).toBeEnabled();
    // 取り返しのつかない側は **畳んだ節の中**に置く（設計書 §A.3 / §C.6）。
    expect(screen.getByTestId('danger-zone')).toBeInTheDocument();
  });
});

describe('PropertyPanel — decision message persistence (教訓 5.12)', () => {
  it('a save-failure message survives an unrelated click and clears on dismiss', () => {
    const store = makeStore({ active: true });
    // Dispatch throws → save-failure message.
    renderPanel(store, {
      dispatchEdit: () => {
        throw new Error('境界違反');
      },
    });
    fireEvent.click(screen.getByTestId('anchor-row-a2'));
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: 'X' },
    });
    fireEvent.click(screen.getByTestId('save-button'));
    expect(screen.getByTestId('save-message')).toBeInTheDocument();

    // Unrelated click (on the panel, not a save retry) does NOT clear it.
    fireEvent.click(screen.getByTestId('property-panel'));
    expect(screen.getByTestId('save-message')).toBeInTheDocument();

    // Explicit dismiss clears it (意味のある操作).
    const msg = screen.getByTestId('save-message');
    fireEvent.click(within(msg).getByLabelText(PROPERTY_STRINGS.dismissMessage));
    expect(screen.queryByTestId('save-message')).not.toBeInTheDocument();
  });

  it('別の地物を選んでも、保存失敗の文言は残る（教訓 5.12）', () => {
    // 受け入れ基準 5: a held decision message must NOT be cleared by無関係操作,
    // and別地物の選択 is explicitly such an操作. Only re-save / dismiss / 再保存成功
    // may clear it.
    //
    // **増分 2 で 1 段増えた**（N-04）: 打ちかけの内容があるまま別の地物を選ぶと
    // **確認が出て下書きを抱えたままになる**ので、捨てると決めてから別の地物の姿になる。
    // どちらの段階でも判断用の文言は消えないことを見る。
    const store = makeStore({ active: true });
    renderPanel(store, {
      dispatchEdit: () => {
        throw new Error('境界違反');
      },
    });
    fireEvent.click(screen.getByTestId('anchor-row-a2'));
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: 'X' },
    });
    fireEvent.click(screen.getByTestId('save-button'));
    expect(screen.getByTestId('save-message')).toBeInTheDocument();

    act(() => {
      store.getState().setActiveFeature(fB);
    });
    // 打ちかけがあるので確認が出ている（N-04）。文言は残っている。
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('save-message')).toBeInTheDocument();

    // 捨てると別の地物の姿へ切り替わる。文言はそれでも消えない。
    fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('武田領');
    expect(screen.getByTestId('save-message')).toBeInTheDocument();
  });
});

describe('PropertyPanel — context-feature anchor select (FR-84, 教訓 5.2 / 5.12)', () => {
  it('a same-feature-same-anchor re-resolve (selection churn) preserves the in-progress draft', () => {
    // Root cause: for a vertex-context target (no active feature, single owner),
    // setCurrentTime → revalidateForTime rebuilds the vertex Set with a FRESH
    // reference, re-rendering the panel with a new selection object naming the
    // SAME feature. Without ID-keyed memoization the resolved feature object would
    // be new every such render, wiping the draft. The draft-reseed key is 地物×錨
    // (bughunt 第12波 #1), so churn that keeps the SAME feature AND the SAME
    // explicitly-picked anchor must NOT re-seed. Pick anchor a2 first (an explicit
    // pick wins over time, so effectiveAnchorId stays a2), type an edit, then fire
    // a time change WITHIN that pick: the selection object churns but the edit
    // target (fA × a2) is unchanged, so the draft must survive.
    const store = makeStore({ vertices: true });
    renderPanel(store);
    expect(screen.getByTestId('basic-info')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('anchor-row-a2')); // edit target = fA × a2
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '編集中' },
    });

    // A pure selection-object churn (revalidateForTime rebuilds the vertex Set).
    // The explicit anchor pick a2 still wins, so the edit target does not change.
    act(() => {
      store
        .getState()
        .setCurrentTime(timePointYearMonthDay(1590, 6, 1), TIME_CHANGE_SOURCE.AnchorSync);
    });

    // The in-progress draft must survive the churn (same 地物×錨).
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  });

  it('selecting an anchor on a vertex-context feature preserves a held save-failure message', () => {
    const store = makeStore({ vertices: true });
    renderPanel(store, {
      dispatchEdit: () => {
        throw new Error('境界違反');
      },
    });
    // Produce a save-failure message: select anchor → edit → save (throws).
    fireEvent.click(screen.getByTestId('anchor-row-a2'));
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: 'X' },
    });
    fireEvent.click(screen.getByTestId('save-button'));
    expect(screen.getByTestId('save-message')).toBeInTheDocument();

    // Selecting another anchor re-runs setCurrentTime → revalidateForTime (fresh
    // vertex Set). The held message must survive (教訓 5.12).
    fireEvent.click(screen.getByTestId('anchor-row-a1'));
    expect(screen.getByTestId('save-message')).toBeInTheDocument();
  });
});

describe('PropertyPanel — 別の地物を選ぶと、本文を先頭へ戻す（B593）', () => {
  it('本文が下までスクロールしていても、次の地物は名前の欄から見える', () => {
    const store = makeStore({ active: true });
    renderPanel(store);
    const body = screen.getByTestId('property-panel-body');
    // jsdom は寸法を計算しないので、本文がスクロールしている状態を値で作る。
    Object.defineProperty(body, 'scrollHeight', { value: 900 });
    Object.defineProperty(body, 'clientHeight', { value: 60 });
    body.scrollTop = 680;

    act(() => {
      store.getState().setActiveFeature(fB);
    });
    expect(screen.getByTestId('property-panel-body')).toBe(body);
    expect(body.scrollTop).toBe(0);
  });
});

describe('PropertyPanel — スクロールする器に、区画へ寄せるときの印を付ける（B657）', () => {
  it('本文と、本文の外側の器の両方に付く（どちらがスクロールするかは窓の高さで変わる）', () => {
    renderPanel(makeStore({ active: true }));
    const body = screen.getByTestId('property-panel-body');
    expect(body).toHaveAttribute(REVEAL_SCROLLER_ATTRIBUTE);
    expect(body.closest('.property-panel__main')).toHaveAttribute(REVEAL_SCROLLER_ATTRIBUTE);
  });
});

describe('PropertyPanel — 地物の切り替えと錨の欄 (BUG B, 教訓 5.2)', () => {
  it('地物を切り替えても、錨の欄が出る', () => {
    // 錨の欄は一時的な UI 状態（スクロール位置など）を持つので、地物が変わったら
    // 作り直す（<AnchorSection key={targetFeatureId}>）。
    const store = makeStore({ active: true });
    renderPanel(store);

    expect(screen.getByTestId('anchor-list')).toBeInTheDocument();

    // 別の地物へ移っても錨の欄は出る（作り直しの key は残してある）。
    act(() => {
      store.getState().setActiveFeature(fB);
    });
    expect(screen.getByTestId('anchor-list')).toBeInTheDocument();
  });
});

describe('PropertyPanel — U33 style section integration (FR-100 / FR-102, AC1)', () => {
  it('mounts the StyleSection inside the panel (no palette dropdown)', () => {
    renderPanel(makeStore({ active: true }));
    expect(screen.getByTestId('style-section')).toBeInTheDocument();
    expect(screen.getByTestId('style-section').querySelectorAll('select')).toHaveLength(0);
    expect(screen.getByLabelText(STYLE_STRINGS.fillColorLabel)).toBeInTheDocument();
  });

  it('B892: a change to another field retains the stored palette theme in the anchor edit intent', () => {
    const intents: PropertyEditIntent[] = [];
    const store = makeStore({ active: true });
    render(
      <PropertyPanel
        store={store}
        featureLookup={{ featureAt: id => id === fA ? { ...featureA(), color: {...featureA().color, paletteTheme:'legacy-theme'} } : featureLookup.featureAt(id) }}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: (i) => intents.push(i) }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );

    fireEvent.click(screen.getByTestId('anchor-row-a2')); // edit target = a2 (1573)
    // Change a real style field. The hidden stored theme remains untouched.
    expect(screen.getByTestId('style-section').querySelectorAll('select')).toHaveLength(0);
    fireEvent.click(screen.getByLabelText(STYLE_STRINGS.autoColorLabel));
    fireEvent.change(screen.getByLabelText(STYLE_STRINGS.fillColorLabel,{exact:true}), { target: { value:'#ff0000' } });
    fireEvent.click(screen.getByTestId('save-button'));

    expect(intents).toHaveLength(1);
    // ONE intent (one undo unit) carrying the original palette theme.
    expect(intents[0]!.attributes.paletteTheme).toBe('legacy-theme');
    expect(intents[0]!.attributes.fillColor).toBe('#ff0000');
    expect(intents[0]!.editTime.year).toBe(1573);
  });

  it('a 透過度（アルファ）slider edit saves as part of the single anchor edit intent (AC1・AC5)', () => {
    const intents: PropertyEditIntent[] = [];
    const store = makeStore({ active: true });
    render(
      <PropertyPanel
        store={store}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: (i) => intents.push(i) }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );

    fireEvent.click(screen.getByTestId('anchor-row-a2')); // edit target = a2 (1573)
    // Auto-color is ON for featureA, so the slider is read-only; release it first.
    fireEvent.click(screen.getByLabelText(STYLE_STRINGS.autoColorLabel)); // ON -> OFF
    // Drag the fill透過 slider to a non-default value through the real StyleSection.
    fireEvent.change(
      screen.getByLabelText(`${STYLE_STRINGS.fillColorLabel}${STYLE_STRINGS.opacityLabel}`),
      { target: { value: '0.4' } },
    );
    fireEvent.click(screen.getByTestId('save-button'));

    expect(intents).toHaveLength(1);
    // ONE intent (one undo unit) that carries the new透過度 (AC1・AC5), proving the
    // slider is bound to the persisted edit draft, not a view-only presentation value.
    expect(intents[0]!.attributes.fillOpacity).toBe(0.4);
    expect(intents[0]!.attributes.autoColorEnabled).toBe(false);
    expect(intents[0]!.editTime.year).toBe(1573);
  });

  it('turning auto-color OFF in the section releases the fill picker (FR-102)', () => {
    // featureA has autoColorEnabled=true (color fixture). The section shows the
    // pickers read-only until auto-color is toggled OFF — one permission gate.
    renderPanel(makeStore({ active: true }));
    expect(screen.getByLabelText(STYLE_STRINGS.fillColorLabel)).toBeDisabled();
    fireEvent.click(screen.getByLabelText(STYLE_STRINGS.autoColorLabel)); // ON -> OFF
    expect(screen.getByLabelText(STYLE_STRINGS.fillColorLabel)).toBeEnabled();
  });
});

describe('PropertyPanel — detail open (FR-99後段)', () => {
  it('the 詳細表示 button requests opening a detail panel for the feature', () => {
    const onOpenDetail = vi.fn();
    renderPanel(makeStore({ active: true }), undefined, onOpenDetail);
    fireEvent.click(screen.getByTestId('open-detail-button'));
    expect(onOpenDetail).toHaveBeenCalledWith(fA);
  });
});

// 存続期間の欄は右サイドバーの下書きへ入り、［保存］で名前などと一緒に送る（B29）。歴史の錨の削除だけは、確認の
// 後に 1 回で送る。ここでは送る中身と入力の扱いを確認する。適用した結果は consistency-binding の検査で
// 確認する。欄は、編集できるときに、処理が接続されている場合だけ表示する（教訓 5.7 / 5.13）。
/**
 * 存続期間エディタを見るための描画。
 *
 * **増分 2 で、エディタは「選ばれている錨 1 本ぶんだけ」一覧の下に出るようになった。**
 * 錨表の行を 28px 固定にして仮想スクロールするためで、行の中に畳んだエディタを
 * 埋めると行の高さが可変になって成り立たない（設計書 §C.6 の錨表の規模）。
 * だからテストも「さわる錨を選ぶ」ところから始める——実利用の手順と同じである。
 */
function renderPanelWithInterval(
  store: ReturnType<typeof makeStore>,
  anchorIntervalDispatch: AnchorIntervalEditDispatch,
  selectAnchor: 'a1' | 'a2' | null = 'a1',
) {
  const view = render(
    <PropertyPanel
      store={store}
      featureLookup={featureLookup}
      anchorLookup={anchorLookup}
      editDispatch={{ dispatchEdit: () => {} }}
      anchorIntervalDispatch={anchorIntervalDispatch}
      calendar={cal}
      ownerLookup={ownerLookup}
    />,
  );
  if (selectAnchor !== null && screen.queryByTestId(`anchor-row-${selectAnchor}`) !== null) {
    fireEvent.click(screen.getByTestId(`anchor-row-${selectAnchor}`));
  }
  return view;
}

/** 口が受け取ったもの。`saves` は［保存］、`immediate` は 1 回で確定する操作（削除）。 */
interface IntervalSpy {
  readonly dispatch: AnchorIntervalEditDispatch;
  readonly immediate: AnchorIntervalEditIntent[];
  readonly saves: (readonly PropertySaveStep[])[];
}

function intervalSpy(extra: Partial<AnchorIntervalEditDispatch> = {}): IntervalSpy {
  const immediate: AnchorIntervalEditIntent[] = [];
  const saves: (readonly PropertySaveStep[])[] = [];
  return {
    immediate,
    saves,
    dispatch: {
      dispatchAnchorInterval: (intent) => immediate.push(intent),
      dispatchPropertySave: (steps, { onCommitted }) => {
        saves.push(steps);
        onCommitted?.();
      },
      ...extra,
    },
  };
}

const typeInto = (testId: string, value: string): void => {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
};
const typeName = (value: string): void => {
  fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value } });
};
const pressSave = (): void => {
  fireEvent.click(screen.getByTestId('save-button'));
};

describe('PropertyPanel — 存続期間は［保存］で確定する（B29 / HB3-12 / FR-70）', () => {
  it('開始の年を打っただけでは何も送らず、［保存］で送る', () => {
    const describeIntervalChange = vi.fn(() => ({
      before: { start: timePointYear(1560), end: null },
      after: { start: timePointYear(1500), end: timePointYear(1520) },
    }));
    const spy = intervalSpy({ describeIntervalChange });
    renderPanelWithInterval(makeStore({ active: true }), spy.dispatch);
    typeInto('anchor-interval-start-a1-year', '1500');
    expect(spy.saves).toHaveLength(0);
    // 保存の列が、存続期間がどう変わるかを押す前に言う（打った年でなく、空打ちの結果）。
    expect(screen.getByTestId('save-effect-interval')).toHaveTextContent(
      PROPERTY_STRINGS.saveIntervalEffect('1560年 → 継続中', '1500年 → 1520年'),
    );
    // 空打ちは存続期間の欄が変わったときだけ走る。名前の打鍵では走らない。
    const runs = describeIntervalChange.mock.calls.length;
    const shownName = (screen.getByLabelText(PROPERTY_STRINGS.nameLabel) as HTMLInputElement).value;
    typeName(`${shownName}改`);
    typeName(shownName);
    expect(describeIntervalChange).toHaveBeenCalledTimes(runs);
    pressSave();
    expect(spy.saves).toEqual([
      [
        {
          op: ANCHOR_INTERVAL_OP.ChangeStart,
          featureId: fA,
          anchorId: 'a1',
          newStart: timePointYearMonthDay(1500, 1, 1),
        },
      ],
    ]);
  });

  it('FR-70: 日を直すと年月日の開始が、月を未指定にすると年だけの開始が届く', () => {
    const spy = intervalSpy();
    renderPanelWithInterval(makeStore({ active: true }), spy.dispatch);
    typeInto('anchor-interval-start-a1-day', '15');
    pressSave();
    fireEvent.click(screen.getByTestId('anchor-interval-start-a1-month-toggle'));
    pressSave();
    expect(spy.saves.flat()).toEqual([
      expect.objectContaining({ newStart: timePointYearMonthDay(1560, 1, 15) }),
      expect.objectContaining({ newStart: timePointYear(1560) }),
    ]);
  });

  it('終了の年と［継続中にする］も［保存］で送る', () => {
    const spy = intervalSpy();
    renderPanelWithInterval(makeStore({ active: true }), spy.dispatch);
    typeInto('anchor-interval-end-a1-year', '1570');
    pressSave();
    fireEvent.click(screen.getByTestId('anchor-interval-end-a1-clear'));
    expect(spy.saves).toHaveLength(1);
    pressSave();
    expect(spy.saves.flat()).toEqual([
      expect.objectContaining({ op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: timePointYearMonthDay(1570, 1, 1) }),
      expect.objectContaining({ op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: null }),
    ]);
  });

  it('名前と存続期間を両方変えると、1 回の［保存］でまとめて送る（名前だけの口は通らない）', () => {
    const spy = intervalSpy();
    const store = makeStore({ active: true });
    const dispatchEdit = vi.fn();
    render(
      <PropertyPanel
        store={store}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit }}
        anchorIntervalDispatch={spy.dispatch}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    act(() => store.getState().setCurrentTime(timePointYear(1560), TIME_CHANGE_SOURCE.NumericJump));
    typeName('羽柴領');
    typeInto('anchor-interval-end-a1-year', '1570');
    pressSave();
    expect(dispatchEdit).not.toHaveBeenCalled();
    expect(spy.saves).toHaveLength(1);
    expect(spy.saves[0]).toHaveLength(2);
    expect(spy.saves[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ attributes: expect.objectContaining({ name: '羽柴領' }) }),
        expect.objectContaining({ op: ANCHOR_INTERVAL_OP.SetEnd }),
      ]),
    );
  });

  it('F2: 継続中の歴史の錨で名前だけを保存しても、終わりは送らない', () => {
    const spy = intervalSpy();
    const names: PropertyEditIntent[] = [];
    const store = makeStore({ active: true });
    render(
      <PropertyPanel
        store={store}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: (i) => names.push(i) }}
        anchorIntervalDispatch={spy.dispatch}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    fireEvent.click(screen.getByTestId('anchor-row-a2'));
    // ［終了を指定］を押して何も打たないのも、まだ継続中のまま。
    fireEvent.click(screen.getByTestId('anchor-interval-end-a2-specify'));
    typeName('羽柴領');
    pressSave();
    expect(names).toHaveLength(1);
    expect(spy.saves).toHaveLength(0);
  });

  it.each([
    ['読めない年', 'anchor-interval-start-a1-year', '', '年を入力してください。'],
    ['暦に無い月', 'anchor-interval-start-a1-month', '13', '月は1〜12の範囲で入力してください。'],
    ['終了が開始より前（開始も変えた）', 'anchor-interval-end-a1-year', '1400', PROPERTY_TEXT.intervalEndNotAfterStart],
    ['終了が開始より前', 'anchor-interval-end-a1-year', '1500', PROPERTY_TEXT.intervalEndNotAfterStart],
  ])('%s は欄の下に出し、名前と一緒に［保存］しても全体を断って入力を残す', (_name, field, value, said) => {
    const spy = intervalSpy();
    renderPanelWithInterval(makeStore({ active: true }), spy.dispatch);
    typeName('羽柴領');
    typeInto(field, value);
    expect(screen.getByTestId(`${field.replace(/-(year|month)$/, '')}-error`)).toHaveTextContent(said);
    pressSave();
    expect(spy.saves).toHaveLength(0);
    expect(screen.getByTestId('save-message')).toHaveTextContent(said);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('羽柴領');
    expect((screen.getByTestId(field) as HTMLInputElement).value).toBe(value);
  });

  it('［保存］が断られたら、理由を保存の列に出し、名前も存続期間も入力を残す（教訓 5.26）', () => {
    const spy = intervalSpy({
      dispatchPropertySave: (_steps, { onRefused }) => onRefused('存続期間を変更できません: テスト拒否'),
    });
    renderPanelWithInterval(makeStore({ active: true }), spy.dispatch);
    typeInto('anchor-interval-start-a1-year', '1500');
    pressSave();
    expect(screen.getByTestId('save-message')).toHaveTextContent('テスト拒否');
    expect((screen.getByTestId('anchor-interval-start-a1-year') as HTMLInputElement).value).toBe('1500');
  });

  it('打った後に別の地物を選ぶと、捨てる前に聞く。［元の場所に戻る］で選んでいた歴史の錨と入力が残る', () => {
    const store = makeStore({ active: true });
    renderPanelWithInterval(store, intervalSpy().dispatch, 'a2');
    fireEvent.click(screen.getByTestId('anchor-interval-end-a2-specify'));
    typeInto('anchor-interval-end-a2-year', '1600');
    act(() => store.getState().setActiveFeature(fB));
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('draft-discard-confirm-cancel'));
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect((screen.getByTestId('anchor-interval-end-a2-year') as HTMLInputElement).value).toBe('1600');
  });

  it('打った後に年を動かすと、名前と同じく聞く。捨てると確定済みの値へ戻る', () => {
    const store = makeStore({ active: true });
    renderPanelWithInterval(store, intervalSpy().dispatch);
    typeInto('anchor-interval-end-a1-year', '1570');
    act(() => store.getState().setCurrentTime(timePointYear(1565), TIME_CHANGE_SOURCE.NumericJump));
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
    expect((screen.getByTestId('anchor-interval-end-a1-year') as HTMLInputElement).value).toBe('1573');
  });

  it('元の値へ打ち直せば未確定ではなくなり、別の地物を選んでも聞かない', () => {
    const store = makeStore({ active: true });
    renderPanelWithInterval(store, intervalSpy().dispatch);
    typeInto('anchor-interval-start-a1-year', '1500');
    typeInto('anchor-interval-start-a1-year', '01560');
    expect(screen.queryByTestId('save-effect-interval')).not.toBeInTheDocument();
    act(() => store.getState().setActiveFeature(fB));
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
  });

  it('B78: 押した瞬間に一緒に無くなる集約地物を尋ね、板がそれを言う', () => {
    const asked: AnchorIntervalEditIntent[] = [];
    const store = makeStore({ active: true });
    renderPanelWithInterval(
      store,
      intervalSpy({
        describeAnchorDelete: (intent) => {
          asked.push(intent);
          return { cascaded: [{ name: '連邦 G', yearLabel: '1200年', whole: true }], outcome: null };
        },
      }).dispatch,
      'a2',
    );
    expect(asked).toHaveLength(0);
    fireEvent.click(screen.getByTestId('anchor-interval-delete-a2'));
    expect(asked.map((i) => i.op)).toEqual([ANCHOR_INTERVAL_OP.Delete]);
    expect(screen.getByTestId('anchor-delete-impact-cascaded').textContent).toContain('記録も同時に削除されます');
  });

  it('B255: 予告が「消しても記録が変わらない」と断ったら、板を開かずにその文を保存の列で言い、確定へ進めない', () => {
    const spy = intervalSpy({
      describeAnchorDelete: () => ({
        cascaded: [],
        outcome: null,
        refusal: intervalRejectionMessage({ code: 'deleteChangesNothing', at: timePointYear(1200) }),
      }),
    });
    const store = makeStore({ active: true });
    renderPanelWithInterval(
      store,
      spy.dispatch,
      'a2',
    );
    fireEvent.click(screen.getByTestId('anchor-interval-delete-a2'));
    expect(screen.queryByTestId('anchor-delete-impact')).not.toBeInTheDocument();
    expect(screen.getByTestId('save-message')).toHaveTextContent(PROPERTY_TEXT.intervalDeleteChangesNothing('この年'));
    expect(spy.immediate).toHaveLength(0);
  });

  it('この錨を削除 dispatches a delete intent (series has >1 anchor so the button is enabled)', () => {
    const { dispatch, immediate: intents } = intervalSpy();
    const store = makeStore({ active: true });
    renderPanelWithInterval(store, dispatch, 'a2');

    const del = screen.getByTestId('anchor-interval-delete-a2');
    expect(del).toBeEnabled(); // 2-anchor series: not the sole anchor.
    fireEvent.click(del);

    // **増分 7 の中身 7**: 押した瞬間には消さず、影響の一覧を出してから確定する
    // （N-05 / 設計書 §A.3。器は地物・輪郭・頂点の削除と同じ 1 つ）。
    expect(intents).toHaveLength(0);
    expect(screen.getByTestId('anchor-delete-impact')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('anchor-delete-impact-confirm'));

    expect(intents).toHaveLength(1);
    expect(intents[0]!.op).toBe(ANCHOR_INTERVAL_OP.Delete);
    expect(intents[0]!.anchorId).toBe('a2');
  });

  it('削除が断られたら、その理由を、いつも見えている保存の列に出す（教訓 5.26・B735）', () => {
    const spy = intervalSpy({
      dispatchAnchorInterval: (_intent, { onRefused }) => onRefused('歴史の錨を削除できません: テスト拒否'),
    });
    renderPanelWithInterval(makeStore({ active: true }), spy.dispatch);
    fireEvent.click(screen.getByTestId('anchor-interval-delete-a1'));
    fireEvent.click(screen.getByTestId('anchor-delete-impact-confirm'));
    expect(screen.getByTestId('save-message')).toHaveTextContent('テスト拒否');
  });

  it('B735: 別の歴史の錨を選ぶと削除の断りは取り下げ、保存の断りは残す', () => {
    const spy = intervalSpy({
      dispatchAnchorInterval: (_intent, { onRefused }) => onRefused('歴史の錨を削除できません: テスト拒否'),
    });
    renderPanelWithInterval(makeStore({ active: true }), spy.dispatch);
    fireEvent.click(screen.getByTestId('anchor-interval-delete-a1'));
    fireEvent.click(screen.getByTestId('anchor-delete-impact-confirm'));
    expect(screen.getByTestId('save-message')).toHaveTextContent('テスト拒否');
    fireEvent.click(screen.getByTestId('anchor-row-a2'));
    expect(screen.queryByTestId('save-message')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('anchor-interval-start-a2-year'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('save-button'));
    expect(screen.getByTestId('save-message')).toHaveTextContent('年を入力してください');
  });

  it('does NOT render the存続期間 editor without a wired dispatch (no dead control, 教訓 5.7)', () => {
    renderPanel(makeStore({ active: true }));
    expect(screen.queryByTestId('anchor-interval-a1')).not.toBeInTheDocument();
  });

  it('does NOT render the存続期間 editor in view mode (whole-form gate, 教訓 5.13)', () => {
    renderPanelWithInterval(makeStore({ active: true, mode: 'view' }), intervalSpy().dispatch);
    expect(screen.queryByTestId('anchor-interval-a1')).not.toBeInTheDocument();
  });
});

// FR-20 / FR-35: a 面 feature's プロパティパネル shows its 面積（km²）as a read-only
// derived row, for BOTH a 末端 (leaf) AND an 集約 (aggregate) feature. The value comes
// from the HOST's `resolveAreaKm2(id)` port (which resolves the live shape + geoParams
// via the single truth source — see SidebarContent tests) — this unit only asks by ID
// and displays. It re-derives when the port returns a new value (a structural / 赤道長
// change swaps the port reference upstream). Point / line features have no area and
// never show the row; an unwired / undefined port shows no row (honest-stub).
describe('PropertyPanel — 面情報の面積表示 (FR-20 / FR-35)', () => {
  const GEO = createGeoParams(40000, 0.0034);

  // The leaf fixture's resolved shape area (the value the real host would compute).
  const LEAF_AREA = shapeAreaKm2(
    createShape([createTerritoryRing(asRingId('L-r1'), [vL1, vL2, vL3, vL4])]),
    resolveLeafVertex,
    GEO,
  );

  function makeLeafStore() {
    return createSessionStore<Record<string, never>>({
      initialDomain: {},
      initial: { mode: EDIT_MODE.Edit, activeFeature: fL },
    });
  }

  function renderAreaPanel(
    store: ReturnType<typeof makeLeafStore>,
    resolveAreaKm2: (id: FeatureId) => number | undefined,
  ) {
    return render(
      <PropertyPanel
        store={store}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
        resolveAreaKm2={resolveAreaKm2}
      />,
    );
  }

  it('shows the 面積 row for a leaf feature with the value the port returns', () => {
    renderAreaPanel(makeLeafStore(), () => LEAF_AREA);
    expect(screen.getByTestId('area-row')).toBeInTheDocument();
    expect(screen.getByTestId('area-value')).toHaveTextContent(formatAreaKm2(LEAF_AREA));
  });

  it('re-derives the 面積 when the port returns a NEW value (FR-109 / 構造編集後, 教訓 5.3)', () => {
    // The panel is keyed to the target ID, so a re-render that swaps the resolver
    // (the host does this on a 赤道長 change OR a structural edit — the domain
    // reference changes) MUST reflect the new value, proving the display is derived
    // from the live port, not cached against the feature object (bughunt review 穴1).
    const store = makeLeafStore();
    const { rerender } = renderAreaPanel(store, () => LEAF_AREA);
    expect(screen.getByTestId('area-value')).toHaveTextContent(formatAreaKm2(LEAF_AREA));

    const bigger = LEAF_AREA * 4;
    rerender(
      <PropertyPanel
        store={store}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
        resolveAreaKm2={() => bigger}
      />,
    );
    expect(screen.getByTestId('area-value')).toHaveTextContent(formatAreaKm2(bigger));
  });

  it('shows the 面積 row for an AGGREGATE feature too (FR-35, bughunt review 穴2)', () => {
    // The panel is NOT leaf-gated: any feature id whose port returns a value shows the
    // row. featureA stands in as the selected feature; the host would resolve an
    // aggregate's child-union area — here the port returns it directly.
    const AGG_AREA = LEAF_AREA * 3;
    render(
      <PropertyPanel
        store={makeStore({ active: true })}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
        resolveAreaKm2={(id) => (id === fA ? AGG_AREA : undefined)}
      />,
    );
    expect(screen.getByTestId('area-row')).toBeInTheDocument();
    expect(screen.getByTestId('area-value')).toHaveTextContent(formatAreaKm2(AGG_AREA));
  });

  it('does NOT show the 面積 row when the port returns undefined (point/line — no area)', () => {
    // A point / line — or any feature the host resolves as arealess — yields undefined.
    render(
      <PropertyPanel
        store={makeStore({ active: true })}
        featureLookup={{ featureAt: () => createPointFeature(fA, createBasicAttributes('港', 0, 0), color, vA1) }}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
        resolveAreaKm2={() => undefined}
      />,
    );
    expect(screen.getByTestId('basic-info')).toBeInTheDocument();
    expect(screen.queryByTestId('area-row')).not.toBeInTheDocument();
  });

  it('does NOT show the 面積 row when the host has not wired the area port (honest-stub)', () => {
    // No resolveAreaKm2: the feature still renders, but with no fabricated area value
    // (no dead / guessed row, 教訓 5.7).
    render(
      <PropertyPanel
        store={makeLeafStore()}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    expect(screen.getByTestId('basic-info')).toBeInTheDocument();
    expect(screen.queryByTestId('area-row')).not.toBeInTheDocument();
  });
});

// bughunt 第12波 #1 (HIGH — データ安全): a多錨 feature carries a DIFFERENT full-state
// snapshot at each anchor. The production FeatureLookup resolves featuresAt(root, TIME),
// a TIME-DEPENDENT snapshot, but the composition root memoizes the lookup WITHOUT
// currentTime (stable reference). Keying the panel's `feature` memo only to
// [featureLookup, targetFeatureId] froze it at the SELECTION-time snapshot even after
// the current time — and thus the edit-target anchor / editTime — advanced. A save then
// wrote the frozen earlier-anchor attributes onto the later anchor, DESTROYING it. These
// tests use a TIME-DEPENDENT lookup (mirroring production) to prove the save now carries
// the CURRENT anchor's snapshot, and that the draft re-seeds on the anchor change.
describe('PropertyPanel — 多錨 time-move save integrity (bughunt 第12波 #1, HIGH)', () => {
  const fM = asFeatureId('M');
  const vM = asVertexId('M-v');

  // Alpha = the snapshot effective at anchor a1 (100..200); Beta = at a2 (200..).
  // They differ in EVERY basic field so a stale write is unambiguous.
  const ALPHA = createPointFeature(
    fM,
    createBasicAttributes('Alpha', 100, 200),
    createColorInfo(false, '#aa0000', '#aa1111', '#aa2222'),
    vM,
  );
  const BETA = createPointFeature(
    fM,
    createBasicAttributes('Beta', 200, 300),
    createColorInfo(false, '#00bb00', '#00bb11', '#00bb22'),
    vM,
  );

  function multiSeries(): AnchorSeries {
    const snap = createAnchorSnapshot([], createVertexStore([]));
    return {
      entries: [
        createAnchorEntry(createAnchor(asAnchorId('a1'), snap), timePointYear(100), timePointYear(200)),
        createAnchorEntry(createAnchor(asAnchorId('a2'), snap), timePointYear(200), null),
      ],
    };
  }

  const anchorLookupM: AnchorSeriesLookup = {
    anchorSeriesOf: (id) => (id === fM ? multiSeries() : null),
    existenceIndex: () => existenceIndexOfSeries(cal, [multiSeries()]),
  };

  // A TIME-DEPENDENT lookup mirroring production (SidebarContent.featureLookupOf →
  // featuresAt(getRoot(), getTime())): it resolves the feature snapshot at the store's
  // CURRENT time. Returns a FRESH object each call (id-equal but reference-new), like the
  // real domain lookup. The OBJECT REFERENCE stays stable across a time change would be
  // the bug's precondition — but the value it returns depends on the time.
  function timeDependentLookup(store: ReturnType<typeof makeStore>): FeatureLookup {
    return {
      featureAt: (id) => {
        if (id !== fM) return null;
        const t = store.getState().currentTime;
        // < 200 → anchor a1 (Alpha); >= 200 → anchor a2 (Beta).
        return t.year < 200 ? ALPHA : BETA;
      },
    };
  }

  function makeMultiStore() {
    return createSessionStore<Record<string, never>>({
      initialDomain: {},
      initial: {
        mode: EDIT_MODE.Edit,
        activeFeature: fM,
        currentTime: timePointYear(100),
      },
    });
  }

  function renderMulti(
    store: ReturnType<typeof makeMultiStore>,
    dispatch: EditDispatch,
  ) {
    return render(
      <PropertyPanel
        store={store}
        featureLookup={timeDependentLookup(store)}
        anchorLookup={anchorLookupM}
        editDispatch={dispatch}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
  }

  it('after a time move 100→200 the form re-seeds to the CURRENT anchor snapshot (Beta, not Alpha)', () => {
    const store = makeMultiStore();
    renderMulti(store, { dispatchEdit: () => {} });

    // At time 100 the form shows the a1 snapshot (Alpha).
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('Alpha');
    expect(screen.getByTestId('decorative-start-year')).toHaveTextContent('100');

    // Move the current time forward to the a2 interval (as the timeline slider would).
    act(() => {
      store.getState().setCurrentTime(timePointYear(200), TIME_CHANGE_SOURCE.AnchorSync);
    });

    // The form must now reflect the a2 snapshot (Beta), NOT the frozen Alpha.
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('Beta');
    expect(screen.getByTestId('decorative-start-year')).toHaveTextContent('200');
    expect(screen.getByTestId('decorative-end-year')).toHaveTextContent('300');
  });

  it('editing ONE field after a time move saves the CURRENT anchor (Beta) attributes at editTime=200 — never the frozen Alpha', () => {
    const intents: PropertyEditIntent[] = [];
    const store = makeMultiStore();
    renderMulti(store, { dispatchEdit: (i) => intents.push(i) });

    // Move to the a2 interval, then rename ONLY the name.
    act(() => {
      store.getState().setCurrentTime(timePointYear(200), TIME_CHANGE_SOURCE.AnchorSync);
    });
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: 'Gamma' },
    });
    fireEvent.click(screen.getByTestId('save-button'));

    expect(intents).toHaveLength(1);
    const intent = intents[0]!;
    // editTime is the CURRENT anchor's start (a2 = 200), 教訓 5.15.
    expect(intent.editTime.year).toBe(200);
    // The edited field carries the new value…
    expect(intent.attributes.name).toBe('Gamma');
    // …but EVERY un-edited field carries BETA's snapshot, NOT the frozen Alpha's.
    // Before the fix the draft/feature were frozen at Alpha, so these would be
    // Alpha's #aa* — overwriting Beta on save (the data-loss bug).
    expect(intent.attributes.fillColor).toBe('#00bb00');
    expect(intent.attributes.borderColor).toBe('#00bb22');
    expect(intent.featureId).toBe(fM);
  });

  it('a no-op save (unchanged) after a time move does not dispatch — the baseline is the CURRENT anchor (Beta)', () => {
    // The no-op guard compares the draft to the CURRENT feature (Beta). If the draft
    // had stayed frozen at Alpha the guard would see a "change" (Alpha≠Beta) and
    // dispatch a ghost Alpha→Beta overwrite. Re-seeding to Beta makes an untouched
    // save a true no-op.
    const intents: PropertyEditIntent[] = [];
    const store = makeMultiStore();
    renderMulti(store, { dispatchEdit: (i) => intents.push(i) });

    act(() => {
      store.getState().setCurrentTime(timePointYear(200), TIME_CHANGE_SOURCE.AnchorSync);
    });
    fireEvent.click(screen.getByTestId('save-button')); // nothing changed
    expect(intents).toHaveLength(0);
  });
});

// 増分 2 の手直し A7 / GPT#8 — 飾りの開始年／終了年は **保存の対象ではない**。
//
// 旧: この 2 欄は type=number の入力欄で、巨大整数・負巨大・小数を受理していた
// （bughunt 第12波 #2。READ 側 schema が load 時に manifest 全体を拒否し .gimoza が
// 二度と開けなくなる）。handleSave に isPersistedYear のガードを置いて塞いでいた。
// 新: **入力欄そのものを無くした。** 設計書 §C.6 の契約（保存の対象は名前・種別ラベル・
// 見た目・詳細文書の 4 つ）に型と画面を合わせたので、「表示専用の飾り」と説明した欄を
// 触っただけで現在年に錨が立つ、という事故ごと消えている。値は U-28 に従って
// 折りたたみの中に読み取り専用で出す。
describe('PropertyPanel — 飾りの開始年／終了年は読み取り専用（A7 / GPT#8）', () => {
  function renderYearPanel(dispatch: EditDispatch) {
    const store = makeStore({ active: true });
    render(
      <PropertyPanel
        store={store}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={dispatch}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    fireEvent.click(screen.getByTestId('anchor-row-a1')); // establish an edit target
  }

  it('入力欄が無い（触れないので範囲外の年を書き込めない）', () => {
    renderYearPanel({ dispatchEdit: () => undefined });
    expect(screen.queryByLabelText(PROPERTY_STRINGS.startYearLabel)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(PROPERTY_STRINGS.endYearLabel)).not.toBeInTheDocument();
  });

  it('値は畳んだ「詳しい属性」に読み取り専用で出る（U-28）', () => {
    renderYearPanel({ dispatchEdit: () => undefined });
    expect(screen.getByTestId('decorative-start-year')).toBeInTheDocument();
    expect(screen.getByTestId('decorative-end-year')).toBeInTheDocument();
  });

  it('保存の意図に開始年／終了年は載らない（保存の対象だけが載る）', () => {
    const intents: PropertyEditIntent[] = [];
    renderYearPanel({ dispatchEdit: (i) => intents.push(i) });
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '新しい名前' },
    });
    fireEvent.click(screen.getByTestId('save-button'));
    expect(intents).toHaveLength(1);
    expect(Object.keys(intents[0]!.attributes).sort()).toEqual(
      [
        'autoColorEnabled',
        'borderColor',
        'detailDocument',
        'fillColor',
        'fillOpacity',
        'kindLabel',
        'name',
        'paletteTheme',
        'referenceName',
        'selectedColor',
        'selectedOpacity',
      ].sort(),
    );
  });
});

// F1: 本番の `anchorLookup` は同じ参照のまま中身だけが替わる。保持している系列を記録の差し替えで作り
// 直さないと、［継続中にする］を保存した後も古い終了年を表示し続け、次の保存がその年で閉じ直してしまう。
// ここでは本番と同じく、参照の変わらない `anchorLookup` と記録を購読する親を組み、実際の `setEnd` を通す。
describe('PropertyPanel — 存続期間編集後の series 再導出 (F1, HIGH — production wiring)', () => {
  const fF = asFeatureId('F');
  const vF = asVertexId('F-v1');

  // A minimal live domain: exactly the slice the production anchorLookup reads
  // (root.histories[].series), so a commit (applyCommandResult) can swap it while selection/time hold.
  type LiveDomain = {
    readonly histories: readonly { readonly featureId: FeatureId; readonly series: AnchorSeries }[];
  };

  function boundedSeries(): AnchorSeries {
    // 「続く」行は **その地物がその錨に存在するか** を見て区間を切る（B3）ので、スナップショットに
    // 該当の地物を入れておく（実際の系列と同じ形）。
    const snap = createAnchorSnapshot([featureFF()], createVertexStore([]));
    return {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId('a1'), snap),
          timePointYear(1000),
          timePointYear(2000),
        ),
      ],
    };
  }

  function featureFF(): Feature {
    return createPointFeature(fF, createBasicAttributes('継続テスト', 1000, 2000), color, vF);
  }

  function makeLiveStore() {
    return createSessionStore<LiveDomain>({
      initialDomain: { histories: [{ featureId: fF, series: boundedSeries() }] },
      initial: {
        mode: EDIT_MODE.Edit,
        activeFeature: fF,
        currentTime: timePointYear(1500),
      },
    });
  }

  // Mirrors SidebarContent.PropertyPanelHost: (1) a STABLE anchorLookup reading the LIVE
  // store domain (identity fixed across swaps — memoized on [store], NOT the domain), (2)
  // a host subscription to `domain` so the panel re-renders on a commit, and (3) a real
  // setEnd dispatch that commits the domain via applyCommandResult (selection/time preserved).
  function LiveHost(props: { readonly store: ReturnType<typeof makeLiveStore> }): JSX.Element {
    const { store } = props;
    useStore(store, (s) => s.domain); // re-render the host (hence the panel) on a swap

    const anchorLookup = useMemo<AnchorSeriesLookup>(
      () => ({
        anchorSeriesOf: (id) =>
          store.getState().domain.histories.find((h) => h.featureId === id)?.series ?? null,
        existenceIndex: () => existenceIndexOf(store.getState().domain.histories, cal),
      }),
      [store],
    );
    const liveFeatureLookup = useMemo<FeatureLookup>(
      () => ({ featureAt: (id) => (id === fF ? featureFF() : null) }),
      [],
    );
    const anchorIntervalDispatch = useMemo<AnchorIntervalEditDispatch>(
      () => ({
        dispatchAnchorInterval: () => {},
        dispatchPropertySave: (steps, { onCommitted }) => {
          const intent = steps[0];
          if (intent === undefined || !('op' in intent) || intent.op !== ANCHOR_INTERVAL_OP.SetEnd) return;
          const root = store.getState().domain;
          const history = root.histories.find((h) => h.featureId === intent.featureId);
          if (history === undefined) return;
          const result = setEnd(history.series, intent.anchorId, intent.newEnd, cal);
          if (!result.ok) throw new Error('rejected');
          store.getState().applyCommandResult(
            {
              histories: root.histories.map((h) =>
                h.featureId === intent.featureId
                  ? { featureId: h.featureId, series: result.series }
                  : h,
              ),
            },
            createCommandResult({ survived: [intent.featureId] }),
          );
          onCommitted?.();
        },
      }),
      [store],
    );

    return (
      <PropertyPanel<LiveDomain>
        store={store}
        featureLookup={liveFeatureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        anchorIntervalDispatch={anchorIntervalDispatch}
        calendar={cal}
        ownerLookup={ownerLookup}
      />
    );
  }

  it('継続中にして保存したあと、錨の行・「続く」の行・欄が作り直される（古い終了年で凍らない）', () => {
    const store = makeLiveStore();
    render(<LiveHost store={store} />);
    expect(screen.getByTestId('anchor-row-a1')).toHaveTextContent('2000');
    expect(screen.getByTestId('existence-value')).toHaveTextContent('2000');

    fireEvent.click(screen.getByTestId('anchor-interval-end-a1-clear'));
    // 保存するまでは、一覧も「続く」の行も保存済みの姿のまま。
    expect(screen.getByTestId('anchor-row-a1')).toHaveTextContent('2000');
    expect(screen.getByTestId('existence-value')).toHaveTextContent('2000');
    pressSave();

    expect(store.getState().domain.histories[0]!.series.entries[0]!.end).toBeNull();
    // **同じ系列から導く 2 つの表示が食い違わない**ことを見る。
    expect(screen.getByTestId('anchor-row-a1')).not.toHaveTextContent('2000');
    expect(screen.getByTestId('existence-value')).toHaveTextContent(PROPERTY_STRINGS.existenceOpenEnd);
    expect(screen.getByTestId('anchor-interval-end-a1-open')).toBeInTheDocument();
    // もう変わったところは無い（もう一度［保存］しても、終わりを付け直さない。F1+F2）。
    expect(screen.queryByTestId('save-effect-interval')).not.toBeInTheDocument();
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
  });

  it('終わりの年を直して保存すると、欄は直した後の値を映す', () => {
    const store = makeLiveStore();
    render(<LiveHost store={store} />);
    typeInto('anchor-interval-end-a1-year', '01700');
    pressSave();
    expect((screen.getByTestId('anchor-interval-end-a1-year') as HTMLInputElement).value).toBe('1700');
    expect(screen.getByTestId('anchor-row-a1')).toHaveTextContent('1700');
  });
});

// ---------------------------------------------------------------------------
// 増分 2 — 編集時刻の一本化と、行き先の明示
// ---------------------------------------------------------------------------
//
// ここから下は実装計画 増分 2（設計書 §D.3 / 裁定 §N-2 の (A)）の受け入れ条件を
// 固定する。**以前は保存が「選んでいる錨の開始年」に効いていた**ので、画面に 1200 年と
// 出ていても 0 年の錨が黙って書き換わった。この変更は危険を裏返しにする（上書きの
// つもりが錨を増やす）ので、裁定は「押す前に行き先を必ず見せる」ことを条件にしている。

/** 現在時刻を指定してストアを作る（錨を選ばずに年を動かす経路を見るため）。 */
function storeAt(time: TimePoint) {
  return createSessionStore<Record<string, never>>({
    initialDomain: {},
    initial: { mode: EDIT_MODE.Edit, activeFeature: fA, currentTime: time },
  });
}

describe('増分 2 — 編集時刻は常に現在時刻（設計書 §D.3 / FR-57）', () => {
  it('錨の無い年で保存すると、**その年**を編集時刻として送る（錨の開始年ではない）', () => {
    const intents: PropertyEditIntent[] = [];
    // 系列の錨は 1560 と 1573。1200 年には錨が無い。
    renderPanel(storeAt(timePointYear(1200)), { dispatchEdit: (i) => intents.push(i) });

    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '尾張国' },
    });
    fireEvent.click(screen.getByTestId('save-button'));

    expect(intents).toHaveLength(1);
    expect(intents[0]!.editTime).toEqual(timePointYear(1200));
  });

  it('送る時刻は **年だけ**（錨の開始に月日を焼き付けない、U-14）', () => {
    const intents: PropertyEditIntent[] = [];
    // 錨を選ぶと現在時刻は 1573年1月1日（年月日粒度）へ同期する。
    renderPanel(makeStore({ active: true }), { dispatchEdit: (i) => intents.push(i) });
    fireEvent.click(screen.getByTestId('anchor-row-a2'));
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '尾張国' },
    });
    fireEvent.click(screen.getByTestId('save-button'));

    expect(intents).toHaveLength(1);
    expect(intents[0]!.editTime.granularity).toBe('year');
    expect(intents[0]!.editTime).toEqual(timePointYear(1573));
  });

  it('保存の対象に種別ラベル・参照名・作業メモが含まれる（設計書 §C.6 の「保存の対象」）', () => {
    const intents: PropertyEditIntent[] = [];
    renderPanel(storeAt(timePointYear(1200)), { dispatchEdit: (i) => intents.push(i) });

    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel), {
      target: { value: '国' },
    });
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.referenceNameLabel), {
      target: { value: '出界百科: 国' },
    });
    fireEvent.change(screen.getByTestId('detail-doc-textarea'), {
      target: { value: '本文' },
    });
    fireEvent.click(screen.getByTestId('save-button'));

    // **1 回の押下で 1 つの取り消し単位**（N-46: 保存の契機が 2 つに割れていた）。
    expect(intents).toHaveLength(1);
    expect(intents[0]!.attributes.kindLabel).toBe('国');
    expect(intents[0]!.attributes.referenceName).toBe('出界百科: 国');
    expect(intents[0]!.attributes.detailDocument).toBe('本文');
  });

  it('作業メモに専用の保存ボタンは無い（N-46 を揃えた結果）', () => {
    renderPanel(storeAt(timePointYear(1200)));
    expect(screen.getByTestId('detail-doc-textarea')).toBeInTheDocument();
    expect(screen.queryByTestId('detail-doc-save')).not.toBeInTheDocument();
  });
});

describe('増分 2 — 編集時刻バッジと保存ボタンの文言が行き先どおりに変わる', () => {
  it('①その年に錨がある ⇒ 上書きと書いてある', () => {
    renderPanel(makeStore({ active: true }));
    fireEvent.click(screen.getByTestId('anchor-row-a1')); // 1560 へ同期
    expect(screen.getByTestId('save-button')).toHaveTextContent('1560年の錨を上書き保存');
    expect(screen.getByTestId('edit-time-badge')).toHaveAttribute('data-plan', 'overwrite');
  });

  it('②その年に錨が無い ⇒ 新しく作ると書いてある', () => {
    renderPanel(storeAt(timePointYear(1200)));
    expect(screen.getByTestId('save-button')).toHaveTextContent('1200年に錨を作成して保存');
    expect(screen.getByTestId('edit-time-badge')).toHaveAttribute('data-plan', 'newAnchor');
    expect(screen.getByTestId('edit-time-badge-note')).toHaveTextContent('歴史の錨を新しく作成します');
  });

  it('B776: 「閲覧のみ」のときは、編集・作成すると言わない', () => {
    renderPanel(makeStore({ active: true, mode: 'view' }));
    fireEvent.click(screen.getByTestId('anchor-row-a1')); // 1560 へ同期
    expect(screen.getByTestId('edit-time-badge-note')).toHaveTextContent('1560年の歴史の錨を表示しています');
  });

  it('③月日つきの時点 ⇒ その日に新しく作ると書いてあり、その時点のまま渡す（B257）', () => {
    const intents: PropertyEditIntent[] = [];
    const at = timePointYearMonthDay(5080, 12, 31);
    renderPanel(storeAt(at), { dispatchEdit: (i) => intents.push(i) });
    expect(screen.getByTestId('save-button')).toHaveTextContent('5080年12月31日に錨を作成して保存');
    expect(screen.getByTestId('edit-time-badge')).toHaveAttribute('data-plan', 'newAnchor');
    expect(screen.queryByTestId('save-disabled-reason')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '尾張国' } });
    fireEvent.click(screen.getByTestId('save-button'));
    expect(intents.map((i) => i.editTime)).toEqual([at]);
  });

  it('④その年に地物が無い ⇒ 素性欄そのものが案内文になり、保存列は出ない', () => {
    // 実アプリでは時刻が動くと選択が外れるので、この状態は現在は到達しにくいが、「押せないなら
    // 理由を必ず表示する」規則を素性欄側で固定しておく（増分 5 の裁定 3 で「読むだけでも選べる」
    // になると到達しやすくなる）。
    const store = makeStore({ active: true });
    render(
      <PropertyPanel
        store={store}
        featureLookup={{ featureAt: () => null }}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    // 地物が解決できないとパネルは案内文になる（現行の振る舞い）。
    expect(screen.getByTestId('property-guidance')).toBeInTheDocument();
    expect(screen.queryByTestId('save-button')).not.toBeInTheDocument();
  });
});

describe('増分 2 — 打ちかけの内容は、時間を動かしても黙って消えない（N-04）', () => {
  it('名前を打ちかけて時間を動かすと確認が出て、下書きは残る', () => {
    const store = storeAt(timePointYear(1200));
    renderPanel(store);

    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '打ちかけ' },
    });
    act(() => {
      store.getState().setCurrentTime(timePointYear(1500), TIME_CHANGE_SOURCE.NumericJump);
    });

    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('打ちかけ');
  });

  it('「元の場所へ戻る」で、打っていた年へ戻って続きが打てる', () => {
    const store = storeAt(timePointYear(1200));
    renderPanel(store);
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '打ちかけ' },
    });
    act(() => {
      store.getState().setCurrentTime(timePointYear(1500), TIME_CHANGE_SOURCE.NumericJump);
    });

    fireEvent.click(screen.getByTestId('draft-discard-confirm-cancel'));
    expect(store.getState().currentTime).toEqual(timePointYear(1200));
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('打ちかけ');
  });

  it('「捨てる」で、移った先の姿へ作り直される', () => {
    const store = storeAt(timePointYear(1200));
    renderPanel(store);
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '打ちかけ' },
    });
    act(() => {
      store.getState().setCurrentTime(timePointYear(1500), TIME_CHANGE_SOURCE.NumericJump);
    });

    fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('織田領');
  });

  it('同じ年のまま地物が居なくなったときは、［元の場所に戻る］を押せなくして理由を言う（バグ狩り 1-5）', () => {
    // 月の付いた年で名前を入力しかけ、時間軸の右クリックで同じ年に終了させたケース。戻る先が
    // 「いまの年」そのものなので、押しても何も起きず板だけが残っていた。
    const store = storeAt(timePointYearMonth(1600, 5));
    // 終わらせると錨が入れ替わる（編集対象の同一性が変わる）。
    const snap = createAnchorSnapshot([], createVertexStore([]));
    const endedSeries: AnchorSeries = {
      entries: [
        createAnchorEntry(createAnchor(asAnchorId('z1'), snap), timePointYearMonthDay(1560, 1, 1), timePointYearMonth(1600, 5)),
      ],
    };
    const panel = (present: boolean) => (
      <PropertyPanel
        store={store}
        featureLookup={{ featureAt: (id) => (present && id === fA ? featureA() : null) }}
        anchorLookup={
          present
            ? anchorLookup
            : { anchorSeriesOf: () => endedSeries, existenceIndex: () => existenceIndexOfSeries(cal, [endedSeries]) }
        }
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />
    );
    const { rerender } = render(panel(true));
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '打ちかけ' },
    });
    rerender(panel(false));

    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeDisabled();
    expect(screen.getByTestId('draft-discard-confirm-cancel-blocked')).toHaveTextContent(
      PROPERTY_STRINGS.draftDiscardKeepUnavailable,
    );
    // 捨てる手は残る。
    expect(screen.getByTestId('draft-discard-confirm-confirm')).toBeEnabled();
  });

  it('別の時点で打っていて、その時点に地物が居ないときも、［元の場所に戻る］を押せなくして理由を言う（B156）', () => {
    // 1200 年で入力しかけ、1500 年へ移動した。現在の 1500 年には地物が存在するが、戻り先の 1200
    // 年には存在しない（戻っても板が再表示されるだけ）。
    const store = storeAt(timePointYear(1200));
    render(
      <PropertyPanel
        store={store}
        featureLookup={{
          featureAt: () => featureA(),
          featureAtTime: (_id, time) => (time.year === 1200 ? null : featureA()),
        }}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '打ちかけ' },
    });
    act(() => {
      store.getState().setCurrentTime(timePointYear(1500), TIME_CHANGE_SOURCE.NumericJump);
    });

    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeDisabled();
    expect(screen.getByTestId('draft-discard-confirm-cancel-blocked')).toHaveTextContent(
      PROPERTY_STRINGS.draftDiscardKeepUnavailable,
    );
    expect(screen.getByTestId('draft-discard-confirm-confirm')).toBeEnabled();
  });

  it('プロジェクトを開き直した後は、同じ id の地物が居ても［元の場所に戻る］を押せなくする（B32）', () => {
    // 読み込みは選択を解除し、読み込み回数を増やす。新しいプロジェクトに同じ id の地物が
    // 存在しても、それは入力していた地物ではないので、戻って続きを入力させない。
    const store = storeAt(timePointYear(1200));
    render(
      <PropertyPanel
        store={store}
        featureLookup={{ featureAt: () => featureA(), featureAtTime: () => featureA() }}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '打ちかけ' },
    });
    // 読み込み回数と選択解除が別の描画に分かれても、出所の回数は打ちかけ時点のまま。
    act(() => {
      store.setState({ projectLoadNonce: store.getState().projectLoadNonce + 1 });
    });
    act(() => {
      store.getState().setActiveFeature(null);
    });

    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeDisabled();
    expect(screen.getByTestId('draft-discard-confirm-cancel-blocked')).toHaveTextContent(
      PROPERTY_STRINGS.draftDiscardKeepProjectLoaded,
    );
    expect(screen.getByTestId('draft-discard-confirm-confirm')).toBeEnabled();
  });

  describe('記録を変える操作は、打ちかけがあれば先に板で聞く（B156）', () => {
    function mountWithStatus() {
      const store = storeAt(timePointYear(1200));
      const draftStatus = new PropertyDraftStatusStore();
      render(
        <PropertyPanel
          store={store}
          featureLookup={featureLookup}
          anchorLookup={anchorLookup}
          editDispatch={{ dispatchEdit: () => {} }}
          calendar={cal}
          ownerLookup={ownerLookup}
          draftStatus={draftStatus}
        />,
      );
      return { store, draftStatus };
    }

    it('B422: 取りやめや古くなった選択解除では、素性と現在時点を変えない', () => {
      const { store, draftStatus } = mountWithStatus();
      const input = screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
      fireEvent.change(input, { target: { value: '打ちかけ' } });
      const before = store.getState();
      const proceed = vi.fn(() => false);
      const ask = () => act(() => {
        expect(draftStatus.askBeforeDeselect(fA, { proceed })).toBe(true);
      });
      ask();
      // 選択も年もまだ動いていないので、［元の場所に戻る］は押せて、閉じるだけ。
      expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeEnabled();
      fireEvent.click(screen.getByTestId('draft-discard-confirm-cancel'));
      expect(proceed).not.toHaveBeenCalled();
      expect(store.getState()).toBe(before);
      expect(input).toHaveValue('打ちかけ');

      ask();
      fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
      expect(proceed).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
      expect(store.getState()).toBe(before);
      expect(input).toHaveValue('打ちかけ');
    });

    // 確認は画面全体を覆うので、開いている間に利用者の次の操作は来ない。先に出ていた別の確認の
    // 続きが届いた場合だけを確認する。開いている確認は書き替えず、届いた操作も進めない。
    it.each(['change', 'deselect'] as const)('確認が開いている間に届いた手は進めず、先の確認もそのまま (%s)', (late) => {
      const { draftStatus } = mountWithStatus();
      const input = screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
      fireEvent.change(input, { target: { value: '打ちかけ' } });
      const first = vi.fn();
      const second = vi.fn(() => true);
      const [firstKept, secondKept] = [vi.fn(), vi.fn()];
      act(() => {
        expect(draftStatus.askBeforeChange(fA, first, { onKept: firstKept })).toBe(true);
      });
      act(() => {
        if (late === 'change') expect(draftStatus.askBeforeChange(fA, second, { onKept: secondKept })).toBe(true);
        else expect(draftStatus.askBeforeDeselect(fA, { proceed: second })).toBe(true);
      });
      expect(screen.getAllByTestId('draft-discard-confirm')).toHaveLength(1);
      // 進めないことを、頼んだ側へその場で知らせる。知らせないと、止めて待っている側が待ち続ける。
      expect(secondKept).toHaveBeenCalledTimes(late === 'change' ? 1 : 0);
      fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
      expect(firstKept).not.toHaveBeenCalled();
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).not.toHaveBeenCalled();
    });

    it.each([false, true])('答えの時点の照合に落ちたら、入力を残して続きも走らせない (通る: %s)', (passes) => {
      const { draftStatus } = mountWithStatus();
      const input = screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
      fireEvent.change(input, { target: { value: '打ちかけ' } });
      const proceed = vi.fn();
      const validate = vi.fn(() => passes);
      act(() => {
        expect(draftStatus.askBeforeChange(fA, proceed, { validateBeforeDiscard: validate })).toBe(true);
      });
      expect(validate).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
      expect(validate).toHaveBeenCalledOnce();
      expect(proceed).toHaveBeenCalledTimes(passes ? 1 : 0);
      expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
      if (passes) expect(input).not.toHaveValue('打ちかけ');
      else {
        expect(input).toHaveValue('打ちかけ');
        expect(draftStatus.get()).toBe(fA);
      }
    });

    it.each([false, true])('B423: 続ける手が断られたら入力を残す (通る: %s)', (passes) => {
      const { draftStatus } = mountWithStatus();
      const input = screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
      fireEvent.change(input, { target: { value: '打ちかけ' } });
      const proceed = vi.fn(() => passes);
      act(() => {
        expect(draftStatus.askBeforeChange(fA, proceed, { keepDraftIfRefused: true })).toBe(true);
      });
      fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
      expect(proceed).toHaveBeenCalledOnce();
      expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
      if (passes) expect(input).not.toHaveValue('打ちかけ');
      else expect(input).toHaveValue('打ちかけ');
    });

    it('打ちかけが無ければ止めない', () => {
      const { draftStatus } = mountWithStatus();
      const proceed = vi.fn();
      expect(draftStatus.askBeforeChange(fA, proceed)).toBe(false);
      expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    });

    it('打ちかけがあれば板を出して止め、［破棄する］を選んだときだけ操作が走る', () => {
      const { draftStatus } = mountWithStatus();
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
        target: { value: '打ちかけ' },
      });
      const proceed = vi.fn();
      let stopped = false;
      act(() => {
        stopped = draftStatus.askBeforeChange(fA, proceed);
      });
      expect(stopped).toBe(true);
      expect(proceed).not.toHaveBeenCalled();
      expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
      expect(proceed).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    });

    it('確認が出ている間も、打ちかけの持ち主は元の地物のまま（終了の確認が数える）', () => {
      const { store, draftStatus } = mountWithStatus();
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
        target: { value: '打ちかけ' },
      });
      act(() => {
        store.getState().setActiveFeature(fB);
      });
      expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
      expect(draftStatus.get()).toBe(fA);
      fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
      expect(draftStatus.get()).toBeNull();
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('武田領');
    });

    it('［元の場所に戻る］を選ぶと操作は走らず、打ちかけは残る', () => {
      const { draftStatus } = mountWithStatus();
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
        target: { value: '打ちかけ' },
      });
      const proceed = vi.fn();
      act(() => {
        draftStatus.askBeforeChange(fA, proceed);
      });
      fireEvent.click(screen.getByTestId('draft-discard-confirm-cancel'));
      expect(proceed).not.toHaveBeenCalled();
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('打ちかけ');
    });
  });

  it('打ちかけが無ければ確認は出ない（連拍で邪魔にならない）', () => {
    const store = storeAt(timePointYear(1200));
    renderPanel(store);
    act(() => {
      store.getState().setCurrentTime(timePointYear(1500), TIME_CHANGE_SOURCE.NumericJump);
    });
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
  });
});

describe('下位領域の右の欄は、下位領域の歴史の錨を出す（設計書 §C.6 / 裁定 §N-15 / B58-3a）', () => {
  // 記録の置き場は下位領域も自分の系列だけ（技術方針 §6.15）。上位領域の歴史の錨を借りない。
  const fChild = asFeatureId('child');
  const fParent = asFeatureId('parent');
  const vChild = ['child-v1', 'child-v2', 'child-v3'].map(asVertexId);
  const vertexStore = () => createVertexStore(vChild.map((id, i) => createVertex(id, createCoordinate(1 + (i === 1 ? 1 : 0), 1 + (i === 2 ? 1 : 0)))));

  function childNamed(name: string): Feature {
    return createLeafFeature(fChild, createBasicAttributes(name, 0, 9999), color, createShape([createTerritoryRing(asRingId('child-r'), vChild)]), { parentId: fParent });
  }

  /** 上位領域: 0 年から（2000 年に改名）。下位領域: 0 年に現れ、1200 年に改名。どちらも自分の系列を持つ。 */
  function root(): DomainProject {
    const parentAt = (year: number, name: string) =>
      createAnchorEntry(
        createAnchor(
          asAnchorId(`parent-${String(year)}`),
          createAnchorSnapshot(
            [createAggregateFeature(fParent, createBasicAttributes(name, 0, 9999), color)],
            createVertexStore([]),
          ),
        ),
        timePointYear(year),
        null,
      );
    const childAt = (year: number, name: string) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`p${String(year)}`), createAnchorSnapshot([childNamed(name)], vertexStore())),
        timePointYear(year),
        null,
      );
    return {
      histories: [
        { featureId: fParent, series: { entries: [parentAt(0, 'デーレ共和国'), parentAt(2000, 'デーレ連邦')] } },
        { featureId: fChild, series: { entries: [childAt(0, 'アアウェン州'), childAt(1200, '北アアウェン州')] } },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
  }

  /** ホスト（`SidebarContent`）と同じく、根から自分の系列を引く口。 */
  function renderChildPanel(time: TimePoint, options: { readonly withIntervalEditor?: boolean } = {}) {
    const store = createSessionStore<DomainProject>({
      initialDomain: root(),
      initial: { mode: EDIT_MODE.Edit, activeFeature: fChild, currentTime: time },
    });
    const anchorLookup: AnchorSeriesLookup = {
      anchorSeriesOf: (id) => store.getState().domain.histories.find((h) => h.featureId === id)?.series ?? null,
      governingSeriesOf: (id, at) => resolveGoverningSeries(store.getState().domain, id, at, cal),
      existenceIndex: () => existenceIndexOf(store.getState().domain.histories, cal),
    };
    render(
      <PropertyPanel
        store={store}
        featureLookup={{
          featureAt: (id) =>
            featuresAt(store.getState().domain, store.getState().currentTime).find((f) => f.id === id) ?? null,
        }}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        {...(options.withIntervalEditor === true
          ? { anchorIntervalDispatch: intervalSpy().dispatch }
          : {})}
        calendar={cal}
        ownerLookup={ownerLookupFromMap(new Map(vChild.map((id) => [id, fChild])))}
      />,
    );
    return store;
  }

  it('錨の欄に下位領域の錨が全部出て、上位領域の錨は出ない', () => {
    renderChildPanel(timePointYear(1200));
    expect(screen.getByTestId('anchor-row-p0')).toBeInTheDocument();
    expect(screen.getByTestId('anchor-row-p1200')).toBeInTheDocument();
    expect(screen.queryByTestId('anchor-row-parent-2000')).not.toBeInTheDocument();
  });

  it('行に差分の文が出る（N-45）', () => {
    renderChildPanel(timePointYear(1200));
    expect(screen.getByTestId('anchor-diff-p1200')).toHaveTextContent('名前の変更');
  });

  it('保存の行き先は下位領域の歴史の錨で判定する', () => {
    // 1200 年には下位領域の錨がある ⇒ 上書き。2000 年は上位領域にだけ錨がある ⇒ 新設。
    const store = renderChildPanel(timePointYear(1200));
    expect(screen.getByTestId('edit-time-badge')).toHaveAttribute('data-plan', 'overwrite');
    act(() => store.getState().setCurrentTime(timePointYear(2000), TIME_CHANGE_SOURCE.NumericJump));
    expect(screen.getByTestId('edit-time-badge')).toHaveAttribute('data-plan', 'newAnchor');
  });

  it('錨の無い年では、増える保存量の概算を添える（設計書 §A.3）', () => {
    renderChildPanel(timePointYear(1500));
    expect(screen.getByTestId('edit-time-badge')).toHaveAttribute('data-plan', 'newAnchor');
    expect(screen.getByTestId('edit-time-badge-note')).toHaveTextContent('ファイルが');
    expect(screen.getByTestId('edit-time-badge-note')).toHaveTextContent('KB');
  });

  it('存続期間のエディタを出す（下位領域も自分の歴史の錨を直せる）', () => {
    renderChildPanel(timePointYear(1200), { withIntervalEditor: true });
    expect(screen.getByTestId('anchor-interval-p1200')).toBeInTheDocument();
  });

  it('B58・B31: 下位領域で「この年に歴史の錨を作成」を押すと、錨の一覧に行が 1 つ増える', () => {
    const store = renderChildPanel(timePointYear(1500));
    expect(screen.getAllByTestId(/^anchor-row-/)).toHaveLength(2);
    // Ctrl+K と同じ確定（その年の姿をそのまま新しい錨にする編集案）。
    const at = timePointYear(1500);
    const before = store.getState().domain;
    const feature = featuresAt(before, at).find((f) => f.id === fChild)!;
    const next = applyEditProposal(before, createEditProposal(fChild, at, { feature, vertices: [] }), cal);
    act(() => store.getState().applyCommandResult(next, createCommandResult({})));
    expect(screen.getAllByTestId(/^anchor-row-/)).toHaveLength(3);
    expect(screen.getByTestId('edit-time-badge')).toHaveAttribute('data-plan', 'overwrite');
  });
});

// 増分 2 の手直し A1 / A6 — 保存の「効く範囲」を押す前に見せる。
//
// 錨は「その時点の全体の写し」なので、いま見ている年より後ろの錨は **直す前の値の写し**
// を持っている。保存はその写しも「次にその属性が本当に変わる錨」まで引き継ぐので、
// **どこまで効くのかを押す前に文字で出す**（設計書 §D.3 の「危険と打ち消し方」）。
describe('PropertyPanel — 保存の効く範囲を押す前に見せる（A1 / A6）', () => {
  const fC = asFeatureId('C');
  const vC = asVertexId('C-v');
  const OLD = createPointFeature(
    fC,
    createBasicAttributes('旧名', 0, 0),
    createColorInfo(false, '#111111', '#222222', '#333333'),
    vC,
  );
  const RENAMED = createPointFeature(
    fC,
    createBasicAttributes('別の名前', 0, 0),
    createColorInfo(false, '#111111', '#222222', '#333333'),
    vC,
  );

  /** 0 年（旧名）・2000 年（旧名の写し）・3000 年（旧名の写し）・4000 年（本当の改名）。 */
  function carrySeries(): AnchorSeries {
    const withOld = createAnchorSnapshot([OLD], createVertexStore([]));
    const withNew = createAnchorSnapshot([RENAMED], createVertexStore([]));
    return {
      entries: [
        createAnchorEntry(createAnchor(asAnchorId('c0'), withOld), timePointYear(0), null),
        createAnchorEntry(createAnchor(asAnchorId('c2000'), withOld), timePointYear(2000), null),
        createAnchorEntry(createAnchor(asAnchorId('c3000'), withOld), timePointYear(3000), null),
        createAnchorEntry(createAnchor(asAnchorId('c4000'), withNew), timePointYear(4000), null),
      ],
    };
  }

  const carryLookup: AnchorSeriesLookup = {
    anchorSeriesOf: (id) => (id === fC ? carrySeries() : null),
    existenceIndex: () => existenceIndexOfSeries(cal, [carrySeries()]),
  };
  const carryFeatureLookup: FeatureLookup = { featureAt: (id) => (id === fC ? OLD : null) };

  function renderCarry(currentYear: number) {
    const store = createSessionStore<Record<string, never>>({
      initialDomain: {},
      initial: {
        mode: EDIT_MODE.Edit,
        activeFeature: fC,
        currentTime: timePointYear(currentYear),
      },
    });
    render(
      <PropertyPanel
        store={store}
        featureLookup={carryFeatureLookup}
        anchorLookup={carryLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    return store;
  }

  it('改名すると、後ろの錨のうち書き換わるものがボタンに出る', () => {
    renderCarry(1000);
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '新名' },
    });
    const label = screen.getByTestId('save-button').textContent ?? '';
    expect(label).toContain('1000年に錨を作成して保存');
    expect(label).toContain('2000年');
    expect(label).toContain('3000年');
    // 本当に別の名前になっている 4000 年は書き換えない。
    expect(label).not.toContain('4000年');
  });

  it('「この姿がいつまで続くか」を出す（引き継ぎが済んだあとの姿で見る）', () => {
    renderCarry(1000);
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '新名' },
    });
    expect(screen.getByTestId('save-effect-range')).toHaveTextContent('4000年まで続きます');
  });

  it('この先ずっと同じ姿なら、その行は出さない（保存列を太らせない）', () => {
    renderCarry(4500); // 4000 年より後ろ。これ以降に姿が変わる錨は無い。
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: 'さらに新しい名前' },
    });
    expect(screen.queryByTestId('save-effect-range')).not.toBeInTheDocument();
  });

  it('値を変えていないときは保存を押せず、代わりの一手を出す（A6 / GPT#6）', () => {
    renderCarry(1000);
    expect(screen.getByTestId('save-button')).toBeDisabled();
    expect(screen.getByTestId('save-no-change-note')).toHaveTextContent('値が変更されていません');
    expect(screen.getByTestId('save-no-change-note')).toHaveTextContent('錨だけは作成できます。');
    expect(screen.getByTestId('save-no-change-note').title).toContain('1000年に錨を作成');
  });

  it('値を変えていないだけの知らせは、誤りの赤い段落（save-reason）にしない（B597）', () => {
    renderCarry(1000);
    expect(screen.getByTestId('save-no-change-note')).toHaveClass('property-panel__save-note', { exact: true });
  });

  it('上書きになる年では、代わりの一手に「錨を作る」を出さない（起きないことを言わない）', () => {
    renderCarry(2000);
    expect(screen.getByTestId('save-button')).toBeDisabled();
    expect(screen.getByTestId('save-no-change-note')).toHaveTextContent('値が変更されていません。');
    expect(screen.getByTestId('save-no-change-note')).not.toHaveTextContent('作成');
  });
});

// 増分 2 の手直し A4 — 打ちかけ（N-04）の状態機械。
//
// 旧版の穴は 3 つあった（反証 F3 / GPT#2）。
//   (a) 確認 UI が「地物が解決できたとき」の枝の中にあり、**選択が外れる経路では出なかった**。
//   (b) 「汚れている」を「種とも、いまの確定済みの姿とも違う」で定義していたので、
//       移動先の確定値がたまたま打ちかけと同じだと、確認なしで意図が消えた。
//   (c) 確認が出ているあいだ、背後の編集（存続期間・削除・保存）が止まっていなかった。
describe('PropertyPanel — 打ちかけの状態機械（A4 / N-04）', () => {
  function renderWithDraft() {
    const store = makeStore({ active: true });
    render(
      <PropertyPanel
        store={store}
        featureLookup={featureLookup}
        anchorLookup={anchorLookup}
        editDispatch={{ dispatchEdit: () => {} }}
        anchorIntervalDispatch={intervalSpy().dispatch}
        calendar={cal}
        ownerLookup={ownerLookup}
        onDeleteFeature={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('anchor-row-a1'));
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '打ちかけ' },
    });
    return store;
  }

  it('(a) 選択が外れて素性欄が案内文になっても、確認は描かれる', () => {
    const store = renderWithDraft();
    act(() => {
      store.getState().clearSelection();
    });
    expect(screen.getByTestId('property-guidance')).toBeInTheDocument();
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
  });

  it('(b) 移動先の確定値がたまたま打ちかけと同じでも、意図は黙って消えない', () => {
    // 100 年で「Alpha → Beta」と入力し、移動先 200 年の確定名が **たまたま Beta** の場合。旧版は
    // 「いまの確定済みの姿と同じ」を理由に確認を出さず、「100 年に Beta を保存する」という
    // 意図だけが通知なく消えていた（GPT#2）。
    const fZ = asFeatureId('Z');
    const vZ = asVertexId('Z-v');
    const alpha = createPointFeature(fZ, createBasicAttributes('Alpha', 0, 0), color, vZ);
    const beta = createPointFeature(fZ, createBasicAttributes('Beta', 0, 0), color, vZ);
    const store = createSessionStore<Record<string, never>>({
      initialDomain: {},
      initial: { mode: EDIT_MODE.Edit, activeFeature: fZ, currentTime: timePointYear(100) },
    });
    const emptySnap = createAnchorSnapshot([], createVertexStore([]));
    const emptySeries: AnchorSeries = {
      entries: [
        createAnchorEntry(createAnchor(asAnchorId('z1'), emptySnap), timePointYear(100), timePointYear(200)),
        createAnchorEntry(createAnchor(asAnchorId('z2'), emptySnap), timePointYear(200), null),
      ],
    };
    render(
      <PropertyPanel
        store={store}
        featureLookup={{
          featureAt: (id) =>
            id !== fZ ? null : store.getState().currentTime.year < 200 ? alpha : beta,
        }}
        anchorLookup={{
          anchorSeriesOf: () => emptySeries,
          existenceIndex: () => existenceIndexOfSeries(cal, [emptySeries]),
        }}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: 'Beta' },
    });
    act(() => {
      store.getState().setCurrentTime(timePointYear(200), TIME_CHANGE_SOURCE.NumericJump);
    });
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
  });

  it('(c) 確認が出ているあいだは、保存・存続期間・削除がすべて止まる', () => {
    const store = renderWithDraft();
    act(() => {
      store.getState().setCurrentTime(timePointYear(1590), TIME_CHANGE_SOURCE.NumericJump);
    });
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('save-button')).toBeDisabled();
    // 存続期間のエディタは丸ごと出ない（押す先が無い）。
    expect(screen.queryByTestId('anchor-interval-a1')).not.toBeInTheDocument();
    // 地物の削除ボタンは押せない。
    expect(within(screen.getByTestId('delete-feature')).getByRole('button')).toBeDisabled();
  });

  it('(c) 確認は素性欄の外に、画面全体を覆う確認として出て、焦点を中に持つ', () => {
    const store = renderWithDraft();
    act(() => {
      store.getState().setCurrentTime(timePointYear(1590), TIME_CHANGE_SOURCE.NumericJump);
    });
    const dialog = screen.getByTestId('draft-discard-confirm');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('draft-discard-confirm-backdrop')).toBeInTheDocument();
    expect(dialog).toHaveFocus();
    // 素性欄が隠れても（名前の入力の間など）確認は隠れない。
    expect(screen.getByTestId('property-panel')).not.toContainElement(dialog);
    fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
  });

  it('鍵を「読むだけ」にすると、打ちかけは黙って捨てられる（K-5）', () => {
    // store.setMode は一時状態として選択も捨てる。だから素性欄は案内文になるが、
    // **確認は出さない**（利用者自身が閉じた操作なので、聞く相手がいない）。
    const store = renderWithDraft();
    act(() => {
      store.getState().setMode(EDIT_MODE.View);
    });
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    // 開け直して同じ地物を選び直しても、古い打ちかけは復活しない。
    act(() => {
      store.getState().setMode(EDIT_MODE.Edit);
      store.getState().setActiveFeature(fA);
    });
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('織田領');
  });

  it('(d) 確認の本文に内部 id を出さない（U-1）', () => {
    const nameless = createPointFeature(
      asFeatureId('N'),
      createBasicAttributes('', 0, 0),
      color,
      asVertexId('N-v'),
    );
    const store = createSessionStore<Record<string, never>>({
      initialDomain: {},
      initial: { mode: EDIT_MODE.Edit, activeFeature: asFeatureId('N') },
    });
    render(
      <PropertyPanel
        store={store}
        featureLookup={{ featureAt: (id) => (id === asFeatureId('N') ? nameless : null) }}
        anchorLookup={{ anchorSeriesOf: () => seriesFor(), existenceIndex: () => existenceIndexOfSeries(cal, [seriesFor()]) }}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    expect(screen.getByTestId('property-title-name')).toHaveTextContent(
      PROPERTY_STRINGS.unnamedFeature,
    );
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
      target: { value: '打ちかけ' },
    });
    act(() => {
      store.getState().setCurrentTime(timePointYear(1590), TIME_CHANGE_SOURCE.NumericJump);
    });
    const confirm = screen.getByTestId('draft-discard-confirm');
    expect(confirm).toHaveTextContent(PROPERTY_STRINGS.unnamedFeature);
    expect(confirm.textContent ?? '').not.toContain('N');
  });
});

// 増分 2 の手直し B3 — 「続く」行は系列そのものから出し、穴を隠さない
// （設計 C4 / 反証 F7 / バグ狩り #7）。旧版は「錨表に出している並び」の先頭と末尾しか
// 見ていなかったので、途中で存在しない期間があっても 1 本に見せていた。
describe('PropertyPanel — 「続く」行は穴を隠さない（B3）', () => {
  const fH = asFeatureId('H');
  const vH = asVertexId('H-v');
  const featureH = createPointFeature(fH, createBasicAttributes('穴あき', 0, 0), color, vH);

  function holedSeries(): AnchorSeries {
    const snap = createAnchorSnapshot([featureH], createVertexStore([]));
    return {
      entries: [
        createAnchorEntry(createAnchor(asAnchorId('h1'), snap), timePointYear(0), timePointYear(2000)),
        createAnchorEntry(createAnchor(asAnchorId('h2'), snap), timePointYear(3000), null),
      ],
    };
  }

  it('途中に存在しない期間があると 2 区間で出る', () => {
    const store = createSessionStore<Record<string, never>>({
      initialDomain: {},
      initial: { mode: EDIT_MODE.Edit, activeFeature: fH, currentTime: timePointYear(0) },
    });
    render(
      <PropertyPanel
        store={store}
        featureLookup={{ featureAt: (id) => (id === fH ? featureH : null) }}
        anchorLookup={{
          anchorSeriesOf: () => holedSeries(),
          existenceIndex: () => existenceIndexOfSeries(cal, [holedSeries()]),
        }}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    const value = screen.getByTestId('existence-value');
    expect(value).toHaveTextContent('0年 → 2000年');
    expect(value).toHaveTextContent('3000年 → 継続中');
  });
});

// バグ狩り 2026-11-08 の 1-3: 月の付いた時点で終了させた地物の右の欄が、月を落として年だけを
// 表示していた。
describe('存在しない年の言い方は、月の付いた時点を月まで言う（バグ狩り 1-3）', () => {
  const tile = leafTile('a', 0, 0, 10, 10);
  const series: AnchorSeries = {
    entries: [
      {
        anchor: anchorOf('a-1000', [tile.feature], tile.vertices),
        start: timePointYear(1000),
        end: timePointYearMonth(1500, 5),
      },
    ],
  };

  it('終わった時点が 1500年5月なら、「1500年で終わっています」と言わない', () => {
    const store = createSessionStore<Record<string, never>>({
      initialDomain: {},
      initial: {
        mode: EDIT_MODE.Edit,
        activeFeature: fid('a'),
        currentTime: timePointYearMonth(1500, 7),
      },
    });
    render(
      <PropertyPanel
        store={store}
        featureLookup={{ featureAt: () => null }}
        anchorLookup={{ anchorSeriesOf: () => series, existenceIndex: () => existenceIndexOfSeries(cal, [series]) }}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookup}
      />,
    );
    expect(screen.getByTestId('end-here-state')).toHaveTextContent('1500年5月');
    expect(screen.getByTestId('property-absent-year')).toHaveTextContent('1500年7月');
  });
});

// B191: 上位領域がその年に存在しないとき、右の欄の上位領域の欄は最上位と表示する。地物の引き方は合成
// ルート（`shell/SidebarContent.tsx` の `featureLookupOf`）と同じく、いま見ている年の状態から引く。
describe('PropertyPanel — その年に存在しない上位領域（B191）', () => {
  const root = b191Root();
  function renderAt(year: number) {
    const store = createSessionStore<Record<string, never>>({
      initialDomain: {},
      initial: { mode: EDIT_MODE.Edit, activeFeature: B191_CHILD, currentTime: timePointYear(year) },
    });
    const sliceAt = (time: TimePoint) => effectiveStateAt(root, time, cal).features;
    render(
      <PropertyPanel
        store={store}
        featureLookup={{
          featureAt: (id) => sliceAt(store.getState().currentTime).find((f) => f.id === id) ?? null,
          featureAtTime: (id, time) => sliceAt(time).find((f) => f.id === id) ?? null,
        }}
        anchorLookup={{
          anchorSeriesOf: (id) => root.histories.find((h) => h.featureId === id)?.series ?? null,
          existenceIndex: () => existenceIndexOf(root.histories, cal),
        }}
        editDispatch={{ dispatchEdit: () => {} }}
        calendar={cal}
        ownerLookup={ownerLookupFromMap(new Map())}
      />,
    );
  }

  it('上位領域が存在しない年は、上位領域の欄が最上位', () => {
    renderAt(B191_ABSENT_YEAR);
    expect(screen.getByTestId('parent-value')).toHaveTextContent(PROPERTY_STRINGS.parentNone);
  });

  it('上位領域が戻った年は、上位領域の欄に上位領域の名前が出る', () => {
    renderAt(B191_RETURNED_YEAR);
    expect(screen.getByTestId('parent-value')).toHaveTextContent(B191_PARENT_NAME);
  });
});
