import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {liveCandidates,verifyLive,mergeLiveLog} from './live-policy.mjs';

const makeLine=(text,confidence,omitted=0)=>({text,words:text.split(' ').map(text=>({text,confidence})),omitted});
const good=makeLine('Library hours',96),weak=makeLine('Open on Monday',78);
const passage=['Library hours','Open on Monday','Bus 11'];
const sample=liveCandidates({lines:[good,weak]}).map(line=>line.text);
assert.deepEqual(sample,passage.slice(0,2));
assert.deepEqual(liveCandidates({lines:[makeLine('Buy now',96,1)]}),[]);
assert.equal(verifyLive([]).percent,0);
assert.equal(verifyLive([passage]).percent,33);
assert.equal(verifyLive([passage,passage]).percent,67);
assert.deepEqual(verifyLive([passage,passage]).lines,[]);
const corrected=verifyLive([[good.text,weak.text,'Bus 10'],passage,passage]);
assert.deepEqual(corrected.lines,passage);
assert.equal(corrected.percent,100);
assert.equal(corrected.matched,7);
assert.deepEqual(verifyLive([passage,passage.slice(1),passage.slice(0,2)]).lines,passage);
assert.deepEqual(verifyLive([passage,passage.slice(1),passage.slice(1)]).lines,[]);
assert.deepEqual(verifyLive([passage,passage,["Another page"]]).lines,[]);
assert.deepEqual(verifyLive([['Bus 10'],['Bus 11'],['Bus 12']]).lines,[]);
assert.deepEqual(verifyLive([passage,[...passage].reverse(),[weak.text,good.text,'Bus 11']]).lines,[]);
const wrapped=['Opening hours','The shop opens at nine.','Please come early.'];
assert.deepEqual(verifyLive([wrapped,['Opening hours','The shop opens','at nine.','Please come early.'],wrapped]).lines,wrapped);
assert.deepEqual(verifyLive([wrapped,['Opening hours','The shop opens nine.','Please come early.'],['Opening hours','The shop opens nine.','Please come early.']]).lines,[]);
const repeats=['Tea','Tea','Milk'];
assert.deepEqual(verifyLive([repeats,repeats,repeats]).lines,repeats);
assert.deepEqual(mergeLiveLog(['First paragraph','Second paragraph'],['Heading','First paragraph','Second paragraph']),['Heading','First paragraph','Second paragraph']);
assert.deepEqual(mergeLiveLog(['Library hours.'],['library hours']),['Library hours.']);
assert.deepEqual(mergeLiveLog(['Market','Tea','Tea','Milk'],['Tea','Tea','Milk','Bread']),['Market','Tea','Tea','Milk','Bread']);
assert.deepEqual(mergeLiveLog(['Bus 10'],['Bus 11']),['Bus 10','Bus 11']);

// A later close-up should repair clipped rows in place, including a
// prefix and suffix captured in different frames of the same page.
const paragraph=[
  'The bridge opens at sunrise. The world might',
  'tell you that it is time to cross.',
  'The walkers reach the far bank.'
];
const partial=['e world might','tell you that i',paragraph[2]];
assert.deepEqual(mergeLiveLog(partial,paragraph),paragraph);
assert.deepEqual(mergeLiveLog(paragraph,partial),paragraph);
assert.deepEqual(mergeLiveLog(paragraph,[paragraph[2],paragraph[0]]),paragraph);
assert.deepEqual(mergeLiveLog(paragraph,[paragraph[1].replace('it is','is')]),paragraph);
assert.deepEqual(mergeLiveLog(['Train arrives at platform 12'],['Train arrives at platform 13']),
  ['Train arrives at platform 12','Train arrives at platform 13']);
const mixed=makeLine('Several words surround one uncertain reading here.',95);
mixed.words[3].confidence=38;
const uncertain=liveCandidates({lines:[mixed]}).map(line=>line.text);
assert.deepEqual(verifyLive([uncertain,uncertain]).lines,[]);
assert.deepEqual(verifyLive([uncertain,uncertain,uncertain]).lines,[mixed.text]);

