'use strict';
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=(key,size=17)=>`<svg class="icon" width="${size}" height="${size}" aria-hidden="true"><use href="/icons.svg#${key}"/></svg>`;
const btn=(a,i,t='',cls='',tip=t)=>`<button type="button" data-act="${a}" title="${esc(tip)}" aria-label="${esc(tip)}" class="${cls}">${i?icon(i):''}${t?`<span>${t}</span>`:''}</button>`;
const kinds={
  raw:['原始数据','database'],script:['处理脚本','file-code-2'],data:['中间数据','table-2'],
  result:['研究结果','chart-no-axes-combined'],paper:['论文正文','file-text'],
  claim:['研究结论','lightbulb'],config:['参数配置','settings-2'],run:['运行记录','square-terminal']
};
const types={input:'数据输入',output:'数据输出',version:'版本演化',replace:'替代关系',cite:'论文引用',obsolete:'已废弃'};
const colors={input:'#3384e5',output:'#11a183',version:'#8594aa',replace:'#dc8c2b',cite:'#9068d9',obsolete:'#adbac8'};
const states={active:'已采用',trial:'试验中',retired:'已废弃'};
const tabs={map:['血缘图','waypoints'],modules:['项目模块','box'],nodes:['文件与节点','files'],stacks:['文件堆叠','layers'],runs:['运行记录','history'],review:['待核实','circle-help']};
const chip=k=>`<span class="chip ${k}">${icon(kinds[k][1],20)}</span>`;
const size=v=>v==null?'':v<1024?v+' B':v<1048576?(v/1024).toFixed(1)+' KB':v<1073741824?(v/1048576).toFixed(1)+' MB':(v/1073741824).toFixed(2)+' GB';
const time=t=>t?t.slice(0,19).replace('T',' '):'—';
const runState=r=>r.code==null?'未完成':r.code===0?'成功':'失败';
const issue=n=>n.path&&n.size==null?'缺失':n.changed?'已变更':n.stale?'需核查':'';
const label=id=>esc(items.get(id)?.name||id);
const options=(o,key)=>Object.entries(o).map(([v,t])=>`<option value="${esc(v)}" ${v===key?'selected':''}>${esc(t)}</option>`).join('');
let db,items,selected,tab='map',sub='note',trace='',expanded=false,filter='',query='',timer;
let connected,hideLoose=false,baseRanks;
let deviceFilter='',relations,hoverId=null,hoverLink=null,nodeEls=[],edgeEls=[],lastSize='';
const filePath=n=>n.remote_path||n.path;
const devices=()=>[...new Set(db.nodes.map(n=>n.device).filter(Boolean))].sort();
const deviceList=()=>`<datalist id="devices">${[...new Set([db.host,...devices()])].map(d=>`<option value="${esc(d)}">`).join('')}</datalist>`;
const scopeLabel=()=>!db.settings.depth?'悬停关闭':db.settings.mode==='family'?db.settings.depth+' 代血亲':db.settings.depth+' 跳关联';
let scale=1,dx=0,dy=0,graph,visible,links,drafts=new Map(),revision=0;
const canvas=$('#canvas'),world=$('#world'),aside=$('aside'),dialog=$('dialog');
function toast(msg) {
  $('#toast').textContent=msg;
  $('#toast').hidden=false;
  clearTimeout(timer);
  timer=setTimeout(()=>$('#toast').hidden=true,4100);
}

