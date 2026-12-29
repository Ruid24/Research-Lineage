// Run from project root with node tests/overview.cjs
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const {buildOverview,layerRanks}=runInNewContext(['layout','overview'].map(name=>
  readFileSync('web/'+name+'.js','utf8')).join('\n')+'\n({buildOverview,layerRanks})');

function fixture(){
  const nodes=[],edges=[];
  function file(id,path,kind='data',device='Desktop'){
    nodes.push({id,path,name:path.split('/').at(-1),device,kind});
  }
  function edge(src,dst,type='input'){edges.push({id:'e'+edges.length,src,dst,type});}
  function check(limit=4,ranks=layerRanks(nodes,edges)){
    const before=JSON.stringify({nodes,edges,ranks:[...ranks]});
    const out=buildOverview(nodes,edges,ranks,limit);
    assert.equal(before,JSON.stringify({nodes,edges,ranks:[...ranks]}));
    const groups=out.rows.flat(),membership=new Set(),ids=new Set();
    const seen=new Set();
    function account(e){
      assert(!seen.has(e),'duplicate edge');
      seen.add(e);
    }
    for(const [rank,row] of out.rows.entries()){
      assert.ok(row.length<=limit);
      assert.equal(new Set(row.map(g=>g.title)).size,row.length,'indistinguishable groups');
      for(const g of row){
        assert.equal(g.rank,rank);
        assert.match(g.id,/^ov\w+$/);
        assert.ok(!ids.has(g.id)&&g.title&&g.kind&&g.members.length);
        ids.add(g.id);
        for(const n of g.members){
          assert.equal(ranks.get(n.id),rank,'layer changed');
          assert(!membership.has(n));
          membership.add(n);
          assert.equal(out.byMember.get(n.id),g);
        }
        for(const e of g.internal) {
          assert.equal(out.byMember.get(e.src),g);
          assert.equal(out.byMember.get(e.dst),g);
          account(e);
        }
      }
    }
    const pairs=new Set();
    for(const link of out.links){
      assert.notEqual(link.src,link.dst);
      assert(link.originals.length&&link.type);
      const key=link.src+'>'+link.dst;
      assert(!pairs.has(key));
      pairs.add(key);
      for(const e of link.originals){
        assert.equal(out.byMember.get(e.src).id,link.src);
        assert.equal(out.byMember.get(e.dst).id,link.dst);
        account(e);
      }
    }
    assert.equal(out.byMember.size,nodes.length);
    assert.equal(groups.length,ids.size);
    assert.equal(seen.size,edges.length);
    assert(nodes.every(n=>membership.has(n)));
    assert(edges.every(e=>seen.has(e)));
    return out;
  }
  return {file,edge,check,nodes,edges};
}

