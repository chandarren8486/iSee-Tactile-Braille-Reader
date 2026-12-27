import {orderPhotoLines,matchingLines} from './photo-layout.mjs';

// Tolerate presentation changes between frames, never a different word or
// number. This allows curly quotes/spacing/case without fuzzy OCR guesses.
export const liveKey=text=>text.toLowerCase().normalize('NFKC')
  .replace(/[’‘]/g,"'").replace(/[“”]/g,'"').replace(/\s+/g,' ').trim()
  .replace(/[.!?,;:]+$/,'');

export function strongRows(result) {
  const candidates=[];
  for(const line of result.lines){
    const words=line.words??[];
    if(!words.length) continue;
    const mean=words.reduce((sum,w)=>sum+w.confidence,0)/words.length;
    const strong=words.filter(w=>w.confidence>=80).length;
    const prose=words.length>=5 && mean>=80 && strong>=words.length*0.7;
    if (!prose && (line.omitted || mean<76 || words.some(w=>w.confidence<55))) continue;
    candidates.push(line);
  }
  return candidates;
}

export function liveCandidates(result) {
  // Lay out the whole frame before confirming individual rows. A paragraph
  // must keep the same reading order as its uncertain words become legible.
  return orderPhotoLines(strongRows(result)).lines;
}

// Keep punctuation, case, and digits when voting, including occurrences of
// the same word in different positions. Only normalise typography and spaces.
function printKey(text) {
  return text.normalize('NFKC').replace(/[’‘]/g,"'").replace(/[“”]/g,'"').replace(/\s+/g,' ').trim();
}

// Ignore presentation differences for agreement, retaining the actual observed
// spelling in the output. Decimal points, signs, apostrophes and times survive.
const wordKey=text=>printKey(text).toLowerCase().replace(/^["“”]+|[.,!?;:"“”]+$/g,'');
const wordKeys=text=>text.split(/\s+/).map(wordKey);
const evidenceKey=text=>wordKeys(text).join(' ');

function verificationMatch(a,b) {
  if(evidenceKey(a)===evidenceKey(b)) return 3;
  const match=lineMatch(a,b);
  if(match) return match;
  const left=wordKeys(a),right=wordKeys(b);
  if(left.length!==right.length) return 0;
  const shared=left.filter((word,i)=>word===right[i]).length;
  return shared>=3 && shared/left.length>=0.7?2:0;
}

function resolveWords(choices) {
  const reads=[...choices.values()];
  const longest=Math.max(...reads.map(read=>read.text.split(/\s+/).length));
  const complete=reads.filter(read=>read.text.split(/\s+/).length===longest);
  const tokens=complete.map(read=>({...read,tokens:read.text.split(/\s+/)}));
  let matched=0;
  const words=Array.from({length:longest},(_,index)=>{
    const votes=new Map();
    for(const read of tokens){
      const text=read.tokens[index],key=wordKey(text);
      const vote=votes.get(key)??{text,count:0};
      vote.count+=read.count;
      votes.set(key,vote);
    }
    const ranked=[...votes.values()].sort((a,b)=>b.count-a.count);
    const best=ranked[0];
    if(best.count>=2 && best.count>(ranked[1]?.count??0)){
      matched++;
      return best.text;
    }
    return null;
  });
  return {words:longest,matched,text:matched===longest?words.join(' '):null};
}

