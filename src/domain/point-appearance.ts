// B890: 点情報の見た目。歴史の錨が持つ値で、既定値は鍵ごと書かなくてよい。
// 点の描画・属性・錨編集・保存は同じ種類と既定値を使う。
export const POINT_ICON = {
  Circle: 'circle',
  Square: 'square',
  Triangle: 'triangle',
  Star: 'star',
  DoubleCircle: 'double-circle',
} as const;

export type PointIcon = (typeof POINT_ICON)[keyof typeof POINT_ICON];

export const POINT_SIZE = {
  Small: 'small',
  Medium: 'medium',
  Large: 'large',
} as const;

export type PointSize = (typeof POINT_SIZE)[keyof typeof POINT_SIZE];

export const DEFAULT_POINT_ICON = POINT_ICON.Circle;
export const DEFAULT_POINT_SIZE = POINT_SIZE.Medium;

export interface PointAppearance {
  readonly pointIcon?: PointIcon;
  readonly pointSize?: PointSize;
}

export function pointIconOf(point: PointAppearance): PointIcon {
  return point.pointIcon ?? DEFAULT_POINT_ICON;
}

export function pointSizeOf(point: PointAppearance): PointSize {
  return point.pointSize ?? DEFAULT_POINT_SIZE;
}

export function pointAppearanceEqual(a: PointAppearance, b: PointAppearance): boolean {
  return pointIconOf(a) === pointIconOf(b) && pointSizeOf(a) === pointSizeOf(b);
}

/** 既定値は欠落と同じなので、書くときは非既定の値だけを持つ。 */
export function pointAppearanceFields(point: PointAppearance): PointAppearance {
  const icon = pointIconOf(point);
  const size = pointSizeOf(point);
  return {
    ...(icon === DEFAULT_POINT_ICON ? {} : { pointIcon: icon }),
    ...(size === DEFAULT_POINT_SIZE ? {} : { pointSize: size }),
  };
}

export function isPointIcon(value: string): value is PointIcon {
  return Object.values<string>(POINT_ICON).includes(value);
}

export function isPointSize(value: string): value is PointSize {
  return Object.values<string>(POINT_SIZE).includes(value);
}
