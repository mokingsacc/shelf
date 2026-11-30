// The real extension in a real Chromium (no internet needed). Usage: node dev/test/ext.mjs
// A copy of extension/ is loaded with http://localhost:8765/* added to its content-script matches (the test page stands in
// for the Shelf page) and localhost to its host permissions. Part 1: the bridge and the fetch rules. Part 2: the switch and the YouTube redirect rules.
// Part 3: guard.js on stubbed YouTube pages (hiding, autoplay, and the redirect inside YouTube), the hide list, and the self-reload.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';

const root = new URL('../../', import.meta.url).pathname;
let failures = 0;
const ok = (cond, msg) => { console.log((cond ? '  PASS ' : '  FAIL ') + msg); if (!cond) failures++; };

// The extension, copied, with the test page added to its matches
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-ext-'));
const extDir = path.join(tmp, 'extension');
fs.cpSync(path.join(root, 'extension'), extDir, { recursive: true });
const mf = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
mf.content_scripts[0].matches.push('http://localhost:8765/*');
mf.host_permissions.push('http://localhost/*', 'http://127.0.0.1/*'); // the real one reads https only; the test's other site is plain http
fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(mf, null, 2));

// Two local servers: the "Shelf page" (8765) and another site that gives a page no permission to read it (8766, no CORS headers)
const seen = [];
const page = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(req.url === '/app' ? fs.readFileSync(path.join(root, 'index.html')) : '<!doctype html><title>stub</title><p>page</p>');
}).listen(8765);
const other = http.createServer((req, res) => {
  seen.push({ url: req.url, method: req.method, headers: req.headers });
  let body = '';
  req.on('data', (c) => body += c);
  req.on('end', () => { res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'a=b' }); res.end('secret from the other site ' + req.method + ' ' + body); });
}).listen(8766);

let ctx;
try {
  ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + extDir, '--load-extension=' + extDir]
  });
} catch (e) {
  console.log('  FAIL could not start Chromium with the extension: ' + e.message.split('\n')[0]);
  process.exit(1);
}
let sw = ctx.serviceWorkers()[0];
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 }).catch(() => null);
ok(!!sw && /^chrome-extension:\/\/[a-z]+\/background\.js$/.test(sw.url()), 'the extension loads and its service worker runs: ' + (sw && sw.url()));
if (!sw) { console.log('\nThe extension could not be loaded in this Chromium.'); process.exit(1); }

// Shelf's own pages are stubbed (there is no internet here)
await ctx.route('https://mokingsacc.github.io/**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Shelf stub</title><p>shelf</p>' }));

const ask = (pg, op, args, ms = 4000) => pg.evaluate(([op, args, ms]) => new Promise((res) => {
  const id = 'q' + Math.random();
  const t = setTimeout(() => { removeEventListener('message', f); res({ timeout: true }); }, ms);
  const f = (e) => { const m = e.data; if (e.source === window && m && m.shelfExt === 'answer' && m.id === id) { clearTimeout(t); removeEventListener('message', f); res(m); } };
  addEventListener('message', f);
  postMessage({ shelfExt: 'ask', id, op, args }, location.origin);
}), [op, args, ms]);

