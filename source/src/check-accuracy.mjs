import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import {checkPhotoRows} from './live-policy.mjs';

// Exercise disagreements that are hard to reproduce across system fonts.
const row=(text,confidence=95)=>({text,words:text.split(' ').map(text=>({text,confidence}))});
const compare=(original,a,b)=>checkPhotoRows([original],[[a],[b]])[0].text;
const pat=row('Please pat the dog.',87),bat=row('Please bat the dog.',96);
assert.equal(compare(bat,pat,pat),bat.text);
assert.equal(compare(row(bat.text,87),row(pat.text,96),row(pat.text,96)),pat.text);
assert.equal(compare(row(pat.text,87),bat,bat),bat.text);
assert.equal(compare(row(pat.text,87),bat,pat),pat.text);
const extra=row('We went xea to the park.');
extra.words[2].confidence=40;
const clean=row('We went to the park.');
assert.equal(compare(extra,clean,clean),clean.text);
assert.equal(compare(extra,extra,clean),extra.text);
const negation=row('We did not go home.',45);
assert.equal(compare(negation,row('We did go home.'),row('We did go home.')),negation.text);
const baseRow=row('Please read the printed farm carefully.');
baseRow.words[4].confidence=48;
const correction=row('Please read the printed form carefully.');
const title=row('Reading guide');
const repeated=[title,correction,correction];
assert.equal(checkPhotoRows([baseRow],[[correction],[correction]])[0].text,correction.text);
assert.equal(checkPhotoRows([baseRow],[[correction],[row('Please read the printed card carefully.')]])[0].text,baseRow.text);
assert.deepEqual(checkPhotoRows([correction,correction],[repeated,repeated]),repeated);
assert.deepEqual(checkPhotoRows([],[repeated,repeated]),repeated);
assert.deepEqual(checkPhotoRows([correction],[repeated,[correction]]),[correction]);
const clipped=row('She came home late.');
const complete=row('She came home very late.');
assert.equal(checkPhotoRows([clipped],[[complete],[complete]])[0].text,complete.text);
assert.deepEqual(checkPhotoRows([title,correction],[[correction],[correction]]),[title,correction]);
const price=row('The ticket costs $32 today.',60);
const different=row('The ticket costs $82 today.');
assert.equal(checkPhotoRows([price],[[different],[different]])[0].text,price.text);

