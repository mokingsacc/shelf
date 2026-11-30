// End-to-end run of the v3 "done" test (done-test.md) in Chromium, with the iPhone shell and the internet faked.
// Usage: node dev/test/e2e.mjs
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { installFakes as fakeNet, CAP, EXT, CHANNELS } from './fakenet.mjs';
import { onRequest as syncServer } from '../../sync-server/functions/api/sync.js';
import { FakeD1 } from '../../sync-server/test/fake-d1.mjs';

// The sync store: every context gets a route for its address, answered by the real server code over one SQLite
// stand-in for D1, so two contexts are two devices on one store. hits counts every request (none may come while
// sync was never started); down: every request fails as if offline.
const SYNC_URL = 'https://shelf-sync.pages.dev/api/sync';
const syncNet = { db: new FakeD1(), hits: 0, down: false };
async function syncRoute(route, ctx) {
  syncNet.hits++; ctx.syncHits = (ctx.syncHits || 0) + 1;
  if (syncNet.down) return route.abort();
  const rq = route.request(), method = rq.method();
  const request = new Request(rq.url(), { method, body: method === 'POST' ? rq.postDataBuffer() : undefined, headers: { 'content-type': rq.headers()['content-type'] || 'text/plain' } });
  const res = await syncServer({ request, env: { DB: syncNet.db } });
  const headers = {}; res.headers.forEach((v, k) => { headers[k] = v; });
  await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
}
async function installFakes(ctx, opts) {
  await fakeNet(ctx, opts);
  await ctx.route('https://shelf-sync.pages.dev/**', (r) => syncRoute(r, ctx));
}

const root = new URL('../../', import.meta.url).pathname;
const server = http.createServer((req, res) => {
  const f = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(d); });
}).listen(8765);
const URL0 = 'http://localhost:8765/';
const SHOTS = process.env.SHOTS || (await import('os')).tmpdir();

let failures = 0;
const ok = (cond, msg) => { console.log((cond ? '  PASS ' : '  FAIL ') + msg); if (!cond) failures++; };
const errors = [];
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function appPage({ prefs = {}, clip = '', fakes = {}, ctxOpts = {}, shell = {} } = {}) {
  const ctx = await browser.newContext({ ...phone, ...ctxOpts });
  await installFakes(ctx, fakes);
  // Shelf orders Home by the time of day; tests run at mid-afternoon unless they say otherwise
  await ctx.addInitScript('window.__hour = ' + (shell.hour ?? 14.13) + ';');
  await ctx.addInitScript(CAP(prefs, clip, shell));
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(m.text()); });
  await p.goto(URL0);
  return { ctx, p };
}
const settle = (p) => p.waitForFunction(() => window.__shelf && !window.__shelf.busy, null, { timeout: 10000 }).then(() => p.waitForTimeout(150)).catch(() => {});
const shelf = (p, fn, a) => p.evaluate(fn, a);
// Put a pasted video into a section (by its author's name), so it counts there
const intoSec = (pg, id, author) => pg.evaluate(([i, a]) => { window.__shelf.videos[i].author = a; window.__shelf.renderHome(); }, [id, author]);
// Open the Medicine band on Today (its first row is the course's next episode)
const openMed = async (pg) => { if (!(await pg.locator('.row[data-act="ep-play"]').count())) { await pg.locator('[data-act="toggle-band"][data-id="med"]').click(); await pg.waitForTimeout(150); } };

console.log('\n== 1 Open');
let { ctx, p } = await appPage({ fakes: { fresh: true } });
await settle(p);
const names = await p.locator('#bands .band .hd h2').allTextContents();
ok(names.join(',') === 'Entertainment,Medicine,Sleep,Pasted', '1 order: Entertainment, Medicine, Sleep, Pasted last: ' + names.join(', '));
ok(await p.locator('#bands .addcat').count() === 1, '1 an Add category line under Pasted');
ok(await shelf(p, () => window.__shelf.lib.sources().length) === 9, '1 all nine of Mo\'s channels and podcasts found on first run');
await p.waitForFunction(() => document.querySelector('#statusDot').classList.contains('good'), null, { timeout: 6000 }).catch(() => {});
ok(await p.locator('#statusDot.good').count() === 1 && (await p.locator('#statusText').textContent()) === 'All good', '1 corner says All good');
ok(await p.locator('.band .nw').count() === 0, '1 nothing marked new on the very first run');
const ytHomeHref = await p.evaluate(() => { const a = document.querySelector('#ytHome'); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); return a.href; });
ok(await p.locator('#ytHome').isVisible() && /^youtube:\/\/www\.youtube\.com\/$/.test(ytHomeHref), '1 Today has a YouTube button that opens the YouTube app: ' + ytHomeHref);
const calls = await shelf(p, () => window.__httpCalls);
ok(calls.some((c) => /youtube\.com\/@/.test(c.url) && /SOCS=/.test(c.headers.Cookie) && /Macintosh/.test(c.headers['User-Agent'])), '1 channel pages are read natively, with the consent cookie and a desktop identity (the phone page is shaped differently)');

console.log('\n== 2 New uploads');
await shelf(p, () => window.__shelf.refreshAll(true)); await settle(p);
ok(await p.locator('.band ul').count() === 0 && await p.locator('.band .tg[aria-expanded="false"]').count() === 3 && await p.locator('.band.c0 .urlb').count() === 1, '2 Pasted has a + URL button; Home starts with every section folded');
ok(!/days to Step 2 CK|unfinished/.test(await p.locator('#home').textContent()), '2 Home has no exam countdown or tallies');
await p.locator('.band.c1 .tg').click(); await p.waitForTimeout(100);
ok(await p.locator('.band.c1 .nw').count() === 3 - await p.locator('.band.c1 .row[data-act="ep-play"]').count() && await shelf(p, () => !!window.__shelf.prefs.open.med), '2 tapping Medicine unfolds it (remembered): 3 rows, the course row first when a course is on the go, the rest NEW uploads');
ok((await p.locator('.band.c1 .tm').textContent()).includes('3 new'), '2 Medicine header says 3 new');
await p.locator('.band.c1 .hd .tm').click();
ok(await p.locator('#page .top h1').textContent() === 'Medicine' && !(await p.locator('#page .chrow').first().isVisible()), '2 the count opens Medicine, channels folded under the videos');
await p.locator('#page details.fold summary', { hasText: 'Channels' }).click();
ok(await p.locator('#page .chrow').count() === 3, '2 Medicine page lists its 3 channels');
await p.locator('#page .chrow', { hasText: 'Dirty Medicine' }).click();
ok(await p.locator('#page .item').count() === 3 && await p.locator('#page .item .nw').count() === 1, '2 channel shows its latest videos with the new one marked (' + await p.locator('#page .item').count() + ' items, ' + await p.locator('#page .item .nw').count() + ' new)');
ok(!(await p.content()).toLowerCase().includes('recommended'), '2 no recommendations anywhere');
await p.locator('[data-act="back"]').click(); await p.waitForTimeout(150);
await p.locator('[data-act="back"]').click(); await p.waitForTimeout(150);
ok(await p.locator('.band.c1 .nw').count() === 2, '2 opening the channel clears its new mark');
const savedPrefs = await shelf(p, () => window.__prefs);
ok(!!savedPrefs['shelf.v2.library'], '2 channel list saved on the phone');

console.log('\n== 3 A link in Search');
await p.locator('#searchBtn').click();
await p.fill('#sq', 'https://youtu.be/dQw4w9WgXcQ?si=xyz'); await p.press('#sq', 'Enter'); await p.waitForTimeout(500);
ok(await p.locator('#vsheet.open').count() === 1 && await shelf(p, () => window.__shelf.current) === 'dQw4w9WgXcQ', '3 a YouTube link typed or pasted into Search plays');
ok(await shelf(p, () => window.__fake.getPlayerState()) === 1, '3 it is playing');

console.log('\n== 4 Resume');
await p.evaluate(() => window.__fake.advance(60));
await p.waitForTimeout(5400);
const t = await shelf(p, () => window.__shelf.videos.dQw4w9WgXcQ.t);
ok(t > 55 && t < 80, '4 spot saved around 1:00 (got ' + t.toFixed(1) + ')');
await p.waitForTimeout(400);
const prefs4 = await shelf(p, () => window.__prefs);
await ctx.close();
({ ctx, p } = await appPage({ prefs: prefs4 })); // web storage gone, phone storage kept: like a fresh launch
await p.waitForTimeout(1200);
if (!(await p.locator('.band.c0 .row').count())) { await p.locator('.band.c0 [data-act="toggle-band"]').click(); await p.waitForTimeout(150); }
ok(await p.locator('.band.c0 .row').first().isVisible(), '4 the unfinished pasted video waits in the Pasted band');
await p.locator('.band.c0 .row').first().click(); await p.waitForTimeout(400);
const start = await shelf(p, () => window.__lastStart);
ok(Math.abs(start - (t - 3)) < 2, '4 one tap carries on from the saved spot (start ' + start + ')');

console.log('\n== 5 Sleep timer (video)');
ok(!(await p.locator('#vSeg').isVisible()) && (await p.locator('#vStops').textContent()) === 'Off', '5 sleep timer starts folded, saying Off');
await p.locator('#vTmBtn').click();
await p.locator('#vSeg [data-m="15"]').click();
ok(/14:5\d|15:00/.test(await p.locator('#vStops').textContent()) && (await p.locator('#vStops').textContent()).includes('stops'), '5 countdown shows: ' + await p.locator('#vStops').textContent());
await p.evaluate(() => { window.__shelf.vTimer.endsAt = Date.now() + 1200; });
await p.waitForTimeout(2600);
ok(await shelf(p, () => window.__fake.getPlayerState()) === 2, '5 video pauses when the timer hits zero');
ok((await p.locator('#vStops').textContent()).includes('Paused by the sleep timer'), '5 says it was the sleep timer');
const b15 = p.locator('#vSeg [data-m="15"]').first(); const bb = await b15.boundingBox();
await p.mouse.move(bb.x + 10, bb.y + 10); await p.mouse.down(); await p.waitForTimeout(800); await p.mouse.up(); await p.waitForTimeout(100);
ok(await shelf(p, () => window.__shelf.vTimer && window.__shelf.vTimer.minutes) === 1 && /[01]:\d\d/.test(await p.locator('#vStops').textContent()), '5 press and hold sets a 1-minute test timer');
await p.locator('#vSeg [data-m="30"]').click(); await p.locator('#vSeg [data-m="30"]').click();
ok(await p.locator('#vSeg').isVisible(), '5 the numbers stay open after turning the timer off');
ok((await p.locator('#vStops').textContent()).startsWith('Off'), '5 tapping the chosen number again turns the timer off');
// guards from v1: video swap and pre-roll ads must not overwrite a spot
await p.evaluate(() => { window.__lag = true; });
await p.locator('[data-act="close-video"]').click();
await shelf(p, () => window.__shelf.handleText('https://youtu.be/swapswapswa')); await p.waitForTimeout(100);
await shelf(p, () => window.__shelf.capture(true));
ok((await shelf(p, () => window.__shelf.videos.swapswapswa.t)) < 5, 'swap: the new video keeps its own spot');
await p.waitForTimeout(600); await p.evaluate(() => { window.__lag = false; window.__ad = true; });
await p.locator('[data-act="close-video"]').click();
await shelf(p, () => window.__shelf.handleText('https://youtu.be/dQw4w9WgXcQ'));
await shelf(p, () => window.__shelf.capture(true));
const adV = await shelf(p, () => ({ ...window.__shelf.videos.dQw4w9WgXcQ }));
ok(!adV.done && adV.t > 50 && adV.dur === 600, 'ad: spot kept (t ' + adV.t.toFixed(0) + ', dur ' + adV.dur + ')');
await p.waitForTimeout(600); await p.evaluate(() => { window.__ad = false; });
await p.locator('[data-act="close-video"]').click();
await ctx.close();

console.log('\n== 6 Sleep audio and lock screen');
({ ctx, p } = await appPage({ fakes: { fresh: false, feedDown: ['@MehlmanMedical'] } }));
await settle(p);
await p.locator('.band.c3 .tg').click();
ok(await p.locator('.band.c3 ul').count() === 0 && await p.locator('.band.c3 .chl button').count() === 4 && /latest/.test(await p.locator('.band.c3 .chl').textContent()), '6 nothing new: the open Sleep band lists its channels, each with its latest');
await p.locator('.band.c1 .tg').click(); await p.waitForTimeout(100);
await p.locator('.band.c1 .chl button', { hasText: 'Mehlman Medical' }).click(); await p.waitForTimeout(200);
const chTitles = await p.locator('#page .item .t').allTextContents();
ok(await p.locator('#page .top h1').textContent() === 'Mehlman Medical' && /Renal/.test(chTitles[0]), '6 tapping a channel in the band opens it, newest video first: ' + chTitles.slice(0, 2).join(' | '));
ok(await p.locator('#page .err').count() === 0 && (await shelf(p, () => window.__httpCalls.some((c) => /\/channel\/UC\w+\/videos$/.test(c.url)))), "6 Mehlman's feed is broken (500) but the channel still loads from its Videos tab, no \"Couldn't update\"");
await p.locator('#todayBtn').click(); await p.waitForTimeout(150);
await p.locator('.band.c3 .hd .tm').click();
await p.locator('#page .item', { hasText: 'Rome' }).click(); await p.waitForTimeout(1200);
ok(await p.locator('#nsheet.open').count() === 1, '6 night player opens');
ok(await p.evaluate(() => !document.querySelector('#audio').paused), '6 episode is playing');
ok(await p.evaluate(() => navigator.mediaSession && navigator.mediaSession.metadata && navigator.mediaSession.metadata.title) === 'Rome: The Fall of the Western Empire', '6 lock screen shows the episode title');
await p.locator('#nSeg [data-m="15"]').click();
ok(/1[45]:\d\d/.test(await p.locator('#nCd').textContent()), '6 "lights out in" countdown shows');
// YouTube ↗ in the podcast player: the episode's own video at this spot when Shelf knows it, else YouTube's search for it
ok(await p.locator('#nYt').isVisible() && /locked too/.test(await p.locator('#nKeep').textContent()), '6 the podcast player has a YouTube button, and still says it plays locked');
await p.waitForFunction(() => { const g = window.__shelf.engine.state().episode.guid, c = window.__shelf.podYt[g]; return c && !c.busy; }, null, { timeout: 5000 }).catch(() => {});
const nyt = async () => p.evaluate(() => { const a = document.querySelector('#nYt'); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); return a.href; });
let pyt = await nyt();
ok(/^youtube:\/\/www\.youtube\.com\/results\?search_query=Fall%20of%20Civilizations%20Podcast%20Rome/.test(pyt) && await p.evaluate(() => document.querySelector('#audio').paused) && await shelf(p, () => localStorage.getItem('shelf.handoff')) === 'null',
  '6 no video found for the episode: YouTube ↗ opens YouTube\'s search for it and pauses the podcast: ' + pyt.slice(0, 90));
await p.locator('#nPlay').click(); await p.waitForTimeout(300);
await shelf(p, () => { const st = window.__shelf.engine.state(); window.__shelf.engine.seek(20); window.__shelf.podYt[st.episode.guid] = { id: 'abcdefghijk', at: Date.now() }; window.__shelf.engine.setRate(1.5); window.__shelf.engine.setTimer(15); });
pyt = await nyt();
const phand = await shelf(p, () => JSON.parse(localStorage.getItem('shelf.handoff')));
ok(/^youtube:\/\/www\.youtube\.com\/watch\?v=abcdefghijk&t=(19|20|21)s$/.test(pyt) && phand && phand.id === 'abcdefghijk' && phand.ep && Math.abs(phand.t - 20) < 2 && phand.rate === 1 && await shelf(p, () => !window.__shelf.engine.state().timer), '6 with its video known, YouTube ↗ opens it at the spot playing now, remembers the hand-over (at 1×, YouTube\'s own speed) and stops the sleep timer: ' + pyt);
await shelf(p, () => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState; });
await shelf(p, () => { const h = JSON.parse(localStorage.getItem('shelf.handoff')); h.at -= 40e3; localStorage.setItem('shelf.handoff', JSON.stringify(h)); window.__shelf.catchUp(); });
await p.waitForTimeout(300);
const pback = await shelf(p, () => { const st = window.__shelf.engine.state(); return { rec: window.__shelf.audio[st.episode.guid].t, el: document.querySelector('#audio').currentTime, toast: document.querySelector('#toast').textContent }; });
ok(Math.abs(pback.rec - (phand.t + 40)) < 3 && Math.abs(pback.el - pback.rec) < 5 && /Moved your place/.test(pback.toast), '6 back from YouTube, the podcast moves on by the time away (' + Math.round(phand.t) + ' → ' + Math.round(pback.rec) + ')');
await p.locator('#toast button', { hasText: 'Undo' }).click(); await p.waitForTimeout(200);
ok(Math.abs(await shelf(p, () => window.__shelf.audio[window.__shelf.engine.state().episode.guid].t) - phand.t) < 3, '6 Undo puts the podcast back where it was');
await p.locator('#nPlay').click(); await p.waitForTimeout(300);
await shelf(p, () => window.__shelf.engine.setRate(1)); await p.locator('#nSeg [data-m="15"]').click();
await p.locator('[data-act="close-night"]').click();
await p.locator('[data-act="back"]').click(); await p.waitForTimeout(150);
ok(await p.locator('#mini').isVisible() && /to sleep/.test(await p.locator('#miniSub').textContent()), '6 keeps playing with a mini bar after closing: ' + await p.locator('#miniSub').textContent());
await p.locator('#todayBtn').click(); await p.waitForTimeout(150);
ok(await p.locator('#pk1').isVisible() && /Rome/.test(await p.locator('#pk1T').textContent()) && (await p.locator('#pk1K').textContent()).startsWith('Sleep'), '6 the podcast in the bar is also the Sleep row (it is what you were playing last there): ' + await p.locator('#pk1T').textContent());
await p.evaluate(() => { window.__shelf.engine.state().timer.endsAt = Date.now() + 1500; });
await p.waitForTimeout(3000);
ok(await p.evaluate(() => document.querySelector('#audio').paused), '6 stops when the timer runs out');
const ep = await shelf(p, () => Object.values(window.__shelf.audio)[0]);
ok(ep && ep.t > 1 && ep.source, '6 episode spot saved (' + (ep && ep.t.toFixed(1)) + 's)');
ok(await p.evaluate(() => document.querySelector('#audio').volume) === 1, '6 volume back to normal for next time');

console.log('\n== 7 Search and add');
await p.locator('#searchBtn').click();
await p.fill('#sq', 'renal'); await p.press('#sq', 'Enter'); await p.waitForTimeout(500);
ok(await p.locator('#page .item').count() >= 1 && (await p.locator('#page .item').first().textContent()).includes('Renal'), '7 search shows results');
await p.locator('#page .item').first().click(); await p.waitForTimeout(400);
ok(await p.locator('#vsheet.open').count() === 1 && await shelf(p, () => window.__fake.getPlayerState()) === 1, '7 a result plays');
await p.locator('[data-act="close-video"]').click();
await p.locator('[data-act="back"]').click(); await p.waitForTimeout(150);
await p.locator('#todayBtn').click(); await p.waitForTimeout(150);
await p.locator('#bands .addcat').click(); await p.waitForTimeout(100);
ok(/New category/.test(await p.locator('#secH').textContent()), '7 + Add category on Home opens New category');
await p.fill('#secName', 'Revision'); await p.locator('#secForm [type="submit"]').click(); await p.waitForTimeout(150);
await p.locator('#todayBtn').click(); await p.waitForTimeout(150);
ok((await p.locator('#bands .band .hd h2').allTextContents()).join(',') === 'Entertainment,Medicine,Sleep,Revision,Pasted', '7 the new category sits after Sleep, Pasted stays last: ' + (await p.locator('#bands .band .hd h2').allTextContents()).join(','));
await p.locator('.band', { hasText: 'Revision' }).locator('.tg').click();
await p.locator('.band', { hasText: 'Revision' }).locator('[data-act="add-channel"]').click();
await p.fill('#addInput', 'https://www.youtube.com/@MehlmanMedical'); await p.locator('#addGo').click();
await p.waitForTimeout(600);
ok(/Added Mehlman Medical to Revision/.test(await p.locator('#addMsg').textContent()), '7 add channel by pasting its link: ' + await p.locator('#addMsg').textContent());
await p.waitForTimeout(800);
await p.locator('.band', { hasText: 'Revision' }).locator('.hd .tm').click();
await p.locator('[data-act="add-channel"]').first().click();
await p.fill('#addInput', 'https://www.youtube.com/@NoSuchChannel'); await p.locator('#addGo').click(); await p.waitForTimeout(500);
ok(/Not found/.test(await p.locator('#addMsg').textContent()), '7 a bad channel is explained: ' + await p.locator('#addMsg').textContent());
await p.keyboard.press('Escape');
await p.locator('[data-act="back"]').click(); await p.waitForTimeout(150);

console.log('\n== 8 Self-check');
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
const txt = await p.locator('#checkList').textContent();
ok(await p.locator('#checkList li.ok').count() >= 6 && txt.includes('Running inside the Shelf app'), '8 green ticks in the app');
ok(!(await p.locator('#toneBtn').isVisible()) && !(await p.locator('#sendBtn').isVisible()), '8 extras are folded under More');
await p.locator('#checkMore summary').click();
ok(await p.locator('#toneBtn').isVisible(), '8 lock-screen sound test is offered in the app');
ok(txt.includes('Signed in to YouTube') && (await p.locator('#ytBtn').textContent()) === 'Sign out of YouTube', '8 says it is signed in to YouTube, with a way out');
ok(!(await p.locator('#retryBtn').isVisible()), '8 no Try again when phone storage is fine');
await p.locator('#checkAllSum').click(); await p.waitForTimeout(100);
const lockRow = p.locator('#checkList li', { hasText: 'Play locked' }).locator('[data-act="lock-setup"]');
ok(await lockRow.isVisible(), '8 the Play locked row has an Auto-lock button to tap');
await lockRow.click(); await p.waitForTimeout(200);
ok(await p.locator('#lockDlg[open]').count() === 1, '8 tapping it opens the auto-lock setup');
await p.locator('#lockDlg [data-act="dismiss"]').click(); await p.waitForTimeout(150);
await p.screenshot({ path: SHOTS + '/e2e-check.png' });
await p.keyboard.press('Escape');
ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'phone: no sideways scroll');
await ctx.close();

console.log('\n== Player for keyboards and VoiceOver');
({ ctx, p } = await appPage());
await settle(p);
await p.focus('#statusBtn');
await shelf(p, () => window.__shelf.handleText('https://youtu.be/dQw4w9WgXcQ')); await p.waitForTimeout(600);
ok(await p.evaluate(() => ['#home', 'nav.tabs'].every((q) => document.querySelector(q).inert) && !document.querySelector('#vsheet').inert), 'a11y: the page behind the player is inert');
let escaped = 0;
for (let i = 0; i < 14; i++) { await p.keyboard.press('Tab'); if (await p.evaluate(() => { const a = document.activeElement; return a && a !== document.body && !document.querySelector('#vsheet').contains(a); })) escaped++; }
ok(escaped === 0, 'a11y: Tab stays inside the player (' + escaped + ' escapes)');
await p.evaluate(() => window.__fake.advance(100)); await p.waitForTimeout(1300);
await p.focus('#vScrub'); await p.keyboard.press('Space'); await p.waitForTimeout(200);
let pos = await shelf(p, () => window.__fake.getCurrentTime());
ok(pos > 90, 'a11y: Space on the position line doesn\'t jump to the start (' + Math.round(pos) + ')');
await p.keyboard.press('ArrowRight'); await p.waitForTimeout(200);
const pos2 = await shelf(p, () => window.__fake.getCurrentTime());
ok(pos2 - pos > 12 && pos2 - pos < 18, 'a11y: arrow keys step through the video like its +15 button (+' + Math.round(pos2 - pos) + ' s)');
ok(Number(await p.getAttribute('#vScrub', 'aria-valuenow')) > 90 && /of/.test(await p.getAttribute('#vScrub', 'aria-valuetext')), 'a11y: the position line reads as a slider with its time');
const yt = await p.evaluate(() => { const a = document.querySelector('#ytLink'); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); return a.href; });
const at = +(yt.match(/[?&]t=(\d+)s/) || [])[1];
ok(at > 100 && /^youtube:\/\/www\.youtube\.com\/watch\?v=/.test(yt), 'Play locked ↗ opens the YouTube app (youtube://) at the spot playing now (t=' + at + ')');
const hand = await shelf(p, () => JSON.parse(localStorage.getItem('shelf.handoff')));
ok(hand && Math.abs(hand.t - at) < 2 && await shelf(p, () => window.__fake.getPlayerState()) !== 1, 'Play locked ↗ pauses Shelf and remembers where it handed over');
await shelf(p, () => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState; });
ok(await shelf(p, () => JSON.parse(localStorage.getItem('shelf.handoff')).armed === true), 'the hand-off counts once Shelf actually goes to YouTube');
await shelf(p, () => { const h = JSON.parse(localStorage.getItem('shelf.handoff')); h.at -= 180e3; localStorage.setItem('shelf.handoff', JSON.stringify(h)); window.__shelf.catchUp(); });
await p.waitForTimeout(200);
const back = await shelf(p, () => { const v = window.__shelf.videos[window.__shelf.current]; return { t: v.t, toast: document.querySelector('#toast').textContent, fake: window.__fake.getCurrentTime() }; });
ok(Math.abs(back.t - (hand.t + 180 * hand.rate)) < 3 && /Moved your place to .* for the time you were in YouTube/.test(back.toast) && Math.abs(back.fake - back.t) < 3, 'back from YouTube 3 min later: place and player move on 3 min (' + Math.round(hand.t) + ' -> ' + Math.round(back.t) + ' s)');
await p.locator('#toast button', { hasText: 'Undo' }).click(); await p.waitForTimeout(150);
const undoOk = Math.abs(await shelf(p, () => window.__shelf.videos[window.__shelf.current].t) - hand.t) < 2 && await shelf(p, () => localStorage.getItem('shelf.handoff')) === 'null';
// Away longer than the video: stops just before the end, not marked watched
await p.evaluate((h) => { localStorage.setItem('shelf.handoff', JSON.stringify(Object.assign({}, h, { at: Date.now() - 3 * 3600e3, armed: true }))); window.__shelf.catchUp(); }, hand);
const end = await shelf(p, () => window.__shelf.videos[window.__shelf.current]);
ok(end.dur > 0 && end.t === end.dur - 30 && !end.done, 'away longer than the video: place stops 30 s before the end, not ticked (' + Math.round(end.t) + ' of ' + Math.round(end.dur) + ')');
await p.locator('#toast button', { hasText: 'Undo' }).click(); await p.waitForTimeout(150);
ok(undoOk, 'Undo puts the place back; the hand-off is used once');
await shelf(p, () => window.__shelf.catchUp());
// A tap that never left Shelf (cancelled), or a night away, doesn't move anything
await p.evaluate((h) => { localStorage.setItem('shelf.handoff', JSON.stringify(Object.assign({}, h, { at: Date.now() - 600e3 }))); window.__shelf.catchUp(); }, hand);
await p.evaluate((h) => { localStorage.setItem('shelf.handoff', JSON.stringify(Object.assign({}, h, { at: Date.now() - 10 * 3600e3, armed: true }))); window.__shelf.catchUp(); }, hand);
ok(Math.abs(await shelf(p, () => window.__shelf.videos[window.__shelf.current].t) - hand.t) < 2, 'a second return, a cancelled tap, or a night away does nothing');
// Auto-lock: set up once from the dialog; Play locked then runs the "Shelf Play Locked" Shortcut with the YouTube link
await shelf(p, () => { const b = document.createElement('button'); b.setAttribute('data-act', 'lock-setup'); document.body.appendChild(b); b.click(); b.remove(); }); // (the real button is checked in section 8)
await p.waitForTimeout(200);
ok(await p.locator('#lockDlg[open]').count() === 1 && /Lock Screen/.test(await p.locator('#lockDlg').textContent()), 'auto-lock: the setup sheet explains the 3-step Shortcut');
await p.locator('#lockToggle').click(); await p.waitForTimeout(150);
ok(await shelf(p, () => window.__shelf.prefs.autoLock === true) && /Auto-lock is on/.test(await p.locator('#lockToggle').textContent()), 'auto-lock: turned on and remembered');
await p.keyboard.press('Escape'); await p.waitForTimeout(200);
const sc = await p.evaluate(() => { const a = document.querySelector('#ytLink'); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); return a.href; });
ok(/^shortcuts:\/\/run-shortcut\?name=Shelf%20Play%20Locked&input=text&text=youtube%3A%2F%2Fwww\.youtube\.com%2Fwatch%3Fv%3D/.test(sc), 'auto-lock: Play locked runs the Shortcut with the YouTube app link');
ok(await p.locator('#ytOpen').isVisible(), 'auto-lock on: a YouTube button sits beside Play locked');
const yo = await p.evaluate(() => { const a = document.querySelector('#ytOpen'); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); return a.href; });
ok(/^shortcuts:\/\/run-shortcut\?name=Shelf%20Play%20Locked&input=text&text=youtube%3A%2F%2Fwww\.youtube\.com%2Fwatch%3Fv%3D.*%26shelf%3Dnolock$/.test(yo) && await shelf(p, () => !!JSON.parse(localStorage.getItem('shelf.handoff'))), 'YouTube ↗ goes through the Shortcut marked "nolock" (no lock, and the YouTube guard lets it through), and still counts the time away: ' + yo);
const yh2 = await p.evaluate(() => { const a = document.querySelector('#ytHome'); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); return a.href; });
ok(/^shortcuts:\/\/run-shortcut\?name=Shelf%20Play%20Locked&input=text&text=youtube%3A%2F%2Fwww\.youtube\.com%2F%3Fshelf%3Dnolock$/.test(yh2), 'auto-lock on: Today\'s YouTube button goes through the Shortcut marked "nolock", so the YouTube guard lets it through: ' + yh2);
const bar = await p.evaluate(() => [...document.querySelectorAll('.sh-top')].every((top) => { const r = top.getBoundingClientRect(); return [...top.querySelectorAll('.x, .lnk:not([hidden])')].every((e) => { const b = e.getBoundingClientRect(); return b.left >= r.left - 1 && b.right <= r.right + 1 && b.height < 60; }); }));
ok(bar, 'the top bar fits on a phone with both buttons');
await shelf(p, () => { window.__shelf.prefs.autoLock = false; localStorage.setItem('shelf.handoff', 'null'); });
// Locking while it plays in Shelf (no hand-off): back in Shelf, a hint with a Play locked button
await shelf(p, () => window.__fake.playVideo()); await p.waitForTimeout(300);
await shelf(p, () => { const vis = (v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState; }; vis('hidden'); vis('visible'); });
await p.waitForTimeout(150);
ok(/stops videos inside other apps when the phone locks/.test(await p.locator('#toast').textContent()) && await p.locator('#toast button', { hasText: 'Play locked' }).count() === 1 && await shelf(p, () => window.__fake.getPlayerState()) !== 1, 'locked while playing in Shelf: paused, and the hint offers Play locked');
await p.keyboard.press('Escape'); await p.waitForTimeout(400);
ok(await p.evaluate(() => !document.querySelector('#home').inert && document.activeElement && document.activeElement.id === 'statusBtn'), 'a11y: closing hands focus back to what opened it');
await ctx.close();

