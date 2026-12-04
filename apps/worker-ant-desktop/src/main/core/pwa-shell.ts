/**
 * zx_20261201_1 S5（F9 手机带屏端 PWA）——**五件事的手机壳**。
 *
 * 病根（方案 §4 G4 的另一半）：人不在桌前，审批就卡住；而把桌面 GUI 照搬到手机上必然失败
 *   （方案 §10 S5 风险栏）。所以本模块只做**五件事**：配对 / 看任务 / 审批 / 看成果 / 语音入。
 *
 * 四条纪律（方案 §10 S5 判据 1/2/3/4 逐条对应）：
 *   ① **只做五件事**：`PWA_ACTIONS` 是白名单，界面由它**派生**（不手写按钮列表，
 *      也不会因为"顺手加个设置页"而长出第六件事）。
 *   ② **白名单读静态资源**：`resolvePwaAsset()` 只认 `PWA_ASSETS` 里的**精确路径**；
 *      任何"拼一段用户输入去读文件"的路都不存在（目录穿越反证：`/m/../package.json` ⇒ 404）。
 *   ③ **断网如实**：`offlineView()` 回"离线"，**不**把缓存里的旧任务说成"进行中"
 *      （这是"假装在线"的老病，最容易在 PWA 里复发）。
 *   ④ **门牌免凭据不破**：本模块**不碰** `/.well-known/agent.json`；静态壳本身免凭据可读
 *      （它就一段只读 HTML），数据接口仍要凭据——两件事在门里是两条路，互不覆盖。
 *
 * 本模块零 fs：静态件是**编译进代码的字符串**（单文件 PWA），因此"读文件"这件事根本不存在，
 *   目录穿越连机会都没有——白名单不是"过滤"，是"根本没有别的路径"。
 */

/** 手机端**只允许**做的五件事（界面与文档同引这一份）。 */
export const PWA_ACTIONS = ['pair', 'tasks', 'approve', 'deliverables', 'voice'] as const;
export type PwaAction = (typeof PWA_ACTIONS)[number];

/** 五件事的人话名（界面上就这五行）。 */
export const PWA_ACTION_LABEL: Record<PwaAction, string> = {
  pair: '配对这台手机',
  tasks: '看任务',
  approve: '审批',
  deliverables: '看成果',
  voice: '说一句',
};

/**
 * 静态资源白名单（**精确路径 → 内容**）。
 * 注意：这里**没有**任何"前缀匹配"或"从目录里找文件"的写法——拼出来的路径永远查不到键。
 */
export interface PwaAsset {
  path: string;
  contentType: string;
  body: string;
}