const root=path.resolve(process.argv[2]??'.');
const server=createServer(async(req,res)=>{
  try{
    const file=path.resolve(root,'.'+(req.url.split('?')[0]==='/'?'/index.html':req.url.split('?')[0]));
    if(!file.startsWith(root+path.sep))throw Error();
    const bytes=await readFile(file);
    res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.html')?'text/html':'application/octet-stream'}).end(bytes);
  }catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url=process.env.CHECK_LIVE_URL??'http://127.0.0.1:'+server.address().port+'/';
const cases=[
  {name:'book',lines:['A walk beside the river','We crossed the old wooden bridge.','The village library opens at nine.'],font:'Georgia',size:32},
  {name:'small screen',lines:['Transit information','Your train is here','Next departure at 10:35 am'],font:'Arial',size:18,dark:true},
  {name:'tiny dark screen',lines:['Train station','Use the front door','Next stop'],font:'Arial',size:10,dark:true,blur:0.4},
  {name:'menu',lines:['Garden Cafe','Chicken rice $6.50','Hot coffee $2.40'],font:'Arial',size:32},
  {name:'illustrations',lines:[],size:32,drawing:true},
  {name:'caption and illustration',lines:['Library hours','Monday to Friday'],font:'Arial',size:32,drawing:true},
  {name:'serif small print',lines:['Visiting hours','Monday to Friday','From 10 am to 4 pm'],font:'Times New Roman',size:22,blur:0.4},
  {name:'shadow and tilt',lines:['Morning service','Train to Harbour Station','Platform 4 at 11:35 am'],font:'Arial',size:32,tilt:3.6,shadow:true},
  {name:'single word',lines:['Entrance'],size:48},
  {name:'handheld page',size:40,moving:true,lines:[
    'Our first stop was the bookshop.','A small boat crossed the river.',
    'A walk beside the river','We crossed the old wooden bridge.',
    'The village library opens at nine.','Visiting hours','Monday to Friday','Garden Cafe'
  ].map(t=>t+' '+t)},
];
try{
  for(const engine of (process.env.LIVE_ENGINE==='webkit'?[webkit]:[chromium])){
    const browser=await engine.launch(engine===chromium?{executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--disable-webgl']}:{headless:true});
    try{
      const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.addInitScript(()=>{
        window.ocrPasses=0;
        window.Worker=class extends Worker{
          postMessage(message,...args){
            if(message.action==='recognize'){
              window.ocrPasses++;
              if(window.dropNextRecognition){window.dropNextRecognition=false;return;}
            }
            return super.postMessage(message,...args);
          }
        };
        const originalTimeout=window.setTimeout;
        window.setTimeout=(fn,delay,...args)=>{
          if(delay===18000 && window.shortenNextTimeout){window.shortenNextTimeout=false;delay=250;}
          return originalTimeout(fn,delay,...args);
        };
      });
      await page.goto(url,{waitUntil:'domcontentloaded'});
      if(process.env.LIVE_CPU && engine===chromium){
        const cdp=await page.context().newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate',{rate:Number(process.env.LIVE_CPU)});
      }
      await page.evaluate(()=>{
        // Feed identical camera pixels to both browser engines. Real OCR still runs.
        const canvas=document.createElement('canvas');
        canvas.width=1920;canvas.height=1080;
        window.testCamera=canvas;
        const original=CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage=function(image,...args){
          return original.call(this,image instanceof HTMLVideoElement&&image.id==='live-feed'?canvas:image,...args);
        };
        const v=document.getElementById('live-feed');
        for(const [name,value] of Object.entries({videoWidth:1920,videoHeight:1080,readyState:4}))Object.defineProperty(v,name,{get:()=>value});
        Object.defineProperty(v,'play',{value:async()=>{}});
        Object.defineProperty(v,'srcObject',{writable:true,value:null});
        Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}],getVideoTracks:()=>[{addEventListener(){}}]})}});
        window.paint=({lines,size,font='Arial',dark=false,drawing=false,blur=0,tilt=0,shadow=false})=>{
          const c=canvas.getContext('2d');
          c.resetTransform();c.filter='none';
          c.fillStyle=dark?'#181c21':'#f9f6ee';c.fillRect(0,0,1920,1080);
          c.translate(960,540);c.rotate(tilt*Math.PI/180);c.translate(-960,-540);
          c.filter=blur?'blur('+blur+'px)':'none';
          c.fillStyle=dark?'#fbfcfd':'#1d201c';c.font=size+'px '+font;
          lines.forEach((t,i)=>c.fillText(t,210,300+i*90));
          if(drawing){
            c.lineWidth=6;c.strokeStyle='#313943';
            c.beginPath();c.arc(900,650,150,0,Math.PI*2);c.moveTo(810,690);c.quadraticCurveTo(900,790,990,690);c.stroke();
            c.fillRect(820,610,25,25);c.fillRect(960,610,25,25);
            c.font='64px Arial';c.fillText('☆ ◇ ♡ △ → ≈',1200,700);
          }
          c.resetTransform();c.filter='none';
          if(shadow){
            const g=c.createLinearGradient(0,0,1600,0);g.addColorStop(0,'#0008');g.addColorStop(1,'#0000');
            c.fillStyle=g;c.fillRect(0,0,1920,1080);
          }
        };
      });
      for(const item of cases){
        await page.evaluate(item=>{
          window.paint(item);
          if (!item.moving) return;
          // The same readable page shifts throughout the OCR job. v1.8
          // could skip every capture, or throw away the worker's result.
          let tick=0;
          function move(){
            const c=testCamera.getContext('2d');
            c.fillStyle='#f9f6ee';
            c.fillRect(0,0,1920,1080);
            c.fillStyle='#1d201c';
            c.font='40px Arial';
            const x=100+10*Math.sin(++tick/2), y=160+8*Math.cos(tick/2);
            item.lines.forEach((line,j)=>c.fillText(line,x,y+j*100));
          }
          move();
          window.movementTimer=setInterval(move,50);
        },item);
        if(await page.locator('#live-dialog').isVisible()){
          if(await page.isEnabled('#live-clear'))await page.click('#live-clear');
        }else await page.locator('[data-open-live]').first().click();
        const start=Date.now(),before=await page.evaluate(()=>window.ocrPasses);
        if(item.lines.length){
          try{await page.waitForFunction(expected=>{
            const actual=[...document.querySelectorAll('#live-lines li')].map(n=>n.textContent);
            return expected.every(t=>actual.includes(t));
          },item.lines,{timeout:process.env.BASELINE?45000:18000});}
          catch(error){if(!process.env.BASELINE)throw Error(item.name+': '+await page.locator('#live-status').innerText()+'; '+JSON.stringify(await page.locator('#live-lines li').allTextContents()),{cause:error});}
        }else await page.waitForTimeout(4000);
        const elapsed=Date.now()-start;
        if(item.moving){
          await page.waitForTimeout(1200);
          await page.evaluate(()=>clearInterval(window.movementTimer));
        }
        const lines=await page.locator('#live-lines li').allTextContents();
        const metric={engine:engine.name(),name:item.name,ms:elapsed,passes:await page.evaluate(()=>window.ocrPasses)-before,lines};
        console.log(JSON.stringify(metric));
        if(!process.env.BASELINE)assert.deepEqual(lines,item.lines);
      }
      if(!process.env.BASELINE){
        await page.click('#live-toggle');
        await page.click('#live-clear');
        await page.evaluate(()=>{
          window.paint({lines:['Recovery works'],size:32});
          window.dropNextRecognition=true;
          window.shortenNextTimeout=true;
          window.sawRestart=false;
          new MutationObserver(()=>{if(document.getElementById('live-status').textContent.includes('Restarting'))window.sawRestart=true;})
            .observe(document.getElementById('live-status'),{childList:true});
        });
        await page.click('#live-toggle');
        await page.waitForFunction(()=>document.querySelector('#live-lines li')?.textContent==='Recovery works',null,{timeout:18000});
        assert.equal(await page.evaluate(()=>window.sawRestart),true);
        console.log(engine.name()+': recovered from an injected stalled OCR worker');
        await page.click('#live-capture');
        await page.waitForFunction(()=>!document.getElementById('photo-results').hidden,null,{timeout:30000});
        assert.equal(await page.locator('#live-dialog').isVisible(),false);
        assert.equal(await page.locator('#live-feed').evaluate(v=>v.srcObject),null);
        assert.deepEqual(await page.locator('#photo-lines li').allTextContents(),['Recovery works']);
        console.log(engine.name()+': Capture page stopped live scanning and produced correct photo/Braille output');
      }
      assert.deepEqual(errors,[]);
    }finally{await browser.close();}
  }
}finally{await new Promise(r=>server.close(r));}
