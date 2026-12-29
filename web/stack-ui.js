let catalog, projection, originalNodes=[];
let traceRoot=null;

function stackYear(g,i) {
  return g.years[i]||filePath(g.members[i]).split('/').slice(-2,-1)[0]||'文件';
}
function stackFor(id) {
  return catalog.byId.get(id)||projection?.cards.get(id)?.group;
}
function representative(id) {
  if(!id) return null;
  if(graph?.boxes.has(id))return id;
  const g=stackFor(id);
  if(g) id=g.ids.find(x=>projection.aliases.has(x))||g.ids[0];
  return projection.aliases.get(id)||id;
}
function stackItem(g) {
  const n=g.members[0], period=periodLabel(g.years);
  const ranks=new Set(g.ids.map(id=>baseRanks.get(id)));
  const state=ranks.size===g.ids.length?'分层显示':g.active?'已堆叠':'单独显示';
  const parent=new Set(g.members.map(m=>filePath(m).split('/').slice(0,-1).join('/')||'项目根目录'));
  const dir=parent.size===1?[...parent][0]:parent.size+' 个目录';
  return `<button class="row ${selected===g.id?'active':''}" data-id="${g.id}">
    ${chip(n.kind)}<span><strong>${esc(g.title)}</strong><small>${esc([period,dir,g.manual?'手动':g.rule?'自定义规则':'自动识别'].filter(Boolean).join('  ·  '))}</small></span>
    <small>${g.ids.length} 个文件</small><b>${state}</b>${icon('chevron-right')}</button>`;
}
function stackList(){
  const groups=[...catalog.byId.values()].filter(g=>match(g)||g.members.some(match));
  const n=groups.reduce((t,g)=>t+g.ids.length,0);
  return `<div class="listTitle"><h2>文件堆叠 <small>${groups.length} 组 · ${n} 个文件</small></h2>
    </div>
    <p class="hint">自动识别同一目录内的年度文件，包括未连线文件。手动堆叠优先，原文件和关系保持独立。</p>
    ${groups.map(stackItem).join('')||'<p class="empty">没有匹配的堆叠。可以新建一组并自行选择文件。</p>'}`;
}
function edgeList(edges) {
  return edges.map(e=>`<button class="edgeRow" data-id="${e.run||e.id}">
    <span>${esc(items.get(e.src)?.name||'运行记录')} → ${esc(items.get(e.dst)?.name||'运行记录')}</span>
    <small>${types[e.type]}${e.review==='pending'?' · 待核实':''}</small></button>`).join('');
}
function inspectGroup(g) {
  const ids=new Set(g.ids);
  const internal=db.edges.filter(e=>ids.has(e.src)&&ids.has(e.dst));
  const affected=g.members.filter(issue);
  const directory=new Set(g.members.map(n=>filePath(n).split('/').slice(0,-1).join('/')||'项目根目录'));
  const hosts=[...new Set(g.members.map(n=>n.device||'未标注'))];
  const ranks=new Set(g.ids.map(id=>baseRanks.get(id)));
  const gaps=periodGaps(g.years);
  const head=`<div class="asideHead"><h3>堆叠详情</h3><div class="spacer"></div>${btn('close','x','','plain','关闭')}</div>`;
  aside.innerHTML=head+`<div class="scroll"><div class="info">
    <div class="identity"><span class="chip data">${icon('layers')}</span><div><h2>${esc(g.title)}</h2>
    <small>${esc([periodLabel(g.years),g.ids.length+' 个文件'].filter(Boolean).join(' · '))}</small></div></div>
    <p class="hint">${esc(g.reason)}。${ranks.size>1?'跨层文件在各自层级内分别显示。':''}</p>
    ${dataLine('文件目录',directory.size===1?[...directory][0]:directory.size+' 个目录')}
    ${dataLine('所在设备',hosts.join('、'))}
    ${gaps.length?dataLine('组内未覆盖年份',gaps.join('、')):''}
    ${affected.length?`<div class="alert">${icon('circle-alert')}${affected.length} 个文件需核查</div>`:''}
    <div class="pair">${btn('toggleStack:'+g.key,'file-stack','翻阅文件','blue')}
    ${btn('findStack:'+g.id,'locate-fixed','图中定位')}</div>
    ${g.manual?btn('customStack:'+g.id,'pencil','编辑名称和成员','wide plain')+btn('breakStack:'+g.id,'ungroup','解散手动堆叠','wide danger'):btn('customStack:'+g.id,'group','挑选成员另建分组','plain wide')}
    </div><div class="content"><h3>文件明细</h3>
    ${g.members.map((n,i)=>`<button data-act="jump:${n.id}" class="member" title="${esc(filePath(n))}">
    <b class="${issue(n)?'bad':''}">${esc(stackYear(g,i))}</b><span>${esc(n.name)}<small>${esc([issue(n),size(n.size),n.device].filter(Boolean).join(' · '))}</small></span>${icon('chevron-right',15)}</button>`).join('')}
    ${internal.length?`<h4>组内关系 · ${internal.length}</h4>${edgeList(internal)}`:''}</div></div>`;
}
function inspectBundle(line) {
  const name=id=>graph.boxes.get(id)?.node.name||'';
  aside.innerHTML=`<div class="asideHead"><h3>合并显示的关系</h3><div class="spacer"></div>${btn('close','x','','plain','关闭')}</div>
    <div class="scroll content"><h3 class="bundleRoute">${esc(name(line.src))} → ${esc(name(line.dst))}</h3>
    <small>${[...new Set(line.originals.map(e=>types[e.type]))].join('、')} · ${line.originals.length} 条</small>
    <label class="search insideSearch" ${line.originals.length<7?'hidden':''}>${icon('search',15)}<input type="search" id="bundleQuery" placeholder="按年份、文件或路径查找"></label>
    <div id="bundleRows"></div></div>`;
  const search=$('#bundleQuery'),rows=$('#bundleRows');
  function filterRows(){
    const q=search.value.toLowerCase().trim().replaceAll('\\','/');
    const matches=id=>{
      const n=items.get(id);
      return n&&[n.name,filePath(n),n.device].some(v=>v?.toLowerCase().replaceAll('\\','/').includes(q));
    };
    const edges=q?line.originals.filter(e=>matches(e.src)||matches(e.dst)):line.originals;
    let start=0;
    rows.replaceChildren();
    function more(){
      rows.querySelector('.more')?.remove();
      const next=edges.slice(start,start+60);
      start+=next.length;
      rows.insertAdjacentHTML('beforeend',edgeList(next));
      if(start<edges.length){
        rows.insertAdjacentHTML('beforeend',`<button class="plain more wide">更多关系 · 余 ${edges.length-start} 条</button>`);
        rows.querySelector('.more').onclick=more;
      }else if(!start)rows.innerHTML='<p class="empty">没有匹配的关系</p>';
    }
    more();
  }
  search.oninput=filterRows;
  filterRows();
}
function ruleDialog(){
  const scopes=new Map();
  function describe(key) {
    const [device,remote,folder,kind,ext,span]=JSON.parse(key);
    return [device,remote?'远端':'',folder||'项目根目录',kinds[kind][0],ext,span?span+1+' 年区间':''].filter(Boolean).join(' · ');
  }
  for(const candidate of catalog.available) {
    const key=candidate.scope;
    scopes.set(key,(scopes.get(key)||0)+1);
  }
  const keys=[...scopes.keys()].filter(key=>scopes.get(key)>1);
  const rules=db.stacks.rules||[];
  modal('年度文件命名规则',`
    <p>只在选定的设备、目录、类型和格式内匹配。使用文件名开头或结尾的固定文字，不含扩展名。后续新增年份会自动加入。</p>
    ${rules.map((r,i)=>`<div class="ruleLine">
      <span><strong>${esc(r.name)}</strong> · ${esc(r.prefix)}…${esc(r.suffix)}
      <small>${esc(describe(r.scope))} · ${catalog.byId.get(r.id)?.ids.length||0} 个文件</small></span>
      <button type="button" data-remove="${i}">删除规则</button></div>`).join('')}
    ${keys.length?`<label>匹配范围<select name="target">${keys.map((key,i)=>`<option value="${i}">${esc(describe(key))} （${scopes.get(key)}）</option>`).join('')}</select></label>
      <div id="suggestedRules" hidden></div>
      <div class="ruleFields"><label>文件名前缀<input name="prefix" placeholder="例如 工业企业"></label>
      <label>文件名后缀<input name="suffix" placeholder="例如 合作网络"></label></div>
      <label>堆叠名称<input name="name" required maxlength="120" placeholder="例如 历年企业合作网络"></label>
      <p>按手动堆叠、已有规则、本次规则、自动识别的顺序处理。同年冲突不会纳入此规则。</p>
      <div id="preview"></div>`:'<p>暂无未被手动分组或规则占用的同目录年度文件。仍可使用手动堆叠。</p>'}`,keys.length?'rule':'','保存规则',true);
  dialog.querySelectorAll('[data-remove]').forEach(button=>button.onclick=async()=>{
    const i=Number(button.dataset.remove);
    showStacks(await api('stack',{op:'unrule',id:rules[i].id}));
    ruleDialog();
  });
  if(!keys.length) return;
  const form=$('dialog form');
  const {target:scope,prefix,suffix,name}=form.elements;
  const current=catalog.byId.get(selected)?.ids[0];
  const preferred=keys.indexOf(catalog.available.find(n=>n.id===current)?.scope);
  if(preferred>=0) scope.value=String(preferred);
  let suggestedName='';
  function suggestions(){
    const box=$('#suggestedRules');
    const choices=suggestPatterns(catalog.available,keys[Number(scope.value)]);
    box.hidden=!choices.length;
    box.innerHTML='<small>试用相似名称</small>'+choices.map((r,i)=>
      `<button class="plain" type="button" data-choice="${i}">${esc(r.prefix)}…${esc(r.suffix)} · ${r.count}</button>`).join('');
    box.onclick=e=>{
      const rule=choices[e.target.dataset.choice];
      if(!rule) return;
      prefix.value=rule.prefix;suffix.value=rule.suffix;
      if(!name.value||name.value===suggestedName) name.value=suggestedName=rule.prefix||rule.suffix;
      preview();
    };
  }
  function preview(){
    const values=Object.fromEntries(new FormData(form));
    const rule={...values,scope:keys[Number(values.target)]};
    if(!rule.prefix.trim()&&!rule.suffix.trim()) {
      $('#preview').innerHTML='<small>填写前缀或后缀后，可在这里核对匹配的文件。</small>';
      return {rule,matches:[]};
    }
    const {matches,conflicts}=patternMatches(catalog.available,rule);
    $('#preview').innerHTML=`<strong>预览 · ${matches.length} 个文件</strong>
      ${conflicts.length?`<p>年份冲突，已跳过 ${esc(conflicts.join('、'))}</p>`:''}
      <div>${matches.map(m=>`<div>${esc(m.year)}　${esc(filePath(items.get(m.id)))}</div>`).join('')}</div>`;
    return {rule,matches};
  }
  scope.onchange=suggestions;
  form.oninput=preview;suggestions();preview();
  form.onsubmit=async e=>{
    e.preventDefault();
    const {rule,matches}=preview();
    if(matches.length<2||new Set(matches.map(n=>baseRanks.get(n.id))).size===matches.length){
      $('#error').textContent='需要至少两个同层级、不同年份的文件才能形成堆叠';return;
    }
    try {
      const state=await api('stack',{op:'rule',...rule});
      selected=state.rules.at(-1).id;
      dialog.close();showStacks(state);
    }catch(err){$('#error').textContent=err.message;}
  };
}
function manualDialog(initial) {
  const editing=initial?.manual;
  const reserved=new Set(db.stacks.groups.filter(g=>g.id!==initial?.id).flatMap(g=>g.ids));
  const files=db.nodes.filter(n=>filePath(n)&&!reserved.has(n.id));
  const chosen=new Set(initial?.ids||[]);
  if(initial) files.sort((a,b)=>Number(chosen.has(b.id))-Number(chosen.has(a.id)));
  modal(editing?'编辑手动堆叠':'新建手动堆叠',`<label>堆叠名称<input maxlength="120" name="name" required value="${esc(initial?.title)}" placeholder="例如 省级统计年鉴"></label>
    <p>按名称、目录或设备筛选。已加入其他手动堆叠的文件不会重复出现。不同层级分别显示。</p>
    <input type="search" placeholder="查找文件…" id="memberQuery">
    <div class="pickBar"><span id="memberCount"></span>${btn('pickAll','check-check','选中匹配项','plain')+btn('pickNone','x','清空','plain')}</div>
    <div id="memberList"></div>`,'createStack',editing?'保存修改':'创建堆叠',true);
  const count=()=>$('#memberCount').textContent='已选择 '+chosen.size+' 个文件';
  function paint(){
    const q=$('#memberQuery').value.trim().toLowerCase().replaceAll('\\','/');
    const matches=files.filter(n=>fileMatches(n,q));
    $('#memberList').innerHTML=matches.slice(0,300).map(n=>`<label class="pick">
      <input type="checkbox" value="${n.id}" ${chosen.has(n.id)?'checked':''}>
      <span>${esc(n.name)}<small>${esc([n.device,filePath(n)].filter(Boolean).join(' · '))}</small></span>
      <small>L${baseRanks.get(n.id)}</small></label>`).join('')+
      (matches.length>300?`<small>找到 ${matches.length} 项，仅预览前 300 项。可继续缩小范围。</small>`:'');
    $('[data-act=pickAll]').onclick=()=>{matches.forEach(n=>chosen.add(n.id));paint();};
    $('[data-act=pickAll] span').textContent='选中匹配项 ('+matches.length+')';
    count();
  }
  $('#memberQuery').oninput=paint;
  $('#memberList').onchange=e=>{
    const box=e.target;
    if(box.checked)chosen.add(box.value);else chosen.delete(box.value);
    count();
  };
  $('[data-act=pickNone]').onclick=()=>{chosen.clear();paint();};
  $('dialog form').onsubmit=async e=>{
    e.preventDefault();
    if(chosen.size<2) {$('#error').textContent='请至少选择两个文件';return;}
    const ranks=new Set([...chosen].map(id=>baseRanks.get(id)));
    if(ranks.size===chosen.size){$('#error').textContent='至少两个成员应在同一层，以免跨层折叠数据依赖';return;}
    try {
      const state=await api('stack',{op:editing?'update':'create',id:editing?initial.id:undefined,
        name:$('dialog input[name=name]').value,ids:[...chosen]});
      dialog.close();
      selected=editing?initial.id:state.groups.at(-1).id;
      showStacks(state);
    }catch(err){$('#error').textContent=err.message;}
  };
  paint();
}

