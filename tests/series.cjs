const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync('web/series.js','utf8');
const detect=runInNewContext(source+'\ndetectSeries');
function file(path,id,extra={}) {
  return {path,id,kind:'data',device:'desktop',...extra};
}
function groups(...args) {
  const nodes=args.map((n,i)=>typeof n==='string'?file(n,'n'+i):n);
  const before=JSON.stringify(nodes);
  const out=JSON.parse(JSON.stringify(detect(nodes)));
  assert.equal(JSON.stringify(nodes),before,'input nodes changed');
  const ids=out.flatMap(g=>g.ids);
  assert.equal(new Set(ids).size,ids.length,'same file in multiple stacks');
  for(const g of out){
    assert.ok(g.ids.length>1);
    assert.equal(g.ids.length,g.years.length);
    assert.deepEqual(g.years,[...g.years].sort());
    assert.equal(new Set(g.years).size,g.ids.length);
    assert.match(g.key,/^auto[a-z0-9]+$/);
    assert.ok(g.title&&g.reason);
  }
  return out;
}
function one(...args){
  const out=groups(...args);
  assert.equal(out.length,1,JSON.stringify(args));
  return out[0];
}
function none(...args){
  assert.deepEqual(groups(...args),[],JSON.stringify(args));
}

const papers=one('数据/专利合作_2021.csv','数据/2018年专利合作.csv','数据/专利（２０１９）合作.CSV',
  '数据/专利合作【二〇二〇年度】.csv','数据/专利-合作_二零二二年.csv','数据/专利合作贰零贰叁.csv');
assert.deepEqual(papers.ids,['n1','n2','n3','n0','n4','n5']);
assert.deepEqual(papers.years,['2018','2019','2020','2021','2022','2023']);
assert.equal(papers.title,'专利合作.csv');
assert.equal(one('数据/2012.csv','数据/2013.csv').title,'数据.csv');
assert.equal(one('2012.csv','2013.csv').title,'年度文件.csv');
assert.deepEqual(one('一千九百九十九年行业.csv','二千零一年行业.csv','二千零二十年行业.csv','行业年份2024.csv').years,
  ['1999','2001','2020','2024']);
assert.equal(one('sales-Year_2019-US.csv.gz','sales 2021 us.CSV.GZ','2024-sales.us.csv.gz').title,'sales US.csv.gz');
assert.equal(one('raw/panel_2019.dta','raw\\panel(2020).dta').title,'panel.dta');
assert.equal(one(file(null,'r1',{remote_path:'D:\\raw\\panel_2019.rds'}),file(null,'r2',{remote_path:'D:/raw/panel_2021.rds'})).title,'panel.rds');
assert.equal(one('网络_2021_v1.py','网络_2022_v1.py').title,'网络 v1.py');
assert.deepEqual(one('统计_2017至2019年.csv','统计（2019年—2021年）.CSV','统计2022_2024.csv').years,
  ['2017–2019','2019–2021','2022–2024']);
assert.deepEqual(one('FY1999-00.csv','FY2000-01.csv').years,['1999–2000','2000–2001']);
assert.deepEqual(one('2019年报.pdf','年报_2022.pdf').years,['2019','2022']);
const partial=one('a_2019.csv','a_2020.csv','a_2021.csv','a-2020.csv');
assert.deepEqual(partial.ids,['n0','n2']);
assert.match(partial.reason,/多个/);
none('a_2019.csv','a_2020.csv','a-2020.csv');
none('year_2019.csv','year_2020.csv.gz');
none('a_2019.csv.gz','a_2020.dta.gz');
none('a_2019.xlsx','a_2020.xls');
none('a_2019.xlsx','a_2019.csv');
none('a/raw/2019.csv','b/raw/2020.csv');
none('a/raw/2019.csv','a/RAW/2020.csv');
none(file('a_2019.csv','n1'),file('a_2020.csv','n2',{device:'Surface'}));
none(file('a_2019.csv','n1'),file(null,'n2',{remote_path:'a_2020.csv'}));
none(file('a_2019.csv','n1'),file('a_2020.csv','n2',{kind:'raw'}));
none(file(null,'n1',{name:'a_2019.csv'}),file(null,'n2',{name:'a_2020.csv'}));
none(file('a_2019.csv','n1',{kind:'claim'}),file('a_2020.csv','n2',{kind:'claim'}));
none('a_2019.csv','a_2019.csv');
none('a_2019.csv','a_2020_2021.csv');
none('a_2019-2020.csv','a_2020-2022.csv');
none('a_2019-2018.csv','a_2020-2019.csv');
none('a_2017公司2019.csv','a_2018公司2020.csv');
none('a_2017-2019-2020.csv','a_2018-2020-2021.csv');
none('北京_企业收入_2019.csv','北京_企业支出_2020.csv');
none('工业企业_2019年.csv','服务业企业_2020年.csv');
none('2019_D44.dta','2020_D45.dta');
none('D44_2019_V1.csv','D44_2020_V2.csv');
none('指标Y_2019.csv','指标X_2020.csv');
none('原始样本2019.csv','原始样本剔除D44_2020.csv');
none('2019年度报告.pdf','2020季度报告.pdf');
none('2019年.csv','2019年度.csv');
none('a2019.xls');
none('a.csv','b.csv');
none();
for(const template of [
  '模型_v$.py','run-$.log','build.$.csv','编号$.json','版本$.txt','版$.txt','projectV$.py','firmID$.csv',
  '竞赛第$期.csv','模型_$年版.csv','样本数据_$版.dta','随机种子_$.txt','case_ID_$.csv',
  '2023-01-$.csv','a_0101$.csv','a_$_01_15.csv','a_$0301.csv','a_$_05.csv',
  'a-$.02.csv','a-$.01.04.csv','数据_$年6月.csv','报告_$年第一季度.xlsx','a-$Q2.xlsx',
  'a_$_Jan.csv','a_W03_$.csv','a_$-December.csv','a_$.12月.csv','a_Mar_$.csv',
  'b0123$45.csv','b123$.csv','b$001.csv','b00$005.csv','企业_$年上半年.pdf',
]) none(template.replace('$','2018'),template.replace('$','2019'));

const nodes=[file('a_2021.xls','n1'),file('a_2020.xls','n2'),file('b_2021.xls','n3'),file('b_2022.xls','n4')];
assert.deepEqual(groups(...nodes),groups(...[...nodes].reverse()));
const key=one(nodes[0],nodes[1]).key;
assert.equal(one('a_2019.xls',nodes[0],nodes[1]).key,key);
assert.notEqual(one(nodes[2],nodes[3]).key,key);
const many=Array.from({length:2000},(_,i)=>file('raw/batch'+Math.floor(i/20)+'/patent_'+(2000+i%20)+'.csv','n'+i));
const stacks=groups(...many);
assert.equal(stacks.length,100);
assert.equal(new Set(stacks.map(s=>s.key)).size,100);
console.log('Year series tests passed');
