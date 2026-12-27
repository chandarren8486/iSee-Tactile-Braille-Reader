import {orderPhotoLines} from './photo-layout.mjs';

// Tolerate presentation changes between frames, never a different word or
// number. This allows curly quotes/spacing/case without fuzzy OCR guesses.
export const liveKey=text=>text.toLowerCase().normalize('NFKC')
  .replace(/[’‘]/g,"'").replace(/[“”]/g,'"').replace(/\s+/g,' ').trim()
  .replace(/[.!?,;:]+$/,'');

export function liveCandidates(result) {
  return result.lines.filter(line=>{
    const words=line.words??[];
    if(!words.length || line.omitted) return false;
    const mean=words.reduce((sum,w)=>sum+w.confidence,0)/words.length;
    // One uncertain word must not suppress other lines in the same frame.
    return mean>=76 && words.every(w=>w.confidence>=55);
  }).map(line=>{
    const mean=line.words.reduce((sum,w)=>sum+w.confidence,0)/line.words.length;
    const letters=(line.text.match(/[a-z]/gi)??[]).length;
    return {...line,clear:mean>=92 && line.words.every(w=>w.confidence>=84) && letters>=4};
  });
}

export function confirmLive(candidates,history,{moving=false}={}) {
  const previous=new Set(history.flat().map(liveKey));
  const accepted=candidates.filter(line=>!moving && (line.clear || previous.has(liveKey(line.text))));
  // Order the accepted subset independently: a changing toolbar/clock cannot
  // block a stable paragraph. Keep the latest complete line, never splice words.
  return {lines:orderPhotoLines(accepted).lines.map(line=>line.text),
    pending:candidates.filter(line=>!accepted.includes(line)).map(line=>line.text)};
}

// Align against recent lines, preserving repeats and the order of a delayed
// confirmation. A previously uncertain heading must go before its paragraph,
// not at the end of the log after that paragraph has already been accepted.
export function mergeLiveLog(history,batch) {
  const start=Math.max(0,history.length-Math.max(30,batch.length*2));
  const recent=history.slice(start).map(liveKey),incoming=batch.map(liveKey);
  const scores=Array.from({length:recent.length+1},()=>new Uint16Array(incoming.length+1));
  for(let i=recent.length-1;i>=0;i--)for(let j=incoming.length-1;j>=0;j--){
    scores[i][j]=recent[i]===incoming[j]?1+scores[i+1][j+1]:Math.max(scores[i+1][j],scores[i][j+1]);
  }
  const anchors=new Map();
  let i=0,j=0;
  while(i<recent.length&&j<incoming.length){
    if(scores[i+1][j]===scores[i][j]){i++;continue;}
    if(recent[i]===incoming[j]){anchors.set(j,start+i);i++;j++;}
    else j++;
  }
  const insertions=[];
  for(let index=0;index<batch.length;index++){
    if(anchors.has(index))continue;
    const next=[...anchors].find(([position])=>position>index);
    insertions.push({at:next?next[1]:history.length,text:batch[index]});
  }
  const merged=[...history];
  insertions.forEach(({at,text},offset)=>merged.splice(at+offset,0,text));
  return merged;
}
