// 見本のページで、操作の手順の時刻を押すと、動画をその時刻へ移して再生する。
// スクリプトが動かなくても、動画とリンクはそのまま使える（リンクはここで足さない）。
'use strict';

document.addEventListener('click', (event) => {
  const button = event.target instanceof Element ? event.target.closest('button.seek') : null;
  if (button === null) return;
  const video = document.querySelector('main video');
  if (video === null) return;
  video.currentTime = Number(button.getAttribute('data-seek'));
  video.play().catch(() => {
    // 自動再生を断られたら、移すだけにする
  });
  video.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
});
