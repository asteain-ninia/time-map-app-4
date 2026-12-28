// B35: 文書の入れ替え前に読む、道具の下書きの同一性。下書きを変更しない。
import { useEffect, useRef } from 'react';

import type { FeatureId } from '../../domain/ids';

type Readers = WeakMap<object, Set<() => object | null>>;

const drawingReaders: Readers = new WeakMap();
const pausedChangeReaders: Readers = new WeakMap();
const calculatingEditReaders: Readers = new WeakMap();

function useReader(readers: Readers, store: object, read: () => object | null): void {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const members = readers.get(store) ?? new Set<() => object | null>();
    readers.set(store, members);
    const current = (): object | null => latest.current();
    members.add(current);
    return () => { members.delete(current); };
  }, [readers, store]);
}

function readFirst(readers: Readers, store: object): object | null {
  for (const read of readers.get(store) ?? []) {
    const held = read();
    if (held !== null) return held;
  }
  return null;
}

export function useProjectDrawing(store: object, read: () => object | null): void {
  useReader(drawingReaders, store, read);
}

export function readProjectDrawing(store: object): object | null {
  return readFirst(drawingReaders, store);
}

/**
 * 重なりの画面で止まっている、描いた形を持たない変更（存続期間・頂点の削除・移動・結合・
 * 所属変更など）。終了と文書の入れ替えの確認だけが参照する。「描きかけ」と表示すると、何も
 * 描いていない利用者に対して事実と異なるため分ける（B456）。
 */
export function usePausedChange(store: object, read: () => object | null): void {
  useReader(pausedChangeReaders, store, read);
}

export function readPausedChange(store: object): object | null {
  return readFirst(pausedChangeReaders, store);
}

/**
 * 面と頂点の移動・頂点の削除・存続期間の編集のうち、確定の計算が終わっていない変更（B490）。終了時と文書の入れ替え
 * 時の確認でのみ参照する。
 */
export function useCalculatingEdit(store: object, read: () => object | null): void {
  useReader(calculatingEditReaders, store, read);
}

export function readCalculatingEdit(store: object): object | null {
  return readFirst(calculatingEditReaders, store);
}

const baselineReaders = new WeakMap<object, Set<() => FeatureId | null>>();

/**
 * 面・線の追加の見張りが保持している選択の基準（最後に選んでいた地物）を、生で読める形で
 * 公開する。選択を外している間にその地物を終わらせる形は、確定で選択が
 * 基準へ戻るだけなので描きかけは残る。終了側の判定が現在の選択（空）だけを見ると
 * 「選択が動いた」と読んで聞きすぎるため、基準そのものを渡す。基準が空（未選択で
 * 描き始めた）と、追加の道具が無い形（`undefined`）は区別する。
 */
export function useAddDrawingSelectionBaseline(store: object, read: () => FeatureId | null): void {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const members = baselineReaders.get(store) ?? new Set<() => FeatureId | null>();
    baselineReaders.set(store, members);
    const current = (): FeatureId | null => latest.current();
    members.add(current);
    return () => { members.delete(current); };
  }, [store]);
}

export function readAddDrawingSelectionBaseline(store: object): FeatureId | null | undefined {
  for (const read of baselineReaders.get(store) ?? []) return read();
  return undefined;
}
