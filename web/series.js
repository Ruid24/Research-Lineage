// Derive stacks solely from file metadata. The original nodes, IDs, edges,
// and notes are never rewritten. A directory/label match alone is insufficient.
const detectSeries = (() => {
  const punctuation = /[\s·._‐‑‒–—−-]+/gu;
  const cnDigits = '零一二三四五六七八九';
  const financial = '〇壹贰叁肆伍陆柒捌玖';
  const digit = c => c==='○' ? 0 : Math.max(cnDigits.indexOf(c),financial.indexOf(c));
  const yearPattern = /(?<!\d)(?:18|19|20|21)\d{2}(?!\d)/g;
  const versionPrefix = /(?:(?:^|[^a-z])(?:v|ver|version|rev|revision|build|release|id|no|num|code|seed|serial|run|batch)|版(?:本号?)?|修订|编号|序号|文号|流水号|批次|种子|第|#)[._:\s-]*$/i;
  const versionSuffix = /^[\s._-]*(?:年?版|号|次|期|批)/;
  const month = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const beforeDate = new RegExp('(?:^|[^a-z0-9])(?:'+month+'|[qh][1-4]|w[0-5]?\\d|[0-3]?\\d)[._ -]+$','i');
  const afterDate = new RegExp('^(?:年)?[._ -]*(?:'+month+'(?![a-z])|[qh][1-4]|w[0-5]?\\d|第?[一二三四1-4]季|[上下]半年|[0-9一二三四五六七八九十]{1,3}[月日号])','i');

  function normalizeYears(text) {
    // Only replace Chinese year tokens. Numerals elsewhere may distinguish indicators.
    return text
      .replace(/(?<![〇○零一二三四五六七八九壹贰叁肆伍陆柒捌玖\d])[一二壹贰][〇○零一二三四五六七八九壹贰叁肆伍陆柒捌玖]{3}(?![〇○零一二三四五六七八九壹贰叁肆伍陆柒捌玖\d])/gu,
        s => Array.from(s,digit).join(''))
      .replace(/(一千[八九]百|二千(?:一百)?)零?(?:([一二三四五六七八九]?)十)?([一二三四五六七八九]?)(?=年)/gu,
        (_,base,tens,ones)=>String(({'一千八百':1800,'一千九百':1900,'二千':2000,'二千一百':2100})[base]+
          (tens===undefined?0:(tens?digit(tens):1)*10)+(ones?digit(ones):0)));
  }

  function period(stem) {
    const text=normalizeYears(stem.normalize('NFKC'));
    const matches=Array.from(text.matchAll(yearPattern));
    if(matches.length===0||matches.length>2) return null;
    const first=matches[0],last=matches[matches.length-1];
    let left=text.slice(0,first.index),right=text.slice(last.index+4);
    const start=Number(first[0]);
    let end=Number(last[0]);
    if(matches.length===2) {
      // Two year tokens are a period only with an unambiguous range separator.
      const between=text.slice(first.index+4,last.index);
      if(!/^\s*(?:年(?:度)?)?\s*(?:[-‐‑‒–—−~_至到]|to)\s*$/i.test(between)||end<=start) return null;
    } else {
      // A short fiscal-year endpoint is otherwise indistinguishable from a date.
      const short=right.match(/^\s*[-–—]\s*(\d{2})(?!\d)/);
      if(short&&(/fy\s*$/i.test(left)||/^(?:学年|财年)/.test(right.slice(short[0].length)))) {
        if((start+1)%100!==Number(short[1])) return null;
        end=start+1;
        right=right.slice(short[0].length);
      }
    }
    if(versionPrefix.test(left)||versionSuffix.test(right)||beforeDate.test(left)||afterDate.test(right)) return null;
    if(/(?:ID|[vV]|Ver|Rev|No)[._ -]*$/.test(left)) return null;
    if(/^(?:年)?[ ._-]+\d{1,2}(?!\d)/.test(right)||/(?:月|日|季度)[._ -]*$/.test(left)) return null;

    const head=left,tail=right;
    left=left.replace(/(?:(?<![a-z])(?:year|yr)|年度|年份)[\s._-]*$/i,'');
    right=right.replace(/^年[度份]|^年(?!报|鉴|刊|表|均|中|初|底|末|内|级|化)|^[\s._-]*(?:year|yr)(?![a-z])/i,'');
    // Empty wrapping brackets around the removed year are a naming variation.
    // Keep region, cohort, version, model, indicator and other meaningful labels.
    const label=(left+' '+right)
      .replace(/\(\s*\)|\[\s*\]|【\s*】|\{\s*\}|〔\s*〕/gu,' ')
      .replace(punctuation,' ').trim()
      .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu,'');
    return {label,head,tail,span:end-start,year:end===start?String(start):`${start}–${end}`};
  }

  function candidate(n) {
    const path=n.remote_path||n.path;
    if(!path||!n.id||n.kind==='claim'||n.kind==='run') return null;
    const normalized=path.replaceAll('\\','/').replace(/^\.\//,'');
    const slash=normalized.lastIndexOf('/');
    const folder=normalized.slice(0,slash+1);
    const file=normalized.slice(slash+1);
    // Keep the underlying format of compressed datasets, e.g. csv.gz vs dta.gz.
    const ext=file.match(/(?:\.[a-z][a-z0-9]{0,12}(?=\.(?:gz|bz2|xz|zst|zip)$))?\.[^.]+$/i);
    if(!ext||ext.index===0) return null;
    const p=period(file.slice(0,ext.index));
    if(!p) return null;
    const format=ext[0].toLowerCase();
    const signature=JSON.stringify([n.device||'',!!n.remote_path,folder,n.kind||'',format,p.label.toLowerCase(),p.span]);
    const title=(p.label||folder.slice(0,-1).split('/').pop()||'年度文件')+format;
    const scope=JSON.stringify([n.device||'',!!n.remote_path,folder,n.kind||'',format,p.span]);
    return {signature,title,id:n.id,year:p.year,span:p.span,scope,stem:file.slice(0,ext.index),head:p.head,tail:p.tail};
  }

  // A compact display key independent of input order and added or missing years.
  // Group by the full signature, never by this shortened UI identifier.
  function displayKey(signature) {
    let a=0x811c9dc5,b=0x27d4eb2d;
    for(let i=0;i<signature.length;i++) {
      const char=signature.charCodeAt(i);
      a=Math.imul(a^char,0x01000193);
      b=Math.imul(b^char,0x85ebca6b);
    }
    return 'auto'+[a,b].map(v=>(v>>>0).toString(16).padStart(8,'0')).join('');
  }

  function detectSeries(nodes) {
    const buckets=new Map();
    for(const n of nodes) {
      const entry=candidate(n);
      if(!entry) continue;
      if(!buckets.has(entry.signature)) buckets.set(entry.signature,new Map());
      const periods=buckets.get(entry.signature);
      // Never guess which same-year file is authoritative. Leave both visible.
      periods.set(entry.year,periods.has(entry.year)?null:entry);
    }
    const groups=[];
    for(const [signature,periods] of buckets) {
      if(periods.size<2) continue;
      const members=[...periods.values()].filter(Boolean).sort((a,b)=>a.year<b.year?-1:1);
      if(members.length<2) continue;
      const {title,span}=members[0];
      let reason=span?`同目录、同类型、同为 ${span+1} 年区间`:'同目录、同类型，去掉年份后名称相同';
      if(members.length!==periods.size) reason+='，同年有多个文件的年份已单列';
      groups.push({key:displayKey(signature),title,ids:members.map(n=>n.id),years:members.map(n=>n.year),reason});
    }
    return groups.sort((a,b)=>a.title.localeCompare(b.title,'zh-CN')||(a.key<b.key?-1:1));
  }
  detectSeries.candidate=candidate;
  return detectSeries;
})();
