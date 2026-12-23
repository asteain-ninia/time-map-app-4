// B35: 文書の入れ替え前に読む、道具の下書きの同一性。下書きを変更しない。
import { useEffect, useRef } from 'react';

import type { FeatureId } from '../../domain/ids';

const readers = new WeakMap<object, Set<() => object | null>>();

export function useProjectDrawing(store: object, read: () => object | null): void {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const members = readers.get(store) ?? new Set<() => object | null>();
    readers.set(store, members);
    const current = (): object | null => latest.current();
    members.add(current);
    return () => { members.delete(current); };
  }, [store]);
}

export function readProjectDrawing(store: object): object | null {
  for (const read of readers.get(store) ?? []) {
    const drawing = read();
    if (drawing !== null) return drawing;
  }
  return null;
}

const baselineReaders = new WeakMap<object, Set<() => FeatureId | null>>();

/**
 * 面・線の追加の見張りが保持している選択の基準（最後に選んでいた地物）を、生で読める形で
 * 公開する（B424 の残り）。選択を外している間にその地物を終わらせる形は、確定で選択が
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
