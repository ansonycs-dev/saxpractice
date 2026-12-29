/* Reference and scoring for monophonic sight-reading. No audio is created here. */
const READING_METERS=['2/4','3/4','4/4','5/4','7/4','3/8','6/8','9/8','5/8','7/8','2/2','3/2','4/2'];
const durationUnits={s:.5,e:1,q:2,h:4,w:8,'s.':.75,'e.':1.5,'q.':3,'h.':6,'w.':12};
function referenceDuration(v){
 const text=v.toLowerCase();
 if(Object.hasOwn(durationUnits,text))return durationUnits[text];
 const m=text.match(/^(\d+(?:\.\d+)?)(?:\/(\d+))?$/);
 return m?Number(m[1])/(m[2]?Number(m[2]):1):NaN;
}
function parsePhotoReference(raw,meter,tempo){
 const ref=raw.trim();
 if(!ref)return null;
 if(!READING_METERS.includes(meter))throw Error('Choose a supported time signature.');
 if(!Number.isFinite(tempo)||tempo<25||tempo>240)throw Error('Quarter-note BPM must be between 25 and 240.');
 const parts=ref.replaceAll('♯','#').replaceAll('♭','b').replaceAll('♮','n').replace(/^\|\s*|\s*\|$/g,'').split('|').map(s=>s.trim());
 if(parts.some(s=>!s))throw Error('Empty bar in reference. Use an explicit rest if a full bar is silent.');
 if(!parts.length||parts.length>64)throw Error('Enter between 1 and 64 bars.');
 let at=0,events=[],previousTie=null,index=0,activeMeter=meter;
 const barMeters=[];
 const bars=parts.map((bar,bi)=>{
  const change=bar.match(/^@(\d+\/\d+)\s+/);
  if(change){
   if(!READING_METERS.includes(change[1]))throw Error("Bar "+(bi+1)+": unsupported time signature "+change[1]+".");
   activeMeter=change[1];bar=bar.slice(change[0].length).trim();
  }
  if(!bar)throw Error("Bar "+(bi+1)+": empty bar.");
  const [num,den]=activeMeter.split("/").map(Number),barUnits=num*8/den;
  barMeters.push(activeMeter);
  let total=0;
  const notes=bar.split(/\s+/).map(token=>{
   const match=token.match(/^([A-Ga-g](?:#{1,2}|b{1,2}|n)?[2-7]|[Rr]):([\w./]+)(~)?$/);
   if(!match)throw Error('Bar '+(bi+1)+': invalid note "'+token+'". Example C4:q or R:e.');
   const [,pitch,dur,tied]=match,t=referenceDuration(dur);
   if(!Number.isFinite(t)||t<=0||t>barUnits)throw Error('Bar '+(bi+1)+': invalid duration '+dur+'.');
   const rest=pitch.toUpperCase()==='R';
   let m=null,name='Rest';
   if(!rest){
    const step=pitch[0].toUpperCase(),oct=Number(pitch.at(-1)),acc=pitch.slice(1,-1);
    m=(oct+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11})[step]+(acc.includes('#')?acc.length:acc.includes('b')?-acc.length:0);
    if(m<58||m>89)throw Error('Bar '+(bi+1)+': '+pitch+' is outside the supported written alto saxophone range (B♭3–F6).');
    name=step+acc.replaceAll('#','♯').replaceAll('b','♭').replace('n','♮')+oct;
   }
   if(tied&&rest)throw Error('A rest cannot be tied.');
   if(previousTie){
    if(rest||m!==previousTie.m)throw Error('Bar '+(bi+1)+': a tie must continue into the same pitch.');
    previousTie.duration+=t;previousTie.indices.push(index);
    if(!tied)previousTie=null;
   }else if(!rest){
    const event={m,name,bar:bi+1,index,onset:at,duration:t,indices:[index]};
    events.push(event);if(tied)previousTie=event;
   }
   at+=t;total+=t;index++;
   return {m,name,rest,tied:!!tied,t};
  });
  const eps=.0001;
  if(total>barUnits+eps||bi>0&&bi<parts.length-1&&Math.abs(total-barUnits)>eps)throw Error('Bar '+(bi+1)+' contains '+Number(total.toFixed(3))+' quavers; '+activeMeter+' requires '+barUnits+'. Only the first/last bar may be short (pickup/end).');
  return notes;
 });
 if(previousTie)throw Error('The last tie has no continuation.');
 if(!events.length||events.length>500)throw Error('Enter between 1 and 500 sounding notes.');
 return {events,bars,meter,barMeters,tempo,units:at};
}
function generatedReference(bars){
 let at=0,index=0;const expected=[];
 bars.forEach((bar,bi)=>bar.forEach(n=>{
  const t=n.t||1;
  if(!n.rest)expected.push({m:n.m,name:label(n),bar:bi+1,index,onset:at,duration:t,indices:[index]});
  at+=t;index++;
 }));
 return expected;
}
// Onset intervals include notated rests, and are assessed relative to an
// estimated pulse. A sparse/noisy pitch alignment does not get a rhythm mark.
function scoreReading(expected,observed,targetTempo,barCount){
 const aligned=alignAssessment(expected,observed);
 let detectedIndex=0;
 aligned.rows.forEach(r=>{r.observedIndex=r.actual?detectedIndex++:null;});
 const correct=aligned.rows.filter(r=>r.kind==='correct');
 const pairs=[];
 for(let i=1;i<correct.length;i++){
  const a=correct[i-1],b=correct[i];
  if(b.expectedIndex-a.expectedIndex!==1||b.observedIndex-a.observedIndex!==1)continue;
  const units=b.expected.onset-a.expected.onset,elapsed=b.actual.start-a.actual.start;
  if(units>0&&elapsed>0)pairs.push({a,b,units,elapsed,ratio:elapsed/units});
 }
 // Median local interval scale is insensitive to isolated gross timing errors.
 const validRatios=pairs.map(p=>p.ratio).filter(Number.isFinite);
 let pulse=validRatios.length>=3?median(validRatios):null;
 if(!Number.isFinite(pulse)||pulse<60||pulse>2000)pulse=null;
 let checks=0,good=0;
 if(pulse){
  pairs.forEach(p=>{
   const target=p.units*pulse,tolerance=Math.max(100,target*.20),error=p.elapsed-target;
   const pass=Math.abs(error)<=tolerance;
   p.b.timing={pass,errorMs:Math.round(error),expectedMs:Math.round(target),actualMs:Math.round(p.elapsed)};
   checks++;if(pass)good++;
  });
 }
 const bars=Array.from({length:barCount},(_,i)=>({bar:i+1,expected:0,correct:0,wrong:0,missing:0,extra:0,timingChecked:0,timingIssues:0,tuningIssues:0}));
 let lastBar=1;
 aligned.rows.forEach(r=>{
  if(r.expected)lastBar=r.expected.bar;
  const bar=bars[lastBar-1];
  if(!bar)return;
  if(r.expected)bar.expected++;
  bar[r.kind]++;
  if(r.timing){bar.timingChecked++;if(!r.timing.pass)bar.timingIssues++;}
  if(r.kind==='correct'){
   const held=Math.max(0,r.actual.end-r.actual.start+ASSESS_POLL_MS);
   r.durationMs=Number.isFinite(held)?Math.round(held):null;
   if(Math.abs(r.actual.cents)>15)bar.tuningIssues++;
  }
 });
 return {...aligned,bars,rhythm:checks?Math.round(good/checks*100):null,timingChecks:checks,timingTotal:Math.max(expected.length-1,0),timingGood:good,bpm:pulse?Math.round(30000/pulse):null,targetTempo,intonation:correct.length?Math.round(100*aligned.inTune/correct.length):null};
}
function readingNoteStyles(result){
 const map={};
 for(const r of result.rows){
  if(!r.expected)continue;
  const color=r.kind!=='correct'?'#b42318':r.timing&&!r.timing.pass?'#a45a00':'#15803d';
  for(const i of r.expected.indices||[r.expected.index])map[i]=color;
 }
 return map;
}

// Flag only already-penalised extra notes that are very short and adjacent to
// sustained material. Never remove them or change the pitch score: they may
// be genuine played notes, not detector artifacts.
function possibleTransitionExtras(result){
 const observed=result.rows.filter(r=>r.actual);
 return observed.filter((r,i)=>{
  if(r.kind!=='extra'||!i||i===observed.length-1)return false;
  const a=observed[i-1].actual,b=r.actual,c=observed[i+1].actual;
  return b.frames<=4&&a.frames>=5&&c.frames>=5&&b.start-a.end<=120&&c.start-b.end<=120;
 });
}
function parseReferenceTextFile(text){
 const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/),meta={};let i=0;
 for(;i<lines.length;i++){
  if(!lines[i].trim())continue;
  const m=lines[i].match(/^(title|meter|quarter bpm):\s*(.+)$/i);
  if(!m)break;
  meta[m[1].toLowerCase()]=m[2].trim();
 }
 if(meta.meter&&!READING_METERS.includes(meta.meter))throw Error('Unsupported meter in reference file.');
 if(meta['quarter bpm']&&(!Number.isFinite(Number(meta['quarter bpm']))||Number(meta['quarter bpm'])<25||Number(meta['quarter bpm'])>240))throw Error('Invalid quarter BPM in reference file.');
 return {title:meta.title||null,meter:meta.meter||null,tempo:meta['quarter bpm']?Number(meta['quarter bpm']):null,reference:lines.slice(i).join('\n').trim()};
}
