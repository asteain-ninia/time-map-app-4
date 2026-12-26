/** 区切って進める計算を、譲らずに最後まで走らせる。 */
export function finishProcessSteps<T>(steps: Generator<unknown, T, void>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
