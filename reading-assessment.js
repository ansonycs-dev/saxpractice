/* Automatic sight-reading capture. The original pitch detector is retained.
   Optional acoustic onset refinement is exclusive to sight-reading. */
// Track a short, substantial drop and renewed rise in the acoustic envelope.
// No score data is used. A candidate alone cannot create a note: it must also
// lie well inside an already stable, same-pitch event, with pitch evidence
// before and after it. Original pitch/change detection remains unchanged.
class ReadingOnsets {
 constructor(){
  this.base=0;this.dip=null;this.next=10;this.candidates=[];this.gaps=0;
 }
 resetLevel(){this.base=0;this.dip=null;}
 feed(level,end){
  if(!Number.isFinite(level)||level<0)return;
  if(!this.base){if(level>=.009)this.base=level;return;}
  if(!this.dip){
   // Slowly decaying local peak. This keeps a brief trough distinct from
   // the preceding note even if the instrument/room never becomes silent.
   if(level<=this.base*.65){
    this.dip={base:this.base,start:end-10,low:level,bins:1,riseAt:null,confirm:0,recent:[level],fastRise:false};
   }else this.base=Math.max(level,this.base*.995);
   return;
  }
  const d=this.dip;
  // Keep evidence through short room/noise tails; a truly separate pitch
  // group will be rejected by splitReadingRepeats, so it is never doubled.
  if(end-d.start>1500){this.resetLevel();if(level>=.009)this.base=level;return;}
  if(level<=d.base*.70)d.bins++;
  const recentMin=Math.min(...d.recent);
  if(level-recentMin>=d.base*.12)d.fastRise=true;
  d.recent.push(level);if(d.recent.length>3)d.recent.shift();
  if(level<d.low){
   d.low=level;d.riseAt=null;d.confirm=0;d.fastRise=false;return;
  }
  const early=Math.max(.008,d.base*.10,d.low*1.16);
  const recovered=Math.max(.009,d.base*.62,d.low*1.62);
  if(level<early){d.riseAt=null;d.confirm=0;d.fastRise=false;return;}
  if(d.riseAt===null)d.riseAt=end-10;
  if(level>=recovered){
   if(++d.confirm>=2){
    // Ignore one isolated shallow dip and slow swells.
    if((d.bins>=2||d.low<=d.base*.20)&&end-d.riseAt<=130&&d.fastRise){
     this.candidates.push({onset:d.riseAt,dip:d.start});
    }
    this.dip=null;this.base=level;
   }
  }else d.confirm=0;
  if(this.dip&&end-d.riseAt>130){
   // A gradual recovery is not an articulation; follow the new level.
   this.dip=null;this.base=level>=.009?level:0;
  }
 }
 // Analyse new non-overlapping 10-ms windows only, using the audio clock.
 // The analyser snapshot ends at approximately audioMs. Avoid reading the
 // same samples twice, or treating skipped snapshots as silence.
 snapshot(buffer,rate,audioMs){
  if(!Number.isFinite(audioMs)||audioMs<0)return;
  const oldest=audioMs-buffer.length*1000/rate;
  if(this.next-10<oldest-1){
   this.next=Math.ceil(Math.max(0,oldest)/10)*10+10;
   this.resetLevel();this.gaps++;
  }
  while(this.next<=audioMs+.0001){
   const hi=Math.min(buffer.length,Math.round(buffer.length-(audioMs-this.next)*rate/1000));
   const lo=hi-Math.round(rate/100);
   if(lo>=0&&hi<=buffer.length&&hi>lo){
    let sum=0,sq=0;
    for(let i=lo;i<hi;i++){const x=buffer[i];sum+=x;sq+=x*x;}
    const n=hi-lo;
    this.feed(Math.sqrt(Math.max(0,sq/n-(sum/n)**2)),this.next);
   }
   this.next+=10;
  }
 }
}
function splitReadingRepeats(events,frames,onsets,latency){
 const output=[];let splits=0,frameIndex=0,candidateIndex=0;
 for(const event of events){
  while(frameIndex<frames.length&&frames[frameIndex].ms<event.start)frameIndex++;
  const same=[],all=[];
  while(frameIndex<frames.length&&frames[frameIndex].ms<=event.end){
   const f=frames[frameIndex++];all.push(f);
   if(Number.isFinite(f.midi)&&Math.round(f.midi)===event.m)same.push(f);
  }
  while(candidateIndex<onsets.length&&onsets[candidateIndex].onset+latency<event.start+85)candidateIndex++;
  const boundaries=[];let last=event.start,firstFrame=0;
  let j=candidateIndex;
  while(j<onsets.length){
   const candidate=onsets[j++],cut=candidate.onset+latency;
   if(cut>event.end-65)break;
   if(cut-last<100)continue;
   const index=same.findIndex(f=>f.ms>=cut);
   // Need two stable pitch observations in each resulting note; do not
   // split a pitch transition, a scheduling gap, or a brief microphone click.
   if(index<0||index-firstFrame<2||same.length-index<2)continue;
   if(same[index].ms-same[index-1].ms>100){
    // Pitch may be temporarily absent in a genuine articulation gap.
    // Reject only an actual *sampling* interruption (no audio observations
    // in that interval), not quiet/uncertain frames that were captured.
    const span=all.filter(f=>f.ms>=same[index-1].ms&&f.ms<=same[index].ms);
    if(span.some((f,k)=>k>0&&f.ms-span[k-1].ms>100))continue;
   }
   boundaries.push({cut,index,dip:candidate.dip+latency});
   last=cut;firstFrame=index;
  }
  if(!boundaries.length){output.push(event);continue;}
  const starts=[{cut:event.start,index:0},...boundaries];
  for(let k=0;k<starts.length;k++){
   const a=starts[k],b=starts[k+1];
   const chosen=same.slice(a.index,b?b.index:undefined);
   const pitch=median(chosen.map(f=>f.midi));
   const end=b?Math.max(a.cut,Math.min(chosen.at(-1).ms,b.dip)):event.end;
   output.push({m:event.m,cents:Math.round((pitch-event.m)*100),
    hz:440*2**((pitch-9-69)/12),start:a.cut,end,frames:chosen.length});
  }
  splits+=boundaries.length;
 }
 return {events:output,splits};
}

