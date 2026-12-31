// 作図ツールが仮の線や強調を地図に渡す出力先を、レンダラーの参照から作る hook。地図のマウント前は
// 何もしない。
//
// `drawKnife` の枠は、同時に使われないツール（分割・結合・所属変更・輪郭・穴あけ）が共有し、
// `[]` を渡して消す。

import { useMemo, type MutableRefObject } from 'react';
import type { AddHostPorts } from '../add/host-ports';
import type { AddDrawSink } from '../add/AddToolController';
import type { DrawPrimitive } from '../../render/map-renderer';
import type { KnifeDrawSink } from '../knife/index';
import type { MergeDrawSink } from '../merge/index';
import type { ReparentDrawSink } from '../reparent/index';
import type { RingEditDrawSink } from '../ring-edit/index';
import type { DrillDrawSink } from '../drill/index';
import type { SurveyDrawSink } from '../survey/index';

export interface ToolDrawSinks {
  readonly drawSink: AddDrawSink;
  readonly knifeDrawSink: KnifeDrawSink;
  readonly mergeDrawSink: MergeDrawSink;
  readonly reparentDrawSink: ReparentDrawSink;
  readonly ringEditDrawSink: RingEditDrawSink;
  readonly drillDrawSink: DrillDrawSink;
  readonly surveyDrawSink: SurveyDrawSink;
}

export function useToolDrawSinks(rendererRef: MutableRefObject<AddHostPorts | null>): ToolDrawSinks {
  const drawSink: AddDrawSink = useMemo(
    () => ({
      drawAdd(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawAdd(primitives);
      },
    }),
    [],
  );
  const knifeDrawSink: KnifeDrawSink = useMemo(
    () => ({
      drawKnife(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawKnife(primitives);
      },
    }),
    [],
  );
  const mergeDrawSink: MergeDrawSink = useMemo(
    () => ({
      drawHighlight(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawKnife(primitives);
      },
    }),
    [],
  );
  const reparentDrawSink: ReparentDrawSink = useMemo(
    () => ({
      drawHighlight(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawKnife(primitives);
      },
    }),
    [],
  );
  const ringEditDrawSink: RingEditDrawSink = useMemo(
    () => ({
      drawRingEdit(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawKnife(primitives);
      },
    }),
    [],
  );
  const drillDrawSink: DrillDrawSink = useMemo(
    () => ({
      drawDrill(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawKnife(primitives);
      },
    }),
    [],
  );
  // 確定済みの測量線は、ほかのツールの更新や `[]` で消えてはならず、測量を終えても残る。そのため、
  // 共有の `drawKnife` ではなく専用の枠 `drawSurvey` を使う。
  const surveyDrawSink: SurveyDrawSink = useMemo(
    () => ({
      drawSurvey(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawSurvey(primitives);
      },
    }),
    [],
  );
  return {
    drawSink,
    knifeDrawSink,
    mergeDrawSink,
    reparentDrawSink,
    ringEditDrawSink,
    drillDrawSink,
    surveyDrawSink,
  };
}
