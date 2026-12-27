import { createPhotoReader } from './photo-engine.mjs';
import { liveCandidates, confirmLive, mergeLiveLog } from './live-policy.mjs';

function difference(a,b) {
  if(!a || !b) return Infinity;
  let bias=0;
  for(let i=1;i<a.length;i+=4) bias+=a[i]-b[i];
  bias/=a.length/4;
  let total=0;
  // Auto-exposure and a monitor's brightness flicker are not camera movement.
  for(let i=1;i<a.length;i+=4) total+=Math.abs(a[i]-b[i]-bias);
  return total/(a.length/4);
}

function thumbnail(session,video,area) {
  const canvas=session.thumbnail;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(video,...area,0,0,canvas.width,canvas.height);
  return ctx.getImageData(0,0,canvas.width,canvas.height).data;
}

// Skip repeated frames when a reader holds the camera still. Use a small
// sample of the green channel so this costs much less than another scan.
function changed(session,video,area) {
  const pixels = thumbnail(session,video,area);
  const previous = session.previous;
  if (previous && !session.needCheck && performance.now()-session.lastRead < session.retryAfter && difference(pixels,previous)<0.45) return false;
  if (previous && difference(pixels,previous)>12) session.history=[];
  session.previous = pixels;
  session.lastRead = performance.now();
  return true;
}

// Compare the fine edges of two nearby frames while autofocus settles.
// A small preview keeps full resolution readback out of the capture loop.
function edgeScore(preview,video,area) {
  const ctx=preview.getContext('2d',{willReadFrequently:true});
  const {width,height}=preview;
  ctx.drawImage(video,...area,0,0,width,height);
  const pixels=ctx.getImageData(0,0,width,height).data;
  let score=0;
  for (let y=1;y<height-1;y++) {
    for (let x=1;x<width-1;x++) {
      const i=4*(y*width+x)+1;
      const edge=4*pixels[i]-pixels[i-4]-pixels[i+4]-pixels[i-4*width]-pixels[i+4*width];
      if (Math.abs(edge)>24) score+=Math.min(240,Math.abs(edge));
    }
  }
  return score;
}

