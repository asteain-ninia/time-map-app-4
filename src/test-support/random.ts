/** 種から決まる乱数（線形合同法）。呼ぶたびに 0 以上 `count` 未満の整数を返す。 */
export function randomIndexOf(seed: number): (count: number) => number {
  let state = seed;
  return (count) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * count);
  };
}
