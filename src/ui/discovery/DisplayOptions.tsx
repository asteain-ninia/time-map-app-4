// 表示の設定（オプションバーの「表示 ▾」）。
//
// - 位置は `position: fixed` でアンカーの矩形から出す（帯が `overflow: hidden` なので、中に置くと
//   切れる）。
// - `.display-options__panel[hidden] { display: none }` を消さない。クラスの `display` は
//   `[hidden]` に勝つので、閉じていても左上に残って下のボタンのクリックを奪う。
// - 背面を覆う要素は置かず、document の pointerdown で閉じる。

import { useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { featureDisplayName } from '../../domain/feature';
import { derivedDepths, isDepthUndefined } from '../../domain/hierarchy/depth';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';

import { featuresAt } from '../live-lookup';
import { resolveDisplayFor } from '../map/display-resolution-cache';
import { hiddenReasonUnderFilter } from '../map/filtered-display';
import { DepthNumberInput } from '../shell/DepthNumberInput';
import type { OptionBarStore } from '../shell/option-bar';
import { OptionPopover } from '../shell/OptionPopover';
import type { SessionStore } from '../state/store';

import { FEATURE_KIND_AXIS, kindAxisOf, type FeatureKindAxis } from './axes';
import {
  KIND_LABEL_TOGGLE,
  emphasisActive,
  kindLabelToggleOn,
  OPACITY_MAX,
  OPACITY_MIN,
  type KindLabelToggle,
} from './filter-state';
import { FILTER_STRINGS } from './strings';
import { validateDepthThreshold, validateOpacity } from './validation';
import { HIDDEN_REASON } from './visibility';

/** 不透明度のつまみの刻み（5%）。 */
const OPACITY_STEP = 0.05;

/** 点 / 線 / 面 の 3 行（既存のパネルと同じ順・同じ testid）。 */
const KIND_ROWS: readonly {
  readonly axis: FeatureKindAxis;
  readonly label: string;
  readonly testid: string;
}[] = [
  { axis: FEATURE_KIND_AXIS.Point, label: FILTER_STRINGS.kindPointLabel, testid: 'point' },
  { axis: FEATURE_KIND_AXIS.Line, label: FILTER_STRINGS.kindLineLabel, testid: 'line' },
  { axis: FEATURE_KIND_AXIS.Area, label: FILTER_STRINGS.kindAreaLabel, testid: 'area' },
];

const LABEL_TOGGLES: readonly {
  readonly toggle: KindLabelToggle;
  readonly label: string;
  readonly testid: string;
}[] = [
  { toggle: KIND_LABEL_TOGGLE.Hide, label: FILTER_STRINGS.kindLabelHide, testid: 'hide' },
  { toggle: KIND_LABEL_TOGGLE.Dim, label: FILTER_STRINGS.kindLabelDim, testid: 'dim' },
  {
    toggle: KIND_LABEL_TOGGLE.Emphasize,
    label: FILTER_STRINGS.kindLabelEmphasize,
    testid: 'emphasize',
  },
];

export interface DisplayOptionsProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  readonly onOpenChange?: (open: boolean) => void;
}

