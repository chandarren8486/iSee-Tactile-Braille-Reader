import assert from 'node:assert/strict';
import {createLiveTrack,trackLiveView,verifyLive} from './live-policy.mjs';

const page=['Library opening hours','The reading room opens at nine.','Please return books by Friday.'];
const track=createLiveTrack();
assert.equal(trackLiveView(track,page).percent,33);
for(let i=0;i<8;i++){
  const paused=trackLiveView(track,[]);
  assert.equal(paused.percent,33);
  assert.equal(paused.verified,false);
}
assert.equal(trackLiveView(track,page.slice(1)).percent,67);
assert.equal(trackLiveView(track,page).percent,100);
for(let i=0;i<25;i++){
  const result=trackLiveView(track,i%2?page:page.slice(1));
  assert.equal(result.percent,100);
  assert.equal(result.verified,true);
  assert.deepEqual(result.lines,page);
}
assert.equal(trackLiveView(track,[]).verified,false);
assert.equal(trackLiveView(track,page).verified,true);
// One unrelated OCR result must not discard already checked text.
assert.equal(trackLiveView(track,['Uncertain isolated capture']).paused,true);
assert.equal(trackLiveView(track,page).verified,true);
// New words and changed numeric values must be checked independently.
const extended=[...page,'The cafe closes at six.'];
assert.equal(trackLiveView(track,extended).verified,false);
assert.equal(trackLiveView(track,page).verified,false);
assert.equal(trackLiveView(track,extended).verified,true);
const numbers=createLiveTrack();
for(let i=0;i<3;i++)trackLiveView(numbers,['Train departs at 10:30']);
assert.equal(trackLiveView(numbers,['Train departs at 11:30']).verified,false);
assert.equal(trackLiveView(numbers,['Train departs at 11:30']).verified,false);
assert.deepEqual(trackLiveView(numbers,['Train departs at 11:30']).lines,['Train departs at 11:30']);
// A page turn is established by matching new captures, never by pixels.
const next=['Garden Cafe','Green tea','Fresh bread'];
assert.equal(trackLiveView(track,next).paused,true);
assert.equal(trackLiveView(track,next).percent,67);
assert.deepEqual(trackLiveView(track,next).lines,next);
console.log('Tracking: shake, blank frames, partial views, new words, numbers and page turns passed.');

// No whole sentence repeats: each capture misreads a different word. Every
// correct position still has two agreeing observations by the third capture.
const sentence='The reading room opens every morning beside the quiet garden';
const variants=[sentence.replace('room','roorn'),sentence.replace('morning','momlng'),sentence.replace('garden','gardcn')];
const words=createLiveTrack();
for(let i=0;i<2;i++)assert.equal(trackLiveView(words,[variants[i]]).verified,false);
assert.deepEqual(trackLiveView(words,[variants[2]]).lines,[sentence]);
assert.deepEqual(verifyLive([['Library HOURS.'],['Library hours'],['Library hours.']]).lines,['Library hours.']);
const unsure=verifyLive([[sentence.replace('room','hall')],[sentence.replace('room','study')],[sentence.replace('room','office')]]);
assert.deepEqual(unsure.lines,[]);
assert.equal(unsure.remaining,1);
assert.equal(unsure.matched,sentence.split(' ').length-1);
// Numeric values cannot win through typography normalisation or a vote tie.
const fares=['The morning train fare is $10.50 per adult passenger','The morning train fare is $11.50 per adult passenger'];
assert.deepEqual(verifyLive([[fares[0]],[fares[1]],[fares[0]],[fares[1]]]).lines,[]);
const changed=createLiveTrack();
for(let i=0;i<3;i++)trackLiveView(changed,[sentence]);
assert.equal(trackLiveView(changed,[sentence.replace('morning','evening')]).verified,false);
assert.equal(trackLiveView(changed,[sentence.replace('morning','evening')]).verified,false);
assert.deepEqual(trackLiveView(changed,[sentence.replace('morning','evening')]).lines,[sentence.replace('morning','evening')]);
console.log('Word checks: independent errors converge; true ambiguity, changed words, prices and ties stay unverified.');
