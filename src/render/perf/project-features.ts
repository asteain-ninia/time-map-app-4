// U42 のドメインから描画への計測用アダプタ（受け入れ基準 2、統合の接続点）。
//
// このモジュールが性能計測を実データに基づくものにする接続点である。
// ハーネスの入口（`runPerfHarness`）は描画フレームのコストを測る。
// しかし実際に実行すべき NFR 5.2 規模は「5,000 オブジェクト × 平均 10 錨」である。
// 歴史の錨はドメイン側（`generateSyntheticProject` が作る `DomainProject`）にしか存在しない。
// U19 の描画ベンチマークは `EvaluatedFeature[]` を描くが、この型は歴史の錨を持たない。
// 未接続のままだとハーネスは歴史の錨を持たない描画データを測ることになり、NFR 規模の歴史の錨の
// 次元が使われない。記録される `scale` もデータではなく定数になってしまう。
//
// このモジュールは、その差を埋める唯一の型付きアダプタである。
// 歴史の錨を持つ `DomainProject` を受け取り、各要素の歴史の錨の列を指定した歴上点で実際のドメイン
// 解決経路（`existingSliceAt`）に通す。これはアプリが描画時に使うのと同じ年の断面であり、
// すべての歴史の錨の列を実際にたどって有効な完全状態のスナップショットを選択する（§5.8）。
// その解決済みスナップショットを描画用の `EvaluatedFeature` に平坦化して変換し、
// さらに実際に計測した規模（解決済み地物数と実際の歴史の錨の平均数）を返す。
// ハーネスはこの実測した規模をレコードに記録し、定数は使わない（受け入れ基準 2: 規模が実測と
// 一致する機械可読レコード）。
//
// 層と依存方向（技術方針 2.13）: `render` 層に置き、内側の `domain` 層だけに依存する。
// 純粋性: 新しい配列を生成し、入力を変更しない。