function modal(title,html,action='',ok='保存',large=false) {
  dialog.className=large?'large':'';
  $('dialog form').oninput=null;
  $('dialog form').innerHTML=`<div class="asideHead"><h3>${title}</h3><div class="spacer"></div>${btn('cancel','x','','plain','关闭')}</div>
    <div class="formBody">${html}<p id="error"></p></div>
    ${action?`<div class="formButtons">${btn('cancel','','取消')}<button class="primary">${ok}</button></div>`:''}`;
  if(!dialog.open) dialog.showModal();
  $('dialog form').onsubmit=async e=>{
    e.preventDefault();
    const data=Object.fromEntries(new FormData(e.target));
    try {
      if(action==='diff'){
        const diff=await api('diff',data);
        $('#diff').innerHTML=diff?diff.split('\n').map(l=>`<div class="${l.startsWith('+')?'added':l.startsWith('-')?'deleted':''}">${esc(l)||' '}</div>`).join(''):'两份脚本内容一致';
        return;
      }
      if(action==='view'){
        db.settings=await api('view',data);
        dialog.close();render(true);
        return;
      }
      if(action==='filters'){
        deviceFilter=data.deviceFilter;filter=data.filter;
        dialog.close();render(false);
        return;
      }
      if(action==='assign'){
        const ids=matchingFiles().map(n=>n.id);
        const result=await api('assign',{device:data.device,overwrite:!!data.overwrite,ids});
        dialog.close();await load(false);toast('已标注 '+result.changes+' 个文件');
        return;
      }
      if(data.location==='remote'){
        data.remote_path=data.path;delete data.path;
        if(!data.remote_path.trim()) throw Error('请填写远端文件路径');
      }
      delete data.location;
      if(action==='edit') data.id=selected;
      const id=await api(action==='edit'?'node':action,data);
      if(action==='remove') drafts.delete(data.id);
      if(['remove','review'].includes(action)) selected=null;
      else {selected=id;tab='map';sub='note';filter=query=deviceFilter='';}
      trace='';traceRoot=null;dialog.close();await load();
      if(items.get(id)?.kind) locate(id);
    }catch(error){$('#error').textContent=error.message;}
  };
}
function nodeDialog(n) {
  const optionsMap=Object.fromEntries(Object.entries(kinds).slice(0,-1).map(([k,[v]])=>[k,v]));
  modal(n?'编辑节点':'新增节点',`
    ${n?'':`<label>文件位置<select name="location"><option value="local">项目内文件或概念节点</option><option value="remote">其他设备上的文件（仅登记路径）</option></select></label>`}
    <label><span id="pathLabel">${n?.remote_path?'远端路径':'项目相对路径'}</span><input name="path" placeholder="如 data/企业清单.csv，概念节点留空" value="${esc(n?filePath(n):'')}" ${n?'disabled':''}></label>
    ${!n||filePath(n)?`<label>所在设备<input name="device" list="devices" maxlength="80" value="${esc(n?n.device:db.host)}" placeholder="如 Surface 或 desktop">${deviceList()}</label>`:''}
    <label>显示名称<input name="name" placeholder="默认使用文件名" value="${esc(n?.name)}"></label>
    <label>节点类型<select name="kind">${options(n?optionsMap:{'':'根据路径判断',...optionsMap},n?.kind)}</select></label>
    <label>使用状态<select name="status">${options(states,n?.status)}</select></label>
    ${n?btn('remove','trash-2','移除节点','danger'):btn('connect','link-2','改为添加关系','plain')}`,n?'edit':'node');
  if(!n) $('[name=location]').onchange=e=>{
    const remote=e.target.value==='remote';
    $('#pathLabel').textContent=remote?'远端文件路径 · 不会连接设备':'项目相对路径';
    $('[name=path]').placeholder=remote?'如 D:/data/raw.csv 或 /work/raw.csv':'如 data/企业清单.csv，概念节点留空';
    $('[name=device]').value=remote?'':db.host;
  };
}
function viewDialog(){
  const {mode,depth,columns}=db.settings;
  const range=(n,key)=>Array.from({length:n},(_,i)=>`<option value="${i+1}" ${key===i+1?'selected':''}>${i+1}</option>`).join('');
  modal('图谱设置',`<label>文件视图每行最多显示<select name="columns"><option value="0">自动适应画布</option>${range(16,columns)}</select></label>
    <label>悬停高亮范围<select name="mode">${options({family:'按血亲代数',hops:'按连线跳数'},mode)}</select></label>
    <label>关联深度<select name="depth"><option value="0">关闭</option>${range(12,depth)}</select></label>
    <p>血亲模式从自身算第 1 代。选 3 代时，沿箭头回溯最多两层，再从自身和这些上游节点分别向下最多两层，包含共享祖辈的旁支。</p>
    <p>跳数模式不分箭头方向，每经过一条线计 1 跳。设置保存在当前项目。</p>`,'view','应用');
}
const matchingFiles=()=>db.nodes.filter(n=>filePath(n)&&match(n)&&matchesFilter(n));
function deviceDialog(){
  const files=matchingFiles();
  if(!files.length) return toast('筛选结果中没有文件');
  modal('批量标注所在设备',`<p>当前筛选有 <strong>${files.length}</strong> 个文件，其中 <strong>${files.filter(n=>!n.device).length}</strong> 个未标注。可先按目录搜索，再批量填写。</p>
    <label>所在设备<input required name="device" list="devices" maxlength="80" placeholder="如 Surface 或 desktop">${deviceList()}</label>
    <label class="replaceDevice"><input type="checkbox" name="overwrite">同时覆盖已标注设备</label>
    <p>只修改设备标签，不读取或移动文件，也不会触发扫描。</p>`,'assign','批量标注');
}
function linkDialog() {
  if(db.nodes.length<2){
    return modal('添加关系',`<p>需要至少两个节点才能建立关系。</p>${btn('new','plus','登记节点','primary wide')}`);
  }
  const origin=items.get(selected)?.kind?items.get(selected):null;
  const field=(key,text)=>`<div class="endpoint">
    <label for="${key}Choice">${text}</label>
    ${db.nodes.length>40?`<input type="search" id="${key}Query" aria-label="查找${text}" placeholder="按文件名、路径、设备或节点 ID 查找">`:''}
    <select id="${key}Choice" name="${key}" required></select><small></small></div>`;
  modal('添加关系',field('src','起点')+`<div class="linkType"><label>关系方向<select name="type">${options(types,origin?.kind==='script'?'output':'input')}</select></label>
    ${btn('swapEnds','chevrons-up-down','交换起终点','plain')}</div>`+field('dst','终点')+
    '<p>数据输入从文件指向脚本，输出从脚本指向结果。版本演化和替代关系从旧版指向新版。</p>','edge');
  function endpoint(key,initial){
    const input=$('#'+key+'Query'),select=$('#'+key+'Choice'),hint=select.nextElementSibling;
    function choices(preferred){
      const q=input?.value.trim().toLowerCase().replaceAll('\\','/')||'';
      const matches=q?db.nodes.filter(n=>fileMatches(n,q)):db.nodes;
      const chosen=preferred&&matches.find(n=>n.id===preferred)|| (matches.length===1?matches[0]:null);
      const shown=matches.slice(0,60);
      if(chosen&&!shown.includes(chosen))shown.unshift(chosen);
      select.innerHTML=`<option value="">${!matches.length?'没有匹配的节点':matches.length>shown.length?
        matches.length.toLocaleString()+' 项匹配，显示前 60 项，可继续搜索':'请选择节点'}</option>`+shown.map(n=>
        `<option value="${n.id}" ${n===chosen?'selected':''}>${esc([n.name,n.device,filePath(n)||kinds[n.kind][0]].filter(Boolean).join(' · '))}</option>`).join('');
      select.onchange=()=>{
        const n=items.get(select.value);
        hint.textContent=n?[n.device,filePath(n),n.id].filter(Boolean).join(' · '):'';
      };
      select.onchange();
    }
    if(input)input.oninput=()=>choices(select.value);
    choices(initial);
    return {select,reset:id=>{if(input)input.value='';choices(id);}};
  }
  const from=endpoint('src',origin?.id),to=endpoint('dst');
  $('[data-act=swapEnds]').onclick=()=>{
    const src=from.select.value;from.reset(to.select.value);to.reset(src);
  };
  (origin?$('#dstQuery'):$('#srcQuery'))?.focus();
}
function compare() {
  const vs=db.versions, e=db.edges.find(e=>e.type==='version'&&e.dst===selected);
  const current=vs.find(v=>v.node===selected&&v.digest===items.get(selected).digest)||vs.find(v=>v.node===selected);
  const prev=vs.find(v=>v.node===selected&&v!==current)||vs.find(v=>v.node===e?.src)||vs.find(v=>v!==current);
  const opt=item=>vs.map(v=>`<option value="${v.digest}" ${v===item?'selected':''}>${label(v.node)} · ${time(v.time)} · ${v.digest.slice(0,8)}</option>`).join('');
  modal('比较脚本版本',`<label>基准快照<select name="first">${opt(prev)}</select></label>
    <label>比较快照<select name="second">${opt(current)}</select></label><pre id="diff"></pre>`,'diff','比较',true);
  $('dialog form').requestSubmit();
}
function select(id,jump=false,point=null,section='note') {
  if(getModule(id))return changeModule(id,moduleLevels.get(id)||1);
  if(tab==='map'&&!jump&&projection?.cards.get(id)?.isModule)return changeModule(id,1);
  if(tab==='map'&&!jump&&projection?.cards.get(id)?.group){
    const card=projection.cards.get(id);
    return openFan(card.group,nodeEls.find(el=>el.dataset.id===id),card);
  }
  const fit=tab!=='map'||jump;
  if(jump&&inModules()&&items.get(id)?.kind){
    return changeModule(moduleOwner(id),2,id);
  }
  selected=projection?.cards.get(id)?.group?.id||id;sub=section;
  if(jump) {
    useModules=false;
    flowMode=false;
    tab='map';query=filter=deviceFilter=trace='';traceRoot=null;
    if(items.get(id)?.details) expanded=true;
  }
  if(tab==='map'&&!fit&&graph){
    aside.hidden=false;inspect();positionDetail(true,null,point);markLayer();
    return;
  }
  render(fit);
}
async function act(a) {
  const [cmd,arg]=a.split(':');
  const item=items.get(selected);
  if(fanState){closeFan();if(cmd==='autoStack'||cmd==='close')return;}
  if(cmd==='newModule')return moduleEditor();
  if(cmd==='editModule')return moduleEditor(getModule(arg));
  if(cmd==='moveModule')return moveDialog();
  if(cmd==='removeModule')return removeModule(getModule(arg));
  if(cmd==='moduleView')return wantModuleView();
  if(cmd==='revealModule')return changeModule(arg,moduleLevels.get(arg)||1);
  if(cmd==='stepModule')return changeModule(arg,moduleLevels.get(arg)===1?2:1);
  if(cmd==='foldModule')return changeModule(arg,0);
  if(cmd==='pickMode'){pickMode=!pickMode;markPicked();return;}
  if(cmd==='clearPick')return clearPicking();
  if(cmd==='selectMatches')return pickMatchingRows();
  if(cmd==='farEdges')return showAllRelations(arg);
  if(cmd==='resetPositions')return resetPositions();
  if(cmd==='preview')return update('preview');
  if(cmd==='applyScan'){dialog.close();return update('scan');}
  if(cmd==='scanReport'&&lastReport)return showScanReport(lastReport);
  if(cmd==='largeDemo') {
    if(drafts.size)return toast('请先保存或取消笔记草稿');
    dialog.close();return update('largeDemo');
  }
  if(cmd==='overview')return switchLevel(true);
  if(cmd==='chain')return focusFile(arg||selected);
  if(cmd==='branch')return showBranch(projection.cards.get(selected));
  if(cmd==='fit'){
    if(inModules())return wantModuleView();
    if(room)act('close');
    if(!flowMode&&graph?.wrap)return switchLevel(true);
    return fitView();
  }
  if(cmd==='read')return flowMode||inModules()?switchLevel(false):readingView();
  if((cmd==='unlink'&&drafts.has(selected))||(cmd==='no'&&drafts.has(arg))){
    return toast('请先保存或取消这条关系的笔记草稿');
  }
  if(cmd==='rules') return ruleDialog();
  if(['customStack','breakStack','toggleStack','autoStack','findStack'].includes(cmd)){
    return stackAction(cmd,arg);
  }
  if(cmd==='tab'){
    clearPicking();
    if(arg==='map'&&tab!=='map')resetLevel();
    if(trace)flowMode=returnFlow;
    traceRoot=null;
    tab=arg;trace=filter=query=deviceFilter='';selected=null;render(true);
  } else if(cmd==='rail'){
    document.body.classList.toggle('collapsed');
    updateRailToggle();
  } else if(cmd==='jumpLayer'){
    goToLayer(Number(arg));
  } else if(cmd==='filters'){
    modal('筛选图中节点',filterControls()+`<p>符合条件的节点会高亮。搜索框可继续按文件名、年份或路径查找。</p>${btn('clearFilters','x','清除筛选','plain')}`,'filters','应用筛选');
  } else if(cmd==='clearFilters'){
    deviceFilter=filter='';dialog.close();render(false);
  } else if(cmd==='tips'){
    modal('浏览血缘图',`<h4>查找文件</h4><p>按 / 搜索文件名、年份或路径，回车定位。左侧层级导航可跳到各处理阶段。</p>
      <h4>模块与多选</h4><p>用 Ctrl 点选，Shift 连选，或按住任一键拖动空白处框选。点击「新建模块」后，可自动加入选中脚本的直接输入输出。单击模块查看分层，继续放大查看原文件。缩小可逐级收回。模块成员随项目保存。</p>
      <h4>临时排布</h4><p>拖动卡片调整位置。选中多个节点后可一起移动。点底部「重置位置」恢复自动布局。点卡片、连线会在原地打开详情，点空白处收回。</p>
      <h4>总览与文件</h4><p>大图先显示分支。卡片数字是组内项目数，连线数字是原始关系数。点击一组查看来源、去向和文件清单，再选具体文件追踪路径。</p>
      <h4>年度堆叠</h4><p>点叠起的卡片，悬停抽出某一年，点击查看详情。支持滚轮、方向键、回车、Esc。点空白、右上角关闭或「收起堆叠」返回。命名有差异时，在「文件堆叠」中预览前后缀规则，或自行挑选文件。</p>
      <h4>移动和缩放</h4><p>拖动画布平移，长图可上下滚动。Ctrl + 滚轮缩放。在总览放大某一组可进入该分支。底部可切换总览和文件。</p>
      <h4>追溯</h4><p>悬停突出关联文件，点击文件追溯上游或下游。选择合并连线可查阅每条原始关系。</p>`);
  } else if(cmd==='close'||cmd==='reset'){
    if(cmd==='close'&&tab==='map'){
      selected=null;aside.hidden=true;revision++;
      if(room)clearRoom();else highlight();
      aside.replaceChildren();
      return;
    }
    const fit=!!trace||cmd==='close';
    const anchor=selected;
    if(cmd==='close') selected=null;
    if(cmd==='reset'){
      if(trace){flowMode=returnFlow;selected=null;}
      trace='';traceRoot=null;
    }
    render(fit);
    if(tab==='map'&&graph.wrap&&anchor&&!flowMode) locate(anchor);
  } else if(cmd==='loose'){hideLoose=!hideLoose;selected=null;resetLevel();render(true);}
  else if(cmd==='sub'){sub=arg;inspect();showDetailSection();}
  else if(cmd==='jump'||cmd==='focusRun') select(arg||selected,true);
  else if(cmd==='settings') viewDialog();
  else if(cmd==='devices') deviceDialog();
  else if(cmd==='in'||cmd==='out') zoom(cmd==='in'?1.15:1/1.15);
  else if(['up','down','related'].includes(cmd)){
    if(!trace)returnFlow=flowMode;
    flowMode=null;
    tab='map';filter=query=deviceFilter='';trace=cmd;traceRoot=selected;selected=null;render(true);locate(traceRoot);
  } else if(cmd==='add') modal('新增',btn('new','file-plus-2','登记文件或概念节点','wide')+btn('connect','link-2','连接已有节点','wide'));
  else if(cmd==='new'||cmd==='edit') nodeDialog(cmd==='edit'?item:null);
  else if(cmd==='connect') linkDialog();
  else if(cmd==='cancel') dialog.close();
  else if(cmd==='remove'||cmd==='unlink') {
    const node=cmd==='remove';
    modal(node?'移除节点':'移除关系',`<p>${node?'从图中移除该节点、快照索引及其关系。原始文件不受影响，再次扫描可重新发现文件。':'从图中移除该关系，后续扫描会忽略相同推断。'}</p>
      <input type="hidden" name="id" value="${selected}"><input type="hidden" name="state" value="dismissed">`,node?'remove':'review','确定移除');
  } else if(cmd==='clear') {await api('clear',{id:selected});await load(false);}
  else if(cmd==='yes'||cmd==='no') {
    await api('review',{id:arg,state:cmd==='yes'?'confirmed':'dismissed'});
    if(selected===arg&&(cmd==='no'||tab==='review')) selected=null;
    await load(false);
  } else if(cmd==='discard'||cmd==='save'){
    const id=selected;
    if(cmd==='save'){await api('note',{id,...drafts.get(id)});toast('Markdown 已保存');}
    drafts.delete(id);inspect();
  } else if(cmd==='copy'){
    await navigator.clipboard.writeText(item.remote_path||db.root+'/'+item.path); toast('已复制文件路径');
  } else if(cmd==='scan'||cmd==='open') {
    if(drafts.size&&cmd==='open'){
      const id=drafts.keys().next().value;
      if(items.has(id)){
        select(id,true);
        return toast('已定位到未保存的笔记，请先保存或取消草稿');
      }
      const draft=drafts.get(id);
      modal('找回未保存的笔记',`<p>原记录已不在图中。请先复制保存草稿。</p><textarea readonly>${esc(draft.body)}</textarea>`,'forget','丢弃这份草稿');
      $('dialog form').onsubmit=e=>{e.preventDefault();drafts.delete(id);dialog.close();};
      return;
    }
    if(cmd==='open') {
      modal('打开论文项目',`<p>选择论文项目根目录。已有 <code>.lineage/graph.sqlite3</code> 时直接加载原记录，不自动重扫。新项目会扫描文件并建立本地关系库。</p>
        <p>首次扫描大型项目可能需要一些时间。扫描不会执行论文脚本。</p>${btn('pick','folder-open','选择文件夹','primary wide')}
        <h4>体验大型项目</h4><p>首次使用将在工具目录下创建 1,676 个虚构示例文件，扫描后分为八个模块。再次打开会保留你的修改。</p>
        ${btn('largeDemo','box','打开大型示例','blue wide')}`);
    } else await update('scan');
  } else if(cmd==='pick') {dialog.close();await update('open');}
  else if(cmd==='compare') compare();
  else if(cmd==='log') modal('运行日志 · 末尾 64 KiB',`<pre>${esc(await api('log',{id:selected}))||'没有控制台输出'}</pre><code>.lineage/logs/${selected}.log</code>`,'','',true);
  else if(cmd==='help') modal('记录新运行',`<p>在终端用 research.py 启动你的脚本，按实际文件路径填写输入和输出。支持重复添加 -i 与 -o。</p><pre>python research.py -p "项目目录" run scripts/model.py -i data/x.csv -o results/y.csv --seed 42 --note "稳健性检验"</pre><p>运行后刷新页面。命令、参数、文件摘要、退出码和日志会保存在项目内。</p>`);
  else if(cmd==='export'){
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(db,null,2)],{type:'application/json'}));
    a.download='lineage.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
}
const changeNames={added:'新增文件',modified:'内容变化',missing:'文件缺失',restored:'恢复可用',
  planned:'尚未生成的输出',affected:'新增下游待核查',pending_added:'新增待核实关系',pending_retired:'不再推断的关系'};
