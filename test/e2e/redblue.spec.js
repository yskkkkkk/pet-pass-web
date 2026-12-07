/**
 * 빨강 / 파랑 — 휴대폰만으로 진행(기본)과 PC 화면 진행
 * 완료 기준: 과반 경계(1표 차 성공/실패)에서 점수가 맞고, 1표 차 실패 연출(멈칫 → 붕괴 → 범인 공개)이 나온다.
 */
const { test, expect } = require('@playwright/test');
const Show = require('../../public/game/redblue/show.js');
const { newHost, newPhone, joinMany, waitForLobbyCount, delayResponses, expectNoErrors } = require('./helpers');

/** 방장 휴대폰으로 방 만들기 → { boss, code } */
async function createPhoneRoom(browser, nickname) {
  const boss = await newPhone(browser);
  boss.on('dialog', (d) => d.accept());
  await boss.goto('/game/redblue', { waitUntil: 'commit' });
  await boss.waitForSelector('body[data-ready]'); // 스크립트가 붙기 전에 누르면 폼이 그냥 제출된다
  await boss.fill('#create-nick', nickname);
  await boss.click('#btn-create');
  await boss.waitForURL(/\/game\/redblue\/play\?room=\d{4}$/, { waitUntil: 'commit' });
  await boss.waitForSelector('#btn-start');
  return { boss, code: new URL(boss.url()).searchParams.get('room') };
}

function playerApi(phone, code) {
  return phone.evaluate(async (c) => {
    const t = localStorage.getItem('minority-game:player:' + c);
    return (await fetch('/api/game?action=state&code=' + c + '&playerToken=' + t)).json();
  }, code);
}

async function pick(phone, color) {
  await phone.click(`[data-pick=${color}]`);
  await expect(phone.locator(`.pick.on[data-pick=${color}] .pick-hint`)).toHaveText('골랐어요 ✓');
}

async function setRounds(boss, n) {
  const out = boss.locator('.setting[data-key=rounds] output');
  while (Number(await out.textContent()) > n) {
    const before = await out.textContent();
    await boss.click('.setting[data-key=rounds] [data-step="-1"]');
    await expect(out).not.toHaveText(before);
  }
}