console.log('\n== a The bridge');
const p = await ctx.newPage();
await p.addInitScript(() => { window.__early = document.documentElement && document.documentElement.getAttribute('data-shelf-ext'); });
await p.goto('http://localhost:8765/');
ok(await p.evaluate(() => document.documentElement.getAttribute('data-shelf-ext')) === mf.version, 'the content script marks the page with the extension version (' + mf.version + ')');
const a1 = await ask(p, 'fetch', { url: 'http://localhost:8766/feed.xml' });
ok(a1.r && a1.r.ok && a1.r.status === 200 && /secret from the other site GET/.test(a1.r.text), 'a read of another site (no CORS headers) comes back through the bridge: ' + JSON.stringify(a1).slice(0, 200));
ok(await p.evaluate(() => fetch('http://localhost:8766/feed.xml').then(() => 'read', () => 'blocked')) === 'blocked', 'the page alone cannot read that site (so the extension is what makes it work)');
const a2 = await ask(p, 'fetch', { url: 'http://localhost:8766/post', method: 'POST', body: '{"a":1}', headers: { 'Content-Type': 'application/json', 'X-Mine': 'yes', Cookie: 'sneaky=1', Origin: 'https://evil.example', Referer: 'https://evil.example/', 'User-Agent': 'Nope', 'Sec-Fetch-Mode': 'x', 'Proxy-Authorization': 'x' } });
ok(a2.r && /POST \{"a":1\}/.test(a2.r.text), 'a POST goes through with its body');
const last = seen[seen.length - 1];
ok(!last.headers.origin, 'Shelf\'s own reads go out without an Origin header, as the phone app\'s do: ' + last.headers.origin);
ok(last.headers['x-mine'] === 'yes' && !last.headers.cookie && last.headers.origin !== 'https://evil.example' && last.headers.referer !== 'https://evil.example/' && last.headers['user-agent'] !== 'Nope' && !last.headers['proxy-authorization'], 'headers a page must not set are dropped, others kept: ' + JSON.stringify({ cookie: last.headers.cookie, origin: last.headers.origin, ua: (last.headers['user-agent'] || '').slice(0, 20) }));
for (const bad of ['file:///etc/hostname', 'ftp://example.com/x', 'http://example.com/', 'data:text/plain,hi', 'javascript:1', 'not a url']) {
  const a = await ask(p, 'fetch', { url: bad });
  ok(!!a.error && !a.r, 'refused: ' + bad + ' (' + (a.error || 'ANSWERED') + ')');
}
const a3 = await ask(p, 'fetch', { url: 'http://localhost:8766/x', method: 'PUT' });
ok(!!a3.error, 'refused: a PUT');
const before = seen.length;
await ask(p, 'fetch', { url: 'http://localhost:8766/cookie-check' });
const cc = seen[seen.length - 1];
ok(seen.length === before + 1 && !cc.headers.cookie, 'other sites are read without cookies (credentials omitted)');
const a4 = await ask(p, 'nope', {});
ok(a4.timeout || a4.error, 'an unknown question gets no data: ' + JSON.stringify(a4).slice(0, 80));
const st = await ask(p, 'state', {});
ok(st.r && st.r.bounce === false, 'state: the switch is off');
// A page that is not Shelf gets no bridge and no answers
const p2 = await ctx.newPage();
await p2.goto('http://127.0.0.1:8765/');
ok(await p2.evaluate(() => document.documentElement.getAttribute('data-shelf-ext')) === null, 'a page that is not Shelf is not marked');
ok((await ask(p2, 'fetch', { url: 'http://localhost:8766/x' }, 1500)).timeout === true, 'and a message from it is never answered');
await p2.close();

// The real Shelf page with the real extension: Shelf sees the extension and its first read goes through it
const app = await ctx.newPage();
await ctx.route('https://www.youtube.com/iframe_api', (rt) => rt.abort());
await app.goto('http://localhost:8765/app'); await app.waitForTimeout(2500);
const selfCheck = await app.evaluate(() => window.__shelf.checks().map((c) => c.text));
ok(selfCheck.some((t) => t.indexOf('Shelf extension v' + mf.version) >= 0) && await app.evaluate(() => document.querySelector('#webNote').hidden), 'Shelf itself sees the real extension: ' + selfCheck.find((t) => /extension/.test(t)));
await app.close();

console.log('\n== b The switch (off unless Mo turns it on)');
const rulesOn = () => sw.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()).then((x) => x.join() === 'bounce');
const store = (o) => sw.evaluate((o) => chrome.storage.local.set(o), o);
const waitRules = async (want) => { for (let i = 0; i < 30 && (await rulesOn()) !== want; i++) await p.waitForTimeout(100); return (await rulesOn()) === want; };
ok(await sw.evaluate(() => chrome.storage.local.get(null).then((o) => o.bounce === false && !('bounceOffUntil' in o))), 'after install the switch is stored as off');
ok(!(await rulesOn()), 'the redirect rules start off');
ok((await ask(p, 'state', {})).r.bounce === false, 'state: the switch is off');
await store({ bounce: true });
ok(await waitRules(true), 'switched on in storage: the redirect rules turn on');
ok((await ask(p, 'state', {})).r.bounce === true, 'state reports it');
await store({ bounce: false });
ok(await waitRules(false), 'switched off: the rules turn off');
const flip = await ask(p, 'bounce', { on: true }, 1500);
ok((flip.timeout || flip.error) && !flip.r && !(await rulesOn()), 'the Shelf page cannot flip the switch (only the popup can)');
// The one-time step on an update from the version with the 15-minute pass
await sw.evaluate(() => chrome.storage.local.remove('bounce').then(() => chrome.storage.local.set({ bounceOffUntil: Date.now() + 60000 })).then(() => chrome.alarms.create('bounce-on', { when: Date.now() + 60000 })));
await sw.evaluate(() => firstRun());
ok(await sw.evaluate(() => Promise.all([chrome.storage.local.get(null), chrome.alarms.get('bounce-on')]).then(([o, a]) => o.bounce === false && !('bounceOffUntil' in o) && !a)), 'the one-time step on update: switch off, the old pass and its alarm gone');
await store({ bounce: true });
await sw.evaluate(() => firstRun());
ok(await sw.evaluate(() => chrome.storage.local.get('bounce').then((o) => o.bounce === true)), 'and it keeps a switch already turned on');
await store({ bounce: false });
await waitRules(false);

