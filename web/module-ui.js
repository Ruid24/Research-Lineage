'use strict';
// Module membership belongs to the project. Zoom and open frames belong to this view.
let useModules=false,moduleFrames=[],moduleLevels=new Map(),owners=new Map();
const inModules=()=>tab==='map'&&useModules&&!trace&&!!db?.modules?.length;
const getModule=id=>db.modules.find(m=>m.id===id);
const moduleOwner=nid=>owners.get(nid)||'unassigned';
function syncModules(fresh=false) {
  db.modules??=[];
  owners=new Map(db.modules.flatMap(m=>m.ids.map(id=>[id,m.id])));
  if(fresh){
    useModules=!!db.modules.length;
    moduleLevels.clear();offsets.clear();clearPicking();
  }
  if(!db.modules.length)useModules=false;
  for(const id of moduleLevels.keys())if(!getModule(id)&&id!=='unassigned')moduleLevels.delete(id);
  for(const id of picked)if(!items.has(id))picked.delete(id);
}
function moduleColor(id){
  if(id==='unassigned')return '#8090a8';
  const colors=['#277aeb','#0d9983','#8662d9','#cc7c2d','#348bb5','#d05a83','#5575db','#279eac'];
  return colors[Math.max(0,db.modules.findIndex(m=>m.id===id))%colors.length];
}
function moduleFacts(nodes) {
  const scripts=nodes.filter(n=>n.kind==='script').length;
  return nodes.length+' 项'+(scripts?' · '+scripts+' 个脚本':'');
}
function moduleMarkup(n,p) {
  const id=n.moduleId;
  return `<button class="node moduleCard" data-id="${n.id}" style="--tone:${moduleColor(id)};left:${p.x-graph.cardWidth/2}px;top:${p.y-H/2}px"
    title="${esc(n.name)} · 单击展开，拖动调整位置">
    <span class="moduleIcon">${icon('box',21)}</span>
    <span class="nodeText"><strong>${esc(n.name)}</strong><small>${esc(moduleFacts(n.members))}</small></span>
    <span class="moduleArrow">${icon('chevron-down',16)}</span></button>`;
}
function moduleFramesMarkup(){
  return moduleFrames.map(f=>`<div class="moduleFrame" data-frame="${f.id}"
    style="--tone:${moduleColor(f.id)};left:${f.left}px;top:${f.top}px;width:${f.width}px;height:${f.height}px">
    <div class="moduleBar">${btn('foldModule:'+f.id,'chevrons-up','','plain','收起模块')}
    <strong title="${esc(f.name)}">${esc(f.name)}</strong><small>${f.count} 项</small>
    <div class="spacer"></div>
    ${btn('stepModule:'+f.id,moduleLevels.get(f.id)===1?'files':'workflow',moduleLevels.get(f.id)===1?'文件':'分层','plain','切换模块内的文件或分层摘要')}
    ${f.id==='unassigned'?'':btn('editModule:'+f.id,'pencil','','plain','编辑模块名称和成员')}</div>
  </div>`).join('');
}
function moduleRail(){
  const entries=[...db.modules];
  const count=db.nodes.length-owners.size;
  if(count>0)entries.push({id:'unassigned',name:'未分组',count});
  $('#railMore').innerHTML=`<div class="eyebrow">模块导航</div><div class="stages">`+
    entries.map(m=>`<button class="stage ${moduleLevels.has(m.id)?'at':''}" data-act="revealModule:${m.id}" title="${esc(m.name)} · 定位并展开">
      <i style="background:${moduleColor(m.id)}"></i><span>${esc(m.name)}</span><b>${m.count||m.ids.length}</b></button>`).join('')+'</div>';
}
function moduleList() {
  const groups=db.modules.filter(m=>match(m)||m.ids.some(id=>match(items.get(id))));
  const unassigned=db.nodes.length-owners.size;
  return `<div class="listTitle"><h2>项目模块 <small>${groups.length} 组 · ${unassigned} 项未分组</small></h2>
    ${db.modules.length?btn('moduleView','workflow','模块关系','blue'):''}</div>
    <p class="hint">将处理脚本和输入、输出放入同一模块。可跨目录、设备和层级。扫描更新会保留已有模块及成员。</p>`+
    (groups.map(m=>{
      const set=new Set(m.ids);
      const incoming=db.edges.filter(e=>!set.has(e.src)&&set.has(e.dst)).length;
      const outgoing=db.edges.filter(e=>set.has(e.src)&&!set.has(e.dst)).length;
      return `<div class="row modRow" style="--tone:${moduleColor(m.id)}">
        <button class="contents plain" data-act="revealModule:${m.id}">
          <span class="moduleIcon">${icon('box',20)}</span><span><strong>${esc(m.name)}</strong>
          <small>${moduleFacts(m.ids.map(id=>items.get(id)))} · ${incoming} 条输入关系 · ${outgoing} 条输出关系</small></span></button>
        ${btn('editModule:'+m.id,'pencil','编辑','plain')}
        ${btn('removeModule:'+m.id,'ungroup','解散','plain')}</div>`;
    }).join('')||'<p class="empty">还没有匹配的模块。可新建模块，或回到画布框选几个节点后成组。</p>');
}
function wantModuleView() {
  if(!db.modules.length)return moduleEditor();
  useModules=true;flowMode=false;tab='map';selected=null;
  trace=query=filter=deviceFilter='';traceRoot=null;moduleLevels.clear();
  clearPicking();render(true);
}
function changeModule(id,level,focusId=null) {
  const was=inModules();
  let anchor=was?graph.boxes.get(id):null;
  const oldFrame=was&&moduleFrames.find(f=>f.id===id);
  const at=anchor?{x:anchor.x*scale+dx,y:anchor.y*scale+dy}:
    oldFrame?{x:(oldFrame.left+oldFrame.width/2)*scale+dx,y:oldFrame.top*scale+dy+24}:null;
  tab='map';useModules=true;flowMode=false;trace='';traceRoot=null;
  selected=null;sub='note';query=filter=deviceFilter='';
  if(level)moduleLevels.set(id,level);else moduleLevels.delete(id);
  const old=was?previousPositions():null;
  render(false);
  const f=moduleFrames.find(f=>f.id===id),box=graph.boxes.get(id);
  if(!level&&!moduleLevels.size)fitView();
  else if(f||box){
    const width=f?.width||graph.cardWidth,height=f?.height||H;
    const x=f?f.left+f.width/2:box.x;
    const y=f?f.top:box.y-H/2;
    const w=canvas.clientWidth,h=canvas.clientHeight;
    scale=level===1?Math.max(.78,Math.min(1,(w-64)/width,(h-64)/height)):
      level===2?Math.max(.83,Math.min(1,(w-64)/width)):Math.min(1,scale);
    const clamp=(v,bound,mid)=>Math.min(mid+Math.max(0,bound),Math.max(mid-Math.max(0,bound),v));
    dx=clamp(at?.x??w/2,(w-width*scale)/2-25,w/2)-x*scale;
    const targetY=at?.y??h/2;
    dy=height*scale>h-70?26-y*scale:clamp(targetY,(h-height*scale)/2-36,h/2)-(y+height/2)*scale;
    transform();
  } else fitView();
  if(focusId){locate(focusId);select(focusId);return;}
  moveCards(old);
  const frame=world.querySelector('[data-frame="'+id+'"]');
  if(frame)animateUI(frame,[{opacity:0,transform:'scale(.77)'},{opacity:1,transform:'scale(1)'}],355);
  zoomLock=performance.now()+400;
}
function moduleZoom(factor,x,y){
  const id=zoomTarget(x,y),n=graph.boxes.get(id)?.node;
  if(!n)return false;
  const mid=n.moduleId,level=moduleLevels.get(mid)||0;
  if(performance.now()<zoomLock)return factor<1?moduleLevels.size&&scale*factor<.68:level<2&&scale*factor>1.24;
  if(factor>1&&level<2&&scale*factor>1.24){
    changeModule(mid,level+1);
    return true;
  }
  if(factor<1&&moduleLevels.size&&scale*factor<.68){
    const target=level?mid:[...moduleLevels.keys()].at(-1);
    changeModule(target,moduleLevels.get(target)-1);
    return true;
  }
  return false;
}
function afterModuleSave(modules){
  db.modules=modules;syncModules();
  clearPicking();selected=null;moduleLevels.clear();
  if(tab==='modules')render();
  else if(db.modules.length)wantModuleView();
  else {useModules=false;resetLevel();render(true);}
}
function moduleEditor(existing=null,initial=[...picked]) {
  const ids=new Set(existing?.ids||initial);
  const files=[...db.nodes].sort((a,b)=>Number(ids.has(b.id))-Number(ids.has(a.id)));
  modal(existing?'编辑模块':'新建模块',`<label>模块名称<input name="name" maxlength="100" autocomplete="off" required placeholder="例如 专利清洗与匹配" value="${esc(existing?.name)}"></label>
    <div class="moduleSearch"><input type="search" id="moduleQuery" placeholder="按文件、目录、类型或设备筛选">
    ${btn('includeIO','git-branch','加入脚本的输入输出','blue','加入所选脚本直接读取或生成的文件')}</div>
    <div class="pickBar"><span id="moduleCount"></span>
      ${btn('onlyPicked','check','只看已选','plain')+btn('allMatches','check-check','全选匹配项','plain')+btn('clearMatches','x','取消匹配项','plain')}</div>
    <div id="moduleFiles"></div><p id="moduleFeedback" aria-live="polite"></p>
    <p id="moduleWarning"></p><label class="replaceDevice" id="transfer" hidden><input type="checkbox" name="confirmMove">确认将以上成员从原模块移入新模块，移空的模块自动解散</label>
    <p>模块仅记录成员归属，不会移动磁盘文件。更新扫描后新文件先留在「未分组」。</p>`,'modules',existing?'保存修改':'创建模块',true);
  const form=$('dialog form'),search=$('#moduleQuery'),panel=$('#moduleFiles');
  const available=n=>!existing||!owners.has(n.id)||owners.get(n.id)===existing.id;
  let only=false,matches=[];
  function counts(){
    $('#moduleFeedback').textContent='';$('#error').textContent='';
    $('#moduleCount').textContent='已选 '+ids.size+' 项';
    const conflicts=[...ids].filter(id=>owners.has(id)&&owners.get(id)!==existing?.id);
    $('#transfer').hidden=!conflicts.length;
    $('#moduleWarning').textContent=conflicts.length?conflicts.length+' 项已属于 '+[...new Set(conflicts.map(id=>getModule(owners.get(id)).name))].join('、'):
      existing?'已归属其他模块的文件可在画布多选后用「移入模块」调整。':'';
    form.elements.confirmMove.checked=false;
  }
  function paint(){
    const q=search.value.trim().toLowerCase().replaceAll('\\','/');
    matches=files.filter(n=>available(n)&&(!only||ids.has(n.id))&&fileMatches(n,q));
    panel.replaceChildren();
    let start=0;
    function more(){
      panel.querySelector('.more')?.remove();
      const page=matches.slice(start,start+120);
      panel.insertAdjacentHTML('beforeend',page.map(n=>`<label class="pick">
        <input type="checkbox" value="${n.id}" ${ids.has(n.id)?'checked':''}>
        <span>${esc(n.name)}<small>${esc([n.device,filePath(n)].filter(Boolean).join(' · '))}</small></span>
        <small>${esc(getModule(owners.get(n.id))?.name||kinds[n.kind][0])}</small></label>`).join(''));
      start+=page.length;
      if(start<matches.length){
        panel.insertAdjacentHTML('beforeend','<button type="button" class="more wide plain">再显示 120 项</button>');
        panel.querySelector('.more').onclick=more;
      }
      if(!start)panel.innerHTML='<p class="empty">没有匹配的文件</p>';
    }
    more();counts();panel.scrollTop=0;
    $('[data-act=allMatches] span').textContent='全选匹配项 ('+matches.length+')';
  }
  search.oninput=paint;
  panel.onchange=e=>{
    if(e.target.checked)ids.add(e.target.value);else ids.delete(e.target.value);
    counts();
  };
  $('[data-act=onlyPicked]').onclick=e=>{only=!only;e.currentTarget.classList.toggle('activeTool',only);paint();};
  $('[data-act=allMatches]').onclick=()=>{matches.forEach(n=>ids.add(n.id));paint();};
  $('[data-act=clearMatches]').onclick=()=>{matches.forEach(n=>ids.delete(n.id));paint();};
  $('[data-act=includeIO]').onclick=()=>{
    const scripts=new Set([...ids].filter(id=>items.get(id)?.kind==='script'));
    if(!scripts.size){$('#error').textContent='请先勾选一个或多个脚本';return;}
    const before=ids.size;
    for(const e of db.edges){
      const id=e.type==='input'&&scripts.has(e.dst)?e.src:e.type==='output'&&scripts.has(e.src)?e.dst:null;
      if(id&&available(items.get(id)))ids.add(id);
    }
    only=true;search.value='';$('[data-act=onlyPicked]').classList.add('activeTool');paint();
    $('#moduleFeedback').textContent='加入 '+(ids.size-before)+' 项直接关联，请核对清单';
  };
  paint();
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!ids.size){$('#error').textContent='请选择至少一个节点';return;}
    if(!$('#transfer').hidden&&!form.elements.confirmMove.checked){$('#error').textContent='请先确认已分组成员的转移';return;}
    const op=existing?'update':$('#transfer').hidden?'create':'move';
    try{
      const result=await api('module',{op,name:form.elements.name.value,id:existing?.id,ids:[...ids]});
      dialog.close();afterModuleSave(result);toast('模块已保存');
    }catch(err){$('#error').textContent=err.message;}
  };
}
function moveDialog(){
  if(!picked.size||!db.modules.length)return;
  modal('移入已有模块',`<p>已选 ${picked.size} 项。原模块中对应的成员会移出，移空的模块会自动解散，文件和关系保持不变。</p>
    <label>目标模块<select name="target">${db.modules.map(m=>`<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select></label>`,'move','确认移入');
  $('dialog form').onsubmit=async e=>{
    e.preventDefault();
    try{
      const result=await api('module',{op:'move',id:e.target.elements.target.value,ids:[...picked]});
      dialog.close();afterModuleSave(result);
    }catch(err){$('#error').textContent=err.message;}
  };
}
function removeModule(m){
  modal('解散模块',`<p>解散「${esc(m.name)}」后，${m.ids.length} 个成员将恢复为未分组。文件、关系和笔记都会保留。</p>`,'removeModule','解散');
  $('dialog form').onsubmit=async e=>{
    e.preventDefault();
    try{
      const result=await api('module',{op:'remove',id:m.id});
      dialog.close();afterModuleSave(result);
    }catch(err){$('#error').textContent=err.message;}
  };
}
