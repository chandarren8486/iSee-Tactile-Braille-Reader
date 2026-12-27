import assert from 'node:assert/strict';
import {chromium, webkit, devices} from 'playwright-core';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

const root=path.resolve(process.argv[2] ?? '.');
const types={'.mp4':'video/mp4','.html':'text/html','.js':'text/javascript','.css':'text/css','.vtt':'text/vtt','.jpg':'image/jpeg'};
const server=createServer(async(req,res)=>{
  try{
    const name=new URL(req.url,'http://localhost').pathname;
    const filename=path.resolve(root,'.'+(name==='/'?'/index.html':name));
    if(!filename.startsWith(root+path.sep))throw Error('Invalid path');
    const bytes=await readFile(filename);
    const headers={'Content-Type':types[path.extname(filename)] ?? 'application/octet-stream','Accept-Ranges':'bytes'};
    const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    if(range){
      const start=Number(range[1]), end=Math.min(bytes.length-1,range[2]?Number(range[2]):bytes.length-1);
      if(start>end){res.writeHead(416).end();return;}
      res.writeHead(206,{...headers,'Content-Range':`bytes ${start}-${end}/${bytes.length}`,'Content-Length':end-start+1});
      res.end(bytes.subarray(start,end+1));
    }else{
      res.writeHead(200,{...headers,'Content-Length':bytes.length});
      res.end(bytes);
    }
  }catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url=process.env.TOUR_URL ?? 'http://127.0.0.1:'+server.address().port+'/';
try {
for (const engine of [chromium,webkit].filter(e=>!process.env.TOUR_ENGINE||e.name()===process.env.TOUR_ENGINE)) {
  const browser=await engine.launch(engine===chromium ? {
    executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--disable-webgl','--autoplay-policy=user-gesture-required'],
  } : {});
  const context=await browser.newContext({...devices['iPhone 13'],ignoreHTTPSErrors:true});
  try {
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url+'#demo');
    console.log(engine.name()+': checking initial playback');
    const movie=page.locator('#tour video');
    await page.waitForFunction(()=>document.querySelector('#tour video').readyState>=2);
    assert(await movie.evaluate(v=>!v.muted),'Intro should have audio enabled before playback');
    await page.locator('#tour-listen').tap();
    await page.waitForFunction(()=>document.querySelector('#tour video').currentTime>0.5);
    assert((await movie.getAttribute('src')).endsWith('reader-demo-mobile.mp4'));
    assert(await movie.evaluate(v=>!v.muted && !v.error));
    const width=await page.locator('#tour').evaluate(d=>d.scrollWidth<=d.clientWidth);
    assert(width,'Opening video overflows the mobile viewport');
    await page.locator('#tour-skip').tap();
    assert(await movie.evaluate(v=>v.paused));
    await page.locator('#tour-replay').tap();
    await page.waitForFunction(()=>document.querySelector('#tour video').currentTime>0.5);
    await page.locator('#tour-skip').tap();

    // The first file can fail in transit or be rejected by a device decoder.
    console.log(engine.name()+': checking fallback');
    const fallback=await context.newPage();
    await fallback.bringToFront();
    await fallback.route('**/reader-demo-mobile.mp4',route=>route.fulfill({
      status:200,contentType:'video/mp4',body:'invalid video for recovery test',
    }));
    await fallback.goto(url+'#demo');
    await fallback.waitForFunction(()=>document.querySelector('#tour video').getAttribute('src').endsWith('/reader-demo.mp4'));
    await fallback.locator('#tour-listen').tap();
    await fallback.waitForFunction(()=>document.querySelector('#tour video').currentTime>0.5);
    await fallback.close();

    // Both sources failing must leave a working retry button.
    console.log(engine.name()+': checking retry');
    const retry=await context.newPage();
    await retry.bringToFront();
    const breakVideo=route=>route.fulfill({status:200,contentType:'video/mp4',body:'invalid video'});
    await retry.route('**/reader*.mp4',breakVideo);
    await retry.goto(url+'#demo');
    await retry.locator('#tour-listen').filter({hasText:'Retry video'}).waitFor();
    assert(await retry.locator('#tour-open').isVisible());
    await retry.unroute('**/reader*.mp4',breakVideo);
    await retry.locator('#tour-listen').tap();
    await retry.waitForFunction(()=>document.querySelector('#tour video').currentTime>0.5);
    assert.equal(await retry.locator('#tour-note').isVisible(),false);
    await retry.locator('#tour-skip').tap();
    await retry.close();

    await page.bringToFront();
    await page.goto(new URL('book-demo.html',url).href);
    await page.locator('[data-time]').first().tap();
    await page.waitForFunction(()=>document.querySelector('#movie').currentTime>0.5);
    assert.deepEqual(errors,[]);
    console.log(engine.name()+': mobile playback, narration, close/replay, fallback and retry passed.');
  } finally {
    await context.close();
    await browser.close();
  }
}
} finally {
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