let lastReport=null;
function showScanReport(report){
  const preview=report.dry_run;
  const rows=Object.entries(report.changes).filter(([,entry])=>entry.count);
  const entryText=item=>Array.isArray(item)?esc(item[0])+' → '+esc(item[2])+' · '+types[item[1]]:esc(item);
  const list=rows.map(([key,entry],i)=>`<details class="changeList" ${i?'':'open'}>
    <summary>${changeNames[key]} <b>${entry.count.toLocaleString()}</b></summary>
    <ol>${entry.items.map(item=>`<li>${entryText(item)}</li>`).join('')}</ol>
    ${entry.count>entry.items.length?`<small>列出前 ${entry.items.length} 项</small>`:''}</details>`).join('');
  modal(preview?'扫描预览':'本次扫描结果',`<p>检查了 ${report.files.toLocaleString()} 个文件。${preview?
    '本次预览没有写入项目。点击更新后会重新读取磁盘上的最新文件。':'已更新本地记录。'}</p>
    ${report.warnings.length?`<details class="changeList scanWarnings" open><summary>扫描提示 <b>${report.warnings.length}</b></summary><pre>${esc(report.warnings.join('\n'))}</pre></details>`:''}
    ${list||`<p class="noChanges">${icon('circle-check')} 暂未发现文件或待核实关系的增减与内容变动</p>`}
    <p>已确认的关系、手动分组和笔记会保留。新路径进入未分组。</p>
    ${preview?btn('applyScan','refresh-cw','扫描更新','primary wide'):btn('cancel','check','完成','blue wide')}`);
}
function watchProgress(ticket,cmd){
  const phases={enumerate:'列出文件',generate:'生成示例文件',read:'核对文件',infer:'分析文件引用',validate:'核对关联和下游影响',finish:'整理结果'};
  const prefix=cmd==='preview'?'仅预览 · ':'';
  let done=false;
  const check=async()=>{
    try{
      const data=await api('progress',{_ticket:ticket});
      if(done)return;
      if(phases[data.phase]){
        const message=$('#toast');
        message.textContent=prefix+phases[data.phase];
        if(data.total){
          message.append(' · '+data.count.toLocaleString()+' / '+data.total.toLocaleString());
          const bar=document.createElement('progress');
          bar.max=data.total;bar.value=data.count;
          message.append(bar);
        }else message.append('…');
        message.hidden=false;
      }
    }catch{/* A missed progress update cannot change the scan result. */}
    if(!done)checkTimer=setTimeout(check,620);
  };
  let checkTimer=setTimeout(check,550);
  return ()=>{done=true;clearTimeout(checkTimer);};
}
async function update(cmd) {
  if($('#actions').inert)return;
  $('#actions').inert=true;
  toast(cmd==='preview'?'正在预览磁盘变化…':cmd==='scan'?'正在扫描项目…':cmd==='largeDemo'?'正在打开大型示例，首次创建和扫描 1,676 个文件可能需要几十秒…':'请选择项目目录…');
  clearTimeout(timer);document.body.classList.add('busyDemo');
  const ticket=crypto.randomUUID();
  const stop=watchProgress(ticket,cmd);
  try{
    const result=await api(cmd,{_ticket:ticket});
    stop();
    if(cmd==='preview'){
      $('#toast').hidden=true;showScanReport(result);return;
    }
    if(result) {
      await load();
      toast(result.reused?'已加载原有项目记录，未重新扫描':'已扫描 '+result.files+' 个文件');
      if(result.changes){
        lastReport=result;
        if(result.warnings.length)showScanReport(result);
        else{
          const brief=Object.entries(result.changes).filter(([,v])=>v.count).slice(0,3)
            .map(([k,v])=>changeNames[k]+' '+v.count).join(' · ');
          $('#toast').append(' · '+(brief||'没有新变化'));
          $('#toast').insertAdjacentHTML('beforeend',btn('scanReport','list-tree','查看明细','plain'));
          clearTimeout(timer);timer=setTimeout(()=>$('#toast').hidden=true,9000);
        }
      }else if(result.warnings?.length) modal('部分文件未能解析',`<pre>${esc(result.warnings.join('\n'))}</pre>`);
    } else $('#toast').hidden=true;
  }finally{stop();$('#actions').inert=false;document.body.classList.remove('busyDemo');}
}
document.addEventListener('click',e=>{
  if(performance.now()<skipClickUntil&&canvas.contains(e.target))return;
  if(e.target.id!=='query') $('#matches').hidden=true;
  const target=e.target.closest('[data-act],[data-id]');
  const picking=(e.ctrlKey||e.metaKey||e.shiftKey||pickMode)&&target?.matches('#world button.node,#list .row[data-id]')&&['map','nodes'].includes(tab);
  if(fanState&&!e.target.closest('#fan')){
    closeFan();
    if(!target||target.dataset.act==='autoStack'||target.dataset.act==='close')return;
  }
  if(picking){
    pickNode(target.dataset.id,e);return;
  }
  if(target?.dataset.act) act(target.dataset.act);
  else if(target?.dataset.id) {
    let point=null;
    if(tab==='map'&&target.matches('[data-link],.bundleLabel')&&!room){
      const rect=canvas.getBoundingClientRect();
      point={x:(e.clientX-rect.x-dx)/scale,y:(e.clientY-rect.y-dy)/scale};
    }
    select(target.dataset.id,false,point);
  }
  else if(canvas.contains(e.target)&&!e.target.closest('aside,#fan,#overview,.moduleBar,#empty')){
    if(room)act('close');
    if(!pickMode&&!e.ctrlKey&&!e.shiftKey&&!e.metaKey)clearPicking();
  }
});
document.addEventListener('input',e=>{
  if(e.target.id==='query') {
    query=e.target.value;
    if(tab==='map') {highlight();showMatches();} else list();
  }
});
document.addEventListener('change',e=>{
  if(dialog.open) return;
  if(e.target.id==='filter'){
    filter=e.target.value;if(tab==='map') highlight();else list();
  }
  if(e.target.id==='expand'){
    expanded=e.target.checked;
    if(projection.cards.get(selected)?.aggregate) selected=null;
    if(!expanded&&items.get(selected)?.details) {selected=items.get(selected).script;sub='runs';}
    if(projection.bundles.has(selected)) selected=null;
    render(true);
  }
  if(e.target.id==='deviceFilter'){
    deviceFilter=e.target.value;if(tab==='map') highlight();else list();
  }
  if(e.target.id==='jumpLayer'&&e.target.value!==''){
    if(inModules())changeModule(e.target.value,1);
    else goToLayer(Number(e.target.value));
    e.target.value='';
  }
});
document.addEventListener('keydown',e=>{
  if(dialog.open) return;
  if(fanState){fanState.keys(e);return;}
  if(e.key==='Escape'&&e.target.id==='query'){
    e.preventDefault();query=e.target.value='';$('#matches').hidden=true;
    if(tab==='map')highlight();else list();
    e.target.blur();return;
  }
  if(e.target.id==='query'&&tab==='map'&&!e.isComposing&&['ArrowUp','ArrowDown','Enter'].includes(e.key)) {
    if(!query.trim()) return;
    e.preventDefault();
    if($('#matches').hidden) showMatches();
    const choices=[...document.querySelectorAll('#matches button')];
    const i=choices.indexOf($('#matches .current'));
    if(e.key==='Enter') {
      if(choices.length) choices[Math.max(i,0)].click(); else toast('没有匹配节点');
    } else if(choices.length) {
      const step=e.key==='ArrowDown'?1:-1;
      const next=choices[(Math.max(0,i)+step+choices.length)%choices.length];
      choices[i]?.classList.remove('current');
      next.classList.add('current');next.scrollIntoView({block:'nearest'});
    }
    return;
  }
  if(e.key==='Escape'&&room&&e.target.matches('aside input[type=search]')&&!e.target.value){act('close');return;}
  if(['TEXTAREA','SELECT','INPUT'].includes(e.target.tagName)) return;
  if(e.key==='Escape'&&(picked.size||pickMode)){clearPicking();return;}
  if(e.key==='/'){e.preventDefault();$('#query').focus();}
  if(tab==='map'&&e.key==='0'&&!e.ctrlKey&&!e.metaKey) act('fit');
  if(e.key==='Escape') act(selected?'close':'reset');
});

