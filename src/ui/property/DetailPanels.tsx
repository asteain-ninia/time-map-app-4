// 開いている詳細パネルの全部。別々の地物のパネルを同時に開け、押したパネルが手前に出る。

import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

import type { FeatureId } from '../../domain/ids';

import { ZOrder } from '../shell/z-order';

import type { FeatureLookup } from './contracts';
import type { DetailValues } from './derived-values';
import { DetailPanel } from './DetailPanel';
import type { DetailPanelsState } from './detail-panels';

export interface DetailPanelsProps {
  readonly state: DetailPanelsState;
  readonly featureLookup: FeatureLookup;
  /** 作業メモを引く。無ければ空文字。 */
  readonly detailDocumentOf: (featureId: FeatureId) => string;
  readonly onClose: (id: string) => void;
  /** 記録から計算した値を、描画のたびに引く。省略すると、その行を出さない。 */
  readonly valuesOf?: (featureId: FeatureId) => DetailValues;
  /**
   * 年か設定が変わったら描き直すための購読先。App は年の変化では描き直さないので、購読しないと、
   * 年を動かして存在しなくなった地物のパネルが残る。単体テストでは省略できる。
   */
  readonly liveStore?: DetailPanelsLiveStore;
}

/** {@link DetailPanelsProps.liveStore} の形。zustand の StoreApi がそのまま入る。 */
export interface DetailPanelsLiveStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getState: () => { readonly currentTime: unknown; readonly projectSettings: unknown };
}

const NO_LIVE_SNAPSHOT = { currentTime: null, projectSettings: null } as const;
const NO_LIVE_STORE: DetailPanelsLiveStore = {
  subscribe: () => () => {},
  getState: () => NO_LIVE_SNAPSHOT,
};

export function DetailPanels(props: DetailPanelsProps): JSX.Element {
  const {
    state,
    featureLookup,
    detailDocumentOf,
    onClose,
  } = props;

  // 値は使わず、変わったら描き直すためだけに購読する。
  const live = props.liveStore ?? NO_LIVE_STORE;
  useSyncExternalStore(live.subscribe, () => live.getState().currentTime);
  useSyncExternalStore(live.subscribe, () => live.getState().projectSettings);

  // `ZOrder` は書き換わるオブジェクトなので、版の番号を進めて描き直す。
  const zorder = useMemo(() => new ZOrder(), []);
  const [, bump] = useState(0);

  for (const panel of state.panels) zorder.add(panel.id);

  const handleFocus = useCallback(
    (id: string) => {
      zorder.bringToFront(id);
      bump((n) => n + 1);
    },
    [zorder],
  );

  return (
    <div className="detail-panels" data-testid="detail-panels">
      {state.panels.map((panel) => {
        const feature = featureLookup.featureAt(panel.featureId);
        if (feature === null) return null;
        return (
          <DetailPanel
            key={panel.id}
            id={panel.id}
            feature={feature}
            detailDocument={detailDocumentOf(panel.featureId)}
            values={props.valuesOf?.(panel.featureId)}
            initialPosition={panel.position}
            zIndex={zorder.indexOf(panel.id) + 1}
            onFocusPanel={handleFocus}
            onClose={onClose}
          />
        );
      })}
    </div>
  );
}
