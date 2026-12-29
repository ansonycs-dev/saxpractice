/* Guided level check using the same 4096-sample analyser and microphone
   constraints as sight-reading. Thresholds are practical indicators ONLY.
   No audio is recorded or persisted; no detection parameter is adjusted. */
const MIC_CHECK_STAGES=[
 {name:'Quiet room',instruction:'Stay quiet for three seconds.'},
 {name:'Soft note',instruction:'Play a comfortable, sustained soft note for three seconds.'},
 {name:'Normal note',instruction:'Play a comfortable sustained note at normal volume for three seconds.'},
 {name:'Loud note',instruction:'Play at your normal loud practice volume for three seconds, without forcing it.'}
];
const MIC_CHECK_KEY='saxMicCheckV1';
let micCheckSession=null;
function micCheckWindow(buf){
 let sum=0,sq=0,peak=0;
 for(const x of buf){sum+=x;sq+=x*x;peak=Math.max(peak,Math.abs(x));}
 const rms=Math.sqrt(Math.max(0,sq/buf.length-(sum/buf.length)**2));
 return {rms,peak};
}
function checkDb(v){return Math.max(-90,20*Math.log10(Math.max(v,1e-8)));}
function percentileLevel(a,p){const sorted=[...a].sort((x,y)=>x-y);return sorted.length?sorted[Math.min(sorted.length-1,Math.floor((sorted.length-1)*p))]:0;}
function summariseMicStage(samples,index,noiseRms=0){
 const rms=samples.map(x=>x.rms),total=samples.length,peak=samples.reduce((a,x)=>Math.max(a,x.peak),0),near=samples.filter(x=>x.peak>=.98).length;
 const typical=percentileLevel(rms,.5),active=rms.filter(x=>x>=Math.max(.008,noiseRms*3));
 const db=Math.round(checkDb(typical)),activePct=total?Math.round(100*active.length/total):0,nearPct=total?Math.round(100*near/total):0;
 const snr=Math.round(checkDb(percentileLevel(active,.5))-checkDb(Math.max(noiseRms,.00001)));
 let state='Good signal';
 if(total<30)state='Insufficient samples';
 else if(near>=2&&(near/total>=.02||peak>=1.05))state='Near input limit';
 else if(index===0)state=percentileLevel(rms,.9)>.012?'Room noise high':'Quiet enough';
 else if(activePct<42||percentileLevel(active,.5)<.012||snr<10)state='Weak or short signal';
 else if(typical>.50)state='Very loud input';
 return {name:MIC_CHECK_STAGES[index].name,db,peak:Math.round(peak*1000)/1000,nearPct,near,total,activePct,state,noiseRms:index===0?percentileLevel(rms,.9):undefined};
}
function micCheckAdvice(results){
 const states=results.map(x=>x.state);
 if(states.some(x=>x==='Near input limit'||x==='Very loud input'))return 'Move the microphone farther from the instrument, or angle it away from the bell, then repeat the check. Avoid frequent near-limit peaks.';
 if(states.includes('Room noise high'))return 'Reduce background noise if possible and repeat the check.';
 if(states.includes('Weak or short signal'))return 'Move slightly closer and hold each test note through the measurement. Repeat the check.';
 if(states.includes('Insufficient samples'))return 'Too few audio samples were received. Repeat in the foreground.';
 return 'The check found usable levels for soft, normal and loud notes. Keep this playing position and test an exercise. This does not guarantee accurate note detection.';
}
function displayMicCheckSaved(){
 try{
  const last=JSON.parse(localStorage.getItem(MIC_CHECK_KEY)||'null');
  $('micCheckSaved').textContent=last?.date?'Last check on this browser: '+new Date(last.date).toLocaleString('en-GB')+' · '+(last.usable?'Usable signal':'Review microphone placement')+'.':'No saved microphone check on this browser yet.';
 }catch(e){$('micCheckSaved').textContent='Microphone check status is unavailable.';}
}
function releaseMicCheck(s){
 if(micCheckSession===s)micCheckSession=null;
 clearInterval(s.interval);clearTimeout(s.idleTimer);
 try{s.source?.disconnect();}catch(e){}
 s.stream?.getTracks().forEach(t=>t.stop());
 if(s.ctx&&s.ctx.state!=='closed')s.ctx.close().catch(()=>{});
 $('micCheckStart').disabled=false;$('micCheckCancel').disabled=true;$('micCheckMeasure').disabled=true;
 $('micMeterPanel').hidden=true;$('micCheckProgress').hidden=true;
}
function cancelMicCheck(message='Microphone check cancelled.'){
 const s=micCheckSession;if(!s)return;
 releaseMicCheck(s);$('micCheckStatus').textContent=message;
}
function resetMicIdle(s){
 clearTimeout(s.idleTimer);s.idleTimer=setTimeout(()=>{if(micCheckSession===s)cancelMicCheck('Microphone turned off after two minutes. Start again to check.');},120000);
}
function promptMicStage(s){
 const stage=MIC_CHECK_STAGES[s.index];
 $('micCheckPrompt').textContent=(s.index+1)+' of 4 · '+stage.instruction;
 $('micCheckMeasure').textContent='Measure '+stage.name.toLowerCase();$('micCheckMeasure').disabled=false;
 $('micCheckProgress').hidden=true;resetMicIdle(s);
}
async function startMicCheck(){
 if(micCheckSession)return;
 if(!navigator.mediaDevices?.getUserMedia||!window.isSecureContext){$('micCheckStatus').textContent='Microphone needs HTTPS (or localhost). Open the installed app from a secure address.';return;}
 stopAudio();stopMic();cancelReadingCapture();cancelAssessment();$('recorded').pause();$('readDiagAudio').pause();
 const s={ctx:null,stream:null,index:0,results:[],stage:null,noiseRms:0};micCheckSession=s;
 $('micCheckStart').disabled=true;$('micCheckCancel').disabled=false;$('micCheckReport').hidden=true;
 $('micCheckStatus').textContent='Allow microphone access…';resetMicIdle(s);
 let stream;
 try{
  const AC=window.AudioContext||window.webkitAudioContext;if(!AC)throw Error('Audio input not supported');
  s.ctx=new AC();await s.ctx.resume();if(micCheckSession!==s)return;
  stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
  if(micCheckSession!==s){stream.getTracks().forEach(t=>t.stop());return;}
  s.stream=stream;s.source=s.ctx.createMediaStreamSource(stream);s.analyser=s.ctx.createAnalyser();s.analyser.fftSize=4096;s.source.connect(s.analyser);s.buffer=new Float32Array(4096);
  for(const track of stream.getAudioTracks())track.addEventListener('ended',()=>{if(micCheckSession===s)cancelMicCheck('Microphone disconnected — start again.');});
  if(s.ctx.state!=='running')await s.ctx.resume();if(micCheckSession!==s)return;
  $('micMeterPanel').hidden=false;$('micCheckStatus').textContent='Microphone on · '+s.ctx.sampleRate+' Hz. Complete the four short checks.';
  promptMicStage(s);
  s.interval=setInterval(()=>{
   if(micCheckSession!==s)return;
   if(s.ctx.state!=='running'){cancelMicCheck('Microphone paused — start again.');return;}
   try{
    s.analyser.getFloatTimeDomainData(s.buffer);
    const v=micCheckWindow(s.buffer),db=checkDb(v.rms);
    $('micCheckMeter').value=Math.max(-65,Math.min(0,db));
    $('micCheckLevel').textContent=v.peak>=.98?'Near input limit':db<-42?'Quiet / weak':db>-6?'Very loud input':'Signal present';
    $('micCheckPeak').textContent='Level '+Math.round(db)+' dBFS · Peak '+Math.round(checkDb(v.peak))+' dBFS';
    if(s.stage){
     const now=performance.now(),elapsed=now-s.stage.start;
     if(elapsed<0){$('micCheckPrompt').textContent='Get ready…';return;}
     $('micCheckPrompt').textContent=MIC_CHECK_STAGES[s.index].instruction+' '+Math.max(1,Math.ceil((3000-elapsed)/1000))+' s';
     $('micCheckProgress').value=Math.min(3,elapsed/1000);
     if(elapsed<=3000)s.stage.samples.push(v);
     else completeMicStage(s);
    }
   }catch(e){cancelMicCheck('Microphone check interrupted — start again.');}
  },40);
 }catch(e){
  if(stream&&!s.stream)stream.getTracks().forEach(t=>t.stop());
  if(micCheckSession===s){releaseMicCheck(s);$('micCheckStatus').textContent='Microphone unavailable: '+e.message;}
 }
}
function measureMicCheck(){
 const s=micCheckSession;if(!s?.stream||s.stage)return;
 s.stage={start:performance.now()+1000,samples:[]};
 $('micCheckMeasure').disabled=true;$('micCheckProgress').hidden=false;$('micCheckProgress').value=0;resetMicIdle(s);
 $('micCheckPrompt').textContent='Get ready…';
}
function completeMicStage(s){
 const report=summariseMicStage(s.stage.samples,s.index,s.noiseRms);
 s.results.push(report);if(s.index===0)s.noiseRms=report.noiseRms||0;
 s.stage=null;s.index++;
 if(s.index<MIC_CHECK_STAGES.length){promptMicStage(s);return;}
 const rate=s.ctx.sampleRate,results=s.results.slice(),usable=results.every(r=>['Good signal','Quiet enough'].includes(r.state));
 releaseMicCheck(s);
 $('micCheckStatus').textContent='Check complete. Microphone off.';
 const body=$('micCheckRows');body.replaceChildren();
 for(const r of results){
  const tr=document.createElement('tr');
  for(const value of [r.name,r.db+' dBFS',r.nearPct+'%',r.state]){const td=document.createElement('td');td.textContent=value;tr.append(td);}
  if(!['Good signal','Quiet enough'].includes(r.state))tr.className='bar-review';body.append(tr);
 }
 $('micCheckAdvice').textContent=micCheckAdvice(results);$('micCheckReport').hidden=false;
 try{localStorage.setItem(MIC_CHECK_KEY,JSON.stringify({date:new Date().toISOString(),sampleRate:rate,usable,results}));}catch(e){}
 displayMicCheckSaved();
}
window.addEventListener('pagehide',()=>cancelMicCheck('Microphone off.'));
document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelMicCheck('Page hidden — microphone off.');});
displayMicCheckSaved();
