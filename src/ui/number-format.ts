/** 小数点より前の整数部だけを3桁で区切る。ロケールと丸め方には依存しない。 */
export function groupIntegerDigits(value: number): string {
  return String(value).replace(/^-?\d+/u, (integer) => integer.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
}
