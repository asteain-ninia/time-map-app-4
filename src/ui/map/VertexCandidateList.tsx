// UI 層（U16、地図）における頂点の候補一覧。設計書 §B.5 の台帳 #12 および V9 に該当する。
//
// クリック位置の右下 8px に表示し、地図セルの端に当たる場合は内側へ寄せる。
// この層には `pointer-events: none` を指定し、一覧の矩形領域のみで押下を受け付ける（K-2）。
// Escape キーおよび地図の他の場所のクリックで必ず閉じる。
// 閉じる処理は `VertexCandidateStore.clear` の 1 経路に統一する。
// 経路ごとに閉じ方が異なると、閉じたつもりでも表示が残ってしまうためである（教訓 5.56 / 5.44）。
//
// 増分 8A より、閉じ方とキーボードフォーカスの所有権の通知は、ほかの一時的な吹き出し（台帳 #5、
// #13〜#16）と共通の `shell/use-dismissable` を使用する。
// ドキュメント全体の押下イベントのキャプチャ段階と Escape キーで閉じ、開閉状態を `onOpenChange` で
// 通知する。App 側は設計書 §B.5 の `focusOwner = popover` に従い `popover` として扱う。
// パネルではないため `modal` にはしない。非モーダルの `role="dialog"` を指定しているのは、
// K-2 の走査がパネルや吹き出しを `role` 単位で 1 要素として数えるためである。
// これにより、一覧内の行名が地図上の点として返るのを防ぐ。

import { useRef, useSyncExternalStore, useState, useLayoutEffect } from 'react';

import type { FeatureId, VertexId } from '../../domain/ids';
import { useDismissable } from '../shell/use-dismissable';

import { VERTEX_CANDIDATE_MAX_ROWS, type VertexCandidateStore } from './vertex-candidates';
import { VERTEX_CANDIDATE_STRINGS } from './strings';

/** 画面に表示する文言（教訓 5.64）。 */
export { VERTEX_CANDIDATE_STRINGS };

/** 一覧のサイズ。地図の端で内側へ寄せる計算に使い、CSS と同じ値に揃える。 */
export const VERTEX_CANDIDATE_WIDTH = 280;
export const VERTEX_CANDIDATE_MAX_HEIGHT = 240;
/** クリック位置からの表示オフセット。設計書 §B.5 の「右下 8px」に対応する。 */
export const VERTEX_CANDIDATE_OFFSET = 8;

/**
 * 閉じる契機を識別するキー。一覧の中身が変わっただけでは閉じないよう固定値にして、
 * 新しい一覧が表示された直後に自身を閉じるのを防ぐ。
 */
const CLOSE_KEY = 'vertex-candidates';

export interface VertexCandidateListProps {
  readonly store: VertexCandidateStore;
  /** 候補を 1 つ選択したときに呼ばれ、その頂点を選択状態にする。 */
  readonly onPick: (featureId: FeatureId, vertexId: VertexId) => void;
  /**
   * 開閉状態の通知。App はこれをもとにキーボードフォーカスの所有権 `popover` を導出する。
   * 開いたときは true、閉じたときやコンポーネントがアンマウントされたときは false が必ず届く。
   * 登録が残ったままキーボード操作が戻らなくなる状態を防ぐ。
   */
  readonly onOpenChange?: (open: boolean) => void;
}

