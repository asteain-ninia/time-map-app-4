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
// `name-focus.ts` / `ledger-focus.ts` と同じ形の極小 pub/sub である。状態は 1 つだけ
// 持つ（購読者が後から現れても読めるように、これだけは値を保持する）。

import type { FeatureId } from '../../domain/ids';
import type { AnchorSeries } from '../../domain/anchor-series';
import type { Feature } from '../../domain/feature';
import type { TimePoint } from '../../domain/time/time-point';

export interface SettingsDraftProbe {
  readonly featureId: FeatureId;
  readonly revision: object;
  readonly pendingReturn: TimePoint | null;
  readonly wouldReset: (feature: Feature | null, series: AnchorSeries | null, time: TimePoint) => boolean;
}


export type DraftStatusListener = (featureId: FeatureId | null) => void;

/**
 * 記録を変える操作を、打ちかけの板で止める口（B156）。素性欄が `featureId` の打ちかけを抱えていれば、
 * 板を出して `true` を返す（`proceed` は［入力中の内容を捨てる］を選んだときだけ走る）。抱えていなければ
 * 何もせず `false` を返す（呼び出し側がそのまま続ける）。
 * `validateBeforeDiscard` は答えに対する照合だけを行い、`onApprovalBlocked` と違って先の板への同居を断らない。
 */
export type DraftChangeGuard = (
  featureId: FeatureId,
  proceed: () => boolean | void,
  onApprovalBlocked?: () => void,
  validateBeforeDiscard?: () => boolean,
  onBlockedByOpenConfirm?: () => void,
) => boolean;
export type DraftChangeBlocker = (featureId: FeatureId) => (() => void) | undefined;

/** 「いま打ちかけを抱えている地物」を伝える極小の pub/sub。 */
export type DeselectApproval = {
  readonly proceed: () => boolean;
  readonly onBlocked: () => void;
  /** 先に開いている確認に断られたときの知らせ（B423。状況が変わった理由とは分ける）。 */
  readonly onBlockedByOpenConfirm?: (() => void) | undefined;
};

export class PropertyDraftStatusStore {
  private dirtyFeatureId: FeatureId | null = null;
  private replacementDraft: object | null = null;
  private settingsDraftProbe: SettingsDraftProbe | null = null;
  private readonly listeners = new Set<DraftStatusListener>();
  private guard: {
    readonly ask: DraftChangeGuard;
    readonly readBlocker?: DraftChangeBlocker | undefined;
    readonly confirmOpen?: (() => boolean) | undefined;
  } | null = null;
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
  setGuard(ask: DraftChangeGuard, readBlocker?: DraftChangeBlocker, confirmOpen?: () => boolean): () => void {
    const guard = { ask, readBlocker, confirmOpen };
    this.guard = guard;
    return () => {
      if (this.guard === guard) this.guard = null;
    };
  }

  /** 鍵のように別の確認へ同居させず、今の返事を待つ操作が読む。 */
  isDiscardConfirmOpen(): boolean {
    return this.guard?.confirmOpen?.() ?? false;
  }

  /** 今の板が操作を断るなら、その理由を告げる口を読んで返す。ここでは知らせも、板の変更もしない。 */
  readChangeBlocker(featureId: FeatureId): (() => void) | undefined {
    return this.guard?.readBlocker?.(featureId);
  }

  /**
   * 時刻レール・地図の右クリック・素性欄のボタンから記録を変える前に通す、**入口 1 か所**
   * （教訓 5.75）。止めた（板を出した）なら `true`。
   */
  askBeforeChange(...args: Parameters<DraftChangeGuard>): boolean {
    return this.guard?.ask(...args) ?? false;
  }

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

  /** 打ちかけの相手を差し替える。相手が変わらなければ購読者には知らせない。 */
  set(featureId: FeatureId | null, replacementDraft: object | null = null): void {
    this.replacementDraft = featureId === null ? null : replacementDraft;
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
