// 素性欄が「いま打ちかけを抱えている地物」を外へ知らせる細い口（増分 4 の手直し B11）。
//
// **なぜ要るか**: 一覧のその場編集（F2 / ダブルクリック）は素性欄とまったく同じ
// 保存の 1 本を通る。ところが素性欄がその地物の名前を打ちかけているとき、一覧から
// 別の名前を書き込むと **打ちかけが黙って上書きされる**（素性欄は「対象が変わった」と
// 判定しないので、N-04 の確認も出ない）。
//
// 打ちかけを持っているのは素性欄なので、確認を出す責任も素性欄にある。一覧は
// 「いま打ちかけを抱えているのはこの地物だ」だけを聞いて、**自分では書き込まずに
// 理由を返す**（K-5 の趣旨: 一時状態を黙って失わせない）。
//
// `ledger-focus.ts` と同じ形の極小 pub/sub である。状態は 1 つだけ
// 持つ（購読者が後から現れても読めるように、これだけは値を保持する）。

import type { AnchorId, FeatureId } from '../../domain/ids';
import type { AnchorSeries } from '../../domain/anchor-series';
import type { Feature } from '../../domain/feature';
import type { TimePoint } from '../../domain/time/time-point';

export interface SettingsDraftProbe {
  readonly featureId: FeatureId;
  readonly revision: object;
  /** 記録と時点がこうなると入力が失われるか（編集対象の地物・錨・年が替わる）。確定済みの姿が変わるだけなら、入力した項目は残る。 */
  readonly wouldLose: (feature: Feature | null, series: AnchorSeries | null, time: TimePoint) => boolean;
  /**
   * 確認画面で破棄すると選択された入力を捨てる。記録が成功した直後に、同じ操作の中で呼ぶ（再描画が
   * 先に走ると、移動先の年でもう一度確認が出てしまう）。
   */
  readonly discard: () => void;
}

export type DraftStatusListener = (featureId: FeatureId | null) => void;

/**
 * 記録を変更する操作の前に、入力破棄の確認ダイアログを出して止める関数（B156）。素性欄に `featureId` の未確定の
 * 入力があれば、確認ダイアログを出して `true` を返す（`proceed` は［入力中の内容を破棄］を選んだときだけ実行する）。
 * なければ何もせず `false` を返す（呼び出し側がそのまま処理を続ける）。`proceed` が長い計算や重なりの解決で
 * 中断されるなら偽を返し、後で確定したときに `discard` を呼ぶ（破棄すると回答した入力について、再度確認しない）。
 */
export type DraftChangeGuard = (
  featureId: FeatureId,
  proceed: (discard: () => void) => boolean | void,
  options?: {
    /** 真なら `proceed` を先に走らせ、真を返したときだけ入力を捨てる（断られたら入力を残す）。 */
    readonly keepDraftIfRefused?: boolean;
    /** 範囲を補正する前の確認を取りやめるときは、場所を動かさず入力を続ける。 */
    readonly keepInPlace?: boolean;
    /** 答えの時点の照合。偽なら入力を残し、`proceed` も走らせない。 */
    readonly validateBeforeDiscard?: () => boolean;
    /**
     * 入力を残し、`proceed` を実行しないと決まったときに 1 回だけ呼ばれる（［元の場所に戻る］が選ばれた場合や、別の
     * 確認がすでに開いていた場合）。
     */
    readonly onKept?: (() => void) | undefined;
  },
) => boolean;

/**
 * 入力している地物が確定で存在しなくなるときも、入力を破棄する確認を出さない理由。
 * `recordsDraft` は入力そのものを記録する操作、`discardApproved` は破棄してよいと既に答えた操作。
 */
export type DraftSettledReason = 'recordsDraft' | 'discardApproved';

/** 記録した後に入力を片づける口と、その理由。片方だけは書けない。 */
export type DraftFollowUp =
  | { readonly onCommitted?: undefined; readonly draftSettled?: undefined }
  | {
      /** 記録したときだけ呼ぶ。重なりの解決の画面で確定したときも呼ぶ。 */
      readonly onCommitted: () => void;
      readonly draftSettled: DraftSettledReason;
    };

/** 破棄してよいと答えたときに渡る `discard` を、確定の受け口の形にする。答えていなければ空。 */
export function discardFollowUp(discard: (() => void) | undefined): DraftFollowUp {
  return discard === undefined ? {} : { onCommitted: discard, draftSettled: 'discardApproved' };
}

/** 選択を外す前の確認に預ける手。`proceed` が偽を返したら、入力も選択も残す。 */
export type DeselectApproval = {
  readonly proceed: () => boolean;
};