export function DisplayOptions<S>(props: DisplayOptionsProps<S>): JSX.Element {
  const { store, getRoot, getTime, onOpenChange } = props;
  const filter = useStore(store, (s) => s.filter);
  const domain = useStore(store, (s) => s.domain);
  const currentTime = useStore(store, (s) => s.currentTime);
  const displayControl = useStore(store, (s) => s.displayControl);
  const activeFeature = useStore(store, (s) => s.activeFeature);
  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);
  // 赤道・0 度・180 度の強調（セッション限りの見え方）。
  const gridEmphasisVisible = useStore(store, (s) => s.gridEmphasisVisible);

  // 開閉状態を管理するのは `OptionPopover`。ここの状態は、開いている間だけ再集計するためのもの。
  const [open, setOpen] = useState(false);

  // 種別は利用者が自由に書く文字列なので、そのときのデータから数える。
  const kindLabels = useMemo<readonly { label: string; count: number }[]>(() => {
    if (!open) return [];
    const counts = new Map<string, number>();
    for (const f of featuresAt(getRoot(), getTime())) {
      const label = f.kindLabel ?? '';
      // 空かどうかは長さで決める。札の無いものは行を作らない。
      if (label.length === 0) continue;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [open, getRoot, getTime, domain, currentTime]);

  /**
   * 選んでいる地物は、表示条件から外れていても地図に描かれる。それを知らせて、条件を緩めるボタンを
   * 出すために使う。
   */
  const hiddenSelection = useMemo(() => {
    if (!open || activeFeature === null) return null;
    const root = getRoot();
    const time = getTime();
    const resolution = resolveDisplayFor(root, time, displayControl);
    const reason = hiddenReasonUnderFilter(resolution, filter, activeFeature);
    if (reason === null) return null;
    const feature =
      resolution.areaFeaturesById.get(activeFeature) ??
      resolution.features.find((f) => f.id === activeFeature);
    if (feature === undefined) return null;
    const rawDepth = derivedDepths(resolution.forest).get(activeFeature);
    const depth =
      rawDepth === undefined || isDepthUndefined(rawDepth) ? null : rawDepth;
    return {
      reason,
      name: featureDisplayName(feature),
      kindLabel: feature.kindLabel ?? '',
      axis: kindAxisOf(feature.kind),
      depth,
    };
  }, [open, activeFeature, getRoot, getTime, domain, currentTime, filter, displayControl]);

  const hiddenCount = useMemo(() => {
    let n = 0;
    for (const override of filter.individual.values()) if (override.hidden) n += 1;
    return n;
  }, [filter.individual]);

  const depthActive = filter.depthThreshold !== null;
  const depthEmphasisActive = filter.emphasizedDepth !== null;
  const anyEmphasis = emphasisActive(filter);

  return (
    <OptionPopover
      label={FILTER_STRINGS.displayMenuLabel}
      buttonTestId="option-display-button"
      panelTestId="option-display-panel"
      buttonClassName="display-options__button"
      panelClassName="display-options__panel"
      ariaLabel={FILTER_STRINGS.displayMenuLabel}
      /* モード・ツール・年・プロジェクトのどれかが変わったら閉じる。 */
      closeKey={`${mode}|${activeTool ?? ''}|${String(currentTime)}|${projectLoadNonce}`}
      /* 中身の行数（種別の一覧）が変わると高さが変わるので、置き場所を測り直す。 */
      measureKey={kindLabels}
      onOpenChange={(open) => {
        setOpen(open);
        onOpenChange?.(open);
      }}
    >
      {() => (
        <section className="display-filter" data-testid="display-filter">
          <h3 className="display-filter__title">{FILTER_STRINGS.sectionTitle}</h3>
          <p className="display-filter__help">{FILTER_STRINGS.sectionHelp}</p>

          {hiddenSelection !== null && (
            <div className="display-filter__hidden-notice" data-testid="display-hidden-notice">
              <p className="display-filter__hidden-title">
                {FILTER_STRINGS.hiddenSelectionTitle}
              </p>
              <p className="display-filter__help">{FILTER_STRINGS.hiddenSelectionBody}</p>
              {hiddenSelection.reason === HIDDEN_REASON.Individual && (
                <button
                  type="button"
                  className="display-filter__relax"
                  data-testid="display-relax-individual"
                  onClick={() => {
                    store.getState().setFeatureHidden(activeFeature!, false);
                  }}
                >
                  {FILTER_STRINGS.relaxIndividualLabel}
                </button>
              )}
              {hiddenSelection.reason === HIDDEN_REASON.KindLabel && (
                <button
                  type="button"
                  className="display-filter__relax"
                  data-testid="display-relax-kind-label"
                  onClick={() => {
                    store
                      .getState()
                      .setKindLabelToggle(
                        hiddenSelection.kindLabel,
                        KIND_LABEL_TOGGLE.Hide,
                        false,
                      );
                  }}
                >
                  {FILTER_STRINGS.relaxKindLabelLabel(hiddenSelection.kindLabel)}
                </button>
              )}
              {hiddenSelection.reason === HIDDEN_REASON.Kind && (
                <button
                  type="button"
                  className="display-filter__relax"
                  data-testid="display-relax-kind"
                  onClick={() => {
                    store.getState().setFilterKindVisible(hiddenSelection.axis, true);
                  }}
                >
                  {FILTER_STRINGS.relaxKindLabel(kindAxisJaLabel(hiddenSelection.axis))}
                </button>
              )}
              {hiddenSelection.reason === HIDDEN_REASON.Depth &&
                hiddenSelection.depth !== null && (
                  <button
                    type="button"
                    className="display-filter__relax"
                    data-testid="display-relax-depth"
                    onClick={() => {
                      store.getState().setFilterDepthThreshold(hiddenSelection.depth);
                    }}
                  >
                    {FILTER_STRINGS.relaxDepthLabel(hiddenSelection.depth)}
                  </button>
                )}
            </div>
          )}

          {/* 種別（FR-40 の札）ごとに 1 行 × 3 トグル（V5(b)）。 */}
          <fieldset className="display-filter__labels" data-testid="display-filter-kind-labels">
            <legend>{FILTER_STRINGS.kindLabelGroupLabel}</legend>
            <p className="display-filter__emphasize-hint">{FILTER_STRINGS.kindLabelGroupHint}</p>
            {kindLabels.length === 0 ? (
              <p className="display-filter__help" data-testid="display-filter-kind-labels-empty">
                {FILTER_STRINGS.kindLabelEmpty}
              </p>
            ) : (
              kindLabels.map((row) => (
                <div
                  key={row.label}
                  className="display-filter__label-row"
                  data-testid={`display-filter-label-row-${row.label}`}
                >
                  <span className="display-filter__label-name" title={row.label}>
                    {row.label}
                  </span>
                  <span className="display-filter__label-count">
                    {FILTER_STRINGS.kindLabelCount(row.count)}
                  </span>
                  {LABEL_TOGGLES.map((t) => (
                    <button
                      key={t.toggle}
                      type="button"
                      className="display-filter__label-toggle"
                      data-testid={`display-filter-label-${t.testid}-${row.label}`}
                      aria-pressed={kindLabelToggleOn(filter, row.label, t.toggle)}
                      onClick={() =>
                        store
                          .getState()
                          .setKindLabelToggle(
                            row.label,
                            t.toggle,
                            !kindLabelToggleOn(filter, row.label, t.toggle),
                          )
                      }
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              ))
            )}
          </fieldset>

          {/* 点 / 線 / 面 の可視軸（既存）。 */}
          <fieldset className="display-filter__kinds">
            <legend>{FILTER_STRINGS.kindGroupLabel}</legend>
            {KIND_ROWS.map((row) => (
              <label
                key={row.axis}
                className="display-filter__kind"
                title={FILTER_STRINGS.kindGroupHint}
              >
                <input
                  type="checkbox"
                  data-testid={`display-filter-kind-${row.testid}`}
                  checked={filter.kindVisible[row.axis]}
                  onChange={(e) =>
                    store.getState().setFilterKindVisible(row.axis, e.target.checked)
                  }
                />
                <span>{FILTER_STRINGS.kindVisibleRowLabel(row.label)}</span>
              </label>
            ))}
          </fieldset>

          {/* 点 / 線 / 面 の強調軸（既存 = G-22）。 */}
          <fieldset className="display-filter__emphasize-kinds">
            <legend>{FILTER_STRINGS.emphasizeKindGroupLabel}</legend>
            {KIND_ROWS.map((row) => (
              <label
                key={row.axis}
                className="display-filter__kind"
                title={FILTER_STRINGS.emphasizeKindGroupHint}
              >
                <input
                  type="checkbox"
                  data-testid={`display-filter-emphasize-${row.testid}`}
                  checked={filter.emphasizedKinds.has(row.axis)}
                  onChange={(e) =>
                    store.getState().setFilterKindEmphasized(row.axis, e.target.checked)
                  }
                />
                <span>{FILTER_STRINGS.kindEmphasizeRowLabel(row.label)}</span>
              </label>
            ))}
            <p className="display-filter__emphasize-hint">{FILTER_STRINGS.emphasizeHint}</p>
          </fieldset>

          <div className="display-filter__depth">
            <label className="display-filter__depth-toggle">
              <input
                type="checkbox"
                data-testid="display-filter-emphasize-depth-toggle"
                checked={depthEmphasisActive}
                onChange={(e) =>
                  store
                    .getState()
                    .setFilterEmphasizedDepth(
                      e.target.checked ? (filter.emphasizedDepth ?? 0) : null,
                    )
                }
              />
              <span>{FILTER_STRINGS.emphasizeDepthLabel}</span>
            </label>
            <DepthNumberInput
              className="display-filter__depth-value"
              testId="display-filter-emphasize-depth"
              ariaLabel={FILTER_STRINGS.emphasizeDepthLabel}
              disabled={!depthEmphasisActive}
              value={filter.emphasizedDepth ?? 0}
              onCommit={(depth) => {
                const valid = validateDepthThreshold(depth);
                if (valid !== null) store.getState().setFilterEmphasizedDepth(valid);
              }}
            />
            <p className="display-filter__depth-hint">{FILTER_STRINGS.emphasizeDepthHint}</p>
          </div>

          {/* 強調の脱出口（既存）。 */}
          <button
            type="button"
            className="display-filter__clear-emphasis"
            data-testid="display-filter-clear-emphasis"
            disabled={!anyEmphasis}
            onClick={() => store.getState().clearAllEmphasis()}
          >
            {FILTER_STRINGS.emphasizeClearAllLabel}
          </button>

          <label className="display-filter__opacity" title={FILTER_STRINGS.opacityHint}>
            <span>
              {FILTER_STRINGS.opacityLabel}: {filter.opacity.toFixed(2)}
            </span>
            <input
              type="range"
              data-testid="display-filter-opacity"
              aria-label={FILTER_STRINGS.opacityLabel}
              min={OPACITY_MIN}
              max={OPACITY_MAX}
              step={OPACITY_STEP}
              value={filter.opacity}
              onChange={(e) => {
                const opacity = validateOpacity(Number(e.target.value));
                if (opacity !== null) store.getState().setFilterOpacity(opacity);
              }}
            />
          </label>

          {/* 階層深度で隠す（既存。FR-42 の「畳む」とは別概念）。 */}
          <div className="display-filter__depth">
            <label className="display-filter__depth-toggle">
              <input
                type="checkbox"
                data-testid="display-filter-depth-toggle"
                checked={depthActive}
                onChange={(e) =>
                  store
                    .getState()
                    .setFilterDepthThreshold(
                      e.target.checked ? (filter.depthThreshold ?? 0) : null,
                    )
                }
              />
              <span>{FILTER_STRINGS.depthLabel}</span>
            </label>
            <DepthNumberInput
              className="display-filter__depth-value"
              testId="display-filter-depth"
              ariaLabel={FILTER_STRINGS.depthLabel}
              disabled={!depthActive}
              value={filter.depthThreshold ?? 0}
              onCommit={(depth) => {
                const valid = validateDepthThreshold(depth);
                if (valid !== null) store.getState().setFilterDepthThreshold(valid);
              }}
            />
            <p className="display-filter__depth-hint">{FILTER_STRINGS.depthHint}</p>
          </div>

          {/* 個別非表示の一括再表示（既存。👁 と対になる出口）。 */}
          <button
            type="button"
            className="display-filter__show-all"
            data-testid="display-filter-show-all"
            disabled={hiddenCount === 0}
            onClick={() => store.getState().showAllHiddenFeatures()}
          >
            {FILTER_STRINGS.showAllHiddenLabel(hiddenCount)}
          </button>

          {/* 緯経線グリッドの強調。地物の表示条件とは別で、「強調をすべて解除」では外れない。
             保存しない。 */}
          <fieldset className="display-filter__grid" data-testid="display-filter-grid">
            <legend>{FILTER_STRINGS.gridGroupLabel}</legend>
            <label className="display-filter__kind" title={FILTER_STRINGS.gridEmphasisHint}>
              <input
                type="checkbox"
                data-testid="display-filter-grid-emphasis"
                checked={gridEmphasisVisible}
                onChange={(e) => store.getState().setGridEmphasisVisible(e.target.checked)}
              />
              <span>{FILTER_STRINGS.gridEmphasisLabel}</span>
            </label>
            <p className="display-filter__emphasize-hint">{FILTER_STRINGS.gridEmphasisHint}</p>
          </fieldset>
        </section>
      )}
    </OptionPopover>
  );
}

/** 点 / 線 / 面 の軸の日本語（緩めるボタンの文言に使う）。 */
function kindAxisJaLabel(axis: FeatureKindAxis): string {
  switch (axis) {
    case FEATURE_KIND_AXIS.Point:
      return FILTER_STRINGS.kindPointLabel;
    case FEATURE_KIND_AXIS.Line:
      return FILTER_STRINGS.kindLineLabel;
    case FEATURE_KIND_AXIS.Area:
      return FILTER_STRINGS.kindAreaLabel;
  }
}

/**
 * 「表示 ▾」をオプションバーへ常設で差し込む（描画するものは無い）。
 *
 * ツールの枠（`registerOptionSlot`）へ入れると、ツールを持ち替えた瞬間に中身が空に戻って消える。
 */
export function DisplayOptionsSlot<S>(props: {
  readonly store: StoreApi<SessionStore<S>>;
  readonly optionBar: OptionBarStore;
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  readonly onOpenChange?: (open: boolean) => void;
}): null {
  const { store, optionBar, getRoot, getTime, onOpenChange } = props;
  useEffect(
    () =>
      optionBar.registerPersistentSlot(
        'display',
        <DisplayOptions<S>
          store={store}
          getRoot={getRoot}
          getTime={getTime}
          {...(onOpenChange ? { onOpenChange } : {})}
        />,
      ),
    [optionBar, store, getRoot, getTime, onOpenChange],
  );
  return null;
}
