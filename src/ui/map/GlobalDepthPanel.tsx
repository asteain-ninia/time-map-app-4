// オプションバーの常設の枠の、表示階層レベルの部品。セッションの店に結ぶ。

import { useCallback, useMemo } from 'react';
import { useStore } from 'zustand';
import { resolveFocusTarget } from './focus-target';
import { createSessionStore } from '../state/store';
import { featuresAt } from '../live-lookup';
import { GlobalDepthControl } from './index';
import { buildForest } from '../../domain/hierarchy/forest';
import { maxDerivedDepth } from '../../domain/hierarchy/depth';
import { FEATURE_KIND } from '../../domain/feature';
import type { DomainRoot } from '../consistency-context';

/**
 * FR-42 / FR-43 表示階層レベル (深度) panel: mounts the U34 {@link GlobalDepthControl}
 * bound to the LIVE session store's displayControl slice (教訓 5.7 合成ルートの結線漏れ
 * — the store's setGlobalDepth / setDisplayFocus / setFocusDepth / setFocusEmphasize /
 * clearDisplayFocus and resolveDisplayFor were all implemented; only this UI was
 * missing, exactly like FR-12 経度シフト once was).
 *
 * The truth is the store's `displayControl` (グローバル深度 N + 個別フォーカス M); the
 * widget renders it and reports intent through the SAME store actions the display
 * resolution reads (単一真実源, 教訓 5.29). A depth/focus write swaps `displayControl`
 * wholesale, which the render subscription already redraws on (App line「s.displayControl
 * === prevDisplay」guard) and buildCommittedFeatures re-derives from, so a slider move
 * rolls features up / expands them with no second pipeline. FR-42 非干渉: this axis
 * never touches mode/tool/selection.
 *
 * The slider's upper bound is the LIVE forest's max derivable depth (U08
 * maxDerivedDepth over the area features effective now), so it reflects the actual
 * hierarchy; 個別フォーカス targets the current selection (FR-43「選択中地物」).
 */
export function GlobalDepthPanel(props: {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
}): JSX.Element {
  const { store } = props;
  const displayControl = useStore(store, (s) => s.displayControl);
  const domain = useStore(store, (s) => s.domain);
  const currentTime = useStore(store, (s) => s.currentTime);
  const activeFeature = useStore(store, (s) => s.activeFeature);

  // The slider's upper bound: the maximum derivable depth over the LIVE area forest at
  // the current time (FR-42 / FR-38). Memoized on (domain, currentTime) — a structural
  // or time change re-derives it; a pure depth/focus change does not (教訓 5.3).
  const maxDepth = useMemo(() => {
    const areas = featuresAt(domain, currentTime).filter(
      (f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Aggregate,
    );
    return maxDerivedDepth(buildForest(areas));
  }, [domain, currentTime]);

  // The focus target's short label (name→id fallback), or null when nothing is selected.
  const focusTarget = useMemo(
    () =>
      resolveFocusTarget(
        activeFeature === null ? null : (activeFeature as unknown as string),
        activeFeature === null ? [] : featuresAt(domain, currentTime),
      ),
    [activeFeature, domain, currentTime],
  );

  const onGlobalDepth = useCallback(
    (depth: number): void => {
      store.getState().setGlobalDepth(depth);
    },
    [store],
  );
  // Apply 個別フォーカス onto the selected feature: deep-dive its 縦方向領域 at the
  // current per-focus depth M AND emphasize it (FR-43 / FR-82). The user can then
  // toggle emphasis / adjust M / clear. Reads the live selection fresh (教訓 5.6).
  const onApplyFocus = useCallback((): void => {
    const s = store.getState();
    if (s.activeFeature === null) return;
    s.setDisplayFocus({
      originId: s.activeFeature,
      depth: s.displayControl.focus.depth,
      emphasize: true,
    });
  }, [store]);
  const onFocusDepth = useCallback(
    (depth: number): void => {
      store.getState().setFocusDepth(depth);
    },
    [store],
  );
  const onEmphasize = useCallback(
    (on: boolean): void => {
      store.getState().setFocusEmphasize(on);
    },
    [store],
  );
  const onClearFocus = useCallback((): void => {
    store.getState().clearDisplayFocus();
  }, [store]);

  return (
    <GlobalDepthControl
      globalDepth={displayControl.globalDepth}
      maxDepth={maxDepth}
      onGlobalDepth={onGlobalDepth}
      activeFeatureLabel={focusTarget.label}
      activeFeatureAbsentAt={focusTarget.absent ? currentTime : null}
      focusActive={displayControl.focus.originId !== null}
      focusDepth={displayControl.focus.depth}
      focusEmphasize={displayControl.focus.emphasize}
      onApplyFocus={onApplyFocus}
      onFocusDepth={onFocusDepth}
      onEmphasize={onEmphasize}
      onClearFocus={onClearFocus}
    />
  );
}