// Still photos have a fixed page. Use the live word vote only between
// corresponding rows. Keep the full-resolution boxes for manual layout.
export function checkPhotoRows(reference, passes) {
  if(passes.length!==2) return reference;
  const [left,right]=passes;
  // Recover whole omitted rows only if both views agree on the entire
  // sequence and contain every original row, including repeated occurrences.
  if(left.length>reference.length && left.length===right.length &&
     left.every((row,i)=>printKey(row.text)===printKey(right[i].text)) &&
     matchingLines(left.map(row=>printKey(row.text)),reference.map(row=>printKey(row.text))).length===reference.length){
    return left;
  }
  const originals=reference.map(row=>printKey(row.text));
  const votes=reference.map(()=>[]);
  for(const rows of passes){
    const incoming=rows.map(row=>printKey(row.text));
    const anchors=alignLines(incoming,originals,photoMatch);
    for(const [index,source] of anchors) votes[index].push(rows[source]);
  }
  return reference.map((row,i)=>{
    const [a,b]=votes[i];
    if(!a || !b) return row;
    const tokens=row.words;
    // Discard an unsupported extra token only inside a matching sentence.
    // Two independent scales must retain every surrounding word. Protect
    // numbers, negations, initials, names and meaningful short words.
    if(a.text===b.text && tokens.length>=5 && a.words.length===tokens.length-1 &&
       a.words.every(w=>w.confidence>=80) && b.words.every(w=>w.confidence>=80)){
      const at=tokens.findIndex((w,j)=>w.text!==a.words[j]?.text);
      const odd=tokens[at];
      if(at>0 && at<tokens.length-1 && odd.confidence<55 && /^[a-z]{2,}$/.test(odd.text) &&
         !/^(no|not|nor|never|none|without|except|only|less|more|before|after|off|on)$/.test(odd.text) &&
         tokens.slice(at+1).every((w,k)=>w.text===a.words[at+k].text)){
        return {...row,text:a.text,words:tokens.filter((_,j)=>j!==at)};
      }
    }
    // A crop can lose a heading or a short word. Require two complete
    // readings before extending a row.
    if(tokens.length>=3 && a.text===b.text && a.words.length>tokens.length &&
        a.words.length<=tokens.length+2 && !/\d/.test(row.text+a.text)){
      if(photoMatch(a.text,row.text)) return {...row,text:a.text,confirmedText:a.text};
    }
    if(a.words.length!==tokens.length || b.words.length!==tokens.length || a.text===row.text || b.text===row.text) return row;
    if(!tokens.some(w=>w.confidence<90)) return row;
    const choices=new Map();
    for(const item of [row,a,b]){
      const key=printKey(item.text);
      const entry=choices.get(key)??{text:item.text,count:0};
      entry.count++;
      choices.set(key,entry);
    }
    const decision=resolveWords(choices);
    if(!decision.text || decision.text===row.text) return row;
    const words=tokens.map((word,j)=>{
      const x=a.words[j],y=b.words[j];
      if(x.text!==y.text || x.confidence<80 || y.confidence<80 ||
         /\d/.test(word.text+x.text)) return word;
      const shapeConflict=stemConflict(word.text,x.text);
      if(word.confidence>=85 && !(shapeConflict && word.confidence<90 &&
          Math.min(x.confidence,y.confidence)>=word.confidence+5)) return word;
      return {...word,text:x.text,confidence:Math.min(x.confidence,y.confidence)};
    });
    return {...row,words,text:words.map(w=>w.text.trim()).join(' ')};
  });
}

// Require one observed letter difference. Do not infer a spelling from a
// dictionary: both alternatives can be valid words (for example, pat/bat).
function stemConflict(a,b){
  if(a.length!==b.length) return false;
  let count=0;
  for(let i=0;i<a.length;i++){
    if(a[i]===b[i]) continue;
    if(!['pb','bp','pd','dp','db','bd','pq','qp'].includes(a[i]+b[i])) return false;
    count++;
  }
  return count===1;
}

function photoMatch(incoming,original) {
  const score=verificationMatch(incoming,original);
  if(score) return score;
  const base=original.split(/\s+/), extra=incoming.split(/\s+/);
  if(base.length===extra.length && base.length>=2){
    const different=base.filter((word,i)=>word!==extra[i]);
    const index=base.findIndex((word,i)=>word!==extra[i]);
    if(different.length===1 && stemConflict(base[index],extra[index])) return 2;
  }
  if(base.length===extra.length+1 && base.length>=5){
    return matchingLines(base,extra).length===extra.length?1:0;
  }
  if(base.length<3 || extra.length<=base.length || extra.length>base.length+2) return 0;
  let i=0;
  for(const word of extra) if(word===base[i]) i++;
  return i===base.length?1:0;
}

