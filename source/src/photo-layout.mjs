function validBox(box) {
  return box && Number.isFinite(box.x0) && Number.isFinite(box.y0)
    && box.x1 > box.x0 && box.y1 > box.y0;
}

function line(text, box) {
  return { text, box, center: (box.y0 + box.y1) / 2, height: box.y1 - box.y0 };
}

function plausibleWord(word, isolated) {
  const token = word.text.trim();
  const letters = token.match(/[a-z0-9]/gi)?.length ?? 0;
  const confidence = word.confidence ?? 0;
  if (!letters || letters * 2 < token.length) return false;
  // Repeating circular marks, boxes and dividers can be mistaken for a word.
  if (/^([oilxv])\1{2,}$/i.test(token) || /([=+_\[\]#@])\1/.test(token)) return false;
  if (isolated && letters === 1 && /^[OolLxXvV]$/.test(token)) return false;
  if (/[^\p{Script=Latin}0-9\s.,!?'"’“”‘():;@%$£€&#+/–—_=\[\]-]/u.test(token)) return false;
  if (letters === 1 && !/\d/.test(token) && !/^[AaI][.,?!]?$/.test(token)) {
    return !isolated && confidence >= 80;
  }
  if (isolated) return confidence >= (letters <= 2 ? 86 : 74);
  return confidence >= (letters <= 2 ? 70 : 60);
}

// Compare independent segmentations of the same pixels. A second pass must
// locate the same printed word, not just a similar string elsewhere.
export function corroboratePhoto(primary, alternate) {
  const rows=data=>(data.blocks??[]).flatMap(block=>block.paragraphs.flatMap(p=>p.lines));
  const alternatives=rows(alternate).flatMap(row=>row.words).filter(w=>validBox(w.bbox));
  for(const row of rows(primary)){
    const tokens=row.words;
    for(let i=0;i<tokens.length;i++){
      const word=tokens[i];
      if(!validBox(word.bbox) || word.confidence>=80) continue;
      const next=tokens[i+1];
      // Repair a split only if the other segmentation sees exactly those
      // letters as one confident word across both fragments.
      if(validBox(next?.bbox) && /^[a-z]+$/i.test(word.text+next.text)){
        const joined=alternatives.find(w=>w.confidence>=85 && w.text===word.text+next.text &&
          samePosition(w.bbox,{...word.bbox,x1:next.bbox.x1,y0:Math.min(word.bbox.y0,next.bbox.y0),
            y1:Math.max(word.bbox.y1,next.bbox.y1)}));
        if(joined){
          tokens.splice(i,2,joined);
          continue;
        }
      }
      const other=alternatives.find(w=>samePosition(w.bbox,word.bbox));
      if(!other) continue;
      if(other.text===word.text) word.agreed=true;
      if(/^[jJl]$/.test(word.text) && other.text==='I' && other.confidence>=85 &&
          word.confidence+15<=other.confidence){
        tokens[i]=other;
      }
    }
  }
}

function samePosition(b,box){
  const overlap=Math.min(b.x1,box.x1)-Math.max(b.x0,box.x0);
  const vertical=Math.min(b.y1,box.y1)-Math.max(b.y0,box.y0);
  return overlap>0.7*Math.max(b.x1-b.x0,box.x1-box.x0) &&
    vertical>0.65*Math.max(b.y1-b.y0,box.y1-box.y0);
}

// Sans-serif I is sometimes classified as a vertical divider. Require a
// printed capital aligned with confident prose, not a table edge or label.
function photoToken(word,index,words) {
  if(word.text!=='|' || word.confidence<75 || words.length<4) return word;
  const next=words[index+1], prev=words[index-1];
  if(!next || next.confidence<85 || !/^[a-z]{2,}/.test(next.text)) return word;
  if(prev && !/[.!?]$/.test(prev.text) && !/^(and|but|when|if|that)$/i.test(prev.text)) return word;
  const box=word.bbox, height=box.y1-box.y0;
  const gap=next.bbox.x0-box.x1, neighbour=next.bbox.y1-next.bbox.y0;
  // A descender in the next word can extend below the baseline of "I".
  const bottomTolerance=/[gjpqy]/.test(next.text) ? 0.4 : 0.3;
  if(box.x1-box.x0>=height*0.3 || gap<=0 || gap>=height ||
     height<neighbour*0.75 || height>neighbour*1.65 ||
     Math.abs(box.y1-next.bbox.y1)>=height*bottomTolerance) return word;
  return {...word,text:'I'};
}

export function recognizedLines(data, live=false) {
  const lines = [];
  let omitted = 0;
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const item of paragraph.lines) {
        const detected = item.words.filter(word => validBox(word.bbox) && word.text.trim());
        const candidates = live ? detected : detected.map(photoToken);
        let words = candidates.filter((word,index) => {
          if (!plausibleWord(word,false)) return false;
          // Don't let a caption lend credibility to a distant icon or border.
          if (plausibleWord(word,true)) return true;
          const height = word.bbox.y1-word.bbox.y0;
          return [candidates[index-1],candidates[index+1]].some(neighbour=>{
            if (!neighbour || !plausibleWord(neighbour,true)) return false;
            const box = neighbour.bbox;
            const gap = Math.max(box.x0-word.bbox.x1,word.bbox.x0-box.x1);
            const ratio = height/(box.y1-box.y0);
            return ratio >= 0.4 && ratio <= 2.5 && gap <= 2*Math.max(height,box.y1-box.y0);
          });
        });
        const reliable = words.some(word => plausibleWord(word,true));
        if (!reliable) {
          omitted += candidates.length;
          continue;
        }
        // Retain a weak word inside strong prose for verification on another
        // frame. Never silently join the words on either side of a hole.
        if (live && words.length >= 5 && words.length >= candidates.length-2) {
          const first=candidates.indexOf(words[0]), last=candidates.indexOf(words.at(-1));
          const restored=candidates.slice(first,last+1);
          if (restored.every(word=>
            words.includes(word) || (word.confidence>=30 && /^[a-z]+(?:['’][a-z]+)?[.,!?;:]?$/i.test(word.text.trim())))) {
            words=restored;
          }
        }
        if (!live && words.length>=3 && candidates.length-words.length<=3) {
          // Keep actual OCR tokens in a strong line, including short words
          // and contractions. Require nearby print of comparable size.
          const anchors=new Set(words);
          words=candidates.filter((word,index)=>{
            if(anchors.has(word)) return true;
            if((word.confidence<32 && !word.agreed) || !/^[a-z]+(?:['’][a-z]+)*[.,!?;:]?$/i.test(word.text.trim())) return false;
            const h=word.bbox.y1-word.bbox.y0;
            return [candidates[index-1],candidates[index+1]].some(other=>{
              if(!anchors.has(other)) return false;
              const b=other.bbox, height=b.y1-b.y0;
              return h>=height*0.45 && h<=height*2 && Math.max(b.x0-word.bbox.x1,word.bbox.x0-b.x1)<height*1.6;
            });
          });
        }
        omitted += candidates.length - words.length;
        // Recompute the bounds so a removed illustration cannot span two columns.
        const box = {
          x0:Math.min(...words.map(w=>w.bbox.x0)), x1:Math.max(...words.map(w=>w.bbox.x1)),
          y0:Math.min(...words.map(w=>w.bbox.y0)), y1:Math.max(...words.map(w=>w.bbox.y1)),
        };
        const text = words.map(w=>w.text.trim()).join(' ');
        lines.push({...line(text,box),words,omitted:candidates.length-words.length});
      }
    }
  }
  return {lines,omitted};
}

const topDown = (a, b) => a.center - b.center || a.box.x0 - b.box.x0;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function joinRows(items, height) {
  const rows = [];
  for (const item of [...items].sort(topDown)) {
    const previous = rows.at(-1);
    if (previous && Math.abs(previous.center - item.center) <= height * 0.48) {
      previous.items.push(item);
    } else {
      rows.push({ center: item.center, items: [item] });
    }
  }
  return rows.map(row => {
    const parts=row.items.sort((a,b)=>a.box.x0-b.box.x0);
    const text=parts.map(item=>item.text).join(' ');
    return parts[0].clear===undefined ? {text} : {text,clear:parts.every(item=>item.clear)};
  });
}

// OCR sometimes puts two columns in a single line. Separate runs only at
// unusually wide spaces. The layout pass rejoins them unless the gap recurs.
function splitRuns(item,height) {
  if (!item.words?.length || !item.words.every(word=>validBox(word.bbox))) return [item];
  const words=[...item.words].sort((a,b)=>a.bbox.x0-b.bbox.x0);
  const runs=[];
  const gap=Math.max(height,item.height)*1.3;
  let start=0;
  for(let i=1;i<=words.length;i++){
    if(i<words.length && words[i].bbox.x0-words[i-1].bbox.x1<gap) continue;
    const group=words.slice(start,i);
    const box={...item.box,x0:Math.min(...group.map(w=>w.bbox.x0)),x1:Math.max(...group.map(w=>w.bbox.x1))};
    const text=group.length===words.length && item.confirmedText
      ? item.confirmedText : group.map(word=>word.text.trim()).join(' ');
    runs.push({...line(text,box),clear:item.clear});
    start=i;
  }
  return runs;
}

// Look at the actual whitespace next to column starts, including narrow
// sidebars. A heading or a full-width paragraph can cross a column boundary.
function findGutter(items,height,forced) {
  const minimum=forced?1:2;
  const gap=height*(forced?0.55:1.25);
  const starts=[...new Set(items.map(item=>Math.round(item.box.x0/height*3)*height/3))];
  let best;
  for(const x of starts){
    const split=x-gap/2;
    const left=[],right=[],spanning=[];
    for(const item of items){
      if(item.box.x1<=split-gap*0.35) left.push(item);
      else if(item.box.x0>=split+gap*0.35) right.push(item);
      else spanning.push(item);
    }
    if(left.length<minimum || right.length<minimum) continue;
    const top=Math.max(left[0].center,right[0].center);
    const bottom=Math.min(left.at(-1).center,right.at(-1).center);
    // A caption below a photo can start alongside the last line of an
    // article. Its second line still belongs to that caption.
    if(bottom<top-height*0.45) continue;
    if(!forced && right.filter(row=>/[a-z]{2}/i.test(row.text)).length<Math.max(2,right.length/2)) continue;
    const crossings=spanning.filter(row=>row.center>top && row.center<bottom).length;
    const support=Math.min(left.length,right.length);
    if(crossings>support*0.5) continue;
    const space=Math.min(...right.map(row=>row.box.x0))-Math.max(...left.map(row=>row.box.x1));
    if(!forced && bottom-top<height*0.65 && space<height*3) continue;
    const score=support*3 + Math.min(5,space/height) - crossings*5 - spanning.length*0.5;
    if(!best || score>best.score) best={left,right,spanning,score};
  }
  return best;
}

// A switch from two columns to three may have only blank space between
// sections. Keep a continuous column through ordinary paragraph breaks.
function sectionBreak(region,height,forced) {
  let bottom=region[0].box.y1;
  let gap=height*1.2, boundary=0;
  for(let i=1;i<region.length;i++){
    const distance=region[i].box.y0-bottom;
    if(distance>gap && i>=4 && region.length-i>=4){
      boundary=i;
      gap=distance;
    }
    bottom=Math.max(bottom,region[i].box.y1);
  }
  if(!boundary) return;
  const upper=region.slice(0,boundary), lower=region.slice(boundary);
  const above=findGutter(upper,height,forced), below=findGutter(lower,height,forced);
  if(!above || !below) return;
  const limits=part=>[
    Math.max(...part.left.map(row=>row.box.x1)),
    Math.min(...part.right.map(row=>row.box.x0))
  ];
  const [leftA,rightA]=limits(above), [leftB,rightB]=limits(below);
  if(Math.max(leftA,leftB)>=Math.min(rightA,rightB)) return [upper,lower];
}

export function orderPhotoLines(items, layout='auto') {
  if(!items.length || !items[0].box) return {lines:items,layout:'detected'};
  const height=median(items.map(item=>item.height));
  if(layout==='single') return {lines:joinRows(items,height),layout:'single'};
  const runs=items.flatMap(item=>splitRuns(item,height)).sort(topDown);
  const forced=layout==='columns';
  let columns=false;

  function readRegion(region,depth=0) {
    if(!region.length) return [];
    const size=median(region.map(item=>item.height));
    if(depth>=12) return joinRows(region,size);
    const sections=sectionBreak(region,size,forced);
    if(sections) return sections.flatMap(section=>readRegion(section,depth+1));
    const partition=findGutter(region,size,forced);
    if(!partition) return joinRows(region,size);
    const {left,right,spanning}=partition;
    // Re-evaluate each section independently. The number and width of
    // columns can change below a headline, a pull quote or a photograph.
    if(spanning.length){
      const rows=[];
      let section=[];
      const dividers=new Set(spanning);
      for(const item of region){
        if(!dividers.has(item)){section.push(item);continue;}
        rows.push(...readRegion(section,depth+1));
        rows.push(item);
        section=[];
      }
      rows.push(...readRegion(section,depth+1));
      return rows;
    }
    columns=true;
    return [...readRegion(left,depth+1),...readRegion(right,depth+1)];
  }
  const lines=readRegion(runs).map(({text,clear})=>clear===undefined?{text}:{text,clear});
  return {lines,layout:columns?'columns':'single'};
}

const key = line => line.toLowerCase().replace(/\s+/g,' ').trim();

// Consume each match once. Keep punctuation, casing and numbers exact.
export function matchingLines(previous, current) {
  const positions = new Map();
  previous.forEach((text,i)=>{
    if (!positions.has(text)) positions.set(text,[]);
    positions.get(text).push(i);
  });
  let last = -1;
  return current.filter(text=>{
    const candidates = positions.get(text);
    if (!candidates) return false;
    while (candidates.length && candidates[0] <= last) candidates.shift();
    if (!candidates.length) return false;
    last = candidates.shift();
    return true;
  });
}

// A camera often sees the bottom of the previous frame at the top of
// the next. Only compare recent lines, so repeats later in a book survive.
export function newLines(history, frame) {
  const recent = history.slice(-Math.max(30,frame.length * 2)).map(key);
  const incoming = frame.map(key);
  if (!incoming.length) return [];
  // Match the longest suffix first, even when a page contains a repeated line.
  for (let n = Math.min(recent.length,incoming.length); n > 0; n--) {
    if (incoming.slice(0,n).every((line,i)=>line===recent[recent.length-n+i])) return frame.slice(n);
  }
  // A smaller view of text already in the log, or a partially clipped top
  // line with two matching lines underneath it, is still the same passage.
  for (let start = recent.length-1; start >= 0; start--) {
    const length = Math.min(incoming.length,recent.length-start);
    let matches = 0;
    for (let i=0; i<length; i++) {
      if (incoming[i] === recent[start+i]) matches++;
    }
    if (matches===incoming.length) return [];
    if (matches >= 2 && matches >= length-1 && recent[start+length-1]===incoming[length-1]) {
      return frame.slice(length);
    }
  }
  return frame;
}
