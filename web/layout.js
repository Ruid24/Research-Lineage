// Rank flow edges only. Version and replacement pairs share a rank unless that
// would contradict an actual dependency. Wrap cards without adding ranks.
const W = 218, H = 58;
const isFlow = e => ['input','output','cite'].includes(e.type);

function layerRanks(nodes,edges) {
  const groups=new Map(nodes.map(n=>[n.id,{next:new Set(),prev:new Set(),members:[n.id],rank:0}]));
  for (const e of edges.filter(isFlow)) {
    const a=groups.get(e.src),b=groups.get(e.dst);
    a.next.add(b);b.prev.add(a);
  }
  function reaches(a,b) {
    const seen=new Set([a]);
    for(const g of seen) for(const dst of g.next) {
      if(dst===b) return true;
      seen.add(dst);
    }
    return false;
  }
  for(const e of edges.filter(e=>['version','replace'].includes(e.type))) {
    const a=groups.get(e.src),b=groups.get(e.dst);
    if(a===b||reaches(a,b)||reaches(b,a)) continue;
    for(const dst of b.next) {dst.prev.delete(b);dst.prev.add(a);a.next.add(dst);}
    for(const src of b.prev) {src.next.delete(b);src.next.add(a);a.prev.add(src);}
    for(const id of b.members) {a.members.push(id);groups.set(id,a);}
  }
  const order=[...new Set(groups.values())].filter(g=>!g.prev.size);
  for(const g of order) {
    for(const dst of g.next) {
      dst.rank=Math.max(dst.rank,g.rank+1);
      dst.prev.delete(g);
      if(!dst.prev.size) order.push(dst);
    }
  }
  return new Map(nodes.map(n=>[n.id,groups.get(n.id).rank]));
}

