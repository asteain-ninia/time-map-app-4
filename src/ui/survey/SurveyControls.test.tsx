// U37 — 測量の chrome の操作テスト (FR-14 / FR-15 / FR-16 / FR-05 / FR-109)。
//
// **増分 5a で部品が 2 つに割れた**（アプリバーを 32px 固定にするため）。この検査は
// 両方を一緒に載せて、割る前と同じ振る舞いが残っていることを見る:
//   - `SurveyControls`（アプリバー）: 補助モードの入口（View でも使える ―― editable で
//     ゲートしない）と、確定線の数の隠し観測。
//   - `SurveyMeasurementPanel`（オプションバーの設定欄）: クリア（件数併記・表示条件）、
//     段階ごとの案内、FR-14/16 の読み取り（2 つの距離と 2 つの座標形式）。
//
// 読み取りは `currentMeasurement` をプロジェクトの geoParams の上で LIVE に導出するので、
// 赤道長を変えれば即座に計算し直す（教訓 5.3 / 5.35）。期待値は部品が使うのと **同じ**
// ドメイン関数（measureSurveyPair / formatCoordinate / formatDistanceKm）で作る ――
// 検査が固定するのは結線であって、式の写しではない（単一真実源）。
//
// **座標と表示形式は「座標 ▾」ポップオーバーの中にある**が、パネルは閉じていても DOM に
// 残る作り（`hidden` 属性で隠すだけ）なので、ここでの取得と押下はそのまま通る。
// 「閉じているときに下のクリックを奪わない」は DOM では測れないので E2E が見る（教訓 5.49）。

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createGeoParams } from '../../domain/geo/geo-params';
import { formatCoordinate } from '../../domain/survey/coords-format';
import { measureSurveyPair } from '../../domain/survey/measure';
import { createSessionStore, type SessionStore } from '../state/store';
import { EDIT_MODE } from '../state/session';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';

import { SurveyControls, SurveyMeasurementPanel } from './SurveyControls';
import { SURVEY_STRINGS, formatDistanceKm } from './strings';
import { DEFAULT_SURVEY_STYLE } from './survey-batch';

interface S {
  readonly tag: string;
}

const P1 = { lon: 100, lat: 50 };
const P2 = { lon: 130, lat: 20 };

function mountControls(initialMode: (typeof EDIT_MODE)[keyof typeof EDIT_MODE] = EDIT_MODE.View): {
  store: StoreApi<SessionStore<S>>;
  unmount: () => void;
} {
  const store = createSessionStore<S>({
    initialDomain: { tag: 'd0' },
    initial: { mode: initialMode },
  });
  const utils = render(
    <>
      <SurveyControls store={store} />
      <SurveyMeasurementPanel store={store} />
    </>,
  );
  return { store, unmount: utils.unmount };
}

/** enable → confirm one line P1→P2 through the store (the controller's job). */
function confirmOneLine(store: StoreApi<SessionStore<S>>): void {
  act(() => {
    store.getState().surveyEnable();
    store.getState().surveyClickPoint(P1);
    store.getState().surveyClickPoint(P2);
  });
}

describe('SurveyControls — 測量モードトグル (補助モード, View でも可)', () => {
  it('renders the toggle enabled in View mode and reflects aria-pressed', () => {
    const { store, unmount } = mountControls(EDIT_MODE.View);
    const toggle = screen.getByTestId('survey-toggle');
    expect(toggle).toBeEnabled(); // editable でゲートしない
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveTextContent(SURVEY_STRINGS.modeLabel);
    // BH1-18: ほかの道具と同じ吹き出しで説明する。
    const bubble = screen.getByTestId('tooltip-bubble');
    expect(bubble).toHaveTextContent(SURVEY_STRINGS.modeTooltip);
    expect(toggle.getAttribute('aria-describedby')).toBe(bubble.id);

    fireEvent.click(toggle);
    expect(store.getState().survey.active).toBe(true);
    expect(store.getState().activeTool).toBeNull();
    expect(screen.getByTestId('survey-toggle')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('survey-toggle'));
    expect(store.getState().survey.active).toBe(false);
    unmount();
  });

  it('B406: 描きかけの確認で保留されたら、答えるまで測量は始まらない', () => {
    const { store, unmount } = mountControls(EDIT_MODE.Edit);
    let proceed: (() => void) | null = null;
    const removeGate = store.getState().addDraftGate((p) => {
      proceed = p;
      return true;
    });
    fireEvent.click(screen.getByTestId('survey-toggle'));
    expect(store.getState().survey.active).toBe(false);
    expect(proceed).not.toBeNull();
    act(() => proceed!());
    expect(store.getState().survey.active).toBe(true);
    removeGate();
    unmount();
  });

  it('the toggle OFF keeps the confirmed lines (FR-15 — 解除はクリアではない)', () => {
    const { store, unmount } = mountControls();
    confirmOneLine(store);
    fireEvent.click(screen.getByTestId('survey-toggle')); // OFF
    expect(store.getState().survey.lines).toHaveLength(1);
    unmount();
  });
});