console.log('\n== YouTube sign-in (Premium without ads)');
({ ctx, p } = await appPage({ shell: { ytSignedIn: false } }));
await settle(p);
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok(/Not signed in to YouTube, so videos play with ads/.test(await p.locator('#checkList').textContent()) && await p.locator('#statusDot.bad').count() === 1, 'YT signed out is explained and the corner needs a look');
ok(await p.locator('#ytBtn').isVisible() && (await p.locator('#ytBtn').textContent()) === 'Sign in to YouTube', 'YT offers Sign in to YouTube');
ok(/One thing to fix/.test(await p.locator('#checkVerdict').textContent()) && await p.locator('#checkProblems .prob:not(.wait)').count() === 1 && /1 problem/.test(await p.locator('#statusText').textContent()), 'verdict: one thing to fix, shown on its own with its button');
const reloaded = p.waitForEvent('load', { timeout: 5000 }).then(() => true, () => false);
await p.locator('#ytBtn').click();
ok(await reloaded, 'YT after the sheet closes signed in, the page reloads so the player sees the account');
await settle(p);
await p.waitForFunction(() => document.querySelector('#statusDot').classList.contains('good'), null, { timeout: 6000 }).catch(() => {});
ok(await shelf(p, () => window.__ytCalls.length) === 0 && await p.locator('#statusDot.good').count() === 1, 'YT fresh page is all good');
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok(/Signed in to YouTube.*Allow Cross-Website Tracking/.test(await p.locator('#checkList').textContent()), 'YT signed in, and says what else Premium needs');
ok(/All good/.test(await p.locator('#checkVerdict').textContent()) && await p.locator('#checkProblems .prob:not(.wait)').count() === 0, 'verdict: All good, nothing listed to fix');
await p.locator('#checkMore summary').click(); await p.locator('#trackBtn').click(); await p.waitForTimeout(100);
ok(await shelf(p, () => window.__ytCalls.includes('openSettings')), 'YT the settings button opens Shelf\'s iPhone settings');
await p.locator('#ytBtn').click(); await p.waitForTimeout(200);
ok(/Not signed in to YouTube/.test(await p.locator('#checkList').textContent()) && (await p.locator('#ytBtn').textContent()) === 'Sign in to YouTube', 'YT sign out forgets the account');
await ctx.close();
// Google refuses to finish: explained, with the YouTube app as the way to Premium
({ ctx, p } = await appPage({ shell: { ytSignedIn: false, ytRefuse: true } }));
await settle(p);
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
await p.locator('#ytBtn').click(); await p.waitForTimeout(300);
ok(/Google didn't finish signing you in.*YouTube app/.test(await p.locator('#toast').textContent()) && await shelf(p, () => window.__ytCalls.includes('signIn')), 'YT a refused sign-in is explained, no reload');
await ctx.close();
// A shell built before the sign-in plugin
({ ctx, p } = await appPage({ shell: { oldShell: true } }));
await settle(p);
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok(/older than the website.*run the installer again/.test(await p.locator('#checkList').textContent()) && !(await p.locator('#ytBtn').isVisible()), 'YT an old shell is told to re-run the installer, no dead button');
await ctx.close();

console.log('\n== Phone storage safety');
const LIBK = 'shelf.v2.library', VK = 'resume.shelf.v1';
const libWith = (extra, rev) => JSON.stringify({ sections: [{ id: 'med', name: 'Medicine', kind: 'video' }, { id: 'ent', name: 'Entertainment', kind: 'video' }, { id: 'sleep', name: 'Sleep', kind: 'audio' }].concat(extra ? [{ id: 'x', name: extra, kind: 'video' }] : []),
  sources: {}, seeded: true, seedV: 2, seedMisses: [], rev: rev });
const phoneSpot = JSON.stringify({ dQw4w9WgXcQ: { id: 'dQw4w9WgXcQ', title: 'Phone spot', t: 600, dur: 1200, updated: Date.now() - 60000 } });
// Phone reads fail: nothing is written to the phone, the self-check says so and offers Try again
({ ctx, p } = await appPage({ prefs: { [VK]: phoneSpot, [LIBK]: libWith('Phone only', 7) }, shell: { prefFail: true } }));
await p.waitForFunction(() => !!window.__shelf, null, { timeout: 12000 }); await p.waitForTimeout(1200);
ok(/didn't answer/.test(await p.locator('#toast').textContent()), 'store: a warning says the phone storage didn\'t answer');
await settle(p);
await shelf(p, () => window.__shelf.handleText('https://youtu.be/swapswapswa')); await p.waitForTimeout(400);
await p.evaluate(() => window.__fake.advance(40)); await p.waitForTimeout(5400);
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(500);
ok(await shelf(p, () => window.__prefWrites) === 0, 'store: with unreadable phone storage nothing is written over it');
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok(/didn't answer at start/.test(await p.locator('#checkList').textContent()) && await p.locator('#retryBtn').isVisible(), 'store: self-check explains it and offers Try again');
// The phone answers again: Try again reloads, merges both copies, and only then writes
await p.evaluate(() => localStorage.setItem('fake.prefFail', '0'));
const again = p.waitForEvent('load', { timeout: 5000 }).then(() => true, () => false);
await p.locator('#retryBtn').click();
ok(await again, 'store: Try again restarts Shelf');
await settle(p); await p.waitForTimeout(800);
const merged = await shelf(p, () => ({ v: window.__shelf.videos, phone: JSON.parse(window.__prefs['resume.shelf.v1'] || '{}'), secs: window.__shelf.lib.sections().map((x) => x.name) }));
ok(merged.v.dQw4w9WgXcQ && merged.v.swapswapswa && merged.phone.dQw4w9WgXcQ && merged.phone.swapswapswa, 'store: after Try again the phone keeps its spot and gets the new one');
ok(merged.secs.includes('Phone only'), 'store: the phone\'s newer channel list was kept');
await ctx.close();
// Library: the copy with more saves wins, whichever side it is on
({ ctx, p } = await appPage({ prefs: { [LIBK]: libWith('Phone newer', 9) }, shell: { web: { [LIBK]: libWith('Web older', 4) } } }));
await settle(p); await p.waitForTimeout(600);
let secs = await shelf(p, () => window.__shelf.lib.sections().map((x) => x.name));
ok(secs.includes('Phone newer') && !secs.includes('Web older'), 'store: a newer phone channel list beats a stale web copy (' + secs.join(', ') + ')');
ok(/Phone newer/.test(await shelf(p, () => window.__prefs['shelf.v2.library'])), 'store: and the stale copy is not mirrored over it');
await ctx.close();
({ ctx, p } = await appPage({ prefs: { [LIBK]: libWith('Phone older', 2) }, shell: { web: { [LIBK]: libWith('Web newer', 5) } } }));
await settle(p); await p.waitForTimeout(600);
secs = await shelf(p, () => window.__shelf.lib.sections().map((x) => x.name));
ok(secs.includes('Web newer') && /Web newer/.test(await shelf(p, () => window.__prefs['shelf.v2.library'])), 'store: a newer web copy wins and is backed up to the phone');
await ctx.close();
// Copies from before save counting: the phone's copy is trusted
({ ctx, p } = await appPage({ prefs: { [LIBK]: libWith('Phone legacy') }, shell: { web: { [LIBK]: libWith('Web legacy') } } }));
await settle(p);
secs = await shelf(p, () => window.__shelf.lib.sections().map((x) => x.name));
ok(secs.includes('Phone legacy') && !secs.includes('Web legacy'), 'store: legacy copies (no save count) prefer the phone');
await ctx.close();
// A null entry inside the phone's spots (seen in review) must not stop Home from drawing
({ ctx, p } = await appPage({ prefs: { [VK]: '{"dQw4w9WgXcQ":null}' }, shell: { web: { [VK]: phoneSpot } } }));
await settle(p);
ok(await p.locator('.band').count() >= 3 && await shelf(p, () => !!window.__shelf.videos.dQw4w9WgXcQ), 'store: a null record on the phone is skipped and Home still draws');
await ctx.close();
// A damaged phone record is ignored, the rest still restores
({ ctx, p } = await appPage({ prefs: { [VK]: '{broken', [LIBK]: libWith('Phone ok', 3) } }));
await settle(p); await p.waitForTimeout(600);
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok(await shelf(p, () => window.__shelf.lib.sections().some((x) => x.name === 'Phone ok')) && !/didn't answer/.test(await p.locator('#checkList').textContent()), 'store: a damaged phone record is skipped and the rest restores');
await ctx.close();

// Problems are explained in plain words
({ ctx, p } = await appPage({ fakes: { ytDown: true } }));
await p.waitForTimeout(13000);
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok((await p.locator('#checkList').textContent()).includes("Can't reach YouTube"), '8 YouTube blocked is explained');
await p.keyboard.press('Escape');
await shelf(p, () => window.__shelf.handleText('https://youtu.be/dQw4w9WgXcQ'));
ok(await p.locator('#perr').isVisible() && (await p.locator('#perr').textContent()).includes('Open on YouTube'), '8 playing then offers Open on YouTube');
await ctx.close();
({ ctx, p } = await appPage());
await settle(p);
await ctx.route('https://www.youtube.com/feeds/**', (r) => r.abort());
await ctx.route('https://www.youtube.com/channel/**', (r) => r.abort());
await shelf(p, () => window.__shelf.refreshAll(true)); await settle(p);
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
const ft = await p.locator('#checkList').textContent();
ok(/Couldn't update .*Dirty Medicine/.test(ft) && await p.locator('#statusDot.bad').count() === 1, '8 channel update failures name the channels');
await p.keyboard.press('Escape');
await shelf(p, () => window.__shelf.handleText('https://youtu.be/blockedxxxx')); await p.waitForTimeout(300);
ok((await p.locator('#perr').textContent()).includes('only lets it play on YouTube'), 'embed-blocked video explained, with Open on YouTube');
await ctx.close();

// Small phone (iPhone SE): player controls and dialog buttons stay reachable
({ ctx, p } = await appPage({ ctxOpts: { viewport: { width: 375, height: 667 } } }));
await settle(p);
await shelf(p, () => window.__shelf.handleText('https://youtu.be/dQw4w9WgXcQ')); await p.waitForTimeout(500);
const ctlBox = await p.locator('#vsheet .ctl').boundingBox();
ok(ctlBox && ctlBox.y + ctlBox.height <= 667 + 1, 'SE: pause button visible without scrolling (bottom ' + (ctlBox && Math.round(ctlBox.y + ctlBox.height)) + ')');
// Turned sideways, the video fills the screen; upright again, the player is back
await p.setViewportSize({ width: 667, height: 375 }); await p.waitForTimeout(150);
const land = await p.locator('#vsheet .vid').boundingBox();
ok(land && land.x === 0 && land.y === 0 && land.width === 667 && land.height === 375, 'sideways: the video fills the screen (' + (land && [land.width, land.height].join('x')) + ')');
await p.setViewportSize({ width: 375, height: 667 }); await p.waitForTimeout(150);
const up = await p.locator('#vsheet .vid').boundingBox();
ok(up && Math.round(up.height) === Math.round(375 * 9 / 16) && await p.locator('#vsheet .ctl').isVisible(), 'upright again: normal player');
await p.locator('[data-act="close-video"]').click();
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
await p.locator('#checkMore summary').click(); await p.locator('#sendBtn').scrollIntoViewIfNeeded();
const sb = await p.locator('#sendBtn').boundingBox();
ok(sb && sb.y + sb.height <= 667, 'SE: self-check buttons reachable');
await ctx.close();


console.log('\n== Courses (Mehlman playlists)');
({ ctx, p } = await appPage({ ctxOpts: { permissions: ['clipboard-read', 'clipboard-write'] } }));
await settle(p);
const cinfo = await shelf(p, () => window.__shelf.courses.list().map((c) => { const pr = window.__shelf.courses.progress(c.id); return c.name + ':' + pr.done + '/' + pr.total + ':' + pr.state; }));
ok(cinfo.join(' ') === 'Paeds:91/130:go OBGYN:60/60:done Ophthal:12/12:done Internal Med:0/150:new Pharm:0/80:new Family Med:0/40:new', 'C six playlists found and ticked from Mo\'s note: ' + cinfo.join(' '));
ok(await shelf(p, () => window.__httpCalls.some((c) => c.method === 'POST' && /youtubei\/v1\/browse/.test(c.url))), 'C long playlists load past the first 100 (native POST)');
ok(await shelf(p, () => { const c = window.__shelf.courses, ob = c.list()[1], pid = Object.keys(ob.pins)[0]; return c.items(ob.id).find((x) => x.id === pid).n; }) === 1607, 'C OBGYN 1607 carries the ‼ pin');
await openMed(p);
const crow0 = p.locator('.band .row[data-act="ep-play"]').first();
ok(await crow0.isVisible() && /Paeds · 92 of 130/.test(await crow0.locator('small').textContent()) && /1115/.test(await crow0.locator('b').textContent()), 'C Home\'s Up next, first row of the Medicine band: ' + await crow0.locator('small').textContent() + ' · ' + await crow0.locator('b').textContent());
ok(await p.locator('.band.c1 .sub').count() === 0, 'C Medicine has no exam line on Home');
await p.locator('#coursesBtn').click(); await p.waitForTimeout(150);
ok(await p.locator('#coursesBtn[aria-current="page"]').count() === 1 && await p.locator('#todayBtn[aria-current]').count() === 0, 'tabs: Courses is the current tab');
ok(await p.locator('#page .course').count() === 6, 'C Courses page lists all six');
await p.locator('#page .course .cr').first().click(); await p.waitForTimeout(150);
ok(await p.locator('.course.open .epr').count() === 6 && (await p.locator('.course.open .epr.n').textContent()).includes('1115'), 'C expands to a short window around where you are (' + await p.locator('.course.open .epr').count() + ' rows)');
const rowTxt = (await p.locator('.course.open .epr.n').innerText()).replace(/\s+/g, ' ').trim();
ok(rowTxt === '1115 12:20', 'C a row says its number once, not "1115 HY USMLE Q #1115 - Pediatrics": ' + rowTxt);
await p.locator('.course.open .epr.n .tk').click(); await p.waitForTimeout(150);
ok(/92\/130/.test(await p.locator('.course.open .cn').textContent()), 'C tapping a tick ticks it');
await p.locator('.course.open [data-act="course-later"]').click(); await p.waitForTimeout(100);
ok(await p.locator('.course.open .epr').count() === 16, 'C "more" reveals 10 more, not the whole list');
// hold a later tick: everything above it is ticked, with Undo
const tk = p.locator('.course.open .epr .tk').nth(10); await tk.evaluate((e) => e.scrollIntoView({ block: 'center' })); const tb = await tk.boundingBox();
await p.mouse.move(tb.x + 10, tb.y + 10); await p.mouse.down(); await p.waitForTimeout(700); await p.mouse.up(); await p.waitForTimeout(200);
const afterHold = await shelf(p, () => window.__shelf.courses.progress('PLpeds0000000000').done);
ok(afterHold === 101 && /Ticked everything up to/.test(await p.locator('#toast').textContent()), 'C hold ticks everything up to it (' + afterHold + ')');
await p.locator('#toast button').click(); await p.waitForTimeout(150);
ok(await shelf(p, () => window.__shelf.courses.progress('PLpeds0000000000').done) === 92, 'C Undo puts it back');
// set place by episode number
await p.locator('.course.open [data-act="course-place"]').click(); await p.waitForTimeout(100);
await p.fill('#pl-PLpeds0000000000', '1203'); await p.press('#pl-PLpeds0000000000', 'Enter'); await p.waitForTimeout(150);
ok(await shelf(p, () => window.__shelf.courses.progress('PLpeds0000000000').done) === 103 && /1203 is 103 of 130. Ticked everything up to it/.test(await p.locator('#toast').textContent()), 'C Set place 1203 ticks down to it in playlist order');
// play next from the row, finish it, Next up
await p.locator('.course.open .cgo').click(); await p.waitForTimeout(500);
ok(/PAEDS · 104 OF 130/i.test(await p.locator('#vCh').textContent()), 'C player says which course and where: ' + await p.locator('#vCh').textContent());
ok(await p.locator('#vCourse').isVisible(), 'C player shows the course ruler');
ok(await p.locator('#vNextBtn').isVisible() && /Next: /.test(await p.locator('#vNextBtn').textContent()), 'C player offers the next one beside Mark: ' + await p.locator('#vNextBtn').textContent());
const firstId = await shelf(p, () => window.__shelf.current);
await p.evaluate(() => window.__fake.seekTo(600)); await p.waitForTimeout(300);
ok(await p.locator('#vNext').isVisible() && /Next up/i.test(await p.locator('#vNext').textContent()) && /Plays in/.test(await p.locator('#vNext').textContent()) && await shelf(p, () => window.__shelf.courses.isDone('PLpeds0000000000', window.__shelf.current)), 'C finishing ticks it and counts down to the next one');
await p.locator('#vNext [data-act="ep-play"]').click(); await p.waitForTimeout(400);
ok(await shelf(p, () => window.__shelf.current) !== firstId && /105 OF 130/i.test(await p.locator('#vCh').textContent()), 'C Play next plays the next episode');
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(200);
ok(await p.locator('#page .cgroup').count() === 3 && await p.locator('#page .subh').count() === 0 && await p.locator('#page .exam').count() === 0, 'C Courses page: one list (on the go, not started, done), no headings, no numbers block');
const cx0 = await p.locator('#page .course:not(.open) .cx').first().textContent();
ok(/^(\d+ left|\d+ videos( · \d+ h)?|Done)$/.test(cx0), 'C closed rows say only what is left: ' + cx0);
const days = await shelf(p, () => window.__shelf.courses.daysLeft());
ok((await p.locator('[data-act="open-pace"]').textContent()).includes(days + ' days to Step 2 CK'), 'C one Pace line on Courses');
await p.locator('[data-act="open-pace"]').click(); await p.waitForTimeout(150);
const ex = await p.locator('#paceBody').textContent();
ok(ex.includes(String(days)) && /Today 2/.test(ex) && /PAEDS|Paeds/.test(ex) && /26 left/.test(ex), 'C Pace sheet: ' + days + ' days, today 2, Paeds 26 left (' + ex.replace(/\s+/g, ' ').slice(0, 90) + ')');
await p.locator('#paceCopy').click(); await p.waitForTimeout(300);
const plan = (await shelf(p, () => window.__clip)) || await p.evaluate(() => navigator.clipboard.readText().catch(() => ''));
ok(/Goal: Step 2 CK on 3 February 2027, \d+ days from today/.test(plan) && /Paeds( \([^)]*\))?: 104 of 130 watched, 26 left/.test(plan) && /how many videos a day/.test(plan), 'C Copy for Claude gives a plan question: ' + JSON.stringify(plan.split('\n').slice(1, 4)));
await p.keyboard.press('Escape');
// Edit the goal from the Pace sheet: name and date, then back to Step 2 CK
await p.locator('[data-act="open-pace"]').click(); await p.waitForTimeout(150);
ok(/Goal\s*Step 2 CK · 3 Feb/.test(await p.locator('#paceBody .goal').textContent()), 'G the Pace sheet starts with the goal: ' + await p.locator('#paceBody .goal').textContent());
await p.locator('#paceBody .goal').click(); await p.waitForTimeout(150);
ok(await p.locator('#goalDlg[open]').count() === 1 && await p.inputValue('#goalName') === 'Step 2 CK' && await p.inputValue('#goalDate') === '2027-02-03', 'G Edit opens the goal form filled in');
ok(await p.locator('#goalDlg [data-act="goal-reset"]').textContent() === 'Back to Step 2 CK, 3 Feb', 'G the button back to Step 2 CK names its day: ' + await p.locator('#goalDlg [data-act="goal-reset"]').textContent());
await p.fill('#goalName', ''); await p.locator('#goalForm button[type="submit"]').click(); await p.waitForTimeout(100);
ok(/Give it a name/.test(await p.locator('#goalMsg').textContent()) && await p.locator('#goalDlg[open]').count() === 1, 'G an empty name says what to do');
const gd = await p.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 20); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
await p.fill('#goalName', 'Paeds shelf'); await p.fill('#goalDate', '2026-01-02'); await p.locator('#goalForm button[type="submit"]').click(); await p.waitForTimeout(100);
ok(/has passed/.test(await p.locator('#goalMsg').textContent()), 'G a past date is refused');
await p.fill('#goalName', 'Paeds shelf'); await p.fill('#goalDate', gd); await p.locator('#goalForm button[type="submit"]').click(); await p.waitForTimeout(250);
ok(await p.locator('#paceDlg[open]').count() === 1 && /Paeds shelf/.test(await p.locator('#paceBody .goal').textContent()) && /20 days to Paeds shelf/.test(await p.locator('#toast').textContent()), 'G saving shows the new goal: ' + await p.locator('#toast').textContent());
ok(await shelf(p, () => window.__shelf.courses.daysLeft()) === 20 && await shelf(p, () => window.__shelf.prefs.goal.name) === 'Paeds shelf', 'G days left and per-day pace follow the new date');
await p.keyboard.press('Escape'); await p.waitForTimeout(100);
ok((await p.locator('[data-act="open-pace"]').textContent()).includes('20 days to Paeds shelf'), 'G the Pace line names the new goal');
await p.reload(); await settle(p); await p.locator('#coursesBtn').click(); await p.waitForTimeout(200);
ok((await p.locator('[data-act="open-pace"]').textContent()).includes('20 days to Paeds shelf'), 'G the goal survives a relaunch');
await p.locator('[data-act="open-pace"]').click(); await p.waitForTimeout(150);
await p.locator('#paceBody .goal').click(); await p.waitForTimeout(150);
await p.locator('#goalDlg [data-act="goal-reset"]').click(); await p.waitForTimeout(150);
ok(await p.locator('#paceDlg[open]').count() === 1 && await shelf(p, () => !window.__shelf.prefs.goal), 'G reset goes back to the Pace sheet');
ok((await p.locator('#toast').textContent()).includes('Goal back to Step 2 CK on 3 February.'), 'G and says so: ' + await p.locator('#toast').textContent());
await p.keyboard.press('Escape'); await p.waitForTimeout(100);
ok((await p.locator('[data-act="open-pace"]').textContent()).includes(days + ' days to Step 2 CK') && await shelf(p, () => !window.__shelf.prefs.goal), 'G reset puts back Step 2 CK');
await p.locator('#page .top [data-act="add-course"]').click(); await p.waitForTimeout(500);
await p.fill('#courseInput', 'surg'); await p.waitForTimeout(150);
ok(await p.locator('#coursePicks [data-pl]').count() === 1, 'C typing finds Mehlman\'s Surgery playlist');
await p.locator('#coursePicks [data-pl]').click(); await p.locator('#courseGo').click(); await p.waitForTimeout(600);
ok(/Added Surgery · 25 videos/.test(await p.locator('#courseMsg').textContent()), 'C added: ' + await p.locator('#courseMsg').textContent());
await p.waitForTimeout(1000);
ok(await p.locator('#courseDlg[open]').count() === 0 && await p.evaluate(() => document.activeElement && document.activeElement.id === 'pl-PLsurg0000000000'), 'C after adding, it asks where you\'ve watched up to');
ok(/Watched up to/.test(await p.locator('.course.open .cplace label').textContent()) && await p.locator('.course.open .cplace', { hasText: 'Not started' }).count() === 1, 'C the place form offers Not started');
await p.fill('#pl-PLsurg0000000000', '5'); await p.press('#pl-PLsurg0000000000', 'Enter'); await p.waitForTimeout(150);
ok(await shelf(p, () => window.__shelf.courses.progress('PLsurg0000000000').done) === 0 && /No episode 5 in Surgery. Meant the first 5 videos/.test(await p.locator('#toast').textContent()), 'C numbered titles with no episode 5 ask first: ' + await p.locator('#toast').textContent());
await p.locator('#toast button').click(); await p.waitForTimeout(150);
ok(await shelf(p, () => window.__shelf.courses.progress('PLsurg0000000000').done) === 5 && /Video 5 of 25/.test(await p.locator('#toast').textContent()), 'C Tick 5 ticks the first 5 videos: ' + await p.locator('#toast').textContent());
await p.locator('#searchBtn').click(); await p.fill('#sq', 'https://www.youtube.com/playlist?list=PLs1pharm0000000'); await p.press('#sq', 'Enter'); await p.waitForTimeout(300);
ok(await p.locator('#courseDlg[open]').count() === 1 && (await p.inputValue('#courseInput')).includes('PLs1pharm'), 'C a playlist link in Search opens Add course');
await p.keyboard.press('Escape');
// Watched the newest Internal Med video first (the last in its playlist): still draws, next is the first gap
await shelf(p, () => { const c = window.__shelf.courses, it = c.items('PLim000000000000'); c.tick('PLim000000000000', it[it.length - 1].id, true); });
await p.locator('#coursesBtn').click(); await p.waitForTimeout(200);
await p.locator('#page .course', { hasText: 'Internal Med' }).locator('.cr').click(); await p.waitForTimeout(150);
ok(/Next · 100 /.test((await p.locator('#page .course', { hasText: 'Internal Med' }).locator('.cx').allTextContents()).join(' ')), 'C last video ticked first: next is the first one still open');
await p.locator('#todayBtn').click(); await p.waitForTimeout(150);
ok(await p.locator('#todayBtn[aria-current="page"]').count() === 1 && await p.locator('#home').isVisible(), 'tabs: Today goes back to Home');
// A Mehlman playlist that wasn't found: a quiet Add playlist line on Courses, never a problem in the self-check
await shelf(p, () => { window.__shelf.courses.raw().misses = [{ name: 'Family Med', error: 'not on the channel' }]; });
await p.locator('#coursesBtn').click(); await p.waitForTimeout(200);
ok(await p.locator('#page .more.quiet', { hasText: 'Family Med · not found' }).count() === 1, 'C a playlist not found is one quiet + Add playlist line');
await p.locator('#todayBtn').click(); await p.waitForTimeout(150);
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok(!/Family Med/.test(await p.locator('#checkDlg').textContent()), 'C the self-check doesn\'t nag about it');
ok(/Tracking 7 courses/.test(await p.locator('#checkList').textContent()), 'C self-check counts the courses');
await p.keyboard.press('Escape');
ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'C no sideways scroll');
await p.waitForTimeout(500);
const cprefs = await shelf(p, () => window.__prefs);
await ctx.close();
// ticks survive a relaunch (phone storage only)
({ ctx, p } = await appPage({ prefs: cprefs }));
await settle(p);
const kept = await shelf(p, () => window.__shelf.courses.progress('PLpeds0000000000').done); ok(kept === 104, 'C ticks kept after closing the app (' + kept + ')');
await ctx.close();
// YouTube refuses the playlist: explained, ticks kept
({ ctx, p } = await appPage({ prefs: cprefs, fakes: { plDown: true } }));
await settle(p);
await shelf(p, () => window.__shelf.courses.load('PLpeds0000000000', true)); await p.waitForTimeout(100);
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok(/Couldn't load Paeds/.test(await p.locator('#checkList').textContent()), 'C a playlist that won\'t load is named in the self-check');
await ctx.close();
// iPhone SE: the open course fits
({ ctx, p } = await appPage({ ctxOpts: { viewport: { width: 375, height: 667 } } }));
await settle(p);
await p.locator('#coursesBtn').click(); await p.locator('#page .course .cr').first().click(); await p.waitForTimeout(150);
ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'SE: open course has no sideways scroll');
await ctx.close();

console.log('\n== Player: swipe, speed per channel, Mark');
({ ctx, p } = await appPage({ ctxOpts: { permissions: ['clipboard-read', 'clipboard-write'] } }));
await settle(p);
await p.locator('#searchBtn').click(); await p.fill('#sq', 'hypokalemia');
await shelf(p, () => window.__shelf.refreshAll(true)); await settle(p); await p.waitForTimeout(200);
ok(await p.inputValue('#sq') === 'hypokalemia', 'search: what you typed survives a background refresh');
await p.press('#sq', 'Enter'); await p.waitForTimeout(400);
ok(await p.locator('#vsheet.open').count() === 0 && await shelf(p, () => !window.__shelf.videos.hypokalemia), 'search: an 11-letter word is searched, not played as a video id');
// tabs take their pages' history with them: Medicine › channel › Courses leaves one page behind Home, not three
await p.locator('#todayBtn').click(); await p.waitForTimeout(300);
const h0 = await p.evaluate(() => history.length);
await p.locator('.band.c1 .hd .tm').click(); await p.locator('#page details.fold summary', { hasText: 'Channels' }).click(); await p.locator('#page .chrow').first().click(); await p.locator('#coursesBtn').click(); await p.waitForTimeout(400);
ok(await p.evaluate(() => history.length) <= h0 + 1 && await shelf(p, () => window.__shelf.stack.length) === 1, 'tabs: switching tabs doesn\'t pile up Back steps');
await p.goBack(); await p.waitForTimeout(300);
ok(await p.locator('#page').isHidden(), 'tabs: Back from a tab goes Home');
const playFrom = async (sec, chan, title) => {
  await p.locator('#todayBtn').click(); await p.waitForTimeout(100);
  await p.locator('.band:not(.pick)', { hasText: sec }).locator('.hd .tm').first().click();
  const fs = p.locator('#page details.fold:not([open]) summary', { hasText: 'Channels' }); if (await fs.count()) await fs.click();
  await p.locator('#page .chrow', { hasText: chan }).click();
  await p.locator('#page .item', { hasText: title }).first().click(); await p.waitForTimeout(700);
};
await playFrom('Medicine', 'Mehlman Medical', 'Renal');
// swipe down on the top bar: a short pull springs back, a long one closes
const drag = async (dist) => { const bx = await p.locator('#vsheet .sh-top').boundingBox(); const x = bx.x + bx.width / 2, y = bx.y + bx.height / 2;
  await p.mouse.move(x, y); await p.mouse.down(); for (let i = 1; i <= dist / 10; i++) { await p.mouse.move(x, y + i * 10); await p.waitForTimeout(30); } await p.mouse.up(); await p.waitForTimeout(400); };
await drag(60);
ok(await p.locator('#vsheet.open').count() === 1, 'swipe: a short pull springs back');
await drag(160);
ok(await p.locator('#vsheet.open').count() === 0, 'swipe: pulling the player down closes it');
await p.locator('#page .item', { hasText: 'Renal' }).first().click(); await p.waitForTimeout(700);
await p.locator('#vRate [data-r="1.5"]').click(); await p.waitForTimeout(200);
ok(await shelf(p, () => window.__fake.getPlaybackRate()) === 1.5 && await shelf(p, () => window.__shelf.prefs.rates['v:UCMehlmanMedicalxxxxxxxx']) === 1.5, 'speed: 1.5× saved for Mehlman Medical');
await p.evaluate(() => window.__fake.advance(150)); await p.waitForTimeout(1300);
await p.locator('#vMark').click(); await p.waitForTimeout(200);
ok(await shelf(p, () => window.__shelf.marks.count) === 1 && /Marked 2:\d\d/.test(await p.locator('#toast').textContent()), 'mark: one tap marks the spot: ' + await p.locator('#toast').textContent());
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(200);
await p.locator('#page .item', { hasText: 'Endocrine' }).first().click(); await p.waitForTimeout(3200);
ok(await shelf(p, () => window.__fake.getPlaybackRate()) === 1.5, 'speed: another Mehlman video starts at 1.5×');
await p.locator('[data-act="close-video"]').first().click();
await playFrom('Entertainment', 'Breaking Points', 'Fed Cuts');
await p.waitForTimeout(2600);
ok(await shelf(p, () => window.__fake.getPlaybackRate()) === 1 && await p.locator('#vRate [data-r="1"][aria-pressed="true"]').count() === 1, 'speed: Breaking Points stays at 1×');
await p.locator('[data-act="close-video"]').first().click();
await p.reload(); await settle(p);
await playFrom('Medicine', 'Mehlman Medical', 'Psychiatry');
await p.waitForTimeout(2600);
ok(await shelf(p, () => window.__fake.getPlaybackRate()) === 1.5, 'speed: remembered after closing the app');
await p.locator('[data-act="close-video"]').first().click();
await p.locator('#todayBtn').click(); await p.locator('.band.c1 .hd .tm').click();
await p.locator('#page .top [data-act="open-marks"]').click(); await p.waitForTimeout(150);
ok(await p.locator('#page .mrow').count() === 1 && /Renal/.test(await p.locator('#page .mrow').textContent()), 'mark: the Marks page lists it');
await p.locator('[data-act="marks-copy"]').click(); await p.waitForTimeout(300);
const anki = (await shelf(p, () => window.__clip)) || await p.evaluate(() => navigator.clipboard.readText().catch(() => ''));
ok(/Renal.*@ 2:\d\d.*\t.*youtube.*t=\d+s/.test(anki), 'mark: Copy for Anki gives tab-separated cards: ' + JSON.stringify(anki).slice(0, 90));
const rid = await shelf(p, () => window.__shelf.marks.list()[0].vid), mt = await shelf(p, () => window.__shelf.marks.list()[0].t);
await shelf(p, () => { const v = Object.values(window.__shelf.videos).find((x) => /Renal/.test(x.title)); v.t = 400; });
await p.locator('#page [data-act="mark-play"]').first().click(); await p.waitForTimeout(600);
ok(Math.abs(await shelf(p, () => window.__lastStart) - mt) < 2 && await p.evaluate((id) => window.__shelf.videos[id].t, rid) >= 399, 'mark: playing a mark starts there without moving the saved spot (' + JSON.stringify([mt, await shelf(p, () => window.__lastStart), await p.evaluate((id) => window.__shelf.videos[id] && window.__shelf.videos[id].t, rid), rid]) + ')');
await p.locator('[data-act="close-video"]').first().click();
await shelf(p, () => { window.__shelf.prefs.rate = 1.25; });
await playFrom('Entertainment', 'Breaking Points', 'Shutdown'); await p.waitForTimeout(2600);
ok(await shelf(p, () => window.__fake.getPlaybackRate()) === 1.25, 'speed: a speed saved by the old version still applies');
await p.locator('[data-act="close-video"]').first().click();
// YouTube's own speed menu: 1× picked there sticks once the player has played settled for 3 s, not while it loads or stalls
const rateNow = () => shelf(p, () => ({ yt: window.__fake.getPlaybackRate(), saved: window.__shelf.prefs.rates['v:UCMehlmanMedicalxxxxxxxx'], btn: (document.querySelector('#vRate button[aria-pressed="true"]') || {}).getAttribute && document.querySelector('#vRate button[aria-pressed="true"]').getAttribute('data-r') }));
const pausePlay = async () => { await p.locator('#vPlay').click(); await p.waitForTimeout(200); await p.locator('#vPlay').click(); await p.waitForTimeout(300); };
await playFrom('Medicine', 'Mehlman Medical', 'Renal');
await p.evaluate(() => window.__fake.menuRate(1)); await p.waitForTimeout(200);
await pausePlay();
let rn = await rateNow();
ok(rn.yt === 1.5 && rn.saved === 1.5 && rn.btn === '1.5', 'speed: 1× from YouTube\'s menu while the video loads is YouTube\'s reset: 1.5× comes back after pause and play ' + JSON.stringify(rn));
await p.waitForTimeout(3200);
await p.evaluate(() => window.__fake.stall()); await p.waitForTimeout(800);
await p.evaluate(() => window.__fake.menuRate(1)); await p.waitForTimeout(200);
await pausePlay();
rn = await rateNow();
ok(rn.yt === 1.5 && rn.saved === 1.5 && rn.btn === '1.5', 'speed: 1× right after a stall is ignored too: 1.5× comes back ' + JSON.stringify(rn));
await p.waitForTimeout(3300);
await p.evaluate(() => window.__fake.menuRate(1)); await p.waitForTimeout(200);
rn = await rateNow();
ok(rn.saved === 1 && rn.btn === '1', 'speed: 1× from YouTube\'s menu after 3 s of settled play is Mo\'s pick: saved for the channel, buttons show 1× ' + JSON.stringify(rn));
await pausePlay(); await p.waitForTimeout(500);
rn = await rateNow();
ok(rn.yt === 1 && rn.saved === 1 && rn.btn === '1', 'speed: ...and it stays 1× after pause and play ' + JSON.stringify(rn));
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(200);
await p.locator('#page .item', { hasText: 'Endocrine' }).first().click(); await p.waitForTimeout(3200);
rn = await rateNow();
ok(rn.yt === 1 && rn.btn === '1', 'speed: the next Mehlman video starts at 1× ' + JSON.stringify(rn));
await p.locator('[data-act="close-video"]').first().click();
await ctx.close();

console.log('\n== D Day or night (light from an hour after sunrise, dark from an hour before sunset)');
// The iPhone itself is in dark mode; it's 1 pm in London, when the sun is up all year
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13 }, ctxOpts: { colorScheme: 'dark' } }));
await settle(p);
const bg = () => p.evaluate(() => getComputedStyle(document.body).backgroundColor);
ok(await p.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'light' && await bg() === 'rgb(255, 255, 255)', 'D 1 pm: Shelf is light even with the iPhone in dark mode (' + await bg() + ')');
const strip = () => p.evaluate(() => { const c = getComputedStyle(document.documentElement, '::before'); return c.content === 'none' ? 'none' : c.backgroundColor; });
ok(await strip() === 'rgb(12, 12, 16)', 'D the strip under the clock stays dark, so the iPhone\'s white clock stays readable (' + await strip() + ')');
ok(await p.locator('#lookBtn svg circle').count() === 1, 'D the top shows a sun');
ok(await p.evaluate(() => { const d = new Date(); d.setHours(13, 0, 0, 0); return JSON.parse(localStorage.getItem('shelf.look')).u > d.getTime(); }), 'D the look is kept for the next launch with the time it changes');
await p.locator('#lookBtn').click(); await p.waitForTimeout(150);
ok(!(await p.locator('#lookDlg [data-act="look-here"]').isVisible()), 'D in this app build Use my location is hidden (it has no location permission yet)');
const when = await p.locator('#lookWhen').textContent();
ok(await p.locator('#lookDlg[open]').count() === 1 && /^Light until \d{1,2}:\d\d pm, then dark\.$/.test(when) && /Sun times for London/.test(await p.locator('#lookWhere').textContent()), 'D the sun sheet says when it turns dark: ' + when);
ok(await p.locator('#lookPicks [data-id="auto"][aria-pressed="true"]').count() === 1, 'D Auto is picked');
await p.locator('#lookPicks [data-id="dark"]').click(); await p.waitForTimeout(100);
ok(await p.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'dark' && await bg() === 'rgb(10, 10, 14)' && /^Dark all the time/.test(await p.locator('#lookWhen').textContent()), 'D Dark switches at once');
await p.reload(); await settle(p);
ok(await p.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'dark' && await shelf(p, () => window.__shelf.prefs.look) === 'dark', 'D Dark is remembered');
await p.locator('#lookBtn').click(); await p.locator('#lookPicks [data-id="auto"]').click(); await p.waitForTimeout(100);
ok(await p.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'light', 'D Auto goes back to the sun (light at 1 pm)');
// Typing a town: British places first (there is a Leeds in Alabama too)
await p.locator('#lookDlg details summary').click(); await p.fill('#lookTown', 'Leeds'); await p.locator('#lookForm button[type="submit"]').click(); await p.waitForTimeout(400);
const loc = await shelf(p, () => window.__shelf.prefs.loc);
ok(loc && loc.name === 'Leeds' && Math.abs(loc.lat - 53.8) < 0.01 && Math.abs(loc.lon + 1.55) < 0.01 && /Using Leeds, England/.test(await p.locator('#lookMsg').textContent()) && /Sun times for Leeds/.test(await p.locator('#lookWhere').textContent()), 'D typing Leeds uses Leeds in England: ' + JSON.stringify(loc));
await p.fill('#lookTown', 'Nowhereville'); await p.locator('#lookForm button[type="submit"]').click(); await p.waitForTimeout(300);
ok(/No town called "Nowhereville"/.test(await p.locator('#lookMsg').textContent()) && (await shelf(p, () => window.__shelf.prefs.loc.name)) === 'Leeds', 'D an unknown town says so and keeps Leeds');
await p.keyboard.press('Escape');
// Evening comes: it turns dark by itself, without reopening
await p.evaluate(() => { window.__hour = 22; window.__shelf.applyLook(); }); await p.waitForTimeout(100);
ok(await p.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'dark' && await p.locator('#lookBtn svg circle').count() === 0 && await strip() === 'none', 'D at 10 pm it is dark by itself, with a moon, and no strip is needed');
await p.locator('#lookBtn').click(); await p.waitForTimeout(100);
ok(/^Dark until \d{1,2}:\d\d am tomorrow, then light\.$/.test(await p.locator('#lookWhen').textContent()), 'D at night it says when it turns light: ' + await p.locator('#lookWhen').textContent());
await p.keyboard.press('Escape');
ok((await shelf(p, () => window.__shelf.checks().map((c) => c.text).join('|'))).includes('Look: dark by the sun, using Leeds\'s sun times'), 'D the self-check names the look and the town');
// Step 2 CK moved to 3 Feb 2027: a Step 2 goal saved on an old exam day (22 Dec 2026, and 30 Nov before it) moves to it
const examDays = Math.max(0, Math.round((new Date(2027, 1, 3) - new Date(new Date().toDateString())) / 864e5));
const oldGoal = async (goal, at) => {
  await p.evaluate(([g, t]) => { const k = 'resume.prefs.v1', v = JSON.parse(localStorage.getItem(k) || '{}'); v.goal = g; v.at = v.at || {}; if (t == null) delete v.at.goal; else v.at.goal = t; localStorage.setItem(k, JSON.stringify(v)); }, [goal, at]);
  await p.reload(); await settle(p);
  return shelf(p, () => { const v = JSON.parse(localStorage.getItem('resume.prefs.v1')), s = window.__shelf; return { live: s.prefs.goal && s.prefs.goal.date, name: v.goal && v.goal.name, saved: v.goal && v.goal.date, at: v.at && v.at.goal, days: s.courses.daysLeft() }; });
};
let og = await oldGoal({ name: 'Step 2 CK', date: '2026-12-22' }, 5000);
ok(og.live === '2027-02-03' && og.saved === '2027-02-03' && og.days === examDays, 'D a Step 2 CK goal on 22 Dec becomes 3 Feb 2027, here and saved: ' + JSON.stringify(og));
ok(og.at === 5001, 'D ...with its old time plus one: later than any copy of the 22 Dec goal, earlier than anything Mo sets by hand after (it is Shelf\'s fix, not Mo\'s)');
await p.reload(); await settle(p);
ok(await shelf(p, () => JSON.parse(localStorage.getItem('resume.prefs.v1')).at.goal) === 5001, 'D ...once: the next start changes nothing');
og = await oldGoal({ name: 'USMLE step 2', date: '2026-12-22' }, null);
ok(og.saved === '2027-02-03' && og.name === 'USMLE step 2' && og.at === 1, 'D one with no time and another name for Step 2 moves too, keeps its name, and gets the time 1: ' + JSON.stringify(og));
og = await oldGoal({ name: 'Step 2 CK', date: '2026-11-30' }, null);
ok(og.live === '2027-02-03' && og.saved === '2027-02-03' && og.days === examDays && og.at === 1, 'D an old Step 2 CK goal on 30 Nov becomes 3 Feb 2027 too: ' + JSON.stringify(og));
og = await oldGoal({ name: 'Family trip', date: '2026-12-22' }, 7000);
ok(og.live === '2026-12-22' && og.saved === '2026-12-22' && og.at === 7000, 'D a goal that is not Step 2 keeps 22 Dec and its time');
og = await oldGoal({ name: 'Step 2 CK', date: '2027-02-24' }, 8000);
ok(og.live === '2027-02-24' && og.at === 8000, 'D a Step 2 goal Mo set on another day stays as he set it');
await ctx.close();

