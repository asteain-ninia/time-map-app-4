// 作図の道具が仮の線や強調を地図へ押し込む口（描く先）を、地図の描き手の参照から作る hook。
// 地図が載る前は参照が null で、どの口も何もしない。組み立て（App.tsx）が 1 か所で呼ぶ。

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
  // HB3-15(c): the merge / reparent target-highlight sinks. They share the renderer's
  // SINGLE tool-overlay slot (drawKnife) — knife / merge / reparent are mutually exclusive
  // tools, so only one ever feeds it at a time, and an idle/empty selection pushes `[]` so
  // the highlight clears on every reset path (教訓 5.2 / 5.18). Each reads the live renderer
  // through the ref, degrading to a no-op before the map mounts (the same late-binding
  // pattern drawSink / knifeDrawSink use).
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
  // U25: the ring-edit provisional overlay sink. Shares the SAME single tool-overlay
  // slot (drawKnife) — ring-edit / knife / merge / reparent are mutually exclusive
  // tools, so only one ever feeds it at a time; an idle draft pushes `[]` so the
  // overlay clears on every reset path (教訓 5.2 / 5.18).
  const ringEditDrawSink: RingEditDrawSink = useMemo(
    () => ({
      drawRingEdit(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawKnife(primitives);
      },
    }),
    [],
  );
  // U27: the drill (穴あけ) provisional region overlay sink. Shares the SAME single
  // tool-overlay slot (drawKnife) — drill / ring-edit / knife / merge / reparent are
  // mutually exclusive tools, so only one ever feeds it at a time; an empty region
  // pushes `[]` so the overlay clears on every reset path (教訓 5.2 / 5.18).
  const drillDrawSink: DrillDrawSink = useMemo(
    () => ({
      drawDrill(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawKnife(primitives);
      },
    }),
    [],
  );
  // U37: the PERSISTENT survey layer sink (FR-14 / FR-15). Deliberately NOT the
  // shared single tool-overlay slot (drawKnife): the confirmed survey lines must
  // survive other tools' overlay pushes / `[]` resets and stay visible after
  // survey mode is exited (FR-15) — the renderer keeps them in a dedicated slot
  // (host-ports drawSurvey) composited under the edit handles / tool overlay.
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
