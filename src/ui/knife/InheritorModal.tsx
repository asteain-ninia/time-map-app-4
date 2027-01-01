// 分けた面のうち、どれが元の地物を引き継ぐかを選ぶ画面。全部の面を図に描き、いちばん小さい面を枠で
// 囲む。初めは、いちばん大きい面を選んである。選ばなかった面は、まとめて新しい地物になる。
//
// 後ろの地図は操作できない。Esc はこの画面だけを閉じて分断線へ戻り、［キャンセル］は分割をやめる。

import { useEffect, useRef } from 'react';

import { keepFocusOnBackdropPress, useKeepFocusInModal, useModalKeydown } from '../a11y/index';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { summarizePieces } from '../../domain/knife/index';

import { ChoiceButton } from './ChoiceButton';
import { IslandChoices, type IslandChoicesProps } from './IslandChoices';
import { KNIFE_DIRECTION_LABEL, KNIFE_STRINGS } from './strings';

export interface InheritorModalProps {
  /** 分けた面（`SplitResult.pieces` の順）。 */
  readonly pieces: readonly GeoMultiPolygon[];
  /** 確定後の地物の形。番号札と選択肢は分けた片のまま。 */
  readonly preview?: readonly { readonly area: GeoMultiPolygon; readonly inherited: boolean }[];
  /** いちばん小さい面の番号。 */
  readonly smallestIndex: number;
  /** 選んでいる面の番号。 */
  readonly selectedIndex: number;
  /** 面を選ぶ。 */
  readonly onSelect: (index: number) => void;
  /** 決める。 */
  readonly onConfirm: () => void;
  /** ［キャンセル］: 分割をやめてツールを終える. */
  readonly onCancel: () => void;
  /** Escape。この画面だけを閉じて、分断線へ戻る。 */
  readonly onBack: () => void;
  /** 面積の文字（`pieces` と同じ順）。null なら、番号と方角だけで示す。 */
  readonly areas?: readonly (string | null)[] | undefined;
  /** 分ける前の地物の名前。あれば、どの面が引き継ぐかを 1 文で言う。 */
  readonly targetName?: string | undefined;
  /** 飛び地などで 2 つにまとまったことの注記（V10 ④）。null なら出さない。 */
  readonly note?: string | null | undefined;
  /** 分断線を延ばした先でも切れたことの注記。null なら出さない。 */
  readonly beyondNote?: string | null | undefined;
  /** いまの行き先のままでは確定できない理由。無ければ null。 */
  readonly refusal?: string | null | undefined;
  /** 行き先を変えられる飛び地。無ければ一覧を出さない。 */
  readonly islands?: IslandChoicesProps | undefined;
}

/** 全部の面が入る範囲。 */
function boundsOf(...mps: readonly GeoMultiPolygon[]): {
  minX: number;
  minY: number;
  w: number;
  h: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const mp of mps) {
    for (const poly of mp) {
      for (const ring of poly) {
        for (const c of ring) {
          if (c.lon < minX) minX = c.lon;
          if (c.lon > maxX) maxX = c.lon;
          if (c.lat < minY) minY = c.lat;
          if (c.lat > maxY) maxY = c.lat;
        }
      }
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, w: 1, h: 1 };
  return { minX, minY, w: Math.max(maxX - minX, 1e-6), h: Math.max(maxY - minY, 1e-6) };
}

/**
 * 輪を全部描く。`fill-rule: evenodd` なので、穴は穴になる。
 *
 * y は -lat で書く。`viewBox` と `knife-smaller-box` も同じ。SVG の y は下向きなので、
 * これで北が上になる。CSS で反転すると、上下が逆になる。
 */
