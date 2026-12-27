import { createWorker, OEM, PSM } from 'tesseract.js';
import { CELLS } from './demo.mjs';
import { recognizedLines, corroboratePhoto } from './photo-layout.mjs';
import { preparePhoto, cleanPage, screenText, livePage } from './photo-image.mjs';
import {strongRows,checkPhotoRows} from './live-policy.mjs';

const hosted = location.protocol !== 'file:';
const runtime = new URL('./reading-engine/', document.baseURI).href;
const recognitionPaths = hosted ? {
  workerPath: runtime + 'worker.min.js',
  corePath: runtime,
  langPath: runtime,
  workerBlobURL: false,
} : {
  workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/worker.min.js',
  corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@7.0.0',
  langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int',
};
const translatorPath = hosted ? runtime + 'liblouis-web/liblouis.js'
  : 'https://cdn.jsdelivr.net/npm/native-liblouis@0.2.1/build/liblouis-web/liblouis.js';
const table = '/tables/unicode.dis,/tables/en-ueb-g1.ctb';
let translatorPromise;

export function loadPhotoTranslator() {
  translatorPromise ??= prepareTranslator().catch(error => {
    translatorPromise = undefined;
    throw error;
  });
  return translatorPromise;
}

async function prepareTranslator() {
  if (!window.NativeLiblouis) {
    await new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = translatorPath;
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        reject(new Error('Liblouis could not load'));
      };
      document.head.append(script);
    });
  }
  const library = await window.NativeLiblouis();
  const tablePointer = library.allocateUTF8(table);
  return text => {
    const capacity = text.length * 12 + 8;
    const inputSize = library._malloc(4);
    const outputSize = library._malloc(4);
    const input = library._malloc((text.length + 1) * 2);
    const output = library._malloc((capacity + 1) * 2);
    try {
      library.setValue(inputSize,text.length,'i32');
      library.setValue(outputSize,capacity,'i32');
      const units = new Uint16Array(text.length + 1);
      for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i);
      library.HEAPU16.set(units,input >>> 1);
      const translated = library.ccall('lou_translateString','number',Array(8).fill('number'),
        [tablePointer,input,inputSize,output,outputSize,0,0,0]);
      if (!translated) throw new Error('The recognised text could not be translated into Braille.');
      const length = library.getValue(outputSize,'i32');
      return Array.from(library.HEAPU16.subarray(output >>> 1,(output >>> 1) + length),
        codepoint => String.fromCharCode(codepoint)).join('');
    } finally {
      for (const pointer of [inputSize,outputSize,input,output]) library._free(pointer);
    }
  };
}

// Rate an entire pass. Keep the winning text and coordinates together so a
// second scan can never introduce duplicate lines or mismatched prices.
function assess(data, live=false) {
  const {lines,omitted} = recognizedLines(data,live);
  const words = lines.flatMap(line => line.words ?? []);
  const confidence = words.reduce((sum,word)=>sum+word.confidence,0) / Math.max(1,words.length);
  let evidence = 0, unclear = omitted, legible = 0;
  for (const word of words) {
    const certainty = word.confidence ?? confidence;
    if (certainty < 70) unclear++;
    const letters = word.text.match(/[a-zA-Z0-9]/g)?.length ?? 0;
    if (certainty >= 70) legible += letters;
    evidence += (certainty - 46) * Math.min(12, letters || 1);
  }
  return {
    lines, unclear, confidence, legible,
    score: lines.length ? evidence / Math.sqrt(1 + words.length) + confidence : -Infinity,
  };
}