test('휴대폰만: 방장이 진행하며 참가, 1표 차 붕괴와 범인 공개, 끝까지 → 한 판 더', async ({ browser }) => {
  const { boss, code } = await createPhoneRoom(browser, '방장');
  const guests = await joinMany(browser, code, ['가', '나'], 'redblue');
  const all = [boss, ...guests];
  await expect(boss.locator('#lobby-count')).toHaveText('3명');
  await expect(guests[0].locator('[data-act]')).toHaveCount(0);
  await setRounds(boss, 5);
  await boss.click('#btn-start');

  // 3명 → 과반 2. 1라운드 1표 차 붕괴, 2라운드 턱걸이 성공, 그 뒤 전원 파랑·전원 빨강·다시 1표 차 붕괴
  const plan = [['blue', 'red', 'red'], ['blue', 'blue', 'red'], ['blue', 'blue', 'blue'], ['red', 'red', 'red'], ['red', 'blue', 'red']];
  for (let r = 0; r < plan.length; r++) {
    await expect(boss.locator('.gauge .cell')).toHaveCount(3);
    await expect(boss.locator('.gauge-line')).toContainText('과반 2');
    for (let i = 0; i < all.length; i++) await pick(all[i], plan[r][i]);
    await expect(guests[0].locator('[data-act="reveal"]')).toHaveCount(0);
    await expect(guests[1].locator('[data-slot="progress"]')).toContainText('3 / 3');
    // 고르는 중에는 남의 색이 화면에 없다
    await expect(guests[1].locator('.cell.blue')).toHaveCount(0);
    await boss.click('[data-act="reveal"]');

    await expect(guests[1].locator('.countdown')).toBeVisible();
    const times = await Promise.all(all.map(async (p) => {
      await expect(p.locator('.my-result .stamp')).toBeVisible({ timeout: 20_000 });
      return p.evaluate(() => Date.now());
    }));
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(2500);

    const s = await playerApi(boss, code);
    expect(s.result.picks.map((x) => x.choice)).toEqual(plan[r]);
    for (const phone of all) {
      const me = (await playerApi(phone, code)).me;
      await expect(phone.locator('.my-result .stamp')).toHaveText(Show.myVerdict(s.result, me.id).text);
    }
    await expect(boss.locator('.gauge .cell.blue')).toHaveCount(s.result.blueCount);
    await expect(boss.locator('.gauge > .stamp')).toHaveText(Show.gaugeStamp(s.result).text);
    if (r === 0) {
      // 1표 차 붕괴: 범인(빨강) 둘이 한 명씩 공개된다
      await expect(guests[0].locator('.culprits .rb-group-title')).toHaveText('범인은 이 안에 있다');
      await expect(guests[0].locator('.culprits .rb-name:not(.pending)')).toHaveCount(2, { timeout: 10_000 });
      await expect(guests[0].locator('.my-result .stamp')).toHaveText('범인');
      await expect(guests[0].locator('.headline')).toContainText(/1표 차|딱 한 표/);
    }
    if (r < plan.length - 1) {
      await expect(guests[0].locator('[data-act="next"]')).toHaveCount(0);
      await expect(boss.locator('[data-act="next"]')).toBeVisible({ timeout: 20_000 });
      await boss.click('[data-act="next"]');
      await expect(guests[0].locator('[data-pick=red]')).toBeVisible();
    }
  }

  // 점수: 방장 0+3+3+1+1=8, 가 1+3+3+1+0=8, 나 1+1+3+1+1=7
  const final = await playerApi(boss, code);
  expect(final.ranking.map((r) => [r.nickname, r.score, r.rank])).toEqual([['방장', 8, 1], ['가', 8, 1], ['나', 7, 3]]);
  for (const phone of all) {
    await expect(phone.locator('[data-act="final"]')).toBeVisible({ timeout: 20_000 });
    await phone.click('[data-act="final"]');
    await expect(phone.locator('.final-ranking .sb-row')).toHaveCount(3);
    await expect(phone.locator('.rb-h.success')).toHaveCount(2);
    await expect(phone.locator('.rb-h.fail')).toHaveCount(3);
  }
  await expect(guests[1].locator('.my-result .stamp')).toHaveText('3위');
  // 1라운드(가·나)와 5라운드(방장·나) 모두 1표 차 붕괴 → 나가 범인 2번으로 통수왕
  await expect(boss.locator('.award[data-award="betray"] .award-winners')).toContainText('나');
  await expect(boss.locator('.award[data-award="betray"] .award-desc')).toContainText('2번');
  await expect(guests[0].locator('[data-act="restart"]')).toHaveCount(0);
  await boss.click('[data-act="restart"]');
  await expect(boss.locator('#lobby-count')).toHaveText('3명');
  await expect(guests[1].locator('text=참가했습니다')).toBeVisible();
  expectNoErrors(...all);
});

test('휴대폰만: 연출 도중에 화면을 연 휴대폰은 카운트다운 없이 지난 장면부터 이어서', async ({ browser }) => {
  const { boss, code } = await createPhoneRoom(browser, '방장');
  const guests = await joinMany(browser, code, ['가', '나'], 'redblue');
  await expect(boss.locator('#lobby-count')).toHaveText('3명');
  await boss.click('#btn-start');
  await pick(boss, 'blue');
  await pick(guests[0], 'red');
  await pick(guests[1], 'red');
  await boss.click('[data-act="reveal"]');
  await expect(boss.locator('.gauge .cell.blue')).toHaveCount(1, { timeout: 10_000 });
  await guests[0].reload({ waitUntil: 'commit' });
  await expect(guests[0].locator('.gauge')).toBeVisible();
  await expect(guests[0].locator('.countdown')).toHaveCount(0);
  await expect(guests[0].locator('.my-result .stamp')).toHaveText('범인', { timeout: 15_000 });
  await expect(guests[0].locator('.gauge .cell.blue')).toHaveCount(1);
});