console.log('\n== c The YouTube redirect (switch on)');
// goto resolves on a redirect to the stubbed Shelf page; a navigation that was not redirected has nowhere to go (no internet)
async function nav(url) {
  const pg = await ctx.newPage();
  const asked = [];
  pg.on('request', (rq) => { if (rq.isNavigationRequest() && rq.frame() === pg.mainFrame()) asked.push(rq.url()); });
  let err = '';
  await pg.goto(url, { timeout: 15000, waitUntil: 'commit' }).catch((e) => { err = e.message; });
  await pg.waitForTimeout(250);
  const final = pg.url();
  await pg.close();
  return { final, err, asked };
}
// Not redirected: Shelf was never asked for, and YouTube was (whatever it answers, or the network error without internet)
const stays = (r, url) => r.asked[0] === url && !r.asked.some((u) => /mokingsacc/.test(u)) && !/mokingsacc/.test(r.final);
const W = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42';
let r = await nav(W);
ok(stays(r, W), 'switch off (the default): a watch link is not redirected');
await store({ bounce: true });
await waitRules(true);
r = await nav(W);
ok(r.final === 'https://mokingsacc.github.io/shelf/#open=' + W, 'a watch link ends on Shelf with #open= and the whole link: ' + r.final);
r = await nav('https://www.youtube.com/');
ok(r.final === 'https://mokingsacc.github.io/shelf/', 'the YouTube home ends on the Shelf root: ' + r.final);
r = await nav('https://www.youtube.com/shorts/abc');
ok(r.final === 'https://mokingsacc.github.io/shelf/', 'Shorts end on the Shelf root: ' + r.final);
r = await nav('https://youtu.be/dQw4w9WgXcQ?t=5');
ok(r.final === 'https://mokingsacc.github.io/shelf/#open=https://youtu.be/dQw4w9WgXcQ?t=5', 'a youtu.be link ends on Shelf with #open=: ' + r.final);
r = await nav('https://www.youtube.com/playlist?list=PLabc123');
ok(r.final === 'https://mokingsacc.github.io/shelf/#open=https://www.youtube.com/playlist?list=PLabc123', 'a playlist link ends on Shelf with #open=: ' + r.final);
r = await nav('https://m.youtube.com/results?search_query=renal');
ok(r.final === 'https://mokingsacc.github.io/shelf/', 'the phone site is sent to Shelf too: ' + r.final);
// Not redirected: the navigation fails on the network, the address stays on YouTube
r = await nav('https://www.youtube.com/watch?v=dQw4w9WgXcQ&shelf=pass');
ok(stays(r, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&shelf=pass'), 'a link with shelf=pass is NOT redirected: ' + r.asked.join(' > ').slice(0, 120));
r = await nav('https://www.youtube.com/?shelf=pass');
ok(stays(r, 'https://www.youtube.com/?shelf=pass'), 'YouTube home with shelf=pass is NOT redirected');
r = await nav('https://music.youtube.com/');
ok(stays(r, 'https://music.youtube.com/'), 'music.youtube.com is NOT redirected');
// YouTube's own answer to /signin is a redirect back to its home page (which Shelf then takes), so the sign-in page is stubbed here
await ctx.route('https://www.youtube.com/signin**', (rt) => rt.fulfill({ contentType: 'text/html', body: '<!doctype html><title>sign in</title>' }));
r = await nav('https://www.youtube.com/signin?action_handle_signin=true');
ok(r.final === 'https://www.youtube.com/signin?action_handle_signin=true', 'YouTube sign-in is NOT redirected: ' + r.final);
r = await nav('https://accounts.youtube.com/accounts/SetSID');
ok(stays(r, 'https://accounts.youtube.com/accounts/SetSID'), 'accounts.youtube.com is NOT redirected');
r = await nav('https://studio.youtube.com/');
ok(stays(r, 'https://studio.youtube.com/'), 'studio.youtube.com is NOT redirected');
// The embedded player is a sub frame: never touched
const host = await ctx.newPage();
await host.route('http://localhost:8765/embed', (rt) => rt.fulfill({ contentType: 'text/html', body: '<!doctype html><iframe id="f" src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>' }));
await ctx.route('https://www.youtube.com/embed/**', (rt) => rt.fulfill({ contentType: 'text/html', body: '<!doctype html><p>player</p>' }));
await host.goto('http://localhost:8765/embed'); await host.waitForTimeout(500);
ok(host.frames().some((f) => f.url() === 'https://www.youtube.com/embed/dQw4w9WgXcQ'), 'the embedded player (a sub frame) is not redirected');
await host.close();
// Switched off again: YouTube is reachable
await store({ bounce: false });
await waitRules(false);
r = await nav(W);
ok(stays(r, W), 'switched off again, a watch link is not redirected');

console.log('\n== d The popup');
const extId = new URL(sw.url()).host;
const pop = await ctx.newPage();
await pop.goto('chrome-extension://' + extId + '/popup.html');
await pop.waitForTimeout(300);
const popText = async () => [await pop.locator('#state').textContent(), await pop.locator('#toggle').textContent()].join(' | ');
ok(await popText() === 'YouTube is open, without its feeds. | Open Shelf instead of YouTube' && await pop.locator('#open').textContent() === 'Open Shelf', 'the popup: YouTube is open, with its two buttons: ' + await popText());
ok(await pop.locator('#note').textContent() === 'Home page, Shorts and suggested videos stay hidden.', 'and the quiet line under them');
await pop.locator('#toggle').click(); await pop.waitForTimeout(500);
ok(await popText() === 'YouTube opens Shelf. | Let YouTube open again', 'Open Shelf instead of YouTube: ' + await popText());
ok(await rulesOn() && await sw.evaluate(() => chrome.storage.local.get('bounce').then((o) => o.bounce === true)), 'and the switch and the redirect are on');
await pop.reload(); await pop.waitForTimeout(300);
ok(await popText() === 'YouTube opens Shelf. | Let YouTube open again', 'opened again, the popup shows it on');
await pop.locator('#toggle').click(); await pop.waitForTimeout(500);
ok(await popText() === 'YouTube is open, without its feeds. | Open Shelf instead of YouTube' && !(await rulesOn()), 'Let YouTube open again turns it off');
await pop.close();

console.log('\n== e YouTube itself (guard.js): no feeds, no suggestions, autoplay off');
// One stub for every YouTube address: top bar, side menu, and the page manager holding a home feed, Shorts, search results and a
// watch page (player, playlist panel, suggestions, end screen), plus an advert in the player and beside it. The autoplay switch
// turns itself off when clicked, unless the address says stuck=1 (then it stays on); off=1 starts it off; late=1 turns it on after 2.5 s.
const ytStub = `<!doctype html><html><head><title>YouTube stub</title></head><body><ytd-app>
<div id="masthead"><span id="top">YouTube top bar</span></div>
<tp-yt-app-drawer>
<ytd-guide-entry-renderer id="g-home"><a title="Home" href="/">Home</a></ytd-guide-entry-renderer>
<ytd-guide-entry-renderer id="g-shorts"><a title="Shorts" href="/shorts/">Shorts</a></ytd-guide-entry-renderer>
<ytd-guide-entry-renderer id="g-subs"><a title="Subscriptions" href="/feed/subscriptions">Subscriptions</a></ytd-guide-entry-renderer>
<ytd-guide-entry-renderer id="g-history"><a title="History" href="/feed/history">History</a></ytd-guide-entry-renderer>
<ytd-guide-entry-renderer id="g-trending"><a title="Trending" href="/feed/trending?bp=x">Trending</a></ytd-guide-entry-renderer>
<ytd-guide-entry-renderer id="g-explore"><a title="Explore" href="/feed/explore">Explore</a></ytd-guide-entry-renderer>
</tp-yt-app-drawer>
<ytd-mini-guide-entry-renderer id="mg-shorts" aria-label="Shorts">Shorts</ytd-mini-guide-entry-renderer>
<ytd-mini-guide-entry-renderer id="mg-subs" aria-label="Subscriptions">Subscriptions</ytd-mini-guide-entry-renderer>
<ytd-page-manager id="page-manager">
<ytd-rich-grid-renderer id="feed"><a href="/watch?v=zzz">A recommended video</a></ytd-rich-grid-renderer>
<ytd-reel-shelf-renderer id="shorts-shelf"><a href="/shorts/s1">A Short</a></ytd-reel-shelf-renderer>
<ytd-rich-section-renderer id="rich-shorts"><ytd-rich-shelf-renderer is-shorts><a href="/shorts/s2">Another Short</a></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
<ytd-search><ytd-item-section-renderer>
<ytd-video-renderer id="result"><a href="/watch?v=r1">An ordinary result</a></ytd-video-renderer>
<ytd-video-renderer id="short-result"><a href="/shorts/r2">A Short as a result</a></ytd-video-renderer>
<ytd-channel-renderer id="s-channel"><a href="/@chan">A channel</a></ytd-channel-renderer>
<ytd-playlist-renderer id="s-playlist"><a href="/playlist?list=PL1">A playlist</a></ytd-playlist-renderer>
<ytd-shelf-renderer id="s-shelf">People also watched</ytd-shelf-renderer>
<ytd-horizontal-card-list-renderer id="s-cards">Searches for you</ytd-horizontal-card-list-renderer>
<ytd-reel-shelf-renderer id="s-reels">Shorts in search</ytd-reel-shelf-renderer>
</ytd-item-section-renderer></ytd-search>
<ytd-watch-flexy><div id="columns"><div id="primary">
<div id="movie_player" class="html5-video-player"><video id="vid" width="320" height="180"></video>
<div class="ytp-chrome-bottom" id="controls"><button class="ytp-play-button" id="play">play</button><button class="ytp-autonav-toggle-button" id="autonav" aria-checked="true">autoplay</button></div>
<div class="ytp-endscreen-content" id="endscreen">more videos</div><div class="ytp-ce-element" id="ce">end card</div>
<div class="ytp-pause-overlay" id="pause">more videos</div><div class="ytp-autonav-endscreen-upnext-container" id="upnext">up next</div>
<div class="ytp-suggestion-set" id="sugg">suggestions</div><div class="ytp-fullscreen-grid" id="fsgrid">grid</div>
<div class="ytp-ad-module" id="ad">an advert in the player</div>
</div>
<ytd-comments id="comments">comments</ytd-comments></div>
<div id="secondary"><div id="secondary-inner"><div id="player-ads">an advert beside the player</div>
<div id="playlist"><ytd-playlist-panel-renderer id="pl-panel">the playlist</ytd-playlist-panel-renderer></div>
<div id="related"><ytd-watch-next-secondary-results-renderer id="wn">up next list</ytd-watch-next-secondary-results-renderer></div>
</div></div></div></ytd-watch-flexy>
<div class="extra-thing" id="extra">something a later list hides</div>
</ytd-page-manager></ytd-app>
<script>
window.__clicks = 0; window.__playClicks = 0;
document.getElementById('play').addEventListener('click', function () { window.__playClicks++; });
var t = document.getElementById('autonav');
if (/off=1|late=1/.test(location.search)) t.setAttribute('aria-checked', 'false');
if (/late=1/.test(location.search)) setTimeout(function () { t.setAttribute('aria-checked', 'true'); }, 2500);
t.addEventListener('click', function () { window.__clicks++; if (!/stuck=1/.test(location.search)) t.setAttribute('aria-checked', 'false'); });
</script></body></html>`;
await ctx.route('https://www.youtube.com/**', (rt) => rt.fulfill({ contentType: 'text/html', body: ytStub }));
const SHELF = 'https://mokingsacc.github.io/shelf/';
const shown = (pg, sel) => pg.evaluate((s) => { const e = document.querySelector(s); return !!e && e.checkVisibility(); }, sel);
const allShown = async (pg, sels) => { const bad = []; for (const s of sels) if (!(await shown(pg, s))) bad.push(s); return bad; };
const noneShown = async (pg, sels) => { const bad = []; for (const s of sels) if (await shown(pg, s)) bad.push(s); return bad; };
const disp = (pg, sel) => pg.evaluate((s) => getComputedStyle(document.querySelector(s)).display, sel);
const at = (pg) => pg.evaluate(() => document.documentElement.getAttribute('data-shelf-at'));
const lineThere = (pg) => pg.evaluate(() => { const l = document.getElementById('shelf-quiet'); const a = l && l.querySelector('a'); return !!l && l.isConnected && l.checkVisibility() && /^Nothing here on purpose\./.test(l.textContent) && !!a && a.textContent === 'Open Shelf' && a.href === 'https://mokingsacc.github.io/shelf/'; });
const clicks = (pg) => pg.evaluate(() => window.__clicks);
async function yt(url, settle = 300) {
  const pg = await ctx.newPage();
  await pg.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
  await pg.waitForTimeout(settle);
  return pg;
}
const go = (pg, to, event) => pg.evaluate(([to, event]) => { history.pushState(null, '', to); if (event) window.dispatchEvent(new Event(event)); }, [to, event]);
const leftFor = (pg, url, ms) => pg.waitForURL((u) => u.href === url, { timeout: ms }).then(() => true, () => false);
const listed = (b) => b.length ? ' (wrong: ' + b.join(' ') + ')' : '';

// Switch off (the default): YouTube loads, without its feeds
let y = await yt('https://www.youtube.com/');
ok(y.url() === 'https://www.youtube.com/' && await at(y) === 'home', 'switch off: YouTube home loads (no redirect) and is marked home');
let b = await allShown(y, ['#top', '#g-home', '#g-subs', '#g-history', '#mg-subs']);
ok(!b.length, 'home shows the top bar and the side menu' + listed(b));
ok(await disp(y, '#page-manager') === 'none' && !(await shown(y, '#feed')), 'but the feed is hidden (its page manager\'s display is none)');
ok(await lineThere(y), 'the quiet line "Nothing here on purpose." with its Open Shelf link is there');
b = await noneShown(y, ['#g-shorts', '#mg-shorts', '#g-trending', '#g-explore']);
ok(!b.length, 'the menu entries for Shorts, Trending and Explore are gone' + listed(b));
// Moving inside the page (no page load), as a click does
await go(y, '/results?search_query=renal', 'yt-navigate-finish');
ok(await at(y) === 'other' && !(await shown(y, '#shelf-quiet')), 'moving to a search inside the page: marked other, the quiet line goes');
b = await allShown(y, ['#top', '#result', '#s-channel', '#s-playlist']);
ok(!b.length, 'a search shows its ordinary results, channels and playlists' + listed(b));
b = await noneShown(y, ['#short-result', '#shorts-shelf', '#rich-shorts', '#s-shelf', '#s-cards', '#s-reels', '#g-shorts', '#mg-shorts']);
ok(!b.length, 'and hides Shorts, the shelves and card rows YouTube adds, and the Shorts menu entries' + listed(b));
await go(y, '/');  // the logo, with no event: the once-a-second check finds it
await y.waitForTimeout(1300);
ok(await disp(y, '#page-manager') === 'none' && await lineThere(y), 'clicking back to home inside the page hides the feed again within a second');
await go(y, '/shorts/abc', 'yt-navigate-finish');
ok(await at(y) === 'shorts' && await disp(y, '#page-manager') === 'none', 'a Shorts page shows nothing');
await go(y, '/feed/shorts', 'popstate');
ok(await at(y) === 'shorts', '/feed/shorts counts as Shorts');
for (const f of ['/feed/trending', '/feed/explore', '/feed/explore/music', '/gaming', '/feed/news_destination']) {
  await go(y, f, 'yt-navigate-finish');
  ok(await at(y) === 'feeds' && await disp(y, '#page-manager') === 'none' && await lineThere(y), f + ' is blanked like home, with the quiet line');
}
for (const f of ['/feed/subscriptions', '/feed/history', '/feed/playlists', '/@chan', '/@chan/videos', '/playlist?list=PL1', '/feed/trendingnot']) {
  await go(y, f, 'yt-navigate-finish');
  ok(await at(y) === 'other' && await shown(y, '#page-manager') && !(await shown(y, '#shelf-quiet')), f + ' is left as it is');
}
await y.close();

// A video page
y = await yt('https://www.youtube.com/watch?v=r1&list=PL1', 1500);
ok(y.url() === 'https://www.youtube.com/watch?v=r1&list=PL1' && await at(y) === 'other', 'switch off: a video page loads');
b = await allShown(y, ['#vid', '#controls', '#play', '#autonav', '#secondary', '#pl-panel', '#comments', '#ad', '#player-ads', '#top']);
ok(!b.length, 'it shows the player and its controls, the playlist panel, comments and adverts' + listed(b));
b = await noneShown(y, ['#related', '#wn', '#endscreen', '#ce', '#pause', '#upnext', '#sugg', '#fsgrid']);
ok(!b.length, 'suggested videos beside it, at its end and on pause are hidden' + listed(b));
ok(await clicks(y) === 1 && await y.locator('#autonav').getAttribute('aria-checked') === 'false', 'autoplay was on: it is clicked off, once');
await y.waitForTimeout(1500);
ok(await clicks(y) === 1, 'and not clicked again');
await y.close();
y = await yt('https://www.youtube.com/watch?v=r1&stuck=1', 3500);
ok(await clicks(y) === 1, 'a switch that stays on is clicked at most once per page view: ' + await clicks(y));
await go(y, '/watch?v=r2&stuck=1', 'yt-navigate-finish');
await y.waitForTimeout(1500);
ok(await clicks(y) === 2, 'and once more after moving to another video: ' + await clicks(y));
await y.close();
y = await yt('https://www.youtube.com/watch?v=r1&off=1', 2500);
ok(await clicks(y) === 0, 'autoplay already off: never clicked');
await y.close();
y = await yt('https://www.youtube.com/watch?v=r1&late=1', 4500);
ok(await clicks(y) === 1, 'a switch that turns on a little later is still found and clicked off');
await y.close();

// The hide list: a stored one with a larger v is used, a smaller one is not
y = await yt('https://www.youtube.com/results?search_query=x');
ok(await shown(y, '#extra'), 'before a new list, the extra thing shows');
await store({ quiet: { v: 0, hide: ['.extra-thing'] } });
await y.waitForTimeout(300);
ok(await shown(y, '#extra'), 'a stored list with a smaller v is not used');
await store({ quiet: { v: 99, hide: ['.extra-thing', 'ytd-reel-shelf-renderer'] } });
await y.waitForTimeout(300);
ok(!(await shown(y, '#extra')) && !(await shown(y, '#shorts-shelf')), 'a stored list with a larger v adds its selector');
ok(await shown(y, '#short-result') && await shown(y, '#s-cards'), 'and takes the place of the bundled list');
await go(y, '/');
await y.waitForTimeout(1300);
ok(await disp(y, '#page-manager') === 'none', 'the home feed stays hidden whatever the list says (inlined in the script)');
await sw.evaluate(() => chrome.storage.local.remove('quiet'));
await go(y, '/results?search_query=x', 'yt-navigate-finish');
await y.waitForTimeout(300);
ok(await shown(y, '#extra') && !(await shown(y, '#s-cards')), 'with the stored list gone the bundled one is back');

// Switch on: the open tab goes to Shelf at once
await store({ bounce: true });
ok(await leftFor(y, SHELF, 2000), 'turning the switch on sends an open YouTube tab to Shelf: ' + y.url());
await y.close();
await waitRules(true);
// The tab Shelf opened stays, anything else goes to Shelf
y = await yt('https://www.youtube.com/watch?v=aaa&shelf=pass', 1300);
ok(y.url() === 'https://www.youtube.com/watch?v=aaa&shelf=pass', 'switch on: a tab that arrived on /watch?v=aaa&shelf=pass stays: ' + y.url());
await go(y, '/watch?v=aaa&t=30');
await y.waitForTimeout(1500);
ok(y.url() === 'https://www.youtube.com/watch?v=aaa&t=30', 'and stays after moving to the same video with &t=30');
let t0 = Date.now();
await go(y, '/watch?v=bbb');
ok(await leftFor(y, SHELF + '#open=https://www.youtube.com/watch?v=bbb', 2500), 'moving to another video inside the page goes to Shelf #open= (' + (Date.now() - t0) + ' ms): ' + y.url());
await y.close();
y = await yt('https://www.youtube.com/watch?v=aaa&shelf=pass');
t0 = Date.now();
await go(y, '/');
ok(await leftFor(y, SHELF, 2500), 'a fresh tab: clicking the logo (moving to / inside the page) goes to Shelf\'s home (' + (Date.now() - t0) + ' ms): ' + y.url());
await y.close();
y = await yt('https://www.youtube.com/watch?v=aaa&shelf=pass');
t0 = Date.now();
await go(y, '/shorts/x', 'yt-navigate-finish');
ok(await leftFor(y, SHELF, 2500) && Date.now() - t0 < 800, 'a fresh tab: moving to /shorts/x goes to Shelf\'s home (at once on yt-navigate-finish, ' + (Date.now() - t0) + ' ms)');
await y.close();
y = await yt('https://www.youtube.com/playlist?list=PLx&shelf=pass');
await go(y, '/playlist?list=PLy');
ok(await leftFor(y, SHELF + '#open=https://www.youtube.com/playlist?list=PLy', 2500), 'another playlist goes to Shelf #open=');
await y.close();
y = await yt('https://www.youtube.com/signin?action_handle_signin=true', 1500);
ok(y.url() === 'https://www.youtube.com/signin?action_handle_signin=true', '/signin is left alone: ' + y.url());
await y.close();
// The rules off but the switch on (any other way of reaching YouTube): a full page load still ends on Shelf
await sw.evaluate(() => chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: ['bounce'] }));
y = await ctx.newPage();
await y.goto('https://www.youtube.com/results?search_query=x', { waitUntil: 'commit' }).catch(() => {});
ok(await leftFor(y, SHELF, 2500), 'with the rules off but the switch on, a loaded YouTube page still goes to Shelf: ' + y.url());
await y.close();
await sw.evaluate(() => chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ['bounce'] }));
// Shelf's own page with an embedded player: guard.js runs in the top frame only
const host2 = await ctx.newPage();
await host2.route('http://localhost:8765/embed2', (rt) => rt.fulfill({ contentType: 'text/html', body: '<!doctype html><iframe src="https://www.youtube.com/embed/aaa"></iframe>' }));
await host2.goto('http://localhost:8765/embed2'); await host2.waitForTimeout(1500);
const fr = host2.frames().find((f) => f.url() === 'https://www.youtube.com/embed/aaa');
ok(!!fr && await fr.evaluate(() => document.documentElement.getAttribute('data-shelf-at')) === null, 'an embedded player is untouched (switch on, still there, not marked)');
await host2.close();
await store({ bounce: false });
await waitRules(false);

