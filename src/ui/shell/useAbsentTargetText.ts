// UI layer (U20 / shell): 自前の対象欄を持つ道具が、選んだまま存在しない年の地物を言う口（B158）。
//
// 上の帯（`ToolOptionBar`）は対象欄を `describeAbsent` で作る。所属変更・結ぶ・分割・穴あけ・輪郭は対象欄を
// 自分で押し込むので、同じ言い方（`EDIT_TOOL_STRINGS.targetAbsent`）を **この 1 本**から借りる（教訓 5.44）。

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
 * `featureId` が **現在の年に存在しなければ**「（この年には存在しません）」の文を返す。存在する・
 * 渡されていない・取得先が無いときは null。ツールが保持していた対象を参照できなくなったときも、
 * 対象を手放した後も、選択中の地物（`activeFeature`）をもとに判定・表示する。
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