console.log('\n== N Phone helpers (shells from 6 Oct 2026)');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true }, ctxOpts: { colorScheme: 'dark' } }));
await settle(p);
const devCalls = () => p.evaluate(() => window.__devCalls.slice());
ok((await devCalls()).includes('statusBar:dark') && await p.evaluate(() => getComputedStyle(document.documentElement, '::before').content) === 'none', 'N light look: the clock itself turns dark, so no strip');
ok(!(await shelf(p, () => window.__shelf.checks().map((c) => c.text).join('|'))).includes('An app update is ready'), 'N no "app update" line once the shell has the helpers');
await shelf(p, () => window.__shelf.handleText('https://youtu.be/dQw4w9WgXcQ')); await p.waitForTimeout(1500);
let dc = await devCalls();
ok(dc.includes('keepAwake:true') && /screen stays on/.test(await p.locator('#vCh').textContent()) && dc[dc.length - 1] === 'statusBar:light' || dc.includes('statusBar:light'), 'N a playing video keeps the screen on, and the clock goes white over the player: ' + dc.join(' '));
await p.locator('#vTmBtn').click(); await p.locator('#vSeg [data-m="30"]').click(); await p.waitForTimeout(300);
ok(/dims after 1 min/.test(await p.locator('#vStops').textContent()), 'N the timer says the screen will dim: ' + await p.locator('#vStops').textContent());
await p.evaluate(() => { window.__devCalls.length = 0; window.__shelf.idle(); });
ok((await devCalls()).includes('dim:true'), 'N a minute untouched with the timer on: Sleep dim');
await p.locator('#vTitle').click(); await p.waitForTimeout(100);
ok((await devCalls()).includes('dim:false'), 'N a touch brings the brightness back');
await p.evaluate(() => { window.__devCalls.length = 0; window.__shelf.idle(); });
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(300);
dc = await devCalls();
ok(dc.includes('dim:false') && dc.includes('keepAwake:false') && dc[dc.length - 1] === 'statusBar:dark', 'N closing the player undims, lets the phone sleep, and the clock goes dark again: ' + dc.join(' '));
await p.locator('#lookBtn').click(); await p.locator('#lookDlg details summary').click();
ok(await p.locator('#lookDlg [data-act="look-here"]').isVisible(), 'N Use my location shows');
await p.locator('#lookDlg [data-act="look-here"]').click(); await p.waitForTimeout(200);
const here = await shelf(p, () => window.__shelf.prefs.loc);
ok(here && here.name === 'your location' && here.lat === 53.48 && /Sun times for your location/.test(await p.locator('#lookWhere').textContent()), 'N Use my location asks the phone: ' + JSON.stringify(here));
await ctx.close();

console.log('\n== Q Play locked: where YouTube stopped, speed, sleep timer');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
await shelf(p, () => window.__shelf.handleText('https://youtu.be/dQw4w9WgXcQ')); await p.waitForTimeout(1500);
await p.evaluate(() => window.__fake.advance(200)); await p.waitForTimeout(1300);
const vis = (v) => p.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState; }, v);
const tapLocked = () => p.evaluate(() => { const a = document.querySelector('#ytLink'); let stopped = false; a.addEventListener('click', (e) => { stopped = e.defaultPrevented; e.preventDefault(); }, { once: true }); a.click(); return a.href; });
await p.locator('#vRate [data-r="1.5"]').click(); await p.waitForTimeout(150);
ok(await p.evaluate(() => getComputedStyle(document.documentElement).touchAction === 'manipulation' && getComputedStyle(document.querySelector('[data-act="v-fwd"]')).touchAction === 'manipulation'), 'Q no double-tap zoom, so quick taps on +15 all skip');
const f0 = await shelf(p, () => window.__fake.getCurrentTime());
await p.locator('[data-act="v-fwd"]').dblclick(); await p.waitForTimeout(150);
const f1 = await shelf(p, () => window.__fake.getCurrentTime());
ok(f1 - f0 > 28 && f1 - f0 < 34, 'Q a quick double tap on +15 skips 30 s (' + Math.round(f1 - f0) + ')');
const yh = await tapLocked(); await p.waitForTimeout(150);
let hand2 = await shelf(p, () => JSON.parse(localStorage.getItem('shelf.handoff')));
ok(/^youtube:\/\//.test(yh) && await p.locator('dialog[open]').count() === 0 && hand2 && hand2.rate === 1.5, 'Q at 1.5× Play locked goes straight to YouTube, no sheet');
// Away 3 min; the history first still shows the old spot, then where YouTube stopped
const hist = (id, t) => '<script>var ytInitialData = {"x":[{"lockupViewModel":{"contentId":"aaaaaaaaaaa","watchEndpoint":{"videoId":"aaaaaaaaaaa","startTimeSeconds":5}}},{"lockupViewModel":{"contentId":"' + id + '","watchEndpoint":{"videoId":"' + id + '","startTimeSeconds":' + t + '}}}]};</script>';
hand2 = await shelf(p, () => JSON.parse(localStorage.getItem('shelf.handoff')));
await p.evaluate(([a, b]) => { window.__hist = [{ html: a }, { html: b }]; window.__devCalls.length = 0; }, [hist('dQw4w9WgXcQ', Math.floor(hand2.t)), hist('dQw4w9WgXcQ', Math.floor(hand2.t) + 137)]);
await vis('hidden');
await shelf(p, () => { const h = JSON.parse(localStorage.getItem('shelf.handoff')); h.at -= 180e3; localStorage.setItem('shelf.handoff', JSON.stringify(h)); });
await vis('visible'); await p.waitForTimeout(150);
let quick = await shelf(p, () => ({ t: window.__shelf.videos[window.__shelf.current].t, cued: window.__cued, state: window.__fake.getPlayerState() }));
ok(Math.abs(quick.t - (hand2.t + 270)) < 3 && Math.abs(quick.cued - quick.t) < 0.5 && quick.state === 5, 'Q back in Shelf the place moves at once (3 min at 1.5×), cued so Play starts right there (' + Math.round(hand2.t) + ' -> ' + Math.round(quick.t) + ')');
await p.waitForTimeout(2800);
let exact = await shelf(p, () => ({ t: window.__shelf.videos[window.__shelf.current].t, toast: document.querySelector('#toast').textContent, cued: window.__cued }));
ok(exact.t === Math.floor(hand2.t) + 137 && exact.cued === exact.t && /where YouTube stopped/.test(exact.toast), 'Q then quietly one-for-one: where YouTube stopped (' + exact.t + '): ' + exact.toast);
ok((await devCalls()).filter((c) => c.startsWith('youtubeGet:https://www.youtube.com/feed/history')).length === 2, 'Q it asked the history again while YouTube hadn\'t saved the spot yet');
ok(/exact spot from your watch history/.test(await shelf(p, () => window.__shelf.checks().map((c) => c.text).join('|'))), 'Q the self-check says the last return used the history');
await p.locator('#toast button', { hasText: 'Undo' }).click(); await p.waitForTimeout(150);
// Not signed in: the guess at 1.5×, and a hint how to get the exact spot
await p.evaluate(() => { window.__hist = { signedIn: false }; });
hand2 = await shelf(p, () => window.__shelf.videos[window.__shelf.current].t);
await p.evaluate((t) => { localStorage.setItem('shelf.handoff', JSON.stringify({ id: 'dQw4w9WgXcQ', t: t, at: Date.now() - 120e3, rate: 1.5, armed: true })); window.__shelf.catchUp(); }, hand2);
await p.waitForTimeout(300);
const guess = await shelf(p, () => ({ t: window.__shelf.videos[window.__shelf.current].t, toast: document.querySelector('#toast').textContent }));
ok(Math.abs(guess.t - (hand2 + 180)) < 3 && /at 1\.5×/.test(guess.toast) && /Sign in to YouTube/.test(guess.toast), 'Q not signed in: 2 min at 1.5× = 3 min on, and says how to get it exact: ' + guess.toast);
await ctx.close();

console.log('\n== R Pick up from (Last in YouTube, Sleep, Entertainment)');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
// A history page with several videos: { id, title, author, t, dur, pct, short }
const histPage = (items) => '<script>var ytInitialData = ' + JSON.stringify({ x: items.map((h) => ({ lockupViewModel: Object.assign({ contentId: h.id,
  metadata: { lockupMetadataViewModel: { title: { content: h.title }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: h.author || '' } }] }] } } } },
  contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: h.dur ? [{ thumbnailBadgeViewModel: { text: Math.floor(h.dur / 60) + ':' + String(h.dur % 60).padStart(2, '0') } }] : [], progressBar: h.pct != null ? { thumbnailOverlayProgressBarViewModel: { startPercent: h.pct } } : undefined } }] } },
  rendererContext: { commandContext: { onTap: { innertubeCommand: h.short ? { reelWatchEndpoint: { videoId: h.id } } : { watchEndpoint: Object.assign({ videoId: h.id }, h.t != null ? { startTimeSeconds: h.t } : {}) } } } } }, {}) })) }) + ';</script>';