export function verifyLive(frames) {
  const latest=frames.at(-1)??[];
  const wordCount=text=>text.split(/\s+/).length;
  const count=frame=>frame.reduce((sum,text)=>sum+wordCount(text),0);
  const checks=Math.min(frames.length,3);
  const words=count(latest);
  const progress={checks,words,matched:0,percent:words?Math.round(100*checks/3):0,lines:[]};
  if(!words || checks<3) return progress;

  // Use the fullest observed reading as the reference. Confirm its word
  // positions and line order using other captures before accepting it.
  // This lets separate frames recover different missing lines on a curved page.
  // OCR may split one physical line in two as the camera shifts. Restore
  // the boundary only when another pass actually read both pieces together.
  const seen=new Set(frames.flat().map(printKey));
  const reads=frames.map(frame=>{
    const rows=[];
    for(let i=0;i<frame.length;i++){
      const pair=frame[i]+' '+frame[i+1];
      if(i+1<frame.length && seen.has(printKey(pair))) {
        rows.push(pair);
        i++;
      } else rows.push(frame[i]);
    }
    return rows;
  });
  const reference=reads.reduce((best,frame)=>{
    if(frame.length!==best.length) return frame.length>best.length?frame:best;
    return count(frame)>=count(best)?frame:best;
  });
  const keys=reference.map(printKey);
  const votes=keys.map((key,i)=>new Map([[key,{text:reference[i],count:1}]]));
  const orderedPairs=new Set();
  let supporting=0;
  const referenceIndex=reads.lastIndexOf(reference);
  for(const [position,frame] of reads.entries()){
    if(position===referenceIndex) continue;
    // A clipped line can establish a position; complete word positions still
    // require a second matching observation. Each occurrence votes once.
    const incoming=frame.map(printKey);
    const matches=alignLines(incoming,keys,verificationMatch);
    if(matches.size) supporting++;
    for(const [index,source] of matches){
      if(matches.has(index-1)) orderedPairs.add(index);
      const key=incoming[source];
      const vote=votes[index].get(key)??{text:frame[source],count:0};
      vote.count++;
      votes[index].set(key,vote);
    }
  }

  const ordered=[];
  let total=0,matched=0;
  for(const choices of votes){
    // Confirm each word at its position across independent captures. Different
    // errors in a long sentence must not discard all its already checked words.
    // Never remove a word just because shorter/clipped captures omit it.
    const resolved=resolveWords(choices);
    total+=resolved.words;
    matched+=resolved.matched;
    if(resolved.text) ordered.push(resolved.text);
  }
  const current=reads.at(-1);
  const present=alignLines(keys,current.map(printKey),verificationMatch).size;
  const ready=supporting>=2 && ordered.length===reference.length &&
    orderedPairs.size===reference.length-1 && present===current.length;
  const percent=ready?100:Math.min(99,Math.floor(100*(2+matched/total)/3));
  return {checks,words:total,matched,percent,remaining:total-matched,lines:ready?ordered:[]};
}

// The camera can clip either end of a line. Compare the words inside the
// edges, retaining the most complete reading without manufacturing any text.
function lineMatch(a,b) {
  if(a===b) return 3;
  const short=a.length<b.length?a:b, long=a.length<b.length?b:a;
  if(short.length<8 || !short.includes(' ')) return 0;
  if(long.includes(short)) return 2;
  // A single missing or misread word in long prose should not create an
  // extra sentence. Keep distinct values in timetables, menus and prices.
  if(short.length>=28 && !/\d/.test(short+long)){
    const aWords=short.split(' '), bWords=long.split(' ');
    let first=0,last=0;
    while(first<aWords.length && aWords[first]===bWords[first]) first++;
    while(last<aWords.length-first && aWords.at(-1-last)===bWords.at(-1-last)) last++;
    if(first+last>=5 && first+last>=Math.max(aWords.length,bWords.length)-1) return 2;
  }
  const words=short.split(' ');
  if(words.length<3) return 0;
  const inside=words.slice(1,-1).join(' ');
  if(inside.length>=5 && long.includes(' '+inside+' ') &&
     long.includes(words[0].slice(-3)+' '+inside+' '+words.at(-1).slice(0,3))) return 1;
  return 0;
}

