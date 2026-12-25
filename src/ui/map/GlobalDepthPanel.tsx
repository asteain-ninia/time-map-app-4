// オプションバーの常設枠に表示階層レベルの部品を配置し、セッションのストアに接続する。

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
 * FR-42 / FR-43 の表示階層レベル（深度）パネルである。U34 の {@link GlobalDepthControl} を
 * マウントし、現在のセッションストアの displayControl スライスに接続する（教訓 5.7 の合成ルート結線
 * 漏れへの対応）。ストアの setGlobalDepth・setDisplayFocus・setFocusDepth・setFocusEmphasize・
 * clearDisplayFocus および resolveDisplayFor は既に実装されており、この UI だけが未接続だった。
 * これはかつての FR-12 経度シフトと同じ状況である。
 *
 * 真の値はストアの `displayControl`（グローバル深度 N と個別フォーカス M）である。
 * ウィジェットはこれを表示し、表示解決処理が参照するのと同じストアアクションを通じて操作を伝える
 * （単一の真実源、教訓 5.29）。深度やフォーカスの書き込みは `displayControl` を丸ごと置き換える。
 * 描画の購読は既にこれに応じて再描画し（App の「s.displayControl === prevDisplay」ガード）、
 * buildCommittedFeatures もここから再導出する。そのため、スライダーを動かすと別の処理経路を経ずに
 * 地物の集約や展開が行われる。FR-42 の非干渉の原則により、この軸はモード・ツール・選択状態を
 * 変更しない。
 *
 * スライダーの上限は、現在の歴上点で有効な面情報から成る実際の階層構造に対する最大の導出可能な深度
 * （U08 の maxDerivedDepth）である。したがって実際の階層が上限に反映される。
 * 個別フォーカスは現在の選択中地物を対象とする（FR-43「選択中地物」）。
 */
export function GlobalDepthPanel(props: {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
}): JSX.Element {
  const { store } = props;
  const displayControl = useStore(store, (s) => s.displayControl);
  const domain = useStore(store, (s) => s.domain);
  const currentTime = useStore(store, (s) => s.currentTime);
  const activeFeature = useStore(store, (s) => s.activeFeature);

  // スライダーの上限。現在の歴上点における実際の面情報の階層から導出できる最大の深度（FR-42 /
  // FR-38）。`(domain, currentTime)` をキーにキャッシュする。
  // 構造や時間の変更では再導出されるが、深度やフォーカスだけの変更では再導出されない（教訓 5.3）。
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
  // 選択中の地物に個別フォーカスを適用する。現在の個別フォーカス深度 M でその縦方向領域を掘り下げ、
  // 強調表示も有効にする（FR-43 / FR-82）。その後、利用者は強調の切り替え、M の調整、解除ができる。
  // 選択状態はその時点のストアから直接読む（教訓 5.6）。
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
