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
    <details><summary>Transcript</summary><div id="tour-lines"><p><strong>One page, two ways to read</strong> Imagine opening a book with iSee. You can feel the words in Braille or listen to them.</p><p><strong>The camera in the frame</strong> A tiny camera at the corner of the glasses captures the page and sends the image wirelessly to the reader.</p><p><strong>From pixels to words</strong> Inside the reader, a chip uses optical character recognition to turn the shapes in the photo into letters.</p><p><strong>Reading order</strong> The software straightens the page. It groups words into lines and reads down the left column before moving to the right.</p><p><strong>From letters to dots</strong> The reader translates the text using English Braille rules. Take the lowercase word cat. Each letter here uses one cell.</p><p><strong>One letter, six pins</strong> For the letter C, dots one and four rise. Those are the two top dots in a six dot cell.</p><p><strong>Inside a single dot</strong> Under each pin is a flexible strip. A driver circuit applies voltage to its piezoelectric layers.</p><p><strong>How the pin moves</strong> One layer expands as the other contracts. The strip bends up, pushing the pin through its guide. When the voltage drops, the pin lowers.</p><p><strong>A line you can feel</strong> Across twenty eight cells, the reader sets a hundred and sixty eight pins. The raised dots stay in place while you read.</p><p><strong>Power and charging</strong> Slide the orange switch on the left to turn the reader on or off. The back has a USB C charging port.</p><p><strong>Moving through Braille</strong> On the front edge, press the orange right arrow for the next section. The left arrow brings the previous section back.</p><p><strong>Reading aloud</strong> On top, press the middle button to hear the text. Press again to pause, then once more to resume.</p><p><strong>Skipping through speech</strong> The left audio key goes back one section. The right audio key skips ahead. The Braille line follows along.</p><p><strong>Back to the book</strong> With iSee, the reader chooses how to follow the page. Read by touch, listen aloud, or switch between the two.</p></div></details>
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
    dialog.querySelector('details').open=false;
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