async function api(action,args={}) {
  const previous=action==='module'?db.modules:action==='stack'?db.stacks:undefined;
  const res=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Lineage':$('meta[name=token]').content},
    body:JSON.stringify({previous,...args,_root:db?.root})});
  if(!res.ok) throw new Error((await res.json()).error);
  return res.json();
}
window.addEventListener('unhandledrejection',e=>toast(e.reason.message||'操作失败'));
window.addEventListener('beforeunload',e=>{if(drafts.size){e.preventDefault();e.returnValue=true;}});
async function load(fit=true,first=false) {
  const next=await api('graph');
  const fresh=db?.root!==next.root;
  if(fresh)lastReport=null;
  if(db&&db.root!==next.root) {
    selected=null; trace=filter=query=deviceFilter=''; tab='map'; expanded=false; drafts.clear();
  }
  connected=new Set(next.edges.flatMap(e=>[e.src,e.dst]));
  if(db?.root!==next.root) {
    hideLoose=connected.size>0&&next.nodes.length-connected.size>5;
    resetLevel();
  }
  db=next;
  baseRanks=layerRanks(db.nodes,db.edges);
  catalog=stackIndex(db);
  items=new Map([...db.nodes,...db.edges,...db.runs].map(x=>[x.id,x]));
  syncModules(fresh);
  if(!items.has(selected)&&!catalog.byId.has(selected)) selected=null;
  if(!items.has(traceRoot)){trace='';traceRoot=null;}
  $('#project').innerHTML=`<div><strong title="${esc(db.root)}">${esc(db.name)}</strong>${db.demo||db.large_demo?'<small>示例项目</small>':''}</div>
    <span>${db.nodes.length.toLocaleString()} 个节点 <i></i> ${db.edges.length.toLocaleString()} 条关系 <i></i> <span id="groupCount"></span></span>`;
  updateRailToggle();
  $('#railFoot').innerHTML=(db.demo?btn('largeDemo','box','大型示例','plain','创建或打开 1,676 个真实示例文件'):'' )+btn('tips','book-open','使用指南','plain')+
    `<div class="local" title="${esc(db.root)}"><i></i><span>本地存储</span></div>`;
  $('#actions').innerHTML=btn('open','folder-open','打开项目','plain','选择论文项目目录')+
    `<div class="scanButtons">${btn('preview','file-search','预览变化','','先检查文件和关系的变化，不写入项目')}${btn('scan','refresh-cw','扫描更新')}</div>`+
    btn('add','plus','新增','primary');
  render(fit);
}
function updateRailToggle(){
  const slim=document.body.classList.contains('collapsed');
  $('#railToggle').innerHTML=btn('rail',slim?'panel-left-open':'panel-left-close','','plain',slim?'展开导航':'收起导航');
}
function filterControls() {
  const total=db.nodes.filter(issue).length;
  return `<label>节点类型<select name="filter" id="filter" aria-label="筛选节点">${options({'':'全部节点',issues:'需核查 / 缺失 ('+total+')',...Object.fromEntries(Object.entries(kinds).slice(0,-1).map(([k,v])=>[k,v[0]]))},filter)}</select></label>
    <label>所在设备<select name="deviceFilter" id="deviceFilter" aria-label="筛选设备"><option value="">全部设备</option><option value="?" ${deviceFilter==='?'?'selected':''}>未标注</option>${devices().map(d=>`<option value="=${esc(d)}" ${deviceFilter==='='+d?'selected':''}>${esc(d)}</option>`).join('')}</select></label>`;
}
function render(fit=false) {
  closeFan(false);
  clearRoom(false);
  $('#groupCount').textContent=db.modules.length+' 个模块 · '+catalog.byId.size+' 个堆叠';
  const pending=db.edges.filter(e=>e.review==='pending');
  const count={modules:db.modules.length,nodes:db.nodes.length,stacks:catalog.byId.size,runs:db.runs.length,review:pending.length};
  $('nav').innerHTML='<div class="eyebrow">工作区</div>'+Object.entries(tabs).map(([k,[name,i]])=>
    btn('tab:'+k,i,name+(count[k]!=null?`<b>${count[k]}</b>`:''),k===tab?'current':'',name)).join('');
  aside.hidden=!selected;
  const map=tab==='map';
  if(aside.parentElement!==(map?canvas:$('main')))(map?canvas:$('main')).append(aside);
  if(!map)aside.removeAttribute('style');
  canvas.hidden=$('#footer').hidden=!map;
  $('#list').hidden=map;
  if(map&&$('#list').childElementCount)leaveList();
  $('#matches').hidden=true;
  $('#railMore').hidden=!map;
  const active=!!filter||!!deviceFilter;
  const toggles=btn('autoStack','layers','年度堆叠',db.stacks.enabled?'activeTool':'','切换自动年度堆叠');
  $('#tools').innerHTML=`<label class="search">${icon('search')}<input id="query" type="search" placeholder="${map?'搜索文件或年份':'搜索名称或路径'}" value="${esc(query)}" autocomplete="off"><kbd>/</kbd></label>
    ${['nodes','map'].includes(tab)?btn('filters','list-filter',active?'已筛选':'筛选',active?'activeTool':'plain','按类型和设备筛选'):''}
    <div class="spacer"></div>
    ${map&&trace?btn('reset','arrow-left',({up:'退出上游',down:'退出下游',branch:'退出分支',chain:'退出路径',related:'退出关联'})[trace],'blue'):''}
    ${(map&&!trace)||tab==='stacks'?toggles:''}
    ${map&&!trace&&!inModules()&&connected.size>0&&connected.size<db.nodes.length?btn('loose',hideLoose?'eye-off':'eye','孤立 '+(db.nodes.length-connected.size),hideLoose?'plain':'activeTool',hideLoose?'显示孤立文件':'隐藏孤立文件'):''}
    ${map||tab==='nodes'?btn('pickMode','mouse-pointer-2','框选',pickMode?'activeTool':'plain','框选节点，也可按住 Ctrl 或 Shift 拖动'):''}
    ${map||tab==='modules'?btn('newModule','group','新建模块',map?'':'primary'):''}
    ${map?`<label class="switch" title="在图中展开运行记录"><input type="checkbox" id="expand" ${expanded?'checked':''}><i></i>运行</label>${btn('settings','sliders-horizontal','','plain','图谱设置 · '+scopeLabel())}`:''}
    ${tab==='stacks'?btn('rules','sliders-horizontal','命名规则')+btn('customStack','plus','手动堆叠','primary'):''}
    ${tab==='runs'?btn('help','square-terminal','记录新运行'):''}
    ${tab==='nodes'?btn('devices','hard-drive','批量标注设备')+btn('export','download','导出 JSON'):''}`;
  $('#query').onfocus=()=>{if(map) showMatches();};
  if(map) draw(fit); else list();
  inspect();
  if(map&&selected)positionDetail();
  markPicked();
}
function fileMatches(n,q) {
  return !q||catalog.containsYear(n.id,q)||[n.name,n.title,filePath(n),n.device,kinds[n.kind]?.[0]].some(v=>v?.toLowerCase().includes(q))
    ||(q.length>=6&&n.id?.toLowerCase().startsWith(q));
}
function match(n) {
  return fileMatches(n,query.trim().toLowerCase().replaceAll('\\','/'));
}
function searchHits(){
  const files=db.nodes.filter(n=>match(n)&&matchesFilter(n));
  return [...files,...db.modules.filter(m=>match(m)).map(m=>({...m,members:true})),...[...catalog.byId.values()].filter(g=>match(g)&&g.members.some(matchesFilter))];
}
function showMatches(){
  const pop=$('#matches');
  pop.hidden=!query.trim();
  if(pop.hidden) return;
  const hits=searchHits();
  pop.innerHTML=`<small>${hits.length} 条匹配${hits.length>30?'，显示前 30 条':''} · ↑↓ 选择 · 回车定位</small>`+hits.slice(0,30).map((n,i)=>
    `<button class="${i?'':'current'}" data-act="jump:${n.id}">${icon(n.members?'layers':kinds[n.kind][1])}
      <span>${esc(n.title||n.name)}<small>${esc(n.members?n.ids.length+' 个文件':[n.device,filePath(n)].filter(Boolean).join(' · '))}</small></span>
    ${icon('corner-down-left',14)}</button>`).join('');
  pop.scrollTop=0;
}
function layerPanel(){
  if(inModules())return moduleRail();
  const title=row=>{
    const types=[...new Set(row.map(b=>b.node.kind))];
    return types.length===1?kinds[types[0]][0]:'混合节点';
  };
  const layers=graph.rows.map((row,i)=>`<button class="stage" data-act="jumpLayer:${i}" title="查看 L${i} 的文件 · ${title(row)}">
    <span class="stageNo">L${i}</span><span>${title(row)}</span><b>${row.reduce((sum,b)=>sum+(b.node.members?.length||1),0)}</b></button>`).join('');
  $('#railMore').innerHTML=layers?`<div class="eyebrow">图层导航</div><div class="stages">${layers}</div>`:'';
}
function matchesFilter(n) {
  if(deviceFilter==='?'&&(!filePath(n)||n.device)) return false;
  if(deviceFilter.startsWith('=')&&n.device!==deviceFilter.slice(1)) return false;
  return !filter||(filter==='issues'?issue(n):n.kind===filter);
}
function draw(fit) {
  const previous=fit?previousPositions():null;
  let nodes=[...db.nodes],edges=[...db.edges];
  if(!trace&&!inModules()&&hideLoose&&connected.size) {
    const visiting=stackFor(selected)||catalog.byMember.get(selected);
    const retain=new Set(visiting?.ids||[]);
    if(items.get(selected)?.script)retain.add(items.get(selected).script);
    nodes=nodes.filter(n=>n.id===selected||connected.has(n.id)||retain.has(n.id));
  }
  const keep=new Set(nodes.map(n=>n.id));
  edges=edges.filter(e=>keep.has(e.src)&&keep.has(e.dst));
  if(expanded) {
    const replaced=new Set();
    const outputs=new Set(edges.filter(e=>e.type==='output').map(e=>e.src+e.dst));
    db.runs.forEach((r,i)=>{
      if(!keep.has(r.script)) return;
      nodes.push({kind:'run',id:r.id,name:'运行 #'+(db.runs.length-i),status:runState(r),start:r.start,device:r.details.device});
      const connect=(a,b,type)=>edges.push({id:r.id+a+b,src:a,dst:b,type,run:r.id});
      connect(r.script,r.id,'input');
      if(r.code===0) for(const o of r.details.outputs) if(keep.has(o.id)&&outputs.has(r.script+o.id)){
        connect(r.id,o.id,'output'); replaced.add(r.script+o.id);
      }
    });
    edges=edges.filter(e=>e.type!=='output'||!replaced.has(e.src+e.dst));
  }
  if(trace) {
    const subset=trace==='related'?relationshipIndex(edges)(traceRoot,db.settings.depth,db.settings.mode):
      trace==='branch'?relationshipIndex(edges)(traceMembers,1,'hops'):
      trace==='chain'?new Set([...directedPath(edges,traceRoot,'up'),...directedPath(edges,traceRoot,'down')]):
      directedPath(edges,traceRoot,trace);
    nodes=nodes.filter(n=>subset.has(n.id));
    edges=edges.filter(e=>subset.has(e.src)&&subset.has(e.dst));
  }
  originalNodes=nodes;
  relations=relationshipIndex(edges);
  const columns=db.settings.columns||Math.max(1,Math.min(10,Math.floor((canvas.clientWidth-54)/259)));
  moduleFrames=[];
  if(inModules()){
    flowMode=false;
    const built=moduleLayout(nodes,edges,db.modules,new Set(moduleLevels.keys()),moduleLevels,catalog,columns);
    projection=built.projection;graph=built.graph;moduleFrames=built.frames;
  }else{
    projection=projectStacks(nodes,edges,catalog,!!trace&&trace!=='branch');
    if(flowMode===null)flowMode=projection.nodes.length>32||projection.edges.length>64;
    if(flowMode&&!selected)flowLimit=availableColumns();
    if(flowMode)projection=flowProjection(nodes,edges,projection.ranks,projection);
  }
  nodes=projection.nodes;edges=projection.edges;
  visible=nodes;links=edges;hoverId=hoverLink=null;
  lastSize=[canvas.clientWidth,canvas.clientHeight].join('/');
  const STEP=canvas.clientHeight<585?102:canvas.clientHeight<715?114:130;
  if(flowMode){
    const counts=new Map();
    let maxRow=1;
    for(const n of nodes){
      const rank=projection.ranks.get(n.id),count=(counts.get(rank)||0)+1;
      counts.set(rank,count);maxRow=Math.max(maxRow,count);
    }
    const width=Math.max(154,Math.min(230,Math.floor((canvas.clientWidth-85)/maxRow)-24));
    const step=Math.min(132,Math.max(102,Math.floor((canvas.clientHeight-18)/Math.max(1,counts.size))));
    graph=layout(nodes,edges,step,flowLimit,projection.ranks,width);
  }else if(!inModules())graph=layout(nodes,edges,STEP,columns,projection.ranks);
  setBase();refreshFrameBounds();
  layerPanel();
  drawOverview();
  world.className=flowMode||inModules()&&edges.length<55?'summary':edges.length>50?'dense':'';
  world.classList.toggle('modules',inModules());
  world.style.setProperty('--card-width',graph.cardWidth+'px');
  $('#empty').hidden=!!nodes.length;
  $('#empty').innerHTML=`${icon('network',40)}<h3>项目中还没有节点</h3><p>扫描已有文件，或手动登记第一个节点。</p>${btn('add','plus','新增节点','primary')}`;
  $('#footer').innerHTML=`${levelControls()}<div class="legend">${Object.keys(types).filter(k=>edges.some(e=>e.type===k)).map(k=>`<span><i style="border-color:${colors[k]};border-style:${isFlow({type:k})?'solid':'dashed'}"></i>${types[k]}</span>`).join('')}</div>
    <div class="zoom">${btn('resetPositions','refresh-cw','重置位置','plain','清除所有临时拖动位置')}<select id="jumpLayer" aria-label="跳转层级或模块"><option value="">${inModules()?'定位':'跳层'}</option>${inModules()?db.modules.map(m=>`<option value="${m.id}">${esc(m.name)}</option>`).join(''):graph.rows.map((row,r)=>`<option value="${r}">L${r} · ${row.length} 项</option>`).join('')}</select>
    ${btn('out','minus','','','缩小')}<span id="percent"></span>${btn('in','plus','','','放大')}${btn('fit','maximize','','','全图概览')}</div>`;
  $('[data-act=resetPositions]').disabled=!offsets.size;
  renderedWindow=null;
  if(fit) {
    if(inModules()&&!moduleLevels.size)fitView();
    else if(graph.wrap||canvas.clientHeight/graph.height<.72) {
      readingView();
      if(selected) locate(selected);
    } else fitView();
  } else transform();
  if(!visible.length)paintWindow();
  if(fit){
    animateUI(world,[{opacity:.34},{opacity:1}]);
    moveCards(previous);
  }
}