describe('SurveyControls — クリア (FR-15 全消去)', () => {
  it('is hidden when inactive with no lines; shown with the count; clears BOTH slots', () => {
    const { store, unmount } = mountControls();
    expect(screen.queryByTestId('survey-clear')).toBeNull();

    act(() => store.getState().surveyEnable());
    expect(screen.getByTestId('survey-clear')).toHaveTextContent('0');

    confirmOneLine(store);
    act(() => store.getState().surveyClickPoint({ lon: 0, lat: 0 })); // draft
    expect(screen.getByTestId('survey-clear')).toHaveTextContent('1');

    fireEvent.click(screen.getByTestId('survey-clear'));
    const s = store.getState().survey;
    expect(s.lines).toEqual([]);
    expect(s.draft).toBeNull();
    expect(s.active).toBe(true); // クリアは解除ではない
    unmount();
  });

  it('stays visible after survey OFF while lines remain (the FR-15 escape hatch)', () => {
    const { store, unmount } = mountControls();
    confirmOneLine(store);
    act(() => store.getState().surveyDisable());
    expect(screen.getByTestId('survey-clear')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('survey-clear'));
    expect(store.getState().survey.lines).toEqual([]);
    unmount();
  });
});

describe('SurveyControls — ガイド文', () => {
  it('shows guideIdle before the first click and guideAwaitingEnd during a draft', () => {
    const { store, unmount } = mountControls();
    expect(screen.queryByTestId('survey-guide')).toBeNull();

    act(() => store.getState().surveyEnable());
    expect(screen.getByTestId('survey-guide')).toHaveTextContent(
      SURVEY_STRINGS.guideIdle,
    );

    act(() => store.getState().surveyClickPoint(P1));
    expect(screen.getByTestId('survey-guide')).toHaveTextContent(
      SURVEY_STRINGS.guideAwaitingEnd,
    );
    unmount();
  });
});

