// Run with --disk to create 10,001 real files and exercise the scanner as well.
const {chromium}=require('playwright-core');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');

const fixture=spawn(process.env.PYTHON||'python',['-X','utf8','tests/scale_fixture.py',...process.argv.slice(2)]);
fixture.stderr.pipe(process.stderr);
const end=once(fixture,'exit');

async function run(){
  const url=await Promise.race([once(fixture.stdout,'data').then(([line])=>line.toString().trim()),
    end.then(()=>{throw Error('No test server');})]);
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-proxy-server']});
  try{
    const p=await browser.newPage({viewport:{width:1280,height:720},reducedMotion:'reduce'});
    p.setDefaultTimeout(9000);
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.on('response',r=>{if(r.status()>=400)errors.push(r.url())});
    const click=sel=>p.locator(sel).first().click();
    const act=action=>click(`[data-act="${action}"]`);
    const checkSize=async()=>{
      const stats=await p.evaluate(()=>[document.querySelectorAll('.node').length,
        document.querySelectorAll('#list .row').length,document.getElementsByTagName('*').length]);
      assert.ok(stats[0]<150&&stats[1]<80&&stats[2]<4500,'Rendered too many elements '+stats);
    };
    await p.goto(url);
    await p.waitForSelector('.aggregate');
    assert.deepEqual(await p.evaluate(()=>[db.nodes.length,db.edges.length]),[10001,9600]);
    await act('read');
    await act('jumpLayer:1');
    await click('.farCount');
    await p.waitForSelector('#relationQuery');
    assert.ok(await p.locator('#relationQuery').evaluate(el=>{
      const rect=el.getBoundingClientRect(),clip=el.closest('aside').getBoundingClientRect();
      return rect.top>clip.top&&rect.bottom<clip.bottom;
    }));
    assert.equal(await p.locator('#relationRows .relation').count(),40);
    await click('#relationRows .more');
    assert.equal(await p.locator('#relationRows .relation').count(),80);
    await p.selectOption('#relationSide','out');
    await p.fill('#relationQuery','样本');
    assert.equal(await p.locator('#relationRows .relation').count(),0);
    await p.fill('#relationQuery','片区16\\占比_04600');
    assert.equal(await p.locator('#relationRows .relation').count(),1);
    await click('#relationRows .ref');
    await p.locator('aside h2').filter({hasText:'占比_04600.csv'}).waitFor();
    await act('close');
    assert.equal(await p.locator('aside *').count(),0);
    await act('tab:nodes');
    await checkSize();
    const edge=async(selector,size)=>{
      const last=await p.evaluate(()=>currentList.rows.at(-1).id);
      await p.locator('#list').evaluate(el=>el.scrollTop=el.scrollHeight);
      const row=p.locator(selector+`[data-id="${last}"]`);
      await row.waitFor();
      assert.equal(await p.evaluate(()=>currentList.rows.length),size);
      await checkSize();
      return row;
    };
    await p.locator('#list .row').first().click({modifiers:['Control']});
    const last=await edge('#list .row',10001);
    await last.click({modifiers:['Shift']});
    assert.equal(await p.evaluate(()=>picked.size),10001);
    await act('clearPick');
    await p.fill('#query','片区09/样本');
    await act('selectMatches');
    assert.equal(await p.evaluate(()=>picked.size),300);
    await act('newModule');
    assert.match(await p.textContent('#moduleCount'),/300/);
    await act('cancel');
    await act('tab:review');
    await edge('#list .contents',9600);
    await act('tab:map');
    assert.equal(await p.locator('#list *').count(),0);
    await p.fill('#query','占比_04600');
    await p.keyboard.press('Enter');
    await p.locator('aside h2').filter({hasText:'占比_04600.csv'}).waitFor();
    await checkSize();
    await act('sub:edges');
    await act('connect');
    const source=await p.inputValue('#srcChoice');
    assert.equal(source,await p.evaluate(()=>selected));
    assert.ok(await p.locator('dialog option').count()<150);
    await p.fill('#dstQuery','片区16\\样本_04600');
    const target=await p.inputValue('#dstChoice');
    assert.ok(target&&target!==source);
    await act('swapEnds');
    assert.equal(await p.inputValue('#srcChoice'),target);
    assert.equal(await p.inputValue('#dstChoice'),source);
    await act('cancel');
    assert.deepEqual(errors,[]);
    console.log('10,001 nodes / 9,600 edges. Navigation, lookup, filtering, virtual lists and selection passed.');
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  fixture.stdin.end('\n');
  if((await end)[0])process.exitCode=1;
});
