/* Exam and learning workflow for generated scores and local photo exercises. */
let readingPhase='idle',readingEpoch=0,readingCurrent=null,photoURLs=[],cueTimeout=null;
function isReadingExam(){return $('readingMode').value==='exam';}
function examCanRate(){return readingPhase==='perform'&&!readingCaptureBusy();}
function clearReadingTimer(){
 clearInterval(timer);timer=null;clearTimeout(cueTimeout);cueTimeout=null;
 $('readingTimer').hidden=true;$('timerBar').style.width='100%';
 $('timerBar').classList.remove('urgent');$('clock').textContent='';
 $('clock').classList.remove('urgent','ready');
}
function releaseScorePhotos(){
 for(const u of photoURLs)URL.revokeObjectURL(u);photoURLs=[];
 $('photoScore').replaceChildren();$('photoScore').hidden=true;$('photoZoomWrap').hidden=true;
}
function updateReadingSourceUI(){
 const photos=$('readingSource').value==='photo',busy=['loading','preparing','cue'].includes(readingPhase),r=photoById($('readingPhoto').value);
 $('readingPhotoWrap').hidden=!photos;
 $('meterWrap').hidden=photos;$('difficultyWrap').hidden=photos;
 $('readingPhoto').disabled=busy;$('readingSource').disabled=busy;
 $('meter').disabled=busy;$('difficulty').disabled=busy;
 $('readingReferenceAudio').hidden=photos;
 const available=!photos||!!r?.reference?.trim()||!r&&photoRecords.some(p=>p.reference?.trim());
 $('readingAuto').disabled=!available||busy;
 $('readingAutoHint').textContent=photos?(r?(r.reference?.trim()?'Checked note reference attached.':'Photo only — self-assessment available. Attach a checked note reference in My exercises for automatic scoring.'):(photoRecords.length?'Random score: automatic scoring only when the selected photo has a checked note reference.':'No saved photos. Add them under My exercises.')):'Automatic listening begins after the 30-second preparation and spoken cue.';
}
function resetReadingExam(){
 exitScoreView();
 readingEpoch++;clearReadingTimer();window.speechSynthesis?.cancel();
 resetReadingAssessment();releaseScorePhotos();$('readColorLegend').hidden=true;readingCurrent=null;
 readingPhase='idle';$('readingMusic').hidden=true;$('examCover').hidden=false;$('readingRatings').hidden=true;
 $('examStart').disabled=false;$('examCancel').hidden=true;
 $('score').replaceChildren();$('score').hidden=false;$('piece').textContent='';$('groupGuide').textContent='';
 $('readingStatus').textContent='Ready — music hidden.';resetRating('reading');updateReadingSourceUI();
}
function setReadingMode(){
 stopAudio();resetReadingExam();
 const exam=isReadingExam();$('examControls').hidden=!exam;$('learningControls').hidden=exam;
 if(!exam)newLearningExercise();
}
function leaveReading(){
 resetReadingExam();
 if(!isReadingExam()){$('examCover').hidden=true;$('readingStatus').textContent='Choose a new exercise to continue learning.';}
}
function readingSourceChanged(){
 if(isReadingExam())resetReadingExam();else newLearningExercise();
 updateReadingSourceUI();
}
function currentReadingMaterial(){
 if($('readingSource').value==='photo'){
  const id=$('readingPhoto').value,r=id?photoById(id):photoRecords.length?pick(photoRecords):null;
  if(!r)throw Error('Import a photo under My exercises first.');
  let reference=null;
  try{reference=photoReference(r);}catch(e){console.warn('Photo reference invalid',e);}
  return {kind:'photo',refId:r.id,title:r.title,record:r,expected:reference?.events||[],tempo:+r.tempo,barCount:reference?.bars.length||0,meter:reference?.barMeters?.filter((m,i,a)=>i===0||m!==a[i-1]).join(" → ")||r.meter};
 }
 // Existing generator and musical data are retained exactly.
 $('score').hidden=false;generate();
 const heading=$('piece').textContent,meter=heading.split(' · ')[1];
 return {kind:'generated',title:heading,expected:generatedReference(piece),tempo:pieceTempo,barCount:piece.length,bars:piece,key:pieceKey,meter};
}
async function displayReadingMaterial(material,epoch){
 if(material.kind==='generated'){releaseScorePhotos();$('score').hidden=false;return;}
 $('score').hidden=true;$('score').replaceChildren();releaseScorePhotos();
 $('piece').textContent=material.title;
 $('groupGuide').textContent=material.expected.length?'Photo score · note reference attached (verify against score) · '+material.meter+' · quarter-note BPM '+material.tempo:'Photo score · self-assessment only';
 const urls=[],imgs=[];
 try{
  for(const blob of material.record.pages){
   const url=URL.createObjectURL(blob);urls.push(url);const img=document.createElement('img');img.alt=material.title+' — page '+(imgs.length+1);img.className='score-photo';
   await new Promise((res,rej)=>{img.onload=res;img.onerror=()=>rej(Error('Could not load score photo.'));img.src=url;});
   if(epoch!==readingEpoch){urls.forEach(u=>URL.revokeObjectURL(u));return;}
   imgs.push(img);
  }
  if(epoch!==readingEpoch){urls.forEach(u=>URL.revokeObjectURL(u));return;}
  photoURLs=urls;$('photoScore').replaceChildren(...imgs);$('photoScore').hidden=false;$('photoZoomWrap').hidden=false;
 }catch(e){urls.forEach(u=>URL.revokeObjectURL(u));throw e;}
}
function showReadAssessment(material){
 $('readAssessment').hidden=!material.expected.length;
 $('readStartAssessment').hidden=!material.expected.length;
 $('readStartAssessment').disabled=readingCaptureBusy();
 $('readFinish').disabled=!readingCaptureListening();
 if(!material.expected.length)$('readAssessStatus').textContent='Photo-only exercise. Use self-assessment, or attach a checked note reference under My exercises.';
 else if(!readingCaptureBusy())$('readAssessStatus').textContent='Ready for automatic assessment. Diagnostic recording is optional.';
}
async function newLearningExercise(){
 if(isReadingExam())return;
 resetReadingExam();stopAudio();
 const epoch=readingEpoch;
 readingPhase='loading';$('examCover').hidden=true;$('learningNew').disabled=true;updateReadingSourceUI();
 try{
  const material=currentReadingMaterial();readingCurrent=material;
  await displayReadingMaterial(material,epoch);
  if(epoch!==readingEpoch)return;
  readingPhase='learning';$('readingMusic').hidden=false;$('readingRatings').hidden=false;
  $('readingStatus').textContent='Learning mode — prepare at your own pace.';
  showReadAssessment(material);
 }catch(e){if(epoch===readingEpoch){readingPhase='learning';$('readingStatus').textContent=e.message;}}
 finally{if(epoch===readingEpoch){$('learningNew').disabled=false;updateReadingSourceUI();}}
}
async function startReadingExam(){
 if(!isReadingExam()||['loading','preparing','cue'].includes(readingPhase))return;
 resetReadingExam();stopAudio();
 const epoch=readingEpoch;
 readingPhase='loading';
 $('examStart').disabled=true;$('examCancel').hidden=false;$('readingStatus').textContent='Preparing score…';updateReadingSourceUI();
 try{
  const material=currentReadingMaterial();readingCurrent=material;
  // Permission asked from the user's click while the score stays hidden.
  const wantAuto=$('readingAuto').checked&&material.expected.length;
  if(wantAuto)$('readingStatus').textContent='Allow microphone access; the score will remain hidden until preparation starts.';
  const arm=wantAuto?armReadingCapture(material):Promise.resolve(false);
  const display=displayReadingMaterial(material,epoch);
  const [armed]=await Promise.all([arm,display]);
  if(epoch!==readingEpoch)return;
  material.autoUnavailable=!!(wantAuto&&!armed);
  readingPhase='preparing';$('examCover').hidden=true;$('readingMusic').hidden=false;
  $('readingRatings').hidden=true;$('readAssessment').hidden=true;
  updateReadingSourceUI();prepCountdown(true);
 }catch(e){
  if(epoch!==readingEpoch)return;
  resetReadingExam();$('readingStatus').textContent='Unable to prepare: '+e.message;
 }
}
function prep(){if(!isReadingExam()&&readingCurrent&&readingPhase==='learning'&&!readingCaptureBusy())prepCountdown(false);}
function playCue(done,wait){
 if(!window.speechSynthesis){done();return;}
 try{
  const u=new SpeechSynthesisUtterance('Play now');u.lang='en-GB';
  if(wait){
   let completed=false;
   const finish=()=>{if(completed)return;completed=true;clearTimeout(cueTimeout);cueTimeout=null;done();};
   u.onend=finish;u.onerror=finish;
   cueTimeout=setTimeout(()=>{window.speechSynthesis.cancel();finish();},2500);
   speechSynthesis.speak(u);
  }else{speechSynthesis.speak(u);done();}
 }catch(e){done();}
}
function prepCountdown(exam){
 clearReadingTimer();window.speechSynthesis?.cancel();
 const epoch=readingEpoch;
 $('readingStatus').textContent='Preparation — you may practise the passage.';
 if(exam&&readingCapture?.phase==='armed')$('readingStatus').textContent+=' Automatic listening starts after the spoken cue.';
 $('readingTimer').hidden=false;
 const deadline=performance.now()+30000;
 function tick(){
  if(epoch!==readingEpoch)return;
  const remaining=Math.max(0,deadline-performance.now()),sec=Math.ceil(remaining/1000);
  $('clock').textContent=sec?'00:'+String(sec).padStart(2,'0'):'Play now';
  $('timerBar').style.width=(remaining/300)+'%';
  $('clock').classList.toggle('urgent',sec>0&&sec<=5);$('timerBar').classList.toggle('urgent',sec>0&&sec<=5);
  if(!sec){
   clearInterval(timer);timer=null;$('clock').classList.add('ready');
   const wait=exam&&readingCapture?.phase==='armed';
   if(wait){readingPhase='cue';$('clock').textContent='Get ready';$('readingStatus').textContent='Listen for the spoken cue. Begin when “Listening” appears.';}
   playCue(()=>{
    if(epoch!==readingEpoch)return;
    $('clock').textContent='Play now';
    if(exam){
     readingPhase='perform';$('examStart').disabled=false;updateReadingSourceUI();
     showReadAssessment(readingCurrent);
     const listening=startReadingCapture();
     $('readingRatings').hidden=listening;
     $('readingStatus').textContent=listening?'Play now — automatic assessment is listening.':readingCurrent.autoUnavailable?'Automatic microphone access was unavailable. Start assessment manually or self-assess.':'Play now — complete your performance, then self-assess.';
    }else $('readingStatus').textContent='Play now — complete your performance, then self-assess.';
   },wait);
  }
 }
 tick();timer=setInterval(tick,100);
}
initialisePhotoLibrary();
startApp();