const ytHist = '<script>var ytInitialData = ' + JSON.stringify({ x: [{ lockupViewModel: { contentId: 'eeeeeeeeeee', metadata: { lockupMetadataViewModel: { title: { content: 'PLAGUE Leaks From KNOWN Lab' }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Breaking Points' } }] }] } } } }, rendererContext: { commandContext: { onTap: { innertubeCommand: { watchEndpoint: { videoId: 'eeeeeeeeeee', startTimeSeconds: 893 } } } } } } }] }) + ';</script>';
await p.evaluate((h) => { window.__hist = { html: h }; window.__shelf.refreshLastYT(true); }, ytHist); await p.waitForTimeout(300);
const pickH = await p.locator('#pick .hd h2').textContent();
const order = await p.evaluate(() => { const a = document.querySelector('#pick').getBoundingClientRect().top, b = document.querySelector('#bands .band').getBoundingClientRect().top; return a < b; });
ok(/pick up from/i.test(pickH) && order, 'R a "Pick up from" fold sits above the first section');
ok(await p.locator('#ytLast').isVisible() && /Last in YouTube · Breaking Points/.test(await p.locator('#ytLastK').textContent()) && /PLAGUE Leaks From KNOWN Lab at 14:53/.test(await p.locator('#ytLastT').textContent()), 'R it shows the last video watched in YouTube and where it stopped: ' + await p.locator('#ytLast').textContent());
ok(await shelf(p, () => JSON.parse(localStorage.getItem('shelf.lastyt')).id === 'eeeeeeeeeee'), 'R and remembers it for the next launch');
await p.locator('#pick .tg').click(); await p.waitForTimeout(150);
ok(!(await p.locator('#ytLast').isVisible()) && /^\d$/.test(await p.locator('#pickN').textContent()) && await shelf(p, () => window.__shelf.prefs.open._pickShut === 1), 'R the heading folds it away (remembered), showing how many are inside: ' + await p.locator('#pickN').textContent());
await p.locator('#pick .tg').click(); await p.waitForTimeout(150);
for (const vid of ['dQw4w9WgXcQ', 'M7lc1UVf-VE']) {
  await p.evaluate((v) => window.__shelf.handleText('https://youtu.be/' + v), vid); await p.waitForTimeout(1500);
  await p.evaluate(() => window.__fake.advance(100)); await p.waitForTimeout(1200);
  await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
  await intoSec(p, vid, 'Breaking Points');
}
const contBefore = await p.locator('#pk2T').textContent();
await p.evaluate(([h, h2]) => { window.__hist = { html: h2 }; window.__shelf.refreshLastYT(true); }, [ytHist, histPage([{ id: 'M7lc1UVf-VE', title: 'Fake title M7lc1UVf-VE', author: 'X', t: 30 }, { id: 'eeeeeeeeeee', title: 'PLAGUE Leaks From KNOWN Lab', author: 'Breaking Points', t: 893 }])]); await p.waitForTimeout(300);
const three = await p.evaluate(() => ['#ytLast', '#pk1', '#pk2'].map((q) => !document.querySelector(q).hidden));
ok(three.every(Boolean) && contBefore === await p.locator('#pk2T').textContent() && /M7lc1UVf-VE/.test(contBefore) && /PLAGUE/.test(await p.locator('#ytLastT').textContent()), 'R when the YouTube video is also the latest in Shelf, the Entertainment row keeps it and Last in YouTube moves on to a different one: three rows (' + contBefore + ' / ' + await p.locator('#ytLastT').textContent() + ')');
await p.evaluate((h) => { window.__hist = { html: h }; window.__shelf.refreshLastYT(true); }, ytHist); await p.waitForTimeout(300);
await p.locator('#statusBtn').click(); await p.waitForTimeout(150); await p.locator('#checkMore summary').click();
await p.locator('[data-act="yt-report"]').click(); await p.waitForTimeout(500);
ok(/Copied/.test(await p.locator('#toast').textContent()), 'R the self-check copies a YouTube report for Claude: ' + await p.locator('#toast').textContent());
await p.keyboard.press('Escape'); await p.waitForTimeout(200);
// YouTube ended Shelf's sign-in on its side: the page has no data (a Google sign-in page) -> the card says so, the self-check offers Sign in again
await p.evaluate(() => { window.__hist = { html: '<html><title>Sign in - Google Accounts</title>' + 'x'.repeat(5000) + '</html>' }; window.__devCalls.length = 0; window.__shelf.refreshLastYT(true); }); await p.waitForTimeout(300);
ok(/signed out/i.test(await p.locator('#ytLastK').textContent()) && /sign in again/i.test(await p.locator('#ytLastT').textContent()) && (await devCalls()).includes('youtubeRefresh'), 'R when YouTube signs Shelf out (page with no data, renewal doesn\'t help), Last in YouTube says so instead of showing an old video: ' + await p.locator('#ytLast').textContent());
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok(await p.locator('#checkProblems [data-act="yt-resign"]').count() === 1, 'R and the self-check lists it as a problem with Sign in again');
await p.keyboard.press('Escape'); await p.waitForTimeout(200);
await p.evaluate((h) => { window.__hist = { html: h }; window.__shelf.refreshLastYT(true); }, ytHist); await p.waitForTimeout(300);
ok(/PLAGUE/.test(await p.locator('#ytLastT').textContent()) && await shelf(p, () => localStorage.getItem('shelf.ytout') === '0'), 'R once the history loads again, the card is back to the video');
await p.locator('#ytLast .playsq').click(); await p.waitForTimeout(1500);
ok(await shelf(p, () => window.__lastId === 'eeeeeeeeeee' && Math.abs(window.__lastStart - 890) < 1), 'R tapping it plays that video from 14:53 in Shelf (3 s back, like every resume)');
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
// YouTube stops accepting the sign-in (its page redirects to Google): this shell renews it by itself, then reads again
const signinPage = { status: 302, data: '', signedIn: true, host: 'accounts.google.com' };
await p.evaluate(([sp, h]) => { window.__hist = [sp, { html: h.replace(/PLAGUE Leaks From KNOWN Lab/, 'Secret AI Disaster Plans').replace(/eeeeeeeeeee/g, 'fffffffffff') }]; window.__refresh = { signedIn: true }; window.__devCalls.length = 0; window.__shelf.healAgain(); window.__shelf.refreshLastYT(true); }, [signinPage, ytHist]); await p.waitForTimeout(400);
ok(/Secret AI Disaster Plans/.test(await p.locator('#ytLastT').textContent()) && (await devCalls()).join(',') === 'youtubeGet:https://www.youtube.com/feed/history,youtubeRefresh,youtubeGet:https://www.youtube.com/feed/history' && await shelf(p, () => localStorage.getItem('shelf.ytout') === '0'), 'R a lapsed sign-in heals itself: renewed in the shell, read again, the card moves on: ' + (await devCalls()).join(', '));
// Google wouldn't renew it (signed out of Google too): the card says so; a tap opens the sign-in sheet without wiping the cookies first
await p.evaluate((sp) => { window.__hist = sp; window.__refresh = { signedIn: false }; window.__devCalls.length = 0; window.__ytCalls.length = 0; window.__shelf.healAgain(); window.__shelf.refreshLastYT(true); }, signinPage); await p.waitForTimeout(400);
ok(/signed out/i.test(await p.locator('#ytLastK').textContent()) && (await devCalls()).join(',') === 'youtubeGet:https://www.youtube.com/feed/history,youtubeRefresh', 'R when Google won\'t renew it, the card says signed out (no second read): ' + (await devCalls()).join(', '));
await p.evaluate((sp) => { window.__devCalls.length = 0; window.__shelf.refreshLastYT(true); }, signinPage); await p.waitForTimeout(300);
ok((await devCalls()).join(',') === 'youtubeGet:https://www.youtube.com/feed/history', 'R the renewal is tried at most once in 15 minutes: ' + (await devCalls()).join(', '));
await p.locator('#ytLast .playsq').click(); await p.waitForTimeout(300);
ok(await shelf(p, () => window.__ytCalls.join(',')) === 'signIn', 'R tapping it opens the sign-in sheet straight away (no sign-out first, so Google needs nothing typed while its own sign-in holds): ' + await shelf(p, () => window.__ytCalls.join(',')));
// A newer build on the site: back in Shelf with nothing going on, the page reloads itself
await p.evaluate(() => { window.__notReloaded = 1; document.querySelector('meta[name="build"]').content = 'older'; window.__shelf.checkBuild(); });
await p.waitForFunction(() => window.__shelf && !window.__notReloaded, null, { timeout: 8000 }).catch(() => {});
ok(await shelf(p, () => !window.__notReloaded && !!window.__shelf), 'R a newer build on the site reloads the page when Shelf comes back idle');
await ctx.close();

console.log('\n== R2 Last in YouTube on a shell from before the sign-in renewal');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true, oldDevice: true } }));
await settle(p);
await p.evaluate((h) => { window.__hist = { html: h }; window.__shelf.refreshLastYT(true); }, ytHist); await p.waitForTimeout(300);
ok(/PLAGUE/.test(await p.locator('#ytLastT').textContent()), 'R2 the card works as before');
await p.evaluate((sp) => { window.__hist = sp; window.__devCalls.length = 0; window.__shelf.refreshLastYT(true); }, signinPage); await p.waitForTimeout(400);
ok(/signed out/i.test(await p.locator('#ytLastK').textContent()) && !(await devCalls()).some((c) => c === 'youtubeRefresh') && await shelf(p, () => localStorage.getItem('shelf.ytout') === '1'), 'R2 without the renewal, a lapsed sign-in goes straight to "signed out · tap to sign in again": ' + (await devCalls()).join(', '));
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
ok(/YouTube signed Shelf out/.test(await p.locator('#checkProblems').textContent()) && !/tried to renew/.test(await p.locator('#checkProblems').textContent()), 'R2 the self-check says so without mentioning a renewal this shell can\'t do');
await p.keyboard.press('Escape'); await p.waitForTimeout(200);
await ctx.close();

console.log('\n== T Pick up from: always three, in a fixed order');
for (const [hr, dev, lbl] of [[13, true, 'day'], [23.2, true, 'night'], [13, false, 'plain browser']]) {
  ({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: hr, device: dev } }));
  await settle(p);
  const rows = await p.evaluate(() => ['#ytLast', '#pk1', '#pk2'].map((q) => { const e = document.querySelector(q), r = e.getBoundingClientRect(); return { hidden: e.hidden, shown: r.height > 20, y: r.top, k: e.querySelector('.k').textContent }; }));
  ok(rows.every((r) => !r.hidden && r.shown) && rows[0].y < rows[1].y && rows[1].y < rows[2].y && /^Last in YouTube/.test(rows[0].k) && /^Sleep/.test(rows[1].k) && /^Entertainment/.test(rows[2].k) && await p.locator('#pick').isVisible() && await p.locator('#cont, #next').count() === 0, 'T ' + lbl + ': Last in YouTube, Sleep, Entertainment, always, in that order, and no Continue or Up next row');
  ok(/Nothing on the go/.test(await p.locator('#pk1T').textContent()) && /Nothing on the go/.test(await p.locator('#pk2T').textContent()) && await p.locator('#pk1').isEnabled() && await p.locator('#pk1').getAttribute('aria-label') === 'Sleep: nothing on the go. Open Sleep', 'T ' + lbl + ': nothing played yet: the section rows say so quietly and stay tappable');
  ok((await p.locator('#ytLastT').textContent()) === (dev ? 'Nothing yet' : 'Shows in the Shelf app') && await p.locator('#ytLast button').first().isDisabled(), 'T ' + lbl + ': no history yet: ' + await p.locator('#ytLastT').textContent());
  if (lbl === 'day') {
    await p.locator('#pk1').click(); await p.waitForTimeout(300);
    ok(await shelf(p, () => { const t = window.__shelf.stack[window.__shelf.stack.length - 1]; return t.name === 'section' && t.id === 'sleep'; }), 'T an empty section row opens that section\'s page');
  }
  await ctx.close();
}
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
await shelf(p, () => { const c = window.__shelf.courses; c.list().forEach((x) => c.remove(x.id)); window.__shelf.renderHome(); });
await p.locator('[data-act="toggle-band"][data-id="med"]').click().catch(() => {}); await p.waitForTimeout(150);
ok(await p.locator('.row[data-act="ep-play"]').count() === 0, 'T no course on the go: the Medicine band has no course row and no placeholder');
await p.locator('#pick .tg').click(); await p.waitForTimeout(150);
ok(await p.locator('#pickN').textContent() === '0', 'T folded, the heading counts how many of the three are filled (' + await p.locator('#pickN').textContent() + ')');
await ctx.close();

console.log('\n== T2 Play, close, and it is the Entertainment row; Last in YouTube is another video, never a Short');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
const HIST = histPage([
  { id: 'shortshort1', title: 'Cat does a thing', author: 'Shorty', t: 3, short: true },
  { id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', author: 'Rick', t: 140, dur: 213, pct: 65 },
  { id: 'clipclipcl1', title: 'Quick joke #shorts', author: 'Shorty', t: 4, dur: 600 },
  { id: 'eeeeeeeeeee', title: 'PLAGUE Leaks From KNOWN Lab', author: 'Breaking Points', t: 893, dur: 2710, pct: 33 },
  { id: 'tinytinyti1', title: 'Tiny clip', author: 'Shorty', t: 2, dur: 45 }
]);
await p.evaluate((h) => { window.__hist = { html: h }; window.__shelf.refreshLastYT(true); }, HIST); await p.waitForTimeout(300);
ok(/PLAGUE/.test(await p.locator('#ytLastT').textContent()) === false && /Never Gonna/.test(await p.locator('#ytLastT').textContent()), 'T2 Last in YouTube is the newest real video (the Shorts above it are skipped): ' + await p.locator('#ytLastT').textContent());
await p.evaluate(() => window.__shelf.handleText('https://youtu.be/dQw4w9WgXcQ')); await p.waitForTimeout(1500);
await p.evaluate(() => window.__fake.advance(100)); await p.waitForTimeout(1200);
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await intoSec(p, 'dQw4w9WgXcQ', 'Breaking Points');
ok((await p.locator('#pk2K').textContent()).startsWith('Entertainment') && await p.locator('#pk2').isEnabled() && (await p.locator('#pk2').getAttribute('aria-label')).includes('. Play') && /^at \d+:\d\d$/.test(await p.locator('#pk2T .mono').textContent()), 'T2 closing the video makes it the Entertainment row straight away: ' + await p.locator('#pk2T').textContent());
ok(/PLAGUE/.test(await p.locator('#ytLastT').textContent()) && !/Never Gonna|Shorty|Quick joke|Tiny/.test(await p.locator('#ytLast').textContent()), 'T2 Last in YouTube is a different video from that row, and not a Short: ' + await p.locator('#ytLastT').textContent());
// The course row never repeats a top row: play the course's next episode, and the one after it takes the slot
const nxt = await p.evaluate(() => { const c = window.__shelf.courses, a = c.list().filter((x) => c.progress(x.id).state === 'go').sort((x, y) => (y.touched || 0) - (x.touched || 0))[0], pr = c.progress(a.id), it = c.items(a.id); return { first: pr.next.id, second: it[pr.notch + 1].id, total: pr.total, notch: pr.notch }; });
await openMed(p);
ok(await p.locator('.row[data-act="ep-play"]').first().getAttribute('data-v') === nxt.first, 'T2 the course row starts as the course\'s next episode');
await p.evaluate((id) => window.__shelf.handleText('https://youtu.be/' + id), nxt.first); await p.waitForTimeout(1500);
await p.evaluate(() => window.__fake.advance(60)); await p.waitForTimeout(1200);
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await intoSec(p, nxt.first, 'Breaking Points');
await openMed(p);
ok(await p.locator('.row[data-act="ep-play"]').first().getAttribute('data-v') === nxt.second && new RegExp((nxt.notch + 2) + ' of ' + nxt.total).test(await p.locator('.row[data-act="ep-play"]').first().locator('small').textContent()) && (await p.locator('#pk2').getAttribute('data-e')) !== null, 'T2 when a top row is that same episode, the course row shows the next one instead');
await ctx.close();

console.log('\n== H YouTube history page');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
const many = [{ id: 'shortshort1', title: 'A Short', author: 'Shorty', t: 3, short: true }];
for (let i = 0; i < 16; i++) many.push({ id: 'hist' + String(i).padStart(7, '0'), title: 'History video ' + (i + 1), author: i % 2 ? 'Channel B' : 'Channel A', t: i === 0 ? 750 : i === 1 ? undefined : 100 + i, dur: 2710, pct: i === 1 ? 99 : undefined });
many.splice(3, 0, { id: 'hashshort01', title: 'Funny #shorts', author: 'Shorty', t: 1, dur: 500 });
await p.evaluate((h) => { window.__hist = { html: h }; window.__devCalls.length = 0; }, histPage(many));
await p.locator('#ytLast .tx').click(); await p.waitForTimeout(500);
ok(await p.locator('#page .top h1').textContent() === 'YouTube history' && /Videos only, no Shorts/.test(await p.locator('#page .top .meta').textContent()) && await p.locator('#todayBtn[aria-current="page"]').count() === 1, 'H tapping the text of Last in YouTube opens the YouTube history page (Today tab)');
ok((await devCalls()).some((c) => c.startsWith('youtubeGet:https://www.youtube.com/feed/history')), 'H opening it reads the history again');
const hrows = await p.locator('#page .item').count(), htitles = await p.locator('#page .item .t').allTextContents();
ok(await p.locator('#page > .item, #page .item').first().isVisible() && htitles.length === 16 && !htitles.some((t) => /Short/.test(t)), 'H it lists the 16 videos, no Shorts (' + htitles.length + ')');
ok(await p.locator('#page details.fold:not([open]) .item').count() === 4 && /More · 4/.test(await p.locator('#page details.fold summary').textContent()), 'H twelve show, the other four sit under More');
const r0 = await p.locator('#page .item').first();
ok(/History video 1/.test(await r0.textContent()) && /Channel A/.test(await r0.textContent()) && /at 12:30 \/ 45:10/.test(await r0.locator('.meta').textContent()) && /width:27/.test(await r0.locator('.pr i').getAttribute('style')) && (await r0.locator('img').getAttribute('src')) === 'https://i.ytimg.com/vi/hist0000000/mqdefault.jpg', 'H a row has thumbnail, channel, title, spot and a progress bar: ' + await r0.locator('.meta').textContent());
ok(/watched/.test(await p.locator('#page .item').nth(1).locator('.meta').textContent()) && await p.locator('#page .item').nth(1).evaluate((e) => e.classList.contains('watched')), 'H a finished one says watched');
await p.locator('#page .item').nth(0).click(); await p.waitForTimeout(1500);
ok(await shelf(p, () => window.__lastId === 'hist0000000' && Math.abs(window.__lastStart - 747) < 1), 'H tapping a row plays it in Shelf from YouTube\'s spot (12:30, 3 s back)');
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
ok(await p.locator('#page .top h1').textContent() === 'YouTube history', 'H closing the video leaves you on the history page');
await p.locator('#page .item').nth(1).click(); await p.waitForTimeout(1500);
ok(await shelf(p, () => window.__lastId === 'hist0000001' && window.__lastStart === 0), 'H a watched one plays from the start');
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await p.evaluate((h) => { window.__devCalls.length = 0; window.__hist = { html: h }; }, histPage([{ id: 'newestnewe1', title: 'Brand new video', author: 'Z', t: 10, dur: 900, pct: 1 }].concat(many.slice(1, 4))));
await p.locator('#page [data-act="yt-hist-refresh"]').click(); await p.waitForTimeout(500);
ok((await devCalls()).some((c) => c.startsWith('youtubeGet:https://www.youtube.com/feed/history')) && /Brand new video/.test(await p.locator('#page .item').first().textContent()), 'H the refresh button reads the history and redraws the page');
ok(await shelf(p, () => JSON.parse(localStorage.getItem('shelf.ythist')).length) === 3 && await shelf(p, () => JSON.parse(localStorage.getItem('shelf.lastyt')).id) === 'newestnewe1', 'H the list is kept for the next launch (shelf.ythist), and shelf.lastyt stays the newest');
await p.evaluate(() => { window.__hist = { status: 302, data: '', signedIn: true, host: 'accounts.google.com' }; window.__refresh = { signedIn: false }; window.__shelf.healAgain(); });
await p.locator('#page [data-act="yt-hist-refresh"]').click(); await p.waitForTimeout(600);
ok(/signed Shelf out/.test(await p.locator('#page .pnote').textContent()) && await p.locator('#page [data-act="yt-resign"]').count() === 1, 'H signed out: one plain sentence and a Sign in again button');
await p.evaluate(() => { window.__ytCalls.length = 0; }); await p.locator('#page [data-act="yt-resign"]').click(); await p.waitForTimeout(300);
ok(await shelf(p, () => window.__ytCalls.join(',')) === 'signIn', 'H Sign in again does the existing sign-in');
await ctx.close();

console.log('\n== H2 History: empty page, and fresher sync');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
await shelf(p, () => window.__shelf.push({ name: 'ythist' })); await p.waitForTimeout(200);
ok(/Nothing here yet/.test(await p.locator('#page .pnote').textContent()) && await p.locator('#page .item').count() === 0, 'H2 no history yet: one plain sentence');
await p.locator('#page [data-act="back"]').click(); await p.waitForTimeout(300);
const skew = (ms) => p.evaluate((ms) => { if (!window.__realNow) { window.__realNow = Date.now; window.__off = 0; Date.now = () => window.__realNow() + window.__off; } window.__off += ms; }, ms);
const histReads = async () => (await devCalls()).filter((c) => c.startsWith('youtubeGet:https://www.youtube.com/feed/history')).length;
await p.evaluate((h) => { window.__hist = { html: h }; }, HIST);
await skew(120000); await p.evaluate(() => { window.__devCalls.length = 0; });
await p.evaluate(() => window.__shelf.handleText('https://youtu.be/dQw4w9WgXcQ')); await p.waitForTimeout(1200);
await p.evaluate(() => { window.__devCalls.length = 0; });
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
ok(await histReads() >= 1, 'H2 closing the video player reads the history again');
await p.evaluate(() => { window.__devCalls.length = 0; });
await p.evaluate(() => window.__shelf.handleText('https://youtu.be/M7lc1UVf-VE')); await p.waitForTimeout(1200);
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await p.waitForTimeout(100);
ok(await histReads() === 0, 'H2 a second close within 30 s doesn\'t read it again (the throttle holds)');
await p.locator('.band.c2 .hd .tm').click().catch(() => {}); await p.waitForTimeout(300);
if (!(await p.locator('#page').isVisible())) { await p.locator('.band.c2 .tg').click(); await p.waitForTimeout(100); await p.locator('.band.c2 .hd .tm').click(); await p.waitForTimeout(300); }
await skew(120000); await p.evaluate(() => { window.__devCalls.length = 0; });
await p.locator('#todayBtn').click(); await p.waitForTimeout(500);
ok(await histReads() >= 1 && await p.locator('#page').isHidden(), 'H2 coming back to Today reads the history again');
await p.locator('.band.c2 .hd .tm').click(); await p.waitForTimeout(300);
await skew(120000); await p.evaluate(() => { window.__devCalls.length = 0; });
await p.locator('#page [data-act="back"]').click(); await p.waitForTimeout(500);
ok(await histReads() >= 1, 'H2 Back to Today reads the history again too');
await ctx.close();
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: false } }));
await settle(p);
await shelf(p, () => window.__shelf.push({ name: 'ythist' })); await p.waitForTimeout(200);
ok(/shows in the Shelf app/.test(await p.locator('#page .pnote').textContent()), 'H2 in a plain browser the page says it shows in the Shelf app');
await ctx.close();

console.log('\n== U Channel and section pages: one list in date order, nothing missing');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13 } }));
await settle(p);
await p.locator('.band.c2 .tg').click(); await p.waitForTimeout(100);
await p.locator('.band.c2 .chl button', { hasText: 'Breaking Points' }).click(); await p.waitForTimeout(300);
const bpId = await shelf(p, () => window.__shelf.stack[0].id);
ok(await p.locator('#page .subh').count() === 1 && await p.locator('#page .item').count() === 3 && !/Keep going/.test(await p.locator('#page').textContent()), 'U nothing started: just the one dated list, no Keep going');
await p.locator('#page .item', { hasText: 'Polling Mess' }).click(); await p.waitForTimeout(1500);
await p.evaluate(() => window.__fake.advance(120)); await p.waitForTimeout(1200);
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await p.locator('#page .item', { hasText: 'Krystal and Saagar' }).click(); await p.waitForTimeout(1500);
await shelf(p, () => { const v = window.__shelf.videos[window.__shelf.current]; v.done = true; v.t = v.dur || 600; });
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
let subs = await p.locator('#page .subh').allTextContents(), titles = await p.locator('#page .item .t').allTextContents();
ok(/Keep going/.test(subs[0]) && /Polling Mess/.test(titles[0]) && /Videos/.test(subs[1]), 'U a half-played video is under "Keep going" at the top: ' + subs.join(' | '));
ok(titles.length === 4 && /Krystal/.test(titles[1]) && /Full Show/.test(titles[2]) && /Polling Mess/.test(titles[3]) && /Videos.*3/.test(subs[1]), 'U below it, all 3 videos in date order, the started one in its dated place: ' + titles.join(' | '));
const wRow = p.locator('#page .item', { hasText: 'Krystal and Saagar' });
ok(await wRow.evaluate((e) => e.classList.contains('watched')) && /watched/.test(await wRow.locator('.meta').textContent()) && await p.locator('#page .fold').filter({ hasText: 'Watched' }).count() === 0, 'U the watched video stays in its place, greyed and marked watched, with no Watched fold');
// started videos of this channel that the feed no longer lists, newest play first, at most three, nothing older than 30 days
await shelf(p, (id) => {
  const V = window.__shelf.videos, now = Date.now(), mk = (k, ago) => { V['offfeed000' + k] = { id: 'offfeed000' + k, title: 'Older upload ' + k, author: 'Breaking Points', channelId: id, t: 100, dur: 900, added: now - 50 * 864e5, updated: now - ago, done: false }; };
  mk(1, 3600e3); mk(2, 2 * 864e5); mk(3, 5 * 864e5); mk(4, 40 * 864e5);
}, bpId);
await p.locator('#page [data-act="back"]').click(); await p.waitForTimeout(200);
await p.locator('.band.c2 .chl button', { hasText: 'Breaking Points' }).click(); await p.waitForTimeout(300);
subs = await p.locator('#page .subh').allTextContents(); titles = await p.locator('#page .item .t').allTextContents();
ok(/Keep going\s*3/.test(subs[0]) && /Polling Mess/.test(titles[0]) && /Older upload 1/.test(titles[1]) && /Older upload 2/.test(titles[2]) && !titles.slice(0, 3).some((t) => /Older upload 4/.test(t)), 'U Keep going also takes this channel\'s started videos that left the feed: three at most, last played first: ' + titles.slice(0, 3).join(' | '));
ok(!titles.some((t) => /Older upload 4/.test(t)), 'U one not played for 40 days stays out');
// the section page: date order only, Keep going on top, the first 12 then "Older · N"
await p.locator('#page [data-act="back"]').click(); await p.waitForTimeout(200);
await p.locator('.band.c2 .hd .tm').click(); await p.waitForTimeout(300);
await shelf(p, (id) => { const V = window.__shelf.videos, now = Date.now(); for (let k = 5; k < 12; k++) V['offfeed000' + (k < 10 ? '0' : '') + k] = { id: 'offfeed000' + (k < 10 ? '0' : '') + k, title: 'Filler ' + k, author: 'Breaking Points', channelId: id, t: 100, dur: 900, added: now - (60 + k) * 864e5, updated: now - k * 3600e3, done: false }; }, bpId);
await p.locator('#page [data-act="back"]').click(); await p.waitForTimeout(200);
await p.locator('.band.c2 .hd .tm').click(); await p.waitForTimeout(300);
subs = await p.locator('#page .subh').allTextContents(); titles = await p.locator('#page .item .t').allTextContents();
const nMain = await p.locator('#page .item').count(), nOld = await p.locator('#page details.fold:not([open]) .item').count();
ok(/Keep going/.test(subs[0]) && /Latest/.test(subs[1]) && /Older · \d+/.test(await p.locator('#page details.fold summary').first().textContent()) && nOld > 0, 'U the section page has Keep going, Latest (12 shown) and one Older fold: ' + subs.join(' | ').replace(/\s+/g, ' '));
ok(!/Older upload|Filler|Polling Mess/.test(titles[3]), 'U the dated list is not floated by started: the newest comes first (' + titles[3] + ')');
ok(await p.locator('#page .fold').filter({ hasText: 'Watched' }).count() === 0, 'U the section page has no Watched fold either');
await ctx.close();

console.log('\n== V Today bands: at most one in-progress row, played this week, plus new uploads');
({ ctx, p } = await appPage({ fakes: { fresh: true }, shell: { hour: 13 } }));
await settle(p);
await p.evaluate(() => window.__shelf.refreshAll(true)); await settle(p);
await p.locator('.band.c1 .tg').click(); await p.waitForTimeout(150);
// The course row (Up next) is the band's first row when a course is on the go; the others are counted without it
const medRows = async () => { const o = await p.locator('.band.c1 ul li:not(:has(.row[data-act="ep-play"]))'); return { n: await o.count(), course: await p.locator('.band.c1 .row[data-act="ep-play"]').count(), t: (await o.allTextContents()).map((x) => x.replace(/\s+/g, ' ')), more: await p.locator('.band.c1 .more').allTextContents() }; };
let mr = await medRows();
ok(mr.course === 1 && mr.n === 2 && mr.t.every((x) => /NEW/.test(x)) && mr.more.length === 1 && /\+1 more in Medicine/.test(mr.more[0]), 'V Medicine: the course row, two new uploads, and "+1 more" for the third: ' + mr.t.join(' | ') + ' / ' + mr.more.join(','));
const abId = await shelf(p, () => {
  const s = window.__shelf.lib.sources().find((x) => x.name === 'Dirty Medicine'), it = window.__shelf.lib.items(s.id).find((x) => /Acid-Base/.test(x.title));
  window.__shelf.videos[it.id] = { id: it.id, title: it.title, author: s.name, channelId: s.id, t: 92, dur: 600, added: it.published, updated: Date.now() - 3600e3, done: false };
  window.__shelf.renderHome(); return it.id;
});
mr = await medRows();
ok(mr.course === 1 && mr.n === 2 && /Acid-Base/.test(mr.t[0]) && !/NEW/.test(mr.t[0]) && /NEW/.test(mr.t[1]) && mr.more.length === 1 && /\+2 more in Medicine/.test(mr.more[0]), 'V after the course row, what you played last is the first row, then the newest upload: "+2 more in Medicine" counts only the new ones left out: ' + mr.t.join(' | ') + ' / ' + mr.more.join(','));
const bsnap = await shelf(p, () => window.__shelf.watchSnap().sections.find((s) => s.name === 'Medicine'));
ok(/Acid-Base/.test(bsnap.items[0].title) && bsnap.items.filter((i) => !i.isNew).length === 1 && bsnap.more === 0, 'V the watch snapshot follows the same rule: ' + bsnap.items.map((i) => i.title.slice(0, 12)).join(' | ') + ' more ' + bsnap.more);
// A second, older half-played one never shows; and the first one goes stale after a week
await shelf(p, () => { const V = window.__shelf.videos; V.stalestale01 = { id: 'stalestale01', title: 'Half-played long ago', author: 'Mehlman Medical', t: 200, dur: 900, added: Date.now() - 30 * 864e5, updated: Date.now() - 20 * 864e5, done: false }; });
await shelf(p, () => window.__shelf.renderHome());
mr = await medRows();
ok(!mr.t.some((x) => /long ago/.test(x)), 'V an old half-played item (20 days) never shows on Today');
await shelf(p, (id) => { window.__shelf.videos[id].updated = Date.now() - 8 * 864e5; window.__shelf.renderHome(); }, abId);
mr = await medRows();
ok(mr.n === 2 && mr.t.every((x) => /NEW/.test(x)) && !mr.t.some((x) => /Acid-Base/.test(x)), 'V played 8 days ago: it drops out of the band, only new uploads remain');
await ctx.close();


