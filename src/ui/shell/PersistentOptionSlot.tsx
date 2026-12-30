// オプションバーの設定欄へ、部品を常設で差し込む。描画するものは無い。
//
// ツールの枠（`registerOptionSlot`）へ入れると、ツールを持ち替えた瞬間に消える。

import { useEffect, type ReactNode } from 'react';

import type { OptionBarStore } from './option-bar';

export interface PersistentOptionSlotProps {
  readonly optionBar: OptionBarStore;
  /** 並び順を決める id（`option-bar.ts` の並び順キー）。 */
  readonly id: string;
  readonly children: ReactNode;
}

export function PersistentOptionSlot(props: PersistentOptionSlotProps): null {
  const { optionBar, id, children } = props;
  useEffect(
    () => optionBar.registerPersistentSlot(id, children),
    [optionBar, id, children],
  );
  return null;
}