// A live session can reuse the English model. Read frames one at a time.
export function createPhotoReader(signal, progress = () => {}, {live=false} = {}) {
  let worker;
  let loading;
  let previousMode;
  let passNumber=0;
  let rejectJob;
  let stopped = false;
  function close() {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort',close);
    rejectJob?.(signal.reason ?? new Error('Reader stopped.'));
    worker?.terminate();
  }
  signal.addEventListener('abort',close,{once:true});

  async function ready() {
    signal.throwIfAborted();
    loading ??= createWorker('eng', OEM.LSTM_ONLY, {
        ...recognitionPaths,
        logger: message => {
          if (!stopped) progress(live ? message : {...message,passNumber});
        },
        errorHandler: () => rejectJob?.(new Error('The reader could not recognise text. Check the connection and try again.')),
      }).then(async created=>{
        worker=created;
        if (stopped) await worker.terminate();
        signal.throwIfAborted();
        if (stopped) throw new Error('Reader stopped.');
        return worker;
      });
    return loading;
  }

  async function recognize(source, attempt) {
    const image = await preparePhoto(source);
    signal.throwIfAborted();
    const empty = {lines:[], unclear:0, confidence:0, legible:0, score:-Infinity};
    if (!image.hasInk || stopped) return empty;
    await ready();
    if (stopped) return empty;
    // Live video gets one bounded pass per fresh frame. Photo retries can take
    // several seconds on a phone and must not run before every live result.
    // Alternate recovery on subsequent frames instead of holding up good text.
    function cameraInput(stage,direction){
      // Start with the print bounds. Preserve fine screen lettering and give
      // difficult pages the larger pixel budget on the very next capture.
      const fine=image.inverted || image.smallPrint;
      if (stage==='fast' && !fine) {
        return screenText(image,direction,1280,1_000_000);
      }
      // Use a second scale for the final order check. Sparse segmentation
      // is reserved for recovery because it can rearrange columns.
      if (stage==='order') return screenText(image,direction,1650,1_450_000);
      return screenText(image,direction,1800,1_600_000);
    }
    if (live) {
      const page=livePage(image);
      if(page) return pass(page,PSM.AUTO,false);
      const direction=image.sideways ? (attempt==='rotate'?90:-90) : (attempt==='rotate'?180:0);
      if (attempt==='enhance') {
        const enhanced=cleanPage(image,direction,true,1700,{maxEdge:1800,maxPixels:1_600_000});
        return pass(enhanced,PSM.SPARSE_TEXT,false);
      }
      return pass(cameraInput(attempt,direction),PSM.AUTO,false);
    }

    async function pass(input, mode, autoTilt, stage='Checking text') {
      if(!live){
        passNumber++;
        progress({status:'photo pass',passNumber,stage:passNumber===1?'Reading text':stage});
      }
      signal.throwIfAborted();
      if (mode!==previousMode) {
        await worker.setParameters({ tessedit_pageseg_mode:mode });
        previousMode=mode;
      }
      signal.throwIfAborted();
      // Encode before dispatch. A user can close the camera while the browser
      // converts a canvas, so check cancellation before handing bytes to OCR.
      const blob = await new Promise(resolve => input.toBlob(resolve,'image/png'));
      if (!blob) throw new Error('Could not capture the page. Try again.');
      const bytes = await blob.arrayBuffer();
      signal.throwIfAborted();
      if (stopped) return empty;
      const result = await worker.recognize(bytes, {rotateAuto:autoTilt}, {blocks:true,text:true});
      signal.throwIfAborted();
      const reading=assess(result.data,live);
      if(!live) {
        reading.data=result.data;
        // AUTO can recognise vertical blocks without rotating the image.
        // Tall word boxes in English prose indicate a sideways preview.
        const words=reading.lines.flatMap(line=>line.words).filter(word=>word.text.length>=3);
        const vertical=words.filter(({bbox:b})=>b.y1-b.y0>(b.x1-b.x0)*1.5);
        if(words.length && vertical.length>words.length/2){
          reading.vertical=true;
          reading.score*=0.6;
        }
        reading.ambiguous=result.data.blocks?.some(block=>block.paragraphs.some(p=>
          p.lines.some(row=>row.words.some(word=>word.confidence<80 && /^[jJl]$/.test(word.text)))));
      }
      return reading;
    }
    // Use fresh renderings of the single still. Rescanning identical pixels
    // with identical settings would count the same error more than once.
    async function confirmPhoto(reading, direction, curved=false) {
      const {data,...result}=reading;
      result.direction=direction;
      if(!data) return result;
      const reference=reading.lines;
      if(!reading.unclear && !reading.ambiguous && !image.uneven && !image.smallPrint && reference.length<5 &&
         reading.confidence>=90 && !reference.some(row=>row.words.some(w=>w.confidence<80))) return result;
      // Limit the line alignment matrix on exceptionally long documents.
      if(data.rotateRadians || reference.length>300) return result;
      progress({status:'checking text'});
      const checks=[];
      const sizes=new Set([selected.width+'x'+selected.height]);
      const view=curved ? {...image,original:selected,tilt:0} : image;
      for(const stage of ['fine','order']){
        // Leave time for Braille output on slower phones.
        if(performance.now()-started>55_000) break;
        const target=stage==='fine'?2000:1650;
        let input=curved
          ? cleanPage(view,0,false,target,{maxEdge:target,maxPixels:stage==='fine'?2_500_000:1_800_000})
          : cameraInput(stage,direction);
        // On small shaded pages the plain crop may be blank to the reader.
        // Use an independently levelled view for the first cross-check.
        if(!curved && reading.unclear && image.uneven &&
           Math.max(image.original.width,image.original.height)<1700) {
          const fine=stage==='fine';
          const edge=fine?2400:1120;
          input=cleanPage(image,direction,true,edge,{maxEdge:edge,maxPixels:2_900_000,fine});
        }
        // Small inputs can hit the same zoom ceiling in both passes. Use
        // the next unused size instead of cancelling the deciding vote.
        for(let n=0;n<2 && sizes.has(input.width+'x'+input.height);n++){
          const edge=Math.round(Math.max(input.width,input.height)*0.88);
          input=cleanPage({...image,original:input,tilt:0,inverted:false},0,false,edge,{maxEdge:edge});
        }
        const key=input.width+'x'+input.height;
        if(sizes.has(key)) break;
        sizes.add(key);
        let alternate;
        try {
          alternate=await pass(input,PSM.AUTO,true);
        } catch(error) {
          signal.throwIfAborted();
          if(!reference.length) throw error;
          // If an optional check fails, keep the complete primary reading.
          return {...result,unclear:Math.max(1,result.unclear)};
        }
        const trusted=strongRows(alternate);
        checks.push(trusted);
        if(trusted.length>300) return result;
      }
      // A few confident fragments can survive on a badly blurred page or
      // illustration. Require support before reading these out of context.
      if(checks.length===2 && reading.unclear>=3){
        const seen=new Set(checks.flat().map(row=>row.text));
        const words=reference.flatMap(row=>row.words);
        if(reading.legible<=2 && !reference.some(row=>seen.has(row.text))) return {...result,lines:[]};
        if(reading.unclear>=words.length/2){
          result.lines=reference.filter(row=>seen.has(row.text) ||
            row.omitted<row.words.length || row.words.every(w=>w.confidence>=90));
        }
      }
      result.lines=checkPhotoRows(result.lines,checks);
      return result;
    }
    const started=performance.now();
    const enhanced = image.inverted || image.uneven;
    const resize = Math.max(image.original.width,image.original.height)<1080;
    let direction = image.sideways ? -90 : 0;
    const adjust = enhanced || resize || image.sideways || image.tilt !== 0;
    let selected = adjust ? cleanPage(image,direction,enhanced) : image.original;
    let best = await pass(selected,PSM.AUTO,!image.tilt);
    const retry = async (input, mode, autoTilt, stage) => {
      progress({status:'checking text'});
      const reading = await pass(input,mode,autoTilt,stage);
      if(input===selected && best.data && reading.data && !autoTilt && !best.data.rotateRadians){
        corroboratePhoto(best.data,reading.data);
        best={...assess(best.data),data:best.data};
      }
      if (!reading.lines.length) return false;
      // Sparse mode can turn illustration fragments into many extra labels.
      // Prefer intact paragraphs when the retry discards more print.
      if(mode===PSM.SPARSE_TEXT && best.confidence>=90 && reading.unclear>best.unclear &&
          reading.legible<best.legible*1.1) return false;
      // Keep the page pass on near ties. Splitting a page into scattered
      // words can otherwise erase punctuation on already legible lines.
      const margin = reading.legible > best.legible ? 0 : Math.abs(best.score) * 0.03;
      if (!best.lines.length || reading.score > best.score + margin) {
        best = reading;
        return true;
      }
      return false;
    };
    // The projection detects the line axis but cannot distinguish the top
    // from the bottom. Re-read weak or short results with the opposite edge up.
    const uncertain=()=>best.vertical || !best.lines.length || best.confidence<85 || best.unclear>best.legible/5 ||
      (best.legible<12 && best.confidence<92) || (image.sideways && best.unclear);
    async function tryDirection(angle){
      const turned=cleanPage(image,angle,enhanced);
      const mode=best.lines.length ? PSM.AUTO : PSM.SPARSE_TEXT;
      if(await retry(turned,mode,false,'Checking orientation')){
        selected=turned;
        direction=angle;
      }
    }
    if(uncertain()) {
      // Sparse captions and diagrams may have no automatic page blocks.
      // Give the upright view a chance before trying a different axis.
      if(!best.lines.length && !image.sideways) await tryDirection(0);
      if(uncertain()) await tryDirection(image.sideways?90:180);
      // If the axis estimate itself failed, compare the other two views.
      if(best.vertical || !best.lines.length || best.confidence<75){
        await tryDirection(image.sideways?0:-90);
        if(uncertain()) await tryDirection(image.sideways?180:90);
      }
    }
    // Curved prose can also look sideways to the orientation detector.
    // Compare it with both quarter turns before spending time on sparse
    // retries. A flat sheet always gets a full page reading first.
    if (image.original.height>image.original.width && (image.sideways ||
        (image.uneven && (best.confidence<88 || best.unclear>best.legible/12)))) {
      const page=livePage(image);
      if(page && await retry(page,PSM.AUTO,false)) {
        selected=page;
        direction=0;
        if(best.confidence>=90 && best.legible>=100) {
          if(best.unclear || best.ambiguous) {
            const alternate=await pass(page,PSM.SPARSE_TEXT,false);
            corroboratePhoto(best.data,alternate.data);
            best=assess(best.data);
          }
          return confirmPhoto(best,direction,true);
        }
      }
    }
    if (best.ambiguous && !best.data.rotateRadians) {
      await retry(selected,PSM.SPARSE_TEXT,false);
    } else if (!best.lines.length || best.confidence < 85 || best.unclear || image.uneven) {
      // A high-contrast sign may pick up false letters along a bright edge.
      // Re-check the original tones before trusting a weak enhanced result.
      if (enhanced && best.lines.length && best.confidence < 80) {
        const originalTones = direction===0 ? image.original : cleanPage(image,direction,false);
        await retry(originalTones,PSM.AUTO,true);
      } else {
        const second = enhanced ? selected : cleanPage(image,direction,true);
        await retry(second,PSM.SPARSE_TEXT,!image.tilt);
      }
    }
    // A screen can have small, widely separated labels and light text on dark
    // panels. Preserve antialiasing on the retry instead of levelling each edge.
    if (!best.lines.length || best.unclear || best.confidence < 88) {
      const screen = screenText(image,direction);
      await retry(screen,PSM.SPARSE_TEXT,false);
    }
    if (direction===0 && selected!==image.original && (!best.lines.length || best.confidence<80)) {
      await retry(image.original,PSM.AUTO,false);
    }
    // When region detection yields no usable layout, give the complete
    // uncropped image one last read as continuous print, including margins.
    if (!best.lines.length || (best.confidence<75 && best.unclear>best.legible/3)) {
      await retry(direction===0 ? image.original : cleanPage(image,direction,false),PSM.SINGLE_BLOCK,false);
    }
    return confirmPhoto(best,direction);
  }

  async function read(source, attempt='fast') {
    signal.throwIfAborted();
    if (stopped || rejectJob) throw new Error('The reader is busy or closed.');
    let timeout;
    const interrupted = new Promise((_, reject) => {
      rejectJob = reject;
      timeout = setTimeout(() => reject(new Error('Reading timed out. Move closer and try again.')), live?18000:90000);
    });
    try {
      return await Promise.race([recognize(source,attempt), interrupted]);
    } catch (error) {
      close();
      throw error;
    } finally {
      rejectJob = undefined;
      clearTimeout(timeout);
    }
  }
  return {read, close, ready};
}

export async function readPhoto(url, signal, progress) {
  const reader = createPhotoReader(signal, progress);
  try {
    return await reader.read(url);
  } finally {
    reader.close();
  }
}

export function photoReadingUnits(lines, mode, translate) {
  return lines.flatMap(({ text }, line) => (
    (mode === 'word' ? text.split(/\s+/) : [text]).map(shown => {
      const converted = translate(shown);
      const masks = Array.from(converted, character => {
        const dotMask = character.codePointAt(0) - 0x2800;
        return dotMask >= 0 && dotMask < 64 ? dotMask : 0;
      });
      let display = masks;
      const parts = [];
      while (display.length > CELLS) {
        const space = display.lastIndexOf(0, CELLS);
        const breakAt = space > 0 ? space : CELLS;
        parts.push(display.slice(0, breakAt));
        display = display.slice(breakAt + (space > 0 ? 1 : 0));
      }
      if (display.length || !parts.length) parts.push(display);
      return { shown, line, parts };
    })
  ));
}