console.log('\n== W Video or podcast, both ways');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
await p.locator('.band.c3 .hd .tm').click();
await p.locator('#page .item', { hasText: 'Rome' }).click(); await p.waitForTimeout(1200);
const romeG = await shelf(p, () => window.__shelf.engine.state().episode.guid);
ok(await p.locator('#nVid').isVisible() && (await p.locator('#nVid').textContent()).trim() === 'Video' && await p.locator('#nYt').isVisible(), 'W the podcast player has a Video button beside YouTube ↗');
const vb = await p.locator('#nVid').boundingBox(), yb = await p.locator('#nYt').boundingBox();
ok(vb && yb && Math.abs(vb.height - yb.height) < 3 && Math.abs(vb.y - yb.y) < 3, 'W same visual weight (' + Math.round(vb.height) + ' vs ' + Math.round(yb.height) + ' high)');
// still looking: says so, then goes by itself when the video is found
await shelf(p, (g) => { window.__shelf.podYt[g] = { busy: true, at: Date.now() }; window.__shelf.engine.seek(20); }, romeG);
await p.locator('#nVid').click(); await p.waitForTimeout(300);
ok(/Finding video/.test(await p.locator('#nVid').textContent()) && await p.locator('#vsheet.open').count() === 0, 'W while the lookup runs the button says "Finding video…"');
await shelf(p, (g) => { const c = window.__shelf.podYt[g]; c.busy = false; c.id = 'abcdefghijk'; }, romeG);
await p.waitForFunction(() => document.querySelector('#vsheet.open'), null, { timeout: 5000 }).catch(() => {});
await p.waitForTimeout(1200);
const w1 = await shelf(p, (g) => ({ rec: window.__shelf.audio[g], v: window.__shelf.videos.abcdefghijk, paused: document.querySelector('#audio').paused, timer: window.__shelf.engine.state().timer, id: window.__lastId, start: window.__lastStart }), romeG);
ok(await p.locator('#vsheet.open').count() === 1 && w1.id === 'abcdefghijk' && Math.abs(w1.start - 17) <= 3 && w1.paused, 'W found: the video opens in Shelf at the podcast\'s spot and the podcast pauses (start ' + w1.start + ')');
ok(w1.rec.yt === 'abcdefghijk' && w1.rec.as === 'video' && !w1.rec.video && w1.v.ep === romeG, 'W the pairing is remembered both ways without making the video the main record (yt/as on the episode, ep on the video)');
// the video's place moves the episode's place
await p.evaluate(() => window.__fake.advance(40)); await p.waitForTimeout(1300);
await shelf(p, () => window.__shelf.capture(true));
const w2 = await shelf(p, (g) => ({ rt: window.__shelf.audio[g].t, vt: window.__shelf.videos.abcdefghijk.t, dur: window.__shelf.audio[g].dur }), romeG);
ok(w2.vt > 50 && Math.abs(w2.rt - w2.vt) < 1 && w2.dur > 0, 'W while the video plays, the episode\'s place follows it (' + Math.round(w2.rt) + ' = ' + Math.round(w2.vt) + ', length kept at ' + w2.dur + ')');
// one truth in the lists: the episode stands for both
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(500);
await p.locator('#todayBtn').click().catch(() => {}); await p.waitForTimeout(300);
const w3 = await shelf(p, () => ({ cont: document.querySelector('#pk1T').textContent, pasted: document.querySelector('.band.c0 .tm') && document.querySelector('.band.c0 .tm').textContent, sleepRows: Array.from(document.querySelectorAll('.band.c3 li')).filter((e) => /Rome/.test(e.textContent)).length }));
ok(/Rome/.test(w3.cont) && /^0/.test(w3.pasted || '') && w3.sleepRows <= 1, 'W Today shows the episode once (Continue), and its video is not listed again (Pasted ' + w3.pasted + ')');
// Last in YouTube never repeats the video that is Continue's twin
await p.evaluate((h) => { window.__hist = { html: h }; window.__shelf.refreshLastYT(true); }, histPage([{ id: 'abcdefghijk', title: 'Rome: The Fall of the Western Empire', author: 'Fall of Civilizations', t: 300 }, { id: 'eeeeeeeeeee', title: 'PLAGUE Leaks', author: 'Breaking Points', t: 893 }])); await p.waitForTimeout(400);
ok(/PLAGUE/.test(await p.locator('#ytLastT').textContent()), 'W Last in YouTube skips the twin video of the Continue episode: ' + await p.locator('#ytLastT').textContent());
// opening that episode from a list opens the video, at the episode's spot
await p.locator('#pk1').click(); await p.waitForTimeout(1500);
const w4 = await shelf(p, (g) => ({ id: window.__lastId, start: window.__lastStart, rt: window.__shelf.audio[g].t, sheet: !!document.querySelector('#nsheet.open') }), romeG);
ok(await p.locator('#vsheet.open').count() === 1 && w4.id === 'abcdefghijk' && Math.abs(w4.start - (w4.rt - 3)) <= 4 && !w4.sheet, 'W opening the episode (as=video) from Continue plays its video at the episode\'s spot, not the podcast player (' + w4.start + ' vs ' + Math.round(w4.rt) + ')');
// Listen goes straight back to the episode at the video's spot, no directory lookup
await p.evaluate(() => window.__fake.advance(10)); await p.waitForTimeout(1300);
await shelf(p, () => window.__shelf.capture(true));
const vAt = await shelf(p, () => window.__shelf.videos.abcdefghijk.t), callsBefore = await shelf(p, () => window.__httpCalls.length);
ok(await p.locator('#vListen').isVisible(), 'W Listen is on the video that came from an episode');
await p.locator('#vListen').click(); await p.waitForTimeout(900);
const w5 = await shelf(p, (g) => ({ st: window.__shelf.engine.state(), as: window.__shelf.audio[g].as, cur: window.__shelf.current, calls: window.__httpCalls.slice(0).length }), romeG);
ok(await p.locator('#nsheet.open').count() === 1 && w5.st.episode.guid === romeG && Math.abs(w5.st.t - vAt) < 6 && w5.as === 'audio' && !w5.cur, 'W Listen: back to the podcast at the video\'s spot (' + Math.round(w5.st.t) + ' vs ' + Math.round(vAt) + '), episode marked as audio');
ok(w5.calls === callsBefore, 'W no directory lookup for that (' + (w5.calls - callsBefore) + ' new requests)');
await p.locator('[data-act="close-night"]').click(); await p.waitForTimeout(200);
await ctx.close();

console.log('\n== W2 No video found');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
await p.locator('.band.c3 .hd .tm').click();
await p.locator('#page .item', { hasText: 'Rome' }).click(); await p.waitForTimeout(1200);
const romeG2 = await shelf(p, () => window.__shelf.engine.state().episode.guid);
await shelf(p, (g) => { window.__shelf.podYt[g] = { id: '', at: Date.now() }; }, romeG2);
await p.locator('#nVid').click(); await p.waitForTimeout(300);
ok(/Shelf found no video of this episode on YouTube/.test(await p.locator('#toast').textContent()) && await p.locator('#toast button', { hasText: 'Search' }).count() === 1 && await p.locator('#vsheet.open').count() === 0 && !(await p.evaluate(() => document.querySelector('#audio').paused)), 'W2 not found: a toast with a Search action, the podcast keeps playing');
await p.locator('#toast button', { hasText: 'Search' }).click(); await p.waitForTimeout(1500);
ok(await shelf(p, () => window.__shelf.stack[window.__shelf.stack.length - 1].name) === 'search' && /Fall of Civilizations Podcast Rome/.test(await p.locator('#sq').inputValue()) && await p.locator('#nsheet.open').count() === 0 && (await p.locator('#page .item').count() > 0 || /Searching|No results/.test(await p.locator('#page').textContent())), 'W2 Search opens Shelf\'s own Search page with the podcast name and title already run: ' + await p.locator('#sq').inputValue());
await ctx.close();

console.log('\n== W3 Which video is it');
const vq = { mode: 'guess' };
const openRome = async (pg) => { await pg.locator('.band.c3 .hd .tm').click(); await pg.locator('#page .item', { hasText: 'Rome' }).click(); await pg.waitForTimeout(1200); return shelf(pg, () => window.__shelf.engine.state().episode.guid); };
const lookupDone = (pg, g) => pg.waitForFunction((g) => { const c = window.__shelf.podYt[g]; return c && !c.busy; }, g, { timeout: 6000 }).catch(() => {});
const resultCalls = (pg) => shelf(pg, () => window.__httpCalls.filter((c) => /youtube\.com\/results\?search_query=Fall/.test(c.url)).length);
({ ctx, p } = await appPage({ fakes: { fresh: false, vq }, shell: { hour: 13, device: true } }));
await settle(p);
const vidG = await openRome(p);
await lookupDone(p, vidG);
const found3 = await shelf(p, (g) => window.__shelf.podYt[g], vidG);
ok(found3.id === 'guessedvid1' && found3.guess === true && found3.list.length === 2, 'W3 a joint video with another title is found through the show card, as a guess, with a list kept: ' + JSON.stringify(found3));
const searches0 = await resultCalls(p);
await shelf(p, () => window.__shelf.engine.seek(20));
await p.locator('#nVid').click(); await p.waitForTimeout(1500);
const g1 = await shelf(p, (g) => ({ id: window.__lastId, start: window.__lastStart, rec: window.__shelf.audio[g], vep: window.__shelf.videos.guessedvid1 && window.__shelf.videos.guessedvid1.ep, toast: document.querySelector('#toast').textContent }), vidG);
ok(await p.locator('#vsheet.open').count() === 1 && g1.id === 'guessedvid1' && Math.abs(g1.start - 17) <= 3 && g1.rec.ytg === 1 && g1.vep === vidG, 'W3 a guessed video opens at the same spot and is marked as a guess (start ' + g1.start + ')');
ok(/Playing “A Wholly Different Title”\. Not this episode\?/.test(g1.toast) && await p.locator('#toast button', { hasText: 'Pick another' }).count() === 1, 'W3 the toast names the video and offers Pick another: ' + g1.toast);
await p.locator('#toast button', { hasText: 'Pick another' }).click(); await p.waitForTimeout(300);
ok(await p.locator('#twinDlg[open]').count() === 1 && (await p.locator('#twinH').textContent()) === 'Which video is it?' && await p.locator('#twinBody [data-act="podvid-pick"]').count() === 2 && await p.locator('#twinBody [data-act="podvid-search"]').count() === 1 && /Pick it once/.test(await p.locator('#twinBody p').first().textContent()), 'W3 Pick another opens the list: two videos and None of these');
ok(/Some Other Channel/.test(await p.locator('#twinBody [data-act="podvid-pick"]').nth(1).textContent()) && /3:47:00|3:47/.test(await p.locator('#twinBody [data-act="podvid-pick"]').nth(1).textContent()), 'W3 each choice shows its channel and length');
await p.locator('#twinBody [data-act="podvid-pick"]', { hasText: 'Another Long Documentary' }).click(); await p.waitForTimeout(1500);
const g2 = await shelf(p, (g) => ({ id: window.__lastId, start: window.__lastStart, rec: window.__shelf.audio[g], old: window.__shelf.videos.guessedvid1, nu: window.__shelf.videos.otherchan01, saved: JSON.parse(localStorage.getItem('shelf.podyt2'))[g] }), vidG);
ok(await p.locator('#twinDlg[open]').count() === 0 && await p.locator('#vsheet.open').count() === 1 && g2.id === 'otherchan01' && g2.rec.yt === 'otherchan01' && !g2.rec.ytg && g2.nu.ep === vidG, 'W3 the pick opens that video and the episode points at it, no longer a guess');
ok(!g2.old, 'W3 the wrongly guessed video, made by the guess, is gone (no wrong title left as a started video)');
ok(g2.saved.id === 'otherchan01' && g2.saved.guess === false, 'W3 the pick is remembered: ' + JSON.stringify({ id: g2.saved.id, guess: g2.saved.guess }));
await p.locator('#vListen').click(); await p.waitForTimeout(900);
const searches1 = await resultCalls(p);
await p.locator('#nVid').click(); await p.waitForTimeout(1500);
ok(await p.locator('#vsheet.open').count() === 1 && await shelf(p, () => window.__lastId) === 'otherchan01' && await p.locator('#twinDlg[open]').count() === 0 && !/show/.test(await p.locator('#toast').getAttribute('class')) && await resultCalls(p) === searches1 && searches1 === searches0, 'W3 a second tap on Video opens the picked video straight away: no list, no toast, no new search');
await ctx.close();

// a failed search says so, and Try again searches at once
vq.mode = 'fail';
({ ctx, p } = await appPage({ fakes: { fresh: false, vq }, shell: { hour: 13, device: true } }));
await settle(p);
const failG = await openRome(p);
await lookupDone(p, failG);
await p.locator('#nVid').click(); await p.waitForTimeout(400);
ok(/Couldn't reach YouTube to look for this episode's video\./.test(await p.locator('#toast').textContent()) && await p.locator('#toast button', { hasText: 'Try again' }).count() === 1 && await p.locator('#vsheet.open').count() === 0, 'W3 a failed search says so and offers Try again');
ok(await shelf(p, () => localStorage.getItem('shelf.podyt2')) === null, 'W3 a failed search is not remembered as a miss');
const failCalls = await resultCalls(p);
vq.mode = 'guess';
await p.locator('#toast button', { hasText: 'Try again' }).click(); await p.waitForTimeout(2000);
ok(await resultCalls(p) === failCalls + 1 && await p.locator('#vsheet.open').count() === 1 && await shelf(p, () => window.__lastId) === 'guessedvid1', 'W3 Try again searches at once and the video opens');
await ctx.close();

// an old miss saved by the broken search is forgotten at load, and the lookup runs again
vq.mode = 'guess';
({ ctx, p } = await appPage({ fakes: { fresh: false, vq }, shell: { hour: 13, device: true } }));
await settle(p);
await ctx.addInitScript((g) => { try { localStorage.setItem('shelf.podyt', JSON.stringify({ [g]: { id: '', at: Date.now() } })); } catch (e) {} }, vidG);
await p.reload(); await settle(p);
ok(await shelf(p, () => localStorage.getItem('shelf.podyt')) === null, 'W3 the old shelf.podyt key is gone after load');
await openRome(p); await lookupDone(p, vidG);
ok(await resultCalls(p) === 1 && await shelf(p, (g) => window.__shelf.podYt[g].id, vidG) === 'guessedvid1', 'W3 the old miss does not hold: the episode is looked up again and found');
await ctx.close();

// a guess with no other choice still has a way out (Search); None of these lets a guess go
vq.mode = 'single';
({ ctx, p } = await appPage({ fakes: { fresh: false, vq }, shell: { hour: 13, device: true } }));
await settle(p);
const oneG = await openRome(p);
await lookupDone(p, oneG);
await p.locator('#nVid').click(); await p.waitForTimeout(1500);
ok(await p.locator('#vsheet.open').count() === 1 && /Not this episode\?/.test(await p.locator('#toast').textContent()) && await p.locator('#toast button', { hasText: 'Search' }).count() === 1 && await p.locator('#toast button', { hasText: 'Pick another' }).count() === 0, 'W3 a guess with no other choice offers Search instead of Pick another');
await p.locator('#toast button', { hasText: 'Search' }).click(); await p.waitForTimeout(1200);
ok(await shelf(p, () => window.__shelf.stack[window.__shelf.stack.length - 1].name) === 'search', 'W3 that Search opens Shelf\'s Search');
await ctx.close();

// several possible videos and no sure one: a list to pick from once; None of these goes to Shelf's own Search
vq.mode = 'many';
({ ctx, p } = await appPage({ fakes: { fresh: false, vq }, shell: { hour: 13, device: true } }));
await settle(p);
const manyG = await openRome(p);
await lookupDone(p, manyG);
await p.locator('#nVid').click(); await p.waitForTimeout(400);
ok(await p.locator('#twinDlg[open]').count() === 1 && await p.locator('#twinBody [data-act="podvid-pick"]').count() === 2 && await p.locator('#vsheet.open').count() === 0 && !(await p.evaluate(() => document.querySelector('#audio').paused)), 'W3 not sure which of two: the list opens with nothing playing in Shelf yet, the podcast keeps going');
await p.locator('#twinBody [data-act="podvid-search"]').click(); await p.waitForTimeout(1500);
ok(await p.locator('#twinDlg[open]').count() === 0 && await shelf(p, () => window.__shelf.stack[window.__shelf.stack.length - 1].name) === 'search' && /Fall of Civilizations Podcast Rome/.test(await p.locator('#sq').inputValue()), 'W3 None of these opens Shelf\'s Search with the text: ' + await p.locator('#sq').inputValue());
await ctx.close();

