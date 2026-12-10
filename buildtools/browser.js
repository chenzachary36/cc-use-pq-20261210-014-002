import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { application } from '../station/server.js';
import { instrument } from './profile.js';

const action=(page,name) => page.getByRole('button',{ name,exact:true });
const heading=(page,name) => page.getByRole('heading',{ name,exact:true });
async function ready(page,version) {
  await page.locator('[data-sequence="'+version+'"]').waitFor();
}
// The entry desk may have been frozen before a competing booking landed, so
// reload it and accept any version that is at or beyond the expected one.
async function settle(page,min,refresh='刷新岗位待办') {
  if (Number(await page.locator('main [data-sequence]').getAttribute('data-sequence')) >= min) return;
  await page.getByRole('button',{ name:refresh,exact:true }).click();
  await page.waitForFunction(floor =>
    Number(document.querySelector('main [data-sequence]')?.dataset.sequence) >= floor,min);
}

async function get(origin,path,headers) {
  const response=await fetch(origin+'/api/'+path,{ headers });
  assert.equal(response.status,200,path);
  return response.json();
}
// A competing mobile browser books through the same throttled connection.
async function bookElsewhere(page,body) {
  return page.evaluate(async fields => {
    const report=await (await fetch('/api/report')).json();
    const response=await fetch('/api/operate',{ method:'POST',
      headers:{ 'Content-Type':'application/json','X-Operation-Id':crypto.randomUUID() },
      body:JSON.stringify({ ...fields,minute:report.minute,sequence:report.sequence }) });
    return { status:response.status,data:await response.json() };
  },body);
}
// Read the current booking from inside the visitor page, which holds the
// session credential, so the acceptance script never handles the proof itself.
async function ticketView(page) {
  return page.evaluate(async () => {
    const ticket=JSON.parse(sessionStorage.getItem('trail-ticket'));
    const response=await fetch('/api/visitor?id='+ticket.id,
      { headers:{ 'X-Visit-Proof':ticket.proof } });
    return response.json();
  });
}

