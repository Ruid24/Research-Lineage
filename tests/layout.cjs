const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const layout=runInNewContext(readFileSync('web/layout.js','utf8')+'\nlayout');
const nodes='abcdefg'.split('').map(id=>({id}));
const edges=[['a','b','input'],['b','c','output'],['c','d','input'],['b','e','version'],
  ['e','d','version'],['d','f','output'],['a','f','cite'],['a','c','replace']]
  .map(([src,dst,type],id)=>({id:String(id),src,dst,type}));
const map=layout(nodes,edges,122);
const rank=id=>map.boxes.get(id).r;
assert.ok(rank('c')>rank('a'));
assert.ok(rank('d')>rank('b'));
assert.equal(rank('b'),rank('e'));
assert.ok(!map.line(edges[6]).d.includes('NaN'));
assert.equal(map.rows.length,5);
const versions=layout(nodes,edges.filter(e=>e.id!=='1'),122);
assert.equal(versions.boxes.get('b').r,versions.boxes.get('d').r);
const many=Array.from({length:1676},(_,i)=>({id:String(i)}));
const links=many.slice(838).map((n,i)=>({src:String(i),dst:n.id,type:'input',id:i}));
const grid=layout(many,links,122,4);
assert.equal(grid.rows.length,2);
assert.equal(grid.rows[0].count,210);
assert.ok(grid.rows[1].top-grid.rows[0].bottom>=60);
assert.ok(grid.width<1200);
assert.equal(new Set([...grid.boxes.values()].map(b=>[b.x,b.y].join(','))).size,many.length);
for(const b of grid.boxes.values()){
  const r=grid.rows[b.r];
  assert.ok(b.x-112>=r.left&&b.x+112<=r.left+r.width&&b.y-32>=r.top&&b.y+32<=r.bottom);
}
for(const e of links) assert.doesNotMatch(grid.line(e).d,/undefined|NaN/);

const index=runInNewContext(readFileSync('web/layout.js','utf8')+'\nrelationshipIndex');
const kin=index([['g','p'],['p','me'],['p','sibling'],['g','aunt'],['aunt','cousin'],
  ['me','child'],['child','grandchild'],['grandchild','other'],['ancestor','g']]
  .map(([src,dst])=>({src,dst})));
assert.deepEqual([...kin('me',3,'family')].sort(),
  ['me','g','p','sibling','aunt','cousin','child','grandchild'].sort());
assert.ok(!kin('me',3,'hops').has('cousin'));
assert.ok(kin('me',4,'hops').has('cousin'));
assert.deepEqual([...kin('me',1,'hops')].sort(),['child','me','p']);
assert.equal(kin('me',0,'hops').size,1);
console.log('Layout and neighborhood tests passed');
const path=runInNewContext(readFileSync('web/layout.js','utf8')+'\ndirectedPath');
const runs=[['raw','script'],['script','run1'],['script','run2'],['script','failed'],
  ['run1','table1'],['run2','table2'],['table1','paper']].map(([src,dst])=>({src,dst,type:'input'}));
runs.push({src:'table2',dst:'table1',type:'version'});
assert.deepEqual([...path(runs,'table1','up')],['table1','run1','script','raw']);
assert.deepEqual([...path(runs,'table1','down')],['table1','paper']);