console.log('\n== Z Top three rows, the course row and a show listed twice');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
await p.locator('.band.c3 .hd .tm').click();
await p.locator('#page .item', { hasText: 'Rome' }).click(); await p.waitForTimeout(1200);
await shelf(p, () => window.__shelf.engine.seek(90)); await p.waitForTimeout(1500);
await p.locator('[data-act="close-night"]').click();
await p.locator('[data-act="back"]').click(); await p.waitForTimeout(150);
await p.locator('#todayBtn').click(); await p.waitForTimeout(150);
await p.evaluate(() => window.__shelf.engine.pause()); await p.waitForTimeout(300);
await p.evaluate(() => window.__shelf.handleText('https://youtu.be/dQw4w9WgXcQ')); await p.waitForTimeout(1500);
await p.evaluate(() => window.__fake.advance(100)); await p.waitForTimeout(1200);
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await intoSec(p, 'dQw4w9WgXcQ', 'Breaking Points');
const before2 = [await p.locator('#pk1T').textContent(), await p.locator('#pk2T').textContent()];
await p.evaluate(() => window.__shelf.handleText('https://youtu.be/M7lc1UVf-VE')); await p.waitForTimeout(1500);
await p.evaluate(() => window.__fake.advance(100)); await p.waitForTimeout(1200);
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await intoSec(p, 'M7lc1UVf-VE', 'Dirty Medicine');
ok(before2[0] === await p.locator('#pk1T').textContent() && before2[1] === await p.locator('#pk2T').textContent(), 'Z a Medicine video changes neither the Sleep nor the Entertainment row');
await p.evaluate((h) => { window.__hist = { html: h }; window.__shelf.refreshLastYT(true); }, histPage([{ id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', author: 'Rick', t: 140, dur: 213, pct: 65 }, { id: 'eeeeeeeeeee', title: 'PLAGUE Leaks From KNOWN Lab', author: 'Breaking Points', t: 893, dur: 2710, pct: 33 }])); await p.waitForTimeout(400);
const zrows = await p.evaluate(() => ['#ytLast', '#pk1', '#pk2'].map((q) => { const e = document.querySelector(q); return { y: e.getBoundingClientRect().top, k: e.querySelector('.k').textContent, t: e.querySelector('b').textContent }; }));
ok(zrows[0].y < zrows[1].y && zrows[1].y < zrows[2].y && /^Last in YouTube/.test(zrows[0].k) && /^Sleep · /.test(zrows[1].k) && /Rome/.test(zrows[1].t) && /at 1:\d\d/.test(zrows[1].t) && /^Entertainment · Breaking Points/.test(zrows[2].k) && /at \d+:\d\d/.test(zrows[2].t), 'Z after use the rows read ' + zrows.map((r) => r.k + ' / ' + r.t).join(' | '));
ok(/PLAGUE/.test(zrows[0].t) && !/Never Gonna/.test(zrows[0].t), 'Z Last in YouTube skips the video that is already the Entertainment row (it is first in the history): ' + zrows[0].t);
const snapKinds = await shelf(p, () => window.__shelf.watchSnap().pick.map((x) => x.kind));
ok(snapKinds.join(',') === 'lastyt,bedtime,continue,upnext', 'Z the watch snapshot\'s pick kinds are in the order ' + snapKinds.join(','));
await openMed(p);
const firstIsCourse = await p.evaluate(() => { const b = document.querySelector('[data-act="toggle-band"][data-id="med"]').closest('section'); const r = b.querySelector('ul li:first-child .row'); return !!r && r.getAttribute('data-act') === 'ep-play'; });
const cv = await p.locator('.row[data-act="ep-play"]').first().getAttribute('data-v');
await p.locator('.row[data-act="ep-play"]').first().click(); await p.waitForTimeout(1500);
ok(firstIsCourse && await shelf(p, () => window.__lastId) === cv && await p.locator('#vsheet.open').count() === 1 && await p.locator('#cont, #next').count() === 0, 'Z the course row is the first row of the open Medicine band and plays the next episode (' + cv + ')');
await ctx.close();

({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
const entTm = () => p.locator('[data-act="toggle-band"][data-id="ent"]').locator('xpath=ancestor::section[1]').locator('.tm').textContent();
const entOpen = async () => { if (!(await p.locator('[data-act="toggle-band"][data-id="ent"]').getAttribute('aria-expanded') === 'true')) { await p.locator('[data-act="toggle-band"][data-id="ent"]').click(); await p.waitForTimeout(150); } };
await entOpen();
const entBefore = await entTm();
await p.evaluate(() => window.__shelf.lib.add('https://feeds.example.com/ezra', 'ent').then(() => window.__shelf.renderAll()));
await p.waitForTimeout(300);
const ezraChans = () => p.locator('.chl button', { hasText: 'The Ezra Klein Show' }).count();
const dupOk = await ezraChans() === 1 && await entTm() === entBefore;
await p.locator('.chl button', { hasText: 'The Ezra Klein Show' }).click(); await p.waitForTimeout(300);
const alsoBtn = p.locator('#page .more.quiet', { hasText: 'Also here as a podcast' });
const hasAlso = await alsoBtn.count() === 1 && /episodes/.test(await alsoBtn.textContent());
await alsoBtn.click(); await p.waitForTimeout(300);
ok(dupOk && hasAlso && /Podcast/.test(await p.locator('#page .top').textContent()), 'Z a show listed twice: Today lists it once, the new count is the channel\'s alone (' + entBefore + '), the channel\'s page offers "Also here as a podcast" and it opens the podcast\'s page');
await p.locator('#todayBtn').click().catch(() => {}); await p.waitForTimeout(150);
await p.locator('.band [data-act="open-section"][data-id="ent"]').first().click(); await p.waitForTimeout(300);
ok(await p.locator('#page .chrow', { hasText: 'The Ezra Klein Show' }).count() === 1, 'Z the section page\'s Channels fold lists the show once');
// a private podcast of the same name is not hidden
await p.evaluate(() => window.__shelf.lib.add('https://feeds.example.com/ezra?token=abc', 'ent').then(() => window.__shelf.renderAll()));
await p.waitForTimeout(300);
ok(await p.locator('#page .chrow', { hasText: 'The Ezra Klein Show' }).count() === 2, 'Z a private podcast of the same name is NOT hidden');
await ctx.close();

console.log('\n== S Subscriptions on Search, removing courses');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
const subsHtml = '<script>var ytInitialData = ' + JSON.stringify({ x: [{ channelRenderer: { channelId: 'UCzzzzzzzzzzzzzzzzzzzzzz', title: { simpleText: 'Zebra Medicine' } } }, { channelRenderer: { channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa', title: { simpleText: 'AJ Mnemonics Two' } } }] }) + ';</script>';
await p.evaluate((h) => { window.__subs = h; }, subsHtml);
await p.locator('#searchBtn').click(); await p.waitForTimeout(400);
ok(await p.locator('.fold.subs').count() === 1 && !(await p.evaluate(() => document.activeElement && document.activeElement.id === 'sq')), 'S a Subscriptions fold sits under the search box, and the keyboard stays down so it shows');
await p.locator('.fold.subs summary').click(); await p.waitForTimeout(150);
const subNames = await p.locator('.subgrid .sub .nm').allTextContents();
ok(subNames.join('|') === 'AJ Mnemonics Two|Zebra Medicine', 'S it rolls down to your subscribed channels, A to Z: ' + subNames.join('|'));
const subBox = await p.evaluate(() => { const g = document.querySelector('.subgrid').getBoundingClientRect(); return g.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; });
ok(subBox, 'S the channel grid fits the phone width');
if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/subs.png' });
await p.locator('.subgrid .sub').first().click(); await p.waitForTimeout(800);
ok(/AJ Mnemonics Two/i.test(await p.locator('#page h1').textContent()) && await p.locator('#page [data-act="add-channel"][data-in="UCaaaaaaaaaaaaaaaaaaaaaa"]').count() === 1 && await p.locator('#searchBtn[aria-current="page"]').count() === 1, 'S tapping one opens its page, with + Add to your shelf');
await p.locator('#page [data-act="subch-tab"][data-id="playlists"]').click(); await p.waitForTimeout(600);
const plRows = await p.locator('#page .plrow').count();
ok(plRows >= 3 && await p.locator('#page [data-act="subch-tab"][data-id="playlists"][aria-pressed="true"]').count() === 1, 'S the Playlists tab lists the channel\'s playlists (' + plRows + ')');
if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/pls.png' });
// A playlist that isn't a course (a course plays on through its unticked episodes instead)
const plRow = p.locator('#page .plrow').filter({ hasNotText: 'in Courses' }).first();
const plName = (await plRow.locator('b').textContent()).trim();
await plRow.click(); await p.waitForTimeout(800);
const plItems = await p.locator('#page .item').count();
ok(await p.locator('#page [data-act="pl-add-open"]').count() === 0, 'S someone else\'s playlist has no + Add a video');
ok(plItems > 0 && (await p.locator('#page h1').textContent()).trim().length > 0 && await p.locator('#page [data-act="pl-course"], #page [data-act="pl-open-course"]').count() === 1, 'S tapping one shows its videos (' + plItems + ' showing) with a Courses button: ' + plName);
if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/plist.png' });
await p.locator('#page .item').first().click(); await p.waitForTimeout(1500);
ok(await shelf(p, () => !!window.__shelf.current), 'S a playlist video plays in Shelf');
// Playlist mode: Next beside Mark, and the end counts down into the next video in the playlist's order
ok(plItems > 1 && await p.locator('#vNextBtn').isVisible() && new RegExp('Next: 2 of ' + plItems).test(await p.locator('#vNextBtn').textContent()), 'P a playlist video offers the next one: ' + await p.locator('#vNextBtn').textContent());
const plFirst = await shelf(p, () => window.__shelf.current);
const plSecond = await p.locator('#page .item').nth(1).getAttribute('data-key').catch(() => null);
await p.evaluate(() => window.__fake.seekTo(600)); await p.waitForTimeout(300);
ok(await p.locator('#vNext').isVisible() && /Next up/.test(await p.locator('#vNext').textContent()) && /Plays in/.test(await p.locator('#vNext').textContent()), 'P the end counts down to the next video: ' + (await p.locator('#vNext').textContent()).slice(0, 80));
await p.waitForTimeout(5600);
const plNow = await shelf(p, () => window.__shelf.current);
ok(plNow && plNow !== plFirst && (!plSecond || plNow === plSecond), 'P it plays the next video by itself (' + plNow + ')');
ok(/Next: 3 of /.test(await p.locator('#vNextBtn').textContent()) || plItems < 3, 'P and keeps going in playlist order');
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
ok(await p.locator('#page .fold').filter({ hasText: 'Watched' }).count() === 0 && (await p.locator('#page .item').first().textContent()).includes('watched'), 'P the playlist keeps its order: the watched first video stays at the top, no Watched section');
await p.locator('#page .item').first().click(); await p.waitForTimeout(800);
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await p.locator('#page [data-act="back"]').click(); await p.waitForTimeout(300);
await p.locator('#page [data-act="back"]').click(); await p.waitForTimeout(300);
ok(await p.locator('.fold.subs[open]').count() === 1, 'S back on Search the fold is still open');
await p.locator('#coursesBtn').click(); await p.waitForTimeout(300);
const nCourses = await p.locator('#page .course').count();
await p.locator('#page [data-act="courses-edit"]').click(); await p.waitForTimeout(150);
if (process.env.SHOTS) { await p.locator('#page .cgo.cdel').first().click(); await p.waitForTimeout(100); await p.screenshot({ path: process.env.SHOTS + '/edit.png' }); await p.locator('#page [data-act="courses-edit"]').click(); await p.locator('#page [data-act="courses-edit"]').click(); await p.waitForTimeout(100); }
ok(nCourses > 0 && await p.locator('#page .cgo.cdel').count() === nCourses, 'S Courses: the ⋯ button puts a × on every course (' + nCourses + ')');
const firstName = await p.locator('#page .course .cl').first().textContent();
await p.locator('#page .cgo.cdel').first().click(); await p.waitForTimeout(150);
ok(/Sure/.test(await p.locator('#page .cgo.cdel').first().textContent()) && await p.locator('#page .course').count() === nCourses, 'S the first tap asks "Sure?"');
await p.locator('#page .cgo.cdel').first().click(); await p.waitForTimeout(200);
ok(await p.locator('#page .course').count() === nCourses - 1 && /Removed/.test(await p.locator('#toast').textContent()), 'S the second tap removes ' + firstName);
await p.locator('#page [data-act="courses-edit"]').click(); await p.waitForTimeout(150);
ok(await p.locator('#page .cgo.cdel').count() === 0, 'S ✓ ends removing');
await ctx.close();

console.log('\n== L Playlists tab: your own YouTube playlists');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true } }));
await settle(p);
const lockup = (id, title, n) => ({ lockupViewModel: { contentId: id, contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST', metadata: { lockupMetadataViewModel: { title: { content: title } } }, overlay: { text: n + ' videos' } } });
const myHtml = '<script>var ytInitialData = ' + JSON.stringify({ contents: [lockup('PLmine0000000000', 'Cardio rapid review', 2), lockup('PLim000000000000', 'HY USMLE Qs - Internal Medicine', 150), lockup('WL', 'Watch later', 9)] }) + ';</script>';
const privHtml = '<script>var ytInitialData = ' + JSON.stringify({ contents: [{ playlistVideoRenderer: { videoId: 'cardio00001', title: { runs: [{ text: 'Heart failure in 10 minutes' }] }, lengthSeconds: '600', isPlayable: true } }, { playlistVideoRenderer: { videoId: 'cardio00002', title: { runs: [{ text: 'Murmurs you must know' }] }, lengthSeconds: '540', isPlayable: true } }] }) + ';</script>';
await p.evaluate(([a, b]) => { window.__mypls = a; window.__privpl = { PLmine0000000000: b }; }, [myHtml, privHtml]);
const tabNames = (await p.locator('nav.tabs button').allTextContents()).map((x) => x.trim());
ok(tabNames.join('|') === 'Today|Courses|Playlists|Search', 'L the tab bar reads Today | Courses | Playlists | Search: ' + tabNames.join('|'));
ok(await p.evaluate(() => [...document.querySelectorAll('nav.tabs button')].every((b) => b.scrollWidth <= b.clientWidth + 1) && document.documentElement.scrollWidth <= innerWidth + 1), 'L four tabs fit the phone width');
await p.setViewportSize({ width: 320, height: 568 }); await p.waitForTimeout(150);
ok(await p.evaluate(() => [...document.querySelectorAll('nav.tabs button')].every((b) => b.scrollWidth <= b.clientWidth + 1) && document.documentElement.scrollWidth <= innerWidth + 1), 'L four tabs fit a 320-wide phone too');
await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(150);
await p.locator('#plsBtn').click(); await p.waitForTimeout(500);
const myRows = (await p.locator('#page .plrow b').allTextContents()).map((x) => x.trim());
ok(await p.locator('#plsBtn[aria-current="page"]').count() === 1 && myRows.join('|') === 'Cardio rapid review|HY USMLE Qs - Internal Medicine', 'L Playlists lists the playlists you made (Watch later left out): ' + myRows.join('|'));
ok(/in Courses/.test(await p.locator('#page .plrow', { hasText: 'Internal Medicine' }).textContent()), 'L a playlist you track says "in Courses"');
if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/mypls.png' });
await p.locator('#page .plrow', { hasText: 'Cardio rapid review' }).click(); await p.waitForTimeout(800);
const privItems = await p.locator('#page .item').count();
ok(privItems === 2 && await p.locator('#plsBtn[aria-current="page"]').count() === 1, 'L a private playlist opens with your sign-in and shows its videos (' + privItems + ')');
ok(await p.locator('#page [data-act="pl-course"]').count() === 0 && /private playlist/.test(await p.locator('#page').textContent()), 'L a private playlist has no Track-as-a-course button (Courses can\'t read it)');
await p.locator('#page [data-act="pl-add-open"]').click(); await p.waitForTimeout(200);
ok(await p.locator('#pl-q').count() === 1, 'L your own playlist has + Add a video, which opens a search box');
await p.fill('#pl-q', 'https://youtu.be/dQw4w9WgXcQ'); await p.press('#pl-q', 'Enter'); await p.waitForTimeout(200);
const saveRow = p.locator('#page [data-act="pl-save"]');
const saveHref = await saveRow.getAttribute('href');
ok(await saveRow.count() === 1 && /^youtube:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ$/.test(saveHref), 'L a pasted link gives one row that opens it in the YouTube app to Save: ' + saveHref);
if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/pladd.png' });
await p.evaluate(() => { const a = document.querySelector('[data-act="pl-save"]'); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); });
ok(/tap Save, tick Cardio rapid review/.test(await p.locator('#toast').textContent()), 'L it says what to tap in YouTube');
await p.evaluate((h) => { window.__privpl.PLmine0000000000 = h; }, privHtml.replace('}}]};', '}},{"playlistVideoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Added in YouTube"}]},"lengthSeconds":"212","isPlayable":true}}]};'));
await p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); });
await p.waitForTimeout(800);
ok(await p.locator('#page .item').count() === 3, 'L back in Shelf, the playlist reloads with the saved video (' + await p.locator('#page .item').count() + ')');
await p.locator('#page [data-act="pl-add-close"]').click(); await p.waitForTimeout(150);
await p.locator('#page .item').first().click(); await p.waitForTimeout(1500);
const cardioLink = await p.evaluate(() => document.querySelector('#ytLink').href);
ok(await shelf(p, () => window.__shelf.current) === 'cardio00001' && /[?&]list=PLmine0000000000/.test(cardioLink), 'L a playlist video plays in Shelf, and its YouTube link opens inside the playlist: ' + cardioLink);
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await p.reload(); await settle(p);
await p.evaluate(() => window.__shelf.handleText('https://www.youtube.com/watch?v=cardio00001')); await p.waitForTimeout(1200);
ok(/[?&]list=PLmine0000000000/.test(await p.evaluate(() => document.querySelector('#ytLink').href)), 'L it remembers the playlist after Shelf restarts');
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await p.locator('#coursesBtn').click(); await p.waitForTimeout(300);
await p.locator('#page .course .cr').first().click(); await p.waitForTimeout(150);
await p.locator('.course.open .cgo').click(); await p.waitForTimeout(1200);
const courseLink = await p.evaluate(() => document.querySelector('#ytLink').href);
ok(/[?&]list=PL\w+/.test(courseLink), 'L a course video opens in YouTube inside its playlist too: ' + courseLink);
await p.locator('.sh-top [data-act="close-video"]').click(); await p.waitForTimeout(400);
await p.evaluate(() => { window.__mypls = 'out'; }); await p.locator('#plsBtn').click(); await p.waitForTimeout(200);
await p.locator('#page [data-act="mypls-retry"]').last().click(); await p.waitForTimeout(500);
ok(/Sign in to YouTube/.test(await p.locator('#page').textContent()), 'L signed out of YouTube, it says to sign in');
await ctx.close();
// A newer iPhone app: YouTube's page slides up inside Shelf instead of opening the YouTube app
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 13, device: true, pageSheet: true } }));
await settle(p);
await p.evaluate(([a, b, c]) => { window.__mypls = a; window.__privpl = { PLmine0000000000: b }; window.__onPage = () => { window.__privpl.PLmine0000000000 = c; }; },
  [myHtml, privHtml, privHtml.replace('}}]};', '}},{"playlistVideoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Added in the sheet"}]},"lengthSeconds":"212","isPlayable":true}}]};')]);
await p.locator('#plsBtn').click(); await p.waitForTimeout(500);
await p.locator('#page .plrow', { hasText: 'Cardio rapid review' }).click(); await p.waitForTimeout(800);
await p.locator('#page [data-act="pl-add-open"]').click(); await p.waitForTimeout(200);
await p.fill('#pl-q', 'https://youtu.be/dQw4w9WgXcQ'); await p.press('#pl-q', 'Enter'); await p.waitForTimeout(200);
ok(/Save ›/.test(await p.locator('#page [data-act="pl-save"]').textContent()), 'L with the newer app the row says Save ›');
await p.locator('#page [data-act="pl-save"]').click(); await p.waitForTimeout(900);
ok((await p.evaluate(() => window.__ytCalls)).includes('openPage:https://m.youtube.com/watch?v=dQw4w9WgXcQ') && await shelf(p, () => !window.__shelf.stack.some((v) => v.name === 'yt')) && await p.locator('#page .item').count() === 3, 'L it opens YouTube\'s page in a sheet inside Shelf, and Done reloads the playlist (' + await p.locator('#page .item').count() + ')');
await ctx.close();

console.log('\n== P Polish: a broken duplicate channel');
({ ctx, p } = await appPage({ fakes: { fresh: false } }));
await settle(p);
// A second "The Ezra Klein Show" that never loads (Mo has one)
await p.evaluate(() => { const k = 'shelf.v2.library', v = JSON.parse(localStorage.getItem(k)); const ez = Object.values(v.sources).find((s) => s.name === 'The Ezra Klein Show'); v.sources.UCbrokenCopy0000000000xx = Object.assign({}, ez, { id: 'UCbrokenCopy0000000000xx' }); localStorage.setItem(k, JSON.stringify(v)); });
await p.reload(); await settle(p); await shelf(p, () => window.__shelf.refreshAll(true)); await settle(p);
ok(await shelf(p, () => !window.__shelf.lib.status('UCbrokenCopy0000000000xx').ok), 'P the copy fails to load');
await p.locator('.band.c2 .tg').click(); await p.waitForTimeout(100);
ok(await p.locator('.band.c2 .chl button', { hasText: 'The Ezra Klein Show' }).count() === 1 && !/Couldn't update/.test(await p.locator('.band.c2').textContent()), 'P Home lists Ezra once, with no "Couldn\'t update"');
ok(!(await shelf(p, () => window.__shelf.checks().map((c) => c.text).join('|'))).includes("Couldn't update"), 'P the self-check doesn\'t nag about it');
await p.locator('.band.c2 .hd .tm').click(); await p.locator('#page details.fold summary', { hasText: 'Channels' }).click();
const rd = p.locator('#page [data-act="remove-dup"]');
ok(await rd.count() === 1 && /in here twice/.test(await rd.textContent()), 'P the section page offers to remove the broken copy');
await rd.click(); await p.waitForTimeout(100);
ok(/Tap again/.test(await p.locator('#page [data-act="remove-dup"]').textContent()), 'P one tap asks for a second');
await p.locator('#page [data-act="remove-dup"]').click(); await p.waitForTimeout(150);
ok(await shelf(p, () => !window.__shelf.lib.source('UCbrokenCopy0000000000xx') && window.__shelf.lib.sources().filter((s) => s.name === 'The Ezra Klein Show').length === 1), 'P the second tap removes only the broken copy');
await ctx.close();

console.log('\n== Night (23:12)');
({ ctx, p } = await appPage({ fakes: { fresh: false }, shell: { hour: 23.2 } }));
await settle(p);
ok((await p.locator('#bands .band .hd h2').allTextContents()).join(',') === 'Entertainment,Medicine,Sleep,Pasted' && /night/.test(await p.locator('#dayName').textContent()), 'night: the same fixed order (Mo\'s), Continue stays one fixed row');
await p.locator('.band.c3 .hd .tm').click();
await p.locator('#page .item', { hasText: 'Rome' }).click(); await p.waitForTimeout(1200);
const tmr = await p.evaluate(() => { const t = window.__shelf.engine.state().timer; return t && Math.round((t.endsAt - Date.now()) / 60000); });
ok(tmr === 45 && /45-minute sleep timer on/.test(await p.locator('#toast').textContent()), 'night: a 45-minute sleep timer starts by itself (' + tmr + ' min)');
await p.locator('#nSeg [data-m="45"]').click(); await p.locator('[data-act="close-night"]').click(); await p.waitForTimeout(200);
await p.locator('#page .item', { hasText: 'Rome' }).click(); await p.waitForTimeout(600);
ok(await p.evaluate(() => !window.__shelf.engine.state().timer), 'night: a timer you turned off stays off when you reopen the episode');
await p.evaluate(() => { document.querySelector('#audio').currentTime = 60; }); await p.waitForTimeout(600);
await p.evaluate(() => { document.querySelector('#audio').pause(); window.__shelf.engine.capture(true); }); await p.waitForTimeout(200);
await p.locator('[data-act="close-night"]').click(); await p.locator('#todayBtn').click(); await p.waitForTimeout(300);
ok(await p.locator('#mini').isVisible() && await p.locator('#pk1').isVisible() && /Rome/.test(await p.locator('#pk1T').textContent()), 'night: while the podcast bar holds it, the Sleep row still shows it (no swap, no hiding)');
await p.waitForTimeout(5200); await p.reload(); await settle(p); await p.waitForTimeout(300);
ok((await p.locator('#pk1K').textContent()).startsWith('Sleep') && /Rome/.test(await p.locator('#pk1T').textContent()) && /^at \d+:\d\d$/.test(await p.locator('#pk1T .mono').textContent()), 'night: the Sleep row offers the podcast like at any hour: ' + await p.locator('#pk1K').textContent() + ' / ' + await p.locator('#pk1T').textContent());
await openMed(p);
ok(await p.locator('.row[data-act="ep-play"]').first().isVisible() && (await p.locator('.row[data-act="ep-play"]').first().locator('small').textContent()).startsWith('Up next ·'), 'night: the course row is there at night too: ' + await p.locator('.row[data-act="ep-play"]').first().locator('small').textContent());
await ctx.close();

console.log('\n== G Gemini');
const G = { mode: 'ok', calls: [] }, GKEY = 'AIzaGEMINIFAKEKEY0000000000000001';
({ ctx, p } = await appPage({ prefs: { 'gemini.key': GKEY }, fakes: { fresh: true, gemini: G }, ctxOpts: { permissions: ['clipboard-read', 'clipboard-write'] } }));
const clipNow = async () => (await p.evaluate(() => navigator.clipboard.readText().catch(() => ''))) || await shelf(p, () => window.__clip);
await settle(p);
await p.waitForFunction(() => window.__shelf.checks().some((c) => /^Gemini: working/.test(c.text)), null, { timeout: 5000 }).catch(() => {});
const gRow = async () => (await shelf(p, () => window.__shelf.checks().map((c) => c.text))).find((t) => /Gemini/.test(t)) || '';
ok(/^Gemini: working · [\d.]+ of 8 video hours used today$/.test(await gRow()) && (await shelf(p, () => window.__httpCalls)).some((c) => /generativelanguage/.test(c.url) && c.headers['x-goog-api-key'] === 'AIzaGEMINIFAKEKEY0000000000000001' && !/key=/.test(c.url)) && G.calls.some((c) => c.text === 'Reply OK'), 'G self-check tests the key with a tiny call: ' + await gRow());
const sumCalls = () => G.calls.filter((c) => /"points"/.test(c.text));
await p.waitForFunction(() => !window.__shelf.ai.busy, null, { timeout: 8000 }).catch(() => {});
const upn = sumCalls().map((c) => c.video.slice(-11));
ok(upn.length === 1 && /^peds/.test(upn[0]), 'G first run: only the course\'s next episode is summarised ahead (nothing is new yet): ' + upn.join(' '));
await shelf(p, () => window.__shelf.refreshAll(true)); await settle(p);
await p.waitForFunction(() => !window.__shelf.ai.busy, null, { timeout: 8000 }).catch(() => {}); await p.waitForTimeout(300);
const medIds = Object.entries(CHANNELS).filter(([h]) => /Dirty|Mehlman|AJs/.test(h)).map(([, c]) => c.id.slice(2, 10));
const sv = sumCalls().slice(1).map((c) => c.video.slice(-11));
ok(sv.length === 3 && sv.every((v) => medIds.some((m) => v.startsWith(m))), 'G new Medicine uploads are summarised by themselves (3), nothing from Entertainment: ' + sv.join(' '));
ok(sumCalls().every((c) => !c.processing && !c.clip), 'G 10-minute videos use Gemini\'s default processing');
ok(/^Gemini: working · 0\.7 of 8 video hours used today$/.test(await gRow()), 'G the self-check counts the hours: ' + await gRow());
// Open one: the folded Summary is ready, its times seek
await playFrom('Medicine', 'Mehlman Medical', 'Renal');
ok(await p.locator('#vAiBtn').isVisible() && /ready/.test(await p.locator('#vAiSt').textContent()) && await p.locator('#vAi').isHidden(), 'G a folded Summary line under the title says ready');
await p.locator('#vAiBtn').click(); await p.waitForTimeout(150);
ok(await p.locator('#vAi .pts li').count() === 3 && /Fake gist/.test(await p.locator('#vAi .gist').textContent()), 'G tapping it shows the gist and 3 points');
await p.locator('#vAi .tt').nth(1).click(); await p.waitForTimeout(300);
ok(Math.abs(await shelf(p, () => window.__fake.getCurrentTime()) - 125) < 2, 'G tapping 2:05 jumps there');
// Notes: Step 2 notes, copy for Anki (tab-separated) and as text
await p.locator('#vNotes').click();
await p.waitForSelector('#notesBody .nts', { timeout: 5000 }).catch(() => {});
const nb = await p.locator('#notesBody').textContent();
ok(/High-yield/.test(nb) && /How it's tested/.test(nb) && /Versus/.test(nb) && /Thiazides/.test(nb), 'G Notes come as Step 2 notes (facts, how it\'s tested, versus)');
ok(G.calls.filter((c) => /"cards"/.test(c.text)).length === 1, 'G notes are one call (the fenced reply is read)');
await p.locator('#notesBody [data-act="notes-anki"]').click(); await p.waitForTimeout(300);
const nclip = await clipNow();
ok(nclip.split('\n').length === 1 && nclip.split('\t').length === 2 && /<b>loop diuretic hypokalaemia<\/b>/.test(nclip) && /Versus thiazides/.test(nclip), 'G Copy for Anki: front TAB back: ' + nclip.slice(0, 80));
await p.locator('#notesBody [data-act="notes-text"]').click(); await p.waitForTimeout(300);
const ntext = await clipNow();
ok(/^# HY Arrows: Renal Physiology/.test(ntext) && /## Versus/.test(ntext), 'G Copy as text gives Markdown');
await p.keyboard.press('Escape'); await p.waitForTimeout(100);
await p.locator('#vNotes').click(); await p.waitForTimeout(300);
ok(G.calls.filter((c) => /"cards"/.test(c.text)).length === 1 && await p.locator('#notesBody .nts').count() === 1, 'G opening Notes again costs nothing (saved)');
await p.keyboard.press('Escape'); await p.waitForTimeout(100);
// Mark: a drafted card from the two minutes around it
await p.evaluate(() => window.__fake.seekTo(252)); await p.waitForTimeout(1200);
await p.locator('#vMark').click(); await p.waitForTimeout(200);
ok(/Marked 4:1\d · drafting a card/.test(await p.locator('#toast').textContent()), 'G Mark says it is drafting a card: ' + await p.locator('#toast').textContent());
await p.locator('#toast button').click(); await p.waitForTimeout(150);
await p.fill('#noteInput', 'Kawasaki: IVIG'); await p.locator('#noteForm button[type="submit"]').click();
await p.waitForFunction(() => /card drafted/.test(document.querySelector('#toast').textContent), null, { timeout: 5000 }).catch(() => {});
const cc = G.calls.filter((c) => /ONE card/.test(c.text));
ok(/Marked 4:1\d · card drafted/.test(await p.locator('#toast').textContent()) && cc.length === 1, 'G the toast says the card is drafted: ' + await p.locator('#toast').textContent());
ok(cc[0] && cc[0].processing === 'STATIC' && /^1[67]\ds$/.test(cc[0].clip.startOffset) && /^2[78]\ds$/.test(cc[0].clip.endOffset) && /Kawasaki: IVIG/.test(cc[0].text), 'G the card is drafted from 90 s before to 30 s after, with the note: ' + JSON.stringify(cc[0] && cc[0].clip));
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(200);
await p.locator('#todayBtn').click(); await p.locator('.band.c1 .hd .tm').click();
await p.locator('#page .top [data-act="open-marks"]').click(); await p.waitForTimeout(150);
ok(await p.locator('#page .mcard summary', { hasText: 'Card drafted' }).count() === 1, 'G the Marks page shows the drafted card, folded');
await p.locator('[data-act="marks-copy"]').click(); await p.waitForTimeout(300);
const mclip = await clipNow();
ok(/Kawasaki disease/.test(mclip) && mclip.split('\t').length === 2 && !/youtube\.com/.test(mclip), 'G Copy for Anki exports the drafted card');
// A video outside Medicine: nothing made ahead; tapping Summary makes one
const before = sumCalls().length;
await playFrom('Entertainment', 'Breaking Points', 'Fed Cuts'); await p.waitForTimeout(300);
ok(/tap to make/.test(await p.locator('#vAiSt').textContent()) && sumCalls().length === before, 'G Breaking Points: no summary made ahead');
G.mode = 'slow';
await p.locator('#vAiBtn').click(); await p.waitForTimeout(400);
ok(/watching/.test(await p.locator('#vAiSt').textContent()) && /Gemini is watching/.test(await p.locator('#vAi').textContent()), 'G while Gemini works it says so');
await p.waitForSelector('#vAi .pts', { timeout: 5000 }).catch(() => {});
ok(await p.locator('#vAi .pts li').count() === 3 && !/Step 2/.test(sumCalls().slice(-1)[0].text), 'G tapping Summary makes one (plain, not Step 2)');
await p.locator('#vNotes').click(); await p.waitForSelector('#notesBody .nts', { timeout: 5000 }).catch(() => {});
ok(/A plain bullet/.test(await p.locator('#notesBody').textContent()) && await p.locator('#notesBody [data-act="notes-anki"]').count() === 0, 'G notes outside Medicine are plain bullets, no Anki cards');
await p.keyboard.press('Escape'); G.mode = 'ok';
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(150);
// Errors in plain words
await shelf(p, () => window.__shelf.handleText('https://youtu.be/privvid0001')); await p.waitForTimeout(500);
await p.locator('#vAiBtn').click(); await p.waitForTimeout(400);
ok(/isn't public/.test(await p.locator('#vAi').textContent()), 'G a private video: ' + await p.locator('#vAi').textContent());
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(150);
await shelf(p, () => window.__shelf.handleText('https://youtu.be/busyvid0001')); await p.waitForTimeout(500);
G.mode = 'busy'; await p.locator('#vAiBtn').click();
await p.waitForFunction(() => /busy/.test(document.querySelector('#vAi').textContent), null, { timeout: 3000 }).catch(() => {});
ok(/Gemini is busy. Trying again in a minute/.test(await p.locator('#vAi').textContent()), 'G 429: busy, trying again');
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(150);
G.mode = 'daily';
await shelf(p, () => window.__shelf.handleText('https://youtu.be/dailyvid001')); await p.waitForTimeout(500);
await p.locator('#vAiBtn').click(); await p.waitForTimeout(500);
ok(/Free video limit used for today. It resets at \d+(am|pm)/.test(await p.locator('#vAi').textContent()), 'G the daily limit: ' + await p.locator('#vAi').textContent());
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(150);
G.mode = 'badkey';
await shelf(p, () => window.__shelf.handleText('https://youtu.be/keyvid00001')); await p.waitForTimeout(500);
await p.locator('#vAiBtn').click(); await p.waitForTimeout(500);
ok(/Google says the key is wrong. Paste it again./.test(await p.locator('#vAi').textContent()), 'G a bad key says so in the player');
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(150);
await p.locator('#todayBtn').click(); await p.waitForTimeout(150);
await p.locator('#statusBtn').click(); await p.waitForTimeout(200);
ok(/Gemini: Google says the key is wrong/.test(await p.locator('#checkProblems').textContent()) && await p.locator('#checkProblems [data-act="ai-key"]').count() === 1, 'G the self-check shows a bad key as a problem, with a fix');
await p.locator('#checkProblems [data-act="ai-key"]').click(); await p.waitForTimeout(150);
await p.locator('#aiKeyDlg [data-act="ai-key-remove"]').click(); await p.waitForTimeout(200);
await p.keyboard.press('Escape'); G.mode = 'ok';
ok(/^No Gemini key yet. Tap to add one.$/.test(await gRow()), 'G with no key: ' + await gRow());
await p.locator('#statusBtn').click(); await p.waitForTimeout(150);
await p.locator('#checkAll summary').click();
await p.locator('#checkList [data-act="ai-key"]').click(); await p.waitForTimeout(150);
await p.fill('#aiKeyInput', 'hello'); await p.locator('#aiKeyForm button[type="submit"]').click(); await p.waitForTimeout(100);
ok(/too short to be a key/.test(await p.locator('#aiKeyMsg').textContent()), 'G a scrap of text is refused');
await p.fill('#aiKeyInput', ' AQ.Ab8RN6NEWSTYLEKEY_0000000000-x '); await p.locator('#aiKeyForm button[type="submit"]').click(); await p.waitForTimeout(600);
ok(await p.locator('#aiKeyDlg[open]').count() === 0 && (await shelf(p, () => window.__prefs))['gemini.key'] === 'AQ.Ab8RN6NEWSTYLEKEY_0000000000-x', 'G a key in any format (not just AIza…) is accepted and trimmed');
await p.locator('#statusBtn').click(); await p.waitForTimeout(150); await p.locator('#checkMore summary').click(); await p.locator('#checkMore [data-act="ai-key"]').click(); await p.waitForTimeout(150);
await p.fill('#aiKeyInput', GKEY); await p.locator('#aiKeyForm button[type="submit"]').click(); await p.waitForTimeout(600);
ok(await p.locator('#aiKeyDlg[open]').count() === 0 && /Gemini key works/.test(await p.locator('#toast').textContent()), 'G saving a key checks it with Google');
// The key lives only in the phone's storage: not in the web view's storage, the shelf link or the site
const lsAll = await p.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)).join(' '));
ok(!lsAll.includes(GKEY) && (await shelf(p, () => window.__prefs))['gemini.key'] === GKEY, 'G the key is kept on the phone only');
await p.locator('#statusBtn').click(); if (!(await p.locator('#checkMore[open]').count())) await p.locator('#checkMore summary').click(); await p.locator('#sendBtn').click(); await p.waitForTimeout(300);
const slink = await clipNow();
ok(!slink.includes(GKEY) && /#shelf=/.test(slink), 'G the shelf link never carries the key');
await p.keyboard.press('Escape');
ok(!fs.readFileSync(root + 'index.html', 'utf8').includes('AIzaGEMINI'), 'G no key in the built site');
const aiCache = (await shelf(p, () => window.__prefs))['shelf.v3.ai'] || '';
ok(/Fake gist/.test(aiCache), 'G summaries are kept on the phone too');
ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'G no sideways scroll');
await ctx.close();

console.log('\n== L Listen (the podcast version, which plays locked)');
({ ctx, p } = await appPage({ fakes: { fresh: false } }));
await settle(p);
await p.locator('.band.c2 .tg').click(); await p.waitForTimeout(100);
await p.locator('.band.c2 .chl button', { hasText: 'Breaking Points' }).click(); await p.waitForTimeout(200);
await p.locator('#page .item', { hasText: 'Polling Mess' }).click(); await p.waitForTimeout(1500);
ok(await p.locator('#vsheet.open').count() === 1 && await p.locator('#vListen').isVisible(), 'L Listen shows on every channel video');
await p.locator('#vListen').click(); await p.waitForTimeout(300);
ok(/doesn't put its videos out as a podcast/.test(await p.locator('#toast').textContent()) && await p.locator('#toast button', { hasText: 'Play locked' }).count() === 1 && await p.locator('#vsheet.open').count() === 1, 'L no podcast for this channel: says so and offers Play locked');
await p.locator('[data-act="close-video"]').first().click(); await p.waitForTimeout(300);
await p.locator('[data-act="back"]').click(); await p.waitForTimeout(150);
await p.locator('.band.c2 .chl button', { hasText: 'The Ezra Klein Show' }).click(); await p.waitForTimeout(200);
await p.locator('#page .item', { hasText: 'Housing Market' }).click();
await p.locator('#vListen').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
await p.waitForFunction(() => { const t = window.__shelf.twins[window.__shelf.current]; return t && !t.busy; }, null, { timeout: 5000 }).catch(() => {});
ok(await p.locator('#vListen').isVisible(), 'L Ezra Klein video: Listen is there and its podcast episode is already found');
const lb = await p.locator('#vListen').boundingBox(), mb = await p.locator('#vMark').boundingBox();
ok(lb && mb && lb.y >= mb.y && lb.width > 100 && lb.height >= 44, 'L Listen sits with Mark and Notes, full-size tap target');
await p.waitForFunction(() => window.__fake.getPlayerState() === 1, null, { timeout: 5000 }).catch(() => {});
await p.evaluate(() => window.__fake.advance(300)); await p.waitForTimeout(1300);
const vidL = await shelf(p, () => window.__shelf.current);
await p.locator('#vListen').click(); await p.waitForTimeout(700);
const lst = await shelf(p, () => { const st = window.__shelf.engine.state(), g = st.episode && st.episode.guid, r = g && window.__shelf.audio[g]; return { title: st.episode && st.episode.title, rec: r, current: window.__shelf.current, toast: document.querySelector('#toast').textContent }; });
ok(await p.locator('#nsheet.open').count() === 1 && lst.title === 'Why the Housing Market Is Stuck' && !lst.current, 'L Listen closes the video and opens the episode in the sleep player');
ok(lst.rec && lst.rec.video === vidL && /Podcast version from 5:0\d\. You can lock the phone/.test(lst.toast), 'L it starts where the video was and says so: ' + lst.toast.split('.')[0]);
await p.evaluate((v) => window.__shelf.syncTwin({ video: v, t: 450 }), vidL);
const vt = await p.evaluate((v) => window.__shelf.videos[v].t, vidL);
ok(Math.abs(vt - 450) < 1, 'L listening moves the video place along (' + Math.round(vt) + ' s)');
await p.evaluate((v) => window.__shelf.syncTwin({ video: v, t: 200 }), vidL);
ok(Math.abs(await p.evaluate((v) => window.__shelf.videos[v].t, vidL) - 450) < 1, 'L an older listen played again never rewinds the video');
await p.evaluate((v) => { window.__shelf.syncTwin({ video: v, t: 9000 }); window.__shelf.syncTwin({ video: v, t: 9000, done: true }); }, vidL);
const vEnd = await p.evaluate((v) => window.__shelf.videos[v], vidL);
ok(!vEnd.done && vEnd.t === vEnd.dur - 30, 'L the audio never runs the video to its end or ticks it (' + Math.round(vEnd.t) + ' of ' + Math.round(vEnd.dur) + ')');
await p.locator('[data-act="close-night"]').click(); await p.waitForTimeout(200);
await p.locator('#todayBtn').click(); await p.waitForTimeout(200);
const homeHits = await p.locator('#home .band li', { hasText: 'Housing Market' }).count();
ok(homeHits === 1, 'L the episode is not listed again beside its video on Home (' + homeHits + ' rows)');
// Not sure which episode (here: the podcast cut is much longer than the video): Listen offers a short pick list
await p.locator('.band.c2 .chl button', { hasText: 'The Ezra Klein Show' }).click(); await p.waitForTimeout(200);
await p.locator('#page .item', { hasText: 'Boredom' }).click();
await p.waitForFunction(() => { const t = window.__shelf.twins[window.__shelf.current]; return t && !t.busy; }, null, { timeout: 5000 }).catch(() => {});
await p.waitForFunction(() => window.__fake.getPlayerState() === 1, null, { timeout: 5000 }).catch(() => {});
await p.evaluate(() => window.__fake.advance(100)); await p.waitForTimeout(1300);
const vidB = await shelf(p, () => window.__shelf.current), tBefore = await shelf(p, () => window.__fake.getCurrentTime());
await p.locator('#vListen').click(); await p.waitForTimeout(300);
const picks = await p.locator('#twinDlg[open] .tw-ep').count();
ok(picks >= 2 && picks <= 4 && /different length/.test(await p.locator('#twinBody').textContent()) && (await p.locator('#twinDlg .tw-ep.best b').textContent()) === 'The Case for Boredom', 'L unsure: a pick list of ' + picks + ' episodes, the closest on top');
await p.locator('#twinDlg .tw-ep').first().click(); await p.waitForTimeout(600);
const pk = await shelf(p, () => { const st = window.__shelf.engine.state(); return { title: st.episode && st.episode.title, rec: window.__shelf.audio[st.episode.guid], toast: document.querySelector('#toast').textContent }; });
ok(await p.locator('#nsheet.open').count() === 1 && pk.title === 'The Case for Boredom' && !pk.rec.video && /Your place in the video stays/.test(pk.toast), 'L picking plays it in the sleep player, not tied to the video');
ok(Math.abs(await p.evaluate((v) => window.__shelf.videos[v].t, vidB) - tBefore) < 2, 'L the video place is left alone for a different cut');
await ctx.close();

console.log('\n== W Apple Watch: the phone side of the link');
({ ctx, p } = await appPage({ fakes: { fresh: true }, shell: { hour: 14.13, device: true, watch: true } }));
await settle(p);
await shelf(p, () => window.__shelf.refreshAll(true)); await settle(p);
await p.waitForFunction(() => { const s = window.__watch.last(); return s && s.courses.length && s.sections.some((x) => x.id === 'med' && x.newCount === 3); }, null, { timeout: 6000 }).catch(() => {});
let snap = await shelf(p, () => window.__watch.last());
ok(!!snap && snap.v === 1 && snap.sections.map((x) => x.name).join(',') === 'Entertainment,Medicine,Sleep', 'W the watch gets a snapshot with the sections in Home\'s order: ' + (snap && snap.sections.map((x) => x.name).join(',')));
const med = snap && snap.sections.find((x) => x.id === 'med');
ok(med && med.newCount === 3 && med.items.length >= 3 && med.items.every((e) => e.key && e.title && e.type) && med.channels.length >= 2, 'W Medicine: 3 new, its items and channels (' + (med && med.channels.map((c) => c.name).join(', ')) + ')');
ok(snap && snap.courses.length > 0 && snap.courses.every((c) => c.total >= 0 && c.name) && snap.step2 && snap.step2.days === await shelf(p, () => window.__shelf.courses.daysLeft()), 'W courses and the days to Step 2 are there (' + (snap && snap.step2 && snap.step2.days) + ' days)');
ok(snap && JSON.stringify(snap).length < 60000, 'W the snapshot is small enough for the trip (' + (snap && JSON.stringify(snap).length) + ' bytes)');
const vid = med.items.find((e) => e.type === 'video');
let r = await shelf(p, (e) => window.__watch.fire({ cmd: 'play', entry: e }), vid);
ok(r.ok && r.playing && await shelf(p, () => window.__shelf.current) === vid.key, 'W Play on iPhone from the watch starts the video here: ' + JSON.stringify(r).slice(0, 80));
await p.waitForTimeout(400);
let nowMsg = await shelf(p, () => { const n = window.__watch.nows; return n.length ? JSON.parse(n[n.length - 1]) : null; });
ok(nowMsg && nowMsg.now && nowMsg.now.kind === 'video' && nowMsg.now.key === vid.key && nowMsg.now.playing && nowMsg.now.dur === 600, 'W the watch hears what plays now (live): ' + (nowMsg && JSON.stringify(nowMsg.now).slice(0, 90)));
r = await shelf(p, () => window.__watch.fire({ cmd: 'toggle' }));
ok(r.ok && r.now && r.now.playing === false && await shelf(p, () => window.__fake.getPlayerState()) === 2, 'W toggle from the watch pauses it');
r = await shelf(p, () => window.__watch.fire({ cmd: 'toggle' }));
ok(r.ok && r.now && r.now.playing === true, 'W and plays it again');
const t1 = await shelf(p, () => window.__fake.getCurrentTime());
r = await shelf(p, () => window.__watch.fire({ cmd: 'seek', by: 15 }));
ok(r.ok && r.now.t >= t1 + 14, 'W +15 from the watch: ' + Math.round(t1) + ' s → ' + Math.round(r.now.t) + ' s');
r = await shelf(p, () => window.__watch.fire({ cmd: 'rate', r: 1.5 }));
ok(r.ok && r.now.rate === 1.5 && await shelf(p, () => window.__fake.getPlaybackRate()) === 1.5, 'W speed 1.5× from the watch');
r = await shelf(p, () => window.__watch.fire({ cmd: 'timer', m: 30 }));
ok(r.ok && r.now.timer && r.now.timer.minutes === 30 && await shelf(p, () => window.__shelf.vTimer && window.__shelf.vTimer.minutes) === 30, 'W a 30-minute sleep timer from the watch');
r = await shelf(p, () => window.__watch.fire({ cmd: 'timer', m: 30 }));
ok(r.ok && r.now.timer && r.now.timer.minutes === 30, 'W sending the same timer again keeps it (no toggling off by accident)');
r = await shelf(p, () => window.__watch.fire({ cmd: 'timer', m: 'off' }));
ok(r.ok && r.now.timer === null && await shelf(p, () => window.__shelf.vTimer) === null, 'W and Off turns it off');
const marks0 = await shelf(p, () => window.__shelf.marks.list().length);
r = await shelf(p, () => window.__watch.fire({ cmd: 'mark', t: 17 }));
ok(r.ok && r.t === 17 && await shelf(p, () => window.__shelf.marks.list().length) === marks0 + 1 && await shelf(p, () => Math.round(window.__shelf.marks.list().slice(-1)[0].t)) === 17, 'W Mark from the watch saves a Mark at the second the watch showed (' + r.t + ' s)');
// A course: Up next on the watch, play it, Next, tick
const cwith = snap.courses.find((c) => c.next);
r = await shelf(p, (e) => window.__watch.fire({ cmd: 'play', entry: e }), cwith.next);
ok(r.ok && await shelf(p, () => window.__shelf.current) === cwith.next.key, 'W a course\'s next episode plays on the phone from the watch (' + cwith.name + ' ' + cwith.next.label + ')');
await p.waitForTimeout(200);
nowMsg = await shelf(p, () => { const n = window.__watch.nows; return JSON.parse(n[n.length - 1]); });
ok(nowMsg.now.next && nowMsg.now.next.key && /OF/i.test(nowMsg.now.tag), 'W now shows the course tag and what\'s next: ' + nowMsg.now.tag + ' → ' + (nowMsg.now.next && nowMsg.now.next.label));
const nextKey = nowMsg.now.next.key;
r = await shelf(p, () => window.__watch.fire({ cmd: 'next' }));
ok(r.ok && await shelf(p, () => window.__shelf.current) === nextKey, 'W Next from the watch plays the next episode');
const done0 = await shelf(p, (id) => window.__shelf.courses.progress(id).done, cwith.id);
r = await shelf(p, (a) => window.__watch.fire({ cmd: 'tick', course: a.c, key: a.k, on: true }), { c: cwith.id, k: nextKey });
ok(r.ok && r.done === done0 + 1 && await shelf(p, (a) => window.__shelf.courses.isDone(a.c, a.k), { c: cwith.id, k: nextKey }), 'W Tick from the watch ticks it on the phone (' + done0 + ' → ' + r.done + ')');
r = await shelf(p, (a) => window.__watch.fire({ cmd: 'tick', course: a.c, key: a.k, on: false }), { c: cwith.id, k: nextKey });
ok(r.ok && r.done === done0, 'W and Undo unticks it');
r = await shelf(p, (id) => window.__watch.fire({ cmd: 'course', id: id }), cwith.id);
ok(r.ok && r.items.length > 0 && r.items.length <= 8 && r.items.every((e) => e.course === cwith.id && e.label) && r.count === cwith.total && r.from <= r.notch, 'W a course opened on the watch lists the episodes around your place (' + r.items.length + ')');
r = await shelf(p, (id) => window.__watch.fire({ cmd: 'course', id: id, from: 0, n: 5 }), cwith.id);
ok(r.ok && r.from === 0 && r.items.length === 5 && r.items[0].done, 'W ▲ earlier on the watch loads the first five');
ok(cwith.ticks.length === cwith.total && cwith.ticks.split('').filter((x) => x === '1').length === cwith.done && cwith.notch >= 0, 'W each course carries its ticks for the watch\'s ruler');
ok(/^\d{4}-\d\d-\d\d$/.test(snap.step2.date), 'W the exam date comes too (' + snap.step2.date + ')');
r = await shelf(p, () => window.__watch.fire({ cmd: 'stop' }));
ok(r.ok && await shelf(p, () => window.__shelf.current) === null, 'W Stop from the watch closes the video');
// Channels and sections load on demand
r = await shelf(p, (id) => window.__watch.fire({ cmd: 'channel', id: id }), med.channels[0].id);
ok(r.ok && r.items.length > 0 && r.items.every((e) => e.key && e.title), 'W a channel opened on the watch lists its videos (' + r.items.length + ' from ' + med.channels[0].name + ')');
r = await shelf(p, () => window.__watch.fire({ cmd: 'section', id: 'ent' }));
ok(r.ok && r.items.length > 0 && r.items.length <= 20, 'W a whole section loads on the watch (' + r.items.length + ')');
// A podcast: plays on the phone from the watch, and the remote works on it
const sleep = snap.sections.find((x) => x.id === 'sleep'), pod = sleep && sleep.items.find((e) => e.type === 'audio');
ok(!!pod && !!pod.url, 'W Sleep episodes carry their audio link, so the watch can play them itself');
r = await shelf(p, (e) => window.__watch.fire({ cmd: 'play', entry: e }), pod);
ok(r.ok && await shelf(p, () => window.__shelf.engine.state().episode && window.__shelf.engine.state().episode.guid) === pod.key, 'W a podcast plays on the phone from the watch: ' + JSON.stringify(r).slice(0, 60));
r = await shelf(p, () => window.__watch.fire({ cmd: 'timer', m: 15 }));
ok(r.ok && r.now.kind === 'audio' && r.now.timer && r.now.timer.minutes === 15, 'W the podcast\'s sleep timer from the watch');
r = await shelf(p, () => window.__watch.fire({ cmd: 'rate', r: 1.25 }));
ok(r.ok && r.now.rate === 1.25, 'W the podcast\'s speed from the watch');
r = await shelf(p, () => window.__watch.fire({ cmd: 'pause' }));
ok(r.ok && r.now.playing === false, 'W Pause from the watch pauses the podcast');
// A podcast played on the watch: its spot comes back to the phone
r = await shelf(p, (g) => window.__watch.fire({ cmd: 'audioSpot', guid: g, t: 734, dur: 3600, done: false, updated: Date.now() + 1000 }), pod.key);
ok(r.ok && await shelf(p, (g) => window.__shelf.audio[g].t, pod.key) === 734, 'W a spot from the watch\'s own playback lands on the phone (12:14)');
r = await shelf(p, (g) => window.__watch.fire({ cmd: 'audioSpot', guid: g, t: 5, dur: 3600, done: false, updated: 1 }), pod.key);
ok(r.ok && r.kept && await shelf(p, (g) => window.__shelf.audio[g].t, pod.key) === 734, 'W an older spot never overwrites a newer one');
// Last in YouTube (a video the phone hasn't kept) starts on the iPhone from the place the watch showed; its podcast lookup keeps nothing
r = await shelf(p, () => window.__watch.fire({ cmd: 'twin', key: 'lastYTabc12', entry: { type: 'video', key: 'lastYTabc12', title: 'Somewhere on YouTube', srcName: 'Someone', t: 200 } }));
ok(r.ok && !(await shelf(p, () => !!window.__shelf.videos.lastYTabc12)), 'W asking for a podcast version of a video the phone hasn\'t kept adds nothing to the phone');
r = await shelf(p, () => window.__watch.fire({ cmd: 'play', entry: { type: 'video', key: 'lastYTabc12', title: 'Somewhere on YouTube', srcName: 'Someone', t: 200 } }));
ok(await shelf(p, () => window.__shelf.current) === 'lastYTabc12' && await shelf(p, () => Math.round(window.__shelf.videos.lastYTabc12.t)) >= 190, 'W Last in YouTube played on the iPhone from the watch starts at 3:20, not 0:00');
// Shelf in the background: a video can't start (YouTube), so the phone says so and the shell notifies
await p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); });
r = await shelf(p, (e) => window.__watch.fire({ cmd: 'play', entry: e }), vid);
ok(r.ok === false && r.why === 'hidden', 'W with Shelf in the background, a video says "hidden" (the iPhone gets a tap-to-play notification)');
await p.evaluate(() => { delete document.visibilityState; });
// The shell keeps that play in its inbox (and so do commands that arrived while the page was asleep); it runs when Shelf is back
const hid = await shelf(p, () => 'w' + window.__watch.n);
await p.evaluate(([e, id]) => { window.__watch.inbox.push({ id: id, json: JSON.stringify({ cmd: 'play', entry: e, at: Date.now() - 60000 }) }); document.dispatchEvent(new Event('visibilitychange')); }, [vid, hid]);
await p.waitForFunction((id) => window.__watch.replies[id].ok, hid, { timeout: 5000 }).catch(() => {});
ok(await shelf(p, (id) => window.__watch.replies[id].ok, hid) && await shelf(p, () => window.__shelf.current) === vid.key, 'W the play that waited (tap the notification) starts when Shelf opens');
await p.evaluate((e) => { window.__watch.inbox.push({ id: 'old1', json: JSON.stringify({ cmd: 'play', entry: e, at: Date.now() - 20 * 60000 }) }); document.dispatchEvent(new Event('visibilitychange')); }, pod);
await p.waitForFunction(() => window.__watch.replies.old1, null, { timeout: 5000 }).catch(() => {});
ok(await shelf(p, () => window.__watch.replies.old1 && window.__watch.replies.old1.why) === 'old', 'W one older than 15 minutes is dropped, not played out of the blue');
await p.evaluate(() => { window.__watch.inbox.push({ id: 'old2', json: JSON.stringify({ cmd: 'toggle', at: Date.now() - 15000 }) }); document.dispatchEvent(new Event('visibilitychange')); });
await p.waitForFunction(() => window.__watch.replies.old2, null, { timeout: 5000 }).catch(() => {});
ok(await shelf(p, () => window.__watch.replies.old2 && window.__watch.replies.old2.why) === 'old', 'W a remote tap that waited over 10 s is dropped (no pause out of the blue)');
const dup = await shelf(p, () => { const before = Object.keys(window.__watch.replies).length; (window.__watch.listeners.command || []).forEach((f) => f({ id: 'w' + window.__watch.n, json: '{"cmd":"stop"}' })); return Object.keys(window.__watch.replies).length === before && !!window.__shelf.current; });
ok(dup, 'W the same command twice runs once');
r = await shelf(p, () => window.__watch.fire({ cmd: 'nonsense' }));
ok(r.ok === false && r.why === 'unknown', 'W an unknown command gets a plain "unknown", never silence');
const wline = await shelf(p, () => (window.__shelf.checks().find((x) => /^Apple Watch/.test(x.text)) || {}).text || '');
ok(/^Apple Watch: connected now · sent .+ · last tap /.test(wline), 'W the self-check has an Apple Watch line: ' + wline);
// The watch's Swift code is tested against these real messages (ios/ShelfWatchKit/Tests): SHELF_FIXTURES=1 records them again
if (process.env.SHELF_FIXTURES) {
  const fx = root + 'ios/ShelfWatchKit/Tests/ShelfWatchKitTests/Fixtures/', W = await shelf(p, () => ({ snaps: window.__watch.snaps, nows: window.__watch.nows, replies: window.__watch.replies }));
  const richest = W.snaps.map((x) => JSON.parse(x)).sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0];
  fs.writeFileSync(fx + 'snapshot.json', JSON.stringify(richest, null, 1));
  fs.writeFileSync(fx + 'nows.json', JSON.stringify(W.nows.map((x) => JSON.parse(x)), null, 1));
  fs.writeFileSync(fx + 'replies.json', JSON.stringify(W.replies, null, 1));
  console.log('  (recorded the watch fixtures)');
}
await ctx.close();

