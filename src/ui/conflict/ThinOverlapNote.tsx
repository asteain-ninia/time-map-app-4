// 小さい地図で見えない細さの重なりの説明。幅の知らせと、重なりの所だけを大きく描いた図を、
// 一覧で選んでいる行の中に出す。
// 図の中身は `thin-overlap.ts` が px まで計算し、ここでは SVG に並べる。

import { useId } from 'react';

import { formatDistance } from '../map/scale-bar';
import { groupIntegerDigits } from '../number-format';

import { PREVIEW_COLORS } from './preview';
import { THIN_OVERLAP_STRINGS } from './strings';
import { OVERLAP_VISIBILITY, type ThinFigure, type ThinOverlapView } from './thin-overlap';

/** 拡大図の色と大きさ。頂点の印は、どの塗りの上でも見えるよう、白と黒で描く。 */
export const THIN_FIGURE_STYLE = {
  /** 地図の塗り色が渡らないとき（読み込みの修復）の、2 件の色。 */
  fallbackA: '#b0bec5',
  fallbackB: '#ffcc80',
  outline: '#333333',
  overlap: PREVIEW_COLORS.overlap,
  hatch: '#ffffff',
  mark: '#111111',
  markHalo: '#ffffff',
  vertexRadiusPx: 3.5,
  skippedRadiusPx: 8.5,
  tagFontPx: 15,
} as const;

export interface ThinOverlapNoteProps {
  readonly view: ThinOverlapView;
  readonly conflictId: string;
  /** 2 件の呼び名（a・b の順）。 */
  readonly names: readonly [string, string];
  /** 地図での塗り色。無ければ、決まった 2 色で描く。 */
  readonly colors: readonly [string | undefined, string | undefined];
  /** 番号札。一覧で付けているときだけ。 */
  readonly tags: { readonly a: string; readonly b: string } | undefined;
}

/** 幅と、小さい地図・本体の地図での見え方を言う文。 */
function noticeText(view: ThinOverlapView): string {
  const S = THIN_OVERLAP_STRINGS;
  const width = view.widthMetres === undefined ? undefined : formatDistance(view.widthMetres);
  const onMinimap =
    view.onMinimap === OVERLAP_VISIBILITY.Subpixel ? S.noticeSubpixel(width) : S.noticeUnderOutline(width);
  switch (view.atMaxZoom) {
    case undefined:
      return onMinimap;
    case OVERLAP_VISIBILITY.Subpixel:
      return onMinimap + S.atMaxZoomSubpixel;
    case OVERLAP_VISIBILITY.UnderOutline:
      return onMinimap + S.atMaxZoomUnderOutline;
    case OVERLAP_VISIBILITY.Visible:
      return onMinimap + S.atMaxZoomVisible;
  }
}

/** 倍率を、上 2 桁に丸めて 3 桁区切りにする（「60,000」）。 */
function stretchText(stretch: number): string {
  return groupIntegerDigits(Number(stretch.toPrecision(2)));
}