assert.equal(fixture().check().rows.length,0);
{
  for(const make of [
    (city,kind)=>'raw/'+city+'/'+city+'_'+kind+'.csv',
    (city,kind)=>'raw/'+kind+'_'+city+'.csv',
    (city,kind)=>'raw/'+city+kind+'.csv',
    (city,kind)=>'raw/'+kind+city+'.csv',
    (city,kind)=>'raw/'+city+'_'+kind+'.csv',
  ]){
    const {file,check}=fixture();
    for(const city of ['北京','南京']) for(const type of ['联合专利','科研论文']) {
      file(city+type,make(city,type),'raw');
    }
    const {rows,byMember}=check();
    assert.equal(rows[0].length,2);
    for(const type of ['联合专利','科研论文']) {
      assert.equal(byMember.get('北京'+type),byMember.get('南京'+type));
      assert.equal(byMember.get('北京'+type).title,type);
    }
  }
}
{
  // A nationwide sample and many per-city directories, plus supplementary
  // data feeding the same branches as the city samples.
  const {file,edge,check}=fixture();
  const cities=['北京','南京','沈阳','郑州','广州','大连','上海','深圳','杭州','苏州',
    '石家庄','宁波','武汉','西安','青岛','义乌','合肥','泉州','湛江','烟台'];
  const sources=['联合专利','科研论文','人才流动','技术合同'];
  const targets=['专利匹配','作者消歧','履历核验','合同清洗'];
  for(const city of cities) for(let i=0;i<4;i++){
    file(city+i,'raw/'+city+'/'+city+'_'+sources[i]+'.csv','raw');
    file('s'+city+i,'scripts/'+city+'/'+city+'_'+targets[i]+'.py','script');
    edge(city+i,'s'+city+i);
  }
  for(let i=0;i<10;i++){
    file('year'+i,'raw/年鉴/创新年鉴_'+(2000+i)+'.csv','raw');
    edge('year'+i,'s北京0');
  }
  const {byMember,rows,links}=check();
  assert.equal(rows[0].length,4);
  assert.equal(rows[1].length,4);
  assert.equal(links.length,4);
  assert.equal(byMember.get('year0'),byMember.get('北京0'));
  for(let i=0;i<4;i++) {
    assert.ok(byMember.get('上海'+i).title.includes(sources[i]));
    assert.equal(byMember.get('s郑州'+i).title,targets[i]);
  }
  for(const width of [2,3]) assert.equal(check(width).links.length,width);
}
{
  const {file,check}=fixture();
  for(let i=0;i<800;i++) file('n'+i,'raw/专利_年度_'+i+'.csv','raw');
  const {rows}=check();
  assert.equal(rows.length,1);
  assert.equal(rows[0].length,1,'do not invent serial-number-based batches');
  assert.equal(rows[0][0].title,'原始数据');
}
{
  // Four real branches, intentionally interleaved, with a shared downstream
  // endpoint and a separate cleaning script for every file.
  const {file,edge,check,nodes,edges}=fixture();
  file('end','main.tex','paper');
  for(let j=0;j<4;j++) {
    file('aggregate'+j,'scripts/汇总'+j+'.R','script');
    file('summary'+j,'tables/表'+(4-j)+'.tex','result');
    edge('aggregate'+j,'summary'+j,'output');
    edge('summary'+j,'end','cite');
  }
  for(let i=0;i<520;i++){
    file('n'+i,'raw/数据_'+i+'.csv','raw');
    file('s'+i,'scripts/清洗_'+i+'.py','script');
    file('t'+i,'interim/中间_'+i+'.dta');
    edge('n'+i,'s'+i);
    edge('s'+i,'t'+i,'output');
    edge('t'+i,'aggregate'+i%4);
  }
  const {rows,links,byMember}=check();
  for(let rank=0;rank<5;rank++) assert.equal(rows[rank].length,4,'branch split at rank '+rank);
  assert.equal(links.length,20);
  for(const link of links) {
    const a=byMember.get(link.originals[0].src),b=byMember.get(link.originals[0].dst);
    if(b.rank<5) assert.equal(rows[a.rank].indexOf(a),rows[b.rank].indexOf(b),'crossing');
  }
  for(let i=0;i<520;i++) {
    assert.equal(byMember.get('n'+i),byMember.get('n'+i%4));
    assert.equal(byMember.get('s'+i),byMember.get('s'+i%4));
    assert.equal(byMember.get('t'+i),byMember.get('t'+i%4));
  }
  nodes.reverse();edges.reverse();
  const again=check();
  for(const node of nodes) assert.equal(byMember.get(node.id).id,again.byMember.get(node.id).id);
  check(1);check(2);check(3);
}
{
  const {file,edge,check}=fixture();
  const dirs=['企业','专利'];
  for(let i=0;i<60;i++){
    file('n'+i,'raw/'+dirs[i%2]+'/input/年度数据'+i+'.csv','raw',i%4<2?'Server':'Laptop');
  }
  const {rows}=check();
  assert.equal(rows[0].length,4);
  for(const group of rows[0]){
    assert.equal(group.members.length,15);
    assert.equal(new Set(group.members.map(n=>n.device)).size,1);
    assert.equal(new Set(group.members.map(n=>n.path.split('/')[1])).size,1);
  }
  edge('n1','n5','version');edge('n1','n2','replace');edge('n2','n1','version');
  edge('n2','n5','version');edge('n2','n9','obsolete');
  const {links,byMember}=check();
  assert.equal(byMember.get('n1').internal.length,1);
  assert.equal(links.length,2);
  assert.equal(links.find(line=>line.originals.length===3).type,'version');
  const one=check(1);
  assert.equal(one.rows[0].length,1);
  assert.equal(one.rows[0][0].internal.length,5);
}
{
  // A single important join should not vanish among the row's other scripts.
  const {file,edge,check}=fixture();
  file('hub','scripts/行业合并.py','script');
  for(let i=0;i<160;i++){
    file('n'+i,'raw/源'+i+'.csv','raw');
    file('s'+i,'scripts/清洗'+i+'.py','script');
    edge('n'+i,'s'+i);edge('n'+i,'hub');
  }
  const {byMember}=check();
  assert.equal(byMember.get('hub').members.length,1);
  assert.equal(byMember.get('hub').title,'行业合并.py');
  assert.equal(byMember.get('s0').members.length,160);
}
{
  const {file,check,nodes}=fixture();
  for(let i=0;i<30;i++)file('n'+i,'data/'+(i%2?'企业':'专利')+i+'.csv',i%3?'raw':'config');
  assert.equal(check().rows[0].length,4);
  const mixed=check(1).rows[0][0];
  assert.equal(mixed.kind,'raw');
  assert.match(mixed.title,/原始数据/);
  assert.match(mixed.title,/参数配置/);
  const sparse=check(2,new Map(nodes.map(n=>[n.id,3])));
  assert.equal(sparse.rows.length,4);
  assert.equal(sparse.rows[1].length,0);
}
{
  const {file,edge,check}=fixture();
  for(let r=0;r<5;r++)for(let i=0;i<1000;i++){
    const term=['paper','firm','tech','people'][i%4],id=r+'-'+i;
    file(id,'stage'+r+'/unit'+i+'_'+term+(r%2?'.py':'.csv'),r%2?'script':'data');
    if(r)edge((r-1)+'-'+i,id,r%2?'input':'output');
  }
  const {rows,links}=check(5);
  assert.ok(rows.every(r=>r.length===4&&r.every(g=>g.members.length===250)));
  assert.equal(links.length,16);
}
console.log('Overview grouping, conservation and ordering tests passed');
