const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const assert=require('node:assert/strict');
const js=['layout','overview','series','stacks','modules'].map(n=>readFileSync('web/'+n+'.js','utf8')).join('\n');
const {moduleLayout,stackIndex}=runInNewContext(js+'\n({moduleLayout,stackIndex})');
const file=(id,path=id+'.csv',kind='data')=>({id,name:path,path,kind,device:'desktop'});
const group=(id,...ids)=>({id,name:'模块 '+id,ids});
let count=0;
const edge=(src,dst,type='input',review='confirmed')=>({id:'edge'+count++,src,dst,type,review});

function check(nodes,edges,modules,expanded=[],level=0,cols=4,stack=true) {
  const before=JSON.stringify({nodes,edges,modules});
  const catalog=stackIndex({nodes,stacks:{enabled:stack,groups:[]}});
  const result=moduleLayout(nodes,edges,modules,new Set(expanded),level,catalog,cols);
  assert.equal(JSON.stringify({nodes,edges,modules}),before);
  const {graph,projection:p,frames}=result;
  const boxes=[...graph.boxes.values()];
  assert.equal(boxes.length,p.nodes.length);
  assert.equal(graph.rows.flat().length,p.nodes.length);
  assert.equal(graph.cardWidth,218);
  const observed=new Set(),seen=new Set();
  const resolved=id=>p.aliases.get(id)||id;
  function account(e,src,dst) {
    assert(!seen.has(e),'edge duplicated');
    assert.equal(resolved(e.src),src);
    assert.equal(resolved(e.dst),dst);
    seen.add(e);
  }
  for(let i=0;i<boxes.length;i++) {
    const b=boxes[i];
    assert.ok(b.node.moduleId);
    assert.equal(b.node.id,b.id);
    assert.equal(graph.rows[b.r][b.index],b);
    assert.ok(b.x>=109&&b.y>=29&&b.x<=graph.width-109&&b.y<=graph.height-29);
    for(let j=0;j<i;j++) {
      const c=boxes[j];
      assert.ok(Math.abs(b.x-c.x)>=218||Math.abs(b.y-c.y)>=58,'overlapping cards');
    }
    for(const f of frames) {
      if(b.node.moduleId===f.id) {
        assert(b.x-109>=f.left&&b.x+109<=f.left+f.width);
        assert(b.y-29>=f.top+44&&b.y+29<=f.top+f.height);
      } else {
        assert(b.x+109<=f.left||b.x-109>=f.left+f.width||b.y+29<=f.top||b.y-29>=f.top+f.height);
      }
    }
    for(const m of b.node.members||[b.node]) {
      assert(!observed.has(m.id));
      assert.equal(b.id,resolved(m.id));
      observed.add(m.id);
    }
    for(const e of b.node.internal||[]) account(e,b.id,b.id);
  }
  assert.equal(observed.size,nodes.length);
  for(const e of p.edges) {
    assert(e.src!==e.dst);
    if(e.originals.length>1) assert.equal(p.bundles.get(e.id),e);
    for(const o of e.originals) {
      account(o,e.src,e.dst);
      assert.equal(o.type,e.type);
    }
    const {points,d}=graph.line(e);
    assert(!/NaN|undefined|Infinity/.test(d));
    for(let i=1;i<points.length;i++) {
      const [x,y]=points[i-1],[u,v]=points[i];
      assert(x===u||v===y);
      for(const b of boxes) {
        const inside=Math.min(x,u)<b.x+109&&Math.max(x,u)>b.x-109&&
          Math.min(y,v)<b.y+29&&Math.max(y,v)>b.y-29;
        if(inside) assert.fail('route '+e.id+' crosses '+b.id+': '+d);
      }
    }
  }
  assert.equal(seen.size,edges.length);
  for(const e of edges) assert(seen.has(e));
  return result;
}
check([],[],[]);
{
  // Fan-in, fan-out and skipped layers as in the large demo.
  const nodes=[...'abcdefgh'].map(id=>file(id));
  const modules=nodes.map(({id})=>group('m'+id,id));
  const edges='ac bc bd ae de af cf cg dg eh fh gh'.split(' ').map(([a,b])=>edge(a,b));
  const {graph,projection}=check(nodes,edges,modules);
  const starts=new Set(),ends=new Set(),segments=[];
  for(const e of projection.edges) {
    const {points}=graph.line(e);
    starts.add(points[0].join());
    ends.add(points.at(-1).join());
    for(let i=1;i<points.length;i++) {
      const p=points[i-1],q=points[i],axis=p[0]===q[0]?0:1;
      const lo=Math.min(p[1-axis],q[1-axis]),hi=Math.max(p[1-axis],q[1-axis]);
      for(const s of segments) if(s.axis===axis&&s.line===p[axis]&&s.e!==e)
        assert(Math.max(lo,s.lo)>=Math.min(hi,s.hi),'shared route '+s.e.id+' / '+e.id);
      segments.push({axis,line:p[axis],lo,hi,e});
    }
  }
  assert.equal(starts.size,edges.length);
  assert.equal(ends.size,edges.length);
}
{
  const nodes=[],edges=[];
  for(const [region,cities] of [['沿海',['上海','宁波','厦门','青岛']],['内陆',['武汉','成都','合肥','西安']]]) {
    const name=region+'城市分年度与分城市比较.py';
    nodes.push({...file(region,'scripts/企业研发/'+name,'script'),name});
    for(const city of cities) for(let year=2019;year<2024;year++) {
      const raw=year+'年'+city+'企业研发记录.csv';
      nodes.push({...file(city+year,'raw/企业研发/'+city+'/'+raw,'raw'),name:raw});
      edges.push(edge(city+year,region));
    }
  }
  const mod={id:'ma',name:'企业研发',ids:nodes.map(n=>n.id)};
  const {projection}=check(nodes,edges,[mod],['ma'],1,4);
  const names=projection.nodes.filter(n=>n.aggregate).map(n=>n.name);
  assert(names.length>=2);
  assert(names.every(s=>!s.startsWith('用于 ')&&!s.startsWith('来自 ')));
  assert.equal(new Set(names).size,names.length);
}
{
  const nodes=[file('s','build.py','script'),{id:'r',kind:'run',name:'运行 #1'},file('out')];
  const edges=[edge('s','r','input'),edge('r','out','output')];
  const mods=[group('ma','s'),group('mb','out')];
  const closed=check(nodes,edges,mods);
  assert.equal(closed.projection.aliases.get('r'),'ma');
  assert.equal(closed.graph.boxes.size,2);
  const opened=check(nodes,edges,mods,['ma'],2);
  assert.equal(opened.graph.boxes.get('r').node.moduleId,'ma');
}
{
  const nodes=['a','b','c','d','e','f','g','h'].map(id=>file(id));
  const modules=[group('m1','a','c','f'),group('m2','b','d','e')];
  const edges=[edge('a','b'),edge('b','c','output'),edge('c','d','input','pending'),
    edge('a','e','cite'),edge('a','f'),edge('f','e','cite'),edge('d','g'),edge('h','g','version')];
  const {graph,projection:p}=check(nodes,edges,modules,['m1'],0);
  assert.equal(graph.boxes.size,3);
  assert.equal(graph.boxes.get('m1').r,graph.boxes.get('m2').r);
  assert(graph.boxes.get('unassigned').r>graph.boxes.get('m1').r);
  assert.equal(p.cards.get('m1').internal.length,1);
  assert.equal(p.cards.get('unassigned').internal.length,1);
  assert.equal(p.edges.find(e=>e.src==='m1'&&e.type==='input').review,'pending');
  assert.equal(p.bundles.size,2);
  const opposite=p.edges.filter(e=>[e.src,e.dst].includes('m1'));
  assert.equal(new Set(opposite.map(e=>graph.line(e).d)).size,3);
  const expanded=check(nodes,edges,modules,['m1','unassigned'],new Map([['m1',1],['unassigned',2]]));
  assert.equal(expanded.frames.length,2);
  assert.equal(expanded.frames[0].internal.length,1);
  assert.equal(expanded.frames[1].level,2);
  assert(expanded.projection.cards.has('m2'));
}
{
  const nodes=Array.from({length:6},(_,i)=>file('a'+i,'raw/panel_'+(2000+i)+'.csv'));
  const modules=[group('ma','a0','a1','a2'),group('mb','a3','a4','a5')];
  const edges=[edge('a0','a1','version'),edge('a3','a4','version'),edge('a1','a5')];
  const {projection:p}=check(nodes,edges,modules,['ma','mb'],2);
  assert.equal(p.cards.size,2);
  assert.equal(p.nodes.length,3);
  assert.notEqual(p.aliases.get('a3'),p.aliases.get('a0'));
  assert.equal(p.aliases.get('a5'),undefined);
  assert.equal(check(nodes,edges,modules,['ma','mb'],2,3,false).projection.nodes.length,6);
}
{
  // Real cycles in module summaries arise even though the file graph is a DAG.
  // Check every segment against every card, including skipped layers.
  let seed=9;
  const rnd=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n);
  for(let t=0;t<40;t++) {
    const ids=Array.from({length:6+t%9},(_,i)=>group('m'+i));
    const nodes=Array.from({length:75},(_,i)=>file('n'+i));
    const edges=[];
    for(let i=0;i<nodes.length;i++) {
      ids[rnd(ids.length)].ids.push('n'+i);
      if(i) edges.push(edge('n'+rnd(i),'n'+i,rnd(3)?'input':'output'));
      if(i>3) edges.push(edge('n'+i,'n'+rnd(i),'version'));
    }
    const open=ids.slice(0,t%7).map(m=>m.id);
    const detail=new Map(open.map((id,i)=>[id,1+i%2]));
    check(nodes,edges,ids,open,detail,1+t%5);
  }
}
{
  const nodes=Array.from({length:1000},(_,i)=>file('n'+i,'raw/专利_'+i+'.csv'));
  nodes.push(file('a'),file('b'),file('c'));
  const edges=nodes.slice(0,1000).map((n,i)=>edge(n.id,i<500?'a':'b'));
  const modules=[group('m0',...nodes.slice(0,1000).map(n=>n.id)),group('m1','a','b'),group('m2','c')];
  const summary=check(nodes,edges,modules,['m0'],1,4);
  assert(summary.projection.nodes.length<=6);
  const full=check(nodes,edges,modules,['m0'],2,4);
  assert.equal(full.projection.nodes.length,1002);
  assert.equal(full.graph.boxes.get('m2').r,full.graph.boxes.get('n0').r);
  assert(full.graph.width<1250);
}
console.log('Module layout, cyclic projection, stack boundaries, routing and large graph tests passed');
