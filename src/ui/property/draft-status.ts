// 右サイドバーに未確定の変更がある地物を、外へ知らせる。
//
// 一覧での編集は右サイドバーと同じ保存の処理を通るので、知らせないと、入力途中の内容を黙って
// 上書きする。一覧は書き込む直前にこれを読み、入力があれば書き込まずに理由を返す。

import type { AnchorId, FeatureId } from '../../domain/ids';
import type { AnchorSeries } from '../../domain/anchor-series';
import type { Feature } from '../../domain/feature';
import type { TimePoint } from '../../domain/time/time-point';

export interface SettingsDraftProbe {
  readonly featureId: FeatureId;
  readonly revision: object;
  /**
   * 記録と時点がこの状態になると、入力が失われるか（編集対象の地物・歴史の錨・年が替わるか）。
   * 確定値が変わるだけなら、入力した項目は残る。`anchorRow` は、その状態で選ぶ歴史の錨の行。
   * 省けば、今の行のまま。
   */
  readonly wouldLose: (
    feature: Feature | null, series: AnchorSeries | null, time: TimePoint, anchorRow?: AnchorId,
  ) => boolean;
  /**
   * 捨てると答えた入力を捨てる。記録が成功した直後に、同じ操作の中で呼ぶ。先に再描画されると、
   * 移動先の年でもう一度確認が表示される。
   */
  readonly discard: () => void;
}

/**
 * 記録を変える前に、入力を捨ててよいかを確認する。
 *
 * - `featureId` に未確定の変更があれば、確認を出して `true` を返す。`proceed` は、
 *   捨てると答えたときだけ動く。
 * - 無ければ、何もせず `false` を返す。呼び手がそのまま続ける。
 *
 * `proceed` は、長い計算や重なりの解決で待つなら偽を返し、後で確定したときに `discard` を呼ぶ。
 * 捨てると答えた入力について、また聞かないため。
 */
export type DraftChangeGuard = (
  featureId: FeatureId,
  proceed: (discard: () => void) => boolean | void,
  options?: {
    /** 真なら `proceed` を先に実行し、真を返したときだけ入力を捨てる。拒否されたら入力を残す。 */
    readonly keepDraftIfRefused?: boolean;
    /** 範囲を補正する前の確認を取りやめるときは、場所を動かさず入力を続ける。 */
    readonly keepInPlace?: boolean;
    /** 答えの時点の照合。偽なら入力を残し、`proceed` も走らせない。 */
    readonly validateBeforeDiscard?: () => boolean;
    /**
     * 入力を残し、`proceed` を動かさないと決まったときに 1 回だけ呼ぶ。［元の場所に戻る］が
     * 選ばれたときと、別の確認がもう開いていたとき。
     */
    readonly onKept?: (() => void) | undefined;
  },
) => boolean;

/**
 * 入力中の地物が確定で存在しなくなっても、確認を出さない理由。`recordsDraft` は入力そのものを
 * 記録する操作、`discardApproved` は捨ててよいと答えた後の操作。
 */
export type DraftSettledReason = 'recordsDraft' | 'discardApproved';

/** 記録した後に入力を片付ける関数と、その理由。片方だけは渡せない。 */
export type DraftFollowUp =
  | { readonly onCommitted?: undefined; readonly draftSettled?: undefined }
  | {
      /** 記録したときだけ呼ぶ。重なりの解決の画面で確定したときも呼ぶ。 */
      readonly onCommitted: () => void;
      readonly draftSettled: DraftSettledReason;
    };

/** 破棄を選んだときに渡される `discard` を、確定の結果を受け取る形にする。選ばれていなければ空。 */
export function discardFollowUp(discard: (() => void) | undefined): DraftFollowUp {
  return discard === undefined ? {} : { onCommitted: discard, draftSettled: 'discardApproved' };
}

/** 選択を外す前の確認に預ける手。`proceed` が偽を返したら、入力も選択も残す。 */
export type DeselectApproval = {
  readonly proceed: () => boolean;
};

/** 右サイドバーの入力を破棄する前の確認に表示する内容と、回答を受け取る関数。 */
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
  private guard: DraftChangeGuard | null = null;
  private deselectGuard: ((featureId: FeatureId, approval: DeselectApproval) => boolean) | null = null;

  /** 選択をまだ解除していないため、続行を選択した場合は時点も選択も変更しない。 */
  setDeselectGuard(guard: (featureId: FeatureId, approval: DeselectApproval) => boolean): () => void {
    this.deselectGuard = guard;
    return () => {
      if (this.deselectGuard === guard) this.deselectGuard = null;
    };
  }

  askBeforeDeselect(featureId: FeatureId, approval: DeselectApproval): boolean {
    return this.deselectGuard?.(featureId, approval) ?? false;
  }

  /** 確認を出す関数を登録する。返した関数で外す。 */
  setGuard(guard: DraftChangeGuard): () => void {
    this.guard = guard;
    return () => {
      if (this.guard === guard) this.guard = null;
    };
  }

  /** 記録を変更する操作は、開始前に必ずここを通す。確認を表示して中断したら `true`。 */
  askBeforeChange(...args: Parameters<DraftChangeGuard>): boolean {
    return this.guard?.(...args) ?? false;
  }

  /**
   * 捨てる前の確認を出すか消す。確認は `PropertyDraftConfirm` が画面全体を覆って出す。
   * 新しい地物の名前を入力している間はプロパティが隠れるので、その中には置けない。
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

  /** 未確定の変更がある地物（無ければ null）。 */
  get(): FeatureId | null {
    return this.dirtyFeatureId;
  }

  setSettingsDraftProbe(probe: SettingsDraftProbe | null): void {
    this.settingsDraftProbe = probe;
  }

  readSettingsDraftProbe(): SettingsDraftProbe | null {
    return this.settingsDraftProbe;
  }

  /** 文書を入れ替える前に同一性を比較するための値。入力値自体は呼び出し側に渡さない。 */
  readReplacementDraft(): object | null {
    return this.replacementDraft;
  }

  /** 存続期間に未確定の変更がある歴史の錨。無ければ null。その歴史の錨を消すと、入力も失われる。 */
  intervalAnchor(): AnchorId | null {
    return this.dirtyIntervalAnchorId;
  }

  /** 未確定の変更の対象を差し替える。 */
  set(
    featureId: FeatureId | null,
    replacementDraft: object | null = null,
    intervalAnchorId: AnchorId | null = null,
  ): void {
    this.replacementDraft = featureId === null ? null : replacementDraft;
    this.dirtyIntervalAnchorId = featureId === null ? null : intervalAnchorId;
    this.dirtyFeatureId = featureId;
  }
}
