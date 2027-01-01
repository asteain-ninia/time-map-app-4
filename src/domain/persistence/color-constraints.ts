// 色選択器が返し、描画の不透明度などの計算でも使う6桁の RGB。
export function isRgbHexColor(value: unknown): boolean {
  return typeof value === 'string' && value.length === 7 && /^#[0-9a-f]{6}$/i.test(value);
}