const source=process.argv[2]??'work/isee-photo-reader';
const base='/isee-camera-braille-test/';
const site=path.resolve(source);
const server=createServer(async(req,res)=>{
  try {
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(!pathname.startsWith(base))throw new Error();
    const filename=path.resolve(site,pathname.slice(base.length)||'index.html');
    if(!filename.startsWith(site+path.sep))throw new Error();
    const bytes=await readFile(filename);
    const mime=filename.endsWith('.js')?'text/javascript':filename.endsWith('.html')?'text/html':'application/octet-stream';
    res.writeHead(200,{'Content-Type':mime}).end(bytes);
  }catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url=process.env.CHECK_OCR_URL || 'http://127.0.0.1:'+server.address().port+base;
const browser=await chromium.launch({
  executablePath:process.env.CHROME_PATH??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  args:['--disable-webgl'],headless:true,
});
const menu=['Garden Kitchen','Vegetable curry $8.50','Chicken noodles $6.20','Hot coffee $2.40'];
const paragraph=['Beyond the river','The little boat crossed the river.','A wooden bridge appeared in the mist.','We reached the village just before noon.'];
const sign=['Library Entrance','Open daily from 9 am to 6 pm'];
// Regular rows under a lighting gradient can resemble a curved spine.
const prose=['Visiting the coast',
  'I saw the first boat at dawn.',
  'We followed the path to the harbour.',
  'A small boat crossed the river.',
  'The harbour opens at seven.',
  'I watched the birds take flight.',
  'Looking for shells',
  'The children went down to the beach.',
  'They reached the island by noon.',
  'Rain clouds gathered in the sky.',
  'We returned to the station.',
  'I picked up my bag and left.',
  'The train arrived at five.',
  'The journey home was quiet.'];
const fixtures=[
  ['shadowed illustration',[],{drawing:true,scale:0.54,tilt:2,shadow:0.5,noise:8}],
  ['small paired letters',['Reading practice','Please put the paper in the box.','The puppy sleeps by the beach.',
    'Pack both bags before the picnic.','The book is on the bottom shelf.'],
    {font:'Times New Roman',scale:0.43,shadow:0.46,tilt:1.8,noise:9,blur:1.15}],
  ['slanted first person',prose,{width:1050,height:1520,shadow:0.44,tilt:-1.5,noise:4}],
  ['portrait prose',prose,{width:990,height:1520,shadow:0.42}],
  ['portrait tilt',prose,{width:990,height:1520,tilt:3.2,shadow:0.53}],
  ['portrait small print',prose,{width:990,height:1520,shadow:0.36,scale:0.68,blur:0.38}],
  ['portrait serif',prose,{width:990,height:1520,shadow:0.45,font:'Georgia'}],
  ['turned prose',prose,{width:990,height:1520,rotation:90,shadow:0.5}],
  ['first person',['A day at the museum','I arrived before lunch.','James and I walked inside.','I read the information board.'],{font:'Georgia'}],
  ['chapter heading',['The changing seasons','A closer look','Trees grow new leaves in spring.','Fresh flowers appear in the garden.'],{font:'Times New Roman',tilt:2}],
  ['diagram',[],{diagram:true}],
  ['diagram with text',['Open the window'],{diagram:true}],
  ['monitor fine',['Transit information','Please check the time','Your train is here'],{screen:true,tiny:true,width:1830,height:940,blur:0.55,noise:4}],
  ['monitor inverted',['Train station','Use the front door','Next stop'],{screen:true,tiny:true,width:1920,height:1080,inverted:true,blur:0.45,noise:5}],
  ['icons only',[],{icons:true}],
  ['icons next to print',['River walk','Follow the blue path'],{icons:true}],
  ['thin screen',['Account details','Your next appointment','Monday at 9 am'],{screen:true,small:true,width:1570,height:800,blur:0.55,noise:7,ink:83,paper:207}],
  ['thin dark screen',['Train timetable','Next train arrives','In five minutes'],{screen:true,small:true,width:1536,height:864,inverted:true,blur:0.65,noise:6}],
  ['drawing only',[],{drawing:true}],
  ['drawing with caption',['Library hours'],{drawing:true}],
  ['screen light',['Message centre','Your order is ready','Pick up at gate 12'],{screen:true}],
  ['screen dark',['Reading list','Open the next chapter','Save for later'],{screen:true,inverted:true}],
  ['screen fine',['Boarding pass','Flight SQ 256','Departure at 10:35 am'],{screen:true,small:true,width:1920,height:1080,inverted:true,noise:5}],
  ['book',paragraph,{}],
  ['menu',menu,{prices:true}],
  ['tilt',paragraph,{tilt:7.5}],
  ['shadow',paragraph,{shadow:0.60}],
  ['faded',sign,{ink:184,paper:213,shadow:0.35}],
  ['small',paragraph,{scale:0.36,noise:6}],
  ['dark menu',menu,{inverted:true,prices:true}],
  ['sideways',sign,{rotation:90}],
  ['glare',menu,{prices:true,glare:0.90}],
  ['fine print',paragraph,{scale:0.44,ink:106,shadow:0.51,noise:4}],
  ['wide sign',['Please use the other entrance'],{scale:0.65,width:1420,height:195}],
  ['skewed menu',menu,{prices:true,tilt:-5.5,shadow:0.49}],
  ['left turn',['Museum shop','Take the lift to level 3'],{rotation:-90}],
  ['overhead sign',['EXIT 24'],{scale:0.64,height:235,width:530,tilt:4}],
  ['soft focus',['Library returns','Return books by Friday.','Use the ground floor entrance.'],{font:'Georgia',blur:1.25,shadow:0.38}],
  ['small leaflet',['Visiting hours','Monday to Friday','From 10 am to 4 pm'],{tilt:-3.4,scale:0.37,font:'Times New Roman'}],
  ['uneven notice',['Morning service','Train to Harbour Station','Platform 4 at 11:35 am'],{noise:8,shadow:0.44,tilt:3.6}],
  ['tight menu',['Coffee shop','Black coffee $3.30','Milk tea $3.50','Fruit juice $4.20'],{prices:true,scale:0.64,tilt:1.9}],
  ['backlit sign',['Entrance B','Tickets and information'],{inverted:true,tilt:-4.2,glare:0.38}],
  ['upside down',['Art museum','The gallery opens at noon.','Please keep your ticket.'],{flip:true}],
];
function distance(a,b){
  const row=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    let prev=row[0];
    row[0]=i;
    for(let j=1;j<=b.length;j++){
      const above=row[j];
      row[j]=Math.min(above+1,row[j-1]+1,prev+Number(a[i-1]!==b[j-1]));
      prev=above;
    }
  }
  return row[b.length];
}
async function fixture(page,lines,options) {
  const jpeg=await page.evaluate(({lines,options})=>{
    const {width=1180,height=640,scale=1,prices=false,shadow=0,glare=0,inverted=false,
      tilt=0,rotation=0,ink=28,paper=246,noise=0,font='Arial',blur=0,flip=false}=options;
    const canvas=document.createElement('canvas');
    canvas.width=Math.round((rotation?height:width)*scale);
    canvas.height=Math.round((rotation?width:height)*scale);
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const shade=n=>'rgb('+n+','+n+','+n+')';
    ctx.fillStyle=shade(inverted?ink:paper);
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.translate(canvas.width/2,canvas.height/2);
    ctx.scale(scale,scale);
    ctx.rotate(Math.PI*(tilt+rotation+(flip?180:0))/180);
    ctx.translate(-width/2,-height/2);
    ctx.fillStyle=shade(inverted?paper:ink);
    if(blur)ctx.filter='blur('+blur+'px)';
    lines.forEach((text,i)=>{
      ctx.font=options.screen?(options.tiny?'10px Arial':options.small?'13px Arial':'15px Arial'):lines.length===1?'53px '+font:i?'43px '+font:'bold 65px Georgia';
      const y=options.screen?120+i*32:lines.length===1?122:160+i*98;
      if(prices && i){
        const j=text.indexOf('$');
        ctx.fillText(text.slice(0,j),115,y);
        ctx.fillText(text.slice(j),850,y);
      }else ctx.fillText(text,100,y);
    });
    if(options.drawing){
      ctx.lineWidth=7;
      ctx.beginPath();
      ctx.arc(450,360,130,0,Math.PI*2);
      ctx.moveTo(380,390);
      ctx.quadraticCurveTo(450,480,520,390);
      ctx.stroke();
      ctx.fillRect(390,310,18,22);
      ctx.fillRect(490,310,18,22);
      ctx.font='60px Arial';
      ctx.fillText('☆ ◇ ♡ △ → ≈',615,380);
    }
    if(options.diagram){
      ctx.lineWidth=7;
      ctx.strokeStyle='#1d2f2c';
      for(let i=0;i<4;i++){
        ctx.beginPath();
        ctx.arc(160+i*178,320,48,0,2*Math.PI);
        ctx.stroke();
      }
      ctx.strokeRect(140,420,190,100);
      ctx.strokeRect(390,420,190,100);
      ctx.beginPath();
      ctx.moveTo(330,470);
      ctx.lineTo(390,470);
      ctx.stroke();
    }
    if(options.icons){
      ctx.strokeStyle='#172024';
      ctx.lineWidth=5;
      for(let j=0;j<6;j++){
        const x=125+j*160;
        ctx.beginPath();
        ctx.arc(x,420,43,0,Math.PI*2);
        ctx.moveTo(x-30,420);
        ctx.lineTo(x,400);
        ctx.lineTo(x+30,420);
        ctx.lineTo(x,440);
        ctx.closePath();
        ctx.stroke();
      }
      ctx.font='44px Arial';
      ctx.fillText('⚑ ✿ ⌂ ◁ ☺ ⊗ ♫ ◇ ⏵',110,545);
    }
    const frame=ctx.getImageData(0,0,canvas.width,canvas.height);
    let random=17;
    for(let y=0,i=0;y<canvas.height;y++){
      for(let x=0;x<canvas.width;x++,i+=4){
        const pos=x/canvas.width;
        const illumination=1-shadow*(0.5+0.5*Math.cos(Math.PI*pos));
        const wash=glare*Math.exp(-(((pos-0.56)/0.19)**2));
        random=(Math.imul(random,1664525)+1013904223)>>>0;
        const value=frame.data[i]*illumination*(1-wash)+255*wash+noise*(random/4294967296-0.5);
        frame.data[i]=frame.data[i+1]=frame.data[i+2]=value;
      }
    }
    ctx.putImageData(frame,0,0);
    return canvas.toDataURL('image/jpeg',0.90).split(',')[1];
  },{lines,options});
  return Buffer.from(jpeg,'base64');
}
try{
  const page=await browser.newPage({reducedMotion:'reduce'});
  if(process.env.OCR_DETAILS){
    page.on('console',message=>{if(message.text().startsWith('OCR:'))console.log(message.text());});
    await page.addInitScript(()=>{
      window.Worker=class extends Worker {
        constructor(...args){
          super(...args);
          this.addEventListener('message',({data})=>{
            if(data.status==='resolve' && data.action==='recognize') {
              const words=data.data.blocks.flatMap(b=>b.paragraphs.flatMap(p=>p.lines.flatMap(l=>l.words)));
              console.log('OCR:',data.data.confidence,words.map(word=>word.text+':'+Math.round(word.confidence)).join(' '));
            }
          });
        }
      };
    });
  }
  await page.goto(url);
  let errors=0,characters=0,exact=0,count=0;
  for(const [name,expected,options] of fixtures){
    if(process.argv[3]&&!name.includes(process.argv[3]))continue;
    const buffer=await fixture(page,expected,options);
    const started=Date.now();
    await page.locator('#photo-source-file').setInputFiles({name:'page.jpg',mimeType:'image/jpeg',buffer});
    await page.waitForFunction(()=>!document.getElementById('photo-results').hidden ||
      document.getElementById('photo-progress').dataset.state==='error', null, {timeout:100000});
    const lines=await page.locator('#photo-lines li').allTextContents();
    if(expected.length){
      const turn=await page.locator('#photo-preview').evaluate(img=>img.style.getPropertyValue('--turn'));
      const degrees=Number.parseFloat(turn);
      assert.equal(((degrees+(options.rotation||0)+(options.flip?180:0))%360)+360,360,name+' preview orientation');
      assert.equal(await page.locator('#photo-bar').evaluate(bar=>bar.value),100);
    }
    const target=expected.join(' '),actual=lines.join(' ');
    const edit=distance(target,actual);
    if(!edit)exact++;
    errors+=edit;
    characters+=target.length;
    count++;
    console.log(JSON.stringify({name,errors:edit,chars:target.length,ms:Date.now()-started,lines,summary:await page.locator('#photo-progress').textContent()}));
    await page.locator('#clear-photo').click();
  }
  assert(count);
  console.log(JSON.stringify({exact,count,errors,characters,characterErrorRate:characters?(100*errors/characters).toFixed(2)+'%':'n/a'}));
  assert.equal(exact,count,'A recognition fixture produced unexpected text');
}finally{
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
