import { routes,slotOf } from './catalog.js';
import { integer,lookup,verify } from './guards.js';

export function minutes(slot,at) {
  return {
    reservable:at <= slot.last,
    admission:at >= slot.start && at <= slot.last,
    ended:at > slot.end,
  };
}
export function currentHold(group,at) {
  const slot=slotOf(group.route,group.slot);
  return group.phase === 'held' && at <= slot.last;
}
export function occupied(group,at) {
  return group.phase === 'inside' || currentHold(group,at);
}
export function isClosed(state,route) {
  lookup(routes,route,'步道');
  return state.closures[route]?.closed ?? false;
}
export function headcount(state,route,slot,at=state.minute,except=null) {
  const all=Object.values(state.groups).filter(group => group.id !== except);
  const relevant=all.filter(group => group.route === route);
  const held=relevant.filter(group => group.slot === slot && currentHold(group,at));
  const inside=relevant.filter(group => group.phase === 'inside');
  const waiting=held.reduce((sum,g) => sum+g.people,0);
  const onTrail=inside.reduce((sum,g) => sum+g.people,0);
  return { waiting,onTrail,remaining:Math.max(0,routes[route].limit-waiting-onTrail) };
}
export function choices(state) {
  return Object.entries(routes).map(([id,route]) => {
    const closed=isClosed(state,id);
    return {
      id,title:route.title,age:route.age,limit:route.limit,briefing:route.briefing,closed,
      notice:state.closures[id]?.reason ?? null,
      slots:route.slots.map(slot => ({
        ...slot,...headcount(state,id,slot.id),available:!closed && minutes(slot,state.minute).reservable,
      })),
    };
  });
}
// The visitor asks to see change options: only then are per-slot balances sent.
export function moveOptions(state,group) {
  const route=routes[group.route];
  const closed=isClosed(state,group.route);
  verify(!closed,'closure','步道暂缓开放，暂不能改约',409);
  verify(nextStatus(group,state.minute) === 'held','phase','原预约已不能改约',409);
  const from=slotOf(group.route,group.slot);
  const slots=route.slots
    .filter(slot => slot.start > from.start)
    .map(slot => {
      const timing=minutes(slot,state.minute);
      const now=headcount(state,group.route,slot.id,state.minute,group.id);
      return {
        id:slot.id,start:slot.start,last:slot.last,end:slot.end,
        remaining:now.remaining,
        available:!closed && timing.reservable && now.remaining >= group.people,
      };
    });
  return {
    sequence:state.sequence,minute:state.minute,
    id:group.id,route:group.route,title:route.title,people:group.people,
    from:{ id:from.id,start:from.start,last:from.last,end:from.end },
    slots,
  };
}
export function checkReserve(state,raw) {
  const route=lookup(routes,raw.route,'步道');
  const slot=slotOf(raw.route,raw.slot);
  verify(slot,'slot','请选择有效预约时段',404);
  const people=integer(raw.people,1,6,'团队人数');
  integer(raw.youngest,0,120,'最低年龄');
  verify(raw.youngest >= route.age,'age','成员不满足本演练步道年龄要求');
  verify(raw.confirmed === true,'briefing','请确认开放和安全告知');
  verify(!isClosed(state,raw.route),'closure','步道暂缓预约',409);
  verify(minutes(slot,raw.minute).reservable,'late','预约时段已过',409);
  const now=headcount(state,raw.route,raw.slot,raw.minute);
  verify(people <= now.remaining,'capacity','当前剩余名额不足',409,now);
}
export function checkEntry(state,group,at) {
  const slot=slotOf(group.route,group.slot);
  verify(minutes(slot,at).admission,'window','不在可放行的预约时间',409);
  verify(!isClosed(state,group.route),'closure','当前步道关闭，暂缓进入',409);
  const { onTrail }=headcount(state,group.route,group.slot,at);
  verify(onTrail+group.people <= routes[group.route].limit,'capacity','仍有在途人员，请等归还后办理',409);
}
export function nextStatus(group,at) {
  if (group.phase === 'held' && !currentHold(group,at)) return 'expired';
  return group.phase;
}
// A group holding a valid ticket may move to another slot of the same route.
// The original slot stays untouched until the move is confirmed in one transaction.
export function checkMove(state,group,raw) {
  const from=slotOf(group.route,group.slot);
  const slot=slotOf(group.route,raw.slot);
  verify(slot && slot.start > from.start,'slot','请选择本步道较晚的场次',422);
  verify(nextStatus(group,raw.minute) === 'held','phase','原预约已不能改约',409);
  verify(!isClosed(state,group.route),'closure','步道暂缓开放，暂不能改约',409);
  verify(minutes(slot,raw.minute).reservable,'late','目标时段已不能预约',409);
  const now=headcount(state,group.route,raw.slot,raw.minute,group.id);
  verify(group.people <= now.remaining,'capacity','目标时段剩余名额不足',409,now);
}
