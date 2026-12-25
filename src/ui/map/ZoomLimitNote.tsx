// UI 層（地図）で、ズームボタンの脇に表示する「上限です」などの短い通知文。
// 増分 8E / G-21 および設計書 §B.5 の台帳 #29 の一時部品に該当する。
//
// `pointer-events: none` を指定して押下を受け付けないようにし、地図の上に覆いを作らないという K-2
// の規約を守る。これにより、文の矩形の下にある地図にも押下が届く。
// 表示するのは操作を拒否した直後だけで、縮小やホイール操作などで倍率が変化したら消える。
// 消えずに残る状態行の文とは役割が異なり、押した場所のすぐ脇で理由を示すためのものである。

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
  // 倍率はこの葉ノードだけが購読する（技術方針 2.3。MapViewControls と同じ）。
  const zoom = useStore(store, (s) => s.camera.zoom);
  const visible = note !== null && zoomLimitNoteVisible(note, zoom);

  // 倍率が変化したら通知文そのものを消去する（増分 8E の修正。GPT 重 2）。
  // 初期版は表示条件で隠すだけだったため、上限で操作を拒否した後にホイールで縮小して元の倍率へ
  // 戻すと、新たに拒否していないにもかかわらず古い通知文が再表示されていた。
  useEffect(() => {
    if (note !== null && !visible) noteStore.clear();
  }, [note, visible, noteStore]);

  // プロジェクトの開き直しや新規作成（`projectLoadNonce`）および上下限の設定変更でも消去し、
  // 古い倍率の文が残らないようにする。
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