let renderedWindow=null,drawnEdges=[];
// Keep the complete layout and topology, but create DOM elements only for
// nearby rows. Overscan prevents redraws for most wheel and pointer events.
function paintWindow() {
  const top=-dy/scale,bottom=top+canvas.clientHeight/scale;
  if(renderedWindow&&top>=renderedWindow.top&&bottom<=renderedWindow.bottom)return;
  let nodes=visible,edges=links,fans;
  if(visible.length>100||links.length>300){
    const padding=Math.max(400,bottom-top);
    renderedWindow={top:top-padding/2,bottom:bottom+padding/2};
    nodes=visible.filter(n=>{
      const y=graph.boxes.get(n.id).y;
      return y>top-padding&&y<bottom+padding;
    });
    const shown=new Set(nodes.map(n=>n.id));
    ({drawn:edges,fans}=nearEdges(links,shown,room?.link));
  }else renderedWindow={top:-Infinity,bottom:Infinity};
  drawnEdges=edges;
  if(hoverLink&&!edges.includes(hoverLink))hoverLink=null;
  const defs=Object.entries(colors).map(([k,c])=>`<marker id="${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="${c}"/></marker>`).join('');
  world.innerHTML=(inModules()?moduleFramesMarkup():(graph.roomBands||graph.rows).map((row,r)=>`<div class="band ${row.count>1?'multi':''}" style="left:${row.left}px;top:${row.top}px;width:${row.width}px;height:${row.height}px">
    <span>L${r}</span></div>`).join(''))+
    `<svg class="lines"><defs>${defs}</defs>${edges.map(e=>{
    const {d,x,y}=inlineEdge(e), c=colors[e.type],id=e.originals.length>1?e.id:e.run||e.id;
    return `<g data-id="${id}" data-link="${e.id}" style="color:${c};--weight:${Math.min(5.5,1.7+Math.log2(e.originals.length)*.58)}">
      <title>${esc(graph.boxes.get(e.src).node.name)} → ${esc(graph.boxes.get(e.dst).node.name)} · ${types[e.type]} · ${e.originals.length} 条 · ${e.review==='pending'?'待核实':'查看详情'}</title>
      <path class="line" d="${d}" stroke="currentColor" marker-end="url(#${e.type})" ${isFlow(e)?'':'stroke-dasharray="5 5"'}/>
      <path d="${d}" stroke="transparent" stroke-width="15" fill="none"/>
      ${x!=null?`<rect x="${x-31}" y="${y-11}" width="62" height="22" rx="3" fill="#f7fbff"/><text x="${x}" y="${y+4}" fill="currentColor" text-anchor="middle">${types[e.type]}</text>`:''}</g>`;
  }).join('')}</svg>`+
  nodes.map(n=>{
    const p=graph.boxes.get(n.id),flag=n.members?(n.members.some(issue)?'需核查':''):issue(n);
    if(n.isModule)return moduleMarkup(n,p);
    if(n.aggregate)return aggregateMarkup(n,p,graph.cardWidth);
    if(n.members) {
      const meta=[flag,graph.hints.get(n.id),n.period||'手动堆叠',n.device].filter(Boolean).join(' · ');
      return `<button data-id="${n.id}" title="${esc(n.name+' · '+n.members.length+' 个文件 · '+meta)}" class="node deck ${flag?'warn':''}" style="left:${p.x-graph.cardWidth/2}px;top:${p.y-H/2}px">
        ${chip(n.kind)}<span class="nodeText"><strong>${esc(n.name)}</strong><small>${esc(meta)}</small></span>
        <span class="amount" title="翻阅这组文件">${icon('layers',14)}${n.members.length}</span></button>`;
    }
    const meta=n.kind==='run'?time(n.start).slice(5)+' · '+n.status:(graph.hints.get(n.id)||kinds[n.kind][0])+(n.device?' · '+n.device:n.size!=null?' · '+size(n.size):'');
    return `<button data-id="${n.id}" title="${esc([n.device,filePath(n)||n.name].filter(Boolean).join(' · '))}" class="node ${n.status==='retired'?'retired':''} ${flag?'warn':''}" style="left:${p.x-graph.cardWidth/2}px;top:${p.y-H/2}px">
      ${chip(n.kind)}<span class="nodeText"><strong>${esc(n.name)}</strong><small>${esc(meta)}</small></span>
      ${flag?`<em>${flag}</em>`:n.status==='retired'?'<em>废弃</em>':n.status==='trial'?'<em>试验</em>':''}</button>`;
  }).join('');
  nodeEls=[...world.querySelectorAll('button.node')];
  if(fans?.size)paintFans(fans);
  for(const n of nodeEls)if(n.dataset.id===room?.anchor)n.classList.add('unfolded');
  markPicked();
  edgeEls=[...world.querySelectorAll('g[data-link]')];
  const annotations=[],occupied=[];
  edgeEls.forEach((g,i)=>{
    const edge=edges[i];
    if(edge.review!=='pending'&&edge.originals.length<2) return;
    const path=g.querySelector('.line');
    if(edge!==room?.link&&edge.originals.length>1&&edges.length<70&&(!flowMode||edge.originals.length>=Math.min(6,Math.max(1,originalNodes.length/100)))) {
      const mid=edgeCaption(path,occupied);
      if(mid)annotations.push(()=>g.insertAdjacentHTML('beforeend',`<g transform="translate(${mid.x} ${mid.y})" class="bundleLabel">
        <rect x="-16" y="-9" rx="8" height="18" width="32" stroke="currentColor" fill="white"/>
        <text y="4" text-anchor="middle" fill="currentColor">${edge.originals.length}</text></g>`));
    }
    if(edge.review!=='pending') return;
    const {x,y}=path.getPointAtLength(path.getTotalLength()*(edge.originals.length>1 ? .7 : .28));
    const dot=document.createElementNS('http://www.w3.org/2000/svg','circle');
    dot.setAttribute('cx',x);
    dot.setAttribute('cy',y);
    dot.setAttribute('r',4.5);
    dot.setAttribute('fill','#eda437');
    dot.setAttribute('stroke','white');
    dot.setAttribute('stroke-width',1.5);
    annotations.push(()=>g.append(dot));
  });
  annotations.forEach(append=>append());
  // Keep captions above every crossing, without changing edge hit order.
  const lines=world.querySelector('.lines');
  for(const label of lines.querySelectorAll('.bundleLabel')){
    label.dataset.id=label.parentElement.dataset.id;
    label.style.color=label.parentElement.style.color;
    lines.appendChild(label);
  }
  highlight();
}
function highlight() {
  const pinned=(flowMode||originalNodes.length>80)&&!query&&!filter&&!deviceFilter&&
    (graph.boxes.has(selected)||projection.aliases.has(selected))?selected:null;
  const active=hoverId||pinned;
  const route=!room&&!fanState&&!pointer?.active&&db.settings.depth?hoverLink:null;
  const hover=!!route||active&&db.settings.depth>0;
  const seeds=projection.cards.get(active)?.members.map(n=>n.id)||[active];
  const ids=route?new Set(route.originals.flatMap(x=>[x.src,x.dst])):hover?relations(seeds,db.settings.depth,db.settings.mode):
    new Set(originalNodes.filter(n=>match(n)&&matchesFilter(n)).map(n=>n.id));
  if(!hover&&query) for(const card of projection.cards.values()){
    if(match(card)) for(const n of card.members) if(matchesFilter(n)) ids.add(n.id);
  }
  const chosen=stackFor(selected);
  drawLocations(hover||query||filter||deviceFilter?ids:null);
  world.classList.toggle('hovering',!!hover);
  nodeEls.forEach(el=>{
    const id=el.dataset.id, card=projection.cards.get(id);
    const included=card?card.members.some(n=>ids.has(n.id)):ids.has(id);
    if(card?.aggregate){
      const n=card.members.reduce((sum,m)=>sum+Number(ids.has(m.id)),0);
      const counter=el.querySelector('.flowCount');
      counter.textContent=n&&n<card.members.length?n+'/'+card.members.length:card.members.length;
      counter.title='高亮 '+n+' 项，共 '+card.members.length+' 项';
    }
    el.classList.toggle('chosen',id===selected||id===projection.aliases.get(selected)||(!selected&&trace&&id===representative(traceRoot))||
      (!!chosen&&(card?.group===chosen||catalog.byMember.get(id)===chosen)));
    el.classList.toggle('dim',!included);
    el.classList.toggle('related',!!hover&&included);
    el.classList.toggle('origin',hoverId===id);
  });
  edgeEls.forEach((el,i)=>{
    const e=drawnEdges[i], included=route?route===e:e.originals.some(x=>ids.has(x.src)&&ids.has(x.dst));
    el.classList.toggle('quiet',!!room?.link&&room.link!==e&&!hover);
    el.classList.toggle('chosen',el.dataset.id===selected||e.originals.some(x=>x.id===selected));
    el.classList.toggle('dim',hover?!included:!e.originals.some(x=>ids.has(x.src)||ids.has(x.dst)));
    el.classList.toggle('related',!!hover&&included);
  });
  const labels=world.querySelectorAll('.bundleLabel');
  for(const el of labels){
    const group=projection.bundles.get(el.dataset.id);
    if(!group)continue;
    el.classList.toggle('quiet',!!room?.link&&room.link!==group&&!hover);
    const count=route?(group===route?group.originals.length:0):group.originals.reduce((sum,x)=>sum+Number(hover?ids.has(x.src)&&ids.has(x.dst):ids.has(x.src)||ids.has(x.dst)),0);
    el.classList.toggle('dim',count===0);
    el.querySelector('text').textContent=count||group.originals.length;
  }
  if(route){
    const from=graph.boxes.get(route.src).node.name,to=graph.boxes.get(route.dst).node.name;
    const kinds=[...new Set(route.originals.map(e=>types[e.type]))].join('、');
    const pending=route.originals.filter(e=>e.review==='pending').length;
    $('#hoverInfo').textContent=from+' → '+to+' · '+kinds+' · '+route.originals.length+' 条'+(pending?' · '+pending+' 待核实':'');
    $('#hoverInfo').hidden=false;
    return;
  }
  $('#hoverInfo').hidden=!hover||!hoverId||!!fanState;
  if(hover&&hoverId&&!fanState) {
    const source=new Set(seeds);
    const others=[...ids].filter(id=>!source.has(id));
    const preview=others.slice(0,3).map(id=>items.get(id)?.name||'运行记录');
    const subject=graph.boxes.get(hoverId)?.node;
    const name=scale<.74||flowMode||subject?.name?.length>14?subject?.name:'';
    $('#hoverInfo').textContent=[name,scopeLabel(),others.length+' 个关联节点',...preview].filter(Boolean).join(' · ')+(others.length>3?' …':'');
  }
}
let hoverFrame=0;
function setHover(id,link=null) {
  if((hoverId===id&&hoverLink===link)||!db.settings.depth)return;
  hoverId=id;hoverLink=link;
  if(!hoverFrame)hoverFrame=requestAnimationFrame(()=>{
    hoverFrame=0;
    if(tab==='map')highlight();
  });
}
world.addEventListener('pointerover',e=>{
  if(e.pointerType==='touch'||pointer?.active)return;
  const id=e.target.closest('.node')?.dataset.id;
  const data=e.target.closest('[data-link],.bundleLabel')?.dataset;
  const link=data&&drawnEdges.find(l=>l.id===(data.link||data.id));
  setHover(id||null,link||null);
});
world.addEventListener('pointerout',e=>{
  if(!e.relatedTarget?.closest?.('.node,[data-link],.bundleLabel'))setHover(null);
});
world.addEventListener('focusin',e=>{
  if(e.target.matches('.node:focus-visible')) {locate(e.target.dataset.id);setHover(e.target.dataset.id);}
});
world.addEventListener('focusout',()=>setHover(null));
let travel;
function transform(smooth=false) {
  const next=`translate(${dx}px,${dy}px) scale(${scale})`;
  const from=smooth&&motionOK()?getComputedStyle(world).transform:null;
  travel?.cancel();
  world.style.transform=next;
  if(from&&from!=='none')travel=animateUI(world,[{transform:from},{transform:next}],240);
  world.classList.toggle('compact',scale<.74);
  world.classList.toggle('tiny',scale<.38);
  $('#percent').textContent=(scale<.01?(scale*100).toFixed(1):Math.round(scale*100))+'%';
  paintWindow();
  projectRoom();
  updateOverview();
  markLayer();
}
function markLayer() {
  if(inModules())return;
  const center=(canvas.clientHeight/2-dy)/scale;
  const selectedBox=graph.boxes.get(representative(selected));
  const active=graph.height*scale<=canvas.clientHeight?selectedBox?.r:graph.rows.findIndex(r=>r.bottom>=center);
  document.querySelectorAll('.stage').forEach((el,i)=>el.classList.toggle('at',i===active));
}
function fitView() {
  if(!graph||!visible.length) {overview.hidden=true;return;}
  scale=Math.min(1.12,(canvas.clientWidth-18)/(graph.width+64),(canvas.clientHeight-18)/(graph.height+28));
  scale=Math.max(.00001,scale);
  dx=(canvas.clientWidth-graph.width*scale)/2;
  dy=(canvas.clientHeight-graph.height*scale)/2;
  transform(!!renderedWindow);
}
function goToLayer(rank){
  if(room)act('close');
  if(flowMode)switchLevel(false);
  if(!graph.rows[rank])return;
  readingView(rank);
  const row=world.querySelectorAll('.band')[rank];
  animateUI(row,[{backgroundColor:'#78b9ff66'},{backgroundColor:'transparent'}],840);
}
function readingView(r=0) {
  if(!graph?.rows.length) return;
  scale=Math.max(.8,Math.min(1,(canvas.clientWidth-34)/(graph.width+60)));
  dx=Math.max(28,(canvas.clientWidth-graph.width*scale)/2);
  dy=Math.max(Math.min(22,canvas.clientHeight-graph.height*scale-22),22-graph.rows[r].top*scale);
  transform(!!renderedWindow);
}
function zoom(factor,x=canvas.clientWidth/2,y=canvas.clientHeight/2) {
  if(!visible.length)return;
  if(room){closeFan();selected=null;aside.hidden=true;clearRoom();}
  if(inModules()&&moduleZoom(factor,x,y))return;
  if(performance.now()<zoomLock&&visible.length>100&&factor<1&&scale*factor<.63)return;
  if(!inModules()&&performance.now()>zoomLock){
    if(!trace&&db.modules.length&&factor<1&&scale*factor<.63)return wantModuleView();
    if(!flowMode&&factor<1&&scale*factor<.63&&visible.length>12)return switchLevel(true);
    if(flowMode&&factor>1&&scale*factor>1.36){
      const id=zoomTarget(x,y),card=projection.cards.get(id);
      if(card?.aggregate) {zoomLock=performance.now()+400;return showBranch(card);}
      return switchLevel(false,id);
    }
  }
  const floor=Math.min(.15,(canvas.clientHeight-18)/(graph.height+28),(canvas.clientWidth-18)/(graph.width+64));
  const next=Math.min(2.8,Math.max(floor,scale*factor));
  dx=x-(x-dx)*next/scale;dy=y-(y-dy)*next/scale;scale=next;
  transform(true);
}
function locate(id) {
  const p=graph.boxes.get(representative(id))||graph.boxes.get(representative(items.get(id)?.src))||graph.boxes.get(projection.bundles.get(id)?.src);
  if(!p) return;
  if(scale<.75||p.x*scale+dx<120||p.x*scale+dx>canvas.clientWidth-120||p.y*scale+dy<35||p.y*scale+dy>canvas.clientHeight-35){
    scale=1;
    const moved=offsets.has(offsetKey(p.node.id));
    dx=!moved&&graph.width+50<canvas.clientWidth?(canvas.clientWidth-graph.width)/2:canvas.clientWidth/2-p.x;
    dy=moved?canvas.clientHeight/2-p.y:Math.min(22,canvas.clientHeight/2-p.y);
    transform(true);
  }
}
canvas.addEventListener('wheel',e=>{
  if(!graph||e.target.closest('aside,#fan')) return;
  e.preventDefault();
  if(!e.ctrlKey&&!e.metaKey&&(graph.wrap||graph.height>canvas.clientHeight*1.45)){
    const delta=e.deltaMode===1?18:1;
    dx-=(e.deltaX+(e.shiftKey?e.deltaY:0))*delta;
    dy-=e.shiftKey?0:e.deltaY*delta;
    dy=Math.min(canvas.clientHeight*.6,Math.max(canvas.clientHeight*.35-graph.height*scale,dy));
    transform();return;
  }
  const rect=canvas.getBoundingClientRect();
  zoom(Math.exp(-e.deltaY*.0014),e.clientX-rect.left,e.clientY-rect.top);
},{passive:false});
bindBoard();
new ResizeObserver(()=>{
  if(tab==='map'&&db&&lastSize!==[canvas.clientWidth,canvas.clientHeight].join('/')){
    closeFan(false);clearRoom(false);draw(true);if(selected)positionDetail(false);
  }
}).observe(canvas);