/** 右サイドバーの入力を捨てる前の確認に出すものと、答えの受け口。 */
export interface DraftDiscardConfirmView {
  /** どの地物のどの年の入力か、の文。 */
  readonly message: string;
  /** ［元の場所に戻る］を選べない理由（選べるなら null）。 */
  readonly keepBlockedReason: string | null;
  readonly keep: () => void;
  readonly drop: () => void;
}

export class PropertyDraftStatusStore {
  private dirtyFeatureId: FeatureId | null = null;
  private discardConfirm: DraftDiscardConfirmView | null = null;
  private readonly discardConfirmListeners = new Set<() => void>();
  private replacementDraft: object | null = null;
  private dirtyIntervalAnchorId: AnchorId | null = null;
  private settingsDraftProbe: SettingsDraftProbe | null = null;
  private readonly listeners = new Set<DraftStatusListener>();
  private guard: DraftChangeGuard | null = null;
  private deselectGuard: ((featureId: FeatureId, approval: DeselectApproval) => boolean) | null = null;

  /** B422: 選択をまだ外していないので、続ける答えでは時点も選択も動かさない。 */
  setDeselectGuard(guard: (featureId: FeatureId, approval: DeselectApproval) => boolean): () => void {
    this.deselectGuard = guard;
    return () => {
      if (this.deselectGuard === guard) this.deselectGuard = null;
    };
  }

  askBeforeDeselect(featureId: FeatureId, approval: DeselectApproval): boolean {
    return this.deselectGuard?.(featureId, approval) ?? false;
  }

  /** 素性欄が板を出す手を預ける。返した関数で外す。 */
  setGuard(guard: DraftChangeGuard): () => void {
    this.guard = guard;
    return () => {
      if (this.guard === guard) this.guard = null;
    };
  }

  /**
   * 時刻レール・地図の右クリック・素性欄のボタンから記録を変更する前に通す、**入口 1 か所**（教訓
   * 5.75）。止めた（確認ダイアログを出した）なら `true` を返す。
   */
  askBeforeChange(...args: Parameters<DraftChangeGuard>): boolean {
    return this.guard?.(...args) ?? false;
  }

  /**
   * 素性欄が、入力を破棄する前の確認を表示・非表示にする。確認画面は素性欄の中ではなく、ほかの
   * 確認と同じ場所（`PropertyDraftConfirm`）で画面全体を覆って表示する。素性欄は名前の入力中に
   * 隠れることがあり、中に出すと確認画面ごと隠れてしまうため。
   */
  setDiscardConfirm(view: DraftDiscardConfirmView | null): void {
    if (this.discardConfirm === view) return;
    this.discardConfirm = view;
    for (const l of this.discardConfirmListeners) l();
  }

  readonly readDiscardConfirm = (): DraftDiscardConfirmView | null => this.discardConfirm;

  readonly subscribeDiscardConfirm = (listener: () => void): (() => void) => {
    this.discardConfirmListeners.add(listener);
    return () => {
      this.discardConfirmListeners.delete(listener);
    };
  };

  /** いま打ちかけを抱えている地物（無ければ null）。 */
  get(): FeatureId | null {
    return this.dirtyFeatureId;
  }

  setSettingsDraftProbe(probe: SettingsDraftProbe | null): void {
    this.settingsDraftProbe = probe;
  }

  readSettingsDraftProbe(): SettingsDraftProbe | null {
    return this.settingsDraftProbe;
  }

  /** 文書を入れ替える前に比べる同一性。入力値自体は呼び出し側に渡さない。 */
  readReplacementDraft(): object | null {
    return this.replacementDraft;
  }

  /** 存続期間に未確定の入力がある歴史の錨（無ければ null）。錨を消すと、その入力も一緒に失われる。 */
  intervalAnchor(): AnchorId | null {
    return this.dirtyIntervalAnchorId;
  }

  /** 打ちかけの相手を差し替える。相手が変わらなければ購読者には知らせない。 */
  set(
    featureId: FeatureId | null,
    replacementDraft: object | null = null,
    intervalAnchorId: AnchorId | null = null,
  ): void {
    this.replacementDraft = featureId === null ? null : replacementDraft;
    this.dirtyIntervalAnchorId = featureId === null ? null : intervalAnchorId;
    if (this.dirtyFeatureId === featureId) return;
    this.dirtyFeatureId = featureId;
    for (const l of this.listeners) l(featureId);
  }

  subscribe(listener: DraftStatusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