function showStacks(state) {
  db.stacks=state;
  catalog=stackIndex(db);
  if(selected&&!catalog.byId.has(selected)&&!items.has(selected)) selected=null;
  trace='';traceRoot=null;
  render(true);
  if(tab==='map'&&selected&&!room) locate(selected);
}
async function stackAction(cmd,arg){
  const g=catalog.byId.get(arg);
  if(cmd==='customStack') return manualDialog(g);
  if(cmd==='autoStack') {
    if(fanState) return closeFan();
    const state=await api('stack',{op:'enable',enabled:!db.stacks.enabled});
    if(tab==='map') flowMode=state.enabled?null:false;
    return showStacks(state);
  }
  if(!g) return;
  if(cmd==='breakStack') {
    modal('解散手动堆叠',`<p>解散「${esc(g.title)}」后，文件将重新参与年度识别。文件、关系和笔记不会被删除。</p>`,'breakStack','解散');
    $('dialog form').onsubmit=async e=>{
      e.preventDefault();
      const state=await api('stack',{op:'remove',id:g.key});
      dialog.close();showStacks(state);
    };
  }
  if(cmd==='toggleStack'){
    return openFan(g,document.activeElement);
  }
  if(cmd==='findStack'){
    tab='map';query=filter=deviceFilter=trace='';flowMode=false;traceRoot=null;
    useModules=false;selected=g.id;render(true);
  }
}
