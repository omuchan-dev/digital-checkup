(function(){
'use strict';
var ICON={ok:'✅',warn:'⚠️',bad:'❌',unknown:'❓',ghost:'🧹'};
var LABEL={ok:'問題なし',warn:'注意',bad:'要対応',unknown:'要確認',ghost:''};
var ORDER={bad:0,warn:1,unknown:2,ok:4,ghost:5};
var GROUP_ORDER={'OS':0,'ブラウザ':0,'ルーター':0,'周辺機器':2,'他の機器':3,'Bluetooth（近く）':4,'Windows の守り':5,'外部からの接続':6,'改ざんの確認':7,'アカウント・Wi-Fi':8};
var SEC_HD=['🛡️ Windows の守り','🚪 外部からの接続','🔍 改ざんの確認','👤 アカウント・Wi-Fi'];
var STEPS=['OS を確認しています…','ブラウザのバージョンを確認しています…','入っているアプリを確認しています…','周辺機器を確認しています…','ルーターに問い合わせています…'];
var $=function(id){return document.getElementById(id);};

function fetchJSON(url,ms){
  var ctrl=typeof AbortController!=='undefined'?new AbortController():null;
  var timer=ctrl?setTimeout(function(){ctrl.abort();},ms||4000):null;
  return fetch(url,ctrl?{signal:ctrl.signal}:{}).then(function(r){
    if(timer)clearTimeout(timer);
    if(!r.ok)throw new Error(r.status);
    return r.json();
  });
}
function major(v){var n=parseInt(String(v).split('.')[0],10);return isNaN(n)?null:n;}
function latestMajor(product){
  return fetchJSON('https://endoflife.date/api/'+product+'.json').then(function(a){return major(a[0].cycle||a[0].latest);});
}
function compare(cur,latest){
  if(latest==null)return {status:'unknown',note:'最新のバージョンを確認できませんでした。'};
  var d=latest-cur;
  if(d<=0)return {status:'ok',note:'最新です。'};
  if(d<=2)return {status:'warn',note:'最新より '+d+' バージョン古いです。'};
  return {status:'bad',note:'最新より '+d+' バージョン古いです。'};
}

function detectEnv(){
  var ua=navigator.userAgent||'';
  var uad=navigator.userAgentData;
  var p=(uad&&uad.getHighEntropyValues)
    ?uad.getHighEntropyValues(['platform','platformVersion','fullVersionList']).catch(function(){return null;})
    :Promise.resolve(null);
  return p.then(function(h){return {ua:ua,h:h};});
}

function osItem(env,win){
  var h=env.h,ua=env.ua;
  var it={id:'os',group:'OS',name:'OS',value:'',status:'unknown',note:'',eol:null,howto:'',sample:false};
  if(h&&h.platform==='Windows'){
    var pv=major(h.platformVersion);
    if(pv!=null&&pv>=13){
      it.value='Windows 11';it.status='warn';
      it.note='バージョン（24H2 など）はブラウザから分かりません。';
      it.howto='PC 用のチェックでバージョンと期限を確認できます。';
    }else{
      var eol='2025-10-14';
      if(win){for(var i=0;i<win.length;i++){if(/^10/.test(String(win[i].cycle))&&win[i].eol&&typeof win[i].eol==='string'){eol=win[i].eol;break;}}}
      it.value='Windows 10';it.status='bad';it.eol=eol;
      it.note='サポートが終了しています。';
      it.howto='Windows 11 へ更新するか、更新できない PC は買い替えを検討してください。';
    }
    return it;
  }
  var m;
  if((m=ua.match(/Windows NT ([\d.]+)/))){it.value='Windows';it.note='UA からはバージョンを特定できません。';it.howto='設定 > システム > バージョン情報で確認できます。';return it;}
  if((m=ua.match(/(iPhone|iPad).*OS ([\d_]+)/))){it.value='iOS '+m[2].replace(/_/g,'.');it.note='期限の情報は取得していません。';it.howto='設定 > 一般 > ソフトウェアアップデートで確認できます。';return it;}
  if((m=ua.match(/Android ([\d.]+)/))){it.value='Android '+m[1];it.note='期限の情報は取得していません。';it.howto='設定 > システム > システムアップデートで確認できます。';return it;}
  if(/Mac OS X|Macintosh/.test(ua)){it.value=(h&&h.platform==='macOS'&&h.platformVersion)?'macOS '+h.platformVersion:'macOS';it.note='期限の情報は取得していません。';it.howto='システム設定 > 一般 > ソフトウェアアップデートで確認できます。';return it;}
  if(/Linux|X11/.test(ua)){it.value='Linux';it.note='ディストリビューションは分かりません。';it.howto='お使いの配布元のサポート期限を確認してください。';return it;}
  it.value='不明';it.note='OS を判別できませんでした。';it.howto='設定画面で OS のバージョンを確認してください。';
  return it;
}

function browserItem(env,fb){
  var h=env.h,ua=env.ua;
  var it={id:'browser',group:'ブラウザ',name:'ブラウザ',value:'',status:'unknown',note:'',eol:null,howto:'設定のバージョン情報から更新できます。',sample:false};
  var name=null,ver=null,product=null,m;
  if(h&&h.fullVersionList){
    var best=null;
    h.fullVersionList.forEach(function(b){
      if(b.brand==='Microsoft Edge')best={n:'Edge',v:b.version,p:'microsoft-edge'};
      else if(b.brand==='Google Chrome'&&!(best&&best.n==='Edge'))best={n:'Chrome',v:b.version,p:'chrome'};
    });
    if(best){name=best.n;ver=best.v;product=best.p;}
  }
  if(!name){
    if((m=ua.match(/Firefox\/([\d.]+)/))){name='Firefox';ver=m[1];product='firefox';}
    else if((m=ua.match(/Edg\/([\d.]+)/))){name='Edge';ver=m[1];product='microsoft-edge';}
    else if((m=ua.match(/(?:Chrome|CriOS)\/([\d.]+)/))){name='Chrome';ver=m[1];product='chrome';}
    else if((m=ua.match(/Version\/([\d.]+).*Safari/))){name='Safari';ver=m[1];product=null;}
  }
  if(!name){it.value='不明';it.note='ブラウザを判別できませんでした。';return Promise.resolve(it);}
  it.value=name+' '+major(ver);
  if(!product){it.note='Safari の最新版は取得していません。';it.howto='OS のアップデートで更新されます。';return Promise.resolve(it);}
  return latestMajor(product).catch(function(){
    return product==='chrome'&&fb&&fb.chrome_latest_major?fb.chrome_latest_major:null;
  }).then(function(latest){
    var c=compare(major(ver),latest);
    it.status=c.status;it.note=c.note;
    return it;
  });
}

function loadSample(){return fetchJSON('sample.json',4000);}

function runChecks(){
  var minWait=new Promise(function(r){setTimeout(r,4200);});
  if(window.HOMECHECK_DATA&&window.HOMECHECK_DATA.items){
    return Promise.all([Promise.resolve(window.HOMECHECK_DATA.items),minWait]).then(function(r){return r[0];});
  }
  var work=Promise.all([
    detectEnv(),
    loadSample().catch(function(){return {items:[],fallback:{}};}),
    fetchJSON('https://endoflife.date/api/windows.json').catch(function(){return null;})
  ]).then(function(r){
    var env=r[0],sample=r[1],win=r[2];
    return browserItem(env,sample.fallback).then(function(b){
      var items=[osItem(env,win),b];
      (sample.items||[]).forEach(function(x){if(x.group!=='OS'&&x.group!=='ブラウザ')items.push(x);});
      return items;
    });
  });
  return Promise.all([work,minWait]).then(function(r){return r[0];});
}

function daysText(eol){
  if(!eol)return null;
  var t=new Date(eol+'T00:00:00');
  var now=new Date();now=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  var d=Math.round((t-now)/86400000);
  return d>=0?'あと'+d+'日':'終了から'+(-d)+'日';
}

var API=window.HOMECHECK_API||null;
var busy=false;
var NOAPI='デジタル健康診断（start.cmd）を起動しているときだけ使えます。';
/* 通信は api.js（DC.get / DC.post。URL のトークンを引き継ぐ）。直す系は /plan → /exec → /run（ps/actions/api.ps1） */
function post(path,obj){return DC.post(path,obj);}
function getj(path){return DC.get(path);}
/* ---- facts → 画面用データ。判定は live.js（judge/build.js）。ctx（公開データ・ルール）はページを開いている間だけメモリに持つ ---- */
var LV={core:null,coreP:null,coreState:'idle',jvn:null,jvnP:null,jvnState:'idle',jvnT0:0,jvnUsed:false,
  wgs:null,wg:{cache:{},posted:{},from:0,state:'idle',total:0,done:0,targets:[],cands:-1,timer:null,noWinget:false,dirty:false}};
function loadCore(){
  LV.coreState='run';
  function g(p){return getj(p).catch(function(){return null;});}
  return Promise.all([g('/rules/fixes.json'),g('/rules/software.json'),g('/rules/routers.json'),g('/rules/jvn_alias.json'),
    g('/public/eol.json'),g('/public/authroot.json'),g('/public/btsig.json')]).then(function(r){
    LV.core={rules:{fixes:r[0],software:r[1],routers:r[2],jvnAlias:r[3]},eol:r[4],authroot:r[5],btsig:r[6]};
    LV.coreState='done';
    return LV.core;
  });
}
/* JVN の索引。初回（1日1回）は PC 側で約320MBを取り込むので数分かかる。待たずに先に結果を出し、届いたら作り直す */
function startJvn(){
  if(LV.jvnP)return LV.jvnP;
  LV.jvnState='run';LV.jvnT0=Date.now();
  LV.jvnP=getj('/public/jvn_index.json').then(function(j){LV.jvn=j;LV.jvnState='ok';}).catch(function(){LV.jvnState='fail';}).then(function(){
    if(LV.shown&&!LV.jvnUsed&&LV.jvnState==='ok')rerender();
    bgNote();
  });
  return LV.jvnP;
}
function buildData(facts){
  var c=LV.core||{},i=DC.info||{};
  var ctx={today:i.today||new Date().toISOString().slice(0,10),now:new Date().toISOString(),admin:!!i.admin,
    eol:c.eol,rules:c.rules,btsig:c.btsig,authroot:c.authroot,jvn:LV.jvn,wgsearch:LV.wgs};
  LV.jvnUsed=!!LV.jvn;
  var data=DC.build(facts,ctx);
  if(!data||!Array.isArray(data.items))data={items:[]};
  return data;
}
function collectData(parts){
  return Promise.all([post('/collect',parts?{parts:parts}:{}),LV.coreP||(LV.coreP=loadCore()),DC.ready]).then(function(r){
    DC.facts=r[0].facts||{};DC.errors=r[0].errors||{};
    if(!parts)DC.lines=r[0].lines||[];   // 結果画面の「詳しいログ」は全体のチェックの分を残す
    var data=buildData(DC.facts);
    window.HOMECHECK_DATA=data;
    return data;
  });
}
/* 結果の描き直し（JVN・winget 検索が後から届いたとき）。開閉と位置は保つ */
function rerender(){
  if(busy||document.getElementById('dlg')){LV.wg.dirty=true;return;}
  try{
    var y=window.scrollY;
    var data=buildData(DC.facts);
    window.HOMECHECK_DATA=data;
    render(data.items);
    window.scrollTo(0,y);
  }catch(e){showStatus(el('div','st','⚠️ 結果を作り直せませんでした：'+e.message));}
}
/* ---- 裏で進めること（JVN の取り込み・winget 検索）のお知らせ ---- */
function bgNote(){
  var box=$('bgnote');if(!box)return;
  box.textContent='';
  if(LV.jvnState==='run'){
    var d=el('div');d.appendChild(el('span','sp'));
    d.appendChild(document.createTextNode(' 脆弱性情報を取り込み中…（初回は数分かかります。届くと結果を更新します）'));box.appendChild(d);
  }else if(LV.jvnState==='fail'){
    box.appendChild(el('div',null,'⚠️ 脆弱性情報（JVN）を取り込めませんでした。通信を確かめて、もう一度チェックしてください。今の結果には含まれていません。'));
  }
  // 部品ごと失敗した（時間切れなど）ものは、結果から黙って抜けないように知らせる
  var ers=DC.errors||{};
  Object.keys(ers).forEach(function(k){
    if(!PART_NAME[k]||(DC.facts&&DC.facts[k]))return;
    box.appendChild(el('div',null,'⚠️ '+PART_NAME[k]+'を調べられませんでした'+(ers[k]==='timeout'?'（時間切れ）':'')+'。もう一度チェックしてください。今の結果には含まれていません。'));
  });
  var w=LV.wg;
  if(w.state==='run'&&w.total>0){
    var d2=el('div');d2.appendChild(el('span','sp'));
    d2.appendChild(document.createTextNode(' アプリが winget への置き換えが可能かどうかをチェックしています…（'+w.done+' / '+w.total+'）'));box.appendChild(d2);
  }
  box.hidden=!box.childNodes.length;
}
/* 起動直後は IEEE のメーカー表（公開データ）がまだ PC に無いことがある。待たずに先に結果を出し（LAN 機器のメーカー名だけ空）、表が届いたら LAN だけ調べ直して作り直す */
function ouiRefill(){
  var r=DC.facts&&DC.facts.router;
  if(LV.ouiTried||!r||!r.ouiPending)return;
  LV.ouiTried=true;
  getj('/public/oui.json').then(function(){return post('/collect',{parts:['router']});}).then(function(res){
    var f=res&&res.facts&&res.facts.router;
    if(f){DC.facts.router=f;if(LV.shown)rerender();}
  }).catch(function(){});
}
/* ---- winget 検索（結果を出してから裏で）。PS が winget search --source winget を1件ずつ実行し、表の文字をそのまま返す ---- */
function wgStart(){
  var w=LV.wg;
  if(!API||w.noWinget||w.state==='run'||!window.HOMECHECK_DATA||!DC.wgTargets)return;
  var tg;
  try{tg=DC.wgTargets(window.HOMECHECK_DATA,DC.facts);}catch(e){return;}
  w.targets=tg;if(w.cands<0)w.cands=0;
  var qs=[];
  tg.forEach(function(t){var k=t.query.toLowerCase();if(!w.posted[k]){w.posted[k]=1;qs.push(t.query);}});
  if(!qs.length)return;
  w.state='run';w.total=qs.length;w.done=0;
  post('/wgsearch',{queries:qs}).then(function(r){
    w.total=r.started;w.state=r.started?'run':'done';bgNote();wgPoll();   // started=0：サーバーに前回の検索結果が残っている（ページの読み込み直し）。それを受け取る
  }).catch(function(){w.state='done';qs.forEach(function(q){delete w.posted[q.toLowerCase()];});bgNote();});
}
function wgPoll(){
  var w=LV.wg;
  getj('/wgsearch?from='+w.from).then(function(r){
    w.from=r.next;w.done=r.done;w.total=r.total||w.total;
    if(r.noWinget){w.noWinget=true;}
    (r.items||[]).forEach(function(it){
      var rows=[];try{rows=DC.parseSearch(it.text||'');}catch(e){}
      w.cache[it.q]={rows:rows};
    });
    if((r.items||[]).length)wgApply();
    if(r.state==='running'||r.state==='idle'&&w.state==='run'){w.state='run';bgNote();w.timer=setTimeout(wgPoll,3000);}
    else{w.state='done';wgApply();bgNote();wgStart();}   // 再チェックで増えた名前があれば続けて検索
  }).catch(function(){w.timer=setTimeout(wgPoll,5000);});
}
function wgApply(){
  var w=LV.wg;
  LV.wgs=DC.wgFind(w.targets,w.cache);
  var n=0;LV.wgs.results.forEach(function(r){if(r.candidate)n++;});
  if(n!==w.cands||w.dirty){w.cands=n;w.dirty=false;if(LV.shown)rerender();}
}
function setBusy(b){
  busy=b;
  var bs=document.querySelectorAll('.fixbtn,#again');
  for(var i=0;i<bs.length;i++){bs[i].disabled=b||(!API&&bs[i].classList.contains('fixbtn'));}
}
function showStatus(node){
  var f=$('fixstatus');f.hidden=false;f.textContent='';f.appendChild(node);
}
/* ---- 確認ダイアログ ---- */
function parseDesc(desc){
  var parts=String(desc||'').split('\n・');
  return {line:parts[0].replace(/\n+$/,''),items:parts.slice(1)};
}
function confirmDialog(o){
  return new Promise(function(resolve){
    var prev=document.activeElement;
    var ov=el('div');ov.id='dlg';
    var box=el('div','box');box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');
    box.appendChild(el('h2',null,o.title));
    if(o.line)box.appendChild(el('p','ln',o.line));
    if(o.items&&o.items.length){var ul=el('ul');o.items.forEach(function(t){ul.appendChild(el('li',null,t));});box.appendChild(ul);}
    var bt=el('div','btns');
    var no=el('button','fixbtn sub','やめる');no.type='button';
    var ok=el('button','fixbtn',o.ok||'実行する');ok.type='button';
    bt.appendChild(no);bt.appendChild(ok);box.appendChild(bt);ov.appendChild(box);document.body.appendChild(ov);
    function done(v){document.removeEventListener('keydown',kd,true);ov.remove();if(prev&&prev.focus)try{prev.focus();}catch(e){}resolve(v);}
    function kd(ev){if(ev.key==='Escape'){ev.preventDefault();done(false);}}
    document.addEventListener('keydown',kd,true);
    no.addEventListener('click',function(){done(false);});
    ok.addEventListener('click',function(){done(true);});
    ov.addEventListener('mousedown',function(ev){if(ev.target===ov)done(false);});
    ok.focus();
  });
}
/* ---- 進み具合パネル（行は使い回して差分だけ書き換える） ---- */
var RP={el:null,rows:{},follow:true,demo:false,onAgain:null};
var STIC={wait:'・',done:'✅',failed:'❌'};
function splitLabel(l){var m=/^(.*?)（(.*)）$/.exec(l||'');return m?{n:m[1],v:m[2]}:{n:l||'',v:''};}
function rpOpen(title,demo,onAgain){
  rpClose();
  var p=el('div');p.id='rp';p.setAttribute('role','status');p.setAttribute('aria-live','polite');
  var hd=el('div','hd');hd.appendChild(el('span','ti',title));
  if(demo)hd.appendChild(el('span','tag','デモ'));
  hd.appendChild(el('span','stt','実行中…'));
  var bar=el('div','bar');bar.appendChild(el('i'));
  var cnt=el('div','cnt','');
  var ul=el('ul');
  var ft=el('div','ft');ft.hidden=true;
  p.appendChild(hd);p.appendChild(bar);p.appendChild(cnt);p.appendChild(ul);p.appendChild(ft);
  document.body.appendChild(p);
  RP={el:p,rows:{},follow:true,demo:!!demo,onAgain:onAgain||null,ul:ul,bar:bar,cnt:cnt,stt:hd.querySelector('.stt'),ft:ft};
  function stop(){RP.follow=false;}
  ul.addEventListener('wheel',stop,{passive:true});
  ul.addEventListener('touchmove',stop,{passive:true});
  ul.addEventListener('pointerdown',stop);
}
function rpClose(){if(RP.el){RP.el.remove();RP={el:null,rows:{},follow:true};}}
function rpUpdate(run){
  if(!RP.el)return;
  var steps=run.steps||[],n=steps.length,done=0,fail=0,nowLi=null;
  steps.forEach(function(s,idx){
    var key=s.id!=null?s.id:idx,r=RP.rows[key];
    if(!r){
      var li=el('li');
      r={li:li,i:el('span','i'),n:el('span','n'),v:el('span','v'),m:el('span','m'),st:null,lb:null,mg:null};
      li.appendChild(r.i);li.appendChild(r.n);li.appendChild(r.v);li.appendChild(r.m);
      li.addEventListener('click',function(){if(li.classList.contains('failed'))li.classList.toggle('open');});
      RP.ul.appendChild(li);RP.rows[key]=r;
    }
    if(r.lb!==s.label){var sl=splitLabel(s.label);r.n.textContent=sl.n;r.v.textContent=sl.v;r.li.title=s.label||'';r.lb=s.label;}
    var mg=s.state==='done'?'':(s.msg||'');
    if(r.mg!==mg){r.m.textContent=mg;r.m.hidden=!mg;r.mg=mg;}
    if(r.st!==s.state){
      var open=r.li.classList.contains('open');
      r.li.className=s.state+(open&&s.state==='failed'?' open':'');
      r.i.textContent='';
      if(s.state==='running'){r.i.appendChild(el('span','sp'));}else r.i.textContent=STIC[s.state]||'・';
      r.st=s.state;
    }
    if(s.state==='done')done++;else if(s.state==='failed'){done++;fail++;}
    if(s.state==='running'&&!nowLi)nowLi=r.li;
  });
  RP.bar.firstChild.style.width=(n?Math.round(done*100/n):0)+'%';
  RP.bar.className='bar'+(run.state==='done'?' done':(run.state==='failed'?' failed':''));
  RP.cnt.textContent='済 '+done+' / 全 '+n+(fail?'　失敗 '+fail:'');
  RP.stt.textContent=run.state==='running'?'実行中…':(run.state==='done'?'完了':'一部失敗');
  RP.stt.className='stt '+run.state;
  if(RP.follow&&nowLi){var u=RP.ul;u.scrollTop=Math.max(0,nowLi.offsetTop-u.offsetTop-u.clientHeight/2);}
  if(run.state!=='running'&&RP.ft.hidden){
    RP.ft.hidden=false;
    if(RP.demo&&RP.onAgain){var ag=el('button','fixbtn sub','デモをもう一度');ag.type='button';ag.addEventListener('click',RP.onAgain);RP.ft.appendChild(ag);}
    var cl=el('button','fixbtn','閉じる');cl.type='button';cl.addEventListener('click',rpClose);RP.ft.appendChild(cl);
  }
}
function poll(rid){
  return getj('/status?run='+encodeURIComponent(rid)).then(function(run){
    rpUpdate(run);
    if(run.state==='running')return new Promise(function(r){setTimeout(r,1000);}).then(function(){return poll(rid);});
    return run;
  });
}
/* ---- デモ（#demo）：サーバーには何も送らない ---- */
var DEMO_NAMES=['7-Zip','Notepad++','VLC media player','Git','Python 3.12','Node.js','VeraCrypt','Mozilla Firefox','Google Chrome','Visual Studio Code','WinSCP','PuTTY','FileZilla','OBS Studio','Audacity','GIMP','Inkscape','Blender','HandBrake','qBittorrent','Zoom','Discord','Slack','Steam','Everything','TreeSize Free','CrystalDiskInfo','Rufus','balenaEtcher','LibreOffice','Thunderbird','KeePassXC','Wireshark','PowerToys','Docker Desktop'];
function demoSteps(){
  var st=[];
  for(var i=0;i<30;i++){
    var a=1+(i%5),b=10+i;
    st.push({id:'d'+i,label:DEMO_NAMES[i]+'（'+a+'.'+b+'.0 → '+a+'.'+(b+3)+'.2）',state:'wait',msg:''});
  }
  return st;
}
var DEMO_FAIL={6:'終了コード 2316632112。パッケージのアンインストールを開始しています... / アンインストールは次の終了コードで失敗しました: 1603',17:'ダウンロードに失敗しました（ハッシュが一致しません）。'};
function runDemo(){
  var steps=demoSteps();
  var run={id:'demo',label:'まとめて更新',state:'running',steps:steps,dry:true};
  var d=parseDesc('次の '+steps.length+' 件を winget で順に更新します。（デモ：実際には何もしません）\n・'+steps.map(function(s){return s.label;}).join('\n・'));
  return confirmDialog({title:'まとめて更新',line:d.line,items:d.items,ok:'実行する'}).then(function(ok){
    if(!ok)return;
    rpOpen('まとめて更新',true,runDemo);
    rpUpdate(run);
    var k=0;
    (function next(){
      if(!RP.el||!RP.demo)return;
      if(k>0){var p=steps[k-1];if(DEMO_FAIL[k-1]){p.state='failed';p.msg=DEMO_FAIL[k-1];}else{p.state='done';p.msg='完了';}}
      if(k>=steps.length){run.state=Object.keys(DEMO_FAIL).length?'failed':'done';rpUpdate(run);return;}
      steps[k].state='running';rpUpdate(run);k++;
      setTimeout(next,500+Math.random()*1000);
    })();
  });
}
function recheck(msg,parts){
  showStatus(el('div','st','⏳ '+(msg||'もう一度チェックしています…（アプリ・ブラウザ・OS。機器とLANは起動時のまま）')));
  setBusy(true);
  return collectData(parts&&parts.length?parts:undefined).then(function(data){
    render(data.items);bgNote();wgStart();keepLog();
    showStatus(el('div','st','✅ 再チェックしました（'+new Date().toLocaleTimeString()+'）'));
  }).catch(function(e){
    showStatus(el('div','st','⚠️ 再チェックできませんでした：'+e.message));
  }).then(function(){setBusy(false);});
}
/* ---- 直すボタン：ページは {kind, ref} だけ送る。実行内容は PowerShell が自分の集めた事実から組む。
   /api/plan（確認文＋planId）→ 確認ダイアログ → /api/exec（planId）→ /api/run?id= を見る。.reg の控えは「保存する」を選んだときだけブラウザが落とす ---- */
function specOf(id){var s=(window.HOMECHECK_DATA&&window.HOMECHECK_DATA.actionsSpec)||{};return s[id]||null;}
function b64Blob(b64,mime){var bin=atob(b64),u=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return new Blob([u],{type:mime||'application/octet-stream'});}
function downloadBackup(planId){
  return post('/backup',{planId:planId}).then(function(r){
    (r.files||[]).forEach(function(f){
      var a=document.createElement('a'),u=URL.createObjectURL(b64Blob(f.b64,f.mime));
      a.href=u;a.download=f.name;document.body.appendChild(a);a.click();a.remove();
      setTimeout(function(){URL.revokeObjectURL(u);},10000);
    });
  });
}
function planConfirm(plan,label){
  return new Promise(function(resolve){
    var ov=el('div');ov.id='dlg';
    var box=el('div','box');box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');
    box.appendChild(el('h2',null,plan.title||label));
    if(plan.line)box.appendChild(el('p','ln',plan.line));
    if(plan.items&&plan.items.length){var ul=el('ul');plan.items.forEach(function(t){ul.appendChild(el('li',null,t));});box.appendChild(ul);}
    (plan.warn||[]).forEach(function(w){box.appendChild(el('p','ln',w));});
    var cb=null;
    if(plan.backup){
      var lab=el('label','ln');cb=el('input');cb.type='checkbox';cb.checked=true;
      lab.appendChild(cb);lab.appendChild(document.createTextNode(' '+plan.backup.ask));box.appendChild(lab);
    }
    var bt=el('div','btns');
    var no=el('button','fixbtn sub','やめる');no.type='button';
    var ok=el('button','fixbtn','実行する');ok.type='button';
    bt.appendChild(no);bt.appendChild(ok);box.appendChild(bt);ov.appendChild(box);document.body.appendChild(ov);
    var prev=document.activeElement;
    function done(v){document.removeEventListener('keydown',kd,true);ov.remove();if(prev&&prev.focus)try{prev.focus();}catch(e){}resolve(v?{backup:cb?cb.checked:false}:null);}
    function kd(ev){if(ev.key==='Escape'){ev.preventDefault();done(false);}}
    document.addEventListener('keydown',kd,true);
    no.addEventListener('click',function(){done(false);});
    ok.addEventListener('click',function(){done(true);});
    ov.addEventListener('mousedown',function(ev){if(ev.target===ov)done(false);});
    ok.focus();
  });
}
function pollRun(rid){
  return getj('/run?id='+encodeURIComponent(rid)).then(function(run){
    rpUpdate(run);
    if(run.state==='running')return new Promise(function(r){setTimeout(r,1000);}).then(function(){return pollRun(rid);});
    return run;
  });
}
function planBody(id,kind){
  if(id==='all'){
    var sp=(window.HOMECHECK_DATA&&window.HOMECHECK_DATA.actionsSpec)||{},steps=[];
    Object.keys(sp).forEach(function(k){if(sp[k].bulk)steps.push({kind:sp[k].kind,ref:sp[k].ref!==undefined?sp[k].ref:k,id:k});});
    return {kind:'all',id:'all',steps:steps};
  }
  var s=specOf(id);
  return {kind:(s&&s.kind)||kind,ref:s&&s.ref!==undefined?s.ref:id,id:id};
}
function openOnly(id,label,kind){
  post('/plan',planBody(id,kind)).then(function(plan){return post('/exec',{planId:plan.planId}).then(function(r){return pollRun(r.run);});}).then(function(run){
    var m=(run.steps&&run.steps[0]&&run.steps[0].msg)||'';
    showStatus(el('div','st',(run.state==='done'?'✅ ':'⚠️ ')+label+'：'+m));
  }).catch(function(e){showStatus(el('div','st','⚠️ 開けませんでした：'+e.message));});
}
function runFix(id,label,desc,kind){
  if(!API||busy)return;
  var k=kind||(specOf(id)||{}).kind||'';
  if(/^open_/.test(k))return openOnly(id,label,k);
  runPlan(planBody(id,k),label,k);
}
// 実行の結果に next（例：winget が上書きを断った → アンインストールして入れ直す）があれば、続けて確認ダイアログを出す
function runPlan(body,label,k){
  post('/plan',body).then(function(plan){
    return planConfirm(plan,label).then(function(c){
      if(!c)return;
      var go=function(){
        setBusy(true);
        rpOpen(plan.title||label,false);
        rpUpdate({state:'running',steps:[]});
        return post('/exec',{planId:plan.planId,backup:!!c.backup}).then(function(r){return pollRun(r.run);}).then(function(run){
          setBusy(false);
          if(run.next&&run.next.kind&&run.next.ref){rpClose();return runPlan({kind:run.next.kind,ref:run.next.ref,id:run.next.ref},label,run.next.kind);}
          if(k==='launch_uninstall')return;   // 起動するだけ。終わるのはそのアプリの画面なので、ここではチェックし直さない
          return recheck('終わったので、もう一度チェックしています…',run.recollect);
        });
      };
      return (c.backup?downloadBackup(plan.planId):Promise.resolve()).then(go);
    });
  }).catch(function(e){
    setBusy(false);rpClose();
    showStatus(el('div','st','⚠️ 実行できませんでした：'+e.message));
  });
}
// 🔍 の検索語。OS・ブラウザとセキュリティ設定は一般的な単語なので付けない。ルーターは製品名で
function srchName(i){
  if(!i||i.cat==='os'||i.cat==='sec'||i.sec)return null;
  if(i.id==='router')return String(i.value||'').split('／')[0].trim()||null;
  return i.name;
}
function fixButtons(fixes,name){
  var box=el('div','fixes');
  function mk(f,idx){
    var b=el('button','fixbtn'+(idx||/^open_/.test(f.kind||'')?' sub':''),f.label);
    b.type='button';b.title=f.desc||'';
    if(!API){b.disabled=true;b.title=NOAPI;}
    else b.addEventListener('click',function(ev){ev.stopPropagation();runFix(f.id,f.label,f.desc,f.kind);});
    return b;
  }
  fixes.forEach(function(f,idx){if(!f.help)box.appendChild(mk(f,idx));});
  // 見方の説明つきのボタンは、説明のすぐ下に1つずつ
  fixes.forEach(function(f,idx){
    if(!f.help)return;
    var h=el('div','fxhelp');h.appendChild(el('div','fxh',f.help));h.appendChild(mk(f,idx));box.appendChild(h);
  });
  if(name){  // 項目名で Google 検索。押したときだけ開く
    var q=el('a','gsrch','🔍');q.href='https://www.google.com/search?q='+encodeURIComponent(name);
    q.target='_blank';q.rel='noopener noreferrer';q.title='「'+name+'」を Google で検索';
    q.addEventListener('click',function(ev){ev.stopPropagation();});box.appendChild(q);
  }
  if(!API)box.appendChild(el('span','fixnote',NOAPI));
  return box;
}
function bulkNames(items){
  var ids={},names=[];
  function add(x,nm){(x.fixes||[]).forEach(function(f){if(f.bulk&&!ids[f.id]){ids[f.id]=1;names.push(nm);}});}
  items.forEach(function(i){add(i,i.name);(i.children||[]).forEach(function(c){add(c,c.name);});});
  return names;
}
function bulkButton(names){
  var btn=el('button','fixbtn','まとめて更新');btn.type='button';
  btn.title=names.length+'件を順に winget で更新します。';
  if(!API){btn.disabled=true;btn.title=NOAPI;}
  else btn.addEventListener('click',function(){runFix('all','まとめて更新','次の '+names.length+' 件を winget で順に更新します。\n・'+names.join('\n・'));});
  return btn;
}

function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=noMaru(text);return e;}
function noMaru(t){return typeof t==='string'?t.replace(/。[ 　]*(?=\n|$)/g,''):t;}  // 行末の「。」は出さない

var CATS=[['os','🖥️ OS・ブラウザ'],['sec','🛡️ セキュリティ設定'],['wg','📦 winget 登録済みアプリ'],['other','📁 その他のアプリ'],['ghost','🧹 消えたアプリ'],['dev','🖱️ 周辺機器'],['lan','🌐 LAN 上の機器'],['bt','📡 Bluetooth']];
var SEC_BY_GROUP={'Windows の守り':SEC_HD[0],'外部からの接続':SEC_HD[1],'改ざんの確認':SEC_HD[2],'アカウント・Wi-Fi':SEC_HD[3]};
var stOpen={};
var ST_ORDER=['ok','bad','warn','unknown','ghost'];
function catOf(i){
  if(i.ghost===true)return 'ghost';
  if(i.sw===true)return i.status==='bad'||i.status==='warn'||i.status==='ok'?'wg':'other';
  var g=i.group;
  if(g==='ルーター'||g==='他の機器')return 'lan';
  if(g==='周辺機器')return 'dev';
  if(g==='Bluetooth（近く）')return 'bt';
  if(SEC_BY_GROUP[g])return 'sec';
  if(g==='アプリ')return 'other';
  return 'os';
}
function worstOf(list){
  return list.some(function(i){return i.status==='bad';})?'bad':(list.some(function(i){return i.status==='warn';})?'warn':'ok');
}
// 末端の行の最初の開閉：要対応・注意は開く、それ以外は閉じる。チェックし直したときは、その前の開閉を保つ
function startOpen(i,openSet,closedSet){
  if(openSet[i.name])return true;
  if(closedSet[i.name])return false;
  return i.status==='bad'||i.status==='warn';
}
function buildRow(i,idx,openSet,closedSet){
  var row=el('div','row');
  if(idx<30)row.style.animationDelay=(idx*0.12)+'s';else{row.style.animation='none';row.style.opacity='1';}
  if(!(i.fixes&&i.fixes.length)&&!(i.children&&i.children.length)&&!i.howto){
    row.className='row slim';
    var ln=el('div','line');
    ln.appendChild(el('span','ic',(i.icon&&i.status!=='bad'&&i.status!=='warn')?i.icon:(ICON[i.status]||'')));
    var nm0=el('span','nm',i.name);ln.appendChild(nm0);
    if(i.badge){var bg=el('span','badge',i.badge);bg.style.flex='none';ln.appendChild(bg);}
    ln.appendChild(el('span','val',i.value||''));
    ln.appendChild(el('span','sn',i.note||''));
    if(i.note){ln.title=i.note;ln.addEventListener('click',function(){row.classList.toggle('open');});}
    if(i.note&&startOpen(i,openSet,closedSet))row.classList.add('open');
    row.appendChild(ln);return row;
  }
  var head=el('button','head');head.type='button';head.setAttribute('aria-expanded','false');
  head.appendChild(el('span','ic',(i.icon&&i.status!=='bad'&&i.status!=='warn')?i.icon:(ICON[i.status]||ICON.unknown)));
  var nm=el('span','nm',i.name);
  if(i.sample)nm.appendChild(el('span','badge','サンプル'));
  if(i.badge)nm.appendChild(el('span','badge',i.badge));
  head.appendChild(nm);
  var dt=daysText(i.eol);
  head.appendChild(el('span','days c-'+i.status,dt||''));
  head.appendChild(el('span','val',i.value));
  head.appendChild(el('span','vd c-'+i.status,(i.lst&&i.status==='unknown')?'':(LABEL[i.status]||'')));
  var detail=el('div','detail');
  if(i.note)detail.appendChild(el('p',null,i.note));
  if(i.howto)detail.appendChild(el('p','how',i.howto));
  if(i.fixes&&i.fixes.length)detail.appendChild(fixButtons(i.fixes,srchName(i)));
  var pl=window.PROMO&&window.PROMO.linkFor(i);
  if(pl){
    var pr=el('p','promo');pr.appendChild(el('span','badge','PR'));
    var pa=el('a',null,pl.label);pa.href=pl.url;pa.target='_blank';pa.rel='noopener noreferrer sponsored';
    pr.appendChild(pa);
    var px=el('button','promo-x','×');px.type='button';px.title='閉じる';px.addEventListener('click',function(){pr.remove();});
    pr.appendChild(px);detail.appendChild(pr);
  }
  if(i.children&&i.children.length){
    var ul=el('ul','kids');
    i.children.forEach(function(c){
      var li=el('li','kid'+(c.header?' hd':''));
      li.appendChild(el('span','c-'+(c.status||'unknown'),(!c.header&&c.status&&c.status!=='unknown')?(ICON[c.status]||''):''));
      var kn=el('span','kn',c.name||'');if(c.badge)kn.appendChild(el('span','badge',c.badge));li.appendChild(kn);
      li.appendChild(el('span','kv',c.value||''));
      if(c.note)li.appendChild(el('span','kt',c.note));
      if(c.fixes&&c.fixes.length)li.appendChild(fixButtons(c.fixes,srchName(i)&&c.name));
      ul.appendChild(li);
    });
    detail.appendChild(ul);
  }
  head.addEventListener('click',function(){
    var o=row.classList.toggle('open');head.setAttribute('aria-expanded',o?'true':'false');
  });
  row.appendChild(head);row.appendChild(detail);
  if(startOpen(i,openSet,closedSet)){row.classList.add('open');head.setAttribute('aria-expanded','true');row.style.animation='none';row.style.opacity='1';}
  return row;
}
var FOLD_OPEN={'other:app':1};  // 最初から開いておくパネル（その他のアプリ→アプリ：要対応を探しやすく）
function fold(parent,sk,labels,n){  // 開閉パネル1つ（最初は閉じる。FOLD_OPEN だけ開く）。中身を入れる箱を返す
  var o=sk in stOpen?!!stOpen[sk]:!!FOLD_OPEN[sk];
  var g=el('div','stg'+(o?'':' shut'));
  var b=el('button','stbtn');b.type='button';b.setAttribute('aria-expanded',o?'true':'false');
  b.appendChild(el('span','car','▸'));labels.forEach(function(x){b.appendChild(x);});
  b.appendChild(el('span','cc',n+'件'));
  b.addEventListener('click',function(){var op=!g.classList.toggle('shut');b.setAttribute('aria-expanded',op?'true':'false');stOpen[sk]=op;});
  var bd=el('div','stbody');g.appendChild(b);g.appendChild(bd);parent.appendChild(g);
  return bd;
}
// 総合ランク。100点からの減点で決める。❓要確認は入れない
//   守りの要（OS・ブラウザ・ルーター・Windows の守り・外部からの接続）：❌ 1件 -35、⚠️ 1件 -5
//   それ以外（脆弱性のあるアプリ・サポート切れの部品・機器など）：❌ 1件 -5（合計 -25 まで）、⚠️ 1件 -1（合計 -10 まで）
//   A 85点以上（現実的にはここまでできていれば十分）／ A+ 95点以上 ／ A++ 100点（要対応・注意なし）
//   B 70点以上 ／ C 50点以上 ／ D 50点未満（守りの要に ❌ が1件あれば C 以下）
var RANKS={'A++':'満点','A+':'とても良好','A':'良好','B':'おおむね良好','C':'要改善','D':'要対応'};
function isCore(i){
  var id=String(i.id||'');
  return id==='os'||id.indexOf('browser-')===0||id==='router'||(i.sec&&(i.group==='Windows の守り'||i.group==='外部からの接続'));
}
function scoreOf(items){
  var s={cb:0,cw:0,ob:0,ow:0};
  items.forEach(function(i){
    if(i.nocount||i.listhd)return;
    if(i.status!=='bad'&&i.status!=='warn')return;
    var n=i.w||1,c=isCore(i);
    if(i.status==='bad')s[c?'cb':'ob']+=n;else s[c?'cw':'ow']+=n;
  });
  s.list={cb:[],cw:[],ob:[],ow:[]};
  items.forEach(function(i){
    if(i.nocount||i.listhd||(i.status!=='bad'&&i.status!=='warn'))return;
    s.list[(isCore(i)?'c':'o')+(i.status==='bad'?'b':'w')].push(i);
  });
  s.score=Math.max(0,100-s.cb*35-s.cw*5-Math.min(25,s.ob*5)-Math.min(10,s.ow));
  s.rank=s.score>=100?'A++':s.score>=95?'A+':s.score>=85?'A':s.score>=70?'B':s.score>=50?'C':'D';
  return s;
}
function renderRank(items){
  var box=$('rank');box.textContent='';
  var s=scoreOf(items),r=s.rank;
  box.appendChild(el('div','ttl','デジタル健康診断の結果'));
  box.appendChild(el('div','rk '+r.charAt(0),r));
  box.appendChild(el('div','rl',r+'：'+RANKS[r]+'（'+s.score+'点）'));
  box.appendChild(el('div','rs','A++ 100点 ／ A+ 95点〜 ／ A 85点〜 ／ B 70点〜 ／ C 50点〜 ／ D 50点未満'));
  // 判定の考え方（開閉。最初は閉じる）
  var g=el('div','stg rkwhy'+(stOpen['rank:why']?'':' shut'));
  var b=el('button','stbtn');b.type='button';
  b.appendChild(el('span','car','▸'));b.appendChild(el('span',null,'判定の考え方と内訳'));
  b.addEventListener('click',function(){stOpen['rank:why']=!g.classList.toggle('shut');});
  var w=el('div','stbody');
  var dd=function(n,per,cap){var v=n*per;return cap&&v>cap?'-'+cap+'・上限':'-'+v;};
  w.appendChild(el('p',null,'100点から、見つかった問題の重さに応じて減点します。'));
  [['守りの要','ここが破られると PC 全体が危なくなるので、重く減点します。',
    ['🖥️ OS・ブラウザ','🛡️ Windows の守り','🛜 ルーター','🚪 外部からの接続'],
    ['❌ 1件あたり -35','⚠️ 1件あたり -5'],['❌ '+s.cb+'件（'+dd(s.cb,35)+'）','⚠️ '+s.cw+'件（'+dd(s.cw,5)+'）'],['cb','cw']],
   ['そのほか','1件ずつの危なさは限られるので軽く減点し、減点に上限を付けています。',
    ['📱 アプリ','🧩 コンポーネント','🖱️ 周辺機器','など'],
    ['❌ 1件あたり -5（-25 まで）','⚠️ 1件あたり -1（-10 まで）'],['❌ '+s.ob+'件（'+dd(s.ob,5,25)+'）','⚠️ '+s.ow+'件（'+dd(s.ow,1,10)+'）'],['ob','ow']]
  ].forEach(function(x){
    w.appendChild(el('h4',null,x[0]));
    w.appendChild(el('p',null,x[1]));
    w.appendChild(el('div','sub2','対象：'));
    var tg=el('div','rktg');x[2].forEach(function(t){tg.appendChild(el('div',null,t));});w.appendChild(tg);
    var tb=el('table','rktb');
    [['減点',x[3]],['この端末',x[4]]].forEach(function(r){
      var tr=el('tr');tr.appendChild(el('th',null,r[0]));r[1].forEach(function(c){tr.appendChild(el('td',null,c));});tb.appendChild(tr);
    });
    w.appendChild(tb);
    // この端末の内訳：❌ と ⚠️ の項目名
    var ul=el('ul','rkls');
    x[5].forEach(function(k){s.list[k].forEach(function(i){
      ul.appendChild(el('li',null,(k.charAt(1)==='b'?'❌ ':'⚠️ ')+i.name+((i.w||1)>1?'（'+i.w+'件）':'')));
    });});
    if(ul.firstChild)w.appendChild(ul);
  });
  w.appendChild(el('p',null,'❓要確認は、機械では判定できなかった物なので点数に入れません。'));
  var nx=[['A++',100],['A+',95],['A',85],['B',70],['C',50]].filter(function(x){return s.score<x[1];}).pop();
  if(nx){
    var tip=s.cb?'守りの要の ❌ を直すと、1件で +35点です。':
            s.ob>5?'そのほかの ❌ は今、減点の上限に達しています。5件以下に減らすと、そこから1件ごとに +5点です。':
            s.ob?'そのほかの ❌（脆弱性のあるアプリなど）を更新・削除すると、1件で +5点です。':
            s.cw?'守りの要の ⚠️ を直すと、1件で +5点です。':
            s.ow>10?'そのほかの ⚠️ は今、減点の上限に達しています。10件以下に減らすと、そこから1件ごとに +1点です。':'⚠️ を片付けると、1件で +1点です。';
    w.appendChild(el('p',null,'次の '+nx[0]+' まで、あと '+(nx[1]-s.score)+'点。'+tip));
  }
  g.appendChild(b);g.appendChild(w);box.appendChild(g);
  var d=(window.HOMECHECK_DATA&&window.HOMECHECK_DATA.device)||null;
  if(d&&(d.name||d.os)){
    var dl=el('dl');
    var add=function(k,v){if(!v)return;dl.appendChild(el('dt',null,k));dl.appendChild(el('dd',null,v));};
    add('端末名',d.name);
    add('メーカー・型番',[d.maker,d.model].filter(Boolean).join(' '));
    add('OS',[d.os,d.osVersion,d.build?'（ビルド '+d.build+'）':''].filter(Boolean).join(' '));
    add('CPU',d.cpu);
    add('メモリ',d.ramGB?d.ramGB+' GB':'');
    add('ディスク',d.disk?('C: '+d.disk.total+' GB（空き '+d.disk.free+' GB）'):'');
    var gen=window.HOMECHECK_DATA&&window.HOMECHECK_DATA.generated;add('診断日',gen);
    box.appendChild(dl);
  }
}
function render(items){
  var openSet={},closedSet={};
  var olds=document.querySelectorAll('#list .row .nm');
  for(var k=0;k<olds.length;k++){var r=olds[k].closest('.row');(r.classList.contains('open')?openSet:closedSet)[olds[k].firstChild.textContent]=1;}
  var bnames=bulkNames(items),bulkDone=false;$('bulk').hidden=true;
  var counts={bad:0,warn:0,unknown:0,ok:0,ghost:0};
  items.forEach(function(i){
    if(i.nocount||i.listhd)return;
    if((i.bt||i.lst)&&i.status!=='warn'&&i.status!=='bad')return;
    if(counts[i.status]!=null)counts[i.status]+=(i.w||1);
  });
  renderRank(items);
  var sum=$('summary');sum.textContent='';
  [['bad','要対応'],['warn','注意'],['unknown','要確認'],['ok','問題なし'],['ghost','残り']].forEach(function(p){
    if(!counts[p[0]])return;
    if(sum.childNodes.length)sum.appendChild(document.createTextNode(' ／ '));
    sum.appendChild(el('span','c-'+p[0],p[1]+' '+counts[p[0]]+'件'));
  });
  var list=$('list');list.textContent='';
  var cdesc=(window.HOMECHECK_DATA&&window.HOMECHECK_DATA.catdesc)||{};
  var noCat=items.some(function(i){return !i.cat;});
  var cats={};CATS.forEach(function(c){cats[c[0]]=[];});
  items.forEach(function(i){var c=i.cat||catOf(i);(cats[c]||cats.os).push(i);});
  if(noCat)Object.keys(cats).forEach(function(c){cats[c].sort(function(a,b){return (ORDER[a.status]-ORDER[b.status])||String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase());});});
  var idx=-1;
  CATS.forEach(function(cd){
    var key=cd[0],rows=cats[key];
    var vis=rows.filter(function(i){return !i.listhd;});
    if(!vis.length)return;
    // その他のアプリでは、winget で入れ直せる物を別の開閉にまとめる
    // その他のアプリは、まず「アプリ」と「コンポーネント」（元のアプリが分からない物）に分ける
    var bkey=function(i){if(key!=='other')return i.status;if(i.comp)return 'comp';return (i.fixes||[]).some(function(f){return String(f.id).indexOf('wgi:')===0;})?'wgi':i.status;};
    var nst={};vis.forEach(function(i){var b=bkey(i);nst[b]=(nst[b]||0)+1;});
    var box=el('section','cat');
    var hd=el('div','cathd');
    var btn=el('div','catbtn');
    btn.appendChild(el('span','cn',cd[1]));
    btn.appendChild(el('span','cc',vis.length+'件'));
    hd.appendChild(btn);
    if(key==='wg'&&bnames.length&&!bulkDone){hd.appendChild(bulkButton(bnames));bulkDone=true;}
    if(key==='ghost'&&window.HOMECHECK_DATA&&window.HOMECHECK_DATA.ghost){
      var g=window.HOMECHECK_DATA.ghost;
      var gb=el('button','fixbtn sub',g.label);gb.type='button';gb.title='一覧から消えるだけです。先にバックアップを作ります。';
      if(!API){gb.disabled=true;gb.title=NOAPI;}
      else gb.addEventListener('click',function(){runFix(g.id,g.label,'次の '+g.n+' 件を「インストールされているアプリ」の一覧から消します（先にバックアップ .reg を作ります。ファイルや他の設定には触りません）。\n・'+g.names.join('\n・'));});
      hd.appendChild(gb);
    }
    box.appendChild(hd);
    var body=el('div','catbody');
    if(cdesc[key]&&key!=='other')body.appendChild(el('p','catdesc',cdesc[key]));
    var cfx=(window.HOMECHECK_DATA&&window.HOMECHECK_DATA.catfix||{})[key];  // 分類の見出しのボタン（周辺機器→オプションの更新）
    if(cfx&&cfx.length)body.appendChild(fixButtons(cfx));
    // 状態ごとの開閉（最初は閉じる）。中では元の順に、グループ見出し・一覧見出しを付け直す
    var bk={},stHost=body;
    if(key==='other'){
      var nApp=vis.length-(nst.comp||0);
      if(nApp){var fa=fold(body,'other:app',[el('span',null,'📱アプリ')],nApp);stHost=fa;}
      if(nst.comp){var fc=fold(body,'other:comp',[el('span',null,'🧩コンポーネント')],nst.comp);bk.comp={body:fc,cur:fc,grp:null,lh:null};
        if(cdesc.other)fc.appendChild(el('p','catdesc',cdesc.other));}
    }
    (key==='other'?['wgi'].concat(ST_ORDER):ST_ORDER).forEach(function(s){
      if(!nst[s]||s==='comp')return;
      var sk=key+':'+s,o=!!stOpen[sk];
      var g=el('div','stg'+(o?'':' shut'));
      var sb=el('button','stbtn');sb.type='button';sb.setAttribute('aria-expanded',o?'true':'false');
      sb.appendChild(el('span','car','▸'));
      sb.appendChild(s==='wgi'?el('span',null,'🔁winget で入れ直せる'):el('span','c-'+s,ICON[s]+(LABEL[s]||'残り')));
      sb.appendChild(el('span','cc',nst[s]+'件'));
      sb.addEventListener('click',function(){
        var op=!g.classList.toggle('shut');sb.setAttribute('aria-expanded',op?'true':'false');stOpen[sk]=op;
      });
      var gb=el('div','stbody');
      g.appendChild(sb);g.appendChild(gb);stHost.appendChild(g);
      bk[s]={body:gb,cur:gb,grp:null,lh:null};
    });
    var curLh=null;
    rows.forEach(function(i){
      if(i.listhd){curLh=i;return;}
      if(!i.kid)curLh=null;
      var b=bk[bkey(i)];if(!b)return;
      if(key==='sec'&&i.group!==b.grp){
        b.grp=i.group;b.lh=null;
        var gn=rows.filter(function(x){return x.group===i.group&&!x.listhd&&x.status===i.status;}).length;
        // 小見出し（🛡️ Windows の守り など）も開閉パネル。最初は閉じる
        var gk=key+':'+i.status+':'+i.group,go=!!stOpen[gk];
        var sg=el('div','stg sub'+(go?'':' shut'));
        var gbt=el('button','stbtn');gbt.type='button';gbt.setAttribute('aria-expanded',go?'true':'false');
        gbt.appendChild(el('span','car','▸'));
        gbt.appendChild(el('span',null,SEC_BY_GROUP[i.group]||i.group));
        gbt.appendChild(el('span','cc',gn+'件'));
        (function(sg,gbt,gk){gbt.addEventListener('click',function(){
          var op=!sg.classList.toggle('shut');gbt.setAttribute('aria-expanded',op?'true':'false');stOpen[gk]=op;
        });})(sg,gbt,gk);
        var sgb=el('div','stbody');sg.appendChild(gbt);sg.appendChild(sgb);
        b.body.appendChild(sg);b.cur=sgb;
      }
      if(curLh&&b.lh!==curLh){
        b.lh=curLh;var L=curLh;
        var lh=el('div','lsthd');
        lh.appendChild(el('span','ic',L.icon||'📋'));
        var lt=el('div','lt');
        lt.appendChild(el('div','ln1',L.name+'　'+(L.value||'')));
        if(L.note)lt.appendChild(el('div','ln2',L.note));
        if(L.howto)lt.appendChild(el('div','ln2 how',L.howto));
        if(L.fixes&&L.fixes.length)lt.appendChild(fixButtons(L.fixes,srchName(L)));
        lh.appendChild(lt);b.cur.appendChild(lh);
      }else if(!curLh)b.lh=null;
      idx++;
      b.cur.appendChild(buildRow(i,idx,openSet,closedSet));
    });
    box.appendChild(body);list.appendChild(box);
  });
  if(bnames.length&&!bulkDone){
    var bb=$('bulk');bb.textContent='';bb.hidden=false;
    bb.appendChild(bulkButton(bnames));
  }
}

