// A stack is a view of the source graph, never a new vertex in the research data.
function patternMatches(files,rule) {
  const norm=s=>s.trim().normalize('NFKC').toLowerCase();
  const start=norm(rule.prefix),end=norm(rule.suffix);
  const years=new Map();
  for(const f of files) {
    if(f.scope!==rule.scope) continue;
    const stem=norm(f.stem);
    if(!stem.startsWith(start)||!stem.endsWith(end)) continue;
    years.set(f.year,years.has(f.year)?null:f);
  }
  const matches=[...years.values()].filter(Boolean).sort((a,b)=>a.year.localeCompare(b.year));
  return {matches,conflicts:[...years.keys()].filter(y=>!years.get(y))};
}

// A partial name is only a suggestion. Adjacent names in each sorted order
// expose shared prefixes and suffixes without comparing every pair of files.
function suggestPatterns(files,scope) {
  const entries=files.filter(f=>f.scope===scope);
  if(entries.length<2||new Set(entries.map(f=>f.signature)).size===1) return [];
  const rules=new Map();
  for(const reverse of [false,true]){
    const sorted=entries.map(f=>{
      const chars=Array.from((reverse?f.tail:f.head).trim().toLowerCase());
      return reverse?chars.reverse():chars;
    });
    sorted.sort((a,b)=>{
      for(let i=0;i<Math.min(a.length,b.length);i++){
        if(a[i]!==b[i]) return a[i]<b[i]?-1:1;
      }
      return a.length-b.length;
    });
    for(let i=1;i<sorted.length;i++){
      const a=sorted[i-1],b=sorted[i];
      let j=0;
      while(j<a.length&&a[j]===b[j]) j++;
      const common=a.slice(0,j).join('').replace(/[\s·._\p{Pd}()【】\[\]]+$/gu,'');
      if((common.match(/\p{L}/gu)||[]).length<2) continue;
      const prefix=reverse?'':common,suffix=reverse?Array.from(common).reverse().join(''):'';
      const key=JSON.stringify([prefix,suffix]);
      if(!rules.has(key)) rules.set(key,{scope,prefix,suffix,freq:0});
      rules.get(key).freq++;
    }
  }
  const seen=new Set(),suggestions=[];
  for(const rule of [...rules.values()].sort((a,b)=>b.freq-a.freq).slice(0,40)){
    const {matches}=patternMatches(entries,rule);
    if(matches.length<2||new Set(matches.map(f=>f.signature)).size<2) continue;
    const key=JSON.stringify(matches.map(f=>f.id));
    if(seen.has(key)) continue;
    seen.add(key);
    suggestions.push({...rule,count:matches.length});
  }
  return suggestions.sort((a,b)=>b.count-a.count).slice(0,4);
}

function stackIndex(db) {
  const raw = new Map(db.nodes.map(n=>[n.id,n]));
  const manualIds = new Set(db.stacks.groups.flatMap(g=>g.ids));
  const periodsById=new Map();
  function candidate(file) {
    const f=detectSeries.candidate(file);
    if(f) periodsById.set(file.id,f.year.split('–').map(Number));
    return f;
  }
  const manual = db.stacks.groups.map(g=>{
    const files=g.ids.map(id=>raw.get(id)).filter(Boolean);
    const periods=files.map(candidate);
    const dated=periods.every(Boolean);
    if(dated) periods.sort((a,b)=>a.year.localeCompare(b.year));
    return {key:g.id,manual:true,title:g.name,reason:'手动选择的文件',
      ids:dated?periods.map(f=>f.id):g.ids,years:dated?periods.map(f=>f.year):[]};
  });
  const available=db.nodes.filter(n=>!manualIds.has(n.id));
  const candidates=available.map(candidate).filter(Boolean);
  const rules=[],used=new Set();
  for(const rule of db.stacks.rules||[]){
    const {matches}=patternMatches(candidates.filter(n=>!used.has(n.id)),rule);
    if(matches.length<2) continue;
    matches.forEach(n=>used.add(n.id));
    rules.push({key:rule.id,rule,title:rule.name,ids:matches.map(n=>n.id),
      years:matches.map(n=>n.year),reason:'自定义规则 · '+rule.prefix+'…'+rule.suffix});
  }
  const automatic = detectSeries(available.filter(n=>!used.has(n.id)));
  const byId = new Map(), byMember = new Map();
  for (const group of [...manual,...rules,...automatic]) {
    const members = group.ids.map(id=>raw.get(id)).filter(Boolean);
    if (members.length<2) continue;
    const id=group.key;
    // Browsing a stack is transient. Old per-group expansion flags must not
    // silently undo the toolbar's single on/off switch.
    const active=group.manual||db.stacks.enabled;
    const g={...group,id,members,active};
    byId.set(id,g);
    members.forEach(n=>byMember.set(n.id,g));
  }
  function containsYear(id,query) {
    const range=periodsById.get(id);
    if(!range||query.length!==4||!/^\d{4}$/u.test(query)) return false;
    return +query>=range[0] && +query<=range.at(-1);
  }
  return {byId,byMember,containsYear,available:candidates.filter(n=>!used.has(n.id))};
}

