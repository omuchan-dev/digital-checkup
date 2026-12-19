// 「買い替え候補」リンクの設定と組み立て（PR・楽天アフィリエイト）。
//   affiliateId が空なら何も出さない。外すときは空にするだけ。
//   診断の内容（型番・ソフト名）は URL に入れない。検索語は下の固定のものだけ。
//   判定（bad / warn / ok）は promo.js を見ない。リンクは判定の後に付くだけ。
window.PROMO = {
  config: {
    affiliateId: '5b2accbf.5aefe5a7.5b2accc0.fd4ceb41',
    enabled: true
  },
  keywords: {
    router: 'Wi-Fi ルーター Wi-Fi6',
    os: 'ノートパソコン Windows 11'
  },
  // 項目の status が bad / warn のときだけ { url, label } を返す。それ以外は null
  linkFor: function (item) {
    var c = this.config;
    if (!c.enabled || !c.affiliateId || !item) return null;
    if (item.status !== 'bad' && item.status !== 'warn') return null;
    // 本文が買い替えを勧めている項目だけ：ルーターはサポート終了の bad と更新停止の warn（ファーム更新ありの bad は除く）、OS は bad だけ
    var kind = null;
    if (item.group === 'ルーター' || item.id === 'router') {
      var ended = item.eol && new Date(item.eol).getTime() < Date.now();
      if ((item.status === 'bad' && ended) || item.status === 'warn') kind = 'router';
    } else if (item.id === 'os' && item.status === 'bad') kind = 'os';
    if (!kind) return null;
    var target = 'https://search.rakuten.co.jp/search/mall/' + encodeURIComponent(this.keywords[kind]) + '/';
    return {
      url: 'https://hb.afl.rakuten.co.jp/hgc/' + encodeURIComponent(c.affiliateId) + '/?pc=' + encodeURIComponent(target),
      label: kind === 'router' ? 'ルーターの買い替え候補を楽天で見る' : 'PC の買い替え候補を楽天で見る'
    };
  }
};
