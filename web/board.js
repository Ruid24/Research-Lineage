'use strict';
// All coordinates in this file are temporary. Only explicit module edits reach SQLite.
const picked=new Set(),offsets=new Map();
let pickMode=false,rangeAnchor=null,pointer=null,skipClickUntil=0,room=null;
function idList(n) {
  return (n.members||[n]).filter(x=>x.kind!=='run'&&items.get(x.id)?.kind).map(x=>x.id);
}
function markPicked(){
  for(const el of tab==='map'?nodeEls:document.querySelectorAll('#list .row[data-id]')){
    const n=tab==='map'?graph?.boxes.get(el.dataset.id)?.node:items.get(el.dataset.id);
    if(!n)continue;
    const ids=idList(n),marked=ids.filter(i=>picked.has(i)).length;
    el.classList.toggle('picked',marked>0);
    el.classList.toggle('partial',marked>0&&marked<ids.length);
  }
  const strip=$('#selection');
  strip.hidden=(!pickMode&&!picked.size)||!['map','nodes'].includes(tab);
  if(!strip.hidden)strip.innerHTML=`<strong>${picked.size?'已选 '+picked.size+' 项':'拖动框选或点击节点'}</strong>
    ${picked.size?btn('newModule','group','新建模块','primary'):''}
    ${picked.size&&db.modules.length?btn('moveModule','arrow-right','移入模块','plain'):''}
    ${btn('clearPick','x','','plain','取消选择')}`;
  canvas.classList.toggle('picking',pickMode);
  $('[data-act=pickMode]')?.classList.toggle('activeTool',pickMode);
}
function clearPicking() {
  picked.clear();pickMode=false;rangeAnchor=null;
  if(db&&items)markPicked();
}
function pickNode(id,e) {
  const n=tab==='map'?graph.boxes.get(id)?.node:items.get(id);
  if(!n)return;
  const ids=idList(n);
  if(!ids.length)return toast('运行记录随脚本显示，不能单独分组');
  if(e.shiftKey&&rangeAnchor&&rangeAnchor!==id){
    const order=tab==='map'?[...graph.boxes.values()].sort((a,b)=>a.y-b.y||a.x-b.x).map(b=>b.node):
      db.nodes.filter(n=>match(n)&&matchesFilter(n));
    const a=order.findIndex(n=>n.id===rangeAnchor),b=order.findIndex(n=>n.id===id);
    if(a>=0&&b>=0){
      for(const node of order.slice(Math.min(a,b),Math.max(a,b)+1))idList(node).forEach(i=>picked.add(i));
      markPicked();return;
    }
  }
  const remove=ids.every(i=>picked.has(i));
  for(const i of ids)if(remove)picked.delete(i);else picked.add(i);
  rangeAnchor=id;markPicked();
}
function offsetKey(id){
  return (inModules()?'module/':flowMode?'flow/':'file/')+id;
}
// Show the shortest useful parent path when different directories contain
// identically named scripts, tables, or stacks. Never change saved labels.
function directoryHints(nodes){
  const paths=new Map(),groups=new Map(),result=new Map();
  for(const n of nodes){
    if(n.isModule||n.aggregate||n.kind==='run')continue;
    const path=filePath(n.members?.[0]||n);
    if(!path)continue;
    const parts=path.replaceAll('\\','/').split('/').slice(0,-1);
    paths.set(n.id,parts);
    const key=n.kind+'/'+n.name;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(n.id);
  }
  for(const ids of groups.values()){
    if(ids.length<2)continue;
    const depth=Math.max(...ids.map(id=>paths.get(id).length));
    const total=new Set(ids.map(id=>paths.get(id).join('/'))).size;
    if(total<2)continue;
    let hints;
    for(let i=1;i<=depth;i++){
      hints=ids.map(id=>paths.get(id).slice(-i).join('/')||'项目根目录');
      if(new Set(hints).size===total)break;
    }
    ids.forEach((id,i)=>result.set(id,hints[i]));
  }
  return result;
}
function setBase(){
  graph.hints=directoryHints(visible);
  for(const p of graph.boxes.values()) {
    p.baseX=p.x;p.baseY=p.y;
  }
  graph.baseFrames=moduleFrames.map(f=>({...f}));
  graph.roomBands=null;
  applyPositions();
}
function applyPositions() {
  for(const p of graph.boxes.values()){
    const d=offsets.get(offsetKey(p.node.id));
    p.x=p.baseX+(d?.x||0);p.y=p.baseY+(d?.y||0);
  }
  graph.roomBands=null;
  moduleFrames=graph.baseFrames.map(f=>({...f}));
}
function refreshFrameBounds() {
  if(!moduleFrames.length)return;
  const frames=new Map(moduleFrames.map(f=>[f.id,f]));
  const expand=(f,x,y,w,h)=>{
    if(!f)return;
    const right=Math.max(f.left+f.width,x+w/2+15),bottom=Math.max(f.top+f.height,y+h/2+16);
    f.left=Math.min(f.left,x-w/2-15);f.top=Math.min(f.top,y-h/2-53);
    f.width=right-f.left;f.height=bottom-f.top;
  };
  for(const p of graph.boxes.values())expand(frames.get(p.node.moduleId),p.x,p.y,graph.cardWidth,H);
  if(room?.anchor)expand(frames.get(graph.boxes.get(room.anchor)?.node.moduleId),room.x,room.y,room.w,room.h);
}
function repaintBoard(previous,animate=true) {
  refreshFrameBounds();
  renderedWindow=null;
  drawOverview();
  transform();
  if(animate)moveCards(previous);
  const reset=$('[data-act=resetPositions]');
  if(reset)reset.disabled=!offsets.size;
}
function resetPositions(){
  const previous=previousPositions();
  const w=canvas.clientWidth,h=canvas.clientHeight;
  const anchor=graph.boxes.get(zoomTarget(w/2,h/2));
  offsets.clear();
  if(room)clearRoom(false);
  selected=null;aside.hidden=true;closeFan(false);
  applyPositions();
  if(anchor&&![...graph.boxes.values()].some(p=>{
    const x=p.x*scale+dx,y=p.y*scale+dy;
    return x>0&&x<w&&y>0&&y<h;
  })){
    dx=w/2-anchor.x*scale;dy=h/2-anchor.y*scale;
  }
  repaintBoard(previous);toast('节点已回到自动布局');
}
// Make space on both sides of the expanded rectangle. Every row on the same
// side moves by the same amount, so the deformation cannot invert row order.
function openSpace(boxes,r,cardWidth,height) {
  const gapX=cardWidth/2+r.w/2+26,gapY=height/2+r.h/2+25;
  let up=0,down=0,left=0,right=0;
  for(const b of boxes){
    if(b.node.id===r.anchor)continue;
    const x=b.x-r.x,y=b.y-r.y;
    if(Math.abs(y)<height){
      if(x<0)left=Math.max(left,gapX+x);else right=Math.max(right,gapX-x);
    }else if(Math.abs(x)<gapX){
      if(y<0)up=Math.max(up,gapY+y);else down=Math.max(down,gapY-y);
    }
  }
  const shiftY=y=>y-r.y<=-height?-up:y-r.y>=height?down:0;
  for(const b of boxes){
    if(b.node.id===r.anchor)continue;
    if(Math.abs(b.y-r.y)<height)b.x+=b.x<r.x?-left:right;
    else b.y+=shiftY(b.y);
  }
  return {shiftY,left,right,up,down};
}
function projectRoom() {
  if(!room)return;
  const {el,x,y,w,h}=room;
  el.style.width=w*scale+'px';el.style.height=h*scale+'px';
  el.style.left=(dx+(x-w/2)*scale)+'px';
  el.style.top=(dy+(y-h/2)*scale)+'px';
}
function clearRoom(animate=true) {
  if(!room)return;
  const previous=animate?previousPositions():null;
  const old=room;room=null;
  if(old.graph!==graph)return;
  applyPositions();
  if(old.home)[dx,dy,scale]=old.home;
  if(animate){
    repaintBoard(previous);
    if(old.el===aside&&motionOK()){
      const sheet=document.createElement('div');
      sheet.className='returnSheet';sheet.style.cssText=aside.style.cssText;
      sheet.setAttribute('aria-hidden','true');
      const heading=aside.querySelector('h2,.bundleRoute,h3');
      sheet.textContent=heading?.textContent||'';
      canvas.append(sheet);
      const box=graph.boxes.get(old.anchor);
      const x=(box?.x??old.x)*scale+dx-parseFloat(sheet.style.left)-parseFloat(sheet.style.width)/2;
      const y=(box?.y??old.y)*scale+dy-parseFloat(sheet.style.top)-parseFloat(sheet.style.height)/2;
      const end=`translate(${x}px,${y}px) scale(${box?graph.cardWidth/old.w:.2},${box?H/old.h:.04})`;
      const animation=animateUI(sheet,[{opacity:.85,transform:'none'},{opacity:0,transform:end}],265);
      if(animation)animation.onfinish=animation.oncancel=()=>sheet.remove();else sheet.remove();
    }
    const el=nodeEls.find(n=>n.dataset.id===old.anchor);
    if(el)animateUI(el,[{transform:'scale(1.12)',opacity:.4},{transform:'none',opacity:1}],295);
  }
}
function positionDetail(animate=true,fanId=null,point=null) {
  if(tab!=='map'||!graph||(!selected&&!fanId))return;
  const el=fanId?$('#fan'):aside;
  if(el.hidden)return;
  const id=fanId||selected;
  const previous=previousPositions();
  const last=room;
  if(room)clearRoom(false);
  const home=[dx,dy,scale];
  const box=graph.boxes.get(representative(id));
  const link=!box&&links.find(e=>e.id===id||e.originals.some(o=>o.id===id));
  const w=canvas.clientWidth,h=canvas.clientHeight;
  const width=Math.min(w-24,fanId?399:364),height=Math.min(h-26,fanId?Math.ceil($('.fanPanel').getBoundingClientRect().height)||420:Math.min(580,Math.max(395,h*.76)));
  const x0=box?.x??(w/2-dx)/scale,y0=box?.y??(h/2-dy)/scale;
  let x=x0,y=y0;
  if(link){
    const a=graph.boxes.get(link.src),b=graph.boxes.get(link.dst);
    x=(a.x+b.x)/2;y=(a.y+b.y)/2;
    if(last?.link===link){x=last.x;y=last.y;}
    if(point){x=point.x;y=point.y;}
    if(Math.abs(a.y-b.y)>h/scale*1.5)y=Math.min(Math.max(y,(-dy+45)/scale),(h-dy-45)/scale);
  }
  if(!Number.isFinite(x+y))return;
  const originX=dx+x*scale,originY=dy+y*scale;
  const keep=(origin,full,extent)=>Math.max(extent/2+12,Math.min(full-extent/2-12,origin));
  dx=keep(originX,w,width)-x*scale;dy=keep(originY,h,height)-y*scale;
  room={el,id,graph,x,y,w:width/scale,h:height/scale,anchor:box?.node.id,link,home};
  hoverLink=null;
  if(!fanId)hoverId=null;
  const stretch=openSpace([...graph.boxes.values()],room,graph.cardWidth,H);
  graph.roomBands=graph.rows.map(row=>{
    const center=(row.top+row.bottom)/2;
    const top=row.top+stretch.shiftY(row.top+H/2);
    const bottom=row.bottom+stretch.shiftY(row.bottom-H/2);
    const near=Math.abs(center-y)<row.height/2+H;
    return {top,height:bottom-top,left:row.left-(near?stretch.left:0),width:row.width+(near?stretch.left+stretch.right:0),count:row.count};
  });
  for(const f of moduleFrames){
    const bottom=f.top+f.height;
    if(bottom<=y-H)f.top-=stretch.up;
    else if(f.top>=y+H)f.top+=stretch.down;
    else {
      if(f.left+f.width<x)f.left-=stretch.left;
      if(f.left>x)f.left+=stretch.right;
    }
  }
  repaintBoard(previous,animate);
  projectRoom();
  if(animate)animateUI(el,[{transform:'scale(.56,.22)',opacity:.22},{transform:'scale(1)',opacity:1}],360,'cubic-bezier(.16,.88,.26,1.08)');
}
function inlineEdge(e){
  const a=graph.boxes.get(e.src),b=graph.boxes.get(e.dst);
  const endpoint=p=>room&&p.node.id===room.anchor?room:{x:p.x,y:p.y,w:graph.cardWidth,h:H};
  function path(p,q){
    const horizontal=Math.abs(q.x-p.x)/(p.w+q.w)>Math.abs(q.y-p.y)/(p.h+q.h);
    if(horizontal){
      const s=Math.sign(q.x-p.x)||1;
      const x=p.x+s*p.w/2,end=q.x-s*(q.w/2+3),mid=(x+end)/2;
      return `M${x} ${p.y} C${mid} ${p.y} ${mid} ${q.y} ${end} ${q.y}`;
    }
    const s=Math.sign(q.y-p.y)||1;
    const y=p.y+s*p.h/2,end=q.y-s*(q.h/2+3),mid=(y+end)/2;
    return `M${p.x} ${y} C${p.x} ${mid} ${q.x} ${mid} ${q.x} ${end}`;
  }
  if(room?.link===e)return {d:path(endpoint(a),room)+' '+path(room,endpoint(b))};
  if((room&&(a.node.id===room.anchor||b.node.id===room.anchor))||
     offsets.has(offsetKey(e.src))||offsets.has(offsetKey(e.dst))||
     (room&&(a.y!==a.baseY||b.y!==b.baseY||a.x!==a.baseX||b.x!==b.baseX))){
    return {d:path(endpoint(a),endpoint(b))};
  }
  return graph.line(e);
}
// Grouped edges often cross at their midpoint. Place counts on a clear stretch
// of their own path, leaving the path clickable if no full label will fit.
function edgeCaption(path,occupied){
  const len=path.getTotalLength();
  const fractions=flowMode?[.5,.32,.68,.22,.78,.12,.88]:[.36,.64,.5,.25,.75,.15,.85,.08,.92];
  for(const t of fractions){
    const p=path.getPointAtLength(len*t);
    if(occupied.some(b=>Math.abs(b.x-p.x)<35&&Math.abs(b.y-p.y)<20))continue;
    let blocked=false;
    for(const box of graph.boxes.values()){
      if(Math.abs(box.x-p.x)<graph.cardWidth/2+18&&Math.abs(box.y-p.y)<H/2+11){blocked=true;break;}
    }
    if(!blocked&&(!room||Math.abs(p.x-room.x)>room.w/2+18||Math.abs(p.y-room.y)>room.h/2+11)){
      occupied.push(p);
      return p;
    }
  }
}
function bindBoard(){
  canvas.addEventListener('pointerdown',e=>{
    skipClickUntil=0;
    if(e.button!==0||!e.isPrimary||e.target.closest('aside,#fan,#overview,.moduleBar,#empty'))return;
    const node=e.target.closest('button.node');
    if(!node&&e.target.closest('[data-link],.bundleLabel'))return;
    const selecting=e.ctrlKey||e.metaKey||e.shiftKey||pickMode;
    const start={x:e.clientX,y:e.clientY,dx,dy};
    const kind=node?'drag':selecting?'box':'pan';
    pointer={kind,start,id:node?.dataset.id,token:e.pointerId,active:false,
      base:new Set(e.ctrlKey||e.metaKey||e.shiftKey||pickMode?picked:[]),selecting};
  });
  canvas.addEventListener('pointermove',e=>{
    const t=pointer;
    if(!t||e.pointerId!==t.token)return;
    const x=e.clientX-t.start.x,y=e.clientY-t.start.y;
    if(!t.active&&Math.hypot(x,y)<5)return;
    if(!t.active){
      canvas.setPointerCapture(e.pointerId);t.active=true;
      canvas.classList.add('dragging');
      if(t.kind==='drag'){
        const clicked=graph.boxes.get(t.id),ids=idList(clicked.node);
        const group=ids.some(i=>picked.has(i));
        t.moving=[...graph.boxes.values()].filter(b=>b===clicked||(group&&idList(b.node).some(i=>picked.has(i))))
          .map(b=>({b,x:b.x,y:b.y}));
      }
    }
    if(t.kind==='pan'){
      dx=t.start.dx+x;dy=t.start.dy+y;
      if(room)room.home=[dx,dy,scale];
      transform();
    }else if(t.kind==='box'){
      const r=canvas.getBoundingClientRect(),l=Math.min(t.start.x,e.clientX)-r.x,top=Math.min(t.start.y,e.clientY)-r.y;
      const marquee=$('#marquee');
      marquee.hidden=false;
      Object.assign(marquee.style,{left:l+'px',top:top+'px',width:Math.abs(x)+'px',height:Math.abs(y)+'px'});
      picked.clear();t.base.forEach(id=>picked.add(id));
      for(const p of graph.boxes.values()){
        const X=p.x*scale+dx,Y=p.y*scale+dy;
        if(X+graph.cardWidth*scale/2>=l&&X-graph.cardWidth*scale/2<=l+Math.abs(x)&&Y+H*scale/2>=top&&Y-H*scale/2<=top+Math.abs(y)){
          for(const id of idList(p.node))picked.add(id);
        }
      }
      markPicked();
    }else{
      for(const {b,x:X,y:Y} of t.moving){
        b.x=X+x/scale;b.y=Y+y/scale;
        offsets.set(offsetKey(b.node.id),{x:b.x-b.baseX,y:b.y-b.baseY});
      }
      if(!t.frame)t.frame=requestAnimationFrame(()=>{
        t.frame=0;if(pointer!==t)return;
        for(const el of nodeEls) {
          const b=graph.boxes.get(el.dataset.id);
          el.style.left=(b.x-graph.cardWidth/2)+'px';el.style.top=(b.y-H/2)+'px';
        }
        edgeEls.forEach((el,i)=>{
          const e=drawnEdges[i];
          if(!offsets.has(offsetKey(e.src))&&!offsets.has(offsetKey(e.dst)))return;
          for(const path of el.querySelectorAll('path'))path.setAttribute('d',inlineEdge(e).d);
        });
      });
    }
  });
  function finish(e) {
    const t=pointer;
    if(!t||t.token!==e.pointerId)return;
    pointer=null;canvas.classList.remove('dragging');
    $('#marquee').hidden=true;
    if(!t.active)return;
    skipClickUntil=performance.now()+100;
    if(t.kind==='drag'){
      if(room){selected=null;aside.hidden=true;closeFan(false);clearRoom(false);}
      applyPositions();repaintBoard(null,false);
    }
  }
  canvas.addEventListener('pointerup',finish);
  canvas.addEventListener('pointercancel',finish);
  canvas.addEventListener('lostpointercapture',finish);
}
