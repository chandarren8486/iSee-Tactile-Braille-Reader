import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium,webkit} from 'playwright-core';

const root=path.resolve(process.argv[2] ?? '.');
const base='/iSee-Tactile-Braille-Reader/';
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
  try{
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(!pathname.startsWith(base))throw Error('Invalid path');
    const filename=path.resolve(root,pathname.slice(base.length)||'index.html');
    if(!filename.startsWith(root+path.sep))throw Error('Invalid path');
    const bytes=await readFile(filename);
    res.writeHead(200,{'Content-Type':types[path.extname(filename)]??'application/octet-stream'}).end(bytes);
  }catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url=process.env.MOBILE_URL ?? 'http://127.0.0.1:'+server.address().port+base;
try{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch(engine===chromium?{
      executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args:['--disable-webgl'],
    }:{});
    try{
      for(const width of [390,320]){
        const page=await browser.newPage({viewport:{width,height:844},reducedMotion:'reduce'});
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        await page.addInitScript(()=>{
          window.spoken=[];
          class Utterance{constructor(text){this.text=text;}}
          Object.defineProperty(window,'SpeechSynthesisUtterance',{value:Utterance});
          Object.defineProperty(window,'speechSynthesis',{value:{
            paused:false,
            getVoices:()=>[{lang:'en-SG',localService:true,default:true}],
            speak(utterance){window.spoken.push(utterance);},
            pause(){this.paused=true;},
            resume(){this.paused=false;},
            cancel(){},
          }});
        });
        await page.goto(url);
        await page.locator('button[data-mobile-panel="read"]').click();
        const controls=page.locator('#mobile-reader');
        assert(await controls.isVisible());
        assert.equal(await page.locator('.readout #mobile-reader').count(),1);
        assert.equal(await page.locator('#mobile-reader button:visible').count(),3);
        await controls.scrollIntoViewIfNeeded();
        const dots=await page.locator('.braille-scroll').boundingBox();
        const buttons=await controls.boundingBox();
        assert(buttons.y>=dots.y+dots.height,'Reading controls must be below the Braille dots');
        assert(await controls.evaluate(el=>getComputedStyle(el).position!=='fixed'&&getComputedStyle(el).position!=='sticky'));
        const before=await controls.evaluate(el=>({top:el.getBoundingClientRect().top,scroll:scrollY}));
        await page.evaluate(()=>scrollBy(0,-120));
        const after=await controls.evaluate(el=>({top:el.getBoundingClientRect().top,scroll:scrollY}));
        assert(Math.abs(before.scroll-after.scroll)>50,'The page must scroll during the check');
        assert(Math.abs(before.top+before.scroll-after.top-after.scroll)<2,'Controls must move with their card');
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        assert(await page.locator('.brand-logo').evaluate(img=>img.complete&&img.naturalWidth>0));

        const first=await page.locator('#transcript').textContent();
        const firstPins=await page.locator('.cell i.up').count();
        assert(await page.locator('#mobile-previous').isDisabled());
        await page.locator('#mobile-next').click();
        assert.notEqual(await page.locator('#transcript').textContent(),first);
        await page.locator('#mobile-previous').click();
        assert.equal(await page.locator('#transcript').textContent(),first);
        assert.equal(await page.locator('.cell i.up').count(),firstPins);
        await page.locator('#mobile-play').click();
        assert.equal(await page.locator('#mobile-play-label').textContent(),'Pause');
        assert.equal(await page.evaluate(()=>window.spoken[0].rate),0.5);
        await page.locator('#mobile-play').click();
        assert.equal(await page.locator('#mobile-play-label').textContent(),'Resume');
        await page.locator('#mobile-play').click();
        assert.equal(await page.locator('#mobile-play-label').textContent(),'Pause');
        assert.equal(await page.evaluate(()=>window.spoken.length),1,'Resume must continue the same utterance');
        await page.setViewportSize({width:1280,height:900});
        assert.equal(await controls.isVisible(),false);
        assert(await page.locator('#audio-toggle').isVisible());
        assert.deepEqual(errors,[]);
        await page.close();
      }
      console.log(engine.name()+': inline controls, scrolling, navigation, pause/resume and logo passed at 390px and 320px.');
    }finally{await browser.close();}
  }
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
