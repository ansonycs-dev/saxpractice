/* Automatic technical assessment. No audio files are created or uploaded.
   Pitch samples are note-detection data only. Timing is deliberately ungraded. */
function median(values){
  const sorted=[...values].sort((a,b)=>a-b),mid=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
}
// Assessment uses the tuner's full-resolution pitch estimate without changing
// the tuner itself. At 40-ms polls require 3 stable frames for ordinary changes,
// 5 for octave changes, 4 genuinely quiet frames to separate repeated notes.
// Unknown/noisy frames and scheduling gaps do not manufacture a new onset.
const ASSESS_POLL_MS=40;
class NoteSegments {
  constructor(){
    this.events=[];this.active=null;this.pending=null;this.quiet=0;this.last=null;
    this.stats={rejected:0,octaveRejected:0,uncertain:0,quiet:0,gaps:0};
  }
  discard(){
    if(this.pending){
      this.stats.rejected++;
      if(this.pending.octave)this.stats.octaveRejected++;
      this.pending=null;
    }
  }
  close(){
    if(!this.active)return;
    const a=this.active, pitch=median(a.samples);
    this.events.push({m:a.m,cents:Math.round((pitch-a.m)*100),hz:440*2**((pitch-9-69)/12),start:a.start,end:a.end,frames:a.samples.length});
    this.active=null;
  }
  push(midi,ms,signal='quiet'){
    if(this.last!==null&&ms-this.last>ASSESS_POLL_MS*2.5){
      this.discard();this.quiet=0;this.stats.gaps++;
    }
    this.last=ms;
    if(!Number.isFinite(midi)){
      this.discard();
      if(signal==='quiet'){
        this.stats.quiet++;
        if(++this.quiet>=4)this.close();
      }else{
        this.quiet=0;this.stats.uncertain++;
      }
      return;
    }
    const m=Math.round(midi);
    this.quiet=0;
    if(this.active?.m===m){
      this.active.samples.push(midi);this.active.end=ms;this.discard();return;
    }
    const octave=!!this.active&&Math.abs(m-this.active.m)%12===0;
    if(this.pending?.m!==m){
      this.discard();this.pending={m,start:ms,samples:[midi],octave};
    }else this.pending.samples.push(midi);
    if(this.pending.samples.length>=(octave?5:3)&&ms-this.pending.start>=(octave?140:65)){
      const next=this.pending;
      this.close();this.active={...next,end:ms};this.pending=null;
    }
  }
  finish(){this.discard();this.close();return this.events.slice();}
  get count(){return this.events.length+(this.active?1:0);}
  get pitches(){return this.events.map(e=>e.m).concat(this.active?[this.active.m]:[]);}
}
function estimateAssessmentFrame(buffer,sampleRate){
  let sum=0,squares=0;
  for(const x of buffer){sum+=x;squares+=x*x;}
  const rms=Math.sqrt(Math.max(0,squares/buffer.length-(sum/buffer.length)**2));
  if(rms<.008)return {hz:null,midi:null,signal:'quiet',rms};
  const hz=detectPitch(buffer,sampleRate);
  if(!Number.isFinite(hz)||hz<100||hz>1200)return {hz:null,midi:null,signal:'uncertain',rms};
  const midi=69+12*Math.log2(hz/440)+9;
  return {hz,midi,signal:'voiced',rms};
}
// Global suffix edit-distance alignment. Primary: fewest edits. Secondary:
// most exact matches. Tertiary: smallest pitch distance for substitutions.
// A forward walk resolves remaining ties toward earlier expected positions.
function alignAssessment(expected,observed){
  const n=expected.length,m=observed.length;
  const span=Math.max(n,m)+1, reward=span*24+1,unit=span*(reward+24)+1;
  const wrongCost=(a,b)=>unit+Math.min(24,Math.abs(a.m-b.m));
  const dp=Array.from({length:n+1},()=>new Float64Array(m+1));
  for(let i=n-1;i>=0;i--)dp[i][m]=(n-i)*unit;
  for(let j=m-1;j>=0;j--)dp[n][j]=(m-j)*unit;
  for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--){
    const cost=expected[i].m===observed[j].m?-reward:wrongCost(expected[i],observed[j]);
    dp[i][j]=Math.min(dp[i+1][j+1]+cost,dp[i+1][j]+unit,dp[i][j+1]+unit);
  }
  const rows=[];let i=0,j=0;
  while(i<n||j<m){
    if(i<n&&j<m&&expected[i].m===observed[j].m&&dp[i][j]===dp[i+1][j+1]-reward){
      rows.push({kind:'correct',expectedIndex:i,expected:expected[i],actual:observed[j]});i++;j++;
    }else if(i<n&&j<m&&dp[i][j]===dp[i+1][j+1]+wrongCost(expected[i],observed[j])){
      rows.push({kind:'wrong',expectedIndex:i,expected:expected[i],actual:observed[j]});i++;j++;
    }else if(i<n&&dp[i][j]===dp[i+1][j]+unit){
      rows.push({kind:'missing',expectedIndex:i,expected:expected[i],actual:null});i++;
    }else{
      rows.push({kind:'extra',expectedIndex:null,expected:null,actual:observed[j]});j++;
    }
  }
  const counts={correct:0,wrong:0,missing:0,extra:0};
  rows.forEach(r=>counts[r.kind]++);
  const matched=rows.filter(r=>r.kind==='correct');
  const mae=matched.length?Math.round(matched.reduce((s,r)=>s+Math.abs(r.actual.cents),0)/matched.length):null;
  const inTune=matched.filter(r=>Math.abs(r.actual.cents)<=15).length;
  return {rows,counts,accuracy:n?Math.round(100*counts.correct/(n+counts.extra)):0,mae,inTune,expected:n,detected:m};
}

