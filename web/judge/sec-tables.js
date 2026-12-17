// sec-tables.js: 旧 Python 版 の定数表（画面の静的表）。日本語の文字列は Python とバイト一致させる。
// 実行する argv の表は PS 側に持つ。ここの TOOLS は「ボタンの文字と説明」だけ。
export const G1 = 'Windows の守り', G2 = '外部からの接続', G3 = '改ざんの確認', G4 = 'アカウント・Wi-Fi';

// [uri, label, desc]
export const SETTINGS = {
  defender: ['ms-settings:windowsdefender', 'Windows セキュリティを開く', '設定の Windows セキュリティを開きます。'],
  firewall: ['windowsdefender://network', 'ファイアウォールの設定を開く', 'Windows セキュリティのファイアウォールとネットワーク保護を開きます。'],
  windowsupdate: ['ms-settings:windowsupdate', 'Windows Update を開く', '設定の Windows Update を開きます。'],
  deviceencryption: ['ms-settings:deviceencryption', 'デバイスの暗号化を開く', '設定のデバイスの暗号化を開きます。'],
  activation: ['ms-settings:activation', 'ライセンス認証を開く', '設定のライセンス認証を開きます（Pro へのアップグレードはここから）。'],
  devicesecurity: ['windowsdefender://devicesecurity', 'デバイスのセキュリティを開く', 'Windows セキュリティのデバイス セキュリティを開きます。'],
  coreisolation: ['windowsdefender://coreisolation', 'コア分離を開く', 'Windows セキュリティのコア分離（メモリ整合性）を開きます。'],
  appbrowser: ['windowsdefender://appbrowser', 'アプリとブラウザーの制御を開く', 'Windows セキュリティのアプリとブラウザーの制御を開きます。'],
  remotedesktop: ['ms-settings:remotedesktop', 'リモート デスクトップの設定を開く', '設定のリモート デスクトップを開きます。'],
  optionalfeatures: ['ms-settings:optionalfeatures', 'オプション機能を開く', '設定のオプション機能を開きます。'],
  proxy: ['ms-settings:network-proxy', 'プロキシの設定を開く', '設定のプロキシを開きます。'],
  startupapps: ['ms-settings:startupapps', 'スタートアップ アプリを開く', '設定のスタートアップ アプリを開きます。'],
  signin: ['ms-settings:signinoptions', 'サインイン オプションを開く', '設定のサインイン オプションを開きます。'],
  otherusers: ['ms-settings:otherusers', 'ほかのユーザーを開く', '設定のアカウント（家族とほかのユーザー）を開きます。'],
  wifi: ['ms-settings:network-wifi', 'Wi-Fi の設定を開く', '設定の Wi-Fi を開きます。'],
  wifisaved: ['ms-settings:network-wifisettings', '保存済みの Wi-Fi を開く', '設定の既知のネットワークの管理を開きます。'],
  network: ['ms-settings:network', 'ネットワークの設定を開く', '設定のネットワークを開きます。'],
  networkadv: ['ms-settings:network-advancedsettings', 'ネットワークの詳細設定を開く', '設定のネットワークの詳細設定（アダプターごとの DNS など）を開きます。'],
};

// 管理ツール（key → [ボタンの文字, 説明]）
export const TOOLS = {
  hosts: ['hosts を開く', 'メモ帳で hosts ファイルを開きます。このツールを管理者で起動しているときは、そのまま保存できます。'],
  firewall_adv: ['ファイアウォールの詳細を開く', 'セキュリティが強化された Windows Defender ファイアウォール（受信の規則など）を開きます。'],
  resmon: ['リソースモニターを開く', 'リソース モニターを開きます。「ネットワーク」タブの「待ち受けポート」で、ポートごとのアプリが分かります。'],
  certmgr: ['証明書（このユーザー）を開く', '証明書マネージャー（現在のユーザー）を開きます。「信頼されたルート証明機関」に入っています。'],
  certlm: ['証明書（この PC）を開く', '証明書マネージャー（ローカル コンピューター）を開きます。'],
  fsmgmt: ['共有フォルダーを開く', '共有フォルダーの管理を開きます。「共有」で一覧・共有の停止ができます。'],
  services: ['サービスを開く', 'サービスの一覧を開きます（ポート 445 は「Server」サービス）。'],
  taskschd: ['タスク スケジューラを開く', 'タスク スケジューラを開きます（起動時に動く物の一部はここにあります）。'],
  netplwiz: ['ユーザー アカウントを開く', 'ユーザー アカウント（netplwiz）を開きます。自動サインインやアカウントの確認ができます。'],
  uac: ['UAC の設定を開く', 'ユーザー アカウント制御の設定を開きます。'],
  ncpa: ['ネットワーク接続を開く', 'ネットワーク接続（アダプターの一覧）を開きます。アダプターのプロパティで DNS を変えられます。'],
  msinfo32: ['システム情報を開く', 'システム情報を開きます（セキュア ブートの状態が載っています）。'],
  winfeatures: ['Windows の機能を開く', '「Windows の機能の有効化または無効化」を開きます（SMB 1.0 はここ）。'],
};