console.log('\n== f The hide list from Shelf\'s site (background.js)');
let quietBody = '';
await ctx.route('https://mokingsacc.github.io/shelf/yt-quiet.json', (rt) => rt.fulfill({ contentType: 'application/json', body: quietBody }));
const tryList = async (body) => { quietBody = body; return sw.evaluate(() => fetchQuiet().then((took) => chrome.storage.local.get('quiet').then((o) => ({ took, quiet: o.quiet || null })))); };
const al = await sw.evaluate(() => Promise.all([chrome.alarms.get('quiet'), chrome.alarms.get('self-check')]));
ok(al[0] && al[0].periodInMinutes === 360 && al[1] && al[1].periodInMinutes === 5, 'alarms: the list every 6 hours, the self-check every 5 minutes');
await sw.evaluate(() => chrome.storage.local.remove('quiet'));
const bundledList = JSON.parse(fs.readFileSync(path.join(root, 'extension', 'quiet.json'), 'utf8'));
let q = await tryList(JSON.stringify(bundledList));
ok(q.took && q.quiet && q.quiet.v === 1 && q.quiet.hide.join() === bundledList.hide.join(), 'a good list is stored as quiet');
const good = q.quiet;
for (const [name, body] of [
  ['a { in a selector', JSON.stringify({ v: 5, hide: ['a{color:red'] })],
  ['a } in a selector', JSON.stringify({ v: 5, hide: ['a}'] })],
  ['an @ in a selector', JSON.stringify({ v: 5, hide: ['@import x'] })],
  ['a ; or < in a selector', JSON.stringify({ v: 5, hide: ['a;', 'b<'] })],
  ['too many selectors (81)', JSON.stringify({ v: 5, hide: Array.from({ length: 81 }, (_, i) => '.x' + i) })],
  ['a selector too long (201)', JSON.stringify({ v: 5, hide: ['.' + 'x'.repeat(200)] })],
  ['v not a number', JSON.stringify({ v: '5', hide: ['.x'] })],
  ['hide not a list', JSON.stringify({ v: 5, hide: '.x' })],
  ['not JSON', '<!doctype html><p>not found']
]) {
  q = await tryList(body);
  ok(!q.took && JSON.stringify(q.quiet) === JSON.stringify(good), 'refused, the stored list kept: ' + name);
}
q = await tryList(JSON.stringify({ v: 2, hide: Array.from({ length: 80 }, (_, i) => '.x' + i) }));
ok(q.took && q.quiet.v === 2 && q.quiet.hide.length === 80, '80 selectors is still allowed');
for (const a of ['.ytp-autonav-toggle-button[aria-checked="true"]', '.ytp-autonav-toggle']) {
  q = await tryList(JSON.stringify({ v: 3, hide: ['.x'], autoplayOff: a }));
  ok(q.took && q.quiet.autoplayOff === a, 'autoplayOff kept: ' + a);
}
for (const a of ['button', '.ytp-x, body', '.ytp-x[aria-checked="false"]', '.ytp-x .y', 7]) {
  q = await tryList(JSON.stringify({ v: 4, hide: ['.x'], autoplayOff: a }));
  ok(q.took && q.quiet.v === 4 && !('autoplayOff' in q.quiet), 'a bad autoplayOff is dropped, the list still kept: ' + JSON.stringify(a));
}
await sw.evaluate(() => chrome.storage.local.remove('quiet'));
// The page takes a stored autoplayOff in place of its own
await store({ quiet: { v: 99, hide: [], autoplayOff: '.ytp-play-button' } });
y = await yt('https://www.youtube.com/watch?v=r1', 1500);
ok(await clicks(y) === 0 && await y.evaluate(() => window.__playClicks) === 1, 'a stored autoplayOff replaces the switch it looks for (that one is clicked, the usual one is not)');
await y.close();
await sw.evaluate(() => chrome.storage.local.remove('quiet'));