console.log('\n== Mac browser (no app)');
const mctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, permissions: ['clipboard-read', 'clipboard-write'] });
await installFakes(mctx); await mctx.addInitScript('window.__hour = 14.13;');
const m = await mctx.newPage(); m.on('pageerror', (e) => errors.push('mac: ' + e.message));
await m.goto(URL0); await m.waitForTimeout(500);
ok(await m.locator('#webNote').isVisible(), 'mac: says channels load in the iPhone app');
await m.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'https://www.youtube.com/watch?v=9bZkp7q19f0&t=1m'); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true })); });
await m.waitForTimeout(400);
ok(await m.evaluate(() => window.__shelf.current) === '9bZkp7q19f0' && await m.evaluate(() => window.__lastStart) === 57, 'mac: ⌘V plays the link from its &t= time');
ok(await m.locator('#vAiBtn').isHidden() && await m.locator('#vNotes').isHidden() && (await m.evaluate(() => window.__shelf.checks().map((c) => c.text))).includes('AI works in the iPhone app'), 'mac: no AI in the browser, one quiet line in the self-check');
await m.keyboard.press('Escape');
ok(await m.locator('.band.c0').count() === 1, 'mac: pasted video shows under Pasted');
await m.locator('.band.c0 [data-act="paste-url"]').click(); await m.waitForTimeout(150);
ok(await m.locator('#urlDlg[open]').count() === 1, 'mac: + URL next to Pasted opens a link box');
await m.fill('#urlInput', 'hello there'); await m.press('#urlInput', 'Enter'); await m.waitForTimeout(100);
ok(/isn't a YouTube link/.test(await m.locator('#urlMsg').textContent()), 'mac: a non-link says so');
await m.fill('#urlInput', 'https://youtu.be/dQw4w9WgXcQ'); await m.press('#urlInput', 'Enter'); await m.waitForTimeout(400);
ok(await m.locator('#urlDlg[open]').count() === 0 && await m.evaluate(() => window.__shelf.current) === 'dQw4w9WgXcQ', 'mac: a typed link plays');
await m.keyboard.press('Escape'); await m.waitForTimeout(150);
ok((await m.locator('.band.c0 .hd .tm').textContent()).trim().startsWith('2'), 'mac: Pasted counts it: ' + await m.locator('.band.c0 .hd .tm').textContent());
await m.locator('#statusBtn').click();
ok(!(await m.locator('#toneBtn').isVisible()) && !(await m.locator('#ytBtn').isVisible()) && !(await m.locator('#retryBtn').isVisible()) && await m.locator('#statusDot.good').count() === 1, 'mac: all good, no app-only buttons');
await m.locator('#checkMore summary').click(); await m.locator('#sendBtn').click(); await m.waitForTimeout(200);
const link = await m.evaluate(() => navigator.clipboard.readText());
ok(/#shelf=/.test(link), 'mac: shelf link copied');
await m.keyboard.press('Escape');
await m.screenshot({ path: SHOTS + '/e2e-mac.png' });
// the link carries the spot into the phone app
({ ctx, p } = await appPage());
await p.waitForTimeout(800);
await p.locator('#searchBtn').click(); await p.fill('#sq', link); await p.press('#sq', 'Enter'); await p.waitForTimeout(300);
ok(await shelf(p, () => !!window.__shelf.videos['9bZkp7q19f0']), 'phone: pasting the shelf link brings the spots over');
await ctx.close();
// opened as a file
const fctx = await browser.newContext(); await installFakes(fctx);
const fp = await fctx.newPage(); await fp.goto('file://' + root + 'index.html'); await fp.waitForTimeout(400);
await fp.locator('#statusBtn').click(); await fp.waitForTimeout(150);
ok((await fp.locator('#checkList').textContent()).includes('opened the file directly'), 'file: opened-as-file is explained');

console.log('\n== Sync: removals and speed changes are written down');
({ ctx, p } = await appPage());
await settle(p);
const goneOf = (pg) => shelf(pg, () => ((JSON.parse(localStorage.getItem('shelf.sync.gone') || 'null') || {}).v || {}).syncgone01x);
const pasteOne = (pg) => shelf(pg, () => { window.__shelf.videos.syncgone01x = { id: 'syncgone01x', t: 30, dur: 600, updated: Date.now(), title: 'Sync test video', author: 'Nobody' }; window.__shelf.push({ name: 'pasted' }); });
await pasteOne(p); await p.waitForTimeout(150);
await p.locator('#page [data-act="remove-video"][data-id="syncgone01x"]').click(); await p.waitForTimeout(150);
const goneAt = await goneOf(p);
await p.locator('#toast button', { hasText: 'Undo' }).click(); await p.waitForTimeout(150);
ok(goneAt > 0 && await goneOf(p) === undefined && await shelf(p, () => !!window.__shelf.videos.syncgone01x), 'sync: removing a video writes its removal to shelf.sync.gone, and Undo takes it out again');
await shelf(p, () => window.__shelf.push({ name: 'pasted' })); await p.waitForTimeout(150); // the last pasted video going took the page back
await p.locator('#page [data-act="remove-video"][data-id="syncgone01x"]').click(); await p.waitForTimeout(150);
ok(await goneOf(p) > 0 && await shelf(p, () => !window.__shelf.videos.syncgone01x), 'sync: a removal without Undo stays in shelf.sync.gone');
ok(await shelf(p, () => !!window.__prefs && !('shelf.sync.gone' in window.__prefs)), 'sync: shelf.sync.gone is not mirrored to the phone');
await playFrom('Medicine', 'Mehlman Medical', 'Renal');
const rateT = await shelf(p, () => Date.now());
await p.locator('#vRate [data-r="1.75"]').click(); await p.waitForTimeout(200);
const stamped = await shelf(p, () => ({ live: (window.__shelf.prefs.at || {})['rates.v:UCMehlmanMedicalxxxxxxxx'], saved: (JSON.parse(localStorage.getItem('resume.prefs.v1')).at || {})['rates.v:UCMehlmanMedicalxxxxxxxx'], rate: window.__shelf.prefs.rates['v:UCMehlmanMedicalxxxxxxxx'] }));
ok(stamped.rate === 1.75 && stamped.live >= rateT && stamped.saved === stamped.live, 'sync: changing a channel speed stamps prefs.at[\'rates.v:…\'] (and saves it): ' + JSON.stringify(stamped));
await ctx.close();

console.log('\n== Sync devices: two devices on the real sync store');
ok(syncNet.hits === 0, 'sync never started: no request reached the sync store during the whole run before this (' + syncNet.hits + ')');
ok(fs.readFileSync(root + 'index.html', 'utf8').includes("var SYNC_URL = '" + SYNC_URL + "';"), 'sync: the page uses the store at ' + SYNC_URL);
{
  const SyncM = createRequire(import.meta.url)('../src/sync.js');
  const SDOCS = ['videos', 'audio', 'library', 'courses', 'marks', 'prefs'];
  const docsOf = (pg) => pg.evaluate(() => { const s = window.__shelf; return { videos: { items: s.videos, gone: JSON.parse(localStorage.getItem('shelf.sync.gone') || '{}') }, audio: s.audio, library: s.lib.exportState(), courses: s.courses.exportState(), marks: s.marks.exportState(), prefs: s.prefs }; });
  const differ = async (a, b) => { const x = await docsOf(a), y = await docsOf(b); return SDOCS.filter((d) => !SyncM.same(x[d], y[d], d)); };
  const sstate = (pg) => pg.evaluate(() => window.__shelf.sync.state());
  const flush = (pg) => pg.evaluate(() => window.__shelf.sync.flush().then(() => 1));
  const checkNow = (pg) => pg.evaluate(() => window.__shelf.syncNow().then(() => 1));
  const settleSync = async (...pgs) => { for (let i = 0; i < 3; i++) for (const pg of pgs) await flush(pg); };
  const syncLine = (pg) => pg.evaluate(() => window.__shelf.checks().filter((c) => /^Sync/.test(c.text))[0] || null);
  const ticked = (pg) => pg.evaluate(() => { const o = {}; window.__shelf.courses.list().forEach((c) => Object.keys(c.ticks).forEach((v) => { if (c.ticks[v] === 1) o[c.id + ':' + v] = 1; })); return o; });
  const body = (pg) => pg.locator('#syncBody').textContent();
  const status = (pg) => pg.locator('#syncBody .syncst').textContent().catch(() => '');
  const waitBody = (pg, re, ms) => pg.waitForFunction((src) => new RegExp(src).test(document.querySelector('#syncBody').textContent), re.source, { timeout: ms || 15000 }).then(() => true, () => false);
  // Self-check › More › Sync devices
  const openSyncDlg = async (pg) => {
    await pg.locator('#statusBtn').click(); await pg.waitForTimeout(100);
    if (!(await pg.locator('#checkMore').evaluate((e) => e.open))) await pg.locator('#checkMore summary').click();
    await pg.locator('#syncBtn').click(); await pg.waitForTimeout(150);
  };
  // Every text the dialog showed, so "Checking…" can be seen even when it is quick
  const watchBody = (pg) => pg.evaluate(() => { window.__syncSeen = []; new MutationObserver(() => window.__syncSeen.push(document.querySelector('#syncBody').textContent)).observe(document.querySelector('#syncBody'), { childList: true, subtree: true, characterData: true }); });
  const seen = (pg) => pg.evaluate(() => window.__syncSeen || []);
  async function macDevice(url) {
    const c = await browser.newContext({ viewport: { width: 1280, height: 820 }, permissions: ['clipboard-read', 'clipboard-write'] });
    await installFakes(c); await c.addInitScript('window.__hour = 14.13;');
    const pg = await c.newPage();
    pg.on('pageerror', (e) => errors.push('sync mac: ' + e.message));
    pg.on('console', (mm) => { if (mm.type() === 'error' && !/Failed to load resource|net::ERR/.test(mm.text())) errors.push('sync mac: ' + mm.text()); });
    await pg.goto(url || URL0); await pg.waitForTimeout(600);
    return { c, pg };
  }
  const paste = async (pg, id, secs) => { await pg.evaluate((u) => window.__shelf.handleText(u), 'https://youtu.be/' + id); await pg.waitForTimeout(400); await pg.evaluate((s) => { window.__fake.advance(s); window.__shelf.capture(true); }, secs); await pg.keyboard.press('Escape'); await pg.waitForTimeout(150); };

  // Device 1: the phone (the app), with Mo's channels and courses from its first run
  ({ ctx, p } = await appPage({ ctxOpts: { permissions: ['clipboard-read', 'clipboard-write'] } }));
  await settle(p);
  const P = p, pctx = ctx;
  // Device 2: a Mac browser with a pasted video and a mark of its own
  let { c: mc, pg: M } = await macDevice();
  await paste(M, 'macvideo01x', 100);
  await M.evaluate(() => window.__shelf.marks.add({ vid: 'macvideo01x', title: 'Mac mark', t: 100 }));
  const macBefore = await docsOf(M);

  // Start on the phone, through the self-check
  await openSyncDlg(P);
  ok(await P.locator('#syncDlg[open]').count() === 1 && /Keep this device the same as your others: channels, sections, spots, course ticks, marks and speeds\./.test(await body(P)) && /Already started on another device\? Open its link on this one\./.test(await body(P)), 'sync off: Sync devices explains in one line and says how to join');
  await watchBody(P);
  await P.locator('#syncBody [data-act="sync-start"]').click();
  ok(await waitBody(P, /In sync · checked \d\d:\d\d/), 'start: the dialog says ' + await status(P));
  ok((await seen(P)).some((t) => /Checking…/.test(t)), 'start: it said Checking… first');
  ok(await P.evaluate((u) => window.__httpCalls.filter((c) => c.url === u && c.method === 'POST').length, SYNC_URL) >= 7, 'start: the phone app talks to the store the native way (one get, six puts)');
  await P.waitForTimeout(400); // phone writes are gathered for 300 ms
  ok(await P.evaluate(() => !!window.__prefs['shelf.sync.link'] && !!window.__prefs['shelf.sync.backup']), 'start: the link and a backup are kept on the phone too');
  await P.locator('#syncBody [data-act="sync-copy"]').click(); await P.waitForTimeout(300);
  ok((await P.locator('#toast').textContent()).includes('Copied. Open it on the other device. In the Shelf app, paste it into Search. Anyone with this link can read your shelf, so send it only to yourself.'), 'copy link: the toast says where to open it and to keep it private');
  const link = await P.evaluate(() => navigator.clipboard.readText().catch(() => '')) || await P.evaluate(() => window.__clip);
  ok(/^http:\/\/localhost:8765\/#sync=[0-9a-f]{64}$/.test(link), 'copy link: the link is this page with #sync= and the key: ' + link.slice(0, 40) + '…');
  await P.keyboard.press('Escape');

  // The Mac opens the link: the join dialog, then Add
  await M.close(); M = await mc.newPage(); M.on('pageerror', (e) => errors.push('sync mac: ' + e.message));
  M.on('console', (mm) => { if (mm.type() === 'error' && !/Failed to load resource|net::ERR/.test(mm.text())) errors.push('sync mac: ' + mm.text()); });
  await M.goto(link); await M.waitForTimeout(600);
  ok(await M.locator('#syncDlg[open]').count() === 1 && (await body(M)).startsWith('Join your shelf on this device? It has 0 channels and 0 ticked episodes of its own.'), 'join: opening the link asks: ' + (await body(M)).slice(0, 86));
  ok(await M.evaluate(() => location.hash) === '', 'join: the link is cleared from the address');
  ok(await M.locator('#syncBody button', { hasText: 'Add them to my shelf' }).count() === 1 && await M.locator('#syncBody button', { hasText: 'Replace them with my shelf' }).count() === 1 && await M.locator('#syncBody button', { hasText: 'Not now' }).count() === 1, 'join: Add, Replace and Not now');
  ok(/Add them to my shelfFor a device you already use Shelf on\.Replace them with my shelfFor a new device, or one with nothing worth keeping\. A copy is kept first\.Not now/.test(await body(M)), 'join: a line under Add and under Replace says which to pick');
  await watchBody(M);
  await M.locator('#syncBody button', { hasText: 'Add them to my shelf' }).click();
  ok(await waitBody(M, /In sync · checked \d\d:\d\d/) && (await seen(M)).some((t) => /Checking…/.test(t)), 'join add: Checking…, then ' + await status(M));
  await M.waitForTimeout(300);
  const pTicks = await ticked(P);
  ok(await M.evaluate(() => window.__shelf.lib.sources().length) === await P.evaluate(() => window.__shelf.lib.sources().length) && await M.evaluate(() => window.__shelf.courses.list().length) === 6, 'join add: the Mac has the phone\'s channels and six courses');
  ok(Object.keys(pTicks).length > 50 && JSON.stringify(Object.keys(await ticked(M)).sort()) === JSON.stringify(Object.keys(pTicks).sort()), 'join add: every tick from the phone is on the Mac (' + Object.keys(pTicks).length + ')');
  ok(await M.evaluate(() => !!window.__shelf.videos.macvideo01x && window.__shelf.marks.count === 1), 'join add: the Mac kept its own video and mark');
  await checkNow(P); await P.waitForTimeout(200);
  ok(await P.evaluate(() => !!window.__shelf.videos.macvideo01x && window.__shelf.videos.macvideo01x.t > 90 && window.__shelf.marks.list().some((m) => m.title === 'Mac mark')), 'join add: after its next check the phone has the Mac\'s spot and mark');
  await settleSync(P, M);
  ok((await differ(P, M)).length === 0, 'join add: both devices the same for every store: ' + (await differ(P, M)).join(', '));

  // Changes on the Mac: a tick, a mark and a speed go 8 s after the change by themselves; the spot waits for its 90 s, or leaving the page
  await M.evaluate(() => { window.__shelf.courses.tick('PLpeds0000000000', 'peds000120q', true); window.__shelf.marks.add({ vid: 'macvideo01x', title: 'Second Mac mark', t: 200 }); });
  await paste(M, 'macvideo02x', 60);
  await M.evaluate(() => window.__shelf.handleText('https://youtu.be/macvideo01x')); await M.waitForTimeout(400);
  await M.locator('#vRate [data-r="1.25"]').click(); await M.waitForTimeout(150); await M.keyboard.press('Escape');
  const macAt = await M.evaluate(() => window.__shelf.prefs.at);
  await M.waitForTimeout(10000);
  await checkNow(P); await P.waitForTimeout(200);
  ok(await P.evaluate(() => window.__shelf.courses.get('PLpeds0000000000').ticks.peds000120q === 1 && window.__shelf.marks.list().some((m) => m.title === 'Second Mac mark') && window.__shelf.prefs.rates['v:fake channel'] === 1.25), 'Mac to phone: a tick, a mark and a speed arrive with no tap, after the Mac\'s own check 8 s later');
  ok(await P.evaluate(() => !window.__shelf.videos.macvideo02x), 'Mac to phone: the new spot waits (videos go at most every 90 s)');
  ok(JSON.stringify(await P.evaluate(() => window.__shelf.prefs.at['rates.v:fake channel'])) === JSON.stringify(macAt['rates.v:fake channel']), 'Mac to phone: the speed keeps the Mac\'s time; adopting stamps nothing');
  await flush(M); await checkNow(P);
  ok(await P.evaluate(() => window.__shelf.videos.macvideo02x && window.__shelf.videos.macvideo02x.t > 50), 'Mac to phone: the spot arrives once the Mac leaves the page (flush)');

  // Changes on the phone: a channel, a tick, a mark and a speed from the player, a spot
  await P.evaluate(() => window.__shelf.lib.add('https://feeds.example.com/ezra?token=abc', 'sleep'));
  await P.evaluate(() => window.__shelf.courses.tick('PLpeds0000000000', 'peds000121q', true));
  await playFrom('Medicine', 'Mehlman Medical', 'Renal');
  await P.locator('#vRate [data-r="1.75"]').click(); await P.waitForTimeout(200);
  await P.evaluate(() => window.__fake.advance(150)); await P.waitForTimeout(1300);
  await P.locator('#vMark').click(); await P.waitForTimeout(200);
  await P.evaluate(() => window.__shelf.capture(true));
  await P.locator('[data-act="close-video"]').first().click(); await P.waitForTimeout(200);
  const renal = await P.evaluate(() => Object.keys(window.__shelf.videos).filter((k) => /Renal/.test(window.__shelf.videos[k].title || ''))[0]);
  await flush(P); await checkNow(M); await M.waitForTimeout(200);
  ok(await M.evaluate(() => window.__shelf.lib.sources().some((s) => s.name === 'The Ezra Klein Show' && s.type === 'podcast' && s.private)), 'phone to Mac: the channel added on the phone is there');
  ok(await M.evaluate(() => window.__shelf.courses.get('PLpeds0000000000').ticks.peds000121q === 1 && window.__shelf.courses.get('PLpeds0000000000').ticks.peds000120q === 1), 'phone to Mac: the phone\'s tick is there, and the Mac\'s own is kept');
  ok(await M.evaluate(() => window.__shelf.prefs.rates['v:UCMehlmanMedicalxxxxxxxx'] === 1.75 && window.__shelf.marks.count === 3), 'phone to Mac: the speed and the mark from the player are there');
  ok(!!renal && await M.evaluate((id) => window.__shelf.videos[id] && window.__shelf.videos[id].t > 100, renal), 'phone to Mac: the spot in the Renal video is there');
  await settleSync(P, M);
  ok((await differ(P, M)).length === 0, 'both ways: the devices are the same for every store again: ' + (await differ(P, M)).join(', '));
  const all = Object.assign({}, pTicks, { 'PLpeds0000000000:peds000120q': 1, 'PLpeds0000000000:peds000121q': 1 });
  for (const [nm, pg] of [['phone', P], ['Mac', M]]) { const t = await ticked(pg); ok(Object.keys(all).every((k) => t[k] === 1), 'nothing lost: every tick made on either is ticked on the ' + nm); }

  // Step 2 CK moved to 3 Feb 2027. A device that still holds the goal on 22 Dec, saved later than anything the phone
  // has (as a page left open on the old build would send it), cannot bring 22 Dec back: the phone moves the copy as it
  // arrives and puts it back fixed, so the other device ends on 3 Feb too
  const goalOf = (pg) => pg.evaluate(() => { const s = window.__shelf, v = JSON.parse(localStorage.getItem('resume.prefs.v1') || '{}'); return { live: s.prefs.goal && s.prefs.goal.date, saved: v.goal && v.goal.date, at: (s.prefs.at || {}).goal, exam: s.courses.daysLeft() }; });
  const lateT = await M.evaluate(() => { const pr = window.__shelf.prefs, t = Date.now(); pr.goal = { name: 'Step 2 CK', date: '2026-12-22' }; pr.at = pr.at || {}; pr.at.goal = t; return t; });
  await flush(M); await flush(P); await P.waitForTimeout(200);
  let gp = await goalOf(P);
  ok(gp.live === '2027-02-03' && gp.saved === '2027-02-03' && gp.at === lateT + 1, 'goal moved: an old copy with 22 Dec and a later time reaches the phone and is moved to 3 Feb 2027, its time plus one: ' + JSON.stringify(gp));
  await flush(M); await M.waitForTimeout(200); await settleSync(P, M);
  const gm = await goalOf(M); gp = await goalOf(P);
  ok(gm.live === '2027-02-03' && gm.saved === '2027-02-03' && gm.at === lateT + 1 && gp.live === '2027-02-03' && gp.exam === gm.exam, 'goal moved: the device that sent 22 Dec ends on 3 Feb 2027 too, and the phone keeps it: ' + JSON.stringify(gm));
  ok((await differ(P, M)).length === 0, 'goal moved: both devices the same for every store: ' + (await differ(P, M)).join(', '));
  // A day Mo sets by hand after that is his, and wins on both
  const handT = await M.evaluate(() => { const pr = window.__shelf.prefs, t = Date.now() + 5; pr.goal = { name: 'Step 2 CK', date: '2027-02-24' }; pr.at.goal = t; return t; });
  await flush(M); await flush(P); await settleSync(P, M);
  gp = await goalOf(P);
  ok(gp.live === '2027-02-24' && gp.at === handT && (await goalOf(M)).live === '2027-02-24', 'goal moved: a day Mo sets by hand later (24 Feb) wins on both devices: ' + JSON.stringify(gp));
  await M.evaluate(() => { const pr = window.__shelf.prefs; delete pr.goal; pr.at.goal = Date.now() + 10; });
  await flush(M); await flush(P); await settleSync(P, M);
  ok(await P.evaluate(() => !window.__shelf.prefs.goal) && (await differ(P, M)).length === 0, 'goal moved: and a reset on one device clears it on both (back to the day Shelf holds)');

  // A video removed, synced, then Undo: it stays back on both
  await shelf(P, () => window.__shelf.push({ name: 'pasted' })); await P.waitForTimeout(200);
  await P.locator('#page [data-act="remove-video"][data-id="macvideo01x"]').click(); await P.waitForTimeout(150);
  await flush(P); await checkNow(M);
  ok(await M.evaluate(() => !window.__shelf.videos.macvideo01x), 'remove: the video removed on the phone goes from the Mac');
  await P.locator('#toast button', { hasText: 'Undo' }).click(); await P.waitForTimeout(150);
  await flush(P); await checkNow(M); await checkNow(P); await flush(M); await checkNow(P); await checkNow(M);
  ok(await M.evaluate(() => !!window.__shelf.videos.macvideo01x) && await P.evaluate(() => !!window.__shelf.videos.macvideo01x), 'Undo: the video is back on both after the next checks');
  await P.locator('#todayBtn').click(); await P.waitForTimeout(200);

  // The self-check's line, and the problem line after 5 minutes of failures
  let line = await syncLine(M);
  ok(line && line.ok === 1 && /^Sync: up to date, checked \d\d:\d\d$/.test(line.text), 'self-check: ' + (line && line.text));
  await M.locator('#statusBtn').click(); await M.waitForTimeout(100);
  if (!(await M.locator('#checkAll').evaluate((e) => e.open))) await M.locator('#checkAll summary').click();
  ok(/Sync: up to date, checked \d\d:\d\d/.test(await M.locator('#checkList').textContent()), 'self-check: the line is in the list');
  await M.keyboard.press('Escape');
  syncNet.down = true;
  await checkNow(M);
  line = await syncLine(M);
  ok(line && line.ok === 2 && line.text === 'Sync: checking…' && /Couldn't reach the sync store/.test((await sstate(M)).lastErr), 'store down: a fresh failure reads Sync: checking… (' + (await sstate(M)).lastErr + ')');
  await M.evaluate(() => { window.__realNow = Date.now; Date.now = () => window.__realNow.call(Date) + 6 * 60000; });
  await checkNow(M);
  line = await syncLine(M);
  ok(line && line.ok === 0 && /^Sync has not worked since \d\d:\d\d: Couldn't reach the sync store\. Check your internet\. Your changes are safe on this device\.$/.test(line.text), 'store down for over 5 minutes: ' + (line && line.text));
  await M.locator('#statusBtn').click(); await M.waitForTimeout(100);
  ok(/Sync has not worked since/.test(await M.locator('#checkProblems').textContent()) && await M.locator('#statusDot.bad').count() === 1, 'store down: the self-check shows it as a problem');
  await M.keyboard.press('Escape');
  await M.evaluate(() => { Date.now = window.__realNow; });
  syncNet.down = false;
  await checkNow(M);
  line = await syncLine(M);
  ok(line && line.ok === 1, 'store back: the line is good again');

  // A phone that lost its web storage gets the link back from the phone's own copy (a damaged one is ignored)
  const phonePrefs = await P.evaluate(() => window.__prefs);
  let t2 = await appPage({ prefs: phonePrefs });
  await settle(t2.p); await t2.p.waitForFunction(() => window.__shelf.sync.state().lastOk > 0, null, { timeout: 15000 }).catch(() => {});
  const st2 = await sstate(t2.p);
  ok(st2.on && st2.link.slice(-64) === link.slice(-64) && st2.lastOk > 0 && !st2.lastErr, 'phone restore: the link comes back from the phone and its first check works');
  await t2.ctx.close();
  t2 = await appPage({ prefs: Object.assign({}, phonePrefs, { 'shelf.sync.link': '{"key":"broken' }) });
  await settle(t2.p);
  ok(!(await sstate(t2.p)).on, 'phone restore: a damaged link on the phone is ignored');
  await t2.ctx.close();

  // Put this device back (the Mac): sync off, its own things back, nothing sent after
  await openSyncDlg(M);
  const back = M.locator('#syncBody [data-act="sync-back"]');
  ok(await back.count() === 1 && /^Put this device back as it was on \d{1,2} [A-Z][a-z]{2}, \d\d:\d\d$/.test((await back.textContent()).trim()), 'put back: offered: ' + (await back.textContent()).trim());
  await back.click(); await M.waitForTimeout(100);
  ok(/^Tap again to put this device back/.test((await back.textContent()).trim()) && (await sstate(M)).on, 'put back: asks once more first');
  await back.click();
  await M.waitForTimeout(1500); await M.waitForFunction(() => window.__shelf && window.__shelf.sync, null, { timeout: 10000 });
  const macAfter = await docsOf(M);
  ok(!(await sstate(M)).on && (await M.evaluate(() => window.__shelf.lib.sources().length)) === 0 && (await M.evaluate(() => window.__shelf.courses.list().length)) === 0, 'put back: sync is off, no channels or courses (it had none)');
  // (its channel list had never been saved, so it starts afresh with a new start time, as it did before)
  const asWas = (d) => d === 'library' ? JSON.stringify([macAfter.library.sections, macAfter.library.sources]) === JSON.stringify([macBefore.library.sections, macBefore.library.sources]) : SyncM.same(macAfter[d], macBefore[d], d);
  ok(SDOCS.every(asWas), 'put back: every store is as it was before the join: ' + SDOCS.filter((d) => !asWas(d)).join(', '));
  let h0 = mc.syncHits;
  await paste(M, 'macvideo05x', 30); await M.evaluate(() => { window.__shelf.marks.add({ vid: 'macvideo05x', title: 'after', t: 1 }); window.dispatchEvent(new Event('online')); });
  await M.evaluate(() => window.__shelf.syncNow()); await M.waitForTimeout(9000);
  ok(mc.syncHits === h0, 'put back: nothing goes to the store after it');
  await mc.close();

  // Turn sync off (the phone): nothing goes out after it
  await openSyncDlg(P);
  await P.locator('#syncBody [data-act="sync-off"]').click(); await P.waitForTimeout(200);
  ok(!(await sstate(P)).on && /Start sync here/.test(await body(P)) && /Sync is off/.test(await P.locator('#toast').textContent()), 'turn off: the dialog is back to Start sync here');
  ok(!(await syncLine(P)), 'turn off: no sync line in the self-check');
  ok(await P.evaluate(() => window.__shelf.lib.sources().length) > 9 && await P.evaluate(() => window.__shelf.marks.count) === 3, 'turn off: everything on the device stays');
  await P.keyboard.press('Escape');
  h0 = pctx.syncHits;
  await P.evaluate(() => { window.__shelf.courses.tick('PLpeds0000000000', 'peds000122q', true); window.dispatchEvent(new Event('online')); return window.__shelf.syncNow(); });
  await P.waitForTimeout(9000);
  ok(pctx.syncHits === h0, 'turn off: no request after it, even after a change, a check and coming online');

  // Second run: start again (a new shelf); another Mac pastes the link into Search and joins with Replace
  await openSyncDlg(P);
  await P.locator('#syncBody [data-act="sync-start"]').click();
  ok(await waitBody(P, /In sync · checked/), 'second run: started again');
  await P.locator('#syncBody [data-act="sync-copy"]').click(); await P.waitForTimeout(200);
  const link2 = await P.evaluate(() => navigator.clipboard.readText().catch(() => '')) || await P.evaluate(() => window.__clip);
  ok(link2 !== link && /#sync=[0-9a-f]{64}$/.test(link2), 'second run: a new link');
  await P.keyboard.press('Escape');
  ({ c: mc, pg: M } = await macDevice());
  await paste(M, 'macvideo03x', 80);
  await M.evaluate(() => window.__shelf.marks.add({ vid: 'macvideo03x', title: 'Mine only', t: 80 }));
  await M.locator('#searchBtn').click(); await M.fill('#sq', link2); await M.press('#sq', 'Enter'); await M.waitForTimeout(300);
  ok(await M.locator('#syncDlg[open]').count() === 1 && /^Join your shelf on this device\? It has 0 channels and 0 ticked episodes of its own\./.test(await body(M)), 'Search: pasting the link opens the join dialog');
  await M.locator('#syncBody button', { hasText: 'Replace them with my shelf' }).click();
  ok(await waitBody(M, /In sync · checked/), 'join replace: In sync');
  await M.waitForTimeout(300);
  ok(await M.evaluate(() => !window.__shelf.videos.macvideo03x && !window.__shelf.marks.list().some((m) => m.title === 'Mine only')), 'join replace: the Mac\'s own video and mark are gone (kept in its backup)');
  await checkNow(P); await settleSync(P, M);
  ok((await differ(P, M)).length === 0 && await P.evaluate(() => !window.__shelf.videos.macvideo03x), 'join replace: the Mac ends the same as the phone, and nothing of the Mac\'s reached the phone: ' + (await differ(P, M)).join(', '));
  ok(await M.locator('#syncBody [data-act="sync-back"]').count() === 1, 'join replace: Put this device back is offered');
  await mc.close();
  await ctx.close();

  // A phone whose start failed (its storage could not be read): turning sync off still takes the link off the phone,
  // so sync doesn't turn itself back on at the next start
  {
    const lk = JSON.stringify({ key: 'ab'.repeat(32), joined: 0, docs: {} });
    const t3 = await appPage({ prefs: { 'shelf.sync.link': lk }, shell: { prefFail: true, web: { 'shelf.sync.link': lk } } });
    await t3.p.waitForTimeout(1500);
    ok((await sstate(t3.p)).on && await t3.p.evaluate(() => window.__prefs['shelf.sync.link']) !== 'null', 'failed phone start: sync is on, and the phone holds the link');
    await t3.p.evaluate(() => window.__shelf.sync.off()); await t3.p.waitForTimeout(500);
    ok(!(await sstate(t3.p)).on && await t3.p.evaluate(() => window.__prefs['shelf.sync.link']) === 'null', 'failed phone start: Turn sync off clears the link on the phone too');
    await t3.p.evaluate(() => localStorage.setItem('fake.prefFail', '0'));
    await t3.p.reload(); await t3.p.waitForTimeout(1500);
    ok(!(await sstate(t3.p)).on && !(await t3.p.evaluate(() => localStorage.getItem('shelf.sync.link'))), 'failed phone start: after the next start (phone readable again) sync stays off');
    await t3.ctx.close();
  }
}

console.log('\n== X Desktop Chrome with the Shelf extension (faked)');
async function extPage({ url = URL0, ext = {}, fakes = {}, ctxOpts = {}, bridge = true, init = '' } = {}) {
  const c = await browser.newContext({ viewport: { width: 1280, height: 820 }, permissions: ['clipboard-read', 'clipboard-write'], ...ctxOpts });
  await installFakes(c, fakes); await c.addInitScript('window.__hour = 14.13;');
  if (bridge) await c.addInitScript(EXT(ext));
  if (init) await c.addInitScript(init);
  const pg = await c.newPage();
  pg.on('pageerror', (e) => errors.push('ext: ' + e.message));
  pg.on('console', (mm) => { if (mm.type() === 'error' && !/Failed to load resource|net::ERR/.test(mm.text())) errors.push('ext: ' + mm.text()); });
  await pg.goto(url);
  return { c, pg };
}
let xc, x;
// A signed-in account whose history page is empty (YouTube's page, with its data)
({ c: xc, pg: x } = await extPage({ fakes: { fresh: true }, init: "window.__hist = { html: '<script>var ytInitialData = {};</script>' };" }));
await settle(x);
ok(await x.evaluate(() => document.documentElement.getAttribute('data-shelf-ext')) === '1.0.0' && await x.evaluate(() => !document.documentElement.classList.contains('in-app')), 'X the page knows the extension is there, and is not the phone app');
ok(await shelf(x, () => window.__shelf.lib.sources().length) === 9, 'X channels load on first run (all nine found)');
ok(await x.locator('#webNote').isHidden(), 'X with the extension the "set it up" note is hidden');
ok((await shelf(x, () => window.__extCalls)).some((c) => /youtube\.com\/@/.test(c.url)), 'X channel pages are read through the extension');
await x.waitForFunction(() => window.__shelf.checks().some((c) => /^Running with the Shelf extension v1\.0\.0$/.test(c.text)), null, { timeout: 6000 }).catch(() => {});
ok((await shelf(x, () => window.__shelf.checks())).some((c) => c.ok === 1 && c.text === 'Running with the Shelf extension v1.0.0'), 'X the self-check says: Running with the Shelf extension v1.0.0');
await x.waitForFunction(() => document.querySelector('#statusDot').classList.contains('good'), null, { timeout: 6000 }).catch(() => {});
ok(await x.locator('#statusDot.good').count() === 1, 'X the corner is green');
// Search, and play a result
await x.locator('#searchBtn').click();
await x.fill('#sq', 'renal'); await x.press('#sq', 'Enter'); await x.waitForTimeout(500);
ok(await x.locator('#page .item').count() >= 1 && (await x.locator('#page .item').first().textContent()).includes('Renal'), 'X search returns results');
await x.locator('#page .item').first().click(); await x.waitForTimeout(400);
ok(await x.locator('#vsheet.open').count() === 1 && await shelf(x, () => window.__fake.getPlayerState()) === 1, 'X a result plays');
// A link that leaves for YouTube on purpose carries the pass marker
const pass1 = await x.evaluate(() => { const a = document.querySelector('#ytLink'); let h; a.addEventListener('click', (e) => { e.preventDefault(); h = a.href; }, { once: true }); a.click(); return h; });
ok(/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}.*[?&]shelf=pass$/.test(pass1), 'X the player\'s YouTube link carries shelf=pass: ' + pass1);
await x.locator('[data-act="close-video"]').click();
await x.locator('[data-act="back"]').click(); await x.waitForTimeout(150);
await x.locator('#todayBtn').click(); await x.waitForTimeout(150);
const passHome = await x.evaluate(() => { const a = document.querySelector('#ytHome'); let h; a.addEventListener('click', (e) => { e.preventDefault(); h = a.href; }, { once: true }); a.click(); return h; });
ok(passHome === 'https://www.youtube.com/?shelf=pass', 'X Today\'s YouTube button carries shelf=pass: ' + passHome);
// Last in YouTube and the History page, from the fake history
await x.evaluate((h) => { window.__hist = { html: h }; window.__shelf.refreshLastYT(true); }, HIST); await x.waitForTimeout(400);
ok(/Never Gonna/.test(await x.locator('#ytLastT').textContent()) && /Rick/.test(await x.locator('#ytLastK').textContent()), 'X Last in YouTube fills from the history: ' + await x.locator('#ytLastT').textContent());
await x.locator('[data-act="yt-hist"]').first().click(); await x.waitForTimeout(400);
ok(/YouTube history/.test(await x.locator('#page h1').textContent()) && await x.locator('#page .item').count() >= 2 && /Never Gonna/.test(await x.locator('#page').textContent()), 'X the History page fills from the history');
ok((await shelf(x, () => window.__extCalls)).some((c) => /feed\/history/.test(c.url) && !(c.headers && c.headers.Cookie)), 'X history is read as the browser\'s own account (no Cookie header sent by Shelf)');
await x.locator('[data-act="back"]').click(); await x.waitForTimeout(150);
// Signed out of YouTube in the browser: the existing signed-out states show, and Sign in again opens a tab
await x.evaluate(() => { window.__hist = { signedIn: false }; window.__shelf.refreshLastYT(true); }); await x.waitForTimeout(400);
ok(/signed out/i.test(await x.locator('#ytLastK').textContent()), 'X signed out of YouTube: Last in YouTube says so: ' + await x.locator('#ytLastK').textContent());
const popup = x.waitForEvent('popup', { timeout: 3000 }).catch(() => null);
await x.locator('#ytLastTx').click();
const pu = await popup;
ok(!!pu && pu.url() === 'https://www.youtube.com/signin?shelf=pass', 'X Sign in again opens YouTube\'s sign-in with shelf=pass in a new tab: ' + (pu && pu.url()));
if (pu) await pu.close().catch(() => {});
await x.evaluate((h) => { window.__hist = { html: h }; document.dispatchEvent(new Event('visibilitychange')); }, HIST); await x.waitForTimeout(700);
ok(/Never Gonna/.test(await x.locator('#ytLastT').textContent()) && !/signed out/i.test(await x.locator('#ytLastK').textContent()), 'X back in the Shelf tab, it reads the history again and is signed in');
await xc.close();
// An incoming YouTube link at start (what the redirect sends)
({ c: xc, pg: x } = await extPage({ url: URL0 + '#open=https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42' }));
await x.waitForTimeout(900);
const st42 = await x.evaluate(() => window.__lastStart);
ok(await shelf(x, () => window.__shelf.current) === 'dQw4w9WgXcQ' && st42 >= 38 && st42 <= 42, 'X #open= with a watch link plays that video near 42 s (started at ' + st42 + ')');
ok(await x.evaluate(() => location.hash) === '', 'X the #open= address is cleared after use');
// while open: a playlist link opens its page; other links are ignored
await x.locator('[data-act="close-video"]').click(); await x.waitForTimeout(300);
await x.evaluate(() => { location.hash = '#open=https://www.youtube.com/playlist?list=PLpeds0000000000'; }); await x.waitForTimeout(800);
ok(await shelf(x, () => { const s = window.__shelf.stack; return s.length && s[s.length - 1].name === 'plist' && s[s.length - 1].id; }) === 'PLpeds0000000000', 'X #open= with a playlist link opens its page');
await x.evaluate(() => { location.hash = '#open=https://example.com/watch?v=dQw4w9WgXcQ'; }); await x.waitForTimeout(400);
await x.evaluate(() => { location.hash = '#open=https://www.youtube.com/feed/subscriptions'; }); await x.waitForTimeout(400);
ok(await x.evaluate(() => location.hash) === '' && await x.locator('#toast.show').count() === 0 && await shelf(x, () => !window.__shelf.current), 'X other links are ignored quietly (no video, no message, address cleared)');
await xc.close();
// The bridge fails: reads fail and the self-check says so
({ c: xc, pg: x } = await extPage({ ext: { down: true } }));
await x.waitForTimeout(2500);
ok((await shelf(x, () => window.__shelf.checks())).some((c) => c.ok === 0 && /Shelf extension v1\.0\.0 is on but can't read other sites/.test(c.text)), 'X when reads fail the self-check has a problem line');
await xc.close();
// No extension, desktop: the note says what to do, with a Set it up dialog
({ c: xc, pg: x } = await extPage({ bridge: false }));
await x.waitForTimeout(500);
ok(await x.locator('#webNote').isVisible() && /Shelf extension in Chrome/.test(await x.locator('#webNote').textContent()) && await x.locator('#webNote [data-act="ext-setup"]').count() === 1, 'X without the bridge the note says channels, search and history need the extension, with Set it up');
ok(!/—/.test(await x.locator('#webNote').textContent()), 'X the note has no em-dash');
await x.locator('#webNote [data-act="ext-setup"]').click(); await x.waitForTimeout(200);
ok(await x.locator('#extDlg[open]').count() === 1 && await x.locator('#extDlg li').count() === 3 && await x.locator('#extDlg a[href="shelf-extension.zip"]').count() === 1, 'X Set it up opens the three steps with a download link');
await xc.close();
// A phone browser without the extension keeps today's wording
const pctx = await browser.newContext({ ...phone, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }); await installFakes(pctx); await pctx.addInitScript('window.__hour = 14.13;');
const pp = await pctx.newPage(); await pp.goto(URL0); await pp.waitForTimeout(400);
ok(/Shelf app/.test(await pp.locator('#webNote').textContent()) && await pp.locator('#webNote [data-act="ext-setup"]').count() === 0, 'X a phone browser keeps the old note');
await pctx.close();

ok(errors.length === 0, 'no script errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