describe('SurveyControls — 読取パネル (FR-14 距離 / FR-16 度分秒+十進)', () => {
  const geo = createGeoParams(
    DEFAULT_PROJECT_SETTINGS.equatorLengthKm,
    DEFAULT_PROJECT_SETTINGS.flattening,
  );

  it('shows BOTH distances for the most recent confirmed line', () => {
    const { store, unmount } = mountControls();
    confirmOneLine(store);

    const m = measureSurveyPair(P1, P2, geo);
    expect(screen.getByTestId('survey-eq-distance')).toHaveTextContent(
      formatDistanceKm(m.equirectangularKm),
    );
    expect(screen.getByTestId('survey-gc-distance')).toHaveTextContent(
      formatDistanceKm(m.greatCircleKm),
    );
    unmount();
  });

  it('増分 8C / N-52: 距離のラベルに地図の線と同じ色・線種の下線（凡例）が付く。距離の文字列は変わらない', () => {
    const { store, unmount } = mountControls();
    confirmOneLine(store);

    const eq = screen.getByTestId('survey-legend-eq');
    const gc = screen.getByTestId('survey-legend-gc');
    // 凡例は自分の距離のラベルそのもの（どちらの距離の線かが並びで分かる）。
    expect(screen.getByTestId('survey-eq-distance')).toContainElement(eq);
    expect(screen.getByTestId('survey-gc-distance')).toContainElement(gc);
    expect(eq.textContent).toBe(SURVEY_STRINGS.equirectangularShort);
    expect(gc.textContent).toBe(SURVEY_STRINGS.greatCircleShort);
    // 正距円筒＝実線、大円＝破線。色・太さ・刻みは描画の style と同じ値を変数で渡す。
    expect(eq.dataset['dash']).toBe('solid');
    expect(gc.dataset['dash']).toBe('dashed');
    expect(eq.classList.contains('survey-controls__legend--dashed')).toBe(false);
    expect(gc.classList.contains('survey-controls__legend--dashed')).toBe(true);
    expect(eq.style.getPropertyValue('--survey-legend-color')).toBe(
      DEFAULT_SURVEY_STYLE.equirectangularStroke,
    );
    expect(gc.style.getPropertyValue('--survey-legend-color')).toBe(
      DEFAULT_SURVEY_STYLE.greatCircleStroke,
    );
    const [dash, gap] = DEFAULT_SURVEY_STYLE.greatCircleDashPx;
    expect(gc.style.getPropertyValue('--survey-legend-dash')).toBe(`${String(dash)}px`);
    expect(gc.style.getPropertyValue('--survey-legend-period')).toBe(
      `${String(dash! + gap!)}px`,
    );
    expect(gc.style.getPropertyValue('--survey-legend-width')).toBe(
      `${String(DEFAULT_SURVEY_STYLE.lineWidthPx)}px`,
    );
    // 指を載せるとどちらの線かが読める。
    expect(eq.getAttribute('title')).toBe(SURVEY_STRINGS.legendEquirectangular);
    expect(gc.getAttribute('title')).toBe(SURVEY_STRINGS.legendGreatCircle);
    // 距離の文字列は凡例を足す前と同じ形（「正距円筒: 1,234.56 km」）。
    const eqText = screen.getByTestId('survey-eq-distance').textContent ?? '';
    expect(eqText.startsWith(`${SURVEY_STRINGS.equirectangularShort}: `)).toBe(true);
    expect(eqText).toMatch(/: [0-9,]+[.][0-9]{2} km$/);
    unmount();
  });

  it('shows the endpoints in BOTH forms by default (FR-16 両形式)', () => {
    const { store, unmount } = mountControls();
    confirmOneLine(store);

    const start = formatCoordinate(P1);
    const end = formatCoordinate(P2);
    expect(screen.getByTestId('survey-start-dms')).toHaveTextContent(start.latDms);
    expect(screen.getByTestId('survey-start-dms')).toHaveTextContent(start.lonDms);
    expect(screen.getByTestId('survey-start-decimal')).toHaveTextContent(
      start.latDecimal,
    );
    expect(screen.getByTestId('survey-start-decimal')).toHaveTextContent(
      start.lonDecimal,
    );
    expect(screen.getByTestId('survey-end-dms')).toHaveTextContent(end.latDms);
    expect(screen.getByTestId('survey-end-decimal')).toHaveTextContent(
      end.lonDecimal,
    );
    unmount();
  });

  it('the DMS / decimal switch narrows the display (UI-local state)', () => {
    const { store, unmount } = mountControls();
    confirmOneLine(store);

    fireEvent.click(screen.getByTestId('survey-format-dms'));
    expect(screen.getByTestId('survey-start-dms')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-start-decimal')).toBeNull();

    fireEvent.click(screen.getByTestId('survey-format-decimal'));
    expect(screen.queryByTestId('survey-start-dms')).toBeNull();
    expect(screen.getByTestId('survey-start-decimal')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('survey-format-both'));
    expect(screen.getByTestId('survey-start-dms')).toBeInTheDocument();
    expect(screen.getByTestId('survey-start-decimal')).toBeInTheDocument();
    unmount();
  });

  it('re-derives the distances when the equator length changes (FR-05 / FR-109 即時反映)', () => {
    const { store, unmount } = mountControls();
    confirmOneLine(store);

    const before = screen.getByTestId('survey-eq-distance').textContent;
    act(() => store.getState().updateProjectSetting('equatorLengthKm', 20000));

    const m = measureSurveyPair(
      P1,
      P2,
      createGeoParams(20000, DEFAULT_PROJECT_SETTINGS.flattening),
    );
    expect(screen.getByTestId('survey-eq-distance')).toHaveTextContent(
      formatDistanceKm(m.equirectangularKm),
    );
    expect(screen.getByTestId('survey-eq-distance').textContent).not.toBe(before);
    unmount();
  });

  it('第6工程 B2: 測量ONで読取パネルは即・常設マウント（未計測は — placeholder）', () => {
    // 未計測でも測量 ON と同時に読み取りが載る（ジェスチャの途中で生えない）。
    // **増分 5a 以降、これは「帯の段が増えない」ためではない** ―― 帯は高さ 40px 固定で、
    // 何を入れても地図は動かない。いま残っている理由は「1 回目のクリックの直後に
    // 部品が生えて、2 回目のクリックの狙いがずれる」を避けることである。
    const { store, unmount } = mountControls();
    act(() => store.getState().surveyEnable());
    expect(screen.getByTestId('survey-readout')).toBeInTheDocument();
    expect(screen.getByTestId('survey-eq-distance')).toHaveTextContent('—');
    expect(screen.getByTestId('survey-start-dms')).toHaveTextContent('—');
    unmount();
  });

  it('shows NO readout while survey is OFF and nothing was measured (教訓 5.18)', () => {
    const { unmount } = mountControls();
    expect(screen.queryByTestId('survey-readout')).toBeNull();
    unmount();
  });
});

describe('SurveyMeasurementPanel — 地図の北の端より上・南の端より下を押したとき（B342）', () => {
  it('［座標］は 90 度を超える緯度を出さず、寄せた先の極の座標を言う。下書きの先も同じ', () => {
    const { store, unmount } = mountControls();
    act(() => {
      store.getState().surveyEnable();
      store.getState().surveyClickPoint({ lon: 10, lat: 93.5 });
      store.getState().surveyUpdateHover({ lon: 20, lat: -90.175 });
    });
    const readout = (): string => screen.getByTestId('survey-readout').textContent ?? '';
    const north = formatCoordinate({ lon: 10, lat: 90 });
    const south = formatCoordinate({ lon: 20, lat: -90 });
    expect(readout()).toContain(north.latDms);
    expect(readout()).toContain(south.latDms);
    act(() => store.getState().surveyClickPoint({ lon: 20, lat: -90.175 }));
    expect(readout()).toContain(south.latDms);
    expect(readout()).not.toContain(formatCoordinate({ lon: 20, lat: -90.175 }).latDms);
    unmount();
  });
});
