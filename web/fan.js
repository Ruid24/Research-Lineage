'use strict';
// Transient stack browser. File identities and the canvas layout stay intact.
let fanState=null;
const motionOK=()=>!window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut='cubic-bezier(.18,.86,.22,1)';
function animateUI(el,frames,duration=285,easing=easeOut) {
  if(!motionOK()||!el?.animate) return;
  return el.animate(frames,{duration,easing});
}
function openFan(group,origin,card=null) {
  if(fanState) {closeFan();return;}
  const prior=selected;
  if(tab!=='map'){
    tab='map';useModules=false;flowMode=false;trace='';selected=group.id;render(true);
  }
  clearRoom(false);aside.hidden=true;selected=null;revision++;
  const root=$('#fan');
  const members=card?.members||group.members;
  const yearById=new Map(group.ids.map((id,i)=>[id,group.years[i]]));
  const rows=members.map((n,i)=>({n,tag:yearById.get(n.id)||String(i+1).padStart(2,'0')}));
  const control=$('[data-act="autoStack"]');
  const state=fanState={origin,control,group,rows,all:rows,start:0,at:0,old:control?.innerHTML,oldTitle:control?.title};
  if(control){
    control.innerHTML=icon('fold-vertical')+'<span>收起堆叠</span>';
    control.title='收起堆叠';control.setAttribute('aria-label',control.title);
    control.classList.add('browsing');
  }
  root.getAnimations({subtree:true}).forEach(a=>a.cancel());
  root.hidden=false;
  root.style.cssText='width:'+Math.min(canvas.clientWidth-24,399)+'px;height:auto';
  root.innerHTML=`<div class="fanPanel" role="region" aria-label="翻阅堆叠">
    <div class="fanHead">${chip(members[0].kind)}<div><strong>${esc(group.title)}</strong><small>${members.length} 个文件${members.length!==group.ids.length?' · 当前层':''} · ${esc(periodLabel(card?.years||group.years)||'手动堆叠')}</small></div>
      <button class="plain" type="button" id="fanClose" aria-label="收起堆叠" title="收起堆叠 (Esc)">${icon('x',18)}</button>
    </div>
    <label class="search" id="fanSearch">${icon('search',15)}<input type="search" aria-label="在堆叠内查找" placeholder="输入年份或文件名" autocomplete="off"></label>
    <div id="fanPool"></div>
    <div class="fanFoot"><button type="button" class="plain" id="fanDetails">${icon('list-tree',15)}全组详情</button>
      <div class="spacer"></div><small aria-live="polite"></small>
      <button class="plain" id="fanPrev" aria-label="上一页">${icon('chevrons-up')}</button>
      <button class="plain" id="fanNext" aria-label="下一页">${icon('chevrons-down')}</button>
    </div></div>`;
  const panel=$('.fanPanel'),pool=$('#fanPool'),input=$('#fanSearch input');
  const inbound=new Map(),outbound=new Map();
  for(const e of db.edges) {
    inbound.set(e.dst,(inbound.get(e.dst)||0)+1);
    outbound.set(e.src,(outbound.get(e.src)||0)+1);
  }
  state.page=Math.max(2,Math.min(7,Math.floor((canvas.clientHeight-320)/44)+1));
  $('#fanSearch').hidden=members.length<=state.page;
  $('#fanPrev').hidden=$('#fanNext').hidden=members.length<=state.page;
  const focus=members.findIndex(n=>n.id===prior);
  if(focus>=0) {state.start=Math.floor(focus/state.page)*state.page;state.at=focus;}
  function lift(at) {
    if(!state.rows[at]) return;
    state.at=at;
    const id=state.rows[at].n.id;
    for(const el of pool.children){
      const idx=Number(el.dataset.pos);
      el.classList.toggle('lifted',idx===at);
      el.classList.toggle('after',idx>at);
      el.setAttribute('aria-selected',String(idx===at));
    }
    if(tab==='map') setHover(id);
  }
  function paint(first=false) {
    const {rows,start,page}=state;
    const batch=rows.slice(start,start+page);
    const reserve=$('#fanSearch').hidden?292:336;
    const step=Math.min(51,Math.max(42,Math.floor((canvas.clientHeight-reserve)/Math.max(1,batch.length-1))));
    pool.style.height=(Math.max(0,batch.length-1)*step+133)+'px';
    pool.innerHTML=batch.map(({n,tag},i)=>{
      const info=[n.device||'未标注',size(n.size),issue(n)].filter(Boolean).join(' · ');
      return `<button type="button" class="slip" data-pos="${start+i}" title="${esc(filePath(n))}" style="--y:${i*step}px;--z:${(i-batch.length+1)*13}px;--pitch:${Math.min(23,12+batch.length-i)}deg;--step:${step}px">
        <span class="sheet"><span class="sheetTop"><strong>${esc(tag)}</strong><span>${esc(n.name)}</span>${icon('chevron-right',15)}</span>
          <span class="sheetMeta">${esc(info)} <span>${inbound.get(n.id)||0} 入 · ${outbound.get(n.id)||0} 出</span></span>
          <small>${esc(filePath(n))}</small></span></button>`;
    }).join('')||'<p class="empty">这一组中没有匹配的文件</p>';
    $('.fanFoot small').textContent=members.length<=page?
      (matchMedia('(hover: hover)').matches?'悬停抽出 · 点击查看':'轻触文件查看详情'):
      rows.length?`${start+1}–${start+batch.length} / ${rows.length}`:'0';
    $('#fanPrev').disabled=start===0;
    $('#fanNext').disabled=start+page>=rows.length;
    pool.querySelectorAll('.slip').forEach((el,i)=>{
      const index=start+i;
      el.onpointerenter=e=>{if(e.pointerType==='mouse'&&performance.now()>state.ready)lift(index);};
      el.onpointermove=e=>{if(e.pointerType==='mouse'&&state.at!==index&&performance.now()>state.ready)lift(index);};
      el.onfocus=()=>lift(index);
      const id=batch[i].n.id;
      el.classList.toggle('picked',picked.has(id));
      el.onclick=e=>{
        if(e.ctrlKey||e.metaKey||e.shiftKey||pickMode){
          if(e.shiftKey&&state.anchor!=null){
            for(const {n} of state.rows.slice(Math.min(index,state.anchor),Math.max(index,state.anchor)+1))picked.add(n.id);
          }else{
            if(picked.has(id))picked.delete(id);else picked.add(id);
            state.anchor=index;
          }
          for(const slip of pool.children)slip.classList.toggle('picked',picked.has(state.rows[slip.dataset.pos].n.id));
          markPicked();return;
        }
        choose(index);
      };
      animateUI(el,[{transform:`translateY(${first?-(i*step*.85):18}px) scale(.9)`,opacity:0},
        {transform:'translateY(0) scale(1)',opacity:1}],(first?360:180)+i*23);
    });
    state.ready=performance.now()+(first?160:70);
    if(batch.length) lift(state.at);
    else if(tab==='map')setHover(null);
  }
  function choose(at) {
    const row=state.rows[at];
    if(!row) return;
    closeFan(false);
    select(row.n.id);
  }
  function move(to) {
    if(!state.rows.length) return;
    const at=Math.max(0,Math.min(state.rows.length-1,to));
    const start=Math.floor(at/state.page)*state.page;
    if(start!==state.start) {state.at=at;state.start=start;paint();}
    else lift(at);
  }
  input.oninput=()=>{
    const q=input.value.trim().toLowerCase();
    state.rows=rows.filter(({n,tag})=>catalog.containsYear(n.id,q)||[tag,n.name,filePath(n),n.device].some(v=>v?.toLowerCase().includes(q)));
    state.anchor=null;state.at=state.start=0;paint();
  };
  $('#fanClose').onclick=()=>closeFan();
  $('#fanDetails').onclick=()=>{closeFan(false);select(group.id);};
  $('#fanPrev').onclick=()=>move(state.start-state.page);
  $('#fanNext').onclick=()=>move(state.start+state.page);
  root.onclick=e=>{if(e.target===root)closeFan();};
  let nextWheel=0,swipe;
  root.onwheel=e=>{
    e.preventDefault();
    if(Math.abs(e.deltaY)<2||performance.now()<nextWheel)return;
    nextWheel=performance.now()+150;move(state.at+Math.sign(e.deltaY));
  };
  pool.ontouchstart=e=>{swipe=e.touches[0].clientY;};
  pool.ontouchend=e=>{
    const diff=swipe-e.changedTouches[0].clientY;
    if(Math.abs(diff)>30){e.preventDefault();move(state.start+Math.sign(diff)*state.page);}
  };
  state.keys=e=>{
    if(e.isComposing)return;
    if(e.key==='Escape') closeFan();
    else if(e.key==='Enter'&&(e.target===input||e.target===panel||e.target.closest('.slip')))choose(state.at);
    else if(e.key==='Tab'){
      const targets=[...panel.querySelectorAll('button:enabled,input')].filter(el=>el.offsetWidth);
      const next=(targets.indexOf(document.activeElement)+(e.shiftKey?-1:1)+targets.length)%targets.length;
      targets[next]?.focus();
    }else{
      const pos={ArrowUp:state.at-1,ArrowDown:state.at+1,PageUp:state.at-state.page,PageDown:state.at+state.page,Home:0,End:state.rows.length-1}[e.key];
      if(pos==null) return;
      move(pos);
    }
    e.preventDefault();
  };
  paint(true);
  positionDetail(true,card?.id||group.id);
  panel.tabIndex=-1;panel.focus({preventScroll:true});
  state.from='scale(.52,.18)';
}
function closeFan(restore=true) {
  if(!fanState)return;
  const state=fanState,root=$('#fan');
  fanState=null;
  if(room?.el===root)clearRoom(restore);
  if(state.control){
    state.control.innerHTML=state.old;state.control.title=state.oldTitle;
    state.control.setAttribute('aria-label',state.oldTitle);
    state.control.classList.remove('browsing');
  }
  if(tab==='map')setHover(null);
  if(restore&&state.origin?.isConnected)state.origin.focus({preventScroll:true});
  const finish=()=>{if(!fanState){root.hidden=true;root.replaceChildren();}};
  root.getAnimations({subtree:true}).forEach(a=>a.cancel());
  if(!restore)return finish();
  root.querySelectorAll('.slip').forEach((el,i)=>animateUI(el,[{transform:'none'},{transform:`translateY(-${i*36}px)`}],190,'cubic-bezier(.6,0,.8,.36)'));
  animateUI($('.fanPanel'),[{transform:'none'},{transform:state.from}],225,'cubic-bezier(.5,.02,.85,.38)');
  const out=animateUI(root,[{opacity:1},{opacity:0}],220,'cubic-bezier(.6,0,.78,.41)');
  if(out) out.onfinish=finish;else finish();
}