export function connectLiveScan({onOpen, onRead, onPhoto}) {
  const el = id => document.getElementById('live-'+id);
  const dialog = el('dialog'), video = el('feed'), toggle = el('toggle');
  const log = el('lines'), scroll = el('scroll'), status = el('status');
  const clear = el('clear'), copy = el('copy'), read = el('read');
  const capture=el('capture');
  const buttons = document.querySelectorAll('[data-open-live]');
  const focus = el('focus'), guide = el('guide');
  const lines = [];
  let active, revision = 0;

  function scanArea() {
    const w=video.videoWidth, h=video.videoHeight;
    if (!focus.checked || !w || !h) return [0,0,w,h];
    const width=Math.round(w*0.76), height=Math.round(h*0.44);
    return [Math.floor((w-width)/2),Math.floor((h-height)/2),width,height];
  }

  function fitGuide() {
    const enabled = focus.checked && !!video.srcObject && video.videoWidth > 0;
    guide.classList.toggle('focused',enabled);
    if (!enabled) return;
    const [, , width,height]=scanArea();
    const scale=Math.min(video.clientWidth/video.videoWidth,video.clientHeight/video.videoHeight);
    guide.style.width=width*scale+'px';
    guide.style.height=height*scale+'px';
  }
  new ResizeObserver(fitGuide).observe(video);
  video.addEventListener('resize',fitGuide);
  focus.addEventListener('change',()=>{
    revision++;
    fitGuide();
    if (active) {
      active.previous = null;
      active.history=[];
      active.needCheck=true;
      active.attempt=0;
      report(focus.checked ? 'Place the text inside the orange box and hold still.' : 'Scanning the full frame.');
    }
  });

  function report(message, error=false) {
    status.dataset.error = String(error);
    if (status.textContent !== message) status.textContent = message;
  }
  function controls(state) {
    el('state').textContent = state;
    el('state').dataset.active = String(!!video.srcObject);
    el('placeholder').hidden = !!video.srcObject;
    toggle.querySelector('span').textContent = active ? 'Stop camera' : 'Start camera';
    capture.disabled=!video.srcObject || video.readyState<2;
    clear.disabled = copy.disabled = read.disabled = !lines.length;
    el('empty').hidden = !!lines.length;
    el('count').textContent = lines.length + (lines.length===1 ? ' line' : ' lines');
  }
  function append(batch) {
    const follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 35;
    const merged=mergeLiveLog(lines,batch);
    if(merged.length===lines.length) return;
    lines.splice(0,lines.length,...merged);
    lines.forEach((text,index)=>{
      const next=log.children[index];
      if(next?.textContent===text) return;
      const item = document.createElement('li');
      item.textContent = text;
      log.insertBefore(item,next??null);
    });
    if (follow) scroll.scrollTop = scroll.scrollHeight;
  }
  function stop(message='Camera stopped.', error=false) {
    const previous = active;
    active = undefined;
    revision++;
    clearTimeout(previous?.timer);
    previous?.controller.abort();
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    fitGuide();
    controls('Off');
    report(message,error);
  }
  function close() {
    stop();
    if (dialog.open) dialog.close();
  }

  async function scan(session) {
    if (active !== session) return;
    const current = revision;
    try {
      const area = scanArea();
      if (video.readyState >= 2 && video.videoWidth && video.videoHeight && changed(session,video,area)) {
        const canvas = session.canvas;
        const scale = Math.min(1,1920 / Math.max(area[2],area[3]));
        const w = Math.round(area[2]*scale), h = Math.round(area[3]*scale);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        const ctx=canvas.getContext('2d',{willReadFrequently:true});
        ctx.drawImage(video,...area,0,0,w,h);
        const initial=edgeScore(session.preview,video,area);
        await new Promise(resolve=>setTimeout(resolve,120));
        if (active !== session) return;
        const latestArea = scanArea();
        if (current !== revision || video.readyState < 2 ||
            area.some((n,i)=>n!==latestArea[i])) {
          session.previous = null;
          session.history=[];
          session.timer=setTimeout(()=>scan(session),120);
          return;
        }
        if (difference(session.previous,thumbnail(session,video,area))>8) {
          report('Hold the camera steady while it focuses.');
          session.previous=null;
          session.timer=setTimeout(()=>scan(session),180);
          return;
        }
        if (edgeScore(session.preview,video,area)>initial) ctx.drawImage(video,...area,0,0,w,h);
        const started=performance.now();
        report('Reading the text…');
        const result = await session.reader.read(canvas,session.attempt);
        if (active !== session) return;
        session.ready=true;
        if (current === revision) {
          const moved=difference(session.previous,thumbnail(session,video,area))>12;
          const candidates=liveCandidates(result);
          const now=performance.now();
          session.history=session.history.filter(frame=>now-frame.time<Math.max(15000,(now-started)*3));
          const confirmed=confirmLive(candidates,session.history.map(frame=>frame.lines),{moving:moved});
          session.lastRead = performance.now();
          session.failures=0;
          session.attempt=confirmed.lines.length?0:session.attempt+1;
          session.history.push({time:now,lines:candidates.map(line=>line.text)});
          session.history=session.history.slice(-3);
          session.needCheck=!!confirmed.pending.length || (!confirmed.lines.length && session.attempt<3);
          session.retryAfter=confirmed.lines.length?1800:1400;
          if (moved) {
            session.history=[];
            session.needCheck=true;
            report('The camera moved. Hold still to read the new text.');
          } else if (!candidates.length) {
            report('No clear text yet. Move closer or use Focus on centre. Capture page checks a still image in more detail.');
          } else {
            append(confirmed.lines);
            if (confirmed.pending.length) {
              report('Checking unclear lines. Keep the text steady.');
            } else {
              report('Text read. Move slowly down the page, keeping one line in view.');
            }
          }
          el('timing').textContent='Last scan '+((performance.now()-started)/1000).toFixed(1)+' s';
          controls('Scanning');
        }
      }
      // Never queue frames behind a slow recognition pass on a phone.
      session.timer = setTimeout(()=>scan(session),session.needCheck ? 160 : 450);
    } catch (error) {
      if (active !== session) return;
      // Recover a stalled recognition worker once, retaining the log and camera.
      session.reader.close();
      if (++session.failures>1) {
        stop('Reading stalled. Restart the camera or use Scan a photo for this page.',true);
        return;
      }
      report('Restarting the text reader. Your scanned text is saved.');
      session.ready=false;
      session.reader=makeReader(session);
      session.previous=null;
      session.history=[];
      session.needCheck=true;
      session.timer=setTimeout(()=>scan(session),250);
    }
  }

  function makeReader(session) {
    return createPhotoReader(session.controller.signal,message=>{
      if(active!==session || session.ready) return;
      const percent=Number.isFinite(message.progress)?' '+Math.round(message.progress*100)+'%':'';
      report((message.status==='recognizing text'?'Reading text':'Preparing English reader')+percent+'…');
    },{live:true});
  }

  async function start() {
    if (active || !dialog.open) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      stop('Camera unavailable. Open the HTTPS site in a browser or use Scan a photo.',true);
      return;
    }
    const session = {controller:new AbortController(), canvas:document.createElement('canvas'),history:[],needCheck:true,attempt:0,failures:0};
    session.preview = document.createElement('canvas');
    session.preview.width = 640;
    session.preview.height = 400;
    session.thumbnail = document.createElement('canvas');
    session.thumbnail.width = 128;
    session.thumbnail.height = 96;
    revision++;
    active = session;
    controls('Starting');
    report('Allow camera access to begin.');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio:false, video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1440}},
      });
      if (active !== session) {
        stream.getTracks().forEach(track=>track.stop());
        return;
      }
      video.srcObject = stream;
      const track = stream.getVideoTracks()[0];
      if (track.getCapabilities?.().focusMode?.includes('continuous')) {
        await track.applyConstraints({advanced:[{focusMode:'continuous'}]}).catch(()=>{});
        if (active !== session) return;
      }
      track.addEventListener('ended',()=>{
        if (active === session) stop('Camera disconnected. Reconnect and start again.',true);
      });
      await video.play();
      if (active !== session) return;
      fitGuide();
      controls('Preparing');
      report('Preparing English reader. The first visit downloads its reading files…');
      session.reader = makeReader(session);
      // Show model loading separately from scanning. Do not capture an old
      // frame then spend the first several seconds loading the model behind it.
      let timer;
      try {
        await Promise.race([session.reader.ready(),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('Reader loading timed out.')),60000);
        })]);
      } finally {clearTimeout(timer);}
      if (active !== session) return;
      session.ready=true;
      controls('Scanning');
      report('Looking for English text on paper or a screen…');
      scan(session);
    } catch (error) {
      if (active !== session) return;
      stop(session.reader ? 'The English reader could not load. Check your connection and restart the camera.' : error.name === 'NotAllowedError'
        ? 'Allow camera access in your browser settings, then start again.'
        : 'Camera unavailable. Check the connection or choose a photo.',true);
    }
  }

  for (const button of buttons) button.addEventListener('click',()=>{
    onOpen();
    dialog.showModal();
    start();
  });
  toggle.addEventListener('click',()=>active ? stop() : start());
  clear.addEventListener('click',()=>{
    revision++;
    if (active) {
      active.previous = null;
      active.history=[];
      active.needCheck=true;
      active.attempt=0;
    }
    lines.length = 0;
    log.replaceChildren();
    controls(el('state').textContent);
    report(active ? 'Log cleared. Scanning continues.' : 'Log cleared.');
    toggle.focus();
  });
  capture.addEventListener('click',()=>{
    if(!active || !video.videoWidth || !video.videoHeight) return;
    const area=scanArea(),canvas=document.createElement('canvas');
    canvas.width=area[2];canvas.height=area[3];
    canvas.getContext('2d').drawImage(video,...area,0,0,canvas.width,canvas.height);
    close();
    canvas.toBlob(blob=>{
      if(blob) onPhoto?.(blob);
    },'image/png');
  });
  copy.addEventListener('click',async()=>{
    const current = revision;
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      if (current === revision) report('Text copied.');
    } catch {
      if (current !== revision) return;
      const range = document.createRange();
      range.selectNodeContents(log);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      report('Text selected. Use your device’s Copy command.');
    }
  });
  read.addEventListener('click',async()=>{
    stop('Preparing Braille…');
    const current = revision;
    try {
      await onRead([...lines],()=>dialog.open && current === revision);
    } catch {
      if (dialog.open && current === revision) report('Could not load Braille. Check the connection and try again.',true);
    }
  });
  el('close').addEventListener('click',close);
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    close();
  });
  window.addEventListener('pagehide',close);
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden && active) stop('Camera stopped while the page was hidden.');
  });
  return {close,buttons};
}
