// UI layer (U20 / shell): **確定の計算を 1 本だけ走らせ、その結果を 1 度だけ渡す**。
//
// 追加の［保存］・重なりの解決の［適用］・面と頂点の移動・頂点の削除が、どれもこの 1 本で計算を始める。計算は
// 途中で画面へ譲る（`process-progress.ts`）ので、譲っている間に取りやめ・画面の終わり・前提の変化が来うる。
// 走らせるたびに印を作り、印が替わった計算の結果は受け取らない。

import { useEffect, useRef, useState } from 'react';

import type { ProcessProgress, ProcessResult } from '../../domain/consistency';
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
   * なっていたら結果を渡さず `undefined` を渡す。{@link cancel} した計算では呼ばない。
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
    const isCurrent = (): boolean => this.token === token && options.isCurrent();
    const finish = (result: ProcessResult<S> | undefined): void => {
      if (this.token !== token) return;
      const current = isCurrent();
      this.cancel();
      options.onFinished(current ? result : undefined);
    };
    try {
      begin({
        isCurrent,
        onProgress: (progress) => {
          if (isCurrent()) this.onChange({ busy: true, progress });
        },
        onFinished: finish,
      });
    } catch (error) {
      finish(undefined);
      throw error;
    }
  }

  /** 走っている計算をやめる。計算は次の区切りで止まり、結果はどこにも渡らない。走っていなければ偽。 */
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
