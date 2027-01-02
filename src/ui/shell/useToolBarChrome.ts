// ツールの案内・断り・確定のボタンを、オプションバーへ出す。ツール名と対象は `ToolOptionBar` が出す。
//
// 確定欄にはボタンが 2 つしか入らないので、［確定］［キャンセル］以外は設定欄に入れる。

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';

import type { OptionBarCommitButton, OptionBarStore } from './option-bar';

const NO_UNSUBSCRIBE = (): void => {
  /* 帯が渡されていない ⇒ 代も無い */
};

/** オプションバーが空に戻された回数。変わったら中身を入れ直す。 */
export function useOptionBarEpoch(optionBar: OptionBarStore | undefined): number {
  return useSyncExternalStore(
    (onChange) => (optionBar === undefined ? NO_UNSUBSCRIBE : optionBar.subscribeOwner(onChange)),
    () => optionBar?.epoch() ?? 0,
    () => optionBar?.epoch() ?? 0,
  );
}

export interface ToolBarChromeOptions {
  readonly optionBar: OptionBarStore | undefined;
  /** そのツールがツールバーを使ってよい状態か（有効になっていて、パネルやモーダルが出ていない）。 */
  readonly active: boolean;
  /** 設定欄へ差し込む部品の id（道具ごとに固有）。 */
  readonly slotId: string;
  /** 次の一手。断りの文があれば、案内の代わりにそれを渡す。 */
  readonly nextStep: string | null;
  /** {@link nextStep} が断りか。枠に入り切らない断りは、全文を地図の上に出す。 */
  readonly nextStepIsRefusal: boolean;
  /** 確定欄（176px）。［○○を確定］［キャンセル］の 2 つまで。 */
  readonly commit: readonly OptionBarCommitButton[];
  /** 設定欄へ差し込む残りの操作（［1 つ戻す］［クリア］など）。無ければ null。 */
  readonly extras: ReactNode;
}

export function useToolBarChrome(options: ToolBarChromeOptions): void {
  const { optionBar, active, slotId, nextStep, nextStepIsRefusal, commit, extras } = options;
  // 帯が持ち直されたら入れ直す（下の effect の依存に入れる）。
  const epoch = useOptionBarEpoch(optionBar);
  // 書いた人の印。空に戻すのは、自分が最後に書いたときだけにする。
  const writerRef = useRef<object>({});

  // 空に戻すのは後片付けで行う。effect の本体で空にすると、使っていないツールが、使っているツールの
  // 中身を消す。
  //
  // 後片付けは遅れることがあり、そのときは次のツールがもう中身を入れているので、自分が最後に
  // 書いたときだけ消す。
  useEffect(() => {
    if (optionBar === undefined || !active) return;
    const writer = writerRef.current;
    optionBar.setNextStep(nextStep, [], writer, nextStepIsRefusal);
    optionBar.setCommit(commit, writer);
    return () => {
      optionBar.clearChromeIfMine(writer);
    };
  }, [optionBar, active, nextStep, nextStepIsRefusal, commit, epoch]);

  useEffect(() => {
    if (optionBar === undefined || !active || extras === null) return;
    return optionBar.registerOptionSlot(slotId, extras);
  }, [optionBar, active, slotId, extras, epoch]);
}

/** オプションバーの対象欄に、ツールの対象を出す。空に戻す条件は {@link useToolBarChrome} と同じ。 */
export function useToolBarTarget(options: {
  readonly optionBar: OptionBarStore | undefined;
  /** そのツールがツールバーを使ってよい状態か（有効かどうかの判定はツールごとに違う）。 */
  readonly active: boolean;
  /** 段階表示（「手順 n/総数」）。無ければ null。 */
  readonly stage: string | null;
  /** 対象の名前。掴んでいなければ null（器が「（未選択）」を出す）。 */
  readonly targetName: string | null;
}): void {
  const { optionBar, active, stage, targetName } = options;
  const epoch = useOptionBarEpoch(optionBar);
  const writerRef = useRef<object>({});
  useEffect(() => {
    if (optionBar === undefined || !active) return;
    const writer = writerRef.current;
    optionBar.setTarget(stage, targetName, writer);
    return () => {
      optionBar.clearTargetIfMine(writer);
    };
  }, [optionBar, active, stage, targetName, epoch]);
}
