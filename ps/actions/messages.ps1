# messages.ps1 - Japanese texts of the fix buttons (confirmation text and results). UTF-8 with BOM.
# The ONLY action file with non-ASCII text. Exit-code texts for OK_RC / WG / MSI_RC and the Book descriptions.

# winget exit code -> text. Keys are decimal strings. For 0x8A15xxxx the key is the low 16 bits (0x2B=43, 0x8E=142, 0x104=260, 0x6=6).
$global:DcOkRc = @{ '0' = ''; '-1978335189' = '適用できる更新がありません（すでに最新）。'; '3010' = '再起動が必要かもしれません。'; '1641' = '再起動が必要かもしれません。' }
$global:DcWg = @{
    '43'  = 'この PC に合う新しいバージョンが winget にありません。提供元サイトで最新版が手にはいるかご確認ください。'
    '142' = '入れ方（インストーラーの種類）が今の物と違うため、上書き更新できません。アンインストールしてから新しいバージョンを入れ直してください。'
    '260' = '一緒に必要なアプリの更新ができないため、更新できません。'
    '6'   = 'インストーラーが途中で止まりました。そのアプリのファイルを別のプログラムが使っていることが多いです（OBS ならゲーム・AI など GPU を使うアプリ）。閉じてから、もう一度試してください。'
}
$global:DcMsiRc = @{
    '1605' = 'もう消えていました。'
    '1602' = 'キャンセルしました。'
    '1618' = 'ほかのインストールが動いています。終わってから、もう一度試してください。'
    '1603' = '途中で失敗しました。使っているアプリを閉じてから、もう一度試してください。'
}

$global:DcT = @{
    install_title   = '{0}（インストール）'
    install_line    = 'winget で {0} を入れます。古いバージョンは消えません。'
    wgi_note        = '上書きインストールが成功すれば、以降は winget 経由で更新できます。'
    wgi_title       = '{0}'
    wgi_line        = 'winget で上書きインストールできるか試します'
    wsl_line        = 'wsl --update を実行します。'
    msi_title       = '古い .NET のコンポーネント'
    msi_line        = '「インストールされているアプリ」に出ない .NET のコンポーネントを、Windows のアンインストーラー（msiexec）で消します（{0}件）。それを使っているアプリは起動しなくなります。'
    launch_line     = '「{0}」のアンインストーラーを起動します。画面の案内に従ってください。'
    ghost_title     = '消えたアプリの残り（{0}件）'
    regrm_line      = '「{0}」を「インストールされているアプリ」の一覧から消します。登録だけを消すので、ファイルは残ります。'
    ghost_line      = '消えたアプリの残り {0}件を一覧から消します。ファイルや他の設定には触りません。'
    settings_line   = '設定を開きます。'
    tool_line       = '管理ツールを開きます。'
    ext_line        = '{0} のそのプロフィールで開きます。'
    url_line        = 'ルーターの管理画面を既定のブラウザで開きます（ログインはしません）。'
    fw_close_title  = 'ファイル共有を閉じる'
    fw_open_title   = 'ファイル共有を元に戻す'
    fw_close_line   = 'ファイアウォールの、TCP 445 の受信を許す規則 {0}件をオフにします。この PC のフォルダや、この PC につないだプリンターを他の PC から使えなくなります。「ファイル共有を元に戻す」で戻せます。'
    fw_open_line    = 'ファイアウォールの「ファイルとプリンターの共有（SMB 受信）」を、Windows の最初の状態（プライベート ネットワークだけ許可）に戻します。'
    profile_line    = '{0} のプロフィール「{1}」を消します。ブックマーク・保存したパスワード・履歴・拡張機能・ログイン状態がこの PC から消えます（Google などに同期していた分は、アカウント側に残ります）。フォルダはごみ箱へ移すので、ごみ箱から戻せます。'
    profile_close   = '{0} を全部閉じてから実行してください。'
    need_admin      = '管理者で起動したときだけ実行できます。'
    user_scope      = 'ユーザー用に入れたアプリは、管理者のままでは消せないことがあります。そのときは、普通の権限でやり直します。'
    backup_reg      = '消す前に控え（.reg）を保存しますか？ ダブルクリックで戻せます。'
    backup_local    = '消す前に設定の控え（Local State）を保存しますか？'

    bulk_title      = 'まとめて更新'
    bulk_line       = '次の {0} 件を winget で順に更新します。'
    run_ok          = '完了'
    run_fail        = '失敗'
    dry             = '[dry-run] '
    bad_cmd         = '実行できない形の命令です。'
    no_winget       = 'winget が見つかりません。'
    user_scope_manual = 'ユーザー用に入れたアプリなので、管理者では消せません。管理者でない PowerShell で {0} を実行してください。'
    in_use          = 'インストーラーが途中で止まりました。{0} がこのアプリのファイルを使っています。閉じてから、もう一度試してください。'
    rc_unknown      = '終了コード 0x{0}。{1}'
    rc_plain        = '終了コード {0}。'
    reinstall_hint  = 'チェックし直すと「入れ直す」ボタンが出ます。'
    wgi_scope       = 'winget は今入っている物を同じアプリと見なしましたが、インストールスコープ（machine＝PC 全体／user＝このユーザーだけ）が違うなどの理由で、上から入れられませんでした。'
    swap_title      = '{0}'
    swap_line       = '上書きインストールが出来ませんでした。インストール済みの {0} を一度アンインストールしてから、winget で再インストールしますか？'
    swap_warn       = 'アンインストールすると、そのアプリの設定や、そのアプリで入れたデータが消えることがあります。'
    tried_hint      = 'チェックし直すと「一覧から消す」ボタンが出ます。'
    msi_done        = '{0}/{1}件 消しました。'
    msi_left        = '{0}件は消えませんでした（ほかのアプリが使っているコンポーネントです）。'
    msi_dep_left    = '{0}件は「使っている」印のレジストリだけ残りました（害はありません）。'
    no_reg          = '登録が見つかりません。'
    launch_nocmd    = 'アンインストールの命令が登録されていません。「もう一度チェック」を押すと「一覧から消す」が出ます。'
    launch_fail     = '起動できませんでした（{0}）。「もう一度チェック」を押すと「一覧から消す」が出ます。'
    launch_ok       = 'アンインストーラーを起動しました。画面の案内に従ってください。終わったら「もう一度チェック」を押してください（エラーで消せなかったときは、そのとき「一覧から消す」が出ます）。'
    reg_none        = '消せませんでした（管理者権限が無い・もう残骸ではなかった、のどれかです）。'
    reg_done        = '{0}件を一覧から消しました。'
    reg_skipped     = '{0}件は消さずに残しました。'
    settings_ok     = '設定を開きました。'
    open_ok         = '開きました。'
    browser_ok      = 'ブラウザで開きました。'
    not_allowed     = '許可していない行き先です。'
    ext_nobrowser   = 'ブラウザが見つからないか、許可していない行き先です。'
    ext_open_first  = '{0} を先に開いてから、もう一度押してください（閉じたまま開くと、ブラウザまで管理者で動いてしまうため）。'
    fw_not_allowed  = '許可していない内容です。'
    fw_fail         = '変えられませんでした：{0}'
    fw_off_ok       = 'ファイル共有の受信をオフにしました。'
    fw_on_ok        = 'ファイル共有の受信を元に戻しました（プライベート ネットワークだけ）。'
    prof_nolocal    = '{0} の設定（Local State）を読めませんでした。'
    prof_gone       = 'そのプロフィールはもうありません。'
    prof_last       = '最後の1つのプロフィールは消せません。'
    prof_running    = '{0} が動いています。{0} のウインドウを全部閉じてから、もう一度押してください（裏で動いている分も含む）。'
    prof_recycle    = 'フォルダをごみ箱へ移せませんでした（使用中のファイルがあるかもしれません）。何も変えていません。'
    prof_done       = '「{0}」を消しました（フォルダはごみ箱）。'
    prof_dry        = '「{0}」のフォルダをごみ箱へ移し、一覧から外す（はず）'
    unknown_kind    = '知らない種類です。'
    wgsearch_none   = 'winget の情報がありません。'
}

