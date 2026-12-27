(()=>{
  const replay=document.getElementById('tour-replay');
  if(!replay || document.getElementById('tour'))return;
  document.body.insertAdjacentHTML('beforeend',`<dialog id="tour" aria-labelledby="tour-heading">
  <div class="tour-head">
    <h2 id="tour-heading">How iSee works</h2>
    <button type="button" id="tour-skip" autofocus>Skip intro <span aria-hidden="true">→</span></button>
  </div>
  <video controls playsinline webkit-playsinline preload="metadata" poster="./reader-tour/reader.jpg" aria-label="iSee Tactile Reader demonstration"></video>
  <div class="tour-bar">
    <button type="button" id="tour-listen">Listen from start</button>
    <a id="tour-open" href="https://youtu.be/5usZQFf7hqw" target="_blank" rel="noopener">Open video on YouTube</a>
    <button type="button" id="tour-hide">Don’t show again</button>
  </div>
  <div id="tour-note" role="status" hidden></div>
</dialog>`);
  const dialog=document.getElementById('tour');
  let video=dialog.querySelector('video');
  const skip=document.getElementById('tour-skip');
  const listen=document.getElementById('tour-listen');
  const hide=document.getElementById('tour-hide');
  const note=document.getElementById('tour-note');
  const pref='isee.tactile.skipMechanism';
  let opener=null;
  let blocked=false;
  let failed=false;
  let sourceIndex=0;
  let playAttempt=0;
  const sources=['./reader-tour/reader-demo-mobile.mp4','./reader-tour/reader-demo.mp4'];
  video.defaultMuted=false;
  video.playsInline=true;
  const initial=location.hash==='#demo'||(!location.hash && !matchMedia('(prefers-reduced-motion: reduce)').matches);
  function preferredOff(){
    try{return localStorage.getItem(pref)==='1'}catch{return false}
  }
  function announce(message){
    note.hidden=!message;
    note.textContent=message;
  }
  function updateAudio(){
    const silent=video.muted||video.volume===0;
    listen.hidden=!failed && !silent && !blocked && !video.paused;
    listen.textContent=failed?'Retry video':video.paused||blocked?'Play with sound':silent?'Listen from start':'Play video';
  }
  function play(){
    blocked=false;
    updateAudio();
    const attempt=++playAttempt;
    video.play().catch(error=>{
      if(attempt!==playAttempt)return;
      if(!dialog.open||error.name==='AbortError'||video.error)return;
      blocked=true;
      updateAudio();
      announce('Tap Play with sound to start the demonstration.');
    });
  }
  function loadSource(index){
    if(video.error){
      // Start with a fresh media element after a decoder or download failure.
      // WebKit can retain the failed decoder when only the src is replaced.
      const previous=video;
      const replacement=previous.cloneNode(true);
      replacement.removeAttribute('src');
      replacement.muted=previous.muted;
      replacement.volume=previous.volume;
      previous.replaceWith(replacement);
      video=replacement;
      bindMediaEvents();
      previous.removeAttribute('src');
      previous.load();
    }
    sourceIndex=index;
    failed=false;
    playAttempt++;
    video.src=sources[index];
    video.load();
  }
  function openVideo(button){
    if(dialog.open || document.querySelector('dialog[open]'))return;
    opener=button;
    const manual=Boolean(button);
    video.muted=false;
    skip.innerHTML=manual?'Close <span aria-hidden="true">×</span>':'Skip intro <span aria-hidden="true">→</span>';
    hide.hidden=preferredOff();
    dialog.showModal();
    if(!video.hasAttribute('src')||video.error){
      loadSource(0);
    }else if(video.readyState>=1){video.currentTime=0}
    dialog.scrollTop=0;
    announce('');
    if(!manual && matchMedia('(prefers-reduced-motion: reduce)').matches){
      blocked=true;
      updateAudio();
      announce('Tap Play with sound to start the demonstration.');
    }else play();
  }
  function finish(){
    playAttempt++;
    video.pause();
    if(dialog.open)dialog.close();
  }
  function restore(){
    video.pause();
    if(dialog.open)return;
    (opener||document.getElementById('tour-replay'))?.focus({preventScroll:true});
  }
  replay.addEventListener('click',()=>openVideo(replay));
  replay.hidden=false;
  skip.onclick=finish;
  hide.onclick=()=>{
    try{localStorage.setItem(pref,'1')}
    catch{announce('This browser could not save your choice. Use Skip intro to continue.');return}
    finish();
  };
  listen.onclick=()=>{
    if(failed||video.error)loadSource(0);
    video.muted=false;
    if(!video.volume)video.volume=1;
    if(video.readyState>=1)video.currentTime=0;
    announce('');
    play();
  };
  function bindMediaEvents(){
    const media=video;
    const on=(name,handler)=>media.addEventListener(name,()=>{
      if(media===video)handler();
    });
    on('playing',()=>{failed=false;blocked=false;updateAudio();announce('')});
    on('pause',()=>{if(dialog.open)updateAudio()});
    on('volumechange',updateAudio);
    on('ended',()=>{if(!opener)finish()});
    on('error',()=>{
      if(!dialog.open)return;
      if(sourceIndex+1<sources.length){
        announce('Trying another video format…');
        loadSource(sourceIndex+1);
        play();
        return;
      }
      failed=true;
      updateAudio();
      announce('The video could not load. Tap Retry video, or Open video on YouTube.');
    });
  }
  bindMediaEvents();
  dialog.addEventListener('close',restore);
  dialog.addEventListener('cancel',()=>video.pause());
  window.addEventListener('pagehide',()=>video.pause());
  if(initial && (!preferredOff()||location.hash==='#demo'))openVideo(null);
})();