// Match cards across a change of scale by the original files they represent.
// A file can therefore move from an annual pile into a branch and back.
function previousPositions() {
  if(!motionOK()||!graph||!nodeEls.length)return null;
  const positions=new Map();
  for(const el of nodeEls){
    const box=graph.boxes.get(el.dataset.id);
    if(!box)continue;
    const pos={x:box.x*scale+dx,y:box.y*scale+dy};
    if(pos.y<0||pos.y>canvas.clientHeight)continue;
    for(const n of box.node.members||[box.node])positions.set(n.id,pos);
  }
  return positions;
}
function moveCards(previous) {
  if(!previous?.size)return;
  animateUI(world.querySelector('.lines'),[{opacity:.1},{opacity:.25,offset:.34},{opacity:1}],370);
  for(const el of nodeEls) {
    const box=graph.boxes.get(el.dataset.id);
    if(box.y*scale+dy < -H || box.y*scale+dy>canvas.clientHeight+H)continue;
    const old=(box.node.members||[box.node]).map(n=>previous.get(n.id)).filter(Boolean);
    if(!old.length)continue;
    const x=(old.reduce((v,b)=>v+b.x,0)/old.length-dx)/scale-box.x;
    const y=(old.reduce((v,b)=>v+b.y,0)/old.length-dy)/scale-box.y;
    if(Math.hypot(x,y)<4||Math.abs(y)>canvas.clientHeight*1.2)continue;
    animateUI(el,[{transform:`translate(${x}px,${y}px) scale(.93)`,opacity:.5},
      {transform:'none',opacity:1}],340,'cubic-bezier(.2,.85,.23,1.04)');
  }
}