/** 壳（HTML）：五个入口 + 断网提示位；无内联脚本外链，离线也能开。 */
const SHELL_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>工蚁 · 手机端</title>
<link rel="manifest" href="/m/manifest.webmanifest">
<link rel="stylesheet" href="/m/app.css">
</head><body>
<header><h1>工蚁</h1><span id="net" class="net">检查中…</span></header>
<main id="actions"></main>
<p class="hint">手机端只做五件事；其它功能请在桌面上用。</p>
<script src="/m/app.js"></script>
</body></html>`;

/** 脚本：五个入口由 `PWA_ACTIONS` **在构建期写进这份表**（下面 `ACTIONS` 与上面常量同源）。 */
const SHELL_JS = `(function(){
  // 五个动作：与服务端 PWA_ACTIONS 一一对应（此处字面量由 rr 断言与常量一致，不同步即红）。
  var ACTIONS = [["pair","配对这台手机"],["tasks","看任务"],["approve","审批"],["deliverables","看成果"],["voice","说一句"]];
  var API = '/api/v1';
  var S = window.sessionStorage; // 凭据只存本页会话（不写长期明文）
  function cred(){ return S.getItem('wa_cred') || ''; }
  function setCred(v){ try { if (v) S.setItem('wa_cred', v); else S.removeItem('wa_cred'); } catch(e){} }
  function api(path, opts){
    opts = opts || {};
    var h = { 'Content-Type': 'application/json' };
    if (cred()) h['Authorization'] = 'Bearer ' + cred();
    return fetch(path, { method: opts.method || 'GET', headers: h, body: opts.body }).then(function(r){
      return r.text().then(function(t){
        var j = {}; try { j = t ? JSON.parse(t) : {}; } catch(e){ j = { raw: t }; }
        return { ok: r.ok, status: r.status, body: j };
      });
    }).catch(function(){ return { ok:false, status:0, body:{ error:'offline' } }; });
  }
  function el(tag, txt, cls){ var e = document.createElement(tag); if (txt != null) e.textContent = txt; if (cls) e.className = cls; return e; }
  var box = document.getElementById('actions');
  var view = el('section'); view.id = 'view'; document.body.appendChild(view);
  function clear(){ view.innerHTML = ''; }
  function toast(t){ var p = el('p', t, 'toast'); view.appendChild(p); setTimeout(function(){ if (p.parentNode) p.parentNode.removeChild(p); }, 4000); }
  function needCred(){ if (!cred()) { toast('先配对，或把凭据贴到上方'); return false; } return true; }

  // 凭据条（sessionStorage）
  var bar = el('div', null, 'cred');
  var ci = document.createElement('input'); ci.type = 'password'; ci.placeholder = '凭据 key.secret（配对成功会自动填入）'; ci.value = cred();
  var cb = el('button', '保存凭据'); cb.onclick = function(){ setCred(ci.value.trim()); toast('已存本页会话'); };
  bar.appendChild(ci); bar.appendChild(cb); document.body.insertBefore(bar, view);

  function render(action){
    clear();
    if (action === 'pair') return doPair();
    if (action === 'tasks') return doTasks();
    if (action === 'approve') return doApprove();
    if (action === 'deliverables') return doDeliverables();
    if (action === 'voice') return doVoice();
  }
  function submitTask(prompt, acceptance){
    if (!needCred()) return;
    if (!prompt) { toast('先说要做的事'); return; }
    api('/api/v1/tasks', { method:'POST', body: JSON.stringify({ prompt: prompt, acceptance: acceptance || undefined }) }).then(function(r){
      if (!r.ok) { toast('交办失败：' + (r.body.error || r.status)); return; }
      var ids = []; try { ids = JSON.parse(S.getItem('wa_tasks') || '[]'); } catch(e){ ids = []; }
      ids.unshift(r.body.task_id); S.setItem('wa_tasks', JSON.stringify(ids.slice(0, 20)));
      toast('已交办：' + String(r.body.task_id).slice(0, 8)); render('tasks');
    });
  }
  function doPair(){
    var name = window.prompt('给这台手机起个名字', '我的手机') || '我的手机';
    api('/api/v1/pair/request', { method:'POST', body: JSON.stringify({ name: name, kind: 'phone', channels: ['display', 'voice', 'sight'] }) }).then(function(r){
      if (!r.ok) { toast('配对申请失败：' + (r.body.error || r.status)); return; }
      var pid = r.body.pairing_id, code = r.body.pair_code;
      view.appendChild(el('p', '申请已发出。请在桌面「协同 → 门」批准核对码：' + code));
      var n = 0;
      var t = setInterval(function(){
        n++;
        api('/api/v1/pair/status?pairing_id=' + encodeURIComponent(pid) + '&pair_code=' + encodeURIComponent(code)).then(function(s){
          if (s.body && s.body.status === 'approved') {
            if (s.body.credentials) { setCred(s.body.credentials.key + '.' + s.body.credentials.secret); ci.value = cred(); }
            clearInterval(t); toast('已配对'); render('tasks');
          } else if (n > 60) { clearInterval(t); toast('等待超时：请在桌面批准后重试'); }
        });
      }, 3000);
    });
  }
  function taskRow(id){
    var d = el('div', null, 'row');
    d.appendChild(el('span', String(id).slice(0, 8)));
    var st = el('span', '查询中…');
    d.appendChild(st);
    api(API + '/tasks/' + encodeURIComponent(id)).then(function(r){
      st.textContent = r.ok ? (r.body.state + (r.body.summary ? ' · ' + r.body.summary : '')) : ('失败:' + (r.body.error || r.status));
    });
    return d;
  }
  function doTasks(){
    var ta = document.createElement('textarea'); ta.rows = 3; ta.placeholder = '要它办什么？';
    var ac = document.createElement('input'); ac.placeholder = '怎样算成（可选）';
    var b = el('button', '交办'); b.onclick = function(){ submitTask(ta.value.trim(), ac.value.trim()); };
    view.appendChild(ta); view.appendChild(ac); view.appendChild(b);
    var ids = []; try { ids = JSON.parse(S.getItem('wa_tasks') || '[]'); } catch(e){ ids = []; }
    if (ids.length === 0) view.appendChild(el('p', '这台手机还没交过任务。', 'hint'));
    ids.forEach(function(id){ view.appendChild(taskRow(id)); });
    // zx_20261201_3 C4-b：顺手拉本端的完成回执（三态 + 文本），ack 后不再显示。
    showReceipts();
  }
  function showReceipts(){
    if (!cred()) return;
    api('/api/v1/receipts').then(function(r){
      if (!r.ok) return;
      var items = r.body.receipts || [];
      if (items.length === 0) return;
      view.appendChild(el('p', '完成回执（' + items.length + '）', 'hint'));
      items.forEach(function(x){
        var row = el('div', null, 'row');
        var label = x.state === 'done' ? '完成' : x.state === 'waiting' ? '等你' : '没成';
        row.appendChild(el('span', label + ' · ' + (x.text || '')));
        var b = el('button', '知道了');
        b.onclick = function(){ api('/api/v1/receipts/' + encodeURIComponent(x.id) + '/ack', { method:'POST' }).then(function(a){
          if (a.ok) { if (row.parentNode) row.parentNode.removeChild(row); } else { toast('确认失败：' + (a.body.error || a.status)); }
        }); };
        row.appendChild(b); view.appendChild(row);
      });
    });
  }
  function doApprove(){
    if (!needCred()) return;
    api('/api/v1/approvals').then(function(r){
      if (!r.ok) { toast('读不到审批：' + (r.body.error || r.status)); return; }
      var plans = r.body.plans || [];
      if (plans.length === 0) { view.appendChild(el('p', '没有待审批的计划。')); return; }
      plans.forEach(function(p){
        var d = el('div', null, 'row');
        d.appendChild(el('div', '计划 ' + String(p.plan_id).slice(0, 8) + ' · 码 ' + p.approval_code));
        var b = el('button', '批准执行');
        b.onclick = function(){ api('/api/v1/intent/approve', { method:'POST', body: JSON.stringify({ planId: p.plan_id, code: p.approval_code }) }).then(function(a){
          if (!a.ok) { toast('批准失败：' + (a.body.error || a.status)); render('approve'); return; }
          // 任务计划：批准即提交（返回 task_id）；设备计划：再走一次 execute。
          if (a.body && a.body.executeRequired) {
            api('/api/v1/intent/execute', { method:'POST', body: JSON.stringify({ planId: p.plan_id }) }).then(function(x){
              toast(x.ok ? '已执行' : ('执行失败：' + (x.body.error || x.status))); render('approve');
            });
            return;
          }
          toast(a.body && a.body.task_id ? '已批准并提交任务' : '已批准'); render('approve');
        }); };
        d.appendChild(b); view.appendChild(d);
      });
    });
  }
  function doDeliverables(){
    if (!needCred()) return;
    api('/api/v1/deliverables').then(function(r){
      if (!r.ok) { toast('读不到成果：' + (r.body.error || r.status)); return; }
      var items = r.body.deliverables || [];
      if (items.length === 0) { view.appendChild(el('p', '还没有成果。')); return; }
      items.forEach(function(x){ view.appendChild(el('div', x.name + '（' + x.type + ' · ' + x.status + '）', 'row')); });
    });
  }
  function doVoice(){
    var ta = document.createElement('textarea'); ta.rows = 3; ta.placeholder = '说一句…';
    var R = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (R) {
      var rec = new R(); rec.lang = 'zh-CN';
      var mb = el('button', '按住说话'); mb.onclick = function(){ try { rec.start(); toast('在听…'); } catch(e){} };
      rec.onresult = function(ev){ ta.value = ev.results[0][0].transcript; };
      view.appendChild(mb);
    }
    var b = el('button', '交办这句话'); b.onclick = function(){ submitTask(ta.value.trim(), ''); };
    view.appendChild(ta); view.appendChild(b);
  }

  ACTIONS.forEach(function(a){
    var b = document.createElement('button');
    b.textContent = a[1];
    b.setAttribute('data-action', a[0]);
    b.addEventListener('click', function(){ render(a[0]); });
    box.appendChild(b);
  });
  var net = document.getElementById('net');
  // 断网：如实说"离线"，**不**显示任何缓存的旧任务状态（假装在线是最坏的错）。
  function paint(){ if (navigator.onLine) { net.textContent = '在线'; net.className = 'net on'; } else { net.textContent = '离线'; net.className = 'net off'; } }
  window.addEventListener('online', paint);
  window.addEventListener('offline', paint);
  paint();
})();`;

const SHELL_CSS = `:root{color-scheme:light dark}body{margin:0;font:16px/1.5 -apple-system,system-ui,sans-serif;padding:16px}
header{display:flex;align-items:center;gap:12px}h1{font-size:20px;margin:0}
.net{margin-left:auto;padding:2px 8px;border-radius:999px;background:#eee;color:#333;font-size:13px}
.net.on{background:#e6f4ea;color:#1e6b33}.net.off{background:#fdecea;color:#a12a20}
main{display:grid;grid-template-columns:1fr;gap:12px;margin:20px 0}
button{padding:16px;font-size:16px;border-radius:12px;border:1px solid #ccc;background:#fafafa}
.hint{color:#777;font-size:13px}
.cred{display:flex;gap:8px;margin:12px 0}.cred input{flex:1;padding:8px;border:1px solid #ccc;border-radius:8px}
#view{margin:12px 0;display:flex;flex-direction:column;gap:8px}
#view textarea,#view input{width:100%;box-sizing:border-box;padding:8px;border:1px solid #ccc;border-radius:8px}
.row{display:flex;align-items:center;gap:8px;padding:8px;border:1px solid #eee;border-radius:8px}
.toast{background:#e6f4ea;color:#1e6b33;padding:8px;border-radius:8px;margin:0}`;

const MANIFEST = JSON.stringify({
  name: '工蚁 · 手机端',
  short_name: '工蚁',
  start_url: '/m/',
  display: 'standalone',
  background_color: '#ffffff',
  theme_color: '#111111',
  icons: [{ src: '/m/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
});

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#111"/><circle cx="24" cy="26" r="6" fill="#fff"/><circle cx="40" cy="26" r="6" fill="#fff"/><path d="M18 44h28" stroke="#fff" stroke-width="6" stroke-linecap="round"/></svg>`;

/** 白名单：**精确路径**（尾斜杠也算一个独立键——`/m` 与 `/m/` 不是同一个东西就都写明）。 */
export const PWA_ASSETS: readonly PwaAsset[] = [
  { path: '/m/', contentType: 'text/html; charset=utf-8', body: SHELL_HTML },
  { path: '/m/index.html', contentType: 'text/html; charset=utf-8', body: SHELL_HTML },
  { path: '/m/app.js', contentType: 'text/javascript; charset=utf-8', body: SHELL_JS },
  { path: '/m/app.css', contentType: 'text/css; charset=utf-8', body: SHELL_CSS },
  { path: '/m/manifest.webmanifest', contentType: 'application/manifest+json; charset=utf-8', body: MANIFEST },
  { path: '/m/icon.svg', contentType: 'image/svg+xml', body: ICON_SVG },
];

/** 静态件命中结果（**没有**"读失败"分支：不读盘就没有读失败，只有"不在表里"）。 */
export type PwaAssetResult =
  | { ok: true; asset: PwaAsset }
  | { ok: false; status: 404; body: { error: 'not_found' } };

/**
 * 按路径取静态件——**精确匹配**（判据 2 的落点）。
 * 反证用例：`/m/../package.json`、`/m/%2e%2e/package.json`、`/m/app.js/../../x` 一律 404：
 *   表里没有这些键，而本函数**没有**"规范化后再查"这一步（规范化恰恰是穿越的入口）。
 */
export function resolvePwaAsset(pathname: string): PwaAssetResult {
  const key = String(pathname ?? '');
  const hit = PWA_ASSETS.find((a) => a.path === key);
  return hit ? { ok: true, asset: hit } : { ok: false, status: 404, body: { error: 'not_found' } };
}

/** 这个路径归不归手机壳管（是 `/m` 开头的**壳路径**，而不是任何 `/api/v1/*`）。 */
export function isPwaPath(pathname: string): boolean {
  const p = String(pathname ?? '');
  return p === '/m' || p.startsWith('/m/');
}

/**
 * 断网时该显示什么（判据 3）。
 *
 * 返回的是一句**如实**的话 + 空任务表：宁可不显示，也不把缓存里"上次看到的进行中"当成现在。
 */
export function offlineView(): { online: false; notice: string; tasks: [] } {
  return { online: false, notice: '离线：连不上桌面，任务状态暂不可知。', tasks: [] };
}

/** 界面自述（rr 断言"只五件事"用）：动作清单与标签，均从常量派生。 */
export function pwaActions(): Array<{ action: PwaAction; label: string }> {
  return PWA_ACTIONS.map((a) => ({ action: a, label: PWA_ACTION_LABEL[a] }));
}
