'use strict';

// Module membership need not respect the source DAG. Only the drawing uses the
// condensation graph. Every directed edge below still references original records.
function moduleLayout(nodes,edges,modules,open,level,catalog,columns=4) {
  const cols=Math.max(1,Math.min(16,Math.floor(columns)||4));
  const cardWidth=218, cardHeight=58, gap=44, rowGap=36;
  const pad=24, header=44, inset=20, laneGap=54, bandGap=84, margin=36;
  const byId=new Map(nodes.map(n=>[n.id,n])),owner=new Map(),parts=[];
  const ranks=layerRanks(nodes,edges.filter(e=>byId.has(e.src)&&byId.has(e.dst)));
  const projection={nodes:[],edges:[],cards:new Map(),aliases:new Map(),bundles:new Map(),ranks};
  const frames=[],boxes=new Map(),rows=[];

  function create(id,name,ids) {
    const detail=open?.has(id)?(typeof level?.get==='function'?level.get(id)??1:level):0;
    const part={id,name,level:detail||0,members:[],internal:[],before:new Set(),after:new Set()};
    for(const key of ids) if(byId.has(key)&&!owner.has(key)) {
      owner.set(key,part);part.members.push(byId.get(key));
    }
    if(part.members.length) parts.push(part);
  }
  for(const m of modules) create(m.id,m.name,m.ids);
  // Expanded run nodes are transient; they follow the executing script.
  for(const e of edges) {
    const parent=owner.get(e.src);
    if(parent&&e.type==='input'&&byId.get(e.src).kind==='script'&&
        byId.get(e.dst)?.kind==='run'&&!owner.has(e.dst)) {
      owner.set(e.dst,parent);parent.members.push(byId.get(e.dst));
    }
  }
  create('unassigned','未分组',byId.keys());
  for(const e of edges) {
    const a=owner.get(e.src),b=owner.get(e.dst);
    if(!a||!b) continue;
    if(a===b) a.internal.push(e);
    else if(isFlow(e)) {a.after.add(b);b.before.add(a);}
  }

  // Iterative Kosaraju avoids recursion on long research pipelines.
  const visited=new Set(),finished=[];
  for(const root of parts) {
    if(visited.has(root)) continue;
    const todo=[[root,false]];
    while(todo.length) {
      const [p,done]=todo.pop();
      if(done) {finished.push(p);continue;}
      if(visited.has(p)) continue;
      visited.add(p);todo.push([p,true]);
      for(const n of p.after) if(!visited.has(n)) todo.push([n,false]);
    }
  }
  for(const root of finished.reverse()) {
    if(root.component) continue;
    const component={rank:0},todo=[root];
    while(todo.length) {
      const p=todo.pop();
      if(p.component) continue;
      p.component=component;
      for(const n of p.before) {
        if(!n.component) todo.push(n);
        else if(n.component!==component) component.rank=Math.max(component.rank,n.component.rank+1);
      }
    }
  }
  const levels=[];
  for(const part of parts) (levels[part.component.rank]??=[]).push(part);

  // Minimize crossings without changing the actual dependency ranks.
  function align(bands,neighbors) {
    const pos=new Map();
    function record(row) {row.forEach((n,i)=>pos.set(n,(i+.5)/row.length));}
    bands.forEach(record);
    function pass(order,side) {
      for(const row of order) {
        const weights=new Map();
        for(const n of row) {
          const near=neighbors(n,side);
          let sum=0,count=0;
          if(near) for(const p of near) if(pos.has(p)) {sum+=pos.get(p);count++;}
          weights.set(n,count?sum/count:pos.get(n));
        }
        row.sort((a,b)=>weights.get(a)-weights.get(b));
        record(row);
      }
    }
    pass(bands,'before');pass([...bands].reverse(),'after');
  }
  align(levels,(part,side)=>part[side]);

  function summarize(part) {
    const counts=new Map();
    for(const m of part.members) counts.set(m.kind,(counts.get(m.kind)||0)+1);
    const kinds=[...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a));
    const device=part.members[0].device||'';
    return {id:part.id,name:part.name,title:part.name,kind:kinds[0],kinds,
      device:part.members.every(m=>(m.device||'')===device)?device:'',
      isModule:true,members:part.members,internal:[],rank:part.component.rank};
  }
  function append(part,card,rank) {
    const n={...card,moduleId:part.id};
    projection.nodes.push(n);
    if(n.members) {
      projection.cards.set(n.id,n);
      ranks.set(n.id,n.rank);
      for(const m of n.members) projection.aliases.set(m.id,n.id);
    }
    part.lines[rank].push(n);
  }

  // An overview may be labeled after a common *consumer* many layers away.
  // Use the local folder and the repeated filename instead when possible.
  function shortTitle(part,g) {
    if(!/^(来自|用于) /.test(g.title)) return g.title;
    const dirs=new Set(),stems=new Set();
    for(const m of g.members) {
      const path=(m.remote_path||m.path||m.name||'').replaceAll('\\','/').split('/');
      const name=path.pop(),dir=path.at(-1);
      if(dir&&dir!==part.name) dirs.add(dir);
      const stem=name.replace(/\.[^.]+$/,'').replace(/(?:18|19|20|21)\d\d年?/g,'')
        .replace(part.name,'').replace(dir||'','').replace(/[._ -]+/g,' ').trim();
      if(stem) stems.add(stem);
    }
    const place=dirs.size&&dirs.size<=2?[...dirs].sort().join('、'):
      g.title.match(/^(?:来自|用于) (.{2,6}?)(?:城市|地区|省份|区域)/)?.[1];
    const topic=stems.size===1?[...stems][0]:null;
    if(place&&topic) return place+' · '+topic;
    const [prefix,...rest]=g.title.split(' · ');
    return [place||rest.join(' · '),prefix.replace(/^(来自|用于) /,'').replace(/\.[^.]+$/,'')].filter(Boolean).join(' · ');
  }

  // Local ranks are a dense *view* of the original ranks, not a fresh DAG of
  // each module. This keeps externally dependent files on their correct layers.
  for(const p of parts) {
    if(!p.level) {
      p.lines=[[]];
      append(p,summarize(p),0);
      continue;
    }
    const bands=[...new Set(p.members.map(n=>ranks.get(n.id)))].sort((a,b)=>a-b);
    const dense=new Map(bands.map((r,i)=>[r,i]));
    p.lines=bands.map(()=>[]);
    if(p.level===1) {
      const localRanks=new Map(p.members.map(n=>[n.id,dense.get(ranks.get(n.id))]));
      const overview=buildOverview(p.members,p.internal,localRanks,Math.min(4,cols));
      for(const row of overview.rows) for(const g of row) {
        const title=shortTitle(p,g);
        const card=g.members.length===1?g.members[0]:{...g,id:g.id+'M'+p.id,
          title,name:title,aggregate:true,rank:bands[g.rank],internal:[]};
        append(p,card,g.rank);
      }
    } else {
      // Intersect each active stack with this module AND this original rank.
      // A series crossing a module boundary must never hide the boundary.
      const cohorts=new Map();
      for(const n of p.members) {
        const group=catalog?.byMember?.get(n.id);
        if(!group?.active) continue;
        const id=group.key+'L'+ranks.get(n.id)+'M'+p.id;
        if(!cohorts.has(id)) cohorts.set(id,{id,group,ids:new Set()});
        cohorts.get(id).ids.add(n.id);
      }
      const stack=new Map();
      for(const {id,group,ids} of cohorts.values()) {
        if(ids.size<2) continue;
        const members=group.members.filter(m=>ids.has(m.id));
        const years=group.years.filter((_,i)=>ids.has(group.ids[i]));
        const first=members[0];
        const card={id,group,years,members,name:group.title,kind:first.kind,internal:[],
          rank:ranks.get(first.id),period:periodLabel(years),
          device:members.every(m=>m.device===first.device)?first.device:''};
        for(const m of members) stack.set(m.id,card);
      }
      for(const n of p.members) {
        const card=stack.get(n.id)||n;
        if(!projection.cards.has(card.id)) append(p,card,dense.get(ranks.get(n.id)));
      }
      const local=new Map(p.lines.flat().map(n=>[n.id,{node:n,before:[],after:[]}]));
      for(const e of p.internal.filter(isFlow)) {
        const a=local.get(projection.aliases.get(e.src)||e.src);
        const b=local.get(projection.aliases.get(e.dst)||e.dst);
        if(a!==b) {a.after.push(b.node);b.before.push(a.node);}
      }
      align(p.lines,(n,side)=>local.get(n.id)[side]);
    }
    p.desired=Math.min(cols,Math.max(...p.lines.map(row=>row.length)));
  }

  // Bundle only matching directions and relationship types. Notes, in-frame
  // links and pending reviews remain addressable through their original IDs.
  const links=new Map(),pairs=new Map();
  for(const e of edges) {
    if(!owner.has(e.src)||!owner.has(e.dst)) continue;
    const src=projection.aliases.get(e.src)||e.src,dst=projection.aliases.get(e.dst)||e.dst;
    if(src===dst) {projection.cards.get(src)?.internal.push(e);continue;}
    const key=src+'_'+dst+'_'+e.type;
    if(!links.has(key)) links.set(key,{...e,src,dst,originals:[]});
    const line=links.get(key);
    line.originals.push(e);
    if(e.review==='pending') line.review='pending';
  }
  for(const [key,line] of links) {
    if(line.originals.length>1) {
      line.id='bundleM'+key;
      projection.bundles.set(line.id,line);
    }
    projection.edges.push(line);
    const pair=[line.src,line.dst].sort().join('_');
    if(!pairs.has(pair)) pairs.set(pair,[]);
    pairs.get(pair).push(line);
  }
  const shifts=new Map();
  for(const batch of pairs.values()) batch.forEach((line,i)=>{
    shifts.set(line.id,batch.length===1?0:14*i/(batch.length-1)-7);
  });

  // Give each opened frame a share of the available width. Fold its closed
  // peers into short vertical lanes alongside, rather than pushing the next
  // module below several hundred files.
  const shelves=[];
  for(const layer of levels) {
    const expanded=layer.filter(p=>p.level),closed=layer.filter(p=>!p.level);
    while(expanded.length) {
      const batch=expanded.splice(0,Math.max(1,cols-(closed.length?1:0)));
      const desired=batch.reduce((sum,p)=>sum+p.desired,0);
      const side=cols===1?0:Math.min(closed.length,Math.max(1,cols-desired));
      const lanes=batch.map(p=>({part:p,columns:1}));
      for(let extra=cols-side-batch.length;extra>0;extra--) {
        const choices=lanes.filter(l=>l.columns<l.part.desired);
        if(!choices.length) break;
        choices.sort((a,b)=>b.part.desired/b.columns-a.part.desired/a.columns);
        choices[0].columns++;
      }
      const neighbors=Array.from({length:side},()=>({closed:[]}));
      closed.splice(0,side*5).forEach((p,i)=>neighbors[i%side].closed.push(p));
      shelves.push([...lanes,...neighbors]);
    }
    while(closed.length) shelves.push(closed.splice(0,cols).map(p=>({closed:[p]})));
  }
  let width=0,height=margin;
  for(const shelf of shelves) {
    const row=[];
    row.top=height;row.height=0;row.count=1;row.width=-laneGap;
    const shared=shelf.some(l=>l.part);
    for(const lane of shelf) {
      const part=lane.part;
      if(part) {
        lane.lines=[];
        for(const line of part.lines) {
          for(let i=0;i<line.length;i+=lane.columns) lane.lines.push(line.slice(i,i+lane.columns));
        }
        lane.width=lane.columns*(cardWidth+gap)-gap+2*pad;
      } else {
        lane.lines=lane.closed.map(p=>p.lines[0]);
        lane.width=cardWidth;
      }
      lane.title=shared?header+inset:0;
      lane.height=lane.title+lane.lines.length*(cardHeight+rowGap)-rowGap+(part?inset:0);
      row.count=Math.max(row.count,lane.lines.length);
      row.width+=lane.width+laneGap;
      row.height=Math.max(row.height,lane.height);
    }
    row.bottom=row.top+row.height;
    width=Math.max(width,row.width+2*margin);
    height=row.bottom+bandGap;
    rows.push(row);
  }
  height=rows.length?height-bandGap+margin:0;
  shelves.forEach((shelf,r)=>{
    const row=rows[r];
    row.left=(width-row.width)/2;
    let left=row.left;
    shelf.forEach((lane,li)=>{
      const part=lane.part;
      if(part) frames.push({id:part.id,name:part.name,left,top:row.top,width:lane.width,
        height:lane.height,count:part.members.length,level:part.level,members:part.members,internal:part.internal});
      lane.lines.forEach((line,i)=>{
        const y=row.top+lane.title+cardHeight/2+i*(cardHeight+rowGap);
        const center=left+lane.width/2;
        line.forEach((node,j)=>{
          const x=center+(j-(line.length-1)/2)*(cardWidth+gap);
          const box={id:node.id,node,r,x,y,baseX:x,baseY:y,index:row.length,offset:i,column:j,
            lineLength:line.length,depth:lane.lines.length,lane:li,left,right:left+lane.width,
            frame:part?.id,prev:[],next:[]};
          row.push(box);boxes.set(box.id,box);
        });
      });
      left+=lane.width+laneGap;
    });
  });
  for(const e of projection.edges.filter(isFlow)) {
    const a=boxes.get(e.src),b=boxes.get(e.dst);
    a.next.push(b);b.prev.push(a);
  }

  // Sort ports by the opposite terminal and give overlapping paths distinct
  // lanes in each gutter. A long connection may use a free column between
  // intermediate modules instead of sharing a single outside trunk.
  const channels=new Map(),routes=new Map();
  function reserve(key,order,route,field,spread) {
    if(!channels.has(key)) channels.set(key,[]);
    channels.get(key).push({order,route,field,spread});
  }
  function turnOrder(x,destination) {
    // Parallel rightward paths turn rightmost first (and vice versa).
    // Paths leaving the same card turn farthest first.
    return Math.sign(x-destination)*x+(x-destination)/width;
  }
  const tracks=new Set();
  for(const edge of projection.edges) {
    const a=boxes.get(edge.src),b=boxes.get(edge.dst);
    const outer=a.r!==b.r&&!a.frame&&!b.frame&&a.depth===1&&b.depth===1;
    const adjacent=a.r===b.r&&a.lane===b.lane&&Math.abs(a.offset-b.offset)===1;
    if(!outer&&!adjacent) continue;
    const route={outer};
    routes.set(edge.id,route);
    const top=a.y<b.y?a:b,bottom=a.y<b.y?b:a;
    const skip=outer&&bottom.r-top.r>1;
    if(skip) {
      const left=bottom.x<top.x;
      const mid=(top.x+bottom.x)/2;
      const blocked=rows.slice(top.r+1,bottom.r).flat();
      const candidates=[bottom.x,top.x,mid,...rows[top.r+1].map(p=>p.right+laneGap/2)];
      const clear=candidates.find(x=>x>25&&x<width-25&&!tracks.has(x)&&
        blocked.every(p=>x<p.left-15||x>p.right+15));
      const side=clear??(left?16:width-16);
      tracks.add(side);
      route.track=side;
      reserve('track'+side,top.x,route,'drift',10);
    }
    reserve('below'+top.id,route.track??bottom.x,route,'fromX',72);
    reserve('above'+bottom.id,route.track??top.x,route,'toX',72);
    const seam=outer?'seam'+top.r:'inside'+top.r+'-'+top.lane+'-'+top.offset;
    reserve(seam,turnOrder(top.x,route.track??bottom.x),route,'fromY',outer?23:10);
    if(skip) reserve('seam'+(bottom.r-1),turnOrder(route.track,bottom.x),route,'toY',23);
  }
  for(const batch of channels.values()) {
    batch.sort((a,b)=>a.order-b.order);
    const n=batch.length;
    batch.forEach(({route,field,spread},i)=>{
      route[field]=n===1?0:(2*i/(n-1)-1)*Math.min(spread,(n-1)*(spread===72?39:10));
    });
  }

  // Geometry uses the live box positions. Keep local corridors alongside
  // the cards even when an entire module has subsequently been dragged.
  function line(edge) {
    const a=boxes.get(edge.src),b=boxes.get(edge.dst),shift=shifts.get(edge.id)||0;
    const ax=a.x-a.baseX,ay=a.y-a.baseY,bx=b.x-b.baseX,by=b.y-b.baseY;
    const hw=cardWidth/2,hh=cardHeight/2;
    function path(points) {
      const pts=points.filter(([x,y],i)=>!i||x!==points[i-1][0]||y!==points[i-1][1]);
      // Round just the bends, keeping the straight endpoints clear of cards.
      const d=pts.map(([x,y],i)=>{
        if(!i) return 'M'+x+' '+y;
        if(i<pts.length-1) {
          const [px,py]=pts[i-1],[nx,ny]=pts[i+1];
          if(px!==nx&&py!==ny) {
            const radius=Math.min(5,Math.hypot(x-px,y-py)/2,Math.hypot(x-nx,y-ny)/2);
            return 'L'+(x+radius*Math.sign(px-x))+' '+(y+radius*Math.sign(py-y))+
              ' Q'+x+' '+y+' '+(x+radius*Math.sign(nx-x))+' '+(y+radius*Math.sign(ny-y));
          }
        }
        return 'L'+x+' '+y;
      }).join(' ');
      return {d,points:pts};
    }
    const route=routes.get(edge.id);
    if(route&&ax===bx&&ay===by) {
      const down=a.y<b.y,top=down?a:b,bottom=down?b:a;
      const x=top.x+route.fromX,z=bottom.x+route.toX;
      const start=[x,top.y+hh+(down?0:3)],end=[z,bottom.y-hh-(down?3:0)];
      const y=(route.outer?rows[top.r].bottom+ay+bandGap/2:(a.y+b.y)/2)+route.fromY;
      const pts=[start,[x,y]];
      if(route.track!=null) {
        const channel=route.track+route.drift+ax;
        const v=rows[bottom.r].top+by-bandGap/2+route.toY;
        pts.push([channel,y],[channel,v],[z,v]);
      } else pts.push([z,y]);
      pts.push(end);
      return path(down?pts:pts.reverse());
    }
    function vertical(seam=(a.y+b.y)/2) {
      const dir=Math.sign(b.y-a.y)||1,mid=seam+shift;
      const x=a.x+shift,y=b.x+shift;
      return path([[x,a.y+dir*hh],[x,mid],[y,mid],[y,b.y-dir*(hh+3)]]);
    }
    function horizontal() {
      const dir=Math.sign(b.x-a.x)||1,mid=(a.x+b.x)/2+shift;
      return path([[a.x+dir*hw,a.y+shift],[mid,a.y+shift],[mid,b.y+shift],[b.x-dir*(hw+3),b.y+shift]]);
    }
    if(a.r===b.r&&a.lane===b.lane&&ax===bx&&ay===by) {
      if(a.offset===b.offset) {
        if(Math.abs(a.column-b.column)===1) return horizontal();
        const dir=a.x<b.x?1:-1,y=a.y+dir*(hh+11)+shift;
        return path([[a.x+shift,a.y+dir*hh],[a.x+shift,y],[b.x+shift,y],[b.x+shift,b.y+dir*(hh+3)]]);
      }
      if(Math.abs(a.offset-b.offset)===1) return vertical();
      const dir=a.y<b.y?1:-1,side=a.x+b.x<a.left+a.right+2*ax?-1:1;
      const channel=(side<0?a.left:a.right)+ax+side*(a.frame?-12:14)+shift;
      const y=a.y+dir*(hh+rowGap/2)+shift,z=b.y-dir*(hh+rowGap/2)+shift;
      return path([[a.x+shift,a.y+dir*hh],[a.x+shift,y],[channel,y],[channel,z],
        [b.x+shift,z],[b.x+shift,b.y-dir*(hh+3)]]);
    }
    if(a.r===b.r&&Math.abs(a.lane-b.lane)===1&&a.y===b.y&&
        (a.x<b.x?a.column===a.lineLength-1&&!b.column:!a.column&&b.column===b.lineLength-1)) return horizontal();
    if(b.r===a.r+1&&a.offset===a.depth-1&&!b.frame&&!b.offset&&b.y-a.y>cardHeight+20)
      return vertical(rows[a.r].bottom+bandGap/2);

    // Leave through an unobstructed side or through the gap below a card.
    function port(box,side,end) {
      const x=(side<0?box.left:box.right)+box.x-box.baseX+side*laneGap/2+shift;
      if(box.column===(side<0?0:box.lineLength-1))
        return [[box.x+side*(hw+end),box.y+shift],[x,box.y+shift]];
      const y=box.y+hh+10+shift;
      return [[box.x+shift,box.y+hh+end],[box.x+shift,y],[x,y]];
    }
    const side=a.x<=b.x?1:-1;
    const sameColumn=a.r!==b.r&&Math.abs(a.x-b.x)<cardWidth/2;
    const start=port(a,side,0),end=port(b,sameColumn?side:-side,3);
    const x=start.at(-1)[0],z=end.at(-1)[0];
    if(x===z&&Math.abs(a.r-b.r)<=1) return path([...start,...end.reverse()]);
    if(a.r===b.r) {
      const y=rows[a.r].top+Math.min(ay,by)-15+shift;
      return path([...start,[x,y],[z,y],...end.reverse()]);
    }
    const dir=b.r>a.r?1:-1;
    const y=(dir>0?rows[a.r].bottom:rows[a.r].top)+ay+dir*bandGap/2+shift;
    const v=(dir>0?rows[b.r].top:rows[b.r].bottom)+by-dir*bandGap/2+shift;
    if(Math.abs(a.r-b.r)===1&&y===v) return path([...start,[x,y],[z,y],...end.reverse()]);
    const outside=(a.x+b.x<width?8:width-8)+shift;
    return path([...start,[x,y],[outside,y],[outside,v],[z,v],...end.reverse()]);
  }
  const graph={boxes,rows,width,height,line,wrap:rows.some(row=>row.count>1),
    columns:cols,cardWidth};
  return {graph,projection,frames};
}
