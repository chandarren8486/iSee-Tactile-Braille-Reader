import { createPhotoReader } from './photo-engine.mjs';
import { liveCandidates, createLiveTrack, trackLiveView, mergeLiveLog } from './live-policy.mjs';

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

// Sample cheaply while idle. Motion triggers a new read, never a veto on a
// captured frame. Only one frame can be in recognition at any time.
function changed(session,video,area) {
  const pixels = thumbnail(session,video,area);
  const delta = difference(pixels,session.previous);
  const elapsed = performance.now()-session.lastRead;
  if (!session.needCheck && elapsed < session.retryAfter && delta < 1.2) return false;
  // Pixel movement requests a fresh read; text continuity decides whether
  // it belongs to the same view. Shake must never erase verification.
  session.previous = pixels;
  return true;
}

export function connectLiveScan({onOpen, onRead, onPhoto}) {
  const el = id => document.getElementById('live-'+id);
  const dialog = el('dialog'), video = el('feed'), toggle = el('toggle');
  const log = el('lines'), scroll = el('scroll'), status = el('status');
  const clear = el('clear'), copy = el('copy'), read = el('read');
  const capture=el('capture');
  const buttons = document.querySelectorAll('[data-open-live]');
  const focus = el('focus'), guide = el('guide');
  const progress=el('progress'), bar=el('bar'), preview=el('preview');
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
      resetView(active);
      controls(el('state').textContent);
      report(focus.checked ? 'Place the text inside the orange box and hold still.' : 'Scanning the full frame.');
    }
  });

  function report(message, error=false) {
    status.dataset.error = String(error);
    if (status.textContent !== message) status.textContent = message;
  }
  function showProgress(percent=0,title='Current view',detail='Hold steady for three checks.') {
    const ready=percent===100;
    progress.dataset.ready=String(ready);
    bar.value=percent;
    el('percent').textContent=percent+'%';
    el('stage').textContent=title;
    el('detail').textContent=detail;
    bar.setAttribute('aria-valuetext',percent+'%. '+title+'. '+detail);
    preview.querySelector('strong').textContent=percent>=90 && !ready?'Available to read · checking continues':'Checking this view';
    preview.hidden=ready || !percent;
    if (preview.hidden) preview.querySelector('p').textContent='';
  }

  function resetView(session) {
    session.previous=null;
    session.track=createLiveTrack();
    session.needCheck=true;
    session.attempt='fast';
    session.misses=0;
    session.rechecks=0;
    session.verified=false;
    session.draft=[];
    showProgress();
  }

  function controls(state) {
    el('state').textContent = state;
    el('state').dataset.active = String(!!video.srcObject);
    el('placeholder').hidden = !!video.srcObject;
    toggle.querySelector('span').textContent = active ? 'Stop camera' : 'Start camera';
    capture.disabled=!video.srcObject || video.readyState<2;
    clear.disabled = !lines.length && preview.hidden;
    copy.disabled = !lines.length;
    read.disabled=active
      ? !(active.verified && lines.length || active.track.progress.percent>=90 && active.draft.length)
      : !lines.length;
    el('empty').hidden = !!lines.length || !preview.hidden;
    const saved=lines.reduce((n,line)=>n+line.split(/\s+/).length,0);
    el('count').textContent=saved+(saved===1?' word saved':' words saved');
  }
  function append(batch) {
    const follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 35;
    const merged=mergeLiveLog(lines,batch);
    if(merged.length===lines.length && merged.every((text,i)=>lines[i]===text)) return;
    lines.splice(0,lines.length,...merged);
    lines.forEach((text,index)=>{
      const next=log.children[index];
      if(next?.textContent===text) return;
      const item = document.createElement('li');
      item.textContent = text;
      if(next) next.replaceWith(item);
      else log.append(item);
    });
    while(log.children.length>lines.length) log.lastElementChild.remove();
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
    showProgress(0,'Camera off',lines.length?'Saved text is available in Braille.':'Start the camera to check text.');
    el('timing').textContent='';
    controls('Off');
    report(message,error);
  }
  function close() {
    stop();
    if (dialog.open) dialog.close();
  }

  function checkView(session,result,now) {
    const frame=liveCandidates(result).map(item=>item.text);
    session.lastRead=now;
    const check=trackLiveView(session.track,frame);
    if (!frame.length) {
      session.verified=false;
      session.misses++;
      session.attempt=['fast','fine','enhance','rotate'][session.misses%4];
      session.needCheck=session.misses<3;
      session.retryAfter=1200;
      if(check.percent){
        showProgress(check.percent,'Tracking paused','Your checks are kept. Bring the same text back into view.');
        report('Text briefly unclear. Your scanning progress is saved.');
      } else {
        showProgress(0,'Looking for text','Move closer or try Focus on centre.');
        report('No clear text yet. Keep the print in view.');
      }
      return;
    }
    if(check.paused){
      session.verified=false;
      session.needCheck=true;
      session.retryAfter=550;
      showProgress(check.percent,'Finding the page','Your checks are kept while the camera finds matching text.');
      report('Checking whether this is the same page.');
      return;
    }
    session.verified=check.verified;
    session.draft=check.verified?check.lines:frame;
    if(check.retained){
      session.needCheck=false;
      session.retryAfter=3500;
      showProgress(100,'Ready for Braille','Checked text is retained as you move.');
      report('Ready for Braille. Read now or move down with one line overlapping.');
      return;
    }
    session.misses=0;
    // A disagreement needs different evidence, not an endless identical pass.
    if(check.checks>=3 && !check.verified){
      session.rechecks=(session.rechecks??0)+1;
      session.attempt=['order','fine','enhance'][session.rechecks%3];
    } else {
      session.rechecks=0;
      session.attempt=check.checks===2?'order':'fine';
    }
    session.needCheck=check.checks<3;
    session.retryAfter=session.verified?3500:550;
    const count=check.words+(check.words===1?' word':' words');
    if(session.verified){
      append(check.lines);
      showProgress(100,'Ready for Braille',count+' checked in this view · 3 of 3 checks');
      report('Ready for Braille. Read now or move down with one line overlapping.');
      return;
    }
    preview.querySelector('p').textContent=frame.join('\n');
    if(check.checks<3){
      showProgress(check.percent,'Current view · '+check.checks+' of 3 checks',count+' detected. Hold steady.');
      report(check.checks===1?'Checking the words. Hold steady.':'Checking the reading order. Hold steady.');
    } else {
      const message=check.remaining?check.matched+' of '+count+' checked · '+check.remaining+' still unclear.':'Words checked. Confirming line order.';
      const tip=session.rechecks>=3?' Move closer or use Capture page for a sharper scan.':' Keep the text in view.';
      const available=check.percent>=90?' You can read now; some words are not fully checked.':'';
      showProgress(check.percent,'Checking remaining text',message+available+tip);
      report(message+available+tip);
    }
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
        const started=performance.now();
        const result = await session.reader.read(canvas,session.attempt);
        if (active !== session) return;
        session.ready=true;
        session.failures=0;
        const now=performance.now();
        const latestArea=scanArea();
        if (current===revision && area.every((n,i)=>n===latestArea[i])) {
          checkView(session,result,now);
          el('timing').textContent='Last scan '+((now-started)/1000).toFixed(1)+' s';
          controls('Scanning');
        } else {
          resetView(session);
        }
      }
      // Sample the latest view as soon as OCR is free. Skip idle frames without
      // imposing the same delay on a new page or a line awaiting confirmation.
      session.timer = setTimeout(()=>scan(session),session.needCheck ? 35 : 95);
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
      resetView(session);
      session.timer=setTimeout(()=>scan(session),250);
    }
  }

  function makeReader(session) {
    return createPhotoReader(session.controller.signal,message=>{
      if(active!==session || session.ready || !video.srcObject) return;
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
    const session = {controller:new AbortController(), canvas:document.createElement('canvas'),failures:0};
    session.thumbnail = document.createElement('canvas');
    session.thumbnail.width = 128;
    session.thumbnail.height = 96;
    revision++;
    active = session;
    resetView(session);
    controls('Starting');
    report('Allow camera access to begin.');
    try {
      // Load the English model while the camera opens, even on a cold start.
      session.reader=makeReader(session);
      const prepared=session.reader.ready().then(()=>true,()=>false);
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
      session.preparing=true;
      // Show model loading separately from scanning. Do not capture an old
      // frame then spend the first several seconds loading the model behind it.
      let timer;
      try {
        const loaded=await Promise.race([prepared,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('Reader loading timed out.')),60000);
        })]);
        if(!loaded) throw new Error('Reader unavailable.');
      } finally {clearTimeout(timer);}
      if (active !== session) return;
      session.ready=true;
      controls('Scanning');
      report('Looking for English text on paper or a screen…');
      scan(session);
    } catch (error) {
      if (active !== session) return;
      stop(session.preparing ? 'The English reader could not load. Check your connection and restart the camera.' : error.name === 'NotAllowedError'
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
      resetView(active);
    }
    if(!active) showProgress(0,'Camera off','Start the camera to check text.');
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
    if(read.disabled) return;
    if(active && !active.verified && active.track.progress.percent>=90 && active.draft.length) append(active.draft);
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
