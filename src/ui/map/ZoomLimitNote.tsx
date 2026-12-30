// ズームのボタンの脇に出す「上限です」などの短い断りの表示。断った直後だけ出し、倍率が変わったら
// 消す。`pointer-events: none` で、下の地図へ押下操作を通す。

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { SessionStore } from '../state/store';

import { zoomLimitNoteVisible, type ZoomLimitNoteStore } from './zoom-limit-notice';

export interface ZoomLimitNoteProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly noteStore: ZoomLimitNoteStore;
}

export function ZoomLimitNoteView<S>(props: ZoomLimitNoteProps<S>): JSX.Element | null {
  const { store, noteStore } = props;
  const note = useSyncExternalStore(noteStore.subscribe, noteStore.get, noteStore.get);
  const zoom = useStore(store, (s) => s.camera.zoom);
  const visible = note !== null && zoomLimitNoteVisible(note, zoom);

  // 隠すだけだと、元の倍率へ戻したときに、断っていないのに古い文がまた出る。
  useEffect(() => {
    if (note !== null && !visible) noteStore.clear();
  }, [note, visible, noteStore]);

  // ファイルを開き直したときと、上限・下限の設定を変えたときも消す。
  const loadNonce = useStore(store, (s) => s.projectLoadNonce);
  const zoomMin = useStore(store, (s) => s.projectSettings.zoomMin);
  const zoomMax = useStore(store, (s) => s.projectSettings.zoomMax);
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    noteStore.clear();
  }, [loadNonce, zoomMin, zoomMax, noteStore]);

  if (note === null || !visible) return null;
  return (
    <p className="map-zoom-limit-note" data-testid="map-zoom-limit-note" role="status">
      {note.text}
    </p>
  );
}
