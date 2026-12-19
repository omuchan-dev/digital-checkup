# 🩺 デジタル健康診断

Windows PC と家のネットワークの「健康状態」を調べて、A〜D で判定する無料のセキュリティ診断ツールです。

> **English:** A free, no-install security checkup for Windows 10/11 PCs and home networks. It checks OS/app end-of-life, known vulnerabilities (JVN), antivirus, firewall, open ports, root certificates, the router and LAN devices, then grades the PC from A to D. Runs locally with PowerShell and a browser; results are never saved or sent. UI is in Japanese.

- インストール不要。Windows に入っている PowerShell とブラウザだけで動きます
- 診断結果は保存も送信もしません
- 問題が見つかったら、その場で直すボタンや設定画面へのボタンを出します

## できること

| 分野 | 調べる内容 |
|---|---|
| OS・ブラウザ | Windows とブラウザのバージョン、サポート期限 |
| アプリ | 入っているアプリのサポート期限、既知の脆弱性（JVN） |
| 周辺機器 | つながっている機器とドライバ |
| セキュリティ設定 | ウイルス対策、ファイアウォール、外から接続できるポート、ルート証明書 など |
| ネットワーク | ルーター、LAN につながっている機器、Bluetooth 機器 |

直すボタン（更新・アンインストール・設定を開く など）は、押したときだけ、確認ダイアログを出してから動きます。

## こんなときに

- Windows 10 のサポート終了が近くて、自分の PC が大丈夫か知りたい
- 古いままのアプリや、脆弱性のあるソフトが入っていないか確かめたい
- ウイルス対策・ファイアウォールが本当に有効か見たい
- 家の Wi-Fi ルーターや LAN に、知らない機器がつながっていないか見たい
- 家族や実家のパソコンをまとめて点検したい

## 使い方

1. [Code] → [Download ZIP] でダウンロードして展開する
2. `start.cmd` をダブルクリックする
3. 管理者の確認（UAC）で「はい」を押す
4. ブラウザで診断ページが開くので「チェックする」を押す

ページを閉じると、ツールも数秒で止まります。

### オプション

`start.cmd` の後ろに付けて実行します。

| オプション | 動き |
|---|---|
| `-DryRun` | 直すボタンを押しても実行しない。手順だけ表示する |
| `-NoElevate` | 管理者にならずに動かす（管理者が要る項目は調べられない） |
| `-NoOpen` | ブラウザを開かず、URL を表示する |
| `-Port N` | ポート番号を固定する（省略時はランダム） |

## 動作環境

- Windows 10 / 11
- Windows PowerShell 5.1

## プライバシーと安全性

- 診断の判定は、広告の報酬とは無関係です。要対応・注意の項目にだけ「PR」付きの買い替え候補リンクが出ることがあります（閉じられます。リンクに診断内容は入りません）
- 診断結果はメモリの中だけにあり、閉じると消えます。ファイルにも外部にも出しません
- ページは `127.0.0.1` からだけ、起動ごとに変わるランダムな URL で配ります
- ルーターや機器にはログインしません。パスワードや Wi-Fi のキーは読みません
- 公開データだけをダウンロードし、`%TEMP%\digital-checkup\` に控えを置きます（消しても次回また取り込みます）

| 公開データ | 取得元 |
|---|---|
| サポート期限 | [endoflife.date](https://endoflife.date/) |
| 脆弱性情報 | [JVN iPedia](https://jvndb.jvn.jp/) |
| ルート証明書の一覧 | Microsoft（Windows Update） |
| 機器メーカー表 | [IEEE OUI](https://standards-oui.ieee.org/)、[Bluetooth SIG](https://www.bluetooth.com/) |

winget など、ツールが呼び出す Windows の機能が、自分のログを PC 内に残すことはあります。

## 中身

```
start.cmd        起動
ps/              PowerShell（ローカルサーバー・情報収集・公開データ取得・直す処理）
web/             画面と判定（ブラウザの JavaScript）
data/rules/      判定ルール
tests/           テスト（開発用。Node.js が必要）
```

## よくある質問

**Q. 無料ですか？** はい。MIT ライセンスで、誰でも無料で使えます。

**Q. インストールは要りますか？** 要りません。ZIP を展開して `start.cmd` を実行するだけです。終わったらフォルダごと消せます。

**Q. 診断結果はどこかに送られますか？** 送りません。結果は PC のメモリの中だけにあり、ページを閉じると消えます。

**Q. ウイルス対策ソフトの代わりになりますか？** なりません。ウイルスを探すのではなく、更新漏れや設定の穴など「狙われやすい状態」を見つけるツールです。

**Q. Mac やスマホで使えますか？** 使えません。Windows 10 / 11 専用です。

## ライセンス

[MIT](LICENSE)
