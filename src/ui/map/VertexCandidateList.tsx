// 頂点の候補一覧。クリックした位置の右下に出し、地図の端に当たるときは内側へ寄せる。
//
// 一覧の矩形だけが押下を受ける。閉じるのは `VertexCandidateStore.clear` の 1 つの経路にまとめ、
// 開閉は `onOpenChange` で App へ知らせる（教訓 5.2）。

import { useRef, useSyncExternalStore, useState, useLayoutEffect } from 'react';

import type { FeatureId, VertexId } from '../../domain/ids';
import { useDismissable } from '../shell/use-dismissable';

import {
  VERTEX_CANDIDATE_MAX_ROWS,
  type VertexCandidateStore,
  type VertexSelectionView,
} from './vertex-candidates';
import { VERTEX_CANDIDATE_STRINGS } from './strings';

/** 一覧のサイズ。地図の端で内側へ寄せる計算に使い、CSS と同じ値に揃える。 */
export const VERTEX_CANDIDATE_WIDTH = 280;
export const VERTEX_CANDIDATE_MAX_HEIGHT = 240;
/** クリックした位置からのずらし（px）。 */
export const VERTEX_CANDIDATE_OFFSET = 8;

/** 閉じる判定に使うキー。一覧の中身が変わっただけでは閉じないよう、固定値にする。 */
const CLOSE_KEY = 'vertex-candidates';

export interface VertexCandidateListProps {
  readonly store: VertexCandidateStore;
  /**
   * 候補を 1 つ選択したときに呼ばれ、その頂点を選択状態にする。`shiftBase` は、Shift を押して一覧を
   * 出したときの、押す前の頂点の選択状態。
   */
  readonly onPick: (featureId: FeatureId, vertexId: VertexId, shiftBase?: VertexSelectionView) => void;
  /** 開閉の通知。閉じたときとアンマウントのときは、必ず false が届く。 */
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

  // 窓の大きさが変わるので、地図の大きさは出すたびに測る。
  useLayoutEffect(() => {
    if (state === null) return;
    const cell = boxRef.current?.parentElement;
    if (cell === undefined || cell === null) return;
    const r = cell.getBoundingClientRect();
    setCellSize({ w: r.width, h: r.height });
  }, [state]);

  // Escape と、外側を押したときに閉じる。`mount/input.ts` も押下ごとに閉じるが、二重でも害は無い。
  useDismissable({
    open: state !== null,
    close: () => store.clear(),
    closeKey: CLOSE_KEY,
    insideRefs: [boxRef],
    onOpenChange,
  });

  if (state === null) return null;

  // 大きさがまだ測れていない間は、右下へそのまま出す。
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
              // 行に乗せている間は、地図の上でその頂点を囲む。
              onPointerEnter={() => store.setHover(row.coordinate)}
              onPointerLeave={() => store.setHover(null)}
              onFocus={() => store.setHover(row.coordinate)}
              onBlur={() => store.setHover(null)}
              onClick={() => {
                onPick(row.featureId, row.vertexId, state.shiftBase);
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
