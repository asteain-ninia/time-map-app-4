// 計算ライブラリの写しに入れた、終わらない走査の見張り（B931・B932。技術方針 §2.8）。
// 見張りが無いと 1 つの呼び出しが戻らず、vitest の時間切れでも止められないので、別のスレッドで動かして止める。
import { Worker } from 'node:worker_threads';

import { describe, expect, it } from 'vitest';

type Ring = readonly (readonly [number, number])[];

const WORKER = `
import { parentPort, workerData } from 'node:worker_threads';
const { default: pc } = await import(workerData.library);
for (const op of ['union', 'difference', 'intersection']) {
  try {
    parentPort.postMessage(op + ': ' + JSON.stringify(pc[op]([workerData.a], [workerData.b])));
  } catch (error) {
    parentPort.postMessage(op + ': ' + error.message);
  }
}`;

/** 3 つの演算の答えか例外の文。`ms` のうちに戻らなければ、戻った分だけを返す。 */
async function answers(a: Ring, b: Ring, ms: number): Promise<string[]> {
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(WORKER)}`), {
    workerData: { a: [a], b: [b], library: new URL('./polygon-clipping.js', import.meta.url).href },
  });
  const got: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    worker.on('error', reject);
    worker.on('message', (message: string) => {
      got.push(message);
      if (got.length === 3) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  await worker.terminate();
  return got;
}

describe('終わらない走査', () => {
  it('吸収された辺を飛ばす所で同じ辺を回り続ける組は、例外にする（B931）', async () => {
    const land: Ring = [[-47.1291474, 36.5405169], [-42.2896748, 36.8573346], [-42.5229148, 43.7062084], [-47.6425401, 43.5181772]];
    const needle: Ring = [[-42.5229149, 43.7062083], [-48.5997446, 43.5902342], [-48.5997445, 43.5902342]];
    for (const [a, b] of [[land, needle], [needle, land]] as const) {
      expect(await answers(a, b, 4000)).toEqual([
        expect.stringMatching(/^union: Infinite loop/),
        expect.stringMatching(/^difference: Infinite loop/),
        expect.stringMatching(/^intersection: Infinite loop/),
      ]);
    }
  }, 20_000);

  it('ほぼ平行な 2 本の辺が交わり続ける組は、待ち行列の上限まで続けずに例外にする（B932）', async () => {
    const a: Ring = [[97, 54], [94, 50], [90, 47], [93, 47], [102, 44], [104, 40]];
    const b: Ring = [[103.1564804, 41.6870392], [94, 50], [93, 47]];
    expect(await answers(a, b, 10_000)).toEqual([
      expect.stringMatching(/^union: Infinite loop when splitting the same two edges/),
      expect.stringMatching(/^difference: Infinite loop when splitting the same two edges/),
      expect.stringMatching(/^intersection: Infinite loop when splitting the same two edges/),
    ]);
  }, 20_000);
});
