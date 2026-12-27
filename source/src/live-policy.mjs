import {orderPhotoLines} from './photo-layout.mjs';

// Tolerate presentation changes between frames, never a different word or
// number. This allows curly quotes/spacing/case without fuzzy OCR guesses.
export const liveKey=text=>text.toLowerCase().normalize('NFKC')
  .replace(/[’‘]/g,"'").replace(/[“”]/g,'"').replace(/\s+/g,' ').trim()
  .replace(/[.!?,;:]+$/,'');

export function liveCandidates(result) {
  const candidates=[];
  for(const line of result.lines){
    const words=line.words??[];
    if(!words.length) continue;
    const mean=words.reduce((sum,w)=>sum+w.confidence,0)/words.length;
    const strong=words.filter(w=>w.confidence>=80).length;
    const prose=words.length>=5 && mean>=80 && strong>=words.length*0.7;
    if (!prose && (line.omitted || mean<76 || words.some(w=>w.confidence<55))) continue;
    const letters=(line.text.match(/[a-z]/gi)??[]).length;
    const clear=!line.omitted && mean>=92 && words.every(w=>w.confidence>=84) && letters>=4;
    candidates.push({...line,clear});
  }
  // Lay out the whole frame before confirming individual rows. A paragraph
  // must keep the same reading order as its uncertain words become legible.
  const layout=result.singleColumn?'single':'auto';
  const clearKeys=new Set(candidates.filter(line=>line.clear).map(line=>liveKey(line.text)));
  return orderPhotoLines(candidates,layout).lines.map(({text})=>({text,clear:clearKeys.has(liveKey(text))}));
}

export function confirmLive(candidates,history) {
  const previous=new Set(history.flat().map(liveKey));
  const lines=[],pending=[];
  for(const line of candidates){
    const accepted=line.clear || previous.has(liveKey(line.text));
    (accepted?lines:pending).push(line.text);
  }
  return {lines,pending};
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

export function mergeLiveLog(history,batch) {
  const start=Math.max(0,history.length-Math.max(80,batch.length*2));
  const recent=history.slice(start).map(liveKey),incoming=batch.map(liveKey);
  // Match occurrences one-to-one. Prefer exact lines over clipped variants
  // and keep the order already established by earlier frames.
  const scores=Array.from({length:recent.length+1},()=>new Uint32Array(incoming.length+1));
  for(let i=recent.length-1;i>=0;i--)for(let j=incoming.length-1;j>=0;j--){
    const match=lineMatch(recent[i],incoming[j]);
    scores[i][j]=Math.max(scores[i+1][j],scores[i][j+1],match+scores[i+1][j+1]);
  }
  const anchors=new Map();
  let i=0,j=0;
  while(i<recent.length&&j<incoming.length){
    if(scores[i+1][j]===scores[i][j]){i++;continue;}
    const match=lineMatch(recent[i],incoming[j]);
    if(match && scores[i][j]===match+scores[i+1][j+1]){
      anchors.set(j,start+i);
      i++;j++;
    } else j++;
  }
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