function periodLabel(years) {
  if(!years.length) return '';
  if(years.length===1) return years[0];
  const first=years[0].split('–')[0],last=years.reduce((max,y)=>Math.max(max,+y.split('–').at(-1)),0);
  return +first===last?first:first+'–'+last;
}

// Describe gaps in the series, without assuming an unrepresented file was deleted.
function periodGaps(years) {
  const gaps=[];
  let end=null;
  for(const value of years) {
    const [first,last=first]=value.split('–').map(Number);
    if(end!=null&&first>end+1) gaps.push(first===end+2?String(end+1):`${end+1}–${first-1}`);
    end=Math.max(end||0,last);
  }
  return gaps;
}

function projectStacks(nodes,edges,index,unfold=false) {
  const ranks=layerRanks(nodes,edges);
  const aliases=new Map(), cards=new Map(), bundles=new Map(), buckets=new Map();
  if(!unfold) for(const n of nodes) {
    const g=index.byMember.get(n.id);
    if(!g?.active) continue;
    // Do not coalesce files on different ranks, even for a manual group.
    const key=g.key+'L'+ranks.get(n.id);
    if(!buckets.has(key)) buckets.set(key,{group:g,ids:new Set()});
    buckets.get(key).ids.add(n.id);
  }
  for(const [key,{group,ids}] of buckets) {
    if(ids.size<2) continue;
    const members=group.members.filter(n=>ids.has(n.id));
    const years=group.years.filter((_,i)=>ids.has(group.ids[i]));
    const card={id:key,group,members,years,name:group.title,kind:members[0].kind,
      period:periodLabel(years), device:members.every(n=>n.device===members[0].device)?members[0].device:''};
    ranks.set(key,ranks.get(members[0].id));
    cards.set(key,card);
    for(const n of members) aliases.set(n.id,key);
  }
  const shown=[], seen=new Set();
  for(const n of nodes) {
    const alias=aliases.get(n.id);
    if(!alias) shown.push(n);
    else if(!seen.has(alias)) { shown.push(cards.get(alias)); seen.add(alias); }
  }
  const lines=new Map();
  for(const e of edges) {
    const src=aliases.get(e.src)||e.src, dst=aliases.get(e.dst)||e.dst;
    if(src===dst) continue; // internal links remain accessible in stack details
    const key=JSON.stringify([src,dst,e.type]);
    if(!lines.has(key)) lines.set(key,{...e,src,dst,originals:[]});
    const line=lines.get(key);
    line.originals.push(e);
    if(e.review==='pending') line.review='pending';
  }
  for(const line of lines.values()) if(line.originals.length>1) {
    line.id='bundle'+line.src+'_'+line.dst+'_'+line.type;
    bundles.set(line.id,line);
  }
  return {nodes:shown,edges:[...lines.values()],aliases,cards,bundles,ranks};
}
