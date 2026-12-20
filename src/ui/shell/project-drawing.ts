// B35: 文書の入れ替え前に読む、道具の下書きの同一性。下書きを変更しない。
import { useEffect, useRef } from 'react';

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
