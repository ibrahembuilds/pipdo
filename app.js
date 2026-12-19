const $ = s => document.querySelector(s);
const examples = [
  ['Open Notepad and make a packing list for Lisbon.', 'Drafted the list in Notepad.', ''],
  ['Show me where to save my packing list.', 'Highlighted the File menu. You choose what to click.', 'Choose File, then Save as. You can also press Ctrl + Shift + S.'],
  ['What am I missing for Lisbon in July?', 'Answered without changing the note.', 'Add sunscreen, sunglasses and a reusable water bottle for sunny walks.']
];
const initial = $('#typed').textContent;
const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;
let mode = 0, run = 0;
const pause = ms => new Promise(resolve => setTimeout(resolve,instant ? 0 : ms));
async function play(index){
  const id = ++run;
  mode=index;
  document.querySelectorAll('[data-mode]').forEach(button=>button.setAttribute('aria-pressed',String(Number(button.dataset.mode)===index)));
  const [prompt,result,answer] = examples[index];
  $('#prompt').textContent=prompt;
  $('#answer').hidden=true;
  $('#file').classList.remove('ring');
  $('#typed').textContent=index?initial:'';
  $('#play span').textContent='Replay demo';
  $('#result').textContent=index?'Reading the note…':'Opening Notepad…';
  $('.demo').scrollIntoView({block:'center'});
  await pause(550);
  if(run!==id)return;
  if(index===0 && !instant){
    $('#result').textContent='Typing the list…';
    for(const letter of initial){
      if(run!==id)return;
      $('#typed').textContent+=letter;
      await pause(28);
    }
  }else{
    $('#typed').textContent=initial;
    $('#file').classList.toggle('ring',index===1);
    $('#answer').textContent=answer;
    $('#answer').hidden=!answer;
  }
  if(run===id)$('#result').textContent=result;
}
document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>play(Number(b.dataset.mode)));
$('#start').onclick=$('#play').onclick=()=>play(mode);
