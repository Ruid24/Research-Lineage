'use strict';
// The full graph stays in memory. Draw every connection with two nearby
// endpoints, and replace large offscreen fans with an exact count on the hub.
function nearEdges(edges,shown,keep){
  const fans=new Map();
  for(const e of edges){
    if(e===keep||shown.has(e.src)===shown.has(e.dst))continue;
    const id=shown.has(e.src)?e.src:e.dst;
    if(!fans.has(id))fans.set(id,{count:0,incoming:0,outgoing:0});
    const fan=fans.get(id);
    fan.count++;
    fan[id===e.src?'outgoing':'incoming']+=e.originals.length;
  }
  for(const [id,fan] of fans)if(fan.count<=12)fans.delete(id);
  const drawn=edges.filter(e=>{
    if(e===keep)return true;
    const start=shown.has(e.src),end=shown.has(e.dst);
    return start&&end||start&&!fans.has(e.src)||end&&!fans.has(e.dst);
  });
  return {drawn,fans};
}

function paintFans(fans) {
  for(const el of nodeEls){
    const id=el.dataset.id,fan=fans.get(id);
    if(!fan)continue;
    const list=[];
    if(fan.incoming)list.push(fan.incoming.toLocaleString()+' 入');
    if(fan.outgoing)list.push(fan.outgoing.toLocaleString()+' 出');
    const title='视野外的关系 · '+list.join(' · ')+'，点击查看';
    el.title+=' · '+title;
    const tag=document.createElement('span');
    tag.className='farCount';
    tag.title=title;
    tag.textContent='视野外 '+list.join(' · ');
    tag.dataset.act='farEdges:'+id;
    el.appendChild(tag);
  }
}
function showAllRelations(id){
  const n=graph.boxes.get(id)?.node;
  if(!n)return;
  if(n.isModule)return changeModule(id,1);
  if(n.group)return select(n.group.id);
  select(id,false,null,n.kind!=='run'&&!n.aggregate?'edges':'note');
  showDetailSection();
  aside.querySelector('#relationQuery')?.focus({preventScroll:true});
}
function showDetailSection(){
  // Keep the section the user just opened above the fold, even on a laptop.
  const body=aside.querySelector('.scroll'),nav=aside.querySelector('.subnav');
  if(!body||!nav)return;
  body.scrollTop=nav.offsetTop;
}

let currentList=null;
new ResizeObserver(()=>currentList?.render?.()).observe(document.querySelector('#list'));
function leaveList(){
  const el=$('#list');
  currentList=null;el.onscroll=null;el.replaceChildren();
}
function showRows(rows,markup,empty){
  const el=$('#list');
  const key=JSON.stringify([db.root,tab,query,filter,deviceFilter]);
  const scroll=currentList?.key===key?el.scrollTop:0;
  const pickAll=tab==='nodes'&&rows.length?
    btn('selectMatches','check-check','选中全部匹配项','plain','选中当前筛选的全部节点，包括滚动区域外的节点'):'';
  const head=`<div class="listTitle"><h2>${tabs[tab][0]} <small>${rows.length.toLocaleString()}</small></h2>${pickAll}</div>`;
  el.onscroll=null;
  currentList={key,rows};
  if(rows.length<=120){
    el.innerHTML=head+(rows.map(markup).join('')||`<p class="empty">${empty}</p>`);
    el.scrollTop=scroll;
    if(tab==='nodes')markPicked();
    return;
  }
  const height=68;
  el.innerHTML=head+`<div class="longList" style="height:${height*rows.length}px;--row-height:${height}px"><div></div></div>`;
  const space=el.querySelector('.longList'),segment=space.firstElementChild;
  let start=-1,end=-1;
  const render=()=>{
    const first=Math.max(0,Math.floor((el.getBoundingClientRect().top-space.getBoundingClientRect().top)/height));
    const last=first+Math.ceil(el.clientHeight/height)+1;
    if(start>=0&&first>=start+4&&last<=end-4)return;
    const a=Math.max(0,first-13),b=Math.min(rows.length,last+13);
    if(a===start&&b===end)return;
    start=a;end=b;
    segment.style.top=start*height+'px';
    segment.innerHTML=rows.slice(start,end).map(markup).join('');
    if(tab==='nodes')markPicked();
  };
  el.scrollTop=scroll;
  el.onscroll=currentList.render=render;
  render();
}
function pickMatchingRows(){
  if(tab!=='nodes'||!currentList)return;
  for(const n of currentList.rows)picked.add(n.id);
  markPicked();
}

// Short lists keep their original compact controls. Large relationship sets
// can be narrowed by direction, filename, folder, year and device.
function relationRow(e,id){
  return `<div class="relation"><button class="plain" data-id="${e.id}">${e.dst===id?'来自':'指向'} · ${types[e.type]} ${e.review==='pending'?' · 待核实':''}${icon('chevron-right',14)}</button>${ref(e.dst===id?e.src:e.dst)}</div>`;
}
function relationPanel(edges,id){
  const parent=$('#relationList');
  if(!parent)return;
  if(edges.length<=40){
    parent.innerHTML=edges.map(e=>relationRow(e,id)).join('');
    return;
  }
  parent.innerHTML=`<div class="relationFilters"><select id="relationSide" aria-label="关系方向">
    <option value="">全部</option><option value="in">来自</option><option value="out">指向</option></select>
    <input type="search" id="relationQuery" placeholder="文件、年份、路径或设备" aria-label="查找关联文件"></div>
    <small id="relationCount" aria-live="polite"></small><div id="relationRows"></div>`;
  const input=$('#relationQuery'),side=$('#relationSide'),rows=$('#relationRows');
  function filter(){
    const q=input.value.trim().toLowerCase().replaceAll('\\','/');
    const matches=edges.filter(e=>{
      const inbound=e.dst===id;
      if(side.value&&(side.value==='in')!==inbound)return false;
      if(!q)return true;
      const n=items.get(inbound?e.src:e.dst);
      return catalog.containsYear(n.id,q)||[n.name,filePath(n),n.device,types[e.type]].some(v=>v?.toLowerCase().replaceAll('\\','/').includes(q));
    });
    $('#relationCount').textContent=matches.length.toLocaleString()+' 条匹配 · 共 '+edges.length.toLocaleString()+' 条';
    rows.replaceChildren();
    let first=0;
    function more(){
      rows.querySelector('.more')?.remove();
      const part=matches.slice(first,first+40);
      rows.insertAdjacentHTML('beforeend',part.map(e=>relationRow(e,id)).join(''));
      first+=part.length;
      if(first<matches.length){
        rows.insertAdjacentHTML('beforeend',`<button class="plain more wide">更多关系 · 余 ${matches.length-first} 条</button>`);
        rows.querySelector('.more').onclick=more;
      }else if(!first)rows.innerHTML='<p class="empty">没有匹配的关联文件</p>';
    }
    more();
  }
  input.oninput=side.onchange=filter;
  filter();
}
