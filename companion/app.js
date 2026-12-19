const $ = s => document.querySelector(s);
const token = location.hash.slice(1) || sessionStorage.getItem('token');
sessionStorage.setItem('token',token);
history.replaceState(null,'','/');
const request = async (path, body={}) => {
  const res = await fetch(path,{method:'POST',headers:{'X-Pipdo':token,'content-type':'application/json'},body:JSON.stringify(body)});
  const data = await res.json();
  if(!res.ok) throw Error(data.error || 'Reopen Pipdo from the terminal.');
  return data;
};
const model = $('#model'), preview = $('#preview'), answer = $('article');
async function refresh(){
  model.replaceChildren();
  $('#models').textContent='Looking for local models…';
  try{
    const {models} = await request('/models');
    for(const name of models) model.add(new Option(name,name));
    $('#models').textContent = models.length ? 'Choose a vision model that understands images.' : 'Install a local vision model in Ollama, then refresh.';
  }catch(e){ $('#models').textContent=e.message; }
}
$('#refresh').onclick=refresh;
refresh();
let picture='', generation=0;
$('#file').onchange=async e=>{
  const id=++generation;
  picture='';preview.hidden=answer.hidden=true;
  const file=e.target.files[0]; if(!file)return;
  try{
    if(file.size>20000000)throw Error();
    const bmp=await createImageBitmap(file);
    if(generation!==id){bmp.close();return;}
    const ratio=Math.min(1,1600/Math.max(bmp.width,bmp.height));
    const canvas=document.createElement('canvas');
    canvas.width=bmp.width*ratio;canvas.height=bmp.height*ratio;
    canvas.getContext('2d').drawImage(bmp,0,0,canvas.width,canvas.height);
    bmp.close();
    preview.src=canvas.toDataURL('image/jpeg',0.91);
    picture=preview.src.split(',')[1];
    preview.hidden=false;
  }catch{answer.hidden=false;answer.textContent='Choose a PNG or JPEG under 20 MB.';}
};
$('form').onsubmit=async e=>{
  e.preventDefault();
  answer.hidden=false;
  if(!model.value || !picture){answer.textContent='Select a model and wait for the screenshot preview.';return;}
  const id=generation;
  for(const b of $('form').elements)b.disabled=true;
  answer.textContent='Reading the screenshot…';
  try{
    const result=await request('/ask',{image:picture,question:$('#question').value,model:model.value,guide:e.submitter===$('#guide')});
    if(id===generation)answer.textContent=result.answer || 'The model returned no text. Try a different model.';
  }catch(err){answer.textContent=err.message;}
  finally{for(const b of $('form').elements)b.disabled=false;}
};
