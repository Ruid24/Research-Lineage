// A lossless partition of the *visible* source graph. It does not modify the
// ranks, project records or stack assignments, and it creates no synthetic edges.
function buildOverview(nodes,edges,ranks,limit=4) {
  const width=Math.max(1,Math.trunc(Number(limit))||1);
  const names={raw:'原始数据',script:'处理脚本',data:'中间数据',result:'研究结果',
    paper:'论文正文',config:'参数配置',claim:'研究结论',run:'运行记录'};
  const flow=new Set(['input','output','cite']);
  const compare=new Intl.Collator('zh-CN',{numeric:true}).compare;
  const files=new Map(),layers=[];
  const rows=[],byMember=new Map(),pairs=new Map();

  for(const node of nodes) {
    const rank=ranks.get(node.id)??0;
    const parts=(node.remote_path||node.path||'').replaceAll('\\','/').split('/');
    const file=parts.pop(),dot=file.lastIndexOf('.');
    const name=node.name||file||names[node.kind]||'文件';
    const stem=(dot>0?file.slice(0,dot):name).normalize('NFKC')
      .replace(/(?:18|19|20|21)\d\d年(?:度)?/g,'').replace(/\d+/g,' ')
      .replace(/[\s._()【】–—-]+/gu,' ').trim();
    const item={node,rank,name,parts,stem,ext:dot>0?file.slice(dot+1).toUpperCase():'',
      before:new Set(),after:new Set()};
    files.set(node.id,item);
    (layers[rank]??=[]).push(item);
  }
  for(const edge of edges) {
    const a=files.get(edge.src),b=files.get(edge.dst);
    if(!a||!b||!flow.has(edge.type)||a.rank>=b.rank) continue;
    a.after.add(b);b.before.add(a);
  }

  // Repeated place/department names are often directory labels mirrored in a
  // filename. "北京/北京_联合专利" and "南京/南京_联合专利" share a subject.
  // Prefer a repeated word boundary, with a conservative fallback for CJK
  // names without separators. Never partition by numeric sequence alone.
  for(const row of layers) {
    if(!row) continue;
    const terms=new Map(),subjects=new Map();
    for(const item of row) {
      const dir=item.parts.at(-1)?.normalize('NFKC');
      let subject=item.stem;
      if(dir&&dir.length>=2&&subject.length>dir.length&&dir!=='年鉴') {
        if(subject.startsWith(dir)) subject=subject.slice(dir.length).trim();
        else if(subject.endsWith(dir)) subject=subject.slice(0,-dir.length).trim();
      }
      item.topic=subject;
      subjects.set(subject,(subjects.get(subject)||0)+1);
      item.terms=[];
      function candidate(label,weight) {
        if(label.length<2||label===subject) return;
        if(!terms.has(label)) terms.set(label,new Set());
        terms.get(label).add(subject);
        item.terms.push({label,weight});
      }
      const words=subject.split(/ +|(?<=[a-z])(?=[A-Z])/);
      if(words.length>1) {
        for(let i=1;i<Math.min(words.length,5);i++) {
          candidate(words.slice(0,i).join(' '),2);
          candidate(words.slice(-i).join(' '),2.1);
        }
      } else if(/^\p{Script=Han}+$/u.test(subject)) {
        for(let i=3;i<=Math.min(12,subject.length-2);i++) {
          candidate(subject.slice(0,i),1);
          candidate(subject.slice(-i),1.05);
        }
      }
    }
    const counts=new Map();
    for(const item of row) {
      // Repeated complete stems (unit1_paper, unit2_paper) carry more
      // information than a generic prefix shared by the whole layer.
      let best=subjects.get(item.topic)>1?Infinity:0;
      for(const {label,weight} of item.terms) {
        const support=terms.get(label).size;
        if(support<2||support===subjects.size) continue;
        const score=weight*Math.sqrt(label.length)*support;
        if(score>best) {best=score;item.topic=label;}
      }
      counts.set(item.topic,(counts.get(item.topic)||0)+1);
    }
    for(const item of row) item.familySize=counts.get(item.topic);
  }

  // Carry real branch identities through one-to-one processing chains.
  // Example: separate hundreds of files feeding two different regressions,
  // even when each file has its own intermediate cleaning script.
  function anchors(order,dir,opposite) {
    for(const row of order) {
      if(!row) continue;
      const count=new Map();
      for(const item of row) {
        const adjacent=[...item[dir]];
        const next=adjacent[0];
        const anchors=adjacent.length===1&&next[opposite].size===1&&next[dir+'Key']?.length?
          next[dir+'Key']:adjacent;
        item[dir+'Key']=anchors;
        for(const key of anchors) count.set(key,(count.get(key)||0)+1);
      }
      for(const item of row) {
        const shared=item[dir+'Key'].filter(k=>count.get(k)>1&&count.get(k)<row.length);
        shared.sort((a,b)=>compare(a.node.id,b.node.id));
        // Keep the full set for grouping. Labels need only a short description.
        if(shared.length) {
          const label=shared.slice(0,2).map(k=>k.name).join('、')+(shared.length>2?'等':'');
          item[dir+'Branch']={key:JSON.stringify(shared.map(k=>k.node.id)),
            label:(dir==='before'?'来自 ':'用于 ')+label};
        }
      }
    }
  }
  anchors(layers,'before','after');
  anchors([...layers].reverse(),'after','before');

  function frequencies(values) {
    const count=new Map();
    for(const value of values) count.set(value,(count.get(value)||0)+1);
    return [...count.keys()].sort((a,b)=>count.get(b)-count.get(a)||compare(a,b));
  }
  function role(kinds) {
    const labels=kinds.slice(0,2).map(kind=>names[kind]||'文件');
    return labels.join('与')+(kinds.length>2?'等':'');
  }

  // A few supplementary inputs may feed the very same operation as a much
  // larger subject. At restricted width keep them with their actual consumer
  // rather than folding them into an arbitrary neighbouring subject.
  for(const row of layers) {
    if(!row) continue;
    const destinations=new Map();
    for(const item of row) {
      if(item.after.size!==1||item.before.size||!item.topic) continue;
      const [next]=item.after;
      if(!next.topic||next.familySize<2) continue;
      if(!destinations.has(next.topic)) destinations.set(next.topic,[]);
      destinations.get(next.topic).push(item);
    }
    if(destinations.size>1&&new Set(row.map(i=>i.topic)).size>width) {
      for(const incoming of destinations.values()) {
        const [main]=frequencies(incoming.map(i=>i.topic));
        if(incoming.filter(i=>i.topic===main).length*2<=incoming.length) continue;
        for(const item of incoming) item.overviewTopic=main;
      }
    }

    // Keep the same principal branches when several layers have to combine
    // four or more subjects into only two or three available columns.
    const families=new Map();
    for(const item of row) {
      item.overviewTopic??=item.topic;
      if(!families.has(item.overviewTopic)) families.set(item.overviewTopic,[]);
      families.get(item.overviewTopic).push(item);
    }
    for(const [topic,items] of families) {
      const predecessors=items.flatMap(i=>[...i.before].map(p=>p.orderKey));
      const orderKey=frequencies(predecessors)[0]||String(1e9-items.length)+topic;
      for(const item of items) item.orderKey=orderKey;
    }
  }

  // Score only meaningful splits. Combining tiny categories into a remainder
  // keeps the number of cards bounded without slicing a homogeneous sequence.
  function bestSplit(bucket,capacity) {
    const {items,labels}=bucket;
    if(items.length<2) return null;
    // Once supplementary annual inputs have been attributed to their subject,
    // reserve any spare width for other branches rather than splitting again.
    if(labels.length&&items.every(i=>i.overviewTopic===items[0].overviewTopic)&&
       items.some(i=>i.topic!==i.overviewTopic))return null;
    let best=null;
    function attempt(weight,selector,repeated=false,subject=false) {
      const bins=new Map();
      for(const item of items) {
        const value=selector(item),key=value?.key??value??'';
        if(!bins.has(key)) bins.set(key,{key,label:value?.label??key,items:[]});
        bins.get(key).items.push(item);
      }
      if(bins.size<2) return;
      const sorted=[...bins.values()].sort((a,b)=>b.items.length-a.items.length||
        (subject&&compare(a.items[0].orderKey,b.items[0].orderKey))||compare(a.key,b.key));
      const valid=sorted.filter(b=>b.key&&(!repeated||b.items.length>1));
      if(!valid.length) return;
      if(repeated&&bins.size>capacity&&valid[0].items.length*10<items.length) return;
      const keep=valid.slice(0,valid.length===bins.size&&valid.length<=capacity?capacity:capacity-1);
      const chosen=new Set(keep);
      const rest=sorted.filter(b=>!chosen.has(b));
      const other=rest.flatMap(b=>b.items);
      const pieces=keep.map(b=>({items:b.items,labels:[...labels,b.label]}));
      if(other.length) {
        const topics=subject?rest.filter(b=>b.key&&b.items.length>=other.length*.25).slice(0,2):[];
        if(topics.length) {
          const label=topics.map(b=>b.label).join('、')+(rest.length>topics.length?'等':'');
          pieces.push({items:other,labels:[...labels,label]});
        } else pieces.push({items:other,labels,other:true});
      }
      const gain=items.length-pieces.reduce((s,p)=>s+p.items.length**2,0)/items.length;
      const score=weight*gain/Math.sqrt(pieces.length-1)*(bins.size>capacity ? .8 : 1);
      if(!best||score>best.score) best={pieces,score};
    }

    // Start at the first directory that actually varies within this bucket.
    let depth=0;
    const path=items[0].parts;
    while(depth<path.length&&items.every(i=>i.parts[depth]===path[depth])) depth++;
    const family=items.every(i=>i.topic===items[0].topic)&&items.some(i=>i.topic!==i.stem);
    attempt(15,i=>i.afterBranch,true);
    attempt(15,i=>i.beforeBranch,true);
    attempt(12,i=>names[i.node.kind]||i.node.kind);
    attempt(16,i=>i.overviewTopic,true,true);
    if(!family) attempt(10,i=>i.parts[depth],true);
    attempt(8,i=>i.node.device||'未标注设备');
    attempt(5,i=>i.ext,true);
    return best;
  }

  function partition(row) {
    if(row.length<=width&&!row.some(i=>i.topic!==i.stem&&i.familySize>=2)) return row.map(i=>({items:[i],labels:[]}));
    const degree=i=>i.before.size+i.after.size;
    const median=row.map(degree).sort((a,b)=>a-b)[Math.floor(row.length/2)];
    const scripts=row.filter(i=>i.node.kind==='script').length;
    const homogeneous=row.every(n=>n.topic===row[0].topic);
    const hubs=row.filter(i=>(i.familySize<3||homogeneous)&&(
      degree(i)>=Math.max(3,median*3)||(i.node.kind==='script'&&scripts<width&&degree(i)>0)));
    hubs.sort((a,b)=>degree(b)-degree(a)||compare(a.name,b.name)||compare(a.node.id,b.node.id));
    const slots=width<=3&&row.filter(i=>i.familySize>2).length>row.length*.8&&!homogeneous?0:Math.min(width-1,Math.ceil(width/2));
    const single=new Set(hubs.slice(0,slots));
    const buckets=[...single].map(i=>({items:[i],labels:[]}));
    buckets.push({items:row.filter(i=>!single.has(i)),labels:[]});
    while(buckets.length<width) {
      let best=null,index=-1;
      for(const [i,bucket] of buckets.entries()) {
        const split=bestSplit(bucket,width-buckets.length+1);
        if(split&&(!best||split.score>best.score)) {best=split;index=i;}
      }
      if(!best) break;
      buckets.splice(index,1,...best.pieces);
    }
    return buckets;
  }

  function describe({items,labels,other},rank) {
    const members=items.map(i=>i.node),kinds=frequencies(members.map(n=>n.kind||'data'));
    const devices=new Set(members.map(n=>n.device||''));
    const device=devices.size===1?members[0].device||'':'';
    const first=items[0],folder=first.parts.at(-1);
    let title=labels.join(' · ');
    if(labels.includes(first.overviewTopic)&&items.some(i=>i.topic!==i.overviewTopic)) title+='等';
    if(items.length===1) title=first.name;
    else if(other) title=[title,'其他'+role(kinds)].filter(Boolean).join(' · ');
    else if(!title&&first.topic&&items.every(i=>i.topic===first.topic)&&items.some(i=>i.topic!==i.stem)) title=first.topic;
    else if(!title) {
      const common=folder&&items.every(i=>i.parts.at(-1)===folder);
      title=(common&&!/^(raw|data|output|results?|scripts?)$/i.test(folder)?folder+' · ':'')+role(kinds);
    } else if(kinds.length>1&&!labels.includes(role(kinds))) title+=' · '+role(kinds);
    return {rank,title,kind:kinds[0],kinds,device,members,internal:[]};
  }
  for(let rank=0;rank<layers.length;rank++) {
    const row=layers[rank]||[];
    row.sort((a,b)=>compare(a.name,b.name)||compare(a.node.id,b.node.id));
    const groups=rows[rank]=partition(row).map(b=>describe(b,rank));
    const used=new Set();
    for(const [i,g] of groups.entries()) {
      g.id='ov'+rank+'g'+i;
      if(used.has(g.title)) {
        const descriptor=[g.device,files.get(g.members[0].id).parts.join('/'),role(g.kinds)]
          .find(v=>v&&!used.has(g.title+' · '+v));
        g.title+=' · '+(descriptor||g.members[0].id);
      }
      used.add(g.title);
      for(const node of g.members) byMember.set(node.id,g);
    }
  }

  for(const e of edges) {
    const a=byMember.get(e.src),b=byMember.get(e.dst);
    if(!a||!b) continue;
    if(a===b) {a.internal.push(e);continue;}
    const key=a.id+'>'+b.id;
    if(!pairs.has(key)) pairs.set(key,{src:a.id,dst:b.id,originals:[]});
    pairs.get(key).originals.push(e);
  }
  const links=[...pairs.values()];
  const adjacent=new Map(rows.flat().map(g=>[g.id,[]]));
  for(const line of links) {
    line.type=frequencies(line.originals.map(e=>e.type))[0];
    const a=byMember.get(line.originals[0].src),b=byMember.get(line.originals[0].dst);
    if(a.rank===b.rank) continue;
    const weight=Math.sqrt(line.originals.length)/Math.abs(a.rank-b.rank);
    adjacent.get(a.id).push({group:b,weight});
    adjacent.get(b.id).push({group:a,weight});
  }
  // Alternating weighted barycenters align branches across layers. Keep IDs
  // independent of reordered columns for hover, selection and drill-down.
  const position=new Map();
  function order(sequence,direction) {
    for(const row of sequence) {
      const centers=new Map();
      for(const [i,g] of row.entries()) {
        let sum=0,total=0;
        for(const {group,weight} of adjacent.get(g.id)) {
          if((g.rank-group.rank)*direction<=0) continue;
          sum+=weight*position.get(group.id);
          total+=weight;
        }
        centers.set(g,total?sum/total:(i+.5)/row.length);
      }
      row.sort((a,b)=>centers.get(a)-centers.get(b));
      row.forEach((g,i)=>position.set(g.id,(i+.5)/row.length));
    }
  }
  for(let n=0;n<3;n++) {order(rows,1);order([...rows].reverse(),-1);}
  return {rows,links,byMember};
}