// 行ごとの「開く」ボタン（状態に関係なく出す）
export const OPEN_FOR = {
  av: ['defender'], fw: ['firewall', 'tool:firewall_adv'], wu: ['windowsupdate'],
  bitlocker: ['deviceencryption'], uac: ['tool:uac'], secureboot: ['devicesecurity', 'tool:msinfo32'],
  hvci: ['coreisolation'], sac: ['appbrowser'], rdp: ['remotedesktop'], smb1: ['tool:winfeatures'],
  shares: ['tool:fsmgmt'], ports: ['tool:resmon', 'tool:firewall_adv'], 'ports-list': ['tool:resmon', 'tool:firewall_adv', 'tool:services'],
  'ports-risk': [], hosts: ['tool:hosts'],
  dns: ['networkadv', 'tool:ncpa'], proxy: ['proxy'], certs: ['tool:certlm', 'tool:certmgr'],
  'certs-user': ['tool:certmgr'], autostart: ['startupapps', 'tool:taskschd'], 'autostart-risk': ['startupapps', 'tool:taskschd'],
  autologon: ['tool:netplwiz', 'signin'], accounts: ['otherusers', 'tool:netplwiz'], guest: ['otherusers', 'tool:netplwiz'],
  nopass: ['otherusers', 'tool:netplwiz'], admins: ['otherusers', 'tool:netplwiz'],
  'wifi-cur': ['wifi'], 'wifi-saved': ['wifisaved'],
};

export const RISK = { 21: 'FTP', 23: 'Telnet', 3389: 'リモート デスクトップ', 445: 'ファイル共有', 5900: 'VNC' };
export const NEED = {
  445: 'ファイル共有(445) は、この PC のフォルダや、この PC につないだプリンターを、家の他の PC から使うときに必要です。ネットワーク プリンターに印刷するだけなら要りません。',
  3389: '3389 は、他の PC からリモート デスクトップでこの PC に入るときに必要です。',
};
// Python の \w は Unicode。JS は \p{L}\p{N}_ で近づける
export const FW_NAME = /^[\p{L}\p{N}_.{}\-]{1,120}$/u;
export const PORT_HELP = {
  'tool:resmon': '「リソースモニターを開く」→「ネットワーク」タブ →「待ち受けポート」で、ポートごとのアプリが分かります',
  'tool:firewall_adv': '「ファイアウォールの詳細を開く」→ 左の「受信の規則」で、外からの接続を許している規則が見られます。要らない規則は右クリック →「規則の無効化」',
  'tool:services': '「サービスを開く」→「Server」が 445（ファイル共有）です。使わないなら、ダブルクリック →「スタートアップの種類」を「無効」にして「停止」',
};

export const FAMOUS = /(?:^|\.)(?:google|googleapis|gstatic|youtube|microsoft|live|office|office365|outlook|bing|apple|icloud|amazon|amazon\.co\.jp|facebook|instagram|twitter|x|paypal|yahoo|rakuten|line|github|dropbox|netflix|mufg|smbc|mizuho|jp-bank|japanpost|resonabank|smbc-card|aeon|sbisec|nomura|daiwa|rakuten-sec|paypay|docomo|au|softbank)\.(?:com|co\.jp|jp|net|me|co)$/i;
export const SECURITY_DOM = /(?:windowsupdate|update\.microsoft|download\.microsoft|delivery\.mp\.microsoft|smartscreen|defender|kaspersky|symantec|norton|mcafee|avast|avg\.com|eset|trendmicro|sophos|malwarebytes|virustotal|bitdefender|ocsp|crl\.microsoft|ctldl)/i;

// 収集側（PS が名前に直す）。参考として残す
export const DNS_PUBLIC = {
  '8.8.8.8': 'Google', '8.8.4.4': 'Google', '2001:4860:4860::8888': 'Google', '2001:4860:4860::8844': 'Google',
  '1.1.1.1': 'Cloudflare', '1.0.0.1': 'Cloudflare', '2606:4700:4700::1111': 'Cloudflare', '2606:4700:4700::1001': 'Cloudflare',
  '9.9.9.9': 'Quad9', '149.112.112.112': 'Quad9', '2620:fe::fe': 'Quad9', '2620:fe::9': 'Quad9',
  '208.67.222.222': 'OpenDNS', '208.67.220.220': 'OpenDNS', '94.140.14.14': 'AdGuard', '94.140.15.15': 'AdGuard',
  '100.100.100.100': 'Tailscale',
};