const overview=$('#overview'), viewport=$('#overview>div');
function drawOverview() {
  const mini=$('#overview canvas');
  mini.width=68;mini.height=Math.max(1,canvas.clientHeight*2);
  const ctx=mini.getContext('2d');
  const palette={raw:'#84acbf',script:'#d6aa74',data:'#76af94',result:'#b79bc4',paper:'#cf8c99'};
  for(const box of graph.boxes.values()){
    ctx.fillStyle=palette[box.node.kind]||'#9cae9f';
    ctx.fillRect(3+(box.x-graph.cardWidth/2)*62/graph.width,(box.y-H/2)*mini.height/graph.height,
      Math.max(1,62*graph.cardWidth/graph.width),Math.max(1,H*mini.height/graph.height));
  }
}
function drawLocations(ids) {
  const marks=$('#overview .marks');
  const ctx=marks.getContext('2d');
  marks.width=68;marks.height=Math.max(1,canvas.clientHeight*2);
  if(!ids||visible.length<=100)return;
  ctx.fillStyle='#075dcc';
  const grouped=new Set();
  for(const id of ids){
    const box=graph.boxes.get(projection.aliases.get(id)||id);
    if(!box||grouped.has(box.id))continue;
    grouped.add(box.id);
    const x=3+(box.x-graph.cardWidth/2)*62/graph.width;
    const y=box.y*marks.height/graph.height;
    ctx.fillRect(x,y-4,Math.max(8,62*graph.cardWidth/graph.width),8);
    ctx.fillRect(0,y-3,5,6);
  }
}
function updateOverview(){
  const height=graph.height*scale;
  overview.hidden=height<canvas.clientHeight*1.3;
  if(overview.hidden) return;
  const pos=Math.min(1,Math.max(0,-dy/(height-canvas.clientHeight)));
  const extent=Math.max(.015,canvas.clientHeight/height);
  viewport.style.height=(100*extent)+'%';
  viewport.style.top=(100*pos*(1-extent))+'%';
  overview.setAttribute('aria-valuenow',String(Math.round(pos*100)));
}
function scrollOverview(e){
  const r=overview.getBoundingClientRect();
  dy=Math.min(22,Math.max(canvas.clientHeight-graph.height*scale-22,
    canvas.clientHeight/2-(e.clientY-r.top)/r.height*graph.height*scale));
  transform();
}
overview.onpointerdown=e=>{overview.setPointerCapture(e.pointerId);scrollOverview(e);};
overview.onpointermove=e=>{if(overview.hasPointerCapture(e.pointerId))scrollOverview(e);};
overview.onkeydown=e=>{
  const step=canvas.clientHeight*.82;
  const position={Home:22,End:canvas.clientHeight-graph.height*scale-22,ArrowUp:dy+80,
    ArrowDown:dy-80,PageUp:dy+step,PageDown:dy-step}[e.key];
  if(position==null)return;
  e.preventDefault();
  dy=Math.min(22,Math.max(canvas.clientHeight-graph.height*scale-22,position));transform();
};

