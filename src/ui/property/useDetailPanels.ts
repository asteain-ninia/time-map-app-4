// 開いている詳細パネルと、現在の年の地物を取得する方法を管理する。地物が現在の年に
// 存在しなくなったときと、プロジェクトを開いたときに、パネルを閉じる。

import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';
import type { FeatureId } from '../../domain/ids';
import { featuresAt } from '../live-lookup';
import type { FeatureLookup as PropertyFeatureLookup } from './contracts';
import {
  EMPTY_DETAIL_PANELS,
  keepPanelsPresent,
  openPanel,
  type DetailPanelsState,
} from './detail-panels';

/** 最初のパネルの位置。2 枚目からは少しずらす。 */
const DETAIL_PANEL_BASE_POS = { x: 160, y: 120 };

export interface DetailPanelsHost {
  readonly detailPanels: DetailPanelsState;
  readonly setDetailPanels: Dispatch<SetStateAction<DetailPanelsState>>;
  readonly onOpenDetail: (featureId: FeatureId) => void;
  readonly detailFeatureLookup: PropertyFeatureLookup;
}

export function useDetailPanels(store: ReturnType<typeof createSessionStore<DomainRoot>>): DetailPanelsHost {
  const [detailPanels, setDetailPanels] = useState<DetailPanelsState>(EMPTY_DETAIL_PANELS);
  const onOpenDetail = useCallback(
    (featureId: FeatureId) =>
      setDetailPanels((s) => openPanel(s, featureId, DETAIL_PANEL_BASE_POS)),
    [],
  );
  // いまの年に存在しなくなった地物のパネルを閉じる（{@link keepPanelsPresent}）。残すと、
  // 見えないまま閉じられないパネルになる。
  useEffect(() => {
    let prevDomain = store.getState().domain;
    let prevTime = store.getState().currentTime;
    return store.subscribe(() => {
      const { domain, currentTime } = store.getState();
      if (domain === prevDomain && currentTime === prevTime) return;
      prevDomain = domain;
      prevTime = currentTime;
      setDetailPanels((s) =>
        s.panels.length === 0
          ? s
          : keepPanelsPresent(s, new Set(featuresAt(domain, currentTime).map((f) => f.id))),
      );
    });
  }, [store]);
  // プロジェクトを開いたら全部閉じる。同じファイルを開き直すと id が同じなので、上の処理では
  // 閉じない。
  useEffect(() => {
    let prevNonce = store.getState().projectLoadNonce;
    return store.subscribe(() => {
      const nonce = store.getState().projectLoadNonce;
      if (nonce === prevNonce) return;
      prevNonce = nonce;
      setDetailPanels((s) => (s.panels.length === 0 ? s : EMPTY_DETAIL_PANELS));
    });
  }, [store]);
  // 引くたびに、いまの記録と年を読む。
  const detailFeatureLookup = useMemo<PropertyFeatureLookup>(
    () => ({
      featureAt: (featureId) =>
        featuresAt(store.getState().domain, store.getState().currentTime).find(
          (f) => f.id === featureId,
        ) ?? null,
    }),
    [store],
  );
  return { detailPanels, setDetailPanels, onOpenDetail, detailFeatureLookup };
}