function pathFor(mp: GeoMultiPolygon): string {
  const parts: string[] = [];
  for (const poly of mp) {
    for (const ring of poly) {
      if (ring.length === 0) continue;
      const d = ring
        .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.lon} ${-c.lat}`)
        .join(' ');
      parts.push(`${d} Z`);
    }
  }
  return parts.join(' ');
}

const PREVIEW_PX = 200;

export function InheritorModal(props: InheritorModalProps): JSX.Element {
  const { pieces, smallestIndex, selectedIndex, onSelect, onConfirm, onCancel, onBack } = props;
  // 番号・方角・札の位置は、地図の予告と同じ関数から取る。
  const summaries = summarizePieces(pieces);
  const labels = summaries.map((s, i) =>
    KNIFE_STRINGS.pieceLabel(
      s.number,
      KNIFE_DIRECTION_LABEL[s.direction],
      props.areas?.[i] ?? null,
    ),
  );
  const selectedLabel = labels[selectedIndex] ?? labels[0] ?? '';
  const preview = props.preview ?? pieces.map((area, index) => ({ area, inherited: index === selectedIndex }));
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // Esc で戻り、Tab は画面の中で回る。
  const onKeyDown = useModalKeydown(dialogRef, onBack);
  // 焦点が画面の外（body）へ落ちたままにしない（範囲8・止める指摘）。
  useKeepFocusInModal(dialogRef);

  // 開いたら、画面にフォーカスを移す。
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const b = boundsOf(...pieces);
  // 北を上にするため、y は -lat にする。
  const viewBox = `${b.minX} ${-(b.minY + b.h)} ${b.w} ${b.h}`;
  const shownIsland = props.islands?.islands[props.islands.shownIsland ?? -1];
  const smallerMp = pieces[smallestIndex] ?? pieces[0] ?? [];
  const sb = boundsOf(smallerMp);
  const strokeWidth = b.w / PREVIEW_PX;
  // 番号札の大きさは下見の 1/10（片がいくつあっても読める大きさ）。
  const tagFontSize = Math.max(b.w, b.h) / 10;

  return (
    <div className="knife-modal-root" data-testid="knife-inheritor-modal-root">
      <div
        className="knife-backdrop"
        data-testid="knife-backdrop"
        aria-hidden="true"
        onPointerDownCapture={(e) => {
          e.stopPropagation();
          keepFocusOnBackdropPress(e);
        }}
        onClickCapture={(e) => e.stopPropagation()}
      />
      <div
        className="knife-dialog"
        data-testid="knife-inheritor-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={KNIFE_STRINGS.inheritorTitle}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onKeyDown}
      >
        <header>
          <h2 className="knife-dialog__title">{KNIFE_STRINGS.inheritorTitle}</h2>
        </header>

        <p className="knife-dialog__hint" data-testid="knife-smaller-hint">
          {KNIFE_STRINGS.chooseHint}
        </p>

        {/* 図。 */}
        <svg
          className="knife-preview"
          data-testid="knife-preview"
          width={PREVIEW_PX}
          height={PREVIEW_PX}
          viewBox={viewBox}
          // 反転の CSS は付けない（理由は `pathFor`）。
        >
          {preview.map(({ area, inherited }, i) => (
            <path
              key={i}
              data-testid={`knife-preview-${i}`}
              d={pathFor(area)}
              fill={inherited ? 'rgba(255,193,7,0.5)' : 'rgba(120,144,156,0.4)'}
              fillRule="evenodd"
              stroke="#37474f"
              strokeWidth={strokeWidth}
            />
          ))}
          {/* 番号札。地図の予告と同じ番号を、同じ位置に描く。testid を `knife-preview-` で
             始めない。E2E がその名前で面の数を数えている。 */}
          {summaries.map((s, i) => (
            <text
              key={`tag-${String(i)}`}
              data-testid={`knife-piece-tag-${String(i)}`}
              className="knife-preview__tag"
              x={s.labelPoint.lon}
              y={-s.labelPoint.lat}
              fontSize={tagFontSize}
              textAnchor="middle"
              dominantBaseline="central"
              fill="#102027"
              stroke="#fff"
              strokeWidth={tagFontSize / 6}
              paintOrder="stroke"
            >
              {s.number}
            </text>
          ))}
          {/* いちばん小さい面の枠。 */}
          <rect
            data-testid="knife-smaller-box"
            x={sb.minX}
            y={-(sb.minY + sb.h)}
            width={sb.w}
            height={sb.h}
            fill="none"
            stroke="#d50000"
            strokeWidth={strokeWidth * 2}
            strokeDasharray={`${b.w / 30} ${b.w / 60}`}
          />
          {/* 選択中の飛び地。小さな飛び地も見えるよう、線の太さは図の幅で決める。 */}
          {shownIsland !== undefined && (
            <path
              data-testid="knife-shown-island"
              d={pathFor(shownIsland.area)}
              fill="none"
              stroke="#d50000"
              strokeWidth={strokeWidth * 4}
              strokeLinejoin="round"
            />
          )}
        </svg>

        <div className="knife-dialog__choices" role="group" aria-label={KNIFE_STRINGS.inheritorTitle}>
          {pieces.map((_, i) => (
            <ChoiceButton
              key={i}
              testId={`knife-choose-${String(i)}`}
              selected={selectedIndex === i}
              onSelect={() => onSelect(i)}
            >
              {labels[i]}
            </ChoiceButton>
          ))}
        </div>

        {props.islands !== undefined && <IslandChoices {...props.islands} />}

        {props.targetName !== undefined && (
          <p
            className="knife-dialog__inherit"
            data-testid="knife-inherit-sentence"
          >
            {KNIFE_STRINGS.inheritSentence(
              selectedLabel,
              props.targetName,
              pieces.length - 1,
            )}
          </p>
        )}
        {props.note !== undefined && props.note !== null && (
          <p className="knife-dialog__note" data-testid="knife-two-pieces-note">
            {props.note}
          </p>
        )}
        {props.beyondNote !== undefined && props.beyondNote !== null && (
          <p className="knife-dialog__note" data-testid="knife-beyond-line-note">
            {props.beyondNote}
          </p>
        )}

        <footer className="knife-dialog__footer">
          {props.refusal !== undefined && props.refusal !== null && (
            <p className="knife-dialog__refusal" role="alert" data-testid="knife-inheritor-refusal">
              {props.refusal} {props.islands !== undefined && props.islands.geometric !== true && props.refusal !== KNIFE_STRINGS.emptyIslandSide && props.refusal !== KNIFE_STRINGS.thinIslandSide && KNIFE_STRINGS.islandsRefusalHint}
            </p>
          )}
          <button
            type="button"
            data-testid="knife-modal-cancel"
            onClick={() => onCancel()}
          >
            {KNIFE_STRINGS.cancel}
          </button>
          <button
            type="button"
            className="knife-dialog__confirm"
            data-testid="knife-confirm-inheritor"
            onClick={() => onConfirm()}
          >
            {KNIFE_STRINGS.confirmInheritor}
          </button>
        </footer>
      </div>
    </div>
  );
}
