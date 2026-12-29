const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=['layout','series','stacks'].map(f=>readFileSync('web/'+f+'.js','utf8')).join('\n');
const {projectStacks,stackIndex,relationshipIndex,layout,detectSeries,patternMatches,periodGaps,suggestPatterns}=runInNewContext(source+
  '\n({projectStacks,stackIndex,relationshipIndex,layout,detectSeries,patternMatches,periodGaps,suggestPatterns})');
assert.equal(periodGaps(['2008','2010','2014–2016','2015–2017','2019']).join(','),'2009,2011–2013,2018');
const e=(src,dst,type='input',review='confirmed')=>({src,dst,id:src+'_'+dst,type,review});
const node=(id,path=id+'.csv',kind='data')=>({id,name:path,path,kind,device:'Surface'});
const state={enabled:true,expanded:[],groups:[]};
const nodes=[node('a'),node('b'),node('c'),node('d'),node('y18','net_2018.csv'),node('y19','net_2019.csv')];
const edges=[e('a','y18'),e('y18','b'),e('c','y19'),e('y19','d')];
const db={nodes,edges,stacks:state};
const before=JSON.stringify(db);
const index=stackIndex(db);
const show=projectStacks(nodes,edges,index);
const g=index.byMember.get('y18');
assert.ok(g.active);
assert.equal(show.nodes.length,5);
assert.equal(show.aliases.get('y18'),show.aliases.get('y19'));
assert.equal(show.edges.length,4);
assert.equal(JSON.stringify(db),before);
// Avoid spurious links between disconnected years.
const around=relationshipIndex(edges);
assert.ok(!around('a',5,'hops').has('d'));
assert.deepEqual([...around(g.ids,1,'hops')].sort(),['a','b','c','d','y18','y19']);
assert.equal(projectStacks(nodes,edges,index,true).nodes.length,6);
assert.equal(projectStacks(nodes,[...edges,e('y18','y19')],index).nodes.length,6);
assert.equal(projectStacks(nodes,[],index).nodes.length,5);
const shared=[e('a','y18'),e('a','y19','input','pending'),e('a','y19','cite'),e('y18','y19','version')];
const aggregate=projectStacks(nodes,shared,index);
assert.equal(aggregate.edges.length,2);
assert.equal(aggregate.edges[0].review,'pending');
assert.equal(aggregate.edges[0].originals.length,2);
assert.equal(aggregate.bundles.size,1);
assert.equal(aggregate.edges[1].type,'cite');
const legacy=stackIndex({...db,stacks:{...state,expanded:[g.key]}});
assert.equal(projectStacks(nodes,edges,legacy).nodes.length,5);
for(const args of [{enabled:false}]){
  const opened=stackIndex({...db,stacks:{...state,...args}});
  assert.equal(projectStacks(nodes,edges,opened).nodes.length,6);
}
const custom=stackIndex({...db,stacks:{...state,groups:[{id:'s1',name:'custom',ids:['a','y18','c']}]}});
assert.equal(custom.byMember.has('y19'),false);
const view=projectStacks(nodes,edges,custom);
assert.equal(view.cards.size,1);
assert.equal(view.aliases.has('y18'),false);

const odd=[node('x','data/统计公报_甲2018合作.csv'),node('y','data/统计公报_乙2019合作.csv'),
  node('z','data/统计公报_丙2020合作.csv'),node('q','data/统计公报_2021分组.csv'),
  node('r','raw/统计公报_2022合作.csv'),node('s','data/统计公报_2023合作.xlsx')];
const scope=detectSeries.candidate(odd[0]).scope;
const suggestions=suggestPatterns(odd.map(detectSeries.candidate),scope);
assert.ok(suggestions.some(r=>r.prefix==='统计公报'&&r.count===4));
assert.ok(suggestions.some(r=>r.suffix==='合作'&&r.count===3));
assert.equal(suggestPatterns(nodes.map(detectSeries.candidate).filter(Boolean),detectSeries.candidate(nodes[4]).scope).length,0);
const variants=[node('v1','二〇一八年工业.csv'),node('v2','指标2020年.csv'),node('v3','2019–2023年网络.csv')];
const manual=stackIndex({nodes:variants,stacks:{...state,groups:[{id:'s1',name:'年份',ids:['v2','v1']}]}});
assert.equal(manual.byId.get('s1').years.join(','),'2018,2020');
assert.ok(manual.containsYear('v1','2018'));
assert.ok(manual.containsYear('v3','2021'));
assert.ok(!manual.containsYear('v3','2018'));
assert.ok(!manual.containsYear('v2','2019'));
const rule={id:'rule1',name:'公报',scope,prefix:'统计公报',suffix:'合作'};
const rules={...state,rules:[rule]};
assert.equal(stackIndex({nodes:odd,stacks:rules}).byId.get('rule1').ids.join(','),'x,y,z');
const dup=[...odd,node('q2','data/统计公报_乙2020合作.csv')];
assert.equal(stackIndex({nodes:dup,stacks:rules}).byId.get('rule1').ids.join(','),'x,y');
assert.equal(patternMatches(dup.map(detectSeries.candidate),rule).conflicts.join(','),'2020');

const many=Array.from({length:1676},(_,i)=>node('n'+i,'raw/series'+Math.floor(i/20)+'/指标_'+(2000+i%20)+'.csv'));
const links=many.slice(20).map((n,i)=>e('n'+i,n.id));
const then=performance.now();
const large=projectStacks(many,links,stackIndex({nodes:many,stacks:state}));
const grid=layout(large.nodes,large.edges,110,4,large.ranks);
assert.equal(large.nodes.length,84);
assert.equal(large.edges.length,83);
assert.equal(grid.rows.length,84);
assert.equal(large.edges.reduce((count,line)=>count+line.originals.length,0),links.length);
console.log('Projection passed: 1676 -> 84 cards, 1656 -> 83 paths in',Math.round(performance.now()-then),'ms');