function layout(nodes, edges, step, columns=5, ranks=layerRanks(nodes,edges),summaryWidth=0) {
  const W=summaryWidth||218;
  const rows=[], boxes=new Map();
  for(const n of nodes) {
    const r=ranks.get(n.id), row=rows[r]??=[];
    const item={id:n.id,node:n,r,prev:[],next:[],index:row.length};
    row.push(item);
    boxes.set(n.id,item);
  }
  for(const e of edges.filter(isFlow)){
    const a=boxes.get(e.src),b=boxes.get(e.dst);
    a.next.push(b);b.prev.push(a);
  }
  function sweep(list,side) {
    for(const row of list) {
      for(const item of row) {
        const neighbors=item[side];
        item.weight=neighbors.length ? neighbors.reduce((v,d)=>v+d.index,0)/neighbors.length : item.index;
      }
      row.sort((a,b)=>a.weight-b.weight);
      row.forEach((b,i)=>b.index=i);
    }
  }
  if(!summaryWidth)for(let i=0;i<3;i++) { sweep(rows,'prev');sweep([...rows].reverse(),'next'); }

  const cols=Math.max(1,columns);
  const wrap=rows.some(row=>row.length>cols);
  const gap=summaryWidth?24:wrap||rows.some(row=>row.length>2)?46:110;
  const pad=wrap?34:16, stride=H+38;
  const between=wrap?76:Math.max(24,step-H-18);
  let width=0,height=0;
  for(const row of rows) {
    row.count=Math.ceil(row.length/cols);
    row.width=Math.min(cols,row.length)*(W+gap)-gap+pad*2;
    row.height=(row.count-1)*stride+H+(wrap?58:20);
    row.top=height;
    row.bottom=row.top+row.height;
    width=Math.max(width,row.width);
    height=row.bottom+between;
  }
  height=Math.max(0,height-between);
  for(const row of rows) {
    row.left=(width-row.width)/2;
    for(const item of row) {
      item.offset=Math.floor(item.index/cols);
      item.x=row.left+pad+W/2+(item.index%cols)*(W+gap);
      item.y=row.top+(wrap?30:10)+item.offset*stride+H/2;
    }
  }

  // Approach inner rows through the vertical gutter beside each card. Skip
  // unrelated layers along an outside lane, never through their cards.
  function line(e) {
    const a=boxes.get(e.src),b=boxes.get(e.dst);
    const ra=rows[a.r],rb=rows[b.r];
    const shift=(a.index*7+b.index*11)%13-6;
    if(a.r===b.r) {
      if(a.offset===b.offset&&Math.abs(a.index-b.index)===1) {
        const dir=Math.sign(b.x-a.x), x=a.x+dir*W/2,end=b.x-dir*(W/2+3);
        return {d:`M${x} ${a.y} H${end}`,x:gap>=90?(x+end)/2:null,y:a.y};
      }
      if(a.x===b.x&&Math.abs(a.offset-b.offset)===1) {
        const dir=Math.sign(b.y-a.y);
        return {d:`M${a.x} ${a.y+dir*H/2} V${b.y-dir*(H/2+3)}`};
      }
      const channel=a.x+W/2+gap/2+shift;
      const endY=b.y-H/2-15+shift/2;
      return {d:`M${a.x+W/2} ${a.y} H${channel} V${endY} H${b.x} V${b.y-H/2-3}`};
    }
    const dir=a.r<b.r?1:-1;
    function anchor(box,row,out) {
      const direction=out?dir:-dir;
      if(box.offset===(direction===1?row.count-1:0)) {
        const y=box.y+direction*(H/2+(out?0:3));
        return {x:box.x,y,tail:''};
      }
      const side=out?1:-1;
      const x=box.x+side*(W/2+gap/2)+shift;
      const y=direction===1?row.bottom:row.top;
      const px=box.x+side*(W/2+(out?0:3));
      return {x,y,tail:out?`M${px} ${box.y} H${x} V${y}`:` V${box.y} H${px}`};
    }
    const start=anchor(a,ra,true),end=anchor(b,rb,false);
    let d=start.tail||`M${start.x} ${start.y}`;
    if(Math.abs(a.r-b.r)===1) {
      const mid=(start.y+end.y)/2+shift;
      d+=` C${start.x} ${mid} ${end.x} ${mid} ${end.x} ${end.y}`;
    } else {
      const lane=(start.x+end.x<width?-18:width+18)+shift;
      const from=(dir===1?ra.bottom:ra.top)+dir*(between/3+shift);
      const to=(dir===1?rb.top:rb.bottom)-dir*(between/3-shift);
      d+=` V${from} H${lane} V${to} H${end.x} V${end.y}`;
    }
    return {d:d+end.tail};
  }
  return {boxes,rows,width,height,line,wrap,columns:cols,cardWidth:W};
}

// Reachability is computed on real edges, before any visual aggregation.
function directedPath(edges,root,side) {
  const adj=new Map();
  for(const e of edges.filter(isFlow)){
    const [a,b]=side==='up'?[e.dst,e.src]:[e.src,e.dst];
    if(!adj.has(a))adj.set(a,[]);
    adj.get(a).push(b);
  }
  const ids=new Set([root]);
  for(const id of ids)for(const neighbor of adj.get(id)||[])ids.add(neighbor);
  return ids;
}

// In family mode a shared ancestor may be reached by two independent
// branches. In hop mode any undirected path within the radius counts.
function relationshipIndex(edges) {
  const up=new Map(),down=new Map(),both=new Map();
  function connect(map,a,b) {
    if(!map.has(a)) map.set(a,[]);
    map.get(a).push(b);
  }
  for(const e of edges) {
    connect(up,e.dst,e.src);connect(down,e.src,e.dst);
    connect(both,e.src,e.dst);connect(both,e.dst,e.src);
  }
  function walk(map,seeds,limit) {
    const seen=new Set(seeds);
    let frontier=[...seen];
    for(let i=0;i<limit&&frontier.length;i++) {
      const next=[];
      for(const id of frontier) for(const other of map.get(id)||[]) {
        if(!seen.has(other)) {seen.add(other);next.push(other);}
      }
      frontier=next;
    }
    return seen;
  }
  return (id,depth,mode)=>{
    const seeds=Array.isArray(id)?id:[id];
    if(mode==='hops') return walk(both,seeds,depth);
    const levels=Math.max(0,depth-1);
    return walk(down,walk(up,seeds,levels),levels);
  };
}