let readingCapture=null;
function readingCaptureBusy(){return !!readingCapture;}
function readingCaptureListening(){return readingCapture?.phase==='listening';}
function releaseReadingCapture(s){
 if(readingCapture===s)readingCapture=null;
 clearInterval(s.interval);clearTimeout(s.limit);
 stopReadingDiagnostic(s,false);
 if(s.stream)s.stream.getTracks().forEach(t=>t.stop());
 try{s.source?.disconnect();}catch(e){}
 if(s.ctx&&s.ctx.state!=='closed')s.ctx.close().catch(()=>{});
 $('readFinish').disabled=true;$('readCaptureControls').hidden=true;
 $('readStartAssessment').disabled=false;$('readingOnsets').disabled=false;
 $('readCancelAssessment').hidden=true;diagnosticButtons();
}
function cancelReadingCapture(message='Automatic assessment cancelled — nothing saved.'){
 const s=readingCapture;if(!s)return;
 releaseReadingCapture(s);
 $('readAssessStatus').textContent=message;
 if(typeof readingPhase!=='undefined'&&readingPhase==='perform'){$('readingRatings').hidden=false;$('readingStatus').textContent='Automatic assessment stopped — start again or self-assess.';}
}
function resetReadingAssessment(){
 cancelReadingCapture();
 $('readDiagAudio').pause();
 $('readAssessment').hidden=true;$('readResults').hidden=true;$('readDiagJump').hidden=true;$('readViewResults').hidden=true;$('readCaptureControls').hidden=true;
 $('readingBars').replaceChildren();$('readingResultRows').replaceChildren();
 $('readCaptured').textContent='';$('readSaved').textContent='';
 $('readAssessStatus').textContent='Ready.';$('readFinish').disabled=true;$('readStartAssessment').disabled=false;$('readCancelAssessment').hidden=true;
}
async function armReadingCapture(material){
 if(readingCapture||!material?.expected?.length)return false;
 if(!navigator.mediaDevices?.getUserMedia){$('readAssessStatus').textContent='Microphone unavailable. Use localhost or HTTPS; self-assessment is available.';return false;}
 cancelAssessment();stopMic();
 interruptDiagnosticReplay();$('readDiagAudio').pause();
 let stream=null;
 const improved=$('readingOnsets').checked;
 const s={phase:'permission',material,segments:new NoteSegments(),testing:$('testing').checked||$('readDiagEnabled').checked,diagnosticEnabled:$('readDiagEnabled').checked,improved,onsets:improved?new ReadingOnsets():null,frames:[]};
 $('readingOnsets').disabled=true;$('readViewResults').hidden=true;
 readingCapture=s;diagnosticButtons();$('readStartAssessment').disabled=true;$('readFinish').disabled=true;$('readCancelAssessment').hidden=false;
 $('readAssessStatus').textContent='Allow microphone access…';
 try{
  s.ctx=new (window.AudioContext||window.webkitAudioContext)();
  await s.ctx.resume();
  if(readingCapture!==s)return false;
  stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
  if(readingCapture!==s){stream.getTracks().forEach(t=>t.stop());return false;}
  s.stream=stream;s.source=s.ctx.createMediaStreamSource(stream);
  s.analyser=s.ctx.createAnalyser();s.analyser.fftSize=4096;s.source.connect(s.analyser);s.buffer=new Float32Array(4096);
  stream.getAudioTracks().forEach(t=>t.addEventListener('ended',()=>{if(readingCapture===s)cancelReadingCapture('Microphone disconnected — nothing saved.');}));
  s.phase='armed';
  $('readAssessStatus').textContent='Microphone ready. Preparation notes are not assessed.';
  return true;
 }catch(e){
  if(stream&&!s.stream)stream.getTracks().forEach(t=>t.stop());
  if(readingCapture===s){releaseReadingCapture(s);$('readAssessStatus').textContent='Microphone unavailable: '+e.message+'. You can self-assess.';}
  return false;
 }
}
function startReadingCapture(){
 const s=readingCapture;if(!s||s.phase!=='armed')return false;
 s.phase='listening';s.started=performance.now();s.audioStarted=s.ctx.currentTime;
 if(s.diagnosticEnabled)initReadingDiagnostic(s);
 s.levelStats={windows:0,nearClipped:0,weak:0};
 $('readSignalMeter').value=0;$('readSignalText').textContent='Quiet';

 $('readAssessment').hidden=false;$('readResults').hidden=true;$('readDiagJump').hidden=true;$('readStartAssessment').disabled=true;$('readFinish').disabled=false;$('readCancelAssessment').hidden=false;
 $('readingRatings').hidden=true;$('readCaptureControls').hidden=false;$('readCaptureLive').textContent='Listening · 0 notes';
 $('readAssessStatus').textContent='Listening — play the passage. 0 notes captured.';
 s.interval=setInterval(()=>{
  if(readingCapture!==s)return;
  if(s.ctx.state!=='running'){cancelReadingCapture('Microphone paused — restart the exercise. No result saved.');return;}
  try{
   s.analyser.getFloatTimeDomainData(s.buffer);
   const audioMs=(s.ctx.currentTime-s.audioStarted)*1000;
   if(s.improved)s.onsets.snapshot(s.buffer,s.ctx.sampleRate,audioMs);
   const frame=estimateAssessmentFrame(s.buffer,s.ctx.sampleRate);
   const wallMs=performance.now()-s.started;
   const ms=s.improved?audioMs:wallMs;
   if(s.improved)s.frames.push({ms,midi:frame.midi});
   s.segments.push(frame.midi,ms,frame.signal);
   const level=diagLevel(s.buffer,frame.rms);
   s.levelStats.windows++;if(level.clipped)s.levelStats.nearClipped++;if(frame.signal==='quiet')s.levelStats.weak++;
   updateReadingSignal(level);
   if(s.diagnostic)collectReadingDiagnostic(s,frame,level,audioMs,wallMs);
   $('readAssessStatus').textContent='Listening — '+s.segments.count+' pitch group'+(s.segments.count===1?'':'s')+' captured.'+(s.improved?' Repeated notes checked at finish.':'');
   $('readCaptureLive').textContent=(s.diagnosticEnabled?'Recording':'Listening')+' · '+s.segments.count+' pitch groups';
   if(s.segments.count>=500)finishReadingCapture('Note limit reached.');
  }catch(e){console.error(e);cancelReadingCapture('Pitch detection interrupted — nothing saved.');}
 },ASSESS_POLL_MS);
 s.limit=setTimeout(()=>{if(readingCapture===s)finishReadingCapture('3-minute listening limit reached.');},180000);
 return true;
}
async function startLearningAssessment(){
 if(readingPhase!=='learning'&&readingPhase!=='perform')return;
 if(!readingCurrent?.expected?.length||readingCapture)return;
 stopAudio();clearReadingTimer();resetRating('reading');
 $('readResults').hidden=true;$('readAssessment').hidden=false;$('readColorLegend').hidden=true;$('readDiagJump').hidden=true;
 if(readingCurrent.kind==='generated')drawScore('score',readingCurrent.bars,readingCurrent.key,readingCurrent.meter,false);
 if(await armReadingCapture(readingCurrent)&&startReadingCapture()&&readingPhase==='learning')$('timerPanel').scrollIntoView({block:'start',behavior:'auto'});
}
function finishReadingCapture(limitMessage=''){
 const s=readingCapture;if(!s||s.phase!=='listening')return;
 const raw=s.segments.finish();
 const refined=s.improved?splitReadingRepeats(raw,s.frames,s.onsets.candidates,s.buffer.length*500/s.ctx.sampleRate):{events:raw,splits:0};
 const observed=refined.events;
 if(!observed.length){
  stopReadingDiagnostic(s,true,raw,refined,null);releaseReadingCapture(s);
  if(s.diagnosticEnabled){const panel=$('reading').querySelector('.ratings');panel.dataset.saved='yes';panel.querySelector('output').textContent='Diagnostic test — not saved';}
$('readAssessStatus').textContent='No stable notes detected — nothing saved. Try again or self-assess.';$('readingRatings').hidden=false;return;}
 const material=s.material;
 const result=scoreReading(material.expected,observed,material.tempo,material.barCount);
 result.observed=observed;result.diagnostics={...s.segments.stats,improvedOnsets:s.improved,rawNotes:raw.length,repeatSplits:refined.splits,onsetCandidates:s.onsets?.candidates.length||0,envelopeGaps:s.onsets?.gaps||0,inputLevels:s.levelStats};result.limit=limitMessage;
 stopReadingDiagnostic(s,true,raw,refined,result);releaseReadingCapture(s);
 renderReadingResult(material,result);
 $('readDiagJump').hidden=!s.diagnosticEnabled||!latestReadingDiagnostic||!s.diagnosticCaptured;
 $('readAssessStatus').textContent=(limitMessage?limitMessage+' ':'')+'Assessment complete. Microphone off.';
 saveReadingResult(s,result);
 // Retain manual controls for self-review; saved flag prevents double counting.
 $('readingRatings').hidden=false;
}
function cellRow(values){
 const tr=document.createElement('tr');
 values.forEach(v=>{const td=document.createElement('td');td.textContent=v;tr.append(td);});return tr;
}
function renderReadingResult(material,r){
 const c=r.counts;
 $('readingAccuracy').textContent=r.accuracy+'%';
 $('readingRhythm').textContent=r.rhythm===null?'—':r.rhythm+'%';
 $('readingIntonation').textContent=r.intonation===null?'—':r.intonation+'%';
 $('readCounts').textContent=c.correct+'/'+r.expected+' correct · '+c.wrong+' wrong · '+c.missing+' missing · '+c.extra+' extra · '+(r.mae===null?'—':r.mae+'¢')+' mean tuning error';
 $('readOnsetSummary').textContent=r.diagnostics.improvedOnsets?'Repeated-note check: '+r.diagnostics.repeatSplits+' additional estimated same-pitch attacks (experimental).':'Repeated-note check: original detector.';
 $('readTempo').textContent=r.bpm===null?'Estimated tempo unavailable — too few reliable consecutive intervals.':'Estimated quarter-note tempo: '+r.bpm+' BPM · Score guide: '+material.tempo+' quarter-note BPM.';
 $('readCoverage').textContent=r.rhythm===null?'Rhythm not scored. At least three usable note-to-note intervals are required.':r.timingGood+'/'+r.timingChecks+' intervals within tolerance · '+r.timingChecks+'/'+r.timingTotal+' score intervals assessed. Measured relative to estimated pulse, not a strict metronome. Includes notated rests between matched notes.';
 $('readTuning').textContent=r.counts.correct?r.inTune+'/'+c.correct+' matched notes within ±15 cents.':'No matched notes available for intonation.';
 $('readCaptured').textContent='Captured '+r.detected+' notes: '+r.observed.map(e=>midiPitchName(e.m)).join(' → ');
 $('readQuality').textContent='Filtered '+r.diagnostics.rejected+' brief pitch changes; '+r.diagnostics.octaveRejected+' octave candidates; '+r.diagnostics.uncertain+' uncertain frames; '+r.diagnostics.gaps+' sampling gaps. '+(r.diagnostics.improvedOnsets?('Repeated-note check: '+r.diagnostics.repeatSplits+' additional observed onsets from '+r.diagnostics.rawNotes+' original pitch groups; '+r.diagnostics.onsetCandidates+' acoustic candidates, '+r.diagnostics.envelopeGaps+' envelope gaps. '):'Original note detection. ')+(possibleTransitionExtras(r).length?' '+possibleTransitionExtras(r).length+' short extra note(s) may be transitions; still included in the score.':'');
 const uncertain=r.diagnostics.uncertain||0,gaps=r.diagnostics.gaps||0,clips=r.diagnostics.inputLevels?.nearClipped||0;
 const reviewBars=r.bars.filter(b=>b.wrong+b.missing+b.extra).map(b=>b.bar);
 $('readConfidence').textContent='Detection review (not a confidence percentage): '+(reviewBars.length?'Check apparent pitch issues in bar'+(reviewBars.length===1?' ':'s ')+reviewBars.join(', ')+'. These may be playing errors or detection errors, especially repeated notes. ':'No pitch mismatches detected. This does not establish exam-level accuracy. ')+uncertain+' uncertain windows, '+gaps+' sampling gaps, '+clips+' near-clipped windows. Scores remain unchanged.';
 const barRoot=$('readingBars');barRoot.replaceChildren();
 for(const b of r.bars){
  const tr=cellRow([String(b.bar),b.correct+'/'+b.expected,String(b.wrong+b.missing+b.extra),b.timingChecked?b.timingIssues+'/'+b.timingChecked:'—',String(b.tuningIssues)]);
  if(b.wrong+b.missing+b.extra+b.timingIssues)tr.className='bar-review';
  barRoot.append(tr);
 }
 const body=$('readingResultRows');body.replaceChildren();
 for(const row of r.rows){
  const a=row.actual,t=row.timing;
  const cells=[String(row.expected?.bar??'—'),row.expected?.name||'—',a?midiPitchName(a.m):'—',({correct:'Correct',wrong:'Wrong pitch — review',missing:'Missing — review',extra:'Extra — review'})[row.kind],t?((t.errorMs>0?'+':'')+t.errorMs+' ms'):'—',row.durationMs==null?'—':row.durationMs+' ms',row.kind==='correct'?(a.cents>0?'+':'')+a.cents+'¢':'—'];
  const tr=cellRow(cells);tr.children[3].className=row.kind==='correct'?'tag-correct':'tag-error';
  body.append(tr);
 }
 $('readResults').hidden=false;$('readViewResults').hidden=false;
 if(material.kind==='generated'){
  const colored=drawScore('score',material.bars,material.key,material.meter,false,readingNoteStyles(r));
  $('readColorLegend').hidden=!colored;
 }else $('readColorLegend').hidden=true;
}
function saveReadingResult(s,r){
 const panel=$('reading').querySelector('.ratings');
 panel.dataset.saved='yes';
 if(s.testing||$('testing').checked){
  $('readSaved').textContent=s.diagnosticEnabled?'Diagnostic test — no practice record saved.':'Testing mode — no practice record saved.';
  panel.querySelector('output').textContent='Test only — not saved';return;
 }
 const rating=r.accuracy>=90?3:r.accuracy>=70?2:1;
 const a={title:s.material.title,accuracy:r.accuracy,expected:r.expected,detected:r.detected,counts:r.counts,rhythm:r.rhythm,timingChecks:r.timingChecks,timingTotal:r.timingTotal,bpm:r.bpm,targetTempo:r.targetTempo,mae:r.mae,intonation:r.intonation,inTune:r.inTune,bars:r.bars,diagnostics:r.diagnostics,algorithm:s.improved?'1.7.0 app / 1.6.4-onset detector':'1.7.0 app / original detector',limit:r.limit};
 const entry={date:new Date().toISOString(),id:'reading',rating,issues:[...(r.accuracy<100?['Pitch']:[]),...(r.rhythm!==null&&r.rhythm<80?['Rhythm']:[])],source:'reading-automatic',exerciseRef:s.material.refId||null,readingAssessment:a};
 const next=[...logs,entry];
 try{localStorage.saxLogs=JSON.stringify(next);logs=next;$('readSaved').textContent='Saved to practice history (rating based on note accuracy).';panel.querySelector('output').textContent='Automatic result saved';historyView();}
 catch(e){panel.dataset.saved='';$('readSaved').textContent='Could not save (browser storage unavailable).';}
}
function renderReadingHistory(){
 const root=$('readingAutomaticHistory');root.replaceChildren();
 const attempts=logs.filter(l=>l.id==='reading'&&l.readingAssessment&&Number.isFinite(l.readingAssessment.accuracy));
 if(!attempts.length)return;
 const h=document.createElement('h3');h.textContent='Automatic sight-reading assessments';root.append(h);
 for(const l of attempts.slice(-8).reverse()){
  const a=l.readingAssessment,details=document.createElement('details'),summary=document.createElement('summary');
  summary.textContent=(typeof a.title==='string'?a.title:'Sight-reading')+' · '+a.accuracy+'% pitch · '+new Date(l.date).toLocaleDateString('en-GB');
  details.append(summary);
  const p=document.createElement('p');
  p.textContent='Rhythm '+(a.rhythm==null?'not scored':a.rhythm+'%')+' · '+(a.bpm==null?'Tempo unavailable':a.bpm+' quarter BPM')+' · '+(a.intonation==null?'Intonation unavailable':a.intonation+'% within ±15 cents')+' · '+(a.counts?.correct??'—')+'/'+(a.expected??'—')+' correct';
  details.append(p);root.append(details);
 }
}
window.addEventListener('pagehide',()=>cancelReadingCapture());
document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelReadingCapture('Page hidden — automatic assessment stopped.');if(typeof readingPhase!=='undefined'&&['loading','preparing','cue'].includes(readingPhase))resetReadingExam();}});