console.log('\n== g Picking up new files (self-reload)');
ok(await sw.evaluate(() => [shouldReload('1.2.0', '1.1.0', undefined), shouldReload('1.2.0', '1.1.0', '1.2.0'), shouldReload('1.1.0', '1.1.0', undefined), shouldReload(undefined, '1.1.0', undefined)].join()) === 'true,false,false,false',
  'the decision: reload when the disk version differs, not when it was already reloaded for, not when it is the same');
ok(await sw.evaluate(() => selfCheck()) === false, 'the same version on disk: no reload');
// A new version on disk: one reload. In headless Chromium an extension that calls chrome.runtime.reload() is unloaded and never
// comes back (checked with a one-file extension too), so here the reload itself is counted instead of done.
const mfDisk = (v) => { const m = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8')); m.version = v; fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(m, null, 2)); };
ok(await sw.evaluate(() => { self.__reloads = 0; chrome.runtime.reload = () => { self.__reloads++; }; return chrome.runtime.reload !== undefined; }), '(the reload is counted, not done)');
mfDisk('1.9.1');
ok(await sw.evaluate(() => fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' }).then((r) => r.json()).then((m) => m.version)) === '1.9.1', 'the worker reads the manifest from disk, as it is now');
ok(await sw.evaluate(() => selfCheck().then((did) => did && self.__reloads === 1)), 'a new version on disk: it reloads');
ok(await sw.evaluate(() => chrome.storage.local.get('reloadedFor').then((o) => o.reloadedFor)) === '1.9.1', 'and remembers the version it reloaded for');
ok(await sw.evaluate(() => selfCheck().then((did) => !did && self.__reloads === 1)), 'checked again with that version still on disk and not running (the reload did not take): no second reload, no loop');
mfDisk('1.9.2');
ok(await sw.evaluate(() => selfCheck().then((did) => did && self.__reloads === 2)), 'a later version on disk: one more reload');
ok(await sw.evaluate(() => selfCheck().then((did) => !did && self.__reloads === 2)), 'and again only once');
mfDisk(mf.version);
ok(await sw.evaluate(() => selfCheck().then((did) => !did && self.__reloads === 2)), 'the running version back on disk: nothing to do');
// the alarm runs the same check
mfDisk('1.9.3');
await sw.evaluate(() => chrome.alarms.create('self-check', { when: Date.now() + 50 }));
await p.waitForTimeout(1200);
ok(await sw.evaluate(() => self.__reloads) === 3, 'the self-check alarm runs the check');
mfDisk(mf.version);

await ctx.close();
page.close(); other.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
