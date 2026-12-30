// マニュアルのページで動くスクリプト。<head> で defer を付けずに読む。描画の前にフォントを
// 当てないと、端末のフォントを選んだ人にも、ページを移るたびに asteain が一瞬出る。
//
// 動かなくても、ページは読め、動画とリンクも使える（リンクはここで足さない）。
'use strict';

// フォントの切り替え（［asteain］と［端末のフォント］）。選んだものを html の data-font に入れ
// （style.css が見る）、localStorage に残して次のページへ引き継ぐ。
(() => {
  const storageKey = 'gimoza-manual-font';
  const root = document.documentElement;
  const normalize = (value) => (value === 'device' ? 'device' : 'asteain');

  const readStored = () => {
    try {
      return localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  };

  const persist = (value) => {
    try {
      localStorage.setItem(storageKey, value);
    } catch {
      // 残せなくても、このページでは切り替える
    }
  };

  // 選んでいる方のボタンを押した形にする
  const mark = () => {
    for (const button of document.querySelectorAll('.font-switch button[data-font]')) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-font') === root.dataset.font));
    }
  };

  const apply = (value) => {
    root.dataset.font = normalize(value);
    mark();
  };

  apply(readStored());

  document.addEventListener('DOMContentLoaded', () => {
    const group = document.querySelector('.font-switch');
    if (group !== null) group.hidden = false;
    mark();
  });

  // 別のタブで切り替えたら、こちらも合わせる
  window.addEventListener('storage', (event) => {
    if (event.key === storageKey) apply(event.newValue);
  });

  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('.font-switch button[data-font]') : null;
    if (button === null) return;
    apply(button.getAttribute('data-font'));
    persist(root.dataset.font);
  });
})();

// 手順の時刻を押すと、動画をその時刻へ移して再生する。
document.addEventListener('click', (event) => {
  const button = event.target instanceof Element ? event.target.closest('button.seek') : null;
  if (button === null) return;
  // 操作の章は 1 つのページに節ごとの動画があるので、押した時刻と同じ節の動画を動かす。
  const video = button.closest('section')?.querySelector('video') ?? document.querySelector('main video');
  if (video === null) return;
  video.currentTime = Number(button.getAttribute('data-seek'));
  video.play().catch(() => {
    // 自動再生を断られたら、移すだけにする
  });
  video.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
});
