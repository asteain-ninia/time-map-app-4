// 文書の入れ替え前に読む、道具の下書きの同一性。下書きを変更しない。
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
 * 重なりの解決の画面で止まっている、形を描いていない変更（存続期間・所属変更など）。
 * 何も描いていないので「作図中」とは分けて伝える。
 */
export function usePausedChange(store: object, read: () => object | null): void {
  useReader(pausedChangeReaders, store, read);
}

export function readPausedChange(store: object): object | null {
  return readFirst(pausedChangeReaders, store);
}

/** 確定の計算が終わっていない変更（移動・頂点の削除・存続期間の編集・穴と飛び地）。 */
export function useCalculatingEdit(store: object, read: () => object | null): void {
  useReader(calculatingEditReaders, store, read);
}

export function readCalculatingEdit(store: object): object | null {
  return readFirst(calculatingEditReaders, store);
}

const baselineReaders = new WeakMap<object, Set<() => FeatureId | null>>();

/**
 * 面・線の追加を始めたときに選んでいた地物。
 *
 * 選択を外している間は、いまの選択だけを見ると「選択が変わった」と判断して余計に聞くので、これを
 * 使う。何も選ばずに描き始めた場合（空）と、追加のツールが無い場合（`undefined`）は区別する。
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