export function ThinOverlapNote(props: ThinOverlapNoteProps): JSX.Element {
  const { view, conflictId, names, tags } = props;
  const S = THIN_OVERLAP_STRINGS;
  const colorA = props.colors[0] ?? THIN_FIGURE_STYLE.fallbackA;
  const colorB = props.colors[1] ?? THIN_FIGURE_STYLE.fallbackB;
  const hatchId = `conflict-thin-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const labelOf = (index: 0 | 1): string => `${tags === undefined ? '' : index === 0 ? tags.a : tags.b}${names[index]}`;
  const { skipped, figure } = view;

  return (
    <div
      className="conflict-thin"
      role="group"
      aria-label={S.groupLabel}
      data-testid={`conflict-thin-${conflictId}`}
    >
      <figure className="conflict-thin__figure" style={{ width: figure.widthPx }}>
        <figcaption className="conflict-thin__caption" data-testid="conflict-thin-caption">
          {S.figureLabel}
        </figcaption>
        <FigureSvg figure={figure} colorA={colorA} colorB={colorB} hatchId={hatchId} tags={tags} />
        {figure.stretch > 1 && (
          <p className="conflict-thin__stretched" data-testid="conflict-thin-stretched">
            {S.figureStretched(stretchText(figure.stretch))}
          </p>
        )}
      </figure>

      <div className="conflict-thin__text">
        <p className="conflict-thin__notice" data-testid="conflict-thin-notice">
          {noticeText(view)}
        </p>
        {view.pieces.length > 1 && (
          <p className="conflict-thin__notice" data-testid="conflict-thin-pieces">
            {S.morePieces(view.pieces.length)}
          </p>
        )}
        {skipped !== undefined && (
          <p className="conflict-thin__hint" data-testid="conflict-thin-skip-hint">
            {skipped.by === 'a'
              ? S.skipHint(labelOf(0), labelOf(1), skipped.count)
              : S.skipHint(labelOf(1), labelOf(0), skipped.count)}
          </p>
        )}
        <ul className="conflict-thin__legend" data-testid="conflict-thin-legend">
          <li className="conflict-thin__legend-item">
            <span className="conflict-swatch" aria-hidden="true" data-color={colorA} style={{ backgroundColor: colorA }} />
            {labelOf(0)}
          </li>
          <li className="conflict-thin__legend-item">
            <span className="conflict-swatch" aria-hidden="true" data-color={colorB} style={{ backgroundColor: colorB }} />
            {labelOf(1)}
          </li>
          <li className="conflict-thin__legend-item">
            <KeySvg><rect width="14" height="14" fill={`url(#${hatchId})`} stroke={THIN_FIGURE_STYLE.outline} /></KeySvg>
            {S.legendOverlap}
          </li>
          {figure.vertices.some((v) => !v.skipped) && (
            <li className="conflict-thin__legend-item">
              <KeySvg><VertexMark x={7} y={7} skipped={false} inLegend /></KeySvg>
              {S.legendVertex}
            </li>
          )}
          {skipped !== undefined && (
            <li className="conflict-thin__legend-item" data-testid="conflict-thin-legend-skipped">
              <KeySvg large><VertexMark x={10} y={10} skipped inLegend /></KeySvg>
              {S.legendSkipped}
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

/** 凡例に添える小さい絵。 */
function KeySvg(props: { readonly large?: boolean; readonly children: JSX.Element }): JSX.Element {
  const size = props.large === true ? 20 : 14;
  return (
    <svg className="conflict-thin__key" width={size} height={size} viewBox={`0 0 ${String(size)} ${String(size)}`} aria-hidden="true">
      {props.children}
    </svg>
  );
}

/** 頂点の印。飛ばした頂点は、輪で囲む。 */
function VertexMark(props: {
  readonly x: number;
  readonly y: number;
  readonly skipped: boolean;
  /** 凡例の見本か。図の中の印だけを数えられるよう、見本には名前を付けない。 */
  readonly inLegend?: boolean;
}): JSX.Element {
  const { x, y, skipped } = props;
  const T = THIN_FIGURE_STYLE;
  const testId = props.inLegend === true ? undefined : skipped ? 'conflict-thin-skipped-vertex' : 'conflict-thin-vertex';
  return (
    <g data-testid={testId}>
      {skipped && (
        <>
          <circle cx={x} cy={y} r={T.skippedRadiusPx} fill="none" stroke={T.markHalo} strokeWidth={5} />
          <circle cx={x} cy={y} r={T.skippedRadiusPx} fill="none" stroke={T.mark} strokeWidth={2.5} />
        </>
      )}
      <circle cx={x} cy={y} r={T.vertexRadiusPx} fill={T.markHalo} stroke={T.mark} strokeWidth={1.5} />
    </g>
  );
}

function FigureSvg(props: {
  readonly figure: ThinFigure;
  readonly colorA: string;
  readonly colorB: string;
  readonly hatchId: string;
  readonly tags: { readonly a: string; readonly b: string } | undefined;
}): JSX.Element {
  const { figure, colorA, colorB, hatchId, tags } = props;
  const T = THIN_FIGURE_STYLE;
  const tagText = (text: string, at: { readonly x: number; readonly y: number } | undefined): JSX.Element | null =>
    at === undefined ? null : (
      <text
        x={at.x}
        y={at.y}
        fontSize={T.tagFontPx}
        fontWeight={700}
        textAnchor="middle"
        dominantBaseline="central"
        fill={T.mark}
        stroke={T.markHalo}
        strokeWidth={3}
        paintOrder="stroke"
        data-testid="conflict-thin-tag"
      >
        {text}
      </text>
    );
  return (
    <svg
      className="conflict-thin__svg"
      role="img"
      aria-label={THIN_OVERLAP_STRINGS.figureLabel}
      data-testid="conflict-thin-figure"
      data-stretch={String(figure.stretch)}
      width={figure.widthPx}
      height={figure.heightPx}
      viewBox={`0 0 ${String(figure.widthPx)} ${String(figure.heightPx)}`}
    >
      <defs>
        {/* 重なりは、斜めの縞で塗る。地物の色が赤でも見分けられる。 */}
        <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill={T.overlap} />
          <line x1="0" y1="0" x2="0" y2="6" stroke={T.hatch} strokeWidth="2.5" strokeOpacity="0.6" />
        </pattern>
      </defs>
      <path d={figure.aPath} fill={colorA} fillRule="evenodd" stroke={T.outline} strokeWidth={1.5} data-testid="conflict-thin-a" />
      <path d={figure.bPath} fill={colorB} fillRule="evenodd" stroke={T.outline} strokeWidth={1.5} data-testid="conflict-thin-b" />
      <path d={figure.overlapPath} fill={`url(#${hatchId})`} fillRule="evenodd" stroke={T.outline} strokeWidth={1.5} data-testid="conflict-thin-overlap" />
      {figure.vertices.map((v, i) => (
        <VertexMark key={i} x={v.x} y={v.y} skipped={v.skipped} />
      ))}
      {tags !== undefined && tagText(tags.a, figure.tagAt.a)}
      {tags !== undefined && tagText(tags.b, figure.tagAt.b)}
    </svg>
  );
}
