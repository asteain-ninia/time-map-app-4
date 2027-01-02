// 選択と道具の状態を、E2E が読む隠し要素（data-testid）へ出力するコンポーネント。画面に見える文字は
// 出さない。

import { useStore } from 'zustand';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';

/** 選択中の地物の id。何も選んでいなければ空文字列。 */
export function ActiveFeatureMarker(props: {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
}): JSX.Element {
  const active = useStore(props.store, (s) => s.selection.activeFeature);
  // 選択中の最初の頂点の id と、その頂点を持つ地物の id。選んでいなければ空文字列。
  const vertexId = useStore(props.store, (s) => {
    const it = s.selection.vertexIds.values().next();
    return it.done === true ? '' : (it.value as unknown as string);
  });
  const vertexOwner = useStore(
    props.store,
    (s) => (s.selection.vertexOwner ?? '') as unknown as string,
  );
  return (
    <>
      <span data-testid="app-active-feature" hidden>
        {active ?? ''}
      </span>
      <span data-testid="app-active-vertex" hidden>
        {vertexId}
      </span>
      <span data-testid="app-active-vertex-owner" hidden>
        {vertexOwner}
      </span>
    </>
  );
}

/** 今のモードとツールの id。ツールが無ければ空文字列。 */
export function SessionModeMarker(props: {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
}): JSX.Element {
  const mode = useStore(props.store, (s) => s.mode);
  const activeTool = useStore(props.store, (s) => s.activeTool);
  return (
    <>
      <span data-testid="app-mode" hidden>
        {mode}
      </span>
      <span data-testid="app-active-tool" hidden>
        {activeTool ?? ''}
      </span>
    </>
  );
}
