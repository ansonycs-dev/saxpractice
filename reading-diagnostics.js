/* Optional local diagnostic capture. Live scoring is unchanged. A .saxdiag
   file contains a JSON header, exact Float32 analyser snapshots and optional
   continuous MediaRecorder audio from the SAME microphone stream.
   No network, IndexedDB or localStorage access is used here. */
const DIAG_MAGIC='SAXDIAG1',DIAG_WINDOW=4096,DIAG_MAX_FRAMES=5000,DIAG_MAX_FILE=100*1024*1024;
let latestReadingDiagnostic=null,diagAudioURL=null,diagGeneration=0,diagWorking=false;
function diagLevel(buffer,rms){
 let peak=0,clipped=0;
 for(const x of buffer){const a=Math.abs(x);if(a>peak)peak=a;if(a>=.98)clipped++;}
 return {peak,clipped,rms};
}
function updateReadingSignal(level){
 const db=level.rms>0?Math.max(-90,20*Math.log10(level.rms)):-90;
 $('readSignalMeter').value=Math.max(0,Math.min(1,(db+60)/60));
 $('readSignalText').textContent=level.peak>=.98?'Near clipping':db<-42?'Quiet / weak':db>-6?'Very loud':'Signal present';
}
function diagnosticMaterial(material){
 return {title:material.title,tempo:material.tempo,barCount:material.barCount,
  kind:material.kind,expected:material.expected.map(e=>({m:e.m,name:e.name,bar:e.bar,onset:e.onset,duration:e.duration}))};
}
function initReadingDiagnostic(s){
 const d={meta:{format:1,version:'1.7.0',created:new Date().toISOString(),
  material:diagnosticMaterial(s.material),sampleRate:s.ctx.sampleRate,windowSize:s.buffer.length,
  improved:s.improved,frames:[],audioType:'',audioBytes:0},windows:[],chunks:[],audio:null,recorder:null,error:'',complete:false,discarded:false};
 s.diagnostic=d;
 // Use the identical MediaStream. The audio file is for listening; exact
 // analyser windows below are the authoritative input for replay.
 try{
  const settings=s.stream.getAudioTracks()[0]?.getSettings?.()||{};
  for(const k of ['autoGainControl','echoCancellation','noiseSuppression','sampleRate','channelCount','latency'])
   if(settings[k]!==undefined)(d.meta.trackSettings??={})[k]=settings[k];
  if(!window.MediaRecorder)throw Error('Continuous audio recording unavailable in this browser');
  const r=new MediaRecorder(s.stream);d.recorder=r;
  r.ondataavailable=e=>{if(!d.discarded&&e.data.size)d.chunks.push(e.data);};
  r.onerror=()=>{d.error='Continuous audio recording was interrupted; exact sample windows are still available.';};
  r.onstop=()=>{
   if(d.discarded)return;
   d.audio=new Blob(d.chunks,{type:r.mimeType||d.chunks[0]?.type||'audio/webm'});d.chunks=[];
   if(!d.audio.size)d.audio=null;
   d.complete=true;
   if(latestReadingDiagnostic===d)refreshDiagnosticPanel();
  };
  r.start(500);
 }catch(e){d.error=e.message;d.complete=true;}
}
function collectReadingDiagnostic(s,frame,level,audioMs,wallMs){
 const d=s.diagnostic;if(!d)return;
 if(d.windows.length>=DIAG_MAX_FRAMES){d.error='Sample window limit reached; assessment data is incomplete.';return;}
 d.windows.push(s.buffer.slice());
 d.meta.frames.push({audioMs,wallMs,midi:frame.midi,hz:frame.hz,signal:frame.signal,rms:frame.rms,peak:level.peak,clipped:level.clipped});
}
function compactDiagnosticResult(r){
 if(!r)return null;
 return {counts:{...r.counts},accuracy:r.accuracy,rhythm:r.rhythm,detected:r.detected,expected:r.expected,
  timingChecks:r.timingChecks,timingTotal:r.timingTotal,bpm:r.bpm,intonation:r.intonation,mae:r.mae,bars:r.bars,diagnostics:r.diagnostics,
  observed:r.observed};
}
function stopReadingDiagnostic(s,keep=false,raw=[],refined=null,result=null){
 const d=s.diagnostic;if(!d)return;
 s.diagnostic=null;
 if(!keep){
  d.discarded=true;d.windows=[];d.chunks=[];d.meta.frames=[];
 }else{
  d.meta.rawNotes=raw;d.meta.live=compactDiagnosticResult(result);
  d.meta.refinedNotes=refined?.events||[];d.meta.onsetCandidates=s.onsets?.candidates||[];
  d.meta.envelopeGaps=s.onsets?.gaps||0;d.meta.segmentStats={...s.segments.stats};
  if(d.windows.length){s.diagnosticCaptured=true;setLatestDiagnostic(d);}
  else {d.discarded=true;}
 }
 try{if(d.recorder&&d.recorder.state!=='inactive')d.recorder.stop();else d.complete=true;}
 catch(e){d.error='Continuous recording could not finish; sample windows are retained.';d.complete=true;}
 if(keep&&latestReadingDiagnostic===d)refreshDiagnosticPanel();
}
function clearDiagnosticAudio(){
 const player=$('readDiagAudio');player.pause();player.removeAttribute('src');player.load();player.hidden=true;
 if(diagAudioURL)URL.revokeObjectURL(diagAudioURL);diagAudioURL=null;
}
function interruptDiagnosticReplay(){
 diagGeneration++;diagWorking=false;
 if(latestReadingDiagnostic){$('readDiagStatus').textContent='Diagnostic retained. Compare again when ready.';}
}
function setLatestDiagnostic(d){
 interruptDiagnosticReplay();clearDiagnosticAudio();
 latestReadingDiagnostic=d;$('readDiagComparison').hidden=true;refreshDiagnosticPanel();
}
function diagnosticButtons(){
 const d=latestReadingDiagnostic,busy=readingCaptureBusy()||diagWorking;
 $('readDiagExport').disabled=busy||!d||!d.complete;
 $('readDiagSaveAudio').disabled=busy||!d?.audio?.size;
 $('readDiagReplay').disabled=busy||!d||!d.complete;
 $('readDiagImport').disabled=busy;
 $('readDiagEnabled').disabled=readingCaptureBusy();
 $('readDiagDiscard').disabled=readingCaptureBusy();
}
function refreshDiagnosticPanel(){
 const d=latestReadingDiagnostic;$('readDiagPanel').hidden=!d;diagnosticButtons();if(!d)return;
 const f=d.meta.frames,voiced=f.filter(x=>x.signal==='voiced').length,gaps=f.filter((x,i)=>i>0&&x.audioMs-f[i-1].audioMs>100).length,clips=f.filter(x=>x.clipped>0).length;
 $('readDiagSummary').textContent=d.meta.material.title+' · '+new Date(d.meta.created).toLocaleString('en-GB')+' · '+(f.at(-1).audioMs/1000).toFixed(1)+' s · '+f.length+' windows · '+d.meta.sampleRate+' Hz';
 $('readDiagStatus').textContent=(d.complete?'Ready to save or compare.':'Finishing audio recording…')+' '+voiced+' voiced windows; '+gaps+' sampling gaps; '+clips+' windows with near-clipped samples.'+(d.error?' '+d.error:'')+(!d.audio&&d.complete?' No continuous audio file; exact snapshots retained.':'');
 if(d.audio&&!diagAudioURL){
  diagAudioURL=URL.createObjectURL(d.audio);const player=$('readDiagAudio');player.src=diagAudioURL;player.hidden=false;
 }
}
function discardReadingDiagnostic(){
 if(readingCaptureBusy())return;
 interruptDiagnosticReplay();clearDiagnosticAudio();
 if(latestReadingDiagnostic){latestReadingDiagnostic.discarded=true;latestReadingDiagnostic.windows=[];latestReadingDiagnostic.chunks=[];}
 latestReadingDiagnostic=null;$('readDiagPanel').hidden=true;$('readDiagJump').hidden=true;diagnosticButtons();
}
function downloadDiagnosticBlob(blob,name){
 const u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download=name;document.body.append(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(u),30000);
}
function diagnosticFilename(d){
 return 'SaxPractice-'+d.meta.material.title.replace(/[^a-z0-9 -]/gi,'').trim().replace(/\s+/g,'-').slice(0,50)+'-'+d.meta.created.slice(0,19).replace(/[:T]/g,'-');
}
function buildDiagnosticBlob(d){
 const m={...d.meta,audioType:d.audio?.type||'',audioBytes:d.audio?.size||0};
 const json=new TextEncoder().encode(JSON.stringify(m)),header=new Uint8Array(12);
 header.set(new TextEncoder().encode(DIAG_MAGIC));new DataView(header.buffer).setUint32(8,json.length,true);
 return new Blob([header,json,...d.windows,...(d.audio?[d.audio]:[])],{type:'application/octet-stream'});
}
function downloadReadingDiagnostic(){
 const d=latestReadingDiagnostic;if(!d||!d.complete||readingCaptureBusy()||diagWorking)return;
 const blob=buildDiagnosticBlob(d);
 if(blob.size>DIAG_MAX_FILE){$('readDiagStatus').textContent='Diagnostic is too large to export.';return;}
 downloadDiagnosticBlob(blob,diagnosticFilename(d)+'.saxdiag');
 $('readDiagStatus').textContent='Diagnostic download requested ('+(blob.size/1048576).toFixed(1)+' MB). It includes the note reference, microphone sample windows and available audio.';
}
function downloadReadingDiagnosticAudio(){
 const d=latestReadingDiagnostic;if(!d?.audio||readingCaptureBusy()||diagWorking)return;
 const type=d.audio.type;downloadDiagnosticBlob(d.audio,diagnosticFilename(d)+(type.includes('mp4')?'.m4a':type.includes('ogg')?'.ogg':'.webm'));
}
async function parseDiagnosticFile(file){
 if(file.size<12||file.size>DIAG_MAX_FILE)throw Error('Invalid diagnostic size (maximum 100 MB).');
 const header=await file.slice(0,12).arrayBuffer(),magic=new TextDecoder().decode(header.slice(0,8));
 if(magic!==DIAG_MAGIC)throw Error('Not a SaxPractice diagnostic file.');
 const n=new DataView(header).getUint32(8,true);
 if(!n||n>5*1024*1024||12+n>file.size)throw Error('Invalid diagnostic header.');
 const m=JSON.parse(await file.slice(12,12+n).text()),f=m.frames,e=m.material?.expected;
 const finite=(x,min,max)=>Number.isFinite(x)&&x>=min&&x<=max;
 if(m.format!==1||m.windowSize!==DIAG_WINDOW||!finite(m.sampleRate,8000,192000)||!Array.isArray(f)||!f.length||f.length>DIAG_MAX_FRAMES||!Array.isArray(e)||!e.length||e.length>500)throw Error('Unsupported diagnostic format.');
 if(typeof m.material.title!=='string'||m.material.title.length>400||!finite(m.material.tempo,25,240)||!Number.isInteger(m.material.barCount)||!finite(m.material.barCount,1,64)||typeof m.created!=='string'||typeof m.improved!=='boolean')throw Error('Invalid diagnostic reference.');
 if(!e.every((x,i)=>x&&Number.isInteger(x.m)&&finite(x.m,0,127)&&Number.isInteger(x.bar)&&finite(x.bar,1,m.material.barCount)&&finite(x.onset,0,10000)&&finite(x.duration,.001,10000)&&(!i||x.onset>=e[i-1].onset)&&typeof x.name==='string'&&x.name.length<=40))throw Error('Invalid note data.');
 if(!f.every((x,i)=>x&&finite(x.audioMs,0,185000)&&finite(x.wallMs,0,185000)&&(!i||(x.audioMs>=f[i-1].audioMs&&x.wallMs>=f[i-1].wallMs))&&finite(x.rms,0,10)&&finite(x.peak,0,10)&&Number.isInteger(x.clipped)&&finite(x.clipped,0,DIAG_WINDOW)&&['quiet','uncertain','voiced'].includes(x.signal)&&(x.midi===null||finite(x.midi,0,127))))throw Error('Invalid sample timing or level data.');
 if(!Number.isInteger(m.audioBytes)||m.audioBytes<0||m.audioBytes>DIAG_MAX_FILE||typeof m.audioType!=='string'||(m.audioBytes&&!/^audio\/(webm|ogg|mp4)(;|$)/i.test(m.audioType)))throw Error('Invalid audio metadata.');
 const offset=12+n,rawBytes=f.length*DIAG_WINDOW*4;
 if(offset+rawBytes+m.audioBytes!==file.size)throw Error('Diagnostic file is incomplete.');
 const raw=await file.slice(offset,offset+rawBytes).arrayBuffer(),windows=[];
 for(let i=0;i<f.length;i++){
  const view=new Float32Array(raw,i*DIAG_WINDOW*4,DIAG_WINDOW);
  for(const v of view)if(!Number.isFinite(v)||Math.abs(v)>10)throw Error('Invalid audio sample.');
  windows.push(view);
 }
 // Only known data fields are displayed as text, never executed.
 return {meta:m,windows,audio:m.audioBytes?file.slice(offset+rawBytes,file.size,m.audioType):null,complete:true,error:'',chunks:[]};
}
async function importReadingDiagnostic(input){
 const file=input.files[0];input.value='';if(!file||readingCaptureBusy()||diagWorking)return;
 const token=++diagGeneration;diagWorking=true;diagnosticButtons();
 $('readDiagImportStatus').textContent='Opening diagnostic…';
 try{
  const d=await parseDiagnosticFile(file);
  if(token!==diagGeneration||readingCaptureBusy())return;
  setLatestDiagnostic(d);$('readDiagJump').hidden=true;$('readDiagImportStatus').textContent='Diagnostic opened. Compare detectors below.';
  $('readDiagPanel').scrollIntoView({block:'start'});
 }catch(e){if(token===diagGeneration)$('readDiagImportStatus').textContent='Could not open diagnostic: '+e.message;}
 finally{if(token===diagGeneration){diagWorking=false;diagnosticButtons();}}
}
function initDiagnosticReplay(d){
 return {original:new NoteSegments(),improved:new NoteSegments(),onsets:new ReadingOnsets(),frames:[]};
}
function replayDiagnosticFrame(d,state,i){
 const timing=d.meta.frames[i],window=d.windows[i],rate=d.meta.sampleRate,frame=estimateAssessmentFrame(window,rate);
 state.original.push(frame.midi,timing.wallMs,frame.signal);
 state.improved.push(frame.midi,timing.audioMs,frame.signal);
 state.frames.push({ms:timing.audioMs,midi:frame.midi});
 state.onsets.snapshot(window,rate,timing.audioMs);
}
function finishDiagnosticReplay(d,state){
 const ref=d.meta.material,rawOriginal=state.original.finish(),rawImproved=state.improved.finish();
 const refined=splitReadingRepeats(rawImproved,state.frames,state.onsets.candidates,DIAG_WINDOW*500/d.meta.sampleRate);
 const score=events=>({...scoreReading(ref.expected,events,ref.tempo,ref.barCount),observed:events});
 return {original:score(rawOriginal),improved:score(refined.events),splits:refined.splits};
}
async function replayReadingDiagnostic(){
 const d=latestReadingDiagnostic;if(!d?.complete||readingCaptureBusy()||diagWorking)return;
 const token=++diagGeneration;diagWorking=true;diagnosticButtons();$('readDiagAudio').pause();$('readDiagComparison').hidden=true;
 try{
  const state=initDiagnosticReplay(d);
  for(let i=0;i<d.windows.length;i++){
   if(token!==diagGeneration||readingCaptureBusy())return;
   replayDiagnosticFrame(d,state,i);
   if(i%12===0){$('readDiagStatus').textContent='Comparing the same sample windows… '+Math.round(100*i/d.windows.length)+'%';await new Promise(r=>setTimeout(r,0));}
  }
  const compare=finishDiagnosticReplay(d,state),body=$('readDiagComparisonRows');body.replaceChildren();
  for(const [name,r] of [['Original detector',compare.original],['v1.6.4 repeated-note detector',compare.improved]]){
   body.append(cellRow([name,r.counts.correct+'/'+r.expected,r.counts.wrong,r.counts.missing,r.counts.extra,r.accuracy+'%',r.rhythm===null?'—':r.rhythm+'%']));
  }
  const live=d.meta.live,rerun=d.meta.improved?compare.improved:compare.original;
  const matches=live&&live.counts&&['correct','wrong','missing','extra'].every(k=>live.counts[k]===rerun.counts[k])&&live.rhythm===rerun.rhythm;
  $('readDiagComparisonNote').textContent='Repeated-note detector found '+compare.splits+' additional attack(s). '+(live?(matches?'Replay matches the live counts and rhythm score.':'Replay differs from the recorded live result; investigate before changing thresholds.'):'No live scored result was recorded.')+' Neither comparison changes practice history.';
  $('readDiagComparison').hidden=false;$('readDiagStatus').textContent='Comparison complete. Save the diagnostic file if further analysis is needed.';
 }catch(e){if(token===diagGeneration)$('readDiagStatus').textContent='Comparison failed: '+e.message;}
 finally{if(token===diagGeneration){diagWorking=false;diagnosticButtons();}}
}
$('readDiagAudio').addEventListener('play',()=>{
 if(readingCaptureBusy()){ $('readDiagAudio').pause();return;}
 stopAudio();stopMic();cancelAssessment();
});
