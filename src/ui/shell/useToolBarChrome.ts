// UI 層（U20 / shell）: 手順のある道具の案内・断り・確定のボタンを、オプションバーへ出す（設計書 §C.4・§B.5）。
//
// 地図の上に浮かせると、地図のクリックを奪う。オプションバーの確定欄（176px）に置き、どの道具でも同じ場所にする（U-10）。
// 確定欄にはボタンが 2 つしか入らないので（1 つ 60px 以上。U-8）、［確定］［キャンセル］以外は設定欄に入れる。
//
// 帯の持ち主は `ToolOptionBar` で、この hook は道具名と対象以外の 3 区画だけを埋める。`ToolOptionBar` の `claim` は、道具が
// 替わると帯を空に戻すので、前の道具の確定ボタンは残らない（教訓 5.2）。

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';

import type { OptionBarCommitButton, OptionBarStore } from './option-bar';

/** 何も購読しないときの解除（`useSyncExternalStore` は関数を要求する）。 */
const NO_UNSUBSCRIBE = (): void => {
  /* 帯が渡されていない ⇒ 代も無い */
};

/**
 * オプションバーの世代を購読する。オプションバーが差し替えられると中身が空になるため、世代が変わったら再設定する。
 * 再設定する effect の依存配列に使う。
 */
export function useOptionBarEpoch(optionBar: OptionBarStore | undefined): number {
  return useSyncExternalStore(
    (onChange) => (optionBar === undefined ? NO_UNSUBSCRIBE : optionBar.subscribeOwner(onChange)),
    () => optionBar?.epoch() ?? 0,
    () => optionBar?.epoch() ?? 0,
  );
}

export interface ToolBarChromeOptions {
  readonly optionBar: OptionBarStore | undefined;
  /** その道具が帯を使ってよい局面か（構えていて、板やモーダルが出ていない）。 */
  readonly active: boolean;
  /** 設定欄へ差し込む部品の id（道具ごとに固有）。 */
  readonly slotId: string;
  /**
   * 「次の一手」（1fr）。**拒否理由の文があればそれを表示する**（設計書 §C.4: 拒否理由が出たらその
   * 文がそのまま次の一手に置き換わる）。呼び出し側で解決してから渡す。
   */
  readonly nextStep: string | null;
  /** {@link nextStep} が操作への断りか。枠に入り切らない断りは、全文を地図の上に出す。 */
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

  // 空に戻すのは、effect の本体ではなく後片付けで行う。道具のコントローラは全部が同時にマウントされているので、本体に
  // 「構えていなければ空に戻す」と書くと、構えていない道具が、構えている道具の中身を消す（教訓 5.68）。React は全部の
  // 後片付けを終えてから effect を走らせるので、後片付けなら、木の中の順番によらず、前の道具が空にしてから次の道具が
  // 入れる。
  //
  // ただし、道具は `activeTool` が外れた後に effect の中で自分の状態を畳むので、後片付けが 1 コミット遅れることがある。
  // そのときは次の持ち主がもう中身を入れているので、何もしない。
  useEffect(() => {
    if (optionBar === undefined || !active) return;
    const writer = writerRef.current;
    optionBar.setNextStep(nextStep, [], writer, nextStepIsRefusal);
    optionBar.setCommit(commit, writer);
    return () => {
      optionBar.clearChromeIfMine(writer);
    };
    // `epoch` を依存に入れ、帯が持ち直されたら入れ直す。後片付けは「代」では守れない。入れ直した側は新しい代を覚える
    // ので、降りるときに、次の持ち主の中身を消してしまう。だから書いた人の印で見る。
  }, [optionBar, active, nextStep, nextStepIsRefusal, commit, epoch]);

  useEffect(() => {
    if (optionBar === undefined || !active || extras === null) return;
    return optionBar.registerOptionSlot(slotId, extras);
    // 設定欄の差し込みも同じ理由で世代を参照する（`reset()` は印ごと消すので、押し直さないと［1 つ
    // 戻す］が帯から消えたままになる）。
  }, [optionBar, active, slotId, extras, epoch]);
}

/**
 * 帯の対象欄（240px）に、道具の対象を出す（`ToolOptionBar` の `TOOLS_WITH_OWN_TARGET`）。段階の表示と対象の名前は、道具
 * ごとに違うので引数で受ける。
 *
 * 空に戻すのは後片付けで行い、自分が最後に書いたときだけにする。帯が持ち直されたら入れ直す。理由は上の
 * {@link useToolBarChrome} と同じである（教訓 5.68）。
 */
export function useToolBarTarget(options: {
  readonly optionBar: OptionBarStore | undefined;
  /** その道具が帯を使ってよい局面か（構えているかの判定は道具ごとに違う）。 */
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
