// 作図ツールが仮の線や強調表示を地図に渡す出力先を、レンダラーの参照から生成する hook。
// 地図のマウント前は参照が null であるため、どの出力先も何もしない。
// `App.tsx` から 1 か所だけ呼ばれる。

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
  // HB3-15(c): 合体（結合）および所属変更の対象強調用の出力先。
  // レンダラーの単一のツールオーバーレイ枠（`drawKnife`）を共有する。
  // 分割ツール・合体（結合）・所属変更は排他的なツールなので同時に使われることはなく、
  // 未選択時やリセット時には `[]` を渡して強調表示を消去する（教訓 5.2 / 5.18）。
  // いずれも ref 経由で最新のレンダラーを参照し、地図のマウント前は何もしない。
  // これは `drawSink` や `knifeDrawSink` と同じ遅延バインドの形式である。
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
  // U25: リング編集の仮表示オーバーレイ用の出力先。同じ単一のツールオーバーレイ枠（`drawKnife`）を
  // 共有する。リング編集・分割ツール・合体（結合）・所属変更は排他的なツールなので同時に
  // 使われることはなく、作成中の形がないときやリセット時には `[]` を渡してオーバーレイを消去する
  // （教訓 5.2 / 5.18）。
  const ringEditDrawSink: RingEditDrawSink = useMemo(
    () => ({
      drawRingEdit(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawKnife(primitives);
      },
    }),
    [],
  );
  // U27: 穴あけの仮領域オーバーレイ用の出力先。同じ単一のツールオーバーレイ枠（`drawKnife`）を
  // 共有する。穴あけ・リング編集・分割ツール・合体（結合）・所属変更は排他的なツールなので同時に
  // 使われることはなく、領域が空のときやリセット時には `[]` を渡してオーバーレイを消去する
  // （教訓 5.2 / 5.18）。
  const drillDrawSink: DrillDrawSink = useMemo(
    () => ({
      drawDrill(primitives: readonly DrawPrimitive[]): void {
        rendererRef.current?.drawKnife(primitives);
      },
    }),
    [],
  );
  // U37: 永続的な測量レイヤー用の出力先（FR-14 / FR-15）。
  // 共有のツールオーバーレイ枠（`drawKnife`）は意図的に使用しない。
  // 確定済みの測量線は、他ツールによるオーバーレイ更新や `[]` による消去の影響を受けず、
  // 測量モード終了後も表示を維持する必要がある（FR-15）。
  // レンダラーはこれらを専用枠（host-ports の `drawSurvey`）に保持し、編集ハンドルやツール
  // オーバーレイの下に合成して描画する。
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
