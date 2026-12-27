import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

const directory = path.resolve(process.argv[2] ?? 'work/photo-website');
const basePath = '/isee-tactile-reader/';
const screenshotDirectory = process.env.PHOTO_SCREENSHOTS;
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.gz': 'application/octet-stream',
  '.data': 'application/octet-stream',
};
const server = createServer(async (request, response) => {
  if(request.url==='/favicon.ico'){
    response.writeHead(204).end();
    return;
  }
  try {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (!pathname.startsWith(basePath)) throw new Error('Outside of the Pages path');
    const relative = pathname.slice(basePath.length) || 'index.html';
    const file = path.resolve(directory, relative);
    if (!file.startsWith(directory + path.sep)) throw new Error('Outside of site');
    const content = await readFile(file);
    response.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    response.end(content);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const address = 'http://127.0.0.1:' + server.address().port + basePath;
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

async function printedImage(page, rows, name, { width = 1200, height = 740, tilt = 0 } = {}) {
  const encoded = await page.evaluate(({ rows, width, height, tilt }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fdf7eb';
    context.fillRect(0, 0, width, height);
    context.translate(width / 2, height / 2);
    context.rotate(tilt);
    context.translate(-width / 2, -height / 2);
    if (name==='mixed-media.jpg') {
      context.fillStyle='#547766';
      context.fillRect(640,100,450,190);
      context.fillStyle='#ffd080';
      context.beginPath();
      context.arc(830,170,46,0,2*Math.PI);
      context.fill();
    }
    context.fillStyle = '#202925';
    for (const [text, x, y, size, weight = 'normal'] of rows) {
      context.font = weight + ' ' + size + 'px Arial';
      context.fillText(text, x, y);
    }
    return canvas.toDataURL('image/jpeg', 0.91).split(',')[1];
  }, { rows, width, height, tilt });
  return { name, mimeType: 'image/jpeg', buffer: Buffer.from(encoded, 'base64') };
}

async function scan(page, fixture, camera = false) {
  await page.evaluate(()=>{
    const bar=document.querySelector('#photo-bar');
    window.photoObserver?.disconnect();
    window.photoValues=[];
    window.photoObserver=new MutationObserver(()=>window.photoValues.push(bar.value));
    window.photoObserver.observe(bar,{attributes:true,attributeFilter:['value']});
  });
  if(camera) {
    const picker=page.waitForEvent('filechooser');
    await page.locator('#take-photo').click();
    const selected=await picker;
    assert.equal(await selected.element().getAttribute('capture'),'environment');
    await selected.setFiles(fixture);
  } else {
    await page.locator('#photo-source-file').setInputFiles(fixture);
  }
  try {
    await page.waitForFunction(()=>!document.getElementById('photo-results').hidden
      || document.getElementById('photo-progress').dataset.state==='error',null,{timeout:65000});
    assert(await page.locator('#photo-results').isVisible());
  } catch (error) {
    const status = await page.locator('#photo-progress').textContent();
    throw new Error('Photo scan did not finish: ' + status, { cause: error });
  }
  const values=await page.evaluate(()=>window.photoValues);
  assert(values.some(n=>n>0 && n<100) && values.at(-1)===100,JSON.stringify(values));
  assert(values.every((n,i)=>!i || n>=values[i-1]),'Photo progress went backwards');
  return page.locator('#photo-lines li').allTextContents();
}

async function masks(page) {
  return page.locator('#braille .cell').evaluateAll(cells => cells.map(cell=>Array.from(cell.children)
    .reduce((mask,dot,index)=>dot.classList.contains('up') ? mask | (1<<index) : mask,0)));
}

try {
  if (screenshotDirectory) await mkdir(screenshotDirectory,{recursive:true});
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 1050 },reducedMotion:'reduce' });
  const requests = [];
  const diagnostics = [];
  desktop.on('request', request => requests.push(request.url()));
  desktop.on('console', entry => {
    if (entry.type()==='error' && !/^Estimating resolution as \d+$/.test(entry.text())){
      diagnostics.push(entry.text());
      if(process.env.PHOTO_DEBUG) console.log('Browser:',entry.text());
    }
  });
  desktop.on('response',response=>{
    if(process.env.PHOTO_DEBUG)console.log(response.status(),response.url());
  });
  desktop.on('pageerror', error => diagnostics.push(error.message));
  await desktop.goto(address);
  await desktop.locator('#open-photo').click();
  const book = await printedImage(desktop,[
    ['The Lantern',91,125,71,'bold'],
    ['Maya found a small lantern beside the window.',91,252,43],
    ['She carried it through the garden.',91,328,43],
    ['The path was quiet.',91,404,43],
  ],'book-photo.jpg',{tilt:0.018});
  assert.deepEqual(await scan(desktop,book),[
    'The Lantern','Maya found a small lantern beside the window.',
    'She carried it through the garden.','The path was quiet.',
  ]);
  // Book above and bulletin below cover single and double columns. Feed
  // the remaining layouts through the same OCR and Braille path as uploads.
  const column=(x,y,lines)=>lines.map((text,i)=>[text,x,y+i*53,30]);
  const market=column(50,220,['Market news','Fruit arrives early.','The stalls open today.']);
  const boats=column(455,220,['Boat trips','The river is calm.','Tickets are on sale.']);
  const parks=column(850,220,['Park walks','The path is open.','Bring some water.']);
  const pages=[
    ['multi-column',[...market,...boats,...parks]],
    ['headings',[['The Sunday paper',230,78,60,'bold'],['News from around the town',272,155,39],...market,...parks]],
    ['paragraph',[
      ['After a long morning, we walked into the village.',70,130,36],
      ['The square was quiet and the shops were open.',42,185,36],
      ['We stopped for tea.',42,240,36],
      ['Then we followed the river back to the old bridge.',70,295,36]]],
    ['editorial',[
      ['A day at the riverside market',120,94,58,'bold'],...market,...boats,...parks,
      ['More stories from around the neighbourhood',80,445,43,'bold'],
      ...column(65,534,['School news','Classes start today.']),
      ...column(687,534,['Library hours','Books are due today.'])]],
    ['mixed-column',[
      ['This week the town welcomed hundreds of visitors to the market.',45,87,35],
      ...market,...boats,...parks,
      ['The next market will take place on Saturday morning.',45,475,36]]],
    ['changing-width',[
      ...column(42,107,['Morning news','The store opens soon.','Bread is ready.']),
      ...column(640,107,['Travel times','Trains leave at noon.','Tickets are available.']),
      ...[...market,...boats,...parks].map(([text,x,y,size])=>[text,x,y+184,size])]],
    ['asymmetric',[
      ...column(45,95,['River report','The water level is lower.','All boats can travel safely.','The harbour opens at noon.']),
      ...column(610,189,['Local events','Families arrive early.','Music starts at noon.'])]],
    ['sidebar',[
      ...column(55,125,['The garden opens to visitors in June.','The main entrance is near the lake.','Visitors can walk around the garden.','All the paths are open again.']),
      ...column(865,177,['Quick facts','Free entry','Open daily'])]],
    ['mixed-media',[
      ...column(55,122,['The evening sky','We watched the setting sun.','The trees grew darker.','We packed our bags.','We headed home at dusk.']),
      ...column(642,349,['Sunset over the hills','Photo by Alice'])]],
  ];
  const transcript=desktop.locator('#transcript');
  assert.equal(await transcript.textContent(),'The Lantern');
  assert.deepEqual((await masks(desktop)).slice(0,4),[32,30,19,17]);
  await desktop.getByRole('button',{name:'Next line',exact:true}).click();
  assert.equal(await transcript.textContent(),'Maya found a small lantern beside the window.');
  await desktop.getByRole('button',{name:'Next cells',exact:true}).click();
  assert.equal(await desktop.locator('#braille-part').textContent(),'Part 2 of 2');
  assert.equal(await transcript.textContent(),'Maya found a small lantern beside the window.');
  await desktop.getByRole('button',{name:'Word',exact:true}).click();
  assert.equal(await transcript.textContent(),'Maya');
  await desktop.getByRole('button',{name:'Next word',exact:true}).click();
  assert.equal(await transcript.textContent(),'found');
  await desktop.getByRole('button',{name:'Previous word',exact:true}).click();
  assert.equal(await transcript.textContent(),'Maya');
  await desktop.getByRole('button',{name:'Line',exact:true}).click();
  assert.match(await desktop.locator('#page-count').innerText(),/^Line 2 of 4$/);
  assert.equal(await transcript.textContent(),'Maya found a small lantern beside the window.');

  const paper = await printedImage(desktop,[
    ['WEEKEND BULLETIN',263,122,60,'bold'],
    ['Market news',85,270,38,'bold'], ['Bridge news',676,270,38,'bold'],
    ['The stalls open early.',85,329,35], ['The bridge is open.',676,329,35],
    ['Fruit is on sale.',85,385,35], ['Workers return Monday.',676,385,35],
  ],'two-column-paper.jpg');
  assert.deepEqual(await scan(desktop,paper),[
    'WEEKEND BULLETIN','Market news','The stalls open early.','Fruit is on sale.',
    'Bridge news','The bridge is open.','Workers return Monday.',
  ]);
  assert.match(await desktop.locator('#photo-progress').textContent(),/Columns ordered left to right/);
  if (screenshotDirectory) {
    await desktop.locator('#photo-transcript summary').click();
    await desktop.screenshot({path:path.join(screenshotDirectory,'desktop.jpg'),fullPage:true});
  }
  await desktop.getByLabel('Reading order').selectOption('single');
  assert.equal((await desktop.locator('#photo-lines li').allTextContents())[1],'Market news Bridge news');
  await desktop.getByRole('button',{name:'Clear photo'}).click();
  assert.equal(await desktop.locator('#photo-lines li').count(),0);
  assert.equal(await desktop.locator('#photo-preview').getAttribute('src'),null);
  await desktop.locator('#sample').selectOption('sign');
  await desktop.getByRole('button',{name:'Run simulated scan'}).click();
  await desktop.waitForFunction(()=>document.querySelector('#transcript').textContent==='Welcome to the museum.');

  for (const [name,rows] of pages) {
    const image=await printedImage(desktop,rows,name+'.jpg');
    const actual=await scan(desktop,image);
    assert.deepEqual(actual,rows.map(row=>row[0]),name+' reading order: '+JSON.stringify(actual));
    console.log(name+' passed');
  }
  const mobile = await browser.newPage({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true, deviceScaleFactor:1,reducedMotion:'reduce' });
  await mobile.goto(address);
  await mobile.locator('#open-photo').click();
  assert.equal(await mobile.locator('#photo-source-camera').getAttribute('capture'),'environment');
  const menu = await printedImage(mobile,[
    ['Lunch Menu',118,122,73,'bold'],
    ['Chicken Rice',120,270,49], ['$6.50',755,270,49],
    ['Iced Tea',120,375,49], ['$2.00',755,375,49],
  ],'printed-menu.jpg',{tilt:Math.PI});
  assert.deepEqual(await scan(mobile,menu,true),['Lunch Menu','Chicken Rice $6.50','Iced Tea $2.00']);
  assert.equal(await mobile.locator('#photo-preview').evaluate(img=>img.style.getPropertyValue('--turn')),'180deg');
  await mobile.locator('#go-to-braille').click();
  await mobile.getByRole('button',{name:'Next line',exact:true}).click();
  assert.equal(await mobile.locator('#transcript').textContent(),'Chicken Rice $6.50');
  assert((await masks(mobile)).some(mask=>mask===60),'Expected a Braille numeric indicator in the price');
  await mobile.getByRole('button',{name:'Word',exact:true}).click();
  assert.equal(await mobile.locator('#transcript').textContent(),'Chicken');
  await mobile.getByRole('button',{name:'Next word',exact:true}).click();
  assert.equal(await mobile.locator('#transcript').textContent(),'Rice');
  await mobile.getByRole('button',{name:'Next word',exact:true}).click();
  assert.equal(await mobile.locator('#transcript').textContent(),'$6.50');
  assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth),390);
  if (screenshotDirectory) await mobile.screenshot({path:path.join(screenshotDirectory,'mobile.jpg')});

  const blank=await printedImage(desktop,[],'blank-page.jpg');
  await desktop.locator('#photo-source-file').setInputFiles(blank);
  await desktop.waitForFunction(()=>document.querySelector('#photo-progress').dataset.state==='error');
  assert.match(await desktop.locator('#photo-progress').textContent(),/No printed text/);
  assert(await desktop.isHidden('#photo-meter'));
  assert.equal((await masks(desktop)).every(n=>n===0),true);
  await desktop.locator('#photo-source-file').setInputFiles(book);
  await desktop.getByRole('button',{name:'Clear photo'}).click();
  assert.equal(await desktop.locator('#photo-session').isVisible(),false);
  assert(await desktop.isHidden('#photo-meter'));
  assert.equal(await desktop.locator('#photo-lines li').count(),0);
  // A simulated video source exercises the capture path without using anyone's camera.
  await desktop.evaluate(() => {
    const sheet = document.createElement('canvas');
    sheet.width=1260;
    sheet.height=840;
    const context=sheet.getContext('2d');
    context.fillStyle='#fff9ee';
    context.fillRect(0,0,1260,840);
    context.fillStyle='#161d1a';
    context.font='bold 72px Arial';
    context.fillText('Garden Cafe',100,170);
    context.font='56px Arial';
    context.fillText('Green tea',100,315);
    context.fillText('Fresh bread',100,415);
    navigator.mediaDevices.getUserMedia=async options=>{
      if(options.audio!==false)throw new Error('Audio was requested');
      window.photoTestStream=sheet.captureStream(8);
      const track=window.photoTestStream.getVideoTracks()[0];
      const paint=setInterval(()=>{
        if(track.readyState==='ended')return clearInterval(paint);
        context.fillRect(0,0,2,2);
        track.requestFrame();
      },110);
      return window.photoTestStream;
    };
  });
  await desktop.locator('#take-photo').click();
  await desktop.locator('#capture-frame:enabled').waitFor();
  await desktop.keyboard.press('Escape');
  assert(await desktop.evaluate(()=>window.photoTestStream.getTracks().every(track=>track.readyState==='ended')));
  await desktop.locator('#take-photo').click();
  await desktop.locator('#capture-frame:enabled').waitFor();
  if (screenshotDirectory) await desktop.screenshot({path:path.join(screenshotDirectory,'camera.jpg')});
  await desktop.locator('#capture-frame').click();
  assert(await desktop.evaluate(()=>window.photoTestStream.getTracks().every(track=>track.readyState==='ended')));
  await desktop.locator('#photo-results').waitFor({state:'visible',timeout:65000});
  assert.deepEqual(await desktop.locator('#photo-lines li').allTextContents(),['Garden Cafe','Green tea','Fresh bread']);
  await desktop.evaluate(()=>{
    navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Permission denied','NotAllowedError');};
  });
  await desktop.locator('#take-photo').click();
  await desktop.locator('#camera-message').waitFor();
  assert.match(await desktop.locator('#camera-message').textContent(),/Camera access is off/);
  assert.equal(await desktop.locator('#transcript').innerText(),'Garden Cafe');
  assert.equal(requests.some(url=>!url.startsWith(address) && !url.startsWith('blob:') && !url.startsWith('data:')),false);
  assert.deepEqual(diagnostics,[]);
  console.log('Browser OCR passed for a tilted book page, two-column page, price menu, webcam frame and blank image. Line and word controls, long-line parts, camera cleanup, denied permission, preset recovery and local-only requests passed.');
} finally {
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
