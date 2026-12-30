// id の採番。時刻と通し番号を組み合わせる。時刻だけでは、同じミリ秒の中で重なる。
//
// 状態は呼び出し側が持ち、新しい状態を受け取る。時刻も渡してもらう。テストで結果が
// 決まるようにするため。

/**
 * 採番の状態。`counter` は、同じ時刻の中で id を分ける通し番号。`time` は最後に見た時刻で、
 * 時計が戻っても小さくしない。
 */
export interface IdGeneratorState {
  readonly counter: number;
  readonly time: number;
}

/** 時刻（ミリ秒など）を返す関数。 */
export type TimeSource = () => number;

export interface GeneratedId {
  readonly value: string;
  readonly state: IdGeneratorState;
}

/**
 * id が既に使われているかの判定。`ReadonlySet<string>` のほか、いくつかの集合をまとめて
 * 見るものも渡せる。
 */
export interface IdReservation {
  has(id: string): boolean;
}

export function createIdGeneratorState(
  initialTime = 0,
  initialCounter = 0,
): IdGeneratorState {
  return { counter: initialCounter, time: initialTime };
}

function formatId(prefix: string, time: number, counter: number): string {
  // 36 進数で短くする。
  return `${prefix}-${time.toString(36)}-${counter.toString(36)}`;
}

/**
 * 次の id を採番する。`existing` にある id は飛ばす。`prefix` は、id の種類を表す短い
 * 文字（`v`・`f`・`r` など）。
 */
export function nextRawId(
  prefix: string,
  state: IdGeneratorState,
  now: TimeSource,
  existing?: IdReservation,
): GeneratedId {
  const observed = now();
  const time = observed > state.time ? observed : state.time;
  let counter = state.counter;

  // 使われていない id になるまで、番号を進める。
  let candidate = formatId(prefix, time, counter);
  while (existing?.has(candidate) === true) {
    counter += 1;
    candidate = formatId(prefix, time, counter);
  }

  return {
    value: candidate,
    state: { counter: counter + 1, time },
  };
}