async function booking(client,origin) {
  await client.step('游客手机冷开',async page => {
    await page.goto(origin);
    await ready(page,0);
    await heading(page,'归途步道服务台').waitFor();
    await action(page,'选择青石观景道').waitFor();
  },true);
  await client.step('选时段按需打开告知',async page => {
    await action(page,'选择青石观景道').click();
    await action(page,'查阅完整安全告知').click();
    await heading(page,'青石观景道 · 安全告知').waitFor();
    await page.getByLabel('团队人数').fill('4');
    await page.getByLabel('最小年龄').fill('17');
    await page.getByLabel('团队简称').fill('晨行队');
    await page.getByLabel('已确认安全告知').check();
  });
  await client.step('原预约回执丢失后的重试',async page => {
    let key;
    await page.route('**/api/operate',async route => {
      key=route.request().headers()['x-operation-id'];
      const response=await route.fetch();
      assert.equal(response.status(),201);
      await route.abort('connectionreset');
    },{ times:1 });
    await action(page,'确认预约').click();
    await action(page,'重试原办理').waitFor();
    const next=page.waitForResponse(response => response.url().endsWith('/api/operate'));
    await action(page,'重试原办理').click();
    const response=await next;
    assert.equal(response.status(),200);
    assert.equal(response.request().headers()['x-operation-id'],key);
    await ready(page,1);
    await heading(page,'预约有效').waitFor();
    assert.match(await page.locator('main').innerText(),/当前场次 08:30 至 09:30 放行，11:00 前归还。/);
    assert.equal(await page.getByRole('button',{ name:'尝试改到较晚场次',exact:true }).count(),1);
  });
}
async function admit(entrance,origin) {
  await entrance.step('现场打开入场核验',async page => {
    await page.goto(origin+'/entry');
    await page.waitForFunction(() => document.querySelector('main [data-sequence]'));
    await settle(page,2);
    await action(page,'办理 T0001').click();
    await page.getByLabel('办理分钟').fill('510');
    await page.getByLabel('现场人数').fill('3');
    await page.getByLabel('现场说明').fill('现场核对');
    await action(page,'确认入场').click();
    await page.getByRole('alert').filter({ hasText:'现场人数与预约不一致' }).waitFor();
    await page.getByLabel('现场人数').fill('4');
    await action(page,'确认入场').click();
    await ready(page,4);
    await page.getByRole('table',{ name:'待入场团队' }).waitFor();
    const eligible=await page.getByRole('table',{ name:'待入场团队' }).locator('tbody tr td:first-child').allTextContents();
    assert.deepEqual(eligible,['T0002','T0003']);
    assert.equal(eligible.includes('T0001'),false);
  },true);
}
async function closure(ops,origin) {
  await ops.step('关闭后仍需核对在途',async page => {
    await page.goto(origin+'/control');
    await page.waitForFunction(() => document.querySelector('main [data-sequence]'));
    await settle(page,5,'刷新当班记录');
    await page.getByLabel('步道',{ exact:true }).selectOption('ridge');
    await page.getByLabel('调整依据').fill('合成天气提示');
    await page.getByLabel('操作分钟').fill('725');
    await action(page,'发布开放说明').click();
    await ready(page,7);
    await page.getByLabel('推进分钟').fill('880');
    await action(page,'推进现场时钟').click();
    await ready(page,8);
  },true);
  await ops.step('打开未归还和时间曲线',async page => {
    await action(page,'核对尚未归还团队').click();
    await page.getByRole('table',{ name:'尚未归还团队' }).getByText('10 分钟').waitFor();
    await action(page,'查看入离场变化').click();
    await action(page,'渲染在途曲线').click();
    await page.locator('canvas').waitFor();
  });
}
async function returned(exit,origin) {
  await exit.step('关闭步道仍可确认全员归还',async page => {
    await page.goto(origin+'/return');
    await ready(page,8);
    await action(page,'办理 T0001').click();
    await page.getByLabel('归还情形').selectOption('early');
    await page.getByLabel('现场说明').fill('全员按现场要求折返归还');
    await page.getByLabel('办理分钟').fill('885');
    await action(page,'确认归还').click();
    await ready(page,9);
  },true);
}
async function guest(rival,origin) {
  await rival.step('后场竞争手机打开预约',async page => {
    await page.goto(origin);
    await ready(page,1);
    await action(page,'选择青石观景道').waitFor();
  },true);
  await rival.step('同一低速连接占掉后场六个位置',async page => {
    const taken=await bookElsewhere(page,{ action:'reserve',route:'ridge',slot:'late',people:6,
      youngest:20,contact:'后场竞争团',confirmed:true,proof:'rival-visitor-proof' });
    assert.equal(taken.status,201);
    assert.equal(taken.data.id,'T0002');
    await page.reload();
    await ready(page,2);
  });
}
async function finishAudit(ops,origin) {
  let csv;
  await ops.step('旧版核对和实际归还归属',async page => {
    await action(page,'检查名额和现场计数').click();
    await page.getByLabel('核验步道').selectOption('ridge');
    await page.getByRole('table',{ name:'分段名额核对' }).waitFor();
    await action(page,'核对逐次入离场').click();
    await page.getByRole('table',{ name:'逐次入离场' }).getByText('T0001').waitFor();
    const start=page.waitForEvent('download');
    await page.getByRole('link',{ name:'下载本版 CSV' }).click();
    const download=await start;
    const pieces=[];
    for await (const portion of await download.createReadStream()) pieces.push(portion);
    csv=Buffer.concat(pieces).toString();
    assert.ok(csv.includes('"演练分钟","880"'));
    assert.ok(csv.includes('青石观景道'));
    await page.getByRole('button',{ name:'刷新当班记录',exact:true }).click();
    await ready(page,8);
    await page.getByRole('button',{ name:'翻阅当班原据',exact:true }).click();
    await page.getByLabel('页长',{ exact:true }).selectOption('12');
    await page.getByRole('table',{ name:'现场原据' }).getByText('归还',{ exact:true }).waitFor();
  });
  const frozen=await get(origin,'report?version=8');
  const current=await get(origin,'report');
  const check=await get(origin,'reconcile?route=ridge');
  assert.equal(frozen.totals.inside,4);
  assert.equal(frozen.totals.late,4);
  assert.equal(current.totals.inside,0);
  assert.equal(current.totals.returned,4);
  assert.equal(current.totals.early,4);
  assert.deepEqual(check.routes[0].entries.map(row => row.running),[4,0]);
  assert.equal(check.routes[0].returnedLate[0].delay,15);
  return { csv,current,frozen,check };
}
async function run(browser,mode) {
  const server=application(resolve('dist',mode));
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const viewAs=proof => get(base,'visitor?id=T0001',{ 'X-Visit-Proof':proof });
  let ticketProof;
  const clients=[];
  try {
    for (const mobile of [true,true,false,false,false]) clients.push(await instrument(browser,mobile));
    const [visitor,rival,entry,ops,exit]=clients;
    await booking(visitor,base);
    // 1. A competing mobile browser takes six of the eight later places over
    //    the same throttled connection before the held group asks for options.
    await guest(rival,base);
    // 2. The held group's default response only carries its current booking.
    const slim=await visitor.step('原预约只发当前场次，低速连接先量正文',async page => {
      const waiting=page.waitForResponse(row => row.url().includes('/api/visitor?id=T0001'));
      await action(page,'刷新预约状态').click();
      const response=await waiting;
      assert.equal(response.status(),200);
      const body=await response.text();
      assert.ok(Buffer.byteLength(body) <= 14*1024,'visitor body '+Buffer.byteLength(body));
      const data=JSON.parse(body);
      assert.equal(data.sequence,2);
      assert.equal(data.slot,'early');
      assert.equal(data.status,'预约有效');
      assert.equal(JSON.stringify(data).includes('remaining'),false);
      assert.match(await page.locator('main').innerText(),/当前场次 08:30 至 09:30 放行/);
      return { bytes:Buffer.byteLength(body),slot:data.slot,status:data.status };
    });
    const view=await visitor.step('主动展开改约才收到各场详细余位',async page => {
      const waiting=page.waitForResponse(row => row.url().includes('/api/change-options'));
      await action(page,'尝试改到较晚场次').click();
      await heading(page,'改约到较晚场次').waitFor();
      const response=await waiting;
      assert.equal(response.status(),200);
      const options=await response.json();
      assert.deepEqual(options.slots.map(row => [row.id,row.remaining,row.available]),[['late',2,false]]);
      await page.getByText('较晚场次当前没有能容纳整团 4 人的余位').waitFor();
      return { slots:options.slots,bodyBytes:Buffer.byteLength(JSON.stringify(options)) };
    });
    // 3. The competitor takes the last two places while those options stay open.
    await rival.step('竞争手机占掉最后两席',async page => {
      const taken=await bookElsewhere(page,{ action:'reserve',route:'ridge',slot:'late',people:2,
        youngest:20,contact:'后场补充团',confirmed:true,proof:'rival-visitor-proof-two' });
      assert.equal(taken.status,201);
      assert.equal(taken.data.id,'T0003');
      await page.reload();
      await ready(page,3);
    });
    const stale=await visitor.step('名额被抢走，改约被拒且原预约仍有效',async page => {
      await action(page,'刷新预约状态').click();
      await ready(page,3);
      assert.match(await page.locator('main').innerText(),/当前场次 08:30 至 09:30 放行/);
      const ticket=await page.evaluate(() => JSON.parse(sessionStorage.getItem('trail-ticket')));
      assert.equal(ticket.id,'T0001');
      ticketProof=ticket.proof;
      const refused=await bookElsewhere(page,{ action:'move',id:'T0001',proof:ticket.proof,
        slot:'late' });
      assert.equal(refused.status,409);
      assert.equal(refused.data.code,'capacity');
      const live=await ticketView(page);
      assert.equal(live.slot,'early');
      assert.equal(live.phase,'held');
      await action(page,'尝试改到较晚场次').click();
      await page.getByText('较晚场次当前没有能容纳整团 4 人的余位').waitFor();
      await heading(page,'预约有效').waitFor();
      await action(page,'收起改约选项').click();
      return { code:refused.data.code,slot:live.slot };
    });
    // 4. The entry desk opens T0001 before the move lands and keeps that page.
    const opened=await entry.step('入场台先打开旧时段页面',async page => {
      await page.goto(base+'/entry');
      await page.waitForFunction(() => document.querySelector('main [data-sequence]'));
      await settle(page,3);
      await action(page,'办理 T0001').click();
      await page.getByLabel('办理分钟').fill('510');
      await page.getByLabel('现场人数').fill('4');
      await page.getByLabel('现场说明').fill('旧时段页面');
      return page.locator('main [data-sequence]').getAttribute('data-sequence');
    },true);
    // 5. The losing competitor releases its two places, so the group re-checks
    //    the later slot before confirming the move.
    await rival.step('落败竞争团释放所占位置',async page => {
      const ticket=await page.evaluate(() => JSON.parse(sessionStorage.getItem('trail-ticket')));
      assert.equal(ticket, null);
      const released=await bookElsewhere(page,{ action:'cancel',id:'T0002',
        proof:'rival-visitor-proof' });
      assert.equal(released.status,201);
      await page.reload();
      await ready(page,4);
    });
    const moved=await visitor.step('目标重新核对后确认改约',async page => {
      await action(page,'刷新预约状态').click();
      await ready(page,4);
      const waiting=page.waitForResponse(row => row.url().includes('/api/change-options'));
      await action(page,'尝试改到较晚场次').click();
      await waiting;
      await heading(page,'改约到较晚场次').waitFor();
      await page.getByText('目标场余位 6 人').waitFor();
      const done=page.waitForResponse(row => row.url().includes('/api/operate'));
      await action(page,'确认改约').click();
      const receipt=await (await done).json();
      assert.equal(receipt.id,'T0001');
      await ready(page,5);
      await heading(page,'预约有效').waitFor();
      assert.match(await page.locator('main').innerText(),/当前场次 12:00 至 13:00 放行/);
      const live=await ticketView(page);
      assert.equal(live.id,'T0001');
      assert.equal(live.slot,'late');
      assert.equal(live.window.start,720);
      assert.equal(live.phase,'held');
      return { id:receipt.id,sequence:receipt.sequence,slot:live.slot };
    });
    const release=await entry.step('旧时段页面不能再据旧预约放行',async page => {
      assert.equal(await page.locator('main [data-sequence]').getAttribute('data-sequence'),opened);
      await action(page,'确认入场').click();
      await page.getByRole('alert').filter({ hasText:'现场状态已更新' }).waitFor();
      await action(page,'刷新岗位待办').click();
      await ready(page,5);
      await action(page,'办理 T0001').click();
      await page.getByLabel('办理分钟').fill('510');
      await page.getByLabel('现场人数').fill('4');
      await page.getByLabel('现场说明').fill('仍按旧时段');
      await action(page,'确认入场').click();
      await page.getByRole('alert').filter({ hasText:'不在可放行的预约时间' }).waitFor();
      const live=await viewAs(ticketProof);
      assert.equal(live.slot,'late');
      assert.equal(live.phase,'held');
      return { status:409,slot:live.slot,phase:live.phase };
    });
    const entered=await entry.step('新时段按原预约号入场',async page => {
      await page.getByLabel('办理分钟').fill('720');
      await action(page,'确认入场').click();
      await page.waitForResponse(row => row.url().includes('/api/operate'));
      await ready(page,6);
      const live=await viewAs(ticketProof);
      assert.equal(live.phase,'inside');
      assert.equal(live.slot,'late');
      return { id:'T0001',admitted:live.admitted };
    });
    await visitor.step('入场后原预约不再是有效预约',async page => {
      await action(page,'刷新预约状态').click();
      await ready(page,6);
      await heading(page,'在途').waitFor();
      assert.equal(await action(page,'尝试改到较晚场次').count(),0);
      assert.equal(await action(page,'取消预约').count(),0);
    });
    await closure(ops,base);
    await visitor.step('住户核对关闭告知',async page => {
      await action(page,'刷新预约状态').click();
      await ready(page,8);
      await page.getByText('步道暂缓开放。合成天气提示').waitFor();
      await heading(page,'在途').waitFor();
    });
    await returned(exit,base);
    await visitor.step('重新打开原凭证',async page => {
      await page.reload();
      await ready(page,9);
      await heading(page,'已归还').waitFor();
      assert.match(await page.locator('main').innerText(),/当前场次 12:00 至 13:00 放行/);
    },true);
    const result=await finishAudit(ops,base);
    const profiles=await Promise.all(clients.map(client => client.finish()));
    for (const profile of profiles) {
      assert.deepEqual(profile.faults,[]);
      assert.ok(profile.coverage.length);
      assert.ok(profile.phases.every(row => !row.overflow));
    }
    return { result,profiles,slim,view,stale,moved,release,entered };
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await new Promise(resolve => server.close(resolve));
  }
}
function validateSplit(manifest,data) {
  const first=data.profiles[0].phases[0];
  const requested=new Set(first.scripts.rows.map(row => row.path));
  const sources=manifest.scripts.filter(row => requested.has(row.url)).flatMap(row => row.sources);
  assert.ok(sources.includes('web/book.js'));
  assert.ok(!sources.some(path => /\/(gate|control|journal|chart|notice|reconcile|change)\.js$/.test(path)));
  assert.ok(data.profiles[0].phases[1].scripts.rows.some(row => row.path.includes('/notice-')));
  const changes=data.profiles[0].phases[4].scripts.rows;
  assert.ok(changes.some(row => row.path.includes('/change-')));
  const revisit=data.profiles[0].phases[2].scripts.rows;
  assert.equal(revisit.some(row => row.path.includes('/change-')),false);
  const trend=data.profiles[3].phases[1].scripts.rows;
  assert.ok(trend.some(row => row.path.includes('/chart-')));
  assert.ok(trend.some(row => row.path.includes('/pending-')));
}
const browser=await chromium.launch({ args:['--no-sandbox','--disable-dev-shm-usage'] });
try {
  const manifest=JSON.parse(await readFile('dist/split/manifest.json','utf8'));
  const split=await run(browser,'split');
  const single=await run(browser,'single');
  assert.deepEqual(split.result,single.result);
  assert.deepEqual(split.slim,single.slim);
  assert.deepEqual(split.view,single.view);
  validateSplit(manifest,split);
  const first=split.profiles[0].phases[0].scripts.bytes;
  const all=single.profiles[0].phases[0].scripts.bytes;
  assert.ok(first < all*.75);
  assert.ok(split.slim.bytes <= 14*1024);
  assert.deepEqual(split.view.slots.map(row => [row.id,row.remaining]),[['late',2]]);
  assert.deepEqual(split.stale,{ code:'capacity',slot:'early' });
  assert.equal(split.moved.id,'T0001');
  assert.deepEqual([split.release.slot,split.release.phase],['late','held']);
  assert.equal(split.entered.admitted,720);
  assert.equal(split.slim.bytes <= 14000,true);
  console.log(JSON.stringify({ chromium:browser.version(),coldScript:{ split:first,single:all },
    originalVisit:split.slim,changeOptions:split.view,
    contested:{ stale:split.stale,moved:split.moved,oldPage:split.release,entered:split.entered },
    split:split.profiles,single:single.profiles,result:split.result },null,2));
} finally { await browser.close(); }
