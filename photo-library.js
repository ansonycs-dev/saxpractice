/* Photo library lives on this browser/device in IndexedDB. No network upload. */
const PHOTO_DB='saxpractice-photo-library',PHOTO_STORE='exercises',MAX_IMAGE=12*1024*1024,MAX_RECORDS=100,MAX_LIBRARY_BYTES=120*1024*1024;
let photoDB=null,photoRecords=[],photoEditId=null,photoReady=false,previewURLs=[];
function photoStatus(t){$('photoStatus').textContent=t;}
function openPhotoDB(){
 return new Promise((resolve,reject)=>{
  if(!window.indexedDB){reject(Error('Local photo storage is unavailable.'));return;}
  const req=indexedDB.open(PHOTO_DB,1);
  req.onupgradeneeded=()=>req.result.createObjectStore(PHOTO_STORE,{keyPath:'id'});
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  req.onblocked=()=>reject(Error('Close other SaxPractice tabs, then try again.'));
 });
}
function photoTransaction(mode,work){
 return new Promise((resolve,reject)=>{
  if(!photoDB){reject(Error('Photo library is unavailable.'));return;}
  const tr=photoDB.transaction(PHOTO_STORE,mode);
  let result;
  tr.oncomplete=()=>resolve(typeof result==='function'?result():result);
  tr.onerror=()=>reject(tr.error||Error('Storage failure.'));
  tr.onabort=()=>reject(tr.error||Error('Storage transaction cancelled.'));
  try{result=work(tr.objectStore(PHOTO_STORE));}catch(e){tr.abort();reject(e);}
 });
}
async function refreshPhotos(){
 const records=await photoTransaction('readonly',s=>{const req=s.getAll();return ()=>req.result;});
 photoRecords=records.sort((a,b)=>a.title.localeCompare(b.title,undefined,{numeric:true}));
 renderPhotoLibrary();refreshReadingPhotoSelect();
}
function makePhotoId(){return globalThis.crypto?.randomUUID?.()||Date.now()+'-'+Math.random().toString(36).slice(2);}
function totalPhotoBytes(records=photoRecords){return records.reduce((sum,r)=>sum+r.pages.reduce((s,p)=>s+p.size,0),0);}
function photoById(id){return photoRecords.find(x=>x.id===id);}
function photoReference(record){return record?.reference?.trim()?parsePhotoReference(record.reference,record.meter,+record.tempo):null;}
function validImageType(blob){return ['image/jpeg','image/png','image/webp'].includes(blob.type);}
function imageLoaded(blob){
 return new Promise((resolve,reject)=>{
  if(!validImageType(blob)||blob.size>MAX_IMAGE||!blob.size){reject(Error('Use JPEG, PNG or WebP images up to 12 MB each.'));return;}
  const url=URL.createObjectURL(blob),img=new Image();
  const end=(err)=>{URL.revokeObjectURL(url);err?reject(err):resolve();};
  img.onload=()=>img.naturalWidth&&img.naturalHeight?end():end(Error('Empty image.'));
  img.onerror=()=>end(Error('Image could not be opened. Use a JPEG, PNG or WebP.'));
  img.src=url;
 });
}
async function importPhotos(input){
 const files=Array.from(input.files||[]);input.value='';
 if(!files.length)return;
 if(!photoReady){photoStatus('Photo storage not ready.');return;}
 if(photoRecords.length+files.length>MAX_RECORDS){photoStatus('The library holds up to '+MAX_RECORDS+' exercises.');return;}
 input.disabled=true;photoStatus('Checking '+files.length+' photo(s)…');
 let good=[],bad=[],remaining=MAX_LIBRARY_BYTES-totalPhotoBytes();
 for(const file of files){
  try{
   await imageLoaded(file);
   if(file.size>remaining)throw Error('Photo library storage budget exceeded.');
   remaining-=file.size;
   good.push({id:makePhotoId(),title:file.name.replace(/\.[^.]+$/,'').slice(0,100)||'Sight-reading exercise',pages:[file],reference:'',meter:'4/4',tempo:80,created:Date.now()});
  }catch(e){bad.push(file.name);}
 }
 try{
  await photoTransaction('readwrite',s=>{good.forEach(x=>s.put(x));});
  await refreshPhotos();photoStatus('Imported '+good.length+' exercise(s).'+(bad.length?' Could not read: '+bad.join(', ')+' (unsupported, too large or total photo limit reached).':'')+' Photos stay on this device.');
 }catch(e){photoStatus('Could not save photos; check browser storage. '+e.message);}
 finally{input.disabled=false;}
}
function refreshReadingPhotoSelect(){
 const el=$('readingPhoto'),value=el.value;
 el.replaceChildren();
 const random=document.createElement('option');random.value='';random.textContent='Random saved exercise';el.append(random);
 for(const r of photoRecords){const o=document.createElement('option');o.value=r.id;o.textContent=r.title;el.append(o);}
 if(photoById(value))el.value=value;
 updateReadingSourceUI();
}
function renderPhotoLibrary(){
 const root=$('photoList');root.replaceChildren();
 $('photoCount').textContent=photoRecords.length+' saved exercise'+(photoRecords.length===1?'':'s');
 if(!photoRecords.length){const p=document.createElement('p');p.textContent='Import your first score photo above. Each photo becomes one exercise; you can add more pages later.';root.append(p);return;}
 for(const r of photoRecords){
  const row=document.createElement('div');row.className='library-row';
  const info=document.createElement('div');const title=document.createElement('strong');title.textContent=r.title;info.append(title);
  const sub=document.createElement('small');sub.textContent=r.pages.length+' page'+(r.pages.length===1?'':'s')+' · '+(r.reference?.trim()?'Note reference attached':'Score-only practice')+' · '+logs.filter(l=>l.exerciseRef===r.id).length+' attempts';info.append(sub);
  const practice=document.createElement('button');practice.textContent='Practise';practice.onclick=()=>practisePhoto(r.id);
  const edit=document.createElement('button');edit.className='quiet';edit.textContent='Edit';edit.onclick=()=>editPhoto(r.id);
  row.append(info,practice,edit);root.append(row);
 }
}
function editPhoto(id){
 const r=photoById(id);if(!r)return;
 clearPhotoPreview();photoEditId=id;$('photoEditor').hidden=false;
 $('photoTitle').value=r.title;$('photoMeter').value=r.meter||'4/4';$('photoTempo').value=r.tempo||80;$('photoReference').value=r.reference||'';
 $('photoEditStatus').textContent=r.pages.length+' page(s).';$('photoEditor').scrollIntoView({block:'nearest'});
}
function clearPhotoPreview(){previewURLs.forEach(u=>URL.revokeObjectURL(u));previewURLs=[];$('photoPreview').replaceChildren();$('photoPreview').hidden=true;}
function togglePhotoPreview(){
 if(!$('photoPreview').hidden){clearPhotoPreview();return;}
 const r=photoById(photoEditId);if(!r)return;
 for(const [i,b] of r.pages.entries()){
  const u=URL.createObjectURL(b);previewURLs.push(u);const img=document.createElement('img');img.src=u;img.alt=r.title+' page '+(i+1);$('photoPreview').append(img);
 }
 $('photoPreview').hidden=false;
}
function closePhotoEditor(){clearPhotoPreview();photoEditId=null;$('photoEditor').hidden=true;}
async function savePhotoEditor(){
 const r=photoById(photoEditId);if(!r)return;
 try{
  const title=$('photoTitle').value.trim(),meter=$('photoMeter').value,tempo=Number($('photoTempo').value),reference=$('photoReference').value.trim();
  if(!title||title.length>100)throw Error('Enter a title (up to 100 characters).');
  if(!READING_METERS.includes(meter)||!Number.isFinite(tempo)||tempo<25||tempo>240)throw Error('Choose a valid meter and quarter-note BPM (25–240).');
  if(reference.length>200000)throw Error('Reference is too long.');
  const parsed=parsePhotoReference(reference,meter,tempo);
  await photoTransaction('readwrite',s=>s.put({...r,title,meter,tempo,reference}));
  await refreshPhotos();
  $('photoEditStatus').textContent=parsed?'Saved reference: '+parsed.events.length+' notes in '+parsed.bars.length+' bars. Check against the photo before marking.':'Saved score-only exercise.';
 }catch(e){$('photoEditStatus').textContent=e.message;}
}
async function addPhotoPages(input){
 const r=photoById(photoEditId),files=Array.from(input.files||[]);input.value='';
 if(!r||!files.length)return;
 try{
  if(r.pages.length+files.length>12)throw Error('Up to 12 pages per exercise.');
  for(const f of files)await imageLoaded(f);
  if(totalPhotoBytes()+files.reduce((s,f)=>s+f.size,0)>MAX_LIBRARY_BYTES)throw Error('Photo library limit is 120 MB.');
  await photoTransaction('readwrite',s=>s.put({...r,pages:[...r.pages,...files]}));await refreshPhotos();
  $('photoEditStatus').textContent='Added '+files.length+' page(s).';
 }catch(e){$('photoEditStatus').textContent=e.message;}
}
async function deletePhoto(){
 const r=photoById(photoEditId);if(!r||!confirm('Remove this score and its photos? Previous practice history will remain.'))return;
 try{await photoTransaction('readwrite',s=>s.delete(r.id));closePhotoEditor();await refreshPhotos();photoStatus('Exercise removed.');}catch(e){photoStatus(e.message);}
}
function loadReferenceText(input){
 const f=input.files?.[0];input.value='';if(!f)return;
 if(f.size>200000){$('photoEditStatus').textContent='Reference text is too large.';return;}
 // A text file uses exactly the same written-note syntax as the editor.
 f.text().then(t=>{const r=parseReferenceTextFile(t);$('photoReference').value=r.reference;if(r.title)$('photoTitle').value=r.title.slice(0,100);if(r.meter)$('photoMeter').value=r.meter;if(r.tempo)$('photoTempo').value=r.tempo;$('photoEditStatus').textContent='Reference loaded. Verify meter, tempo and written notes against the score, then Save changes.';}).catch(e=>{$('photoEditStatus').textContent=e.message;});
}
function blobToData(blob){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.readAsDataURL(blob);});}
function dataToBlob(data){
 const m=typeof data==='string'&&data.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
 if(!m||m[2].length>MAX_IMAGE*1.38)throw Error('Invalid or oversized photo in backup.');
 const raw=atob(m[2]),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));return new Blob([bytes],{type:m[1]});
}
async function exportPhotoLibrary(button){
 if(!photoRecords.length){photoStatus('Nothing to export yet.');return;}
 button.disabled=true;photoStatus('Preparing photo library backup…');
 try{
  const records=[];
  for(const r of photoRecords)records.push({...r,pages:await Promise.all(r.pages.map(blobToData))});
  const blob=new Blob([JSON.stringify({format:'saxpractice-photos-1',records})],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download='saxpractice-photo-library.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  photoStatus('Photo library backup prepared.');
 }catch(e){photoStatus('Backup could not be created: '+e.message);}finally{button.disabled=false;}
}
async function importPhotoBackup(input){
 const f=input.files?.[0];input.value='';if(!f)return;
 if(!photoReady)return;
 if(f.size>200*1024*1024){photoStatus('Backup too large (maximum 200 MB).');return;}
 if(!confirm('Restore this photo library backup? It will merge with your existing library; matching exercise IDs will be replaced.'))return;
 input.disabled=true;photoStatus('Validating photo library backup…');
 try{
  const data=JSON.parse(await f.text());
  if(data.format!=='saxpractice-photos-1'||!Array.isArray(data.records)||data.records.length>MAX_RECORDS)throw Error('This is not a SaxPractice photo library backup.');
  const ids=new Set(),out=[];
  for(const r of data.records){
   if(typeof r.id!=='string'||!r.id||r.id.length>128||ids.has(r.id)||typeof r.title!=='string'||!r.title.trim()||r.title.length>100||!Array.isArray(r.pages)||!r.pages.length||r.pages.length>12||typeof r.reference!=='string'||r.reference.length>200000||!READING_METERS.includes(r.meter)||!Number.isFinite(+r.tempo)||+r.tempo<25||+r.tempo>240)throw Error('Invalid exercise in backup.');
   ids.add(r.id);if(r.reference.trim())parsePhotoReference(r.reference,r.meter,+r.tempo);
   const pages=r.pages.map(dataToBlob);for(const page of pages)await imageLoaded(page);
   out.push({id:r.id,title:r.title,pages,reference:r.reference,meter:r.meter,tempo:+r.tempo,created:Number(r.created)||Date.now()});
  }
  if(totalPhotoBytes([...photoRecords.filter(r=>!ids.has(r.id)),...out])>MAX_LIBRARY_BYTES)throw Error('Merged library would exceed 120 MB.');
  if(new Set([...photoRecords.map(r=>r.id),...ids]).size>MAX_RECORDS)throw Error('Merged library would exceed '+MAX_RECORDS+' exercises.');
  await photoTransaction('readwrite',s=>out.forEach(r=>s.put(r)));await refreshPhotos();photoStatus('Restored '+out.length+' photo exercises.');
 }catch(e){photoStatus('Restore failed; original library unchanged. '+e.message);}finally{input.disabled=false;}
}
function practisePhoto(id){
 if(!photoById(id))return;
 $('readingSource').value='photo';refreshReadingPhotoSelect();$('readingPhoto').value=id;tab('reading');readingSourceChanged();
 $('reading').scrollIntoView({block:'start'});
}
async function initialisePhotoLibrary(){
 try{photoDB=await openPhotoDB();photoReady=true;await refreshPhotos();photoStatus('Ready. Photos are saved locally on this device.');}
 catch(e){photoStatus('Photo library unavailable: '+e.message);}
}
