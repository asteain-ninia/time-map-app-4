// 地物の詳細パネル（複数開けるフローティングパネル）の開いている一覧と、現在の年での地物の
// 取得方法を持つ hook。地物が現在の年に存在しなくなったときと、プロジェクトを開き直したときに、
// パネルを自動で閉じる。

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

/** HB3-11: base screen position for the first detail panel (later panels cascade). */
const DETAIL_PANEL_BASE_POS = { x: 160, y: 120 };

export interface DetailPanelsHost {
  readonly detailPanels: DetailPanelsState;
  readonly setDetailPanels: Dispatch<SetStateAction<DetailPanelsState>>;
  readonly onOpenDetail: (featureId: FeatureId) => void;
  readonly detailFeatureLookup: PropertyFeatureLookup;
}

export function useDetailPanels(store: ReturnType<typeof createSessionStore<DomainRoot>>): DetailPanelsHost {
  // HB3-11 — feature detail panels (FR-99後段). The U32 DetailPanels + open-panel
  // model existed and were unit-tested, but the property panel's「詳細」button's
  // onOpenDetail was never wired into the composition root, so detail display did
  // nothing (教訓 5.7「ロジックがあっても UI から呼ばれず機能しない」). Hold the open-panels
  // state, open one on the button, mount the panels in the overlay; the document body
  // is an honest empty stub for now (HB3-11 decision; 文書本体保存は別タスク).
  const [detailPanels, setDetailPanels] = useState<DetailPanelsState>(EMPTY_DETAIL_PANELS);
  const onOpenDetail = useCallback(
    (featureId: FeatureId) =>
      setDetailPanels((s) => openPanel(s, featureId, DETAIL_PANEL_BASE_POS)),
    [],
  );
  // HB3-11 review fix: prune detail panels whose feature no longer exists in the LIVE
  // domain — deleted, or swapped away by a file LOAD / NEW project — so a stale panel
  // never lingers as an invisible, un-closable ghost (a missing feature renders null in
  // DetailPanels, so without this the entry could not be closed). Keyed on DOMAIN identity
  // (camera / time set()s are skipped) and returns the SAME state ref when nothing is
  // pruned, so it adds no re-render churn.
  // 増分 8E の手直し（設計適合 S2-3・反証 2-3）: 「在るか」は **いまの年に居るか**（地図と
  // 同じ `featuresAt`）で見て、時刻の変化でも掃除する。系列の有無で見ていたころは、集約地物の
  // 子（自分の系列を持たない）のパネルが関係のない編集のたびに閉じ、年を動かして居なくなった
  // 地物のパネルは閉じずに隠れていた（規則は `keepPanelsPresent` の 1 か所）。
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
  // 増分 8E（設計書 §J.4 の結合点 #12）: **プロジェクトを開き直したら詳細パネルを全部閉じる。**
  // 上のクリーンアップ処理は「その id の地物がドメインから消えたか」で判定するため、**同じ
  // ファイルを開き直す**と id が同じまま残り、前のプロジェクトのパネルが新しいプロジェクトの上に
  // 開いたまま残っていた（実機での調査で確認）。読み込み・新規作成で必ず更新される値
  // （`projectLoadNonce`。一覧が先頭へ戻るのと同じ値）を合図に閉じる。パネルは「前のプロジェクトの
  // 一時状態」であり、開き直しで破棄する対象である（教訓 5.2 全経路で破棄）。
  useEffect(() => {
    let prevNonce = store.getState().projectLoadNonce;
    return store.subscribe(() => {
      const nonce = store.getState().projectLoadNonce;
      if (nonce === prevNonce) return;
      prevNonce = nonce;
      setDetailPanels((s) => (s.panels.length === 0 ? s : EMPTY_DETAIL_PANELS));
    });
  }, [store]);
  // LIVE feature lookup for the detail panels (resolves at the current time, fresh
  // per call — never a stale capture, 教訓 5.6 / 単一真実源 5.29).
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