var timers=[];
function start(){
  $('start').hidden=true;$('result').hidden=true;$('loading').hidden=false;
  var stepEl=$('step'),i=0;
  stepEl.textContent=STEPS[0];
  timers.forEach(clearInterval);
  timers=[setInterval(function(){i=(i+1)%STEPS.length;stepEl.textContent=STEPS[i];},850)];
  runChecks().then(function(items){
    timers.forEach(clearInterval);
    $('loading').hidden=true;$('result').hidden=false;
    render(items);
    window.scrollTo(0,0);
  }).catch(function(){
    timers.forEach(clearInterval);
    $('loading').hidden=true;$('start').hidden=false;
  });
}
$('go').addEventListener('click',start);
$('dlogkeep').querySelector('.cp').addEventListener('click',function(){
  var b=this,txt=$('dlogkeep').querySelector('.dl').textContent;
  navigator.clipboard.writeText(txt).then(function(){b.textContent='コピーしました';},function(){b.textContent='コピーできませんでした';})
    .then(function(){setTimeout(function(){b.textContent='ログをコピー';},2000);});
});
$('again').addEventListener('click',function(){
  if(API){$('start').hidden=true;$('loading').hidden=true;$('result').hidden=false;recheck();}else start();
});
var PART_LABEL={device:'PC の情報を確認しています…',windows:'Windows を確認しています…',browsers:'ブラウザを確認しています…',uninstall:'入っているアプリを確認しています…',winget:'アップデートを確認しています…',peripherals:'周辺機器を確認しています…',router:'ルーターに問い合わせています…',lan:'家の機器を探しています…',bluetooth:'Bluetooth を確認しています…',security:'セキュリティの設定を確認しています…'};
var PART_NAME={device:'PC の情報',windows:'Windows',browsers:'ブラウザ',uninstall:'入っているアプリ',winget:'アップデート',peripherals:'周辺機器',router:'ルーター',lan:'家の機器',bluetooth:'Bluetooth',security:'セキュリティの設定'};
var PIC={wait:'・',running:'',done:'✅',failed:'⚠️'};
function showResult(data,first){
  LV.shown=true;
  $('loading').hidden=true;$('result').hidden=false;
  render(data.items);
  if(first)window.scrollTo(0,0);
  bgNote();
}
/* ---- 詳しいログ：/progress の lines（名前と時間だけ）を読める文にする ---- */
var SEC_PART={reg:'レジストリ',hosts:'hosts ファイル',extensions:'ブラウザの拡張機能',profiles:'ブラウザのプロファイル',certs:'ルート証明書',av:'ウイルス対策',fw:'ファイアウォール',hotfix:'更新プログラム',wupause:'更新の一時停止',bitlocker:'BitLocker・TPM',laptop:'PC の種類',secureboot:'セキュアブート',dg:'Device Guard',smb:'SMBv1',shares:'共有フォルダ',extPorts:'外から接続できるポート',fw445:'ファイル共有のポート',dns:'DNS サーバー',winhttp:'WinHTTP のプロキシ',accounts:'アカウント',wifi:'Wi-Fi',autostart:'自動起動'};
// 「〇〇 終わり」だと設定やアップデートを実行したように読めるので、ログでは「〇〇の調査」と書く
function chosa(n){return n+(/[A-Za-z0-9]$/.test(n)?' の調査':'の調査');}
function secs(ms){return (Math.round(ms/100)/10)+'秒';}
// ログの時刻：チェック開始からの 分:秒.100分の1秒（例 01:05.37）
function clock(ms){ms=Math.max(0,+ms||0);var cs=Math.floor(ms/10),m=Math.floor(cs/6000),s=Math.floor(cs/100)%60,c=cs%100;return (m<10?'0':'')+m+':'+(s<10?'0':'')+s+'.'+(c<10?'0':'')+c;}
function logText(lines){
  var out=[];
  (lines||[]).forEach(function(l){
    var m=String(l.msg||''),t=clock(l.ms!=null?l.ms:(l.t||0)*1000)+'  ',s;
    var p=m.split('|');
    if(p[0]==='sec'&&p.length>=3){
      var part=chosa(SEC_PART[p[1]]||p[1]),ms=+p[p.length-1]||0;
      if(p.length===3||(p.length===4&&/^(done|failed|timeout)$/.test(p[2]))){
        var st=p[2];
        s=st==='start'?'  ▶ '+part:st==='done'?'  ✅ '+part+'（'+secs(ms)+'）'+(ms>=10000?'  ← 遅い':''):st==='timeout'?'  ⏱ '+part+'：時間切れ（'+secs(ms)+'）':'  ⚠️ '+part+'：調べられませんでした（'+secs(ms)+'）';
      }else{
        var call=p[2],st2=p[3];
        s=st2==='wait'?'      … '+call+' を待っています':st2==='done'?'      ✓ '+call+'（'+secs(ms)+'）'+(ms>=10000?'  ← 遅い':''):st2==='timeout'?'      ⏱ '+call+'：時間切れ（'+secs(ms)+'）':'      ⚠️ '+call+'：エラー（'+secs(ms)+'）';
      }
    }else if(m==='collect:start')s='チェックを始めました';
    else if(m==='collect:done')s='チェックが終わりました';
    else{
      var q=m.split(':'),nm=chosa(q[0]==='security'?'セキュリティ設定':(PART_NAME[q[0]]||q[0]));
      if(q[0].charAt(0)==='_')return;
      s=q[1]==='running'?'▶ '+nm:q[1]==='done'?'✅ '+nm+' 終わり':q[1]==='failed'?'❌ '+nm+' 失敗':m;
    }
    out.push(t+s);
  });
  return out.join('\n');
}
function showLog(id,lines){
  var d=$(id);if(!d)return;
  var box=d.querySelector('.dl'),txt=logText(lines);
  if(box.textContent===txt)return;
  var end=box.scrollTop+box.clientHeight>=box.scrollHeight-8;
  box.textContent=txt;
  if(end)box.scrollTop=box.scrollHeight;
  d.hidden=!txt;
}
function keepLog(){showLog('dlogkeep',DC.lines);}
function watchProgress(){
  $('start').hidden=true;$('result').hidden=true;$('loading').hidden=false;
  var stepEl=$('step'),box=$('plog'),rows={},finished=false,t0=Date.now();
  box.textContent='';stepEl.textContent='準備しています…';
  function setRow(key,label,state,extra){
    var r=rows[key];
    if(!r){
      var d=el('div','wait'),ic=el('span','ic'),tx=el('span'),tm=el('span','tm');
      d.appendChild(ic);d.appendChild(tx);d.appendChild(tm);box.appendChild(d);
      r=rows[key]={d:d,ic:ic,tx:tx,tm:tm,st:null,lb:null};
    }
    if(r.lb!==label){r.tx.textContent=label;r.lb=label;}
    var tm=extra||'';if(r.tm.textContent!==tm)r.tm.textContent=tm;
    if(r.st!==state){
      r.st=state;r.d.className=state==='running'?'now':(state==='wait'?'wait':'');
      r.ic.textContent='';
      if(state==='running')r.ic.appendChild(el('span','sp'));else r.ic.textContent=PIC[state]||'・';
      if(state==='running')stepEl.textContent=PART_LABEL[key]||label;
    }
  }
  function pubRows(){
    var s=LV.coreState;
    if(s!=='idle')setRow('_pub','期限の表・証明書一覧・ルール（公開データ）',s==='run'?'running':'done');
    var j=LV.jvnState;
    if(j==='run')setRow('_jvn','脆弱性情報（JVN）を取り込み中。初回は数分かかります。先に結果を出します','running',Math.round((Date.now()-LV.jvnT0)/1000)+'秒');
    else if(j==='ok')setRow('_jvn','脆弱性情報（JVN）','done');
    else if(j==='fail')setRow('_jvn','脆弱性情報（JVN）を取り込めませんでした','failed');
  }
  (function tick(){
    if(finished)return;
    getj('/progress').then(function(p){
      var parts=p.parts||{};
      Object.keys(parts).forEach(function(k){
        var q=parts[k];
        if(k.charAt(0)==='_')return;   // _demo など（試験用の部品）は出さない
        setRow(k,PART_NAME[k]||k,q.state==='done'?'done':(q.state==='failed'?'failed':(q.state==='running'?'running':'wait')),q.state==='done'&&q.ms>=1000?(Math.round(q.ms/100)/10)+'秒':'');
      });
      pubRows();
      showLog('dlogrun',p.lines);
    }).catch(function(){}).then(function(){if(!finished)setTimeout(tick,400);});
  })();
  // 公開データ（期限の表など）と JVN を先に頼んでおく。JVN は待たない
  LV.coreP=LV.coreP||loadCore();
  startJvn().then(function(){},function(){});
  var t1=0;
  return collectData().then(function(data){
    finished=true;t1=Date.now()-t0;
    DC.firstRenderMs=t1;
    showResult(data,true);
    keepLog();
    wgStart();ouiRefill();
  }).catch(function(e){finished=true;stepEl.textContent='⚠️ 調べられませんでした：'+e.message;});
}
if(API){
  DC.loadInfo().then(function(){
    setInterval(function(){DC.post('/ping').catch(function(){});},15000);
    window.addEventListener('pagehide',function(){DC.bye();});
    watchProgress();
  });
}
function demoCheck(){if(/^#demo/.test(location.hash))runDemo();}
window.addEventListener('hashchange',demoCheck);
demoCheck();
})();