export function VertexCandidateList(props: VertexCandidateListProps): JSX.Element | null {
  const { store, onPick, onOpenChange } = props;
  const state = useSyncExternalStore(
    (l) => store.subscribe(l),
    () => store.get(),
    () => store.get(),
  );
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [cellSize, setCellSize] = useState<{ w: number; h: number } | null>(null);
  // 表示している行数。一覧が表示し直されたら最初の 1 ページ分に戻す。
  const [shownFor, setShownFor] = useState<{ state: unknown; count: number }>({
    state: null,
    count: VERTEX_CANDIDATE_MAX_ROWS,
  });
  const shownCount = shownFor.state === state ? shownFor.count : VERTEX_CANDIDATE_MAX_ROWS;

  // 地図セルの大きさは表示のたびに計測する。ウィンドウのサイズが変わっても端で
  // 切れないようにするためである。
  useLayoutEffect(() => {
    if (state === null) return;
    const cell = boxRef.current?.parentElement;
    if (cell === undefined || cell === null) return;
    const r = cell.getBoundingClientRect();
    setCellSize({ w: r.width, h: r.height });
  }, [state]);

  // Escape キーと一覧の外側の押下で必ず閉じる。実装は台帳 #5 と同じ共通処理を使う。
  // 地図の押下は `mount/input.ts` 側でも押下ごとに閉じるため二重に呼ばれるが、
  // `clear` は既に空であれば何もしないので問題ない。
  useDismissable({
    open: state !== null,
    close: () => store.clear(),
    closeKey: CLOSE_KEY,
    insideRefs: [boxRef],
    onOpenChange,
  });

  if (state === null) return null;

  // 地図セルの端に当たる場合は内側へ寄せる。サイズがまだ測れていない間はそのまま右下へ表示する。
  let left = state.x + VERTEX_CANDIDATE_OFFSET;
  let top = state.y + VERTEX_CANDIDATE_OFFSET;
  if (cellSize !== null) {
    left = Math.max(0, Math.min(left, cellSize.w - VERTEX_CANDIDATE_WIDTH));
    top = Math.max(0, Math.min(top, cellSize.h - VERTEX_CANDIDATE_MAX_HEIGHT));
  }

  return (
    <div
      ref={boxRef}
      className="vertex-candidates"
      data-testid="vertex-candidates"
      role="dialog"
      aria-modal="false"
      aria-label={VERTEX_CANDIDATE_STRINGS.heading}
      style={{ left: `${String(Math.round(left))}px`, top: `${String(Math.round(top))}px` }}
    >
      <div className="vertex-candidates__head">
        <span>{VERTEX_CANDIDATE_STRINGS.heading}</span>
        <button
          type="button"
          data-testid="vertex-candidates-close"
          onClick={() => store.clear()}
        >
          {VERTEX_CANDIDATE_STRINGS.close}
        </button>
      </div>
      <p className="vertex-candidates__hint">{VERTEX_CANDIDATE_STRINGS.hint}</p>
      <ul className="vertex-candidates__list">
        {state.rows.slice(0, shownCount).map((row) => (
          <li key={`${String(row.featureId)}:${String(row.vertexId)}`}>
            <button
              type="button"
              data-testid={`vertex-candidate-${String(row.vertexId)}`}
              // 観測用の属性で、選ぶと選択対象になる地物を示す。正規の状態としては使わない。
              data-feature-id={String(row.featureId)}
              // 行にポインタが乗っている間またはフォーカスがある間、地図上でその頂点をリングで囲む
              // （設計適合 2-3）。
              onPointerEnter={() => store.setHover(row.coordinate)}
              onPointerLeave={() => store.setHover(null)}
              onFocus={() => store.setHover(row.coordinate)}
              onBlur={() => store.setHover(null)}
              onClick={() => {
                onPick(row.featureId, row.vertexId);
                store.clear();
              }}
            >
              <span className="vertex-candidates__name">{row.label}</span>
              <span className="vertex-candidates__dist">
                {`${row.distancePx.toFixed(1)}px`}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {state.rows.length > shownCount ? (
        <p className="vertex-candidates__more" data-testid="vertex-candidates-more">
          {VERTEX_CANDIDATE_STRINGS.more(state.rows.length - shownCount)}
          <button
            type="button"
            data-testid="vertex-candidates-show-more"
            onClick={() =>
              setShownFor({ state, count: shownCount + VERTEX_CANDIDATE_MAX_ROWS })
            }
          >
            {VERTEX_CANDIDATE_STRINGS.showMore}
          </button>
        </p>
      ) : null}
    </div>
  );
}
