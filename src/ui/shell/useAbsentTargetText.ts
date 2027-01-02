// 対象欄を独自に描画するツールで、いまの年に存在しない対象を示す文言。`ToolOptionBar` と同じ
// 表現にする。

import { useMemo } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
import type { SessionStore } from '../state/store';

import { EDIT_TOOL_STRINGS } from './strings';

export type DescribeAbsent<S> = (
  domain: S,
  time: TimePoint,
  featureId: FeatureId,
) => { readonly name: string | null } | null;

/**
 * `featureId` が現在の年に存在しなければ「（この年には存在しません）」の文言、それ以外は null。
 * 対象を外した後も、選択中の地物をもとに表示する。
 */
export function useAbsentTargetText<S>(
  store: StoreApi<SessionStore<S>>,
  describeAbsent: DescribeAbsent<S> | undefined,
  ownId: FeatureId | null,
): string | null {
  const domain = useStore(store, (s) => s.domain);
  const time = useStore(store, (s) => s.currentTime);
  const activeFeature = useStore(store, (s) => s.activeFeature);
  const id = ownId ?? activeFeature;
  return useMemo(() => {
    if (describeAbsent === undefined || id === null) return null;
    const absent = describeAbsent(domain, time, id);
    return absent === null ? null : EDIT_TOOL_STRINGS.targetAbsent(absent.name);
  }, [describeAbsent, domain, time, id]);
}
