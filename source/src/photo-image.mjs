// Keep the work bounded on phones, including when a page is tilted.
const MAX_EDGE = 2850;
const MAX_PIXELS = 5_400_000;
const radians = Math.PI / 180;

function surface(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function greyLevels(pixels, inverted = false) {
  const brightness = new Uint8Array(pixels.length / 4);
  for (let i = 0, j = 0; i < pixels.length; i += 4, j++) {
    const grey = (pixels[i] * 77 + pixels[i + 1] * 150 + pixels[i + 2] * 29) >>> 8;
    brightness[j] = inverted ? 255 - grey : grey;
  }
  return brightness;
}

// Estimate which way the printed lines run. Project ink onto rows at small
// candidate angles. Aligned text concentrates ink in a smaller set of rows.
function findOrientation(positions, width, height) {
  if (positions.length < 120) return { sideways:false, tilt:0 };
  const bins = new Uint32Array(2 * (width + height) + 4);
  const stride = 2 * Math.max(1, Math.ceil(positions.length / 48000));
  function score(degrees, sideways) {
    bins.fill(0);
    const slope = Math.tan(degrees * radians);
    let sum = 0;
    for (let i = 0; i < positions.length; i += stride) {
      const x = positions[i], y = positions[i + 1];
      const projected = sideways ? x + slope * y : y - slope * x;
      const bin = Math.round(projected) + width + height;
      sum += 2 * bins[bin]++ + 1;
    }
    return sum;
  }
  function bestTilt(sideways) {
    const flat = score(0,sideways);
    let best = flat, angle = 0;
    for (let degree=-13; degree<=13; degree++) {
      const value = score(degree,sideways);
      if (value > best) {
        best = value;
        angle = degree;
      }
    }
    const coarse = angle;
    for (let step=-4; step<=4; step++) {
      const degree = coarse + step * 0.2;
      const value = score(degree,sideways);
      if (value > best) {
        best = value;
        angle = degree;
      }
    }
    return { peak:best, tilt:best > flat * 1.06 ? angle : 0 };
  }
  const horizontal = bestTilt(false);
  const vertical = bestTilt(true);
  const sideways = vertical.peak > horizontal.peak * 1.24;
  return { sideways, tilt:sideways ? vertical.tilt : horizontal.tilt };
}

function analyse(canvas) {
  const scale = Math.min(1, 780 / Math.max(canvas.width,canvas.height));
  const sample = surface(canvas.width * scale,canvas.height * scale);
  const { width, height } = sample;
  const ctx = sample.getContext('2d');
  ctx.drawImage(canvas,0,0,width,height);
  const values = greyLevels(ctx.getImageData(0,0,width,height).data);
  const levels = new Uint32Array(256);
  for (const v of values) levels[v]++;
  const percentile = fraction => {
    let total=0;
    for (let i=0; i<levels.length; i++) {
      total+=levels[i];
      if (total>=values.length*fraction) return i;
    }
    return 255;
  };
  const middle = percentile(0.5);
  // Small, bright labels can occupy less than 1% of a dark display.
  const inverted = middle < 120 && percentile(0.999) - middle > middle - percentile(0.001);
  const spread = percentile(0.93)-percentile(0.07);
  const positions = [];
  let runs=0;
  let left=width, right=0, top=height, bottom=0;
  const radius = Math.min(6, Math.max(1, Math.floor(Math.min(width,height) / 27)));
  const stride = width * radius;
  const threshold = Math.max(5, (percentile(0.99)-percentile(0.01)) * 0.07);
  for (let y = radius; y < height-radius; y++) {
    for (let x = radius; x < width-radius; x++) {
      const i = y * width + x;
      const local = (values[i-radius]+values[i+radius]+values[i-stride]+values[i+stride])/4;
      if ((inverted ? -1 : 1) * (local-values[i]) > threshold) {
        if (positions.at(-2)!==x-1 || positions.at(-1)!==y) runs++;
        positions.push(x,y);
        left=Math.min(left,x);
        right=Math.max(right,x);
        top=Math.min(top,y);
        bottom=Math.max(bottom,y);
      }
    }
  }
  const inkBounds = {left:left/scale, top:top/scale, right:(right+1)/scale, bottom:(bottom+1)/scale};
  // Approximate stroke size from consecutive ink pixels in the preview.
  // Thin print needs more of the original camera resolution on the first pass.
  const smallPrint=positions.length < 2*runs*2.1;
  return { ...findOrientation(positions, width, height), inverted, uneven:spread>32, hasInk:positions.length>0, inkBounds, smallPrint };
}

// Local contrast rejects a slow change of lighting across a sheet. Integral
// sums keep the work linear in the number of pixels even on high-res photos.
function levelLighting(ctx, width, height, invert, fine=false) {
  const frame = ctx.getImageData(0,0,width,height);
  const grey = greyLevels(frame.data, invert);
  const pitch = width + 1;
  const sums = new Uint32Array(pitch * (height + 1));
  for(let y=0; y<height; y++){
    let row=0;
    for(let x=0; x<width; x++){
      row+=grey[y*width+x];
      sums[(y+1)*pitch+x+1]=row+sums[y*pitch+x+1];
    }
  }
  const radius=Math.max(12,Math.round(Math.max(width,height)/40));
  for(let y=0,i=0; y<height; y++){
    const top=Math.max(0,y-radius), bottom=Math.min(height,y+radius+1);
    for(let x=0; x<width; x++,i++){
      const left=Math.max(0,x-radius), right=Math.min(width,x+radius+1);
      const total=sums[bottom*pitch+right]-sums[top*pitch+right]-sums[bottom*pitch+left]+sums[top*pitch+left];
      const mean=total/((bottom-top)*(right-left));
      const difference=Math.max(0,mean-grey[i]-3);
      // The fine-print retry keeps stroke widths closer to the input.
      // The normal curve also boosts faint ink in uneven light.
      const value=fine ? 255-difference*540/Math.max(80,mean) : 255*16/(16+difference*1.65);
      frame.data[4*i]=frame.data[4*i+1]=frame.data[4*i+2]=value;
    }
  }
  ctx.putImageData(frame,0,0);
}

export async function preparePhoto(url) {
  // Live frames are already drawn at a bounded resolution by the camera.
  if (url instanceof HTMLCanvasElement) return {original:url, ...analyse(url)};

  const source = new Image();
  source.src = url;
  try {
    await source.decode();
  } catch {
    throw new Error('This photo could not be opened. Try a JPG or PNG.');
  }
  const width=source.naturalWidth, height=source.naturalHeight;
  const scale=Math.min(1,MAX_EDGE/Math.max(width,height),Math.sqrt(MAX_PIXELS/(width*height)));
  const original=surface(width*scale,height*scale);
  const ctx=original.getContext('2d',{alpha:false});
  ctx.fillStyle='white';
  ctx.fillRect(0,0,original.width,original.height);
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(source,0,0,original.width,original.height);
  return { original, ...analyse(original) };
}

// Expand a small text region independently of the empty space around it.
// This keeps tiny labels legible without allocating a giant full-screen bitmap.
export function screenText(photo, direction, targetEdge=2600, maxPixels=MAX_PIXELS) {
  const {original, inkBounds:b} = photo;
  const x=Math.max(0,Math.floor(b.left)-18), y=Math.max(0,Math.floor(b.top)-18);
  const w=Math.min(original.width,Math.ceil(b.right)+18)-x;
  const h=Math.min(original.height,Math.ceil(b.bottom)+18)-y;
  const limits={maxEdge:maxPixels===MAX_PIXELS?MAX_EDGE:Math.min(MAX_EDGE,targetEdge),maxPixels};
  if (w*h >= original.width*original.height*0.65) return cleanPage(photo,direction,false,targetEdge,limits);
  const crop=surface(w,h);
  crop.getContext('2d').drawImage(original,x,y,w,h,0,0,w,h);
  return cleanPage({...photo,original:crop},direction,false,targetEdge,limits);
}

export function cleanPage(photo, direction=0, enhance=true, targetEdge=1550, {maxEdge=MAX_EDGE,maxPixels=MAX_PIXELS,fine=false}={}) {
  const {original,tilt,inverted}=photo;
  const {width,height}=original;
  const angle=(direction-tilt)*radians;
  const cosine=Math.abs(Math.cos(angle)), sine=Math.abs(Math.sin(angle));
  const w=Math.round(width*cosine+height*sine), h=Math.round(height*cosine+width*sine);
  const zoom=Math.min(maxEdge/Math.max(w,h), Math.sqrt(maxPixels/(w*h)),
    Math.max(1, Math.min(3, targetEdge/Math.max(width,height))));
  const canvas=surface(w*zoom,h*zoom);
  const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
  ctx.fillStyle=inverted?'black':'white';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.translate(canvas.width/2,canvas.height/2);
  ctx.rotate(angle);
  ctx.imageSmoothingQuality='high';
  if (!enhance && inverted) ctx.filter='invert(100%)';
  ctx.drawImage(original,-width*zoom/2,-height*zoom/2,width*zoom,height*zoom);
  if (enhance) levelLighting(ctx,canvas.width,canvas.height,inverted,fine);
  return canvas;
}

// On dense pages the book spine can be stronger than the text in the
// orientation detector. Look for regular horizontal print in the centre
// and trace the curve of those lines towards both edges.
export function livePage(image) {
  const {original, inverted} = image;
  const {width, height} = original;
  if (inverted || width < 540 || height < 520) return;
  const strip = Math.ceil(width / 32);
  const ink = greyLevels(original.getContext('2d').getImageData(0,0,width,height).data);
  const profiles = [];
  for (let x=0; x<width; x+=strip) {
    const rows = new Float32Array(height);
    const end = Math.min(width,x+strip);
    for (let y=7; y<height-7; y++) {
      for (let i=y*width+x; i<y*width+end; i++) {
        const contrast = (ink[i-7*width]+ink[i+7*width])/2 - ink[i];
        if (contrast > 32) rows[y]++;
      }
    }
    profiles.push(rows);
  }
  const middle = Math.floor(profiles.length/2);
  const centres = [];
  let start = -1;
  for (let y=1; y<height; y++) {
    let density=0;
    for (let k=middle-3; k<=middle+2; k++) density+=profiles[k][y];
    if (density>strip*0.25) {
      if (start<0) start=y;
    } else if (start>=0) {
      if (y-start>=6) centres.push((start+y)/2);
      start=-1;
    }
  }
  if (centres.length<9) return;
  const gaps=centres.slice(1).map((y,i)=>y-centres[i]).sort((a,b)=>a-b);
  const pitch=gaps[Math.floor(gaps.length/2)];
  if (pitch<14 || pitch>height/8) return;

  const anchors=centres.filter((y,i)=>(
    (y-centres[i-1] >= pitch*0.7 && y-centres[i-1] <= pitch*1.45) ||
    (centres[i+1]-y >= pitch*0.7 && centres[i+1]-y <= pitch*1.45)
  ));
  if (anchors.length<8 || anchors.length>100 || anchors.length<centres.length*0.6) return;
  const adjacent=anchors.slice(1).filter((y,i)=>Math.abs(y-anchors[i]-pitch)<pitch*0.22);
  if (adjacent.length < 6) return;
  // Neighbouring lines curve together. Fit a shared displacement in each
  // column, using nearby lines when a row ends early or a margin is blank.
  const shifts=anchors.map(()=>new Float32Array(profiles.length));
  for(const sign of [-1,1]){
    for(let k=middle+sign; k>=0 && k<profiles.length; k+=sign){
      const scores=anchors.map((y,i)=>{
        const previous=shifts[i][k-sign];
        const profile=profiles[k];
        const limit=Math.ceil(strip*0.26);
        let best=0, step=0;
        for(let d=-limit;d<=limit;d++){
          let score=-Math.abs(d)*strip*0.04;
          for(let dy=-Math.round(pitch*0.45);dy<=pitch*0.45;dy++){
            const row=Math.round(y+previous+d)+dy;
            score+=(profile[row]||0)*(1-Math.abs(dy)/(pitch*0.45));
          }
          if(score>best){best=score;step=d;}
        }
        return {step,weight: Math.min(best,strip*pitch*0.07)};
      });
      anchors.forEach((y,i)=>{
        let total=0,weight=0;
        for(let j=0;j<anchors.length;j++){
          const distance=(anchors[j]-y)/(pitch*1.25);
          const w=scores[j].weight*Math.exp(-distance*distance/2);
          total+=w*scores[j].step;
          weight+=w;
        }
        shifts[i][k]=shifts[i][k-sign]+total/Math.max(1,weight);
      });
    }
  }
  // Omit a dark binding when it runs nearly the full height of the frame.
  function margin(start,sign) {
    let edge=start;
    for(let x=start;Math.abs(x-start)<width*0.06;x+=sign){
      let dark=0;
      for(let y=0;y<height;y+=8) if(ink[y*width+x]<130) dark++;
      if(dark>height/16) edge=x+sign*4;
    }
    return edge;
  }
  const first=margin(0,1), last=margin(width-1,-1);
  const page=surface(width,height);
  const ctx=page.getContext('2d');
  const output=ctx.createImageData(width,height);
  output.data.fill(255);
  let band=0;
  for(let y=0;y<height;y++){
    while(band+1<anchors.length && y>anchors[band+1]) band++;
    const next=Math.min(band+1,anchors.length-1);
    const t=Math.max(0,(y-anchors[band])/(anchors[next]-anchors[band]||1));
    for(let x=first;x<=last;x++){
      const pos=Math.max(0,x/strip-0.5);
      const left=Math.floor(pos), right=Math.min(left+1,profiles.length-1);
      const a=shifts[band], b=shifts[next];
      const dy=(1-t)*(a[left]+(a[right]-a[left])*(pos-left))+t*(b[left]+(b[right]-b[left])*(pos-left));
      const row=Math.floor(y+dy);
      if(row<0 || row>=height-1)continue;
      const index=row*width+x;
      const value=ink[index]+(ink[index+width]-ink[index])*(y+dy-row);
      const i=4*(y*width+x);
      output.data[i]=output.data[i+1]=output.data[i+2]=value;
    }
  }
  ctx.putImageData(output,0,0);
  return cleanPage({...image,original:page,tilt:0},0,false,2350,{maxEdge:2450,maxPixels:3_200_000});
}
