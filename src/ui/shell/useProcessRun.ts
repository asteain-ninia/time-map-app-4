// UI layer (U20 / shell): **確定の計算を 1 本だけ走らせ、その結果を 1 度だけ渡す**。
//
// 追加の［保存］・重なりの解決の［適用］・面と頂点の移動・頂点の削除が、どれもこの 1 本で計算を始める。計算は
// 途中で画面へ譲る（`process-progress.ts`）ので、譲っている間に取りやめ・画面の終わり・前提の変化が来うる。
// 走らせるたびに印を作り、印が替わった計算の結果は受け取らない。

import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import type { ProcessProgress, ProcessResult } from '../../domain/consistency';
import { rejectionOfThrow } from '../rejection-of-throw';
import type { ProgressRequest } from './process-progress';

export interface ProcessRunView {
  /** 計算が走っている。 */
  readonly busy: boolean;
  /** いまの段。すぐ終わる計算では 1 度も入らない。 */
  readonly progress: ProcessProgress | null;
}

const IDLE: ProcessRunView = { busy: false, progress: null };

export class ProcessRun<S> {
  /** 走っている計算の印。描画を待たずに読める（`busy` の表示は次の描画まで替わらない）。 */
  private token: object | null = null;

  constructor(private readonly onChange: (view: ProcessRunView) => void) {}

  /** 走っている計算の印（無ければ null）。同じ計算の間は同じ物を返す。 */
  get current(): object | null {
    return this.token;
  }

  /**
   * 計算を始める。走っている間に呼んでも 2 本目は始めない。`onFinished` は 1 度だけ呼ぶ。`isCurrent` が偽に
   * なっていたら結果を渡さず `undefined` を渡す。{@link cancel} した計算では呼ばない。`begin` が投げたら、
   * 内部エラーの断りを渡す。
   *
   * **画面へ譲った計算の結果は、渡した実行の中で画面まで描く**。予約した実行の中の変化を React が描くのは次の
   * 実行で、その前に届いた入力は、計算が終わったのに前の画面のまま受けることになる（重なりで止まった後の
   * Ctrl+Z が 1 手前を戻す、記録した後の Esc が「記録していません」と言う）。
   */
  start(
    begin: (request: ProgressRequest<S>) => void,
    options: {
      readonly isCurrent: () => boolean;
      readonly onFinished: (result: ProcessResult<S> | undefined) => void;
    },
  ): void {
    if (this.token !== null) return;
    const token = {};
    this.token = token;
    this.onChange({ busy: true, progress: null });
    let yielded = false;
    const isCurrent = (): boolean => this.token === token && options.isCurrent();
    const finish = (result: ProcessResult<S> | undefined): void => {
      if (this.token !== token) return;
      const current = isCurrent();
      const deliver = (): void => {
        this.cancel();
        options.onFinished(current ? result : undefined);
      };
      if (yielded) flushSync(deliver);
      else deliver();
    };
    try {
      begin({
        isCurrent,
        onProgress: (progress) => {
          // 取りやめた後に遅れて届いた進みで、もう無い計算を「進行中」と見せない。
          if (this.token !== token) return;
          yielded = true;
          this.onChange({ busy: true, progress });
        },
        onFinished: finish,
      });
    } catch (error) {
      // 結果を渡した後の例外は、受け手のもの。
      if (this.token !== token) throw error;
      finish(rejectionOfThrow(error));
    }
  }

  /** 実行中の計算を中止する。計算は次の区切りで止まり、結果はどこにも渡らない。実行中でなければ偽を返す。 */
  cancel(): boolean {
    if (this.token === null) return false;
    this.token = null;
    this.onChange(IDLE);
    return true;
  }
}

/** {@link ProcessRun} を部品で使う形。部品が外れたら計算をやめる。 */
export function useProcessRun<S>(): ProcessRunView & { readonly run: ProcessRun<S> } {
  const [view, setView] = useState(IDLE);
  const ref = useRef<ProcessRun<S> | null>(null);
  ref.current ??= new ProcessRun<S>(setView);
  const run = ref.current;
  useEffect(() => () => { run.cancel(); }, [run]);
  return { ...view, run };
}
