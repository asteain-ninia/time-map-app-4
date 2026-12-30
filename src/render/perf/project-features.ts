// 計測のために、歴史の錨のあるプロジェクトを、ある年の描画の入力に直す。アプリと同じ
// `existingSliceAt` で年の状態を求めるので、錨をたどる処理も実際に通る。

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
 * 地物 1 件を描画の入力に直す。集約地物は自分の形を持たないので null（末端地物だけを描く）。
 * 頂点が見つからない地物も null。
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
      // 領土の輪と、その穴を 1 つの片にする。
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
 * プロジェクトを `time` の年の状態にし、描画の入力に直す。`scale` は、描ける地物の数と、歴史
 * 1 つあたりの錨の数の平均を、データから数えたもの。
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

/** 計測する年（0 年）。作った地物は全部 0 年に最初の錨があるので、全部が描かれる。 */
export function defaultMeasurementTime(): TimePoint {
  return timePointYear(0);
}

/** 合成プロジェクトの暦法。生成器に合わせてグレゴリオ暦を返す。 */
export function syntheticCalendar(): Calendar {
  return getCalendar('gregorian');
}
