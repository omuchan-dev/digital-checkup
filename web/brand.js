// 作者名の表示用。生成ファイル（手で直さない）
window.BRAND = {
  "name": "omuchan",
  "mascot": "オムちゃん",
  "emoji": "🐱",
  "byline": "🐱 Developed by Omu-Chan",
  "url": ""
};
(function () {
  function fill() {
    var b = window.BRAND;
    document.querySelectorAll('[data-brand]').forEach(function (el) {
      var v = b[el.getAttribute('data-brand')];
      if (el.tagName === 'A') { if (v) el.href = v; else el.hidden = true; }
      else el.textContent = v || '';
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fill); else fill();
})();
