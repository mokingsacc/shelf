// Courses: playlist pages, episode numbers, Mo's seeded progress, ticking. Fake storage and network.
const assert = require('assert');
const Courses = require('../src/courses.js');

// A YouTube playlist page: first 100 in ytInitialData, the rest via "load more" (POST browse)
const vr = (id, title, len) => ({ playlistVideoRenderer: { videoId: id, title: { runs: [{ text: title }] }, lengthSeconds: String(len || 600), isPlayable: true } });
const cont = (tok) => ({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: tok } } } });
function playlist(name, nums) {
  const vids = nums.map((n, i) => vr(name.slice(0, 4) + String(i).padStart(6, '0') + 'x', 'HY USMLE Q #' + n + ' - ' + name, 500 + i));
  const pages = []; for (let i = 0; i < vids.length; i += 100) pages.push(vids.slice(i, i + 100));
  const page = (k) => pages[k].concat(k + 1 < pages.length ? [cont(name + ':' + (k + 1))] : []);
  const html = '<html><script>var ytcfg={"INNERTUBE_CLIENT_VERSION":"2.20260101.00.00","INNERTUBE_API_KEY":"AIzaFAKE"};</script><script>var ytInitialData = ' +
    JSON.stringify({ metadata: { playlistMetadataRenderer: { title: 'HY USMLE Qs - ' + name } }, contents: { list: { contents: page(0) } } }) + ';</script></html>';
  const more = (tok) => { const k = +tok.split(':')[1]; return JSON.stringify({ onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: page(k) } }] }); };
  return { html, more };
}
const range = (from, n, step) => Array.from({ length: n }, (_, i) => from + i * step);
const PL = {
  PLpeds0000000000: playlist('Pediatrics', range(387, 130, 8)), // #1107 is the 91st of 130: 70%
  PLobgyn000000000: playlist('OBGYN', range(1430, 60, 3)),      // #1607 is the last
  PLoph00000000000: playlist('Ophthalmology', range(200, 12, 5)),
  PLim000000000000: playlist('Internal Medicine', range(100, 150, 4)),
  PLpharm000000000: playlist('Pharmacology', range(50, 80, 9)),
  PLs1pharm0000000: playlist('Step 1 Pharmacology', range(10, 200, 2)),
  PLfm000000000000: playlist('Family Medicine', range(700, 40, 3))
};
const lock = (id, title, n) => ({ lockupViewModel: { contentId: id, contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST', metadata: { lockupMetadataViewModel: { title: { content: title } } }, contentImage: { badge: { text: n + ' videos' } } } });
const titles = { PLpeds0000000000: 'HY USMLE Qs - Pediatrics', PLobgyn000000000: 'HY USMLE Qs - OBGYN', PLoph00000000000: 'Ophthalmology', PLim000000000000: 'HY USMLE Qs - Internal Medicine', PLpharm000000000: 'Step 2 CK Pharmacology Qs', PLs1pharm0000000: 'Step 1 Pharmacology', PLfm000000000000: 'Family Medicine Qs' };
const chanHtml = 'var ytInitialData = ' + JSON.stringify({ tabs: Object.keys(titles).map((id) => lock(id, titles[id], 10)) }) + ';';

function setup(store, opts = {}) {
  store = store || {};
  const calls = [];
  let t = Date.parse('2026-10-04T16:30:00Z');
  const io = {
    load: (k) => (k in store ? store[k] : null),
    save: (k, v) => { store[k] = v; },
    now: () => t,
    apiKey: () => opts.key || '',
    watched: (v) => !!(opts.watched && opts.watched[v]),
    fetchText: async (url, headers) => {
      calls.push({ url, headers });
      if (opts.offline) throw new Error('offline');
      if (/@MehlmanMedical\/playlists/.test(url)) return chanHtml;
      const m = url.match(/playlist\?list=(\w+)/);
      if (m && PL[m[1]]) return PL[m[1]].html;
      if (m && opts.descPeds && m[1] === 'PLdesc0000000000') return playlist('Pediatrics', range(387, 130, 8).reverse()).html;
      throw new Error('404 ' + url);
    },
    postJSON: async (url, body, headers) => {
      calls.push({ url, body, headers, post: true });
      if (opts.noMore) throw new Error('refused');
      if (opts.emptyMore) return '{}';
      const name = body.continuation.split(':')[0];
      const pl = Object.values(PL).find((p) => p.html.includes(' - ' + name + '"'));
      return pl.more(body.continuation);
    }
  };
  if (opts.noPost) delete io.postJSON;
  return { c: Courses.create(io), store, calls, tick: (ms) => { t += ms; }, opts };
}

(async () => {
  // Episode numbers from titles
  assert.strictEqual(Courses.epNumber('HY USMLE Q #1107 - Pediatrics'), 1107);
  assert.strictEqual(Courses.epNumber('Episode 42: Neonatal jaundice'), 42);
  assert.strictEqual(Courses.epNumber('OBGYN 1607 bleeding in pregnancy'), 1607);
  assert.strictEqual(Courses.epNumber('Step 2 CK 2025 review'), 0, 'a year is not an episode');
  assert.strictEqual(Courses.epNumber('Febrile seizures'), 0);
  assert.strictEqual(Courses.playlistId('https://www.youtube.com/playlist?list=PLabcdefghijk123'), 'PLabcdefghijk123');
  assert.strictEqual(Courses.playlistId('https://youtube.com/watch?v=dQw4w9WgXcQ&list=PLabcdefghijk123&index=3'), 'PLabcdefghijk123');
  assert.strictEqual(Courses.playlistId('https://youtu.be/dQw4w9WgXcQ'), '');
  assert.strictEqual(Courses.shortName('HY USMLE Qs - Pediatrics | Mehlman Medical'), 'Pediatrics');
  // Phone-shaped page: ytInitialData as an escaped string
  const phone = "var ytInitialData = '" + JSON.stringify({ a: vr('abcdefghijk', 'Q #5 - x') }).replace(/[{}"]/g, (c) => '\\x' + c.charCodeAt(0).toString(16)) + "';";
  assert.strictEqual(Courses.readVideos(Courses.initialData(phone)).items[0].id, 'abcdefghijk');
  // New-style lockups for videos
  const lockv = { x: { lockupViewModel: { contentId: 'zzzzzzzzzzz', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', metadata: { lockupMetadataViewModel: { title: { content: 'HY USMLE Q #9' } } } } } };
  assert.strictEqual(Courses.readVideos(lockv).items[0].title, 'HY USMLE Q #9');
  assert.strictEqual(Courses.shortName('HY USMLE Q - Internal Medicine'), 'Internal');
  assert.strictEqual(Courses.shortName('Family Medicine Qs'), 'Family Medicine');
  assert.ok(new RegExp(Courses.SEED.courses[2].match, 'i').test('Ophtho Qs'), 'Ophtho matches');
  assert.ok(new RegExp(Courses.SEED.courses[1].match, 'i').test('Gyn questions'), 'Gyn matches');

  // First run: finds Mo's six on the channel's Playlists page, Step 2 pharm over Step 1
  let { c, store, calls } = setup();
  const misses = await c.seed();
  assert.deepStrictEqual(misses, []);
  assert.deepStrictEqual(c.list().map((x) => x.name), ['Paeds', 'OBGYN', 'Ophthal', 'Internal Med', 'Pharm', 'Family Med']);
  assert.strictEqual(c.list().find((x) => x.name === 'Pharm').id, 'PLpharm000000000');
  assert.ok(/SOCS=/.test(calls[0].headers.Cookie) && /Macintosh/.test(calls[0].headers['User-Agent']), 'desktop page with the consent cookie');
  await c.loadAll(true);
  // Paeds: 130 episodes across two pages, ticked up to #1107 = 91 of 130
  let p = c.progress('PLpeds0000000000');
  assert.strictEqual(p.total, 130, 'loaded past the first 100');
  assert.ok(calls.some((x) => x.post && x.headers['X-YouTube-Client-Version'] === '2.20260101.00.00' && /key=AIzaFAKE/.test(x.url)), 'load more uses the page\'s client version');
  assert.strictEqual(p.done, 91);
  assert.strictEqual(p.state, 'go');
  assert.strictEqual(p.next.n, 1115, 'next up is the one after 1107');
  // OBGYN 100% with a pin on 1607; Ophthal 100%; the rest not started
  p = c.progress('PLobgyn000000000');
  assert.strictEqual(p.state, 'done'); assert.strictEqual(p.done, 60);
  const ob = c.get('PLobgyn000000000'), pinned = Object.keys(ob.pins);
  assert.strictEqual(pinned.length, 1); assert.strictEqual(c.items(ob.id).find((x) => x.id === pinned[0]).n, 1607);
  assert.strictEqual(c.progress('PLoph00000000000').state, 'done');
  assert.strictEqual(c.progress('PLim000000000000').state, 'new');
  assert.strictEqual(c.progress('PLim000000000000').hours, '24 h');

  // Ticking
  const peds = 'PLpeds0000000000', arr = c.items(peds);
  c.tick(peds, arr[91].id, true);
  assert.strictEqual(c.progress(peds).done, 92);
  c.tick(peds, arr[91].id, false);
  assert.strictEqual(c.progress(peds).done, 91);
  const undo = c.tickUpTo(peds, 99);
  assert.strictEqual(c.progress(peds).done, 100);
  c.restore(peds, undo);
  assert.strictEqual(c.progress(peds).done, 91, 'undo puts it back');
  // A tick made after "tick up to here" (here or brought in from another device) is not taken away by its Undo
  const undo2 = c.tickUpTo(peds, 95);
  c.tick(peds, arr[110].id, true);
  c.restore(peds, undo2);
  assert.strictEqual(c.progress(peds).done, 92, 'undo only takes back its own ticks');
  c.tick(peds, arr[110].id, false);
  assert.strictEqual(c.progress(peds).done, 91);
  assert.deepStrictEqual(c.findNumber(peds, 1203), [102]);
  // Exam clock and pace (the fake clock is 4 Oct 2026, 16:30 UTC; the exam 3 Feb 2027, moved from 22 Dec 2026)
  {
    const r = setup({}, {}); await r.c.seed(); await r.c.loadAll(true);
    const cc = r.c, a = cc.items(peds);
    assert.strictEqual(Courses.EXAM.getTime(), new Date(2027, 1, 3).getTime(), 'Step 2 CK is on Wed 3 Feb 2027'); assert.strictEqual(Courses.EXAM.getDay(), 3);
    assert.strictEqual(cc.daysLeft(), 122, '122 days to Step 2 CK (3 Feb 2027) on 4 Oct');
    let pc = cc.pace(peds);
    assert.strictEqual(pc.left, 39); assert.strictEqual(pc.rate7, 0); assert.strictEqual(pc.finishBy, 0, 'no finish date without ticks this week');
    assert.strictEqual(Courses.perDay(pc.perDay), '1 every 3 days', '39 left over 122 days');
    // Ticked one each on three days: rate 3/7, today counts one, Set place doesn't count
    cc.tick(peds, a[91].id, true); r.tick(-864e5); cc.tick(peds, a[92].id, true); r.tick(-864e5); cc.tick(peds, a[93].id, true); r.tick(2 * 864e5);
    cc.tickUpTo(peds, 110);
    pc = cc.pace(peds);
    assert.ok(Math.abs(pc.rate7 - 3 / 7) < 1e-9, 'rate from the last seven days: ' + pc.rate7);
    assert.strictEqual(pc.left, 19);
    assert.strictEqual(new Date(pc.finishBy).getDate(), new Date(Date.parse('2026-10-04T12:00:00Z') + 45 * 864e5).getDate(), 'finishes in ceil(19 / (3/7)) = 45 days');
    const td = cc.today();
    assert.strictEqual(td.n, 1, 'today: one ticked by hand'); assert.ok(td.secs > 500, 'today has its minutes');
    assert.deepStrictEqual(td.week, [0, 0, 0, 0, 1, 1, 1], 'last seven days, today last');
    assert.strictEqual(td.weekN, 3);
    assert.strictEqual(td.left, 19 + 150 + 80 + 40, 'all courses left');
    // Unticking takes it off the tally
    cc.tick(peds, a[91].id, false); assert.strictEqual(cc.today().n, 0);
    // Exam day and after: no divide by zero
    r.tick(123 * 864e5); assert.strictEqual(cc.daysLeft(), 0); assert.strictEqual(cc.pace(peds).perDay, 0); assert.strictEqual(cc.today().perDay, 0); assert.ok(cc.examPast());
    assert.strictEqual(Courses.perDay(269 / 57), '4.8 a day'); assert.strictEqual(Courses.perDay(0.3), '1 every 3 days'); assert.strictEqual(Courses.perDay(0), '');
  }

  assert.strictEqual(c.where(arr[5].id).course.name, 'Paeds');
  assert.strictEqual(c.where(arr[5].id).i, 5);

  // Last one ticked with gaps earlier: next is the first gap, not nothing (froze Home before)
  {
    const r = setup({}, {});
    await r.c.add('PLoph00000000000');
    const it = r.c.items('PLoph00000000000');
    r.c.tick('PLoph00000000000', it[it.length - 1].id, true);
    const pr = r.c.progress('PLoph00000000000');
    assert.strictEqual(pr.notch, 0); assert.strictEqual(pr.next.id, it[0].id); assert.strictEqual(pr.state, 'go');
  }

  // Survives a relaunch: ticks from the small store, episodes from the cache
  const c2 = Courses.create({ load: (k) => store[k] ?? null, save: (k, v) => { store[k] = v; }, now: () => Date.now() });
  assert.strictEqual(c2.progress(peds).done, 91);
  // Episodes cache lost (web view cleared): ticks are still there once it loads again
  delete store[Courses.IKEY];
  const r3 = setup(store);
  assert.strictEqual(r3.c.progress(peds).total, 0);
  await r3.c.load(peds); assert.strictEqual(r3.c.progress(peds).done, 91);

  // Watched to the end in the player counts, unless unticked by hand
  const r4 = setup(store, { watched: { [arr[95].id]: 1 } });
  assert.ok(r4.c.isDone(peds, arr[95].id));
  r4.c.tick(peds, arr[95].id, false);
  assert.ok(!r4.c.isDone(peds, arr[95].id));

  // Ticks follow the playlist's own order, not the numbers: a shuffled playlist ticks the videos above 1107
  const r5 = setup({}, { descPeds: true });
  await r5.c.add('https://www.youtube.com/playlist?list=PLdesc0000000000');
  const st = r5.c.raw(); st.courses.PLdesc0000000000.seed = { upTo: 1107, pct: 70 };
  await r5.c.load('PLdesc0000000000', true);
  assert.strictEqual(r5.c.items('PLdesc0000000000')[0].n, 1419, 'kept in YouTube\'s order');
  assert.strictEqual(r5.c.progress('PLdesc0000000000').done, 40, 'everything above 1107 in the list (40 of 130)');
  assert.strictEqual(r5.c.progress('PLdesc0000000000').next.n, 1099);

  // Load more refused: keeps the first 100, says so, and Mo's note waits for the full list
  const r6 = setup({}, { noMore: true });
  await r6.c.add('PLpeds0000000000');
  assert.strictEqual(r6.c.progress('PLpeds0000000000').total, 100);
  assert.strictEqual(r6.c.status('PLpeds0000000000').partial, -1);
  r6.c.raw().courses.PLpeds0000000000.seed = { upTo: 1107, pct: 70 };
  await r6.c.load('PLpeds0000000000', true);
  assert.ok(r6.c.get('PLpeds0000000000').seed, 'seed kept while the list is partial');
  assert.strictEqual(r6.c.progress('PLpeds0000000000').done, 0);

  // An empty answer to "load more" is not the end of the playlist: partial, and Mo's note waits (no 70% guess)
  const r6b = setup({}, { emptyMore: true });
  await r6b.c.add('PLpeds0000000000');
  assert.strictEqual(r6b.c.status('PLpeds0000000000').partial, -1, 'empty continuation = partial');
  r6b.c.raw().courses.PLpeds0000000000.seed = { upTo: 1107, pct: 70 };
  await r6b.c.load('PLpeds0000000000', true);
  assert.ok(r6b.c.get('PLpeds0000000000').seed && r6b.c.progress('PLpeds0000000000').done === 0, 'seed not consumed on an empty continuation');
  // No way to ask for more (no POST in this shell): partial too
  const r6c = setup({}, { noPost: true });
  await r6c.c.add('PLpeds0000000000');
  assert.strictEqual(r6c.c.status('PLpeds0000000000').partial, -1, 'no transport = partial');
  // fixMiss on a partial list keeps the note for later; the next full load applies it
  const r6d = setup({}, { noMore: true });
  const cfix = await r6d.c.add('PLpeds0000000000');
  r6d.c.fixMiss('Paeds', cfix);
  assert.ok(r6d.c.get('PLpeds0000000000').seed && r6d.c.progress('PLpeds0000000000').done === 0, 'fixMiss waits for a full list');
  r6d.opts.noMore = false;
  await r6d.c.load('PLpeds0000000000', true);
  assert.ok(!r6d.c.get('PLpeds0000000000').seed && r6d.c.progress('PLpeds0000000000').done === 91, 'then ticks through #1107 in playlist order');
  // A refresh that comes back short keeps the complete list (later episodes don't vanish)
  r6d.opts.noMore = true;
  await r6d.c.load('PLpeds0000000000', true);
  assert.strictEqual(r6d.c.progress('PLpeds0000000000').total, 130, 'complete list kept after a short refresh');
  assert.strictEqual(r6d.c.status('PLpeds0000000000').partial, 0);
  // An empty playlist isn't added
  const r6e = setup({}, {});
  PL.PLempty000000000 = { html: '<script>var ytInitialData = ' + JSON.stringify({ metadata: { playlistMetadataRenderer: { title: 'Empty' } }, contents: { list: { contents: [] } } }) + ';</script>' };
  await assert.rejects(r6e.c.add('PLempty000000000'), /no videos/);
  assert.ok(!r6e.c.get('PLempty000000000'), 'nothing added');

  // Adding: bad link, already there, offline
  await assert.rejects(r6.c.add('https://youtu.be/dQw4w9WgXcQ'), /not a playlist link/);
  await assert.rejects(r6.c.add('PLpeds0000000000'), /Already on your shelf/);
  const r7 = setup({}, { offline: true });
  await assert.rejects(r7.c.add('PLpeds0000000000'), /offline/);
  // First run offline: every name is a miss, retried next time
  const m7 = await r7.c.seed();
  assert.strictEqual(m7.length, 6);
  const r8 = setup(r7.store);
  assert.deepStrictEqual(await r8.c.seed(), []);
  assert.strictEqual(r8.c.list().length, 6, 'retried and found');

  // The seed list's own ticks: remembered on this device (auto, never synced), with no times and no touched; a tick
  // Mo makes or takes off himself stops being one of them
  {
    const r = setup({}, {}); await r.c.seed(); await r.c.loadAll(true);
    const st = r.c.raw(), ob = 'PLobgyn000000000', a = r.c.items(peds);
    assert.strictEqual(Object.keys(st.auto[peds]).length, 91, 'auto: the 91 seed ticks of Paeds');
    assert.strictEqual(Object.keys(st.auto[ob]).length, 60, 'auto: all 60 of OBGYN');
    assert.ok(r.c.list().every((x) => !x.touched && !x.m && !x.onAt), 'the seed list touches no course and stamps nothing');
    r.c.tick(peds, a[3].id, false); r.c.tick(peds, a[4].id, false); r.c.tick(peds, a[4].id, true);
    assert.ok(!st.auto[peds][a[3].id] && !st.auto[peds][a[4].id] && st.auto[peds][a[5].id], 'auto: Mo\'s untick and tick take it out, the rest stay');
    const up = r.c.tickUpTo(peds, 3);
    assert.ok(!st.auto[peds][a[3].id] && st.auto[peds][a[2].id], 'auto: tick up to here takes out only what it turned on');
    r.c.restore(peds, up);
    assert.ok(!st.auto[peds][a[3].id] && r.c.progress(peds).done === 90, 'auto: its Undo too');
    // adopt keeps this device's auto, whatever the merged copy says
    r.c.adopt(Object.assign(JSON.parse(JSON.stringify(st)), { auto: { x: { y: 1 } } }));
    assert.strictEqual(Object.keys(r.c.raw().auto[ob]).length, 60, 'adopt keeps auto local');
    assert.ok(!r.c.raw().auto.x, 'adopt never takes auto from another copy');
  }
  // A course Mo removed (here, or elsewhere and brought in by a sync) is not added again by the seed list,
  // and he can still add it back by hand from a "not found" line (fixMiss)
  {
    const removed = { courses: {}, removed: { [peds]: { x: 1 } }, removedAt: { [peds]: 5 }, found: false, misses: [] };
    const r = setup({ [Courses.KEY]: JSON.stringify(removed) }, {});
    assert.deepStrictEqual(await r.c.seed(), [], 'a removed course is not a miss');
    assert.ok(!r.c.get(peds) && r.c.list().length === 5 && r.c.raw().removed[peds], 'the seed list skips the removed course and keeps its removal');
    r.c.raw().misses = [{ name: 'Paeds', error: 'x' }];
    const back = await r.c.add('https://www.youtube.com/playlist?list=' + peds, { name: 'Paeds' });
    r.c.fixMiss('Paeds', back); await r.c.load(peds, true);
    assert.ok(r.c.get(peds) && !(peds in r.c.raw().removed) && !(peds in (r.c.raw().removedAt || {})) && r.c.misses.length === 0, 'fixMiss: added back by hand, the removal cleared');
    assert.ok(r.c.progress(peds).done >= 91, 'fixMiss: its note applied, with the ticks kept from the removal');
  }

  // Remove keeps ticks for a re-add
  r8.c.remove(peds); assert.strictEqual(r8.c.get(peds), null);

  // Google key: the official list instead of the page
  const api = setup({}, { key: 'AIzaKEY' });
  api.c.raw(); // fetchText answers 404 for googleapis -> falls back to the page
  const ca = await api.c.add('PLoph00000000000');
  assert.strictEqual(api.c.progress(ca.id).total, 12);
  assert.ok(api.calls.some((x) => /googleapis/.test(x.url)) && api.calls.some((x) => /playlist\?list=/.test(x.url)), 'tries the key, falls back to the page');

  // A channel's Videos tab (the backup when the feed fails): old and new page shapes
  const T0 = Date.parse('2026-10-06T07:00:00Z');
  assert.strictEqual(Courses.agoTime('Streamed 2 weeks ago', T0), T0 - 14 * 864e5);
  assert.strictEqual(Courses.agoTime('1 year ago', T0), T0 - 31536e6);
  assert.strictEqual(Courses.agoTime('Scheduled for 7/10/2026', T0), null);
  const lock = (id, title, ago, len) => ({ lockupViewModel: { contentId: id, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBadgeViewModel: { text: len } }] } },
    metadata: { lockupMetadataViewModel: { title: { content: title }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: '12K views' } }, { text: { content: ago } }] }] } } } } } });
  const cv = Courses.channelVideos('<script>var ytInitialData = ' + JSON.stringify({ tabs: [lock('bbbbbbbbbb1', 'A', '1 day ago', '1:02:03'), lock('bbbbbbbbbb2', 'B', '1 day ago', '5:00'), lock('bbbbbbbbbb3', '[Private video]', '2 days ago', '1:00'), lock('bbbbbbbbbb4', 'D', '3 weeks ago', '7:00')] }) + ';</script>', T0);
  assert.deepStrictEqual(cv.map((x) => x.id), ['bbbbbbbbbb1', 'bbbbbbbbbb2', 'bbbbbbbbbb4']);
  assert.strictEqual(cv[0].dur, 3723);
  assert.ok(cv[1].published < cv[0].published, 'same "1 day ago" still keeps page order');
  assert.strictEqual(Courses.channelVideos('<html>no data</html>', T0), null);

  // Watch history after Play locked: the resume second, from the link or the endpoint, else the bar's percent
  const hist = (items) => '<script>var ytInitialData = ' + JSON.stringify({ contents: items }) + ';</script>';
  const lku = (id, extra) => ({ lockupViewModel: Object.assign({ contentId: id, rendererContext: { commandContext: { onTap: { innertubeCommand: { watchEndpoint: Object.assign({ videoId: id }, extra) } } } } }) });
  const H1 = hist([lku('aaaaaaaaaaa', { startTimeSeconds: 1234 }), lku('dQw4w9WgXcQ', { startTimeSeconds: 456 })]);
  assert.deepStrictEqual(Courses.historySpot(H1, 'dQw4w9WgXcQ'), { t: 456 }, 'its own start second, not the video before it');
  assert.deepStrictEqual(Courses.historySpot(H1, 'aaaaaaaaaaa'), { t: 1234 });
  const H2 = hist([{ videoRenderer: { videoId: 'bbbbbbbbbbb', navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/watch?v=bbbbbbbbbbb&t=789s' } } } } }]);
  assert.deepStrictEqual(Courses.historySpot(H2, 'bbbbbbbbbbb'), { t: 789 }, 'the resume link (&t=…s, JSON escapes it as \\u0026)');
  assert.ok(H2.includes('\\u0026') || H2.includes('&t='), 'fixture carries the link');
  const H3 = hist([{ videoRenderer: { videoId: 'ccccccccccc', thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 42 } }] } }, lku('ddddddddddd', { startTimeSeconds: 9 })]);
  assert.deepStrictEqual(Courses.historySpot(H3, 'ccccccccccc'), { pct: 42 }, 'only the red bar: its percent, not the next video\'s second');
  assert.strictEqual(Courses.historySpot(H3, 'zzzzzzzzzzz'), null);
  assert.strictEqual(Courses.historySpot('', 'ccccccccccc'), null);

  // The newest video in the history: id, title, channel, spot (lockup: title before the id; videoRenderer: after)
  const HL = hist([{ lockupViewModel: { contentId: 'eeeeeeeeeee', metadata: { lockupMetadataViewModel: { title: { content: 'PLAGUE Leaks \u0026 "more"' }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Breaking Points' } }] }] } } } }, contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: '15:23' } }] } }] } }, rendererContext: { commandContext: { onTap: { innertubeCommand: { watchEndpoint: { videoId: 'eeeeeeeeeee', startTimeSeconds: 893 } } } } } } }, lku('fffffffffff', { startTimeSeconds: 7 })]);
  assert.deepStrictEqual(Courses.historyLatest(HL), { id: 'eeeeeeeeeee', title: 'PLAGUE Leaks & "more"', author: 'Breaking Points', t: 893, dur: 923, pct: null });
  const HV = hist([{ videoRenderer: { videoId: 'ggggggggggg', title: { runs: [{ text: 'Cardio high yield' }] }, longBylineText: { runs: [{ text: 'Mehlman Medical' }] }, lengthText: { simpleText: '1:00:00' }, thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 50 } }] } }]);
  assert.deepStrictEqual(Courses.historyLatest(HV), { id: 'ggggggggggg', title: 'Cardio high yield', author: 'Mehlman Medical', t: 1800, dur: 3600, pct: 50 });
  assert.strictEqual(Courses.historyLatest('<html>signed out</html>'), null);

  // Newer lockup items: the red bar (startPercent) sits before the video's id, with the length badge
  const HP = hist([{ lockupViewModel: { contentId: 'hhhhhhhhhhh', contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { progressBar: { thumbnailOverlayProgressBarViewModel: { startPercent: 40 } }, badges: [{ thumbnailBadgeViewModel: { text: '10:00' } }] } }] } }, metadata: { lockupMetadataViewModel: { title: { content: 'Renal' } } }, rendererContext: { commandContext: { onTap: { innertubeCommand: { watchEndpoint: { videoId: 'hhhhhhhhhhh' } } } } } } }, lku('iiiiiiiiiii', { startTimeSeconds: 99 })]);
  assert.deepStrictEqual(Courses.historySpot(HP, 'hhhhhhhhhhh'), { pct: 40 }, 'the lockup red bar, not the next video\'s second');
  assert.deepStrictEqual(Courses.historyLatest(HP), { id: 'hhhhhhhhhhh', title: 'Renal', author: '', t: 240, dur: 600, pct: 40 });

  // Mo's real history page (6 Oct): thumbnail with red bar and length first, hover buttons naming the video, title,
  // then the id; the next item's numbers must not leak in
  const real = (id, pct, len, extra) => ({ lockupViewModel: { contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { progressBar: { thumbnailOverlayProgressBarViewModel: { startPercent: pct } }, badges: [{ thumbnailBadgeViewModel: { text: len } }] } }, { thumbnailHoverOverlayToggleActionsViewModel: { buttons: [{ toggleButtonViewModel: { defaultButtonViewModel: { buttonViewModel: { onTap: { innertubeCommand: { playlistEditEndpoint: { playlistId: 'WL', actions: [{ addedVideoId: id, action: 'ACTION_ADD_VIDEO' }] } } } } } } }, { toggleButtonViewModel: { defaultButtonViewModel: { buttonViewModel: { onTap: { innertubeCommand: { signalServiceEndpoint: { actions: [{ addToPlaylistCommand: { videoId: id, videoCommand: { commandMetadata: { webCommandMetadata: { url: '/watch?v=' + id + '&pp=0gcJ' } }, watchEndpoint: { videoId: id } } } }] } } } } } } }] } }] } }, metadata: { lockupMetadataViewModel: { title: { content: 'OpenAI CEO says' }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'NBC News' } }] }] } } } }, contentId: id, rendererContext: { commandContext: { onTap: { innertubeCommand: { watchEndpoint: Object.assign({ videoId: id }, extra) } } } } } });
  const HR = hist([real('dizqYRTo6aI', 30, '12:00'), real('jjjjjjjjjjj', 80, '5:00', { startTimeSeconds: 240 })]);
  assert.deepStrictEqual(Courses.historyLatest(HR), { id: 'dizqYRTo6aI', title: 'OpenAI CEO says', author: 'NBC News', t: 216, dur: 720, pct: 30 }, 'the red bar and length before the id');
  assert.deepStrictEqual(Courses.historySpot(HR, 'dizqYRTo6aI'), { pct: 30 });
  assert.deepStrictEqual(Courses.historySpot(HR, 'jjjjjjjjjjj'), { t: 240 });
  const HR2 = hist([real('dizqYRTo6aI', 30, '12:00', { startTimeSeconds: 222 })]);
  assert.strictEqual(Courses.historyLatest(HR2).t, 222, 'the exact second wins over the bar');

  // A Short watched last is skipped (nothing to pick up); the menu's "Add to queue" is never the title
  const short = { lockupViewModel: { contentId: 'kkkkkkkkkkk', rendererContext: { commandContext: { onTap: { innertubeCommand: { commandMetadata: { webCommandMetadata: { url: '/shorts/kkkkkkkkkkk' } }, reelWatchEndpoint: { videoId: 'kkkkkkkkkkk' } } } } } } };
  const menuFirst = real('dizqYRTo6aI', 30, '12:00'); menuFirst.lockupViewModel.contentImage.thumbnailViewModel.overlays.push({ sheet: { listItems: [{ listItemViewModel: { title: { content: 'Add to queue' } } }] } });
  const HS = hist([short, menuFirst]);
  assert.strictEqual(Courses.historyLatest(HS).id, 'dizqYRTo6aI', 'a Short at the top is skipped');
  assert.strictEqual(Courses.historyLatest(HS).title, 'OpenAI CEO says', 'the video title, not a menu item');
  assert.strictEqual(Courses.historyItems(HR).length, 2);

  // Safety net: a #shorts title, a SHORTS badge or a length up to 3 minutes is a Short even when the markup looks like a video
  const vrs = (id, title, len) => ({ videoRenderer: { videoId: id, title: { runs: [{ text: title }] }, lengthText: { simpleText: len } } });
  const badge = vrs('bbbbbbbbbbb', 'No length shown', '9:00'); delete badge.videoRenderer.lengthText; badge.videoRenderer.thumbnailOverlays = [{ thumbnailOverlayTimeStatusRenderer: { text: { simpleText: 'SHORTS' }, style: 'SHORTS' } }];
  const HN = hist([vrs('sssssssssss', 'Funny cat #Shorts', '5:00'), vrs('tttttttttt1', 'Quick clip', '0:45'), badge, vrs('wwwwwwwwwww', 'A long Short', '2:59'), vrs('xxxxxxxxxxx', 'Three minutes', '3:00'), vrs('uuuuuuuuuuu', 'Real talk', '12:00'), vrs('vvvvvvvvvvv', 'Edge', '3:02')]);
  assert.deepStrictEqual(Courses.historyItems(HN, 10).map((x) => x.id), ['uuuuuuuuuuu', 'vvvvvvvvvvv'], '#shorts titles, a SHORTS badge and anything up to 3 minutes are dropped; 3:02 stays');
  assert.strictEqual(Courses.shortLike({ title: 'x', dur: 0 }), false, 'an unknown length alone is not a Short');
  assert.strictEqual(Courses.historyLatest(HN).id, 'uuuuuuuuuuu');

  // Mo's report (6 Oct 15:40): a Shorts shelf (shortsLockupViewModel, menu "Add to queue") sits above the first video
  const shortsShelf = { reelShelfRenderer: { title: { runs: [{ text: 'Shorts' }] }, items: [{ shortsLockupViewModel: { entityId: 'shorts-y35MBltJNgM', menuOnTap: { innertubeCommand: { showSheetCommand: { panelLoadingStrategy: { inlineContent: { sheetViewModel: { content: { listViewModel: { listItems: [{ listItemViewModel: { title: { content: 'Add to queue' } } }] } } } } } } } }, onTap: { innertubeCommand: { commandMetadata: { webCommandMetadata: { url: '/shorts/y35MBltJNgM' } }, reelWatchEndpoint: { videoId: 'y35MBltJNgM' } } } } }] } };
  const HSS = hist([{ itemSectionRenderer: { contents: [shortsShelf] } }, { itemSectionRenderer: { contents: [real('dizqYRTo6aI', 30, '12:00')] } }]);
  assert.strictEqual(Courses.historyLatest(HSS).id, 'dizqYRTo6aI', 'the Shorts shelf above the first video is skipped');
  assert.strictEqual(Courses.historyLatest(HSS).title, 'OpenAI CEO says');
  assert.strictEqual(Courses.historyLatest(HSS).t, 216);

  // Mo's history (12 Oct): one video today, then yesterday opens with a Shorts shelf. The Shorts after it
  // belong to the next day, so today's video still counts (it used to be skipped as if it were a Short)
  const day = (items) => ({ itemSectionRenderer: { header: { itemSectionHeaderRenderer: { title: { runs: [{ text: 'Today' }] } } }, contents: items } });
  const HD = hist([day([real('bpbpbpbpbpb', 98, '22:16')]), day([shortsShelf, real('oldoldoldol', 50, '4:00')])]);
  assert.strictEqual(Courses.historyLatest(HD).id, 'bpbpbpbpbpb', 'the only video of today is found even with a Shorts shelf right after it');
  assert.strictEqual(Courses.historyLatest(HD).t, Math.round(0.98 * 1336));
  assert.deepStrictEqual(Courses.historyItems(HD).map((x) => x.id), ['bpbpbpbpbpb', 'oldoldoldol']);
  assert.deepStrictEqual(Courses.historySpot(HD, 'bpbpbpbpbpb'), { pct: 98 });

  // Subscriptions page: channelRenderer (and newer channel lockups), A to Z, no repeats
  const subsPage = hist([{ channelRenderer: { channelId: 'UCzzzzzzzzzzzzzzzzzzzzzz', title: { simpleText: 'Zebra Medicine' }, thumbnail: { thumbnails: [{ url: '//yt3.ggpht.com/zz=s88' }] } } },
    { channelRenderer: { channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa', title: { simpleText: 'aj mnemonics' } } },
    { lockupViewModel: { contentType: 'LOCKUP_CONTENT_TYPE_CHANNEL', contentId: 'UCmmmmmmmmmmmmmmmmmmmmmm', metadata: { lockupMetadataViewModel: { title: { content: 'Mehlman Medical' } } } } },
    { channelRenderer: { channelId: 'UCzzzzzzzzzzzzzzzzzzzzzz', title: { simpleText: 'Zebra Medicine' } } }]);
  const sc = Courses.subChannels(subsPage);
  assert.deepStrictEqual(sc.map((c) => c.title), ['aj mnemonics', 'Mehlman Medical', 'Zebra Medicine']);
  assert.strictEqual(sc[2].thumb, 'https://yt3.ggpht.com/zz=s88', 'protocol-less avatar links get https');
  assert.strictEqual(Courses.subChannels('<html>nothing</html>'), null);

  console.log('courses: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
