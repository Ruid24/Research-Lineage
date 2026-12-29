'use strict';
// The overview is computed from original edges, not from the stacked drawing.
let flowMode=null,flowLimit=4,traceMembers=[],returnFlow=false,zoomLock=0;
const availableColumns=()=>Math.min(5,Math.max(2,Math.floor($('main').clientWidth/208)));
function resetLevel() {
  flowMode=null;
  flowLimit=availableColumns();
}
function flowProjection(nodes,edges,ranks,stacks) {
  const flow=buildOverview(nodes,edges,ranks,flowLimit);
  const cards=new Map(),aliases=new Map(),bundles=new Map(),remap=new Map();
  const shown=flow.rows.flat().map(g=>{
    const first=g.members[0],stack=stacks.cards.get(stacks.aliases.get(first.id));
    let card;
    if(g.members.length===1) card=first;
    else if(stack&&g.members.length===stack.members.length&&g.members.every(n=>stacks.aliases.get(n.id)===stack.id))card=stack;
    else card={...g,name:g.title,aggregate:true};
    remap.set(g.id,card.id);ranks.set(card.id,g.rank);
    if(card.members){
      cards.set(card.id,card);
      for(const m of card.members) aliases.set(m.id,card.id);
    }
    return card;
  });
  const lines=flow.links.map(l=>{
    const {originals,type}=l,src=remap.get(l.src),dst=remap.get(l.dst);
    if(originals.length===1)return {...originals[0],src,dst,originals};
    const id='flow'+l.src+'to'+l.dst;
    const line={id,src,dst,type,originals,review:originals.some(e=>e.review==='pending')?'pending':'confirmed'};
    bundles.set(id,line);
    return line;
  });
  return {nodes:shown,edges:lines,aliases,cards,bundles,ranks};
}
function aggregateMarkup(n,p,width) {
  const total=n.members.length;
  const alerts=n.members.filter(issue).length;
  const types=n.kinds.map(k=>kinds[k][0]);
  const secondary=alerts?alerts+' 项需核查':n.kinds.length===1&&n.title!==types[0]?types[0]:n.device||types.join('、');
  return `<button class="node aggregate ${alerts?'warn':''}" data-id="${n.id}"
    style="left:${p.x-width/2}px;top:${p.y-H/2}px" title="${esc(n.title)} · ${total} 项 · 查看分支">
    ${chip(n.kind)}<span class="nodeText"><strong>${esc(n.title)}</strong><small>${esc(secondary)}</small></span>
    <span class="flowCount">${total}</span></button>`;
}
function focusFile(id) {
  const n=items.get(id);
  if(!n?.kind||!connected.has(id))return select(id,true);
  if(!trace)returnFlow=flowMode;
  tab='map';query=filter=deviceFilter='';trace='chain';traceRoot=id;selected=null;
  sub='note';flowMode=null;render(true);locate(id);
}
function inspectFlow(card) {
  const lines=links.filter(l=>l.src===card.id||l.dst===card.id);
  const incoming=lines.filter(l=>l.dst===card.id),outgoing=lines.filter(l=>l.src===card.id);
  const groups=new Map();
  for(const m of card.members) {
    const g=catalog.byMember.get(m.id);
    if(g)groups.set(g.id,g);
  }
  const neighbors=(label,arcs,up)=>arcs.length?`<h4>${label}</h4>`+arcs.map(l=>{
    const neighbor=graph.boxes.get(up?l.src:l.dst).node;
    return `<button class="ref flowRef" data-id="${neighbor.id}">${icon(up?'arrow-up':'arrow-down',15)}
      <span>${esc(neighbor.name)}</span><small>${l.originals.length} 条关系</small>${icon('chevron-right',14)}</button>`;
  }).join(''):'';
  aside.innerHTML=`<div class="asideHead"><h3>分支详情</h3><div class="spacer"></div>${btn('close','x','','plain','关闭')}</div>
    <div class="scroll"><div class="info"><div class="identity">${chip(card.kind)}
    <div><h2>${esc(card.title)}</h2><small>L${card.rank} · ${card.members.length} 项 · ${esc(card.device||'按分支归纳')}</small></div></div>
    ${inModules()?btn('stepModule:'+card.moduleId,'files','在模块内展开文件','wide blue'):''}
    ${btn('branch','git-branch','查看这组文件和直接关联','wide blue')}
    ${neighbors('来自',incoming,true)}${neighbors('流向',outgoing,false)}
    ${card.internal.length?`<details><summary>组内关系 · ${card.internal.length}</summary>${edgeList(card.internal)}</details>`:''}
    ${groups.size?'<h4>文件堆叠</h4>'+[...groups.values()].map(g=>btn('toggleStack:'+g.key,'layers',esc(g.title)+' · '+g.ids.length,'wide stackLink')).join(''):''}
    <h4>选择文件查看完整路径</h4>
    <label class="search insideSearch">${icon('search',15)}<input id="groupQuery" type="search" placeholder="搜索这组文件"></label>
    <div id="groupMembers"></div></div></div>`;
  const search=$('#groupQuery');
  function filterMembers() {
    const q=search.value.toLowerCase().trim();
    const matches=card.members.filter(n=>!q||catalog.containsYear(n.id,q)||[n.name,filePath(n),n.device].some(v=>v?.toLowerCase().includes(q)));
    const panel=$('#groupMembers');
    panel.replaceChildren();
    let offset=0;
    function more(){
      panel.querySelector('.more')?.remove();
      const page=matches.slice(offset,offset+60);
      panel.insertAdjacentHTML('beforeend',page.map(n=>`<button data-act="chain:${n.id}" class="member">
        ${icon(kinds[n.kind][1],16)}<span>${esc(n.name)}<small>${esc(filePath(n)||n.device)}</small></span>${icon('chevron-right',14)}</button>`).join(''));
      offset+=page.length;
      if(offset<matches.length) {
        panel.insertAdjacentHTML('beforeend',`<button class="more wide plain">更多文件 · 余 ${matches.length-offset} 项</button>`);
        panel.querySelector('.more').onclick=more;
      }else if(!offset)panel.innerHTML='<p class="empty">没有匹配的文件</p>';
    }
    more();
  }
  search.oninput=filterMembers;
  filterMembers();
}
function switchLevel(flow,anchor) {
  if(inModules())selected=null;
  useModules=false;
  const card=projection?.cards.get(anchor||selected);
  const focus=card?.members[0]?.id||anchor||selected;
  selected=null;
  flowMode=flow;
  if(flow)flowLimit=availableColumns();
  render(true);
  if(focus)locate(focus);
  zoomLock=performance.now()+380;
}
function levelControls() {
  return `<div class="levels">
    ${btn('moduleView','box','模块',inModules()?'current':'','按自定义模块查看文件关系')}
    ${btn('overview','workflow','总览',flowMode?'current':'','按数据流和类型概括各层')}
    ${btn('read','files','文件',!flowMode&&!inModules()?'current':'','按原文件阅读')}</div>`;
}
// Zooming into an overview card follows the group beneath the pointer.
function zoomTarget(x,y) {
  const X=(x-dx)/scale,Y=(y-dy)/scale;
  let nearest,distance=Infinity;
  for(const box of graph.boxes.values()){
    const d=(X-box.x)**2+(Y-box.y)**2;
    if(d<distance){nearest=box.id;distance=d;}
  }
  return nearest;
}
function showBranch(card) {
  if(!card?.aggregate)return;
  if(!trace)returnFlow=flowMode;
  traceMembers=card.members.map(n=>n.id);
  trace='branch';traceRoot=traceMembers[0];flowMode=false;selected=null;
  query=filter=deviceFilter='';
  render(true);locate(traceRoot);
}