import type { Feature } from '../../domain/feature';
import { existingSliceAt } from '../../domain/hierarchy/existence';
import { getCalendar } from '../../domain/time/calendar';
import type { Calendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { TimePoint } from '../../domain/time/time-point';
import { getVertex } from '../../domain/vertex';
import type { VertexStore } from '../../domain/vertex';
import type { DomainProject } from '../../domain/persistence/serialize';
import { totalAnchorCount } from '../../domain/perf/synthetic';

import type {
  EvaluatedArea,
  EvaluatedFeature,
  EvaluatedLine,
  EvaluatedPoint,
  FeatureStyle,
} from '../feature-layer';

/** 合成の描画用地物に付ける表示スタイル。見た目だけの設定である。 */
const SYNTHETIC_STYLE: FeatureStyle = {
  fill: '#3366cc',
  stroke: '#1a3366',
  selectedColor: '#00e5ff',
};

/** 計測用にドメインのプロジェクトを評価した結果。 */
export interface ProjectFeatureScene {
  /** ハーネスが描画する描画用地物。解決済みのドメイン地物 1 件につき 1 件になる。 */
  readonly features: readonly EvaluatedFeature[];
  /** 実際に計測を実行したデータの規模。定数ではない。 */
  readonly scale: { readonly objectCount: number; readonly meanAnchorsPerFeature: number };
}

/**
 * 解決済みのドメインの `Feature` 1 件（およびそのスナップショットの頂点ストア）を、
 * 描画用の `EvaluatedFeature` に変換する。集約地物は独自の形状を持たず、その領域は U08 が算出する和
 * 集合から導かれるため、ここでは出力しない。描画できるのは集約地物がまとめる末端地物だけである
 * （受け入れ基準: 省略は描画指示に現れない）。頂点を解決できない地物は読み飛ばし、null を返す。
 * 純粋関数である。
 */
function toEvaluatedFeature(
  feature: Feature,
  vertices: VertexStore,
): EvaluatedFeature | null {
  switch (feature.kind) {
    case 'point': {
      const v = getVertex(vertices, feature.vertexId);
      if (v === undefined) return null;
      const point: EvaluatedPoint = {
        kind: 'point',
        id: feature.id as string,
        at: { lon: v.coordinate.lon, lat: v.coordinate.lat },
        style: SYNTHETIC_STYLE,
        label: feature.id as string,
        selected: false,
      };
      return point;
    }
    case 'line': {
      const pts: { lon: number; lat: number }[] = [];
      for (const id of feature.vertexIds) {
        const v = getVertex(vertices, id);
        if (v === undefined) return null;
        pts.push({ lon: v.coordinate.lon, lat: v.coordinate.lat });
      }
      const line: EvaluatedLine = {
        kind: 'line',
        id: feature.id as string,
        points: pts,
        style: SYNTHETIC_STYLE,
        label: feature.id as string,
        selected: false,
      };
      return line;
    }
    case 'leaf': {
      // 各領土リングとそれに属する穴リングを 1 つのポリゴン片にする。
      // これにより穴の中の飛び地は独立した片になる（教訓 5.1 全片保持）。
      const territories = feature.shape.rings.filter((r) => r.kind === 'territory');
      const holes = feature.shape.rings.filter((r) => r.kind === 'hole');
      const polygons: { lon: number; lat: number }[][][] = [];
      for (const terr of territories) {
        const outer: { lon: number; lat: number }[] = [];
        for (const id of terr.vertexIds) {
          const v = getVertex(vertices, id);
          if (v === undefined) return null;
          outer.push({ lon: v.coordinate.lon, lat: v.coordinate.lat });
        }
        const childHoles = holes.filter((h) => h.parentRingId === terr.id);
        const rings: { lon: number; lat: number }[][] = [outer];
        for (const hole of childHoles) {
          const ring: { lon: number; lat: number }[] = [];
          for (const id of hole.vertexIds) {
            const v = getVertex(vertices, id);
            if (v === undefined) return null;
            ring.push({ lon: v.coordinate.lon, lat: v.coordinate.lat });
          }
          rings.push(ring);
        }
        polygons.push(rings);
      }
      if (polygons.length === 0) return null;
      const area: EvaluatedArea = {
        kind: 'area',
        id: feature.id as string,
        shape: polygons,
        style: SYNTHETIC_STYLE,
        label: feature.id as string,
        selected: false,
      };
      return area;
    }
    case 'aggregate':
      // 独自の形状を持たない。下位領域である同じスナップショット内の末端地物が出力される。
      return null;
    default:
      return null;
  }
}

/**
 * 合成の {@link DomainProject} を指定した歴上点で評価し、ハーネスが計測する描画シーンに変換する。
 * すべての地物の履歴について、歴史の錨の列を `time` で実際のドメイン経路（`existingSliceAt`、
 * アプリが描画する同じ年の断面）を通して解決する。これにより歴史の錨の列が実際にたどられ、
 * NFR 5.2 の歴史の錨の次元が迂回されずに使われる。その後、有効な歴史の錨の完全状態
 * スナップショットを描画用地物に平坦化して変換する。
 *
 * 返り値の `scale` はデータから計算する。`objectCount` は解決済みの描画可能な地物数であり、
 * `meanAnchorsPerFeature` はプロジェクト全体の歴史の錨の総数を履歴数で割った実際の平均値である。
 * ハーネスは定数ではなくこの値をレコードに記録する（受け入れ基準 2）。
 * 純粋関数であり、時計を参照せず入力を変更しない。
 */
export function evaluateProjectForMeasurement(
  project: DomainProject,
  time: TimePoint,
  calendar: Calendar,
): ProjectFeatureScene {
  const features: EvaluatedFeature[] = [];
  for (const entry of existingSliceAt(project.histories, time, calendar).entries) {
    for (const feature of entry.features) {
      const evaluated = toEvaluatedFeature(feature, entry.vertices);
      if (evaluated !== null) features.push(evaluated);
    }
  }

  const historyCount = project.histories.length;
  const meanAnchorsPerFeature =
    historyCount === 0 ? 0 : totalAnchorCount(project) / historyCount;

  return {
    features,
    scale: {
      objectCount: features.length,
      meanAnchorsPerFeature,
    },
  };
}

/**
 * 合成ハーネスの既定の評価時刻は 0 年である。生成されたすべての地物の最初の歴史の錨
 * （`timePointYear(0)`）が有効になるため、プロジェクト全体が存在状態として解決され、
 * NFR の全規模が実体化される。ハーネスとテストで計測時刻を一致させるために公開し、
 * ここだけで定義する。
 */
export function defaultMeasurementTime(): TimePoint {
  return timePointYear(0);
}

/** 合成プロジェクトの暦法。生成器に合わせてグレゴリオ暦を返す。 */
export function syntheticCalendar(): Calendar {
  return getCalendar('gregorian');
}