// Track print, not camera position. Overlapping, ordered text survives a small
// translation, rotation or crop without accepting fuzzy words as verified.
function relatedView(a,b) {
  const matches=alignLines(a.map(printKey),b.map(printKey),verificationMatch);
  return matches.size>=2 || [...matches.keys()].some(i=>b[i].length>=20) ||
    (matches.size>0 && Math.min(a.length,b.length)<=3);
}

export function createLiveTrack() {
  return {history:[],accepted:[],pending:[],progress:verifyLive([])};
}

export function trackLiveView(track,frame) {
  if(!frame.length) return {paused:true,verified:false,...track.progress};
  const reference=track.accepted.length?track.accepted:track.history.flat();
  if(reference.length && !relatedView(reference,frame)) {
    // One failed OCR capture or a passing glance cannot erase the page. Two
    // agreeing captures of different text establish a genuinely new view.
    if(!track.pending.length || !relatedView(track.pending.at(-1),frame)) {
      track.pending=[frame];
      return {...track.progress,paused:true,verified:false};
    }
    track.history=[track.pending.at(-1)];
    track.accepted=[];
    track.progress=verifyLive([]);
  }
  track.pending=[];
  if(track.accepted.length) {
    const matches=alignLines(track.accepted.map(evidenceKey),frame.map(evidenceKey),
      (a,b)=>a===b?3:(' '+a+' ').includes(' '+b+' ')?2:0);
    if(matches.size===frame.length) {
      return {...track.progress,verified:true,retained:true};
    }
    // Once new words appear, a later crop of the old words cannot restore
    // readiness before those new words have passed verification too.
    track.accepted=[];
    track.history=[];
  }
  track.history=[...track.history.slice(-4),frame];
  const check=verifyLive(track.history);
  check.percent=check.lines.length?100:Math.max(Math.min(99,track.progress.percent),check.percent);
  track.progress=check;
  if(check.lines.length) track.accepted=check.lines;
  return {...check,verified:check.lines.length>0};
}

export function mergeLiveLog(history,batch) {
  const start=Math.max(0,history.length-Math.max(80,batch.length*2));
  const recent=history.slice(start).map(liveKey),incoming=batch.map(liveKey);
  // Match occurrences one-to-one. Prefer exact lines over clipped variants
  // and keep the order already established by earlier frames.
  const anchors=alignLines(recent,incoming,lineMatch,start);
  const merged=[...history];
  const insertions=[];
  for(let index=0;index<batch.length;index++){
    const key=incoming[index];
    const at=anchors.get(index);
    if(at!==undefined){
      if(key.length>recent[at-start].length) merged[at]=batch[index];
      continue;
    }
    // A split line can produce several fragments in one later frame.
    if(recent.some(old=>old!==key && lineMatch(old,key))) continue;
    if(recent.includes(key) && incoming.filter(other=>other===key).length<=recent.filter(old=>old===key).length) continue;
    const next=[...anchors].find(([position])=>position>index);
    insertions.push({at:next?next[1]:history.length,text:batch[index]});
  }
  insertions.forEach(({at,text},offset)=>merged.splice(at+offset,0,text));
  return merged;
}

function alignLines(recent,incoming,compare,start=0) {
  const scores=Array.from({length:recent.length+1},()=>new Uint32Array(incoming.length+1));
  for(let i=recent.length-1;i>=0;i--)for(let j=incoming.length-1;j>=0;j--){
    const match=compare(recent[i],incoming[j]);
    scores[i][j]=Math.max(scores[i+1][j],scores[i][j+1],match+scores[i+1][j+1]);
  }
  const anchors=new Map();
  let i=0,j=0;
  while(i<recent.length&&j<incoming.length){
    if(scores[i+1][j]===scores[i][j]){i++;continue;}
    const match=compare(recent[i],incoming[j]);
    if(match && scores[i][j]===match+scores[i+1][j+1]){
      anchors.set(j,start+i);
      i++;j++;
    } else j++;
  }
  return anchors;
}