test('휴대폰: 응답이 늦어도 마지막으로 누른 색이 저장된다', async ({ browser }) => {
  const { boss, code } = await createPhoneRoom(browser, '방장');
  const [guest] = await joinMany(browser, code, ['가', '나'], 'redblue');
  await expect(boss.locator('#lobby-count')).toHaveText('3명');
  await boss.click('#btn-start');
  await delayResponses(guest, '**/api/game', (req) => (req.method() === 'POST' ? 900 : 0));
  await expect(guest.locator('[data-pick=red]')).toBeVisible();
  await guest.click('[data-pick=red]');
  await guest.click('[data-pick=blue]');
  await guest.click('[data-pick=red]');
  await guest.click('[data-pick=blue]');
  await expect(guest.locator('.pick.on[data-pick=blue] .pick-hint')).toHaveText('골랐어요 ✓', { timeout: 10_000 });
  expect((await playerApi(guest, code)).me.choice).toBe('blue');
});

test('PC 화면: 10명 개표판과 과반선, 1표 차 붕괴 연출, 휴대폰은 판정 순간에 결과', async ({ browser }) => {
  const host = await newHost(browser);
  await host.goto('/game/redblue', { waitUntil: 'commit' });
  await host.waitForSelector('body[data-ready]');
  await host.click('#btn-create-pc');
  await host.waitForURL(/\/game\/redblue\/host\?room=\d{4}$/, { waitUntil: 'commit' });
  await host.waitForSelector('#btn-start');
  const code = new URL(host.url()).searchParams.get('room');

  // 화면으로 들어온 2명 + API로 들어온 8명
  const phones = await joinMany(browser, code, ['가', '나'], 'redblue');
  const others = await host.evaluate(async (c) => {
    const tokens = [];
    for (let i = 0; i < 8; i++) {
      const r = await fetch('/api/game', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'join', code: c, nickname: '사람' + i }) });
      tokens.push((await r.json()).playerToken);
    }
    return tokens;
  }, code);
  await waitForLobbyCount(host, 10);
  await host.click('#btn-start');
  await expect(host.locator('.gauge .cell')).toHaveCount(10);
  await expect(host.locator('.gauge-line')).toContainText('과반 6');
  await expect(phones[0].locator('.eyebrow')).toContainText('과반 6명');

  // 파랑 5명(가 + 4명), 빨강 4명(나 + 3명), 안 냄 1명 → 1표 차 붕괴
  await pick(phones[0], 'blue');
  await pick(phones[1], 'red');
  await host.evaluate(async ({ c, tokens }) => {
    const send = (t, choice) => fetch('/api/game', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'pick', code: c, playerToken: t, choice }) });
    for (let i = 0; i < 4; i++) await send(tokens[i], 'blue');
    for (let i = 4; i < 7; i++) await send(tokens[i], 'red');
  }, { c: code, tokens: others });
  await expect(host.locator('[data-slot="progress"]')).toContainText('9 / 10');
  await expect(host.locator('.voter.in')).toHaveCount(9);
  await host.click('[data-act="reveal"]');

  await expect(host.locator('.gauge-suspense')).toHaveText('한 표만 더', { timeout: 15_000 });
  await expect(host.locator('.gauge .cell.blue')).toHaveCount(5);
  await expect(host.locator('.cell.waiting')).toHaveCount(1);
  await expect(phones[0].locator('.verdict-word.watch')).toBeVisible();
  await expect(host.locator('.gauge > .stamp')).toHaveText('1표 차 붕괴', { timeout: 10_000 });
  await expect(phones[0].locator('.verdict-stamp .stamp')).toHaveText('0점', { timeout: 5000 });
  await expect(phones[1].locator('.verdict-stamp .stamp')).toHaveText('범인');
  await expect(host.locator('.culprits .rb-name:not(.pending)')).toHaveCount(4, { timeout: 10_000 });
  await expect(host.locator('.rb-group-idle .rb-name')).toHaveCount(1);
  await expect(host.locator('.headline')).toContainText(/1표 차|딱 한 표/);
  await expect(host.locator('[data-act="next"]')).toBeVisible({ timeout: 10_000 });
  const h = await host.evaluate(async (c) => {
    const t = localStorage.getItem('minority-game:host:' + c);
    return (await fetch('/api/game?action=state&code=' + c + '&hostToken=' + t)).json();
  }, code);
  expect([h.result.blueCount, h.result.need, h.result.short]).toEqual([5, 6, 1]);
  expect(h.ranking[0].score).toBe(1);
  expectNoErrors(host, ...phones);
});
