// Optional integration suite. Run with Chrome, playwright-core and Python on PATH.
// Pass --large for a synthetic 1,676-file project including actual disk scans.
const {chromium}=require('playwright-core');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const big=process.argv.includes('--large');
const fixture=spawn(process.env.PYTHON||'python',['-X','utf8','-c',`
from pathlib import Path
import tempfile, threading
from lineage.demo import example
from lineage.large_demo import large_example
from lineage.web import server

with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
    root=Path(tmp)/'模块交互测试'
    p=${big?'large_example(root)':'example(root,annual=True)'}
    with server(p,0) as s:
        threading.Thread(target=s.serve_forever,daemon=True).start()
        print(f'http://127.0.0.1:{s.server_port}/',flush=True)
        input()
        s.shutdown()`]);
fixture.stderr.pipe(process.stderr);
const end=once(fixture,'exit');

async function run(){
  const url=await Promise.race([once(fixture.stdout,'data').then(([line])=>line.toString().trim()),
    end.then(()=>{throw Error('Example project did not start');})]);
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-proxy-server']});
  try {
    const p=await browser.newPage({viewport:{width:1440,height:920}});
    const errors=[];
    p.on('pageerror',e=>{console.error(e);errors.push(e.message)});
    p.setDefaultTimeout(5500);
    const first=selector=>p.locator(selector).first();
    const act=cmd=>first('[data-act="'+cmd+'"]').click();
    const pause=()=>p.waitForTimeout(470);
    const drag=async(x,y,dx,dy)=>{
      await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+dx,y+dy,{steps:8});await p.mouse.up();
    };
    const count=()=>p.evaluate(()=>picked.size);
    const checkRoom=async()=>{
      await pause();
      const data=await p.evaluate(()=>{
        if(!room)return 'no detail';
        const r=room.el.getBoundingClientRect(),c=canvas.getBoundingClientRect();
        if(r.top<c.top-1||r.left<c.left-1||r.right>c.right+1||r.bottom>c.bottom+1)return 'outside canvas';
        for(const el of nodeEls) {
          if(el.dataset.id===room.anchor)continue;
          const b=el.getBoundingClientRect();
          if(b.left<r.right&&b.right>r.left&&b.top<r.bottom&&b.bottom>r.top)return el.textContent;
        }
        return 'ok';
      });
      assert.equal(data,'ok');
    };
    await p.goto(url);
    await first('.node').waitFor();await pause();
    const canvas=await first('#canvas').boundingBox();
    const original=await first('.node').boundingBox();
    await drag(original.x+40,original.y+20,66,26);
    assert.equal(await p.evaluate(()=>offsets.size),1);
    assert.ok(!await p.locator('aside').isVisible());
    assert.ok(Math.abs((await first('.node').boundingBox()).x-original.x-66)<3);
    await act('resetPositions');await pause();
    assert.equal(await p.evaluate(()=>offsets.size),0);
    assert.ok(Math.abs((await first('.node').boundingBox()).x-original.x)<3);
    await act('pickMode');
    await drag(canvas.x+5,canvas.y+5,canvas.width-27,canvas.height-20);
    assert.equal(await count(),big?1676:14);
    await act('clearPick');
    if(!big) {
      await drag(original.x+40,original.y+20,52,10);
      await drag(canvas.x+10,canvas.y+10,canvas.width-80,0);
      await act('resetPositions');await pause();
      assert.ok(await p.evaluate(()=>nodeEls.some(el=>{
        const b=el.getBoundingClientRect(),r=canvas.getBoundingClientRect();
        return b.x>=r.x&&b.right<=r.right&&b.y>=r.y&&b.bottom<=r.bottom;
      })));
      await act('fit');await pause();
      await p.locator('.node').nth(1).click({modifiers:['Control']});
      await p.locator('.node').nth(4).click({modifiers:['Shift']});
      assert.ok(await count()>=2);
      await act('clearPick');
      const scripts=p.locator('.node:has(.script)');
      await scripts.nth(0).click({modifiers:['Control']});
      await scripts.nth(1).click({modifiers:['Control']});
      assert.equal(await count(),2);
      await first('#selection [data-act=newModule]').click();
      await p.fill('dialog input[name=name]','专利与脚本');
      await act('includeIO');
      const ids=await p.locator('#moduleFiles input:checked').count();
      assert.ok(ids>2);
      await first('.formButtons .primary').click();
      await first('.moduleCard').waitFor();await pause();
      assert.equal(await p.evaluate(()=>db.modules[0].ids.length),ids);
      await act('tab:modules');
      await first('[data-act^=editModule]').click();
      await p.fill('dialog input[name=name]','网络分析');
      await first('.formButtons .primary').click();
      await first('.modRow:has-text("网络分析")').waitFor();
      await act('scan');await first('#toast:has-text("已扫描")').waitFor();
      await p.reload();await first('.moduleCard:has-text("网络分析")').waitFor();
      assert.equal(await p.evaluate(()=>db.modules[0].ids.length),ids);
      await first('.moduleCard:has-text("网络分析")').click();await pause();
      await first('.moduleBar [data-act^=stepModule]').click();await pause();
      await first('.node:has(.script)').click();await checkRoom();
      await act('close');await pause();
      await first('[data-act^=foldModule]').click();await pause();
      assert.equal(await p.locator('.moduleFrame').count(),0);
      await act('read');await pause();
      await first('.deck').click();await checkRoom();
      await first('.sheetTop').click({modifiers:['Control']});
      assert.equal(await count(),1);
      await first('#fanClose').click();await pause();
      await act('moveModule');await first('.formButtons .primary').click();
      await first('.moduleCard').waitFor();
      await act('tab:modules');await first('[data-act^=removeModule]').click();
      await first('.formButtons .primary').click();
      await p.waitForFunction(()=>db.modules.length===0);
      assert.equal(await p.evaluate(()=>db.nodes.length),14);
    } else {
      assert.equal(await p.locator('.moduleCard').count(),8);
      assert.equal(await p.locator('g[data-link]').count(),12);
      await first('.bundleLabel').hover();
      await p.locator('#hoverInfo').filter({hasText:'40 条'}).waitFor();
      assert.equal(await p.locator('g[data-link].related').count(),1);
      assert.equal(await p.locator('.moduleCard.related').count(),2);
      assert.equal(await p.locator('.bundleLabel:not(.dim)').count(),1);
      await first('.bundleLabel').click();await checkRoom();
      await p.fill('#bundleQuery','2020');
      assert.equal(await p.locator('.edgeRow').count(),8);
      await first('.edgeRow').click();await checkRoom();
      await act('close');await pause();
      const anchor=await first('.moduleCard').boundingBox();
      await p.mouse.move(anchor.x+42,anchor.y+20);
      await p.keyboard.down('Control');await p.mouse.wheel(0,-210);await p.keyboard.up('Control');
      await first('.moduleFrame').waitFor();await pause();
      await first('.aggregate').click();await checkRoom();
      await first('aside [data-act^=stepModule]').click();await pause();
      await first('.deck').click();await checkRoom();
      await first('.lifted .sheetTop').click();await checkRoom();
      await act('close');await pause();
      await p.mouse.move(canvas.x+210,canvas.y+200);
      for(let i=0;i<2;i++){
        await p.keyboard.down('Control');await p.mouse.wheel(0,550);await p.keyboard.up('Control');await pause();
      }
      assert.equal(await p.locator('.moduleFrame').count(),0);
      await act('read');await pause();
      await p.mouse.move(canvas.x+210,canvas.y+200);
      await p.keyboard.down('Control');await p.mouse.wheel(0,550);await p.keyboard.up('Control');await pause();
      assert.equal(await p.locator('.moduleCard').count(),8);
      await p.fill('#query','宁波企业研发记录');
      await first('#matches button').click();await checkRoom();
      assert.equal(await p.evaluate(()=>[...moduleLevels.values()][0]),2);
      await act('close');await act('fit');await pause();
      await act('autoStack');
      await p.waitForFunction(()=>!db.stacks.enabled);
      const start=Date.now();
      const stats=await p.evaluate(()=>{
        for(const m of db.modules)moduleLevels.set(m.id,2);
        render(true);
        return [visible.length,links.length,nodeEls.length,edgeEls.length];
      });
      console.log('All expanded [cards, edges, rendered cards, rendered edges]',stats,Date.now()-start,'ms');
      assert.equal(stats[0],1676);assert.equal(stats[1],2452);
      assert.ok(stats[2]<220);
      await first('#overview').click({position:{x:8,y:560}});await pause();
      assert.ok(await p.evaluate(()=>nodeEls.length>0&&nodeEls.length<220));
      await act('fit');await pause();
      await p.setViewportSize({width:390,height:844});await pause();
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&canvas.clientHeight>340));
      assert.ok(await p.evaluate(()=>$('nav').scrollWidth<=$('nav').clientWidth+1));
      await first('.moduleCard').click();await pause();await first('.aggregate').click();await checkRoom();
    }
    assert.deepEqual(errors,[]);
    console.log('Board interaction passed',big?'(large)':'(small)');
  }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  fixture.stdin.end('\n');
  if((await end)[0])process.exitCode=1;
});
