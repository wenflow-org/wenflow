/**
 * 声明式交互白板 fallback HTML/SVG 确定性渲染器（支持全部 4 种原语）。
 *
 * 用于：
 * - 旧端回放、导出快照与静态内容审计（auditVisualCanvasAgainstLeaks）；
 * - 100% 使用宿主 `--wf-*` 变量，零 eval / new Function / 外链 / 宿主逃逸。
 */
import type { InteractiveBoardV1 } from './interactive-board';
import { evaluateSafeMathExpr } from './interactive-board';

function escHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderInteractiveBoardHtml(board: InteractiveBoardV1): string {
  if (board.kind === 'param-explorer') {
    const initVars: Record<string, number> = {};
    for (const c of board.controls) initVars[c.id] = c.value;
    const cfgJson = JSON.stringify({
      controls: board.controls,
      outputs: board.outputs,
      chart: board.chart || null,
    }).replace(/</g, '\\u003c');

    const chartBlock = board.chart
      ? `<div class="wfi-chart"><svg id="wfi-svg" viewBox="0 0 460 190" style="width:100%;height:auto;display:block"></svg></div>`
      : '';

    const metricsHtml = board.outputs.map((o) => {
      const val = evaluateSafeMathExpr(o.expr, initVars);
      const formatted = val === null ? '--' : `${val.toFixed(o.precision ?? 1)}${o.unit ? ` ${escHtml(o.unit)}` : ''}`;
      return `<div class="wfi-metric"><div class="wfi-metric__label">${escHtml(o.label)}</div><div class="wfi-metric__val" data-wf-metric="${escHtml(o.label)}" id="wfi-out-${escHtml(o.id)}">${formatted}</div></div>`;
    }).join('');

    const controlsHtml = board.controls.map((c) => (
      `<label class="wfi-ctrl"><span class="wfi-ctrl__head"><span>${escHtml(c.label)}</span><span class="wfi-ctrl__val" id="wfi-val-${escHtml(c.id)}">${c.value}${c.unit ? escHtml(c.unit) : ''}</span></span><input type="range" data-wf-ctrl="${escHtml(c.id)}" min="${c.min}" max="${c.max}" step="${c.step}" value="${c.value}" aria-label="${escHtml(c.label)}" /></label>`
    )).join('');

    const script = `(function(){
var cfg=${cfgJson},state={};
cfg.controls.forEach(function(c){state[c.id]=c.value;});
function ev(expr,vars){
  var s=String(expr||''),p=0;
  function ws(){while(p<s.length&&/\\s/.test(s[p]))p++;}
  function pk(){ws();return s[p]||'';}
  function pe(){var l=pt();while(true){var c=pk();if(c==='+'){p++;l+=pt();}else if(c==='-'){p++;l-=pt();}else break;}return l;}
  function pt(){var l=pp();while(true){var c=pk();if(c==='*'){p++;l*=pp();}else if(c==='/'){p++;var d=pp();l=d===0?NaN:l/d;}else break;}return l;}
  function pp(){var b=pu();if(pk()==='^'){p++;b=Math.pow(b,pp());}return b;}
  function pu(){var c=pk();if(c==='+'){p++;return pu();}if(c==='-'){p++;return -pu();}return pr();}
  function pr(){
    ws();var c=s[p];
    if(c==='('){p++;var v=pe();if(pk()===')')p++;return v;}
    var nm=s.slice(p).match(/^(?:\\d+\\.\\d*|\\.\\d+|\\d+)/);
    if(nm){p+=nm[0].length;return Number(nm[0]);}
    var im=s.slice(p).match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
    if(im){
      var n=im[0];p+=n.length;
      if(pk()==='('){
        p++;var a=[];if(pk()!==')'){a.push(pe());while(pk()===','){p++;a.push(pe());}}if(pk()===')')p++;
        if(n==='min')return Math.min.apply(null,a);if(n==='max')return Math.max.apply(null,a);
        if(n==='abs')return Math.abs(a[0]);if(n==='sqrt')return Math.sqrt(a[0]);
        if(n==='round')return Math.round(a[0]);if(n==='pow')return Math.pow(a[0],a[1]);
        return NaN;
      }
      return vars[n];
    }
    return NaN;
  }
  try{var r=pe();return isFinite(r)?r:null;}catch(e){return null;}
}
function drawChart(){
  if(!cfg.chart)return;var svg=document.getElementById('wfi-svg');if(!svg)return;
  var xc=cfg.controls.filter(function(c){return c.id===cfg.chart.xControlId;})[0];
  var yo=cfg.outputs.filter(function(o){return o.id===cfg.chart.yOutputId;})[0];
  if(!xc||!yo)return;
  var pts=[],minY=Infinity,maxY=-Infinity,N=40;
  for(var i=0;i<=N;i++){
    var x=xc.min+(xc.max-xc.min)*(i/N),v={};for(var k in state)v[k]=state[k];v[xc.id]=x;
    var y=ev(yo.expr,v);if(y!==null){pts.push([x,y]);if(y<minY)minY=y;if(y>maxY)maxY=y;}
  }
  if(pts.length<2)return;if(maxY-minY<1e-6){minY-=1;maxY+=1;}
  var W=460,H=190,pl=48,pr=18,ptop=16,pb=30,pw=W-pl-pr,ph=H-ptop-pb;
  var sx=function(x){return pl+((x-xc.min)/(xc.max-xc.min))*pw;};
  var sy=function(y){return ptop+ph-((y-minY)/(maxY-minY))*ph;};
  var d=pts.map(function(p,i){return(i?'L ':'M ')+sx(p[0]).toFixed(1)+','+sy(p[1]).toFixed(1);}).join(' ');
  var cy=ev(yo.expr,state);
  var dot=cy===null?'':'<line x1="'+sx(state[xc.id]).toFixed(1)+'" y1="'+sy(cy).toFixed(1)+'" x2="'+sx(state[xc.id]).toFixed(1)+'" y2="'+(ptop+ph)+'" stroke="var(--wf-warm)" stroke-dasharray="3 3"/><circle cx="'+sx(state[xc.id]).toFixed(1)+'" cy="'+sy(cy).toFixed(1)+'" r="5.5" fill="var(--wf-warm)" stroke="var(--wf-bg)" stroke-width="2"/>';
  svg.innerHTML='<line x1="'+pl+'" y1="'+ptop+'" x2="'+pl+'" y2="'+(ptop+ph)+'" stroke="var(--wf-border)" stroke-width="1.2"/><line x1="'+pl+'" y1="'+(ptop+ph)+'" x2="'+(pl+pw)+'" y2="'+(ptop+ph)+'" stroke="var(--wf-border)" stroke-width="1.2"/>'+
    '<text x="'+(pl-6)+'" y="'+(ptop+10)+'" text-anchor="end" font-size="10" fill="var(--wf-muted)">'+maxY.toFixed(yo.precision||1)+'</text>'+
    '<text x="'+(pl-6)+'" y="'+(ptop+ph)+'" text-anchor="end" font-size="10" fill="var(--wf-muted)">'+minY.toFixed(yo.precision||1)+'</text>'+
    '<text x="'+(pl+pw/2)+'" y="'+(H-4)+'" text-anchor="middle" font-size="11" fill="var(--wf-muted)">'+(cfg.chart.xLabel||xc.label)+'</text>'+
    '<text x="'+pl+'" y="11" font-size="10.5" fill="var(--wf-muted)">'+(cfg.chart.yLabel||yo.label)+'</text>'+
    '<path d="'+d+'" fill="none" stroke="var(--wf-accent)" stroke-width="2.4" stroke-linecap="round"/>'+dot;
}
function update(){
  cfg.controls.forEach(function(c){var vel=document.getElementById('wfi-val-'+c.id);if(vel)vel.textContent=state[c.id]+(c.unit||'');});
  cfg.outputs.forEach(function(o){var el=document.getElementById('wfi-out-'+o.id),v=ev(o.expr,state);if(el)el.textContent=v===null?'--':(v.toFixed(o.precision===undefined?1:o.precision)+(o.unit?' '+o.unit:''));});
  drawChart();
}
var inputs=document.querySelectorAll('input[data-wf-ctrl]');
for(var i=0;i<inputs.length;i++){inputs[i].addEventListener('input',function(e){state[e.target.getAttribute('data-wf-ctrl')]=Number(e.target.value);update();});}
update();
})();`;

    return `<div class="wfi-board"><style>
.wfi-board{display:flex;flex-direction:column;gap:10px;color:var(--wf-ink);font-size:13px}
.wfi-chart{background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:10px;padding:8px}
.wfi-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:8px}
.wfi-metric{background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:9px;padding:7px 9px}
.wfi-metric__label{font-size:11px;color:var(--wf-muted)}
.wfi-metric__val{font-size:15px;font-weight:700;margin-top:2px;font-variant-numeric:tabular-nums}
.wfi-ctrls{display:flex;flex-direction:column;gap:8px;padding:9px 10px;background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:10px}
.wfi-ctrl{display:flex;flex-direction:column;gap:3px}
.wfi-ctrl__head{display:flex;justify-content:space-between;font-size:12px}
.wfi-ctrl__val{font-weight:600;color:var(--wf-accent)}
.wfi-ctrl input{width:100%}
</style>${chartBlock}<div class="wfi-metrics">${metricsHtml}</div><div class="wfi-ctrls">${controlsHtml}</div><script>${script}</script></div>`;
  }

  if (board.kind === 'case-switcher') {
    const tabsHtml = board.cases.map((c, idx) => (
      `<button type="button" class="wfc-tab${idx === 0 ? ' active' : ''}" data-wf-case="${escHtml(c.id)}" aria-pressed="${idx === 0 ? 'true' : 'false'}">${escHtml(c.label)}</button>`
    )).join('');
    const panelsHtml = board.cases.map((c, idx) => {
      const mHtml = c.metrics.map((m) => (
        `<div class="wfc-metric wfc-tone--${m.tone || 'neutral'}"><div class="wfc-metric__label">${escHtml(m.label)}</div><div class="wfc-metric__val" data-wf-metric="${escHtml(m.label)}">${escHtml(m.value)}</div></div>`
      )).join('');
      const nHtml = c.notes?.length ? `<ul class="wfc-notes">${c.notes.map((n) => `<li>${escHtml(n)}</li>`).join('')}</ul>` : '';
      return `<div class="wfc-panel" data-wf-panel="${escHtml(c.id)}"${idx === 0 ? '' : ' hidden'}><div class="wfc-metrics">${mHtml}</div>${nHtml}</div>`;
    }).join('');
    const script = `(function(){var tabs=document.querySelectorAll('[data-wf-case]'),panels=document.querySelectorAll('[data-wf-panel]');for(var i=0;i<tabs.length;i++){tabs[i].addEventListener('click',function(e){var id=e.currentTarget.getAttribute('data-wf-case');for(var j=0;j<tabs.length;j++){var on=tabs[j].getAttribute('data-wf-case')===id;tabs[j].classList.toggle('active',on);tabs[j].setAttribute('aria-pressed',on?'true':'false');}for(var k=0;k<panels.length;k++){panels[k].hidden=panels[k].getAttribute('data-wf-panel')!==id;}});}})();`;
    return `<div class="wfc-board"><style>
.wfc-board{display:flex;flex-direction:column;gap:10px;color:var(--wf-ink);font-size:13px}
.wfc-tabs{display:flex;flex-wrap:wrap;gap:6px}.wfc-tab{font-size:12px;padding:5px 11px;border-radius:8px}
.wfc-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.wfc-metric{background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:9px;padding:8px 10px}
.wfc-tone--accent{border-color:var(--wf-accent);background:var(--wf-accent-soft)}
.wfc-tone--warm{border-color:var(--wf-warm);background:var(--wf-warm-soft)}
.wfc-tone--ok{border-color:var(--wf-ok)}
.wfc-metric__label{font-size:11px;color:var(--wf-muted)}.wfc-metric__val{font-size:14px;font-weight:650;margin-top:2px}
.wfc-notes{margin:8px 0 0;padding-left:18px;font-size:12px;color:var(--wf-muted);line-height:1.5}
</style><div class="wfc-tabs">${tabsHtml}</div>${panelsHtml}<script>${script}</script></div>`;
  }

  if (board.kind === 'step-stepper') {
    const stepsHtml = board.steps.map((st, idx) => {
      const varsHtml = st.vars?.length
        ? `<div class="wfs-vars">${st.vars.map((v) => `<div class="wfs-var"><span>${escHtml(v.label)}</span><strong>${escHtml(v.value)}</strong></div>`).join('')}</div>`
        : '';
      return `<div class="wfs-card" data-wf-step="${idx}"${idx === 0 ? '' : ' hidden'}><div class="wfs-title">${idx + 1}. ${escHtml(st.label)}</div><div class="wfs-summary">${escHtml(st.summary)}</div>${varsHtml}</div>`;
    }).join('');
    const dotsHtml = board.steps.map((st, idx) => (
      `<button type="button" class="wfs-dot${idx === 0 ? ' active' : ''}" data-wf-step-btn="${idx}" aria-pressed="${idx === 0 ? 'true' : 'false'}">${idx + 1}</button>`
    )).join('');
    const script = `(function(){var idx=0,cards=document.querySelectorAll('[data-wf-step]'),dots=document.querySelectorAll('[data-wf-step-btn]');function show(n){idx=Math.max(0,Math.min(cards.length-1,n));for(var i=0;i<cards.length;i++)cards[i].hidden=i!==idx;for(var j=0;j<dots.length;j++){var on=j===idx;dots[j].classList.toggle('active',on);dots[j].setAttribute('aria-pressed',on?'true':'false');}}for(var k=0;k<dots.length;k++){dots[k].addEventListener('click',function(e){show(Number(e.currentTarget.getAttribute('data-wf-step-btn')));});}var pv=document.getElementById('wfs-prev'),nx=document.getElementById('wfs-next');if(pv)pv.addEventListener('click',function(){show(idx-1);});if(nx)nx.addEventListener('click',function(){show(idx+1);});})();`;
    return `<div class="wfs-board"><style>
.wfs-board{display:flex;flex-direction:column;gap:10px;color:var(--wf-ink);font-size:13px}
.wfs-nav{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.wfs-dot{padding:3px 9px;font-size:12px}
.wfs-card{background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:10px;padding:10px 12px}
.wfs-title{font-weight:650;margin-bottom:4px}.wfs-summary{color:var(--wf-muted);font-size:12.5px;line-height:1.5}
.wfs-vars{display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:6px;margin-top:8px}
.wfs-var{background:var(--wf-surface-2);border:1px solid var(--wf-border);border-radius:7px;padding:5px 8px;display:flex;justify-content:space-between;font-size:12px}
</style><div class="wfs-nav"><button type="button" id="wfs-prev">上一步</button>${dotsHtml}<button type="button" id="wfs-next">下一步</button></div>${stepsHtml}<script>${script}</script></div>`;
  }

  if (board.kind === 'criteria-matrix') {
    const critHtml = board.criteria.map((c) => `<span class="wfm-crit">${escHtml(c.label)}</span>`).join('');
    const samplesHtml = board.samples.map((s) => (
      `<div class="wfm-sample"><div class="wfm-sample__head">${escHtml(s.label)}</div><div class="wfm-sample__text">${escHtml(s.text)}</div></div>`
    )).join('');
    return `<div class="wfm-board"><style>
.wfm-board{display:flex;flex-direction:column;gap:8px;color:var(--wf-ink);font-size:13px}
.wfm-crits{display:flex;flex-wrap:wrap;gap:6px}
.wfm-crit{padding:3px 9px;border-radius:999px;background:var(--wf-accent-soft);border:1px solid var(--wf-accent);color:var(--wf-accent);font-size:12px;font-weight:600}
.wfm-sample{background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:9px;padding:8px 10px}
.wfm-sample__head{font-weight:650;font-size:12.5px;margin-bottom:3px}.wfm-sample__text{font-size:12.5px;line-height:1.5;color:var(--wf-ink)}
</style><div class="wfm-crits">${critHtml}</div>${samplesHtml}</div>`;
  }

  if (board.kind === 'text-anatomy') {
    const rolesHtml = board.roles.map((r) => `<span class="wfa-role wfa-tone--${r.tone || 'neutral'}">${escHtml(r.label)}</span>`).join('');
    const blocksHtml = board.blocks.map((b) => {
      const h = b.heading ? `<div class="wfa-head">${escHtml(b.heading)}</div>` : '';
      const segs = b.segments.map((sg) => `<span class="wfa-seg">${escHtml(sg.text)}</span>`).join('');
      return `<div class="wfa-block">${h}<div class="wfa-segs">${segs}</div></div>`;
    }).join('');
    return `<div class="wfa-board"><style>
.wfa-board{display:flex;flex-direction:column;gap:8px;color:var(--wf-ink);font-size:13px}
.wfa-roles{display:flex;flex-wrap:wrap;gap:6px}
.wfa-role{padding:3px 9px;border-radius:999px;background:var(--wf-surface-2);border:1px solid var(--wf-border);font-size:12px;font-weight:600}
.wfa-tone--accent{color:var(--wf-accent);border-color:var(--wf-accent);background:var(--wf-accent-soft)}
.wfa-tone--warm{color:var(--wf-warm);border-color:var(--wf-warm);background:var(--wf-warm-soft)}
.wfa-tone--ok{color:var(--wf-ok);border-color:var(--wf-ok)}
.wfa-block{background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:9px;padding:9px 11px}
.wfa-head{font-weight:650;font-size:12px;color:var(--wf-muted);margin-bottom:4px}.wfa-segs{line-height:1.7}
</style><div class="wfa-roles">${rolesHtml}</div>${blocksHtml}</div>`;
  }

  if (board.kind === 'viewpoint-clash') {
    const qHtml = board.question ? `<div class="wfv-q">${escHtml(board.question)}</div>` : '';
    const sidesHtml = board.sides.map((s) => {
      const reasons = s.reasons.map((r) => `<li>${escHtml(r)}</li>`).join('');
      return `<div class="wfv-side"><div class="wfv-label">${escHtml(s.label)}</div><div class="wfv-stance">${escHtml(s.stance)}</div><ul class="wfv-reasons">${reasons}</ul></div>`;
    }).join('');
    return `<div class="wfv-board"><style>
.wfv-board{display:flex;flex-direction:column;gap:8px;color:var(--wf-ink);font-size:13px}
.wfv-q{font-size:12.5px;font-weight:600;color:var(--wf-accent)}
.wfv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px}
.wfv-side{background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:9px;padding:9px 11px}
.wfv-label{font-weight:650;font-size:12.5px;margin-bottom:4px}.wfv-stance{font-size:12.5px;line-height:1.5}
.wfv-reasons{margin:6px 0 0;padding-left:16px;font-size:12px;color:var(--wf-muted);line-height:1.5}
</style>${qHtml}<div class="wfv-grid">${sidesHtml}</div></div>`;
  }

  // hypothesis-toggle
  const togglesHtml = board.toggles.map((t) => (
    `<label class="wfh-toggle"><input type="checkbox" data-wf-toggle="${escHtml(t.id)}"${t.defaultOn ? ' checked' : ''} /><span>${escHtml(t.label)}</span></label>`
  )).join('');
  const cfgJson = JSON.stringify({ toggles: board.toggles, outcomes: board.outcomes }).replace(/</g, '\\u003c');
  const firstMetrics = board.outcomes[0]?.metrics.map((m) => `<div class="wfh-metric"><div class="wfh-metric__label">${escHtml(m.label)}</div><div class="wfh-metric__val" data-wf-metric="${escHtml(m.label)}">${escHtml(m.value)}</div></div>`).join('') || '';
  const script = `(function(){var cfg=${cfgJson},box=document.getElementById('wfh-out'),obs=document.getElementById('wfh-obs');function render(){var st={};var inputs=document.querySelectorAll('[data-wf-toggle]');for(var i=0;i<inputs.length;i++)st[inputs[i].getAttribute('data-wf-toggle')]=inputs[i].checked;var match=cfg.outcomes.filter(function(o){return Object.keys(o.when).every(function(k){return !!st[k]===!!o.when[k];});})[0]||cfg.outcomes[0];if(box&&match){box.innerHTML=match.metrics.map(function(m){return '<div class="wfh-metric"><div class="wfh-metric__label">'+m.label+'</div><div class="wfh-metric__val" data-wf-metric="'+m.label+'">'+m.value+'</div></div>';}).join('');}if(obs&&match){obs.textContent=match.observation||'';obs.hidden=!match.observation;}}var els=document.querySelectorAll('[data-wf-toggle]');for(var j=0;j<els.length;j++)els[j].addEventListener('change',render);render();})();`;
  return `<div class="wfh-board"><style>
.wfh-board{display:flex;flex-direction:column;gap:10px;color:var(--wf-ink);font-size:13px}
.wfh-toggles{display:flex;flex-wrap:wrap;gap:8px;padding:8px 10px;background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:10px}
.wfh-toggle{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;cursor:pointer}
.wfh-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.wfh-metric{background:var(--wf-surface);border:1px solid var(--wf-border);border-radius:9px;padding:8px 10px}
.wfh-metric__label{font-size:11px;color:var(--wf-muted)}.wfh-metric__val{font-size:14px;font-weight:650;margin-top:2px}
.wfh-obs{font-size:12px;color:var(--wf-muted);background:var(--wf-surface-2);border-radius:8px;padding:7px 10px}
</style><div class="wfh-toggles">${togglesHtml}</div><div class="wfh-metrics" id="wfh-out">${firstMetrics}</div><div class="wfh-obs" id="wfh-obs" hidden></div><script>${script}</script></div>`;
}