let assessmentSession=null;
function assessmentBusy(){return !!assessmentSession;}
function assessmentButtons(){
  const s=assessmentSession;
  $('assessStart').disabled=!!s;
  $('assessFinish').disabled=!s||s.phase!=='listening';
  $('assessCancel').disabled=!s;
  $('assessmentStatus').classList.toggle('assessment-live',s?.phase==='listening');
}
function releaseAssessment(s){
  if(assessmentSession===s)assessmentSession=null;
  clearInterval(s.interval);
  clearTimeout(s.limit);
  if(s.stream)for(const track of s.stream.getTracks())track.stop();
  try{s.source?.disconnect();}catch(e){}
  if(s.ctx&&s.ctx.state!=='closed')s.ctx.close().catch(()=>{});
  assessmentButtons();
  $('assessLive').hidden=true;
  $('assessDiagnostics').hidden=true;
}
function cancelAssessment(message='Assessment cancelled — nothing saved.'){
  if(!assessmentSession)return;
  releaseAssessment(assessmentSession);
  $('assessmentStatus').textContent=message;
}
function clearAssessment(){
  cancelAssessment();
  $('assessmentResults').hidden=true;
  $('assessmentStatus').textContent='Ready. Microphone off.';
  $('assessmentRows').replaceChildren();
  $('assessmentSave').textContent='';
  $('assessmentCaptured').textContent='';
  $('assessmentRawList').replaceChildren();
  $('assessmentQuality').textContent='';
}
async function beginAssessment(){
  if(assessmentSession||!scale.length)return;
  if(!navigator.mediaDevices?.getUserMedia){
    $('assessmentStatus').textContent='Microphone unavailable. Open via localhost or HTTPS.';
    return;
  }
  if(typeof cancelReadingCapture==='function')cancelReadingCapture('Stopped because technical assessment started.');
  stopAudio();stopMic();
  $('recorded').pause();
  clearAssessment();
  const s={phase:'permission',segments:new NoteSegments(),expected:scale.map(n=>({m:n.m,name:label(n)})),id:+$('exercise').value,title:$('question').textContent, testing:$('testing').checked};
  assessmentSession=s;assessmentButtons();
  $('assessmentStatus').textContent='Allow microphone access…';
  let stream=null;
  try{
    s.ctx=new (window.AudioContext||window.webkitAudioContext)();
    await s.ctx.resume();
    if(assessmentSession!==s)return;
    stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
    if(assessmentSession!==s){stream.getTracks().forEach(t=>t.stop());return;}
    s.stream=stream;
    s.source=s.ctx.createMediaStreamSource(stream);
    const analyser=s.ctx.createAnalyser();
    analyser.fftSize=4096;
    s.source.connect(analyser);
    const buffer=new Float32Array(4096);
    // Match the tested tuner's full input buffer and sample rate.
    const sampleRate=s.ctx.sampleRate;
    s.rawChanges=[];s.rawKey=null;
    stream.getAudioTracks().forEach(t=>t.addEventListener('ended',()=>{
      if(assessmentSession===s)cancelAssessment('Microphone disconnected — nothing saved.');
    }));
    s.phase='listening';s.started=performance.now();
    $('assessmentStatus').textContent='Listening… play now. Press Finish & assess when done.';
    $('assessLive').hidden=false;
    $('assessLive').textContent='Detected notes: 0';
    $('assessDiagnostics').hidden=false;
    $('assessRaw').textContent='Waiting for a stable sound…';
    $('assessSequence').textContent='—';
    $('assessRecent').textContent='—';
    $('assessCandidate').textContent='Waiting for stable pitch';
    $('assessFiltered').textContent='Brief pitch changes rejected: 0 (octave: 0)';
    assessmentButtons();
    s.interval=setInterval(()=>{
      if(assessmentSession!==s)return;
      if(s.ctx.state!=='running'){cancelAssessment('Microphone paused — please restart. Nothing saved.');return;}
      try{
        analyser.getFloatTimeDomainData(buffer);
        const frame=estimateAssessmentFrame(buffer,sampleRate);
        const ms=performance.now()-s.started;
        s.segments.push(frame.midi,ms,frame.signal);
        const active=s.segments.active,pending=s.segments.pending;
        const rawPitch=Number.isFinite(frame.midi)?Math.round(frame.midi):null;
        const rawKey=rawPitch===null?frame.signal:String(rawPitch);
        if(rawKey!==s.rawKey){
          s.rawKey=rawKey;
          s.rawChanges.push(rawPitch===null?frame.signal:midiPitchName(rawPitch)+' ('+frame.hz.toFixed(1)+' Hz)');
          if(s.rawChanges.length>12)s.rawChanges.shift();
          $('assessRecent').textContent=s.rawChanges.join(' → ');
        }
        $('assessLive').textContent='Detected notes: '+s.segments.count+(active?' · Last confirmed: '+midiPitchName(active.m):'');
        $('assessRaw').textContent=rawPitch===null?(frame.signal==='quiet'?'Quiet / no note':'Uncertain sound — not counted'):midiPitchName(rawPitch)+' written · '+midiPitchName(rawPitch-9)+' concert · '+frame.hz.toFixed(1)+' Hz';
        $('assessCandidate').textContent=pending?'Checking '+midiPitchName(pending.m)+(pending.octave?' (possible octave change)':'')+'…':active?'Confirmed note':'Waiting for stable pitch';
        $('assessSequence').textContent=s.segments.pitches.map(midiPitchName).join(' → ')||'—';
        $('assessFiltered').textContent='Brief pitch changes rejected: '+s.segments.stats.rejected+' (octave: '+s.segments.stats.octaveRejected+')';
        if(s.segments.count>=240)finishAssessment();
      }catch(e){cancelAssessment('Pitch detection interrupted — nothing saved.');console.error(e);}
    },ASSESS_POLL_MS);
    s.limit=setTimeout(()=>{if(assessmentSession===s)finishAssessment();},180000);
  }catch(e){
    if(stream&&!s.stream)stream.getTracks().forEach(t=>t.stop());
    if(assessmentSession===s)cancelAssessment('Microphone could not start: '+e.message);
  }
}
function finishAssessment(){
  const s=assessmentSession;if(!s||s.phase!=='listening')return;
  const observed=s.segments.finish();releaseAssessment(s);
  if(!observed.length){
    $('assessmentStatus').textContent='No stable notes detected. Try again slowly — nothing saved.';
    return;
  }
  const result=alignAssessment(s.expected,observed);
  result.observed=observed;result.diagnostics={...s.segments.stats};
  showAssessment(s,result);
}
function rowText(tr,values,styleResult=true){
  values.forEach((v,i)=>{const cell=document.createElement('td');cell.textContent=v;
    if(styleResult&&i===3)cell.className=v==='Correct'?'tag-correct':'tag-error';
    tr.appendChild(cell);});
}
function assessmentRows(target,rows){
  target.replaceChildren();
  for(const r of rows){
    const tr=document.createElement('tr');
    const cents=r.kind==='correct'?((r.actual.cents>0?'+':'')+r.actual.cents+'¢'):'—';
    rowText(tr,[r.expectedIndex===null?'Extra':String(r.expectedIndex+1),r.expected?.name||'—',r.actual?midiPitchName(r.actual.m):'—',({correct:'Correct',wrong:'Wrong pitch',missing:'Missing',extra:'Extra'})[r.kind],cents]);
    target.appendChild(tr);
  }
}
function showAssessment(s,result){
  const c=result.counts;
  $('assessmentTitle').textContent=s.title;
  $('assessmentAccuracy').textContent=result.accuracy+'%';
  $('assessmentMatches').textContent=c.correct+'/'+result.expected;
  $('assessmentIntonation').textContent=result.mae===null?'—':result.mae+'¢';
  $('assessmentCaptured').textContent='Captured '+result.detected+' note'+(result.detected===1?'':'s')+' in order: '+result.observed.map(e=>midiPitchName(e.m)).join(' → ');
  const raw=$('assessmentRawList');
  raw.replaceChildren();
  result.observed.forEach((e,i)=>{
    const row=document.createElement('tr');
    rowText(row,[String(i+1),midiPitchName(e.m),midiPitchName(e.m-9),e.hz.toFixed(1)+' Hz',(e.cents>0?'+':'')+e.cents+'¢'],false);
    raw.appendChild(row);
  });
  const d=result.diagnostics;
  $('assessmentQuality').textContent='Filtered '+d.rejected+' brief pitch changes (including '+d.octaveRejected+' octave candidates). Uncertain frames: '+d.uncertain+'; sampling gaps: '+d.gaps+'.';
  $('assessmentCounts').textContent='Wrong: '+c.wrong+' · Missing: '+c.missing+' · Extra: '+c.extra+' · In tune (±15¢): '+result.inTune+'/'+c.correct+' matched notes';
  const firstProblems=result.rows.filter(r=>r.kind==='wrong'||r.kind==='missing').slice(0,3).map(r=>r.expected.name);
  const outOfTune=result.rows.filter(r=>r.kind==='correct'&&Math.abs(r.actual.cents)>15).sort((a,b)=>Math.abs(b.actual.cents)-Math.abs(a.actual.cents))[0];
  const advice=[];
  if(firstProblems.length)advice.push('Review '+firstProblems.join(', ')+'.');
  if(c.extra)advice.push('Extra detected notes: check for accidental notes or split detection.');
  if(typeof possibleTransitionExtras==='function'&&possibleTransitionExtras(result).length)advice.push('Some brief extra notes may be transitions; they are still counted, in case they were actually played.');
  if(outOfTune)advice.push('Check tuning of '+outOfTune.expected.name+' ('+(outOfTune.actual.cents>0?'+':'')+outOfTune.actual.cents+' cents).');
  if(!advice.length)advice.push('All expected pitches detected in order within the tuning guide. Try again for consistency.');
  $('assessmentFeedback').textContent=advice.join(' ')+' This is an experimental pitch check, not an ABRSM mark.';
  assessmentRows($('assessmentRows'), result.rows);
  $('assessmentResults').hidden=false;
  $('assessmentStatus').textContent='Assessment complete. Microphone off.';
  saveAssessment(s,result);
}
function saveAssessment(s,result){
  const rating=result.accuracy>=90?3:result.accuracy>=70?2:1;
  const panel=$('scales').querySelector('.ratings');
  panel.dataset.saved='yes'; // prevent recording the same attempt as a manual rating
  if(s.testing||$('testing').checked){
    $('assessmentSave').textContent='Testing mode — no practice record saved.';
    panel.querySelector('output').textContent='Test only — not saved';
    return;
  }
  const entry={date:new Date().toISOString(),id:s.id,rating,issues:result.accuracy<100?['Pitch']:[],source:'automatic',assessment:{title:s.title,accuracy:result.accuracy,expected:result.expected,detected:result.detected,counts:result.counts,mae:result.mae,inTune:result.inTune,rows:result.rows,observed:result.observed,diagnostics:result.diagnostics,algorithm:'1.5.1'}};
  const next=[...logs,entry];
  try{
    localStorage.saxLogs=JSON.stringify(next);logs=next;
    $('assessmentSave').textContent='Saved to practice history. Practice rating: '+['','Needs work','Nearly there','Confident'][rating]+' (based on note accuracy).';
    panel.querySelector('output').textContent='Automatic result saved';
    historyView();
  }catch(e){
    panel.dataset.saved='';
    $('assessmentSave').textContent='Could not save result — browser storage unavailable.';
  }
}
function renderAutomaticHistory(){
  const root=$('automaticHistory');root.replaceChildren();
  const attempts=logs.filter(l=>l.source==='automatic'&&l.assessment&&Number.isFinite(l.assessment.accuracy));
  if(!attempts.length)return;
  const heading=document.createElement('h3');
  heading.textContent='Automatic note assessments';root.append(heading);
  const summary=document.createElement('p');summary.textContent=attempts.length+' saved · latest '+(attempts.at(-1).assessment.accuracy)+'% pitch accuracy';root.append(summary);
  for(const l of attempts.slice(-5).reverse()){
    const a=l.assessment,details=document.createElement('details'),head=document.createElement('summary');
    const day=new Date(l.date);head.textContent=(Number.isNaN(day.getTime())?'':day.toLocaleDateString('en-GB')+' · ')+(items[l.id]?.group||'Technical')+' '+(items[l.id]?.key||'')+' · '+a.accuracy+'%';details.append(head);
    const info=document.createElement('p');info.textContent='Correct: '+(a.counts?.correct??'—')+'/'+(a.expected??'—')+' · Wrong: '+(a.counts?.wrong??'—')+' · Missing: '+(a.counts?.missing??'—')+' · Extra: '+(a.counts?.extra??'—')+' · Tuning error: '+(a.mae==null?'—':a.mae+'¢');details.append(info);
    if(Array.isArray(a.rows)){
      const wrap=document.createElement('div');wrap.className='scroll';const table=document.createElement('table');
      const header=document.createElement('thead'),tr=document.createElement('tr');for(const t of ['Note','Expected','Detected','Result','Tuning']){const th=document.createElement('th');th.textContent=t;tr.append(th);}header.append(tr);table.append(header);
      const body=document.createElement('tbody');table.append(body);wrap.append(table);details.append(wrap);
      // Backups may have been edited; only render structurally safe rows.
      const rows=a.rows.filter(r=>r&&['correct','wrong','missing','extra'].includes(r.kind)&&(!r.actual||Number.isInteger(r.actual.m)&&Number.isFinite(r.actual.cents))&&(r.kind!=='correct'||r.actual&&r.expected)).slice(0,500);
      assessmentRows(body,rows);
    }
    root.append(details);
  }
}
window.addEventListener('pagehide',()=>cancelAssessment());
document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelAssessment('Assessment cancelled when the page was hidden.');});
assessmentButtons();

function syncAssessmentTesting(){
  $('assessTestMode').checked=$('testing').checked;
  $('assessSaveMode').textContent=$('testing').checked?'Test only — no practice history will be saved.':'Practice mode — completed assessments will be saved.';
  $('assessSaveMode').classList.toggle('save-warning',!$('testing').checked);
}
$('assessTestMode').addEventListener('change',()=>{
  $('testing').checked=$('assessTestMode').checked;
  toggleTesting();syncAssessmentTesting();
});
$('testing').addEventListener('change',syncAssessmentTesting);
syncAssessmentTesting();
