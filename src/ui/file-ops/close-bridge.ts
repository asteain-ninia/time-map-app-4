// ウィンドウを閉じる前の確認を、メインプロセスの問い合わせにつなぐ。
//
// 確認の処理が登録されていない・例外・真偽値でない返り値は、全部「閉じない」にする。
// 閉じられないのは後で何とかなるが、消えた編集は戻らない。

import type { Unsubscribe } from '../../shell/ipc/contract';

/** 未保存の確認の処理（`FileOpsController` が登録する）。 */
export type QuitGuardRunner = () => Promise<boolean>;

/** メインプロセスの口のうち、ここで使うもの。 */
export interface CloseRequestApi {
  readonly onCloseRequest: (runGuard: QuitGuardRunner) => Unsubscribe;
}

/**
 * `globalThis` から、閉じる問い合わせの口を取り出す。preload の無い環境（単体テスト）では
 * `undefined`。
 */
export function resolveCloseRequestApi(host: unknown): CloseRequestApi | undefined {
  if (typeof host !== 'object' || host === null) return undefined;
  const api = (host as { timeMapApi?: Partial<CloseRequestApi> }).timeMapApi;
  if (api === undefined || api === null) return undefined;
  return typeof api.onCloseRequest === 'function' ? (api as CloseRequestApi) : undefined;
}

/**
 * 確認の処理が登録されていないときの答え。
 *
 * 描画の例外で `FileOpsController` が外れると、確認の処理も無くなる。いつも「閉じない」と
 * 答えると、ウィンドウを二度と閉じられない。そこで、未保存の変更が無ければ閉じ、あれば閉じない。
 */
export function closeVerdictWithoutGuard(dirty: boolean): boolean {
  return !dirty;
}

/**
 * メインプロセスの問い合わせを、未保存の確認につなぐ。`getGuard` は問い合わせのたびに読むので、
 * 確認の処理が差し替わっても古いものを使わない。
 *
 * @returns 購読の解除。口が無い環境では `undefined`。
 */
export function wireWindowCloseBridge(
  host: unknown,
  getGuard: () => QuitGuardRunner | null,
  /** 未保存確認で許可された直後、終了の判定を返す前に、受け取った設定を主へ送る同期用の関数。 */
  flushPrefs?: () => void,
): Unsubscribe | undefined {
  const api = resolveCloseRequestApi(host);
  if (api === undefined) return undefined;
  return api.onCloseRequest(async () => {
    const runGuard = getGuard();
    // 確認できないなら閉じない。
    if (runGuard === null) return false;
    try {
      // 真偽値以外の返り値で閉じないよう、`true` とだけ比べる。
      const allow = (await runGuard()) === true;
      if (allow) flushPrefs?.();
      return allow;
    } catch {
      return false;
    }
  });
}
