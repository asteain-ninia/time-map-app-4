// オプションバーの常設枠に表示階層レベルの部品を配置し、セッションのストアに接続する。

import { useCallback, useMemo } from 'react';
import { useStore } from 'zustand';
import { resolveFocusTarget } from './focus-target';
import { createSessionStore } from '../state/store';
import { featuresAt } from '../live-lookup';
import { GlobalDepthControl } from './index';
import { maxDepthOf } from './depth-limit';
import type { DomainRoot } from '../consistency-context';

/**
 * {@link GlobalDepthControl} をセッションストアの `displayControl` につなぐ。スライダーの
 * 上限は、いまの歴上点の実際の階層から求める（{@link maxDepthOf}）。深さを変えても、
 * モード・ツール・選択は変えない（FR-42）。
 */
export function GlobalDepthPanel(props: {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
}): JSX.Element {
  const { store } = props;
  const displayControl = useStore(store, (s) => s.displayControl);
  const domain = useStore(store, (s) => s.domain);
  const currentTime = useStore(store, (s) => s.currentTime);
  const activeFeature = useStore(store, (s) => s.activeFeature);

  // 構造か歴上点が変わったときだけ求め直す。
  const maxDepth = useMemo(
    () => maxDepthOf(featuresAt(domain, currentTime)),
    [domain, currentTime],
  );

  // 選択中の地物の短い名前（無ければ id）。未選択なら null。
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
  // 選択中の地物に、いまの深さと強調を適用する（FR-43・FR-82）。
  const onApplyFocus = useCallback((): void => {
    const s = store.getState();
    if (s.activeFeature === null ||
        resolveFocusTarget(s.activeFeature, featuresAt(s.domain, s.currentTime)).label === null) return;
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
      activeFeatureNonArea={focusTarget.nonArea === true}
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
