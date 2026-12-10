import { clock,el,form,label,pick,panel,status } from './elements.js';
import { params,read } from './channel.js';

function windowLabel(slot) {
  return clock(slot.start)+' 至 '+clock(slot.last)+' 放行 · '+slot.remaining+' 位可约';
}
function changeForm(options,identity,send) {
  const usable=options.slots.filter(row => row.available);
  if (!options.slots.length) {
    return panel(el('h3',{},'改约到较晚场次'),status('本步道没有更晚的场次可改，原预约仍然有效。',true));
  }
  if (!usable.length) {
    return panel(el('h3',{},'改约到较晚场次'),
      status('较晚场次当前没有能容纳整团 '+options.people+' 人的余位，原预约仍然有效。',true));
  }
  const current=pick('slot',usable.map(row => [row.id,windowLabel(row)]));
  const note=el('p',{ class:'info' },'');
  const detail=() => {
    const slot=usable.find(row => row.id === current.value);
    note.textContent='目标场余位 '+slot.remaining+' 人，'+clock(slot.start)+' 开始放行，最晚 '+clock(slot.last)+'。'
      +' 确认后仍使用原预约号，原场次随即失效。';
  };
  current.addEventListener('change',detail);
  detail();
  return panel(el('h3',{},'改约到较晚场次'),note,
    form([label('目标场次',current)],'确认改约',fields => {
      const chosen=usable.find(row => row.id === fields.slot);
      if (!chosen) return;
      return send({
        action:'move',id:options.id,proof:identity.proof,slot:chosen.id,
        minute:options.minute,sequence:options.sequence,
      });
    }),
    el('p',{ class:'muted' },'改约受理后，原场次的旧页面不能再用于放行。'));
}
// Loaded only when the visitor asks to see other slots, so per-slot balances
// stay out of the default ticket request. The opener button toggles the panel.
export async function showChange(opener,area,identity,send,signal) {
  if (!opener.dataset.open) {
    const options=await read('change-options?'+params({ id:identity.id }),
      { signal,headers:{ 'X-Visit-Proof':identity.proof } });
    if (signal.aborted) return;
    area.replaceChildren(changeForm(options,identity,send));
    opener.dataset.open='yes';
    opener.textContent='收起改约选项';
  } else {
    delete opener.dataset.open;
    area.replaceChildren();
    opener.textContent='尝试改到较晚场次';
  }
  opener.disabled=false;
}
