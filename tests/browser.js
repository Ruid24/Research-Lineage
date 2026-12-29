// Optional end-to-end checks. Run from project root with Chrome and playwright-core.
const {chromium}=require('playwright-core');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const {once}=require('node:events');

const fixture=spawn(process.env.PYTHON||'python',['-X','utf8','-c',`
from pathlib import Path
import tempfile, threading
from lineage.demo import example
from lineage.web import server

with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
    root = Path(tmp)/"交互测试"
    p = example(root, annual=True)
    ids = [n['id'] for n in p.graph()['nodes'] if '合作专利_' in n['name']]
    stack = p.edit('stack',dict(op='create',name='历年合作专利',ids=ids))['groups'][0]
    p.edit('stack',dict(op='expand',key=stack['id'],expanded=True))
    for i in range(300):
        (root / 'raw' / f'行业_{i:03}.csv').touch()
    with server(p,0) as http:
        thread = threading.Thread(target=http.serve_forever,daemon=True)
        thread.start()
        print(f'http://127.0.0.1:{http.server_port}/',flush=True)
        input()
        http.shutdown()
        thread.join()`]);
fixture.stderr.pipe(process.stderr);
const end=once(fixture,'exit');

async function run(){
  const url=await Promise.race([once(fixture.stdout,'data').then(([line])=>line.toString().trim()),
    end.then(()=>{throw Error('Example project did not start');})]);
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-proxy-server']});
  try{
    const p=await browser.newPage({viewport:{width:1280,height:720}});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(5500);
    const click=selector=>p.locator(selector).first().click();
    const closed=()=>p.locator('#fan').waitFor({state:'hidden'});
    await p.goto(url);
    await p.waitForSelector('.deck');
    const count=await p.locator('.node').count();
    for(const close of ['[data-act=autoStack]','#fanClose','Escape','outside']){
      await click('.deck');
      await p.waitForSelector('#fanClose');
      assert.equal(await p.locator('.slip').count(),5);
      assert.equal(await p.locator('.node').count(),count);
      if(close==='Escape')await p.keyboard.press('Escape');
      else if(close==='outside')await p.locator('#canvas').click({position:{x:5,y:5}});
      else await click(close);
      await closed();
      assert.equal(await p.locator('.deck').count(),1);
      assert.equal(await p.locator('[data-act=autoStack].activeTool').count(),1);
    }
    await click('.deck');
    await p.locator('.slip').nth(2).hover();
    await p.locator('.lifted').filter({hasText:'2021'}).waitFor();
    await click('.lifted');
    await closed();
    await p.locator('aside h2').filter({hasText:'2021'}).waitFor();
    await click('[data-act=chain]');
    assert.equal(await p.locator('.node').filter({hasText:'2020'}).count(),0);
    await click('[data-act=reset]');
    await click('[data-act=preview]');
    await p.locator('.changeList summary').filter({hasText:'新增文件 300'}).waitFor();
    assert.equal(await p.evaluate(()=>db.nodes.length),14);
    await click('[data-act=applyScan]');
    await p.locator('#toast').filter({hasText:'已扫描'}).waitFor();
    assert.equal(await p.evaluate(()=>db.nodes.length),314);
    await click('[data-act=scanReport]');
    await p.locator('dialog h3').filter({hasText:'本次扫描结果'}).waitFor();
    await click('dialog [data-act=cancel]');
    await click('[data-act=preview]');
    await p.waitForSelector('dialog .noChanges');
    await click('dialog [data-act=cancel]');
    await p.reload();
    await click('[data-act=loose]');
    await p.waitForSelector('.aggregate');
    assert.ok(await p.locator('.node').count()<32);
    await click('[data-act="jumpLayer:0"]');
    await p.waitForSelector('#overview');
    assert.ok(await p.locator('.node').count()<120);
    await click('[data-act=fit]');
    await p.waitForSelector('.aggregate');
    assert.deepEqual(errors,[]);
    console.log('Stack interaction and overview navigation passed');
  }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  fixture.stdin.end('\n');
  if((await end)[0])process.exitCode=1;
});