function runRow(r) {
  return `<button class="row ${selected===r.id?'active':''}" data-id="${r.id}">${chip('run')}<span><strong>${label(r.script)}</strong><small>${time(r.start)} · ${esc(r.details.device||'设备未标注')} · ${r.details.outputs.length} 个输出</small></span><b class="${r.code===0?'good':'bad'}">${runState(r)}</b>${icon('chevron-right')}</button>`;
}
function reviewButtons(id) {
  return btn('yes:'+id,'check','确认','blue')+btn('no:'+id,'x','忽略','plain');
}
function list() {
  if(tab==='modules'||tab==='stacks'){
    leaveList();
    $('#list').innerHTML=tab==='modules'?moduleList():stackList();
    return;
  }
  const empty=query||filter||deviceFilter?'没有匹配项':tab==='review'?'没有待核实的关系':tab==='runs'?'暂无记录，点击「记录新运行」查看用法':'暂无节点';
  if(tab==='nodes')showRows(db.nodes.filter(n=>match(n)&&matchesFilter(n)),n=>
    `<button class="row ${n.id===selected?'active':''}" data-id="${n.id}">${chip(n.kind)}<span><strong>${label(n.id)}</strong><small>${esc(filePath(n)||kinds[n.kind][0])}</small></span>
    ${filePath(n)?`<b class="device">${esc(n.device||'未标注')}</b>`:''}
    <small>${size(n.size)}</small><b class="${issue(n)?'bad':''}">${issue(n)||states[n.status]}</b>${icon('chevron-right')}</button>`,empty);
  if(tab==='runs')showRows(db.runs.filter(r=>match(items.get(r.script))||match(r)),runRow,empty);
  if(tab==='review')showRows(db.edges.filter(e=>e.review==='pending'&&(match(items.get(e.src))||match(items.get(e.dst)))),e=>
    `<div class="row ${selected===e.id?'active':''}"><button class="plain contents" data-id="${e.id}"><span><strong>${label(e.src)} → ${label(e.dst)}</strong><small>${types[e.type]} · ${esc(e.evidence)}</small></span></button>${reviewButtons(e.id)}</div>`,empty);
}
function ref(id,text='') {
  return `<button class="ref" data-act="jump:${id}">${icon(kinds[items.get(id).kind][1])}<span>${label(id)}</span><small>${esc(text)}</small>${icon('chevron-right',14)}</button>`;
}
function dataLine(a,b) {
  return `<div class="prop"><small>${a}</small><span>${esc(b??'—')}</span></div>`;
}
function snapshot(n) {
  return ref(n.id,[n.device,size(n.size)].filter(Boolean).join(' · '))+`<code class="hash">${esc(n.digest||'未找到文件')}</code>`;
}
function related(r,n) {
  return r.script===n.id||[...r.details.inputs,...r.details.outputs].some(x=>x.id===n.id);
}
async function inspect() {
  const ticket=++revision;
  if(!selected){aside.hidden=true;aside.replaceChildren();return;}
  if(tab==='map'&&projection.cards.get(selected)?.aggregate)return inspectFlow(projection.cards.get(selected));
  if(catalog.byId.has(selected)) return inspectGroup(catalog.byId.get(selected));
  if(tab==='map'&&projection?.bundles.has(selected)) return inspectBundle(projection.bundles.get(selected));
  const item=items.get(selected);
  if(!item){aside.hidden=true;return;}
  const id=item.id,node=!!item.kind,edge=!!item.type;
  let title=node?'节点详情':edge?'关系详情':'运行详情';
  const head=`<div class="asideHead"><h3>${title}</h3><div class="spacer"></div>${node?btn('edit','pencil','','plain','编辑节点'):''}${btn('close','x','','plain','关闭')}</div>`;
  let body='',content='',panel='',relatedEdges=null;
  if(node){
    const n=item, incident=db.edges.filter(e=>e.src===id||e.dst===id), runs=db.runs.filter(r=>related(r,n));
    const g=catalog.byMember.get(id);
    const ver=db.versions.filter(v=>v.node===id);
    const compare=n.kind==='script'&&ver.length&&db.versions.length>1;
    const path=filePath(n)?`<div class="path"><code title="${esc(filePath(n))}">${esc(filePath(n))}</code>${btn('copy','copy','','plain','复制完整路径')}</div>
      ${dataLine(n.remote_path?'远端设备 · 仅登记':'所在设备',n.device||'未标注')}`:'';
    body=`<div class="identity">${chip(n.kind)}<div><h2>${esc(n.name)}</h2><small>${kinds[n.kind][0]}${n.size!=null?' · '+size(n.size):''}</small></div><b class="${n.status==='active'?'good':''}">${states[n.status]}</b></div>${path}
      ${issue(n)?`<div class="alert">${icon('circle-alert')} ${issue(n)} ${n.size!=null?btn('clear','check','标为已核查','plain'):''}</div>`:''}
      ${g?`<div class="stackRef">${btn('findStack:'+g.id,'layers',esc(g.title),'plain','查看堆叠成员')}${btn('toggleStack:'+g.id,'file-stack','翻阅','plain')}</div>`:''}
      ${tab==='nodes'?btn('jump:'+n.id,'locate-fixed','图中定位','wide blue'):''}
      <div class="pair">${btn('up','arrow-up','追溯上游','', '仅显示上游依赖')+btn('down','arrow-down','下游影响','','仅显示下游影响')}</div>
      ${connected.has(id)&&trace!=='chain'?btn('chain','git-branch','完整上下游路径','wide blue'):''}
      ${db.settings.depth?btn('related','network','只看关联 · '+scopeLabel(),'wide'):''}
      ${compare?btn('compare','git-compare-arrows','比较脚本版本','blue wide'):''}`;
    panel=`<div class="subnav">${btn('sub:note','','研究笔记',sub==='note'?'current':'')+btn('sub:edges','','关系 '+incident.length,sub==='edges'?'current':'')+btn('sub:runs','','运行 '+runs.length,sub==='runs'?'current':'')}</div>`;
    if(sub==='edges'){
      relatedEdges=incident;
      content=btn('connect','plus','添加关系','wide')+'<div id="relationList"></div>';
    }
    if(sub==='runs') content=runs.map(runRow).join('')||'<p class="empty">暂无关联运行</p>';
    if(sub==='note') content=`<div id="note"></div><details><summary>文件信息与快照</summary>${dataLine('节点 ID',id)+dataLine('上次修改',n.stamp?new Date(Number(n.stamp)/1e6).toLocaleString():null)+dataLine('SHA-256',n.digest)}
      ${ver.map(v=>dataLine(time(v.time),v.digest.slice(0,12))).join('')}</details>`;
  } else if(edge) {
    const e=item;
    body=`<div class="identity">${icon('link-2',22)}<h2>${types[e.type]}</h2><b class="${e.review==='pending'?'bad':'good'}">${e.review==='pending'?'待核实':'已确认'}</b></div>
    ${ref(e.src,'起点')+ref(e.dst,'终点')}${dataLine({manual:'手动登记',scan:'扫描推断',run:'记录运行'}[e.origin],e.evidence||'已登记')}
    <div class="pair">${e.review==='pending'?reviewButtons(id):btn('unlink','trash-2','移除关系','danger')}${e.origin==='run'?btn('jump:'+e.evidence,'history','查看运行'):''}</div>`;
    content='<div id="note"></div>';
  } else {
    const r=item,d=r.details;
    body=`<div class="identity">${chip('run')}<h2>${label(r.script)}</h2><b class="${r.code===0?'good':'bad'}">${runState(r)}</b></div>
      ${dataLine('执行设备',d.device||'未标注')+dataLine('开始',time(r.start))+dataLine('结束',time(r.end))+dataLine('退出码',r.code)}
      <div class="pair">${btn('log','square-terminal','查看日志')+btn('focusRun','network','图中定位','blue')}</div>`;
    content=`<div id="note"></div><h4>运行环境</h4>${dataLine('记录 ID',id)+dataLine('Git',d.git)+dataLine('参数',JSON.stringify(d.params))+dataLine('随机种子',d.seed)}
      <pre>${esc(JSON.stringify(d.command,null,2))}</pre>
      <h4>脚本快照</h4>${snapshot(d.script)}
      <h4>输入</h4>${d.inputs.map(snapshot).join('')||'—'}
      <h4>声明的输出</h4>${d.outputs.map(snapshot).join('')}`;
  }
  aside.innerHTML=head+`<div class="scroll"><div class="info">${body}</div>${panel}<div class="content">${content}</div></div>`;
  if(relatedEdges)relationPanel(relatedEdges,id);
  if(!$('#note')) return;
  const saved=await api('note',{id});
  if(ticket!==revision) return;
  const draft=drafts.get(id);
  if(draft){
    $('#note').innerHTML=`<h4>编辑 Markdown</h4><textarea id="draft" placeholder="记录修改原因、输入输出或论文位置…">${esc(draft.body)}</textarea><div class="pair">${btn('discard','','取消')+btn('save','save','保存笔记','primary')}</div>`;
    $('#draft').oninput=e=>draft.body=e.target.value;
    $('#draft').focus();
  } else {
    const safe=DOMPurify.sanitize(marked.parse(saved),{ALLOWED_TAGS:['p','strong','em','ol','ul','li','h1','h2','h3','h4','h5','h6','code','pre','blockquote','hr','table','td','th','thead','tbody','tr','del','br','a'],ALLOWED_ATTR:['href'],ALLOW_DATA_ATTR:false});
    $('#note').innerHTML=`<div class="noteHead">${icon('sticky-note',16)} Markdown <div class="spacer"></div>${btn('write','pencil','编辑','plain')}</div>
      <article>${safe||'<p class="empty">还没有笔记，点击编辑记录研究决策。</p>'}</article>
      <code class="notePath">.lineage/notes/${id}.md</code>`;
    $('#note').querySelectorAll('a').forEach(a=>{a.target='_blank';a.rel='noopener noreferrer';});
    $('[data-act="write"]').onclick=()=>{drafts.set(id,{body:saved,previous:saved});inspect();};
  }
}

load(true,true);
