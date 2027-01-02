// 確定の計算を 1 本だけ走らせ、結果を 1 度だけ渡す。
//
// 計算は途中で画面に譲るので、その間に取りやめや前提の変化が起こりうる。走らせるたびに印を作り、
// 印が替わった計算の結果は受け取らない。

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
  /** 実行中の計算を識別するトークン。描画を待たずに参照できる（`busy` の表示は次の描画まで切り替わらない）。 */
  private token: object | null = null;

  constructor(private readonly onChange: (view: ProcessRunView) => void) {}

  /** 走っている計算の印（無ければ null）。同じ計算の間は同じ物を返す。 */
  get current(): object | null {
    return this.token;
  }

  /**
   * 計算を始める。走っている間に呼んでも 2 本目は始めない。`isCurrent` が偽になっていたら
   * `undefined` を渡し、{@link cancel} した計算では何も呼ばない。`begin` が例外を投げたら、内部
   * エラーの断りを渡す。
   *
   * 画面に譲った計算の結果は、渡した実行の中で画面まで描く。後に回すと、その前に届いた Ctrl+Z や
   * Escape を、前の画面の状態で受けてしまう。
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
          // 取りやめた後に遅れて届いた進み具合は捨てる。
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

  /** 計算をキャンセルする。次の区切りで停止し、結果は渡されない。実行中でなければ偽を返す。 */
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
