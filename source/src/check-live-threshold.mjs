import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright-core';

// Exercise the real UI, matching and progress logic with controlled OCR
// readings. Only the camera and recognition engine are replaced.
const server=createServer(async(req,res)=>{
  try{
    if(req.url==='/photo-engine.mjs'){
      res.setHeader('Content-Type','text/javascript');
      return res.end(`export function createPhotoReader(){return {
        ready:async()=>{},close(){},read:async()=>{
          await new Promise(r=>setTimeout(r,80));
          const texts=window.frames.shift()??window.lastFrame;
          window.lastFrame=texts;
          return {lines:texts.map(text=>({text,words:text.split(' ').map(text=>({text,confidence:99}))}))};
        }
      }};`);
    }
    if(req.url==='/'){
      const html=(await readFile(new URL('./index.html',import.meta.url),'utf8'))
        .replace(/\{\{[\w-]+\}\}/g,'')
        .replace('/*SCRIPT*/',`import('/live-scan.mjs').then(({connectLiveScan})=>{
          connectLiveScan({onOpen(){},onRead:async lines=>{window.readResult=lines;}});
          window.connected=true;
        });`);
      res.setHeader('Content-Type','text/html');
      return res.end(html);
    }
    if(!/^\/[\w-]+\.mjs$/.test(req.url))throw Error();
    res.setHeader('Content-Type','text/javascript');
    res.end(await readFile(new URL('.'+req.url,import.meta.url)));
  }catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch(engine===chromium?{
      executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--disable-webgl']
    }:{});
    try{
      const page=await browser.newPage();
      await page.addInitScript(()=>{
        const feed=()=>document.getElementById('live-feed');
        Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{
          const v=feed();
          for(const [name,value] of Object.entries({videoWidth:1200,videoHeight:800,readyState:4}))
            Object.defineProperty(v,name,{configurable:true,get:()=>value});
          Object.defineProperty(v,'srcObject',{configurable:true,writable:true,value:null});
          v.play=async()=>{};
          return {getTracks:()=>[{stop(){}}],getVideoTracks:()=>[{addEventListener(){}}]};
        }}});
        const draw=CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage=function(image,...args){
          if(image instanceof HTMLVideoElement)return this.fillRect(0,0,this.canvas.width,this.canvas.height);
          return draw.call(this,image,...args);
        };
      });
      await page.goto('http://127.0.0.1:'+server.address().port+'/');
      await page.waitForFunction(()=>window.connected);
      await page.evaluate(()=>{
        const stable=['Apple','Bread','Cup','Desk','Egg','Fork','Garden','House','Ink'];
        window.frames=[0,1,2].map(n=>[...stable,...Array.from({length:4},(_,i)=>'uncertain'+n+'word'+i)]);
      });
      await page.locator('[data-open-live]').first().click();
      await page.waitForFunction(()=>document.getElementById('live-bar').value===89);
      assert(await page.isDisabled('#live-read'),'89% must remain disabled');
      await page.evaluate(()=>{
        document.getElementById('live-toggle').click();
        document.getElementById('live-clear').click();
        const stable=['Apple','Bread','Cup','Desk','Egg','Fork','Garden'];
        window.frames=[0,1,2].map(n=>[...stable,...Array.from({length:3},(_,i)=>'uncertain'+n+'word'+i)]);
        document.getElementById('live-toggle').click();
      });
      await page.waitForFunction(()=>document.getElementById('live-bar').value===90);
      assert(await page.isEnabled('#live-read'),'90% must allow early reading with no saved text');
      assert.match(await page.locator('#live-detail').textContent(),/not fully checked/);
      const draft=(await page.locator('#live-preview p').textContent()).split('\n');
      await page.evaluate(()=>document.getElementById('live-read').click());
      await page.waitForFunction(()=>window.readResult);
      assert.deepEqual(await page.evaluate(()=>window.readResult),draft,'Braille must receive the draft, not an empty saved log');
      console.log(engine.name()+': 89% disabled; 90% enabled; early draft reaches Braille.');
    }finally{await browser.close();}
  }
}finally{await new Promise(resolve=>server.close(resolve));}