function Get-DcT {
    param([string]$Key, $A = $null)
    $f = $global:DcT[$Key]
    if ($null -eq $f) { return $Key }
    if ($null -eq $A) { return $f }
    if ($A -is [array]) { return [string]::Format($f, [object[]]$A) }
    return [string]::Format($f, $A)
}

function Get-DcAppName {
    param([string]$Name)
    return ([regex]::Replace($Name, '…+$', '')).Trim()
}
function Get-DcShownVer {
    param($Row)
    return (([string]$Row.ver).TrimStart('<', '>', ' ') + ' → ' + $Row.avail)
}

# ---- plan texts for the winget rows (title is "name（shown）" so the progress panel can split name and version) ----
function Get-DcTextUpgrade {
    param($Row)
    $shown = Get-DcShownVer $Row
    $app = Get-DcAppName $Row.name
    if (-not $app) { $app = $Row.id }
    return @{ title = ($app + '（' + $shown + '）'); line = ('winget で ' + $Row.id + ' を更新します（' + $shown + '）。') }
}
function Get-DcTextReinstall {
    param($Row)
    $shown = Get-DcShownVer $Row
    $app = Get-DcAppName $Row.name
    if (-not $app) { $app = $Row.id }
    return @{ title = ($app + '（入れ直し ' + $shown + '）'); line = ('winget で ' + $Row.id + ' をアンインストールしてから、新しいバージョンを入れます。途中で失敗すると、アプリが消えたままになることがあります。') }
}
function Get-DcTextUninstall {
    param($Row)
    $app = Get-DcAppName $Row.name
    if (-not $app) { $app = $Row.id }
    return @{ title = ($app + '（アンインストール）'); line = ('winget で「' + $app + '」（' + $Row.id + '）をアンインストールします。設定やデータが残るかどうかはアプリによります。') }
}
$global:DcTextUserScope = $global:DcT['user_scope']
$global:DcTextNeedAdmin = $global:DcT['need_admin']
