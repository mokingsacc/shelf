// Shelf v3 (Day Sheet): Home bands, section/channel/courses/search/marks pages, YouTube player, night player, self-check.
(function () {
  var KEY = 'resume.shelf.v1', PREF = 'resume.prefs.v1', AKEY = 'shelf.v2.audio';
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var reduced = function () { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  var isPhone = /iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  var feedsOn = Native.net; // a plain browser can't read YouTube's channel lists (no cross-site permission); the app and the Chrome extension can

  // ---------- storage ----------
  var canSave = (function () {
    try { localStorage.setItem('shelf.probe', '1'); var ok = localStorage.getItem('shelf.probe') === '1'; localStorage.removeItem('shelf.probe'); return ok; }
    catch (e) { return false; }
  })();
  var mem = {};
  function rawGet(k) { try { return canSave ? localStorage.getItem(k) : (k in mem ? mem[k] : null); } catch (e) { return null; } }
  var lastSaveError = '';
  // Nothing is written to the phone until the phone's own copy was read and merged, so a slow or failed
  // start can't replace good spots, ticks or channels with the web view's (possibly stale) copy
  var guarded = function (k) { return Native.inApp && !restored && (PHONE_KEYS().indexOf(k) >= 0 || k === LINK_KEY); };
  var PHONE_KEYS = function () { return [KEY, PREF, AKEY, Library.KEY, Courses.KEY, Marks.KEY, AI.KEY]; };
  function rawSet(k, s, mirror) {
    if (holdWrites) return true; // putting the device back from its backup: nothing else is written before the reload
    var sd = syncDoc(k); if (sd && syncEng && !syncAdopting) syncTouched(sd);
    if (mirror !== false && !guarded(k)) Native.prefSet(k, s);
    if (!canSave) { mem[k] = s; return Native.inApp; }
    try { localStorage.setItem(k, s); lastSaveError = ''; return true; } catch (e) { lastSaveError = (e && e.name) || 'error'; return false; }
  }
  // Forgets a key here and on the phone (the phone keeps the word null, which a restore ignores). The sync link goes
  // from the phone even before its copy was read: a link left there would turn sync back on at the next start.
  var linkGone = false;
  function rawDel(k) {
    if (holdWrites) return;
    delete mem[k]; try { localStorage.removeItem(k); } catch (e) {}
    if (k === LINK_KEY) linkGone = true;
    if (!guarded(k) || k === LINK_KEY) Native.prefSet(k, 'null');
  }
  function load(k, d) { try { var v = JSON.parse(rawGet(k) || 'null'); return v && typeof v === 'object' ? v : d; } catch (e) { return d; } }
  function store(k, v) { return rawSet(k, JSON.stringify(v)); }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); } catch (e) {}

  var videos, prefs, arec, lib, marks, aMeta = {};
  var lastSavedAt = 0;
  function saveVideos() { if (store(KEY, videos)) lastSavedAt = Date.now(); mirrorEp(); renderSoon(); }
  // A video that plays as a podcast episode's twin (v.ep) moves the episode's place too, so lists show one truth
  function mirrorEp() {
    var v = current && videos[current], r = v && v.ep && arec && arec[v.ep];
    if (!r) return;
    r.t = v.t || 0; if (!r.dur && v.dur) r.dur = v.dur; r.done = !!v.done; r.yt = v.id; r.as = 'video'; r.updated = Date.now();
    saveAudio();
  }
  function saveAudio() { if (store(AKEY, arec)) lastSavedAt = Date.now(); }
  // The prefs shared between devices get a time when they change (prefs.at), for merging with another device's copy
  // (sync.js): each save compares them with how they were at load and at the last save
  var prefSnap = null;
  function prefShared(p) {
    var o = {}, r = (p && p.rates) || {};
    Sync.PREF_FIELDS.forEach(function (k) { o[k] = JSON.stringify(p[k]); });
    Object.keys(r).forEach(function (k) { o['rates.' + k] = JSON.stringify(r[k]); });
    return o;
  }
  function savePrefs() {
    var cur = prefShared(prefs), t = Date.now();
    if (prefSnap) Object.keys(Object.assign({}, prefSnap, cur)).forEach(function (k) { if (prefSnap[k] !== cur[k]) { prefs.at = prefs.at || {}; prefs.at[k] = t; } });
    prefSnap = cur;
    store(PREF, prefs);
  }
  // Videos taken off the shelf, and when, so another device's copy can't bring them back (sync.js). Kept in the web view only.
  var GKEY = 'shelf.sync.gone';
  // Device sync: the store each key belongs to (synclink.js syncs six), the link record and the backup made before the first sync
  var LINK_KEY = 'shelf.sync.link', BACKUP_KEY = 'shelf.sync.backup';
  function syncDoc(k) { return k === KEY || k === GKEY ? 'videos' : k === AKEY ? 'audio' : k === Library.KEY ? 'library' : k === Courses.KEY ? 'courses' : k === Marks.KEY ? 'marks' : k === PREF ? 'prefs' : ''; }
  function markGone(id, on) {
    var g = load(GKEY, {});
    g.v = g.v && typeof g.v === 'object' ? g.v : {};
    if (on) g.v[id] = Date.now(); else if (g.v[id] != null) delete g.v[id]; else return;
    rawSet(GKEY, JSON.stringify(g), false);
  }

  // ---------- network ----------
  function withTimeout(p, ms, msg) {
    return new Promise(function (res, rej) { var t = setTimeout(function () { rej(new Error(msg)); }, ms); p.then(function (v) { clearTimeout(t); res(v); }, function (e) { clearTimeout(t); rej(e); }); });
  }
  function netError(e) {
    if (e && e.name === 'TypeError') return new Error(Native.net ? "Couldn't reach the internet. Check your connection." : 'This needs the Shelf app on your iPhone or the Shelf extension in Chrome. Browsers aren\'t allowed to read YouTube\'s channel lists.');
    return e;
  }
  // In the app every read goes through iOS networking and with the Chrome extension through it (Native.httpGet); in a plain browser, plain fetch
  function get(url, headers) {
    var p = Native.net ? Native.httpGet(url, headers).catch(function () { throw new Error("Couldn't reach the internet. Check your connection."); })
      : fetch(url, { credentials: 'omit' }).then(function (r) { return r.text().then(function (t) { return { ok: r.ok, status: r.status, text: t }; }); }, function (e) { throw netError(e); });
    return withTimeout(p, 20000, 'No answer after 20 seconds. Check your internet.');
  }
  function fetchText(url, headers) {
    return get(url, headers).then(function (r) {
      if (!r.ok) throw new Error(r.status === 404 ? 'Not found (it may have moved or been deleted).' : 'The server said ' + r.status + '.');
      if (r.unreadable) throw new Error('It sent something Shelf can\'t read.');
      return r.text;
    });
  }
  function fetchJSON(url) { return get(url); }

  // ---------- model helpers ----------
  function sectionIndex(id) { var s = lib.sections(); for (var i = 0; i < s.length; i++) if (s[i].id === id) return i; return -1; }
  function bandClass(id) { var i = sectionIndex(id); return i < 0 ? 'c0' : 'c' + (i % 3 + 1); }
  function videoSection(v) {
    if (v.channelId && lib.source(v.channelId)) return lib.source(v.channelId).section;
    if (v.section && lib.section(v.section)) return v.section;
    if (v.author) { var a = v.author.toLowerCase(), hit = lib.sources().filter(function (s) { return s.name.toLowerCase() === a; })[0]; if (hit) return hit.section; }
    return null;
  }
  function entryFromItem(src, it) {
    if (src.type === 'podcast') return { type: 'audio', key: it.guid, title: it.title, src: src.id, srcName: src.name, published: it.published, dur: it.duration, image: it.image || src.image, url: it.url, section: src.section };
    var v = videos[it.id];
    return { type: 'video', key: it.id, title: it.title, src: src.id, srcName: src.name, published: it.published, dur: (v && v.dur) || 0, thumb: it.thumb, section: src.section };
  }
  function entryFromVideo(v) { return { type: 'video', key: v.id, title: v.title || 'YouTube video', src: v.channelId || '', srcName: v.author || '', published: v.added || 0, dur: v.dur, section: videoSection(v), updated: v.updated }; }
  function entryFromAudio(g, r) { var s = r.source && lib.source(r.source); return { type: 'audio', key: g, title: r.title || 'Episode', src: r.source || '', srcName: r.podcast || (s && s.name) || '', published: r.published || 0, dur: r.dur, image: r.image || (s && s.image) || '', url: r.url, section: s ? s.section : null, updated: r.updated }; }
  function prog(e) { return e.type === 'video' ? videos[e.key] : arec[e.key]; }
  function started(e) { var p = prog(e); return !!p && !p.done && p.t > 5; }
  function isDoneE(e) { var p = prog(e); return !!p && !!p.done; }
  function isNew(e) { var s = lib.source(e.src), p = prog(e); return !!s && e.published > (s.seenUpTo || 0) && !(p && (p.t > 5 || p.done)); }
  // The same show twice (a podcast and a YouTube channel of the same name in one section) shows once: the channel stands
  // for both. A private podcast is never hidden, it has episodes the channel doesn't. A channel that fails to load
  // hides nothing.
  function shadowOf(s) {
    if (!s || s.type !== 'podcast' || s.private) return null;
    var nm = String(s.name || '').trim().toLowerCase();
    return lib.sources(s.section).filter(function (t) { var st = lib.status(t.id); return t.type === 'youtube' && String(t.name || '').trim().toLowerCase() === nm && (!st || st.ok); })[0] || null;
  }
  function visSources(sectionId) { return lib.sources(sectionId).filter(function (x) { return !shadowOf(x); }); }
  function feedEntries(sectionId) {
    var out = [];
    visSources(sectionId).forEach(function (s) { itemsOf(s).forEach(function (it) { out.push(entryFromItem(s, it)); }); });
    return out.sort(function (a, b) { return b.published - a.published; });
  }
  // A video opened from a podcast episode (v.ep) is that episode's twin while the episode's record exists: lists show the episode
  function twinOf(v) { return !!(v && v.ep && arec[v.ep]); }
  function startedEntries(sectionId) {
    var out = [];
    Object.keys(videos).forEach(function (id) { var e = entryFromVideo(videos[id]); if (started(e) && e.section === sectionId && !twinOf(videos[id])) out.push(e); });
    Object.keys(arec).forEach(function (g) { if (arec[g].video) return; var e = entryFromAudio(g, arec[g]); if (started(e) && (sectionId === undefined || e.section === sectionId)) out.push(e); });
    return out.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
  }
  // Started things that belong to one channel, whether or not its feed still lists them
  function startedOfSource(src) {
    var out = [];
    Object.keys(videos).forEach(function (id) { var v = videos[id]; if (v.channelId === src.id && !twinOf(v)) { var e = entryFromVideo(v); if (started(e)) out.push(e); } });
    Object.keys(arec).forEach(function (g) { var r = arec[g]; if (r.source === src.id && !r.video) { var e = entryFromAudio(g, r); if (started(e)) out.push(e); } });
    return out;
  }
  function newCountFor(sectionId) { return feedEntries(sectionId).filter(isNew).length; }
  function srcNewCount(id) { var s = lib.source(id); return s ? itemsOf(s).map(function (it) { return entryFromItem(s, it); }).filter(isNew).length : 0; }
  function thumbOf(e) { return e.type === 'video' ? 'https://i.ytimg.com/vi/' + e.key + '/mqdefault.jpg' : (e.image || ''); }
  // Shorts (and clips under 90 s) stay off the sheet when the channel says so (on unless turned off)
  function hidesShorts(s) { return !!s && s.type !== 'podcast' && s.hideShorts !== false; }
  function isShort(it) { var v = videos[it.id]; return /#shorts?\b/i.test(it.title || '') || !!(v && v.dur > 0 && v.dur < 90); }
  // A channel added twice where only one copy loads (Mo has two "The Ezra Klein Show"): the failing copy is a
  // broken duplicate. It stays off Home and the self-check, and its section page offers one tap to remove it.
  function brokenDup(s) {
    var st = s && lib.status(s.id); if (!st || st.ok) return null;
    var nm = s.name.toLowerCase();
    return lib.sources().filter(function (t) { var tt = lib.status(t.id); return t.id !== s.id && t.type === s.type && t.name.toLowerCase() === nm && (!tt || tt.ok); })[0] || null;
  }
  function itemsOf(s) { var all = lib.items(s.id); return hidesShorts(s) ? all.filter(function (it) { return !isShort(it); }) : all; }

  // Icons (inline, so nothing extra loads)
  var I = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4l14 8-14 8z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M4 12l5 5L20 6"/></svg>',
    dots: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="6" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18" cy="12" r="2"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/></svg>',
    mark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3M4.6 4.6l2.1 2.1M17.3 17.3l2.1 2.1M4.6 19.4l2.1-2.1M17.3 6.7l2.1-2.1"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.6 8.6 0 1 0 11.1 11.1z"/></svg>'
  };

  // Day or night: after 21:30 (and until 05:00) Sleep comes first
  function hourNow() { if (typeof window.__hour === 'number') return window.__hour; var d = new Date(); return d.getHours() + d.getMinutes() / 60; }
  function dayPart() { var h = hourNow(); return h >= 21.5 || h < 5 ? 'night' : h >= 18 ? 'evening' : 'day'; }
  function isNight() { return dayPart() === 'night'; }
  // Home's order (Mo's): Entertainment, Medicine, Sleep, then any new categories; Pasted always last
  var ORDER = { ent: 0, med: 1, sleep: 2 };
  function daySections() {
    var secs = lib.sections();
    return secs.map(function (x, i) { return { s: x, r: x.id in ORDER ? ORDER[x.id] : 3 + i }; }).sort(function (a, b) { return a.r - b.r; }).map(function (x) { return x.s; });
  }
  function shortDay(t) { var d = new Date(t); return d.getDate() + ' ' + MONTHS[d.getMonth()].slice(0, 3); }

  // Entries on screen, looked up by the code on each button
  var reg = { h: [], p: [] };
  function regE(scope, e) { reg[scope].push(e); return scope + (reg[scope].length - 1); }
  function regGet(code) { return code ? reg[code[0]][+code.slice(1)] : null; }

  // ---------- Home ----------
  var renderTimer = null;
  function renderSoon() { clearTimeout(renderTimer); renderTimer = setTimeout(renderAll, 60); }
  function renderAll() { keepTyping(function () { renderHome(); if (stack.length) renderPage(); }); watchSoon(); }
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function durText(e) {
    var p = prog(e), d = (p && p.dur) || e.dur;
    if (started(e)) return d ? Core.fmt(p.t) + ' / ' + Core.fmt(d) : Core.fmt(p.t);
    return d ? Core.fmt(d) : shortAgo(e.published);
  }
  function agoLong(ts) { var s = (Date.now() - ts) / 1000; return s < 3600 ? Math.max(1, Math.round(s / 60)) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Core.ago(ts); }
  // "3h", "2d": fits the narrow number column
  function shortAgo(ts) {
    if (!ts) return '';
    var s = (Date.now() - ts) / 1000;
    return s < 3600 ? Math.max(1, Math.round(s / 60)) + 'm' : s < 86400 ? Math.round(s / 3600) + 'h' : Math.round(s / 86400) + 'd';
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function leftText(p) { return p && p.dur ? Core.left(p.t, p.dur).toLowerCase() : ''; }
  function bandRow(e, scope) {
    var p = prog(e), pc = p && p.dur ? Core.pct(p) : 0, go = started(e);
    return '<li><button type="button" class="row" data-act="play" data-e="' + regE(scope, e) + '"><span class="tx">' +
      '<b>' + esc(e.title) + '</b><small>' + (isNew(e) ? '<span class="nw">NEW</span>' : '') + esc(e.srcName) + (go && p.dur ? ' · ' + esc(leftText(p)) : '') + '</small>' +
      (go ? '<span class="pr"><i style="width:' + pc.toFixed(1) + '%"></i></span>' : '') +
      '</span><span class="n mono">' + esc(durText(e)) + '</span></button></li>';
  }
  // The course on the go: the one touched last that still has an episode to watch
  function upNextCourse() {
    if (!cs) return null;
    return cs.list().filter(function (c) { var pr = cs.progress(c.id); return pr.state === 'go' && pr.next; })
      .sort(function (a, b) { return (b.touched || 0) - (a.touched || 0); })[0] || null;
  }
  // Under Medicine's heading: days to the exam and the course's pace (day), or what today counted (night)
  function examSub() {
    if (!cs || !cs.list().length) return '';
    var c = upNextCourse(), pc = c && cs.pace(c.id), td = cs.today(), days = cs.daysLeft();
    if (isNight()) return '<b>Today</b> ' + td.n + (td.n === 1 ? ' episode' : ' episodes') + (td.secs ? ' · ' + Math.round(td.secs / 60) + ' min' : '') + (pc ? ' · ' + esc(c.name) + ' ' + pc.left + ' left' : '');
    if (cs.examPast()) return pc ? esc(c.name) + ' ' + pc.left + ' left' : '';
    return (days ? '<b>' + days + (days === 1 ? ' day' : ' days') + '</b> to ' + esc(goalName()) : '<b>' + esc(goalName()) + '</b> today') +
      (pc ? ' · ' + esc(c.name) + ' ' + pc.left + ' left' + (pc.perDay ? ' · ' + Courses.perDay(pc.perDay) : '') : td.left ? ' · ' + td.left + ' left' + (td.perDay ? ' · ' + Courses.perDay(td.perDay) : '') : '');
  }
  // Home's sections start folded: the name opens and closes one (remembered), the count on the right opens its page
  function isOpenBand(id) { return !!(prefs.open && prefs.open[id]); }
  function bandHead(id, cls, name, count, act, open, extra) {
    return '<section class="band ' + cls + (open ? ' open' : '') + '" aria-label="' + esc(name) + '"><div class="hd' + (extra ? ' x3' : '') + '">' +
      '<button type="button" class="tg" data-act="toggle-band" data-id="' + esc(id) + '" aria-expanded="' + open + '"><h2>' + esc(name) + '</h2><span class="car" aria-hidden="true">' + I.down + '</span></button>' + (extra || '') +
      '<button type="button" class="tm mono" data-act="' + act + '" data-id="' + esc(id) + '" aria-label="Open ' + esc(name) + ': ' + esc(count) + '">' + esc(count) + ' ›</button></div>';
  }
  function bandChannel(s) {
    var its = itemsOf(s), last = its.reduce(function (a, x) { return x.published > (a ? a.published : 0) ? x : a; }, null), n = srcNewCount(s.id), st = lib.status(s.id);
    var sub = st && !st.ok ? "Couldn't update" : last ? (n ? n + ' new · ' : '') + 'latest ' + Core.ago(last.published) + ' · ' + last.title : refreshing || !st ? 'Checking…' : 'No videos yet';
    return '<button type="button" data-act="open-channel" data-id="' + esc(s.id) + '"><span class="tx"><b>' + esc(s.name) + '</b><small>' + esc(sub) + '</small></span><span aria-hidden="true">›</span></button>';
  }
  var refreshing = false;
  // A band's rows (Home and the watch): the one in-progress item played last (only if within the past week), then the
  // newest uploads, "max" rows in all. "rest" counts the new uploads that didn't fit.
  function bandRows(sectionId, max) {
    var fresh = feedEntries(sectionId).filter(isNew), cut = Date.now() - 7 * 86400000;
    var go = startedEntries(sectionId).filter(function (e) { return (e.updated || 0) >= cut; })[0];
    var rows = go ? [go] : [];
    rows = rows.concat(fresh.slice(0, max - rows.length));
    return { fresh: fresh, rows: rows, rest: fresh.length - (rows.length - (go ? 1 : 0)) };
  }
  function renderHome() {
    reg.h = [];
    var d = new Date(), night = isNight();
    $('#dayNum').textContent = pad2(d.getDate());
    $('#dayName').textContent = DAYS[d.getDay()] + (night ? ' night' : '');
    $('#monthName').textContent = MONTHS[d.getMonth()] + ' ' + d.getFullYear();
    var allNew = 0;
    var html = '';
    var pk = pickState();
    daySections().forEach(function (sec) {
      // The course on the go gives the Medicine band its first row
      var cr = sec.id === Courses.SEED.section && pk.nx && pk.nc ? pk : null;
      var br = bandRows(sec.id, cr ? 2 : 3), fresh = br.fresh, list = br.rows, rest = br.rest;
      if (cr) {
        var had = list.length;
        list = list.filter(function (e) { return e.key !== cr.nx.id; });
        if (list.length < had && fresh.some(function (f) { return f.key === cr.nx.id; })) rest = Math.max(0, rest - 1);
      }
      allNew += fresh.length;
      var srcs = visSources(sec.id).length, open = isOpenBand(sec.id);
      html += bandHead(sec.id, bandClass(sec.id), sec.name, fresh.length ? fresh.length + ' new' : srcs ? srcs + (srcs === 1 ? ' channel' : ' channels') : 'empty', 'open-section', open);
      if (!open) { html += '</section>'; return; }
      var crow = cr ? '<li><button type="button" class="row" data-act="ep-play" data-id="' + esc(cr.nc.id) + '" data-v="' + esc(cr.nx.id) + '"><span class="tx"><b>' + esc(epLabel(cr.nx, cr.ni) + ' · ' + shortTitle(cr.nx.title)) + '</b><small>Up next · ' + esc(cr.nc.name) + ' · ' + (cr.ni + 1) + ' of ' + cr.npr.total + '</small></span><span class="n mono">' + (cr.nx.dur ? esc(Core.fmt(cr.nx.dur)) : '') + '</span></button></li>' : '';
      if (list.length || crow) html += '<ul>' + crow + list.map(function (e) { return bandRow(e, 'h'); }).join('') + '</ul>';
      else if (!srcs && !feedsOn) html += '<p class="empty">' + (isPhone ? 'Your channels show here in the Shelf app on your iPhone.' : 'Your channels show here once the Shelf extension is set up.') + '</p>';
      else if (!srcs) html += '<p class="empty">No channels yet. <button type="button" data-act="add-channel" data-id="' + esc(sec.id) + '">Add one</button></p>';
      if (rest > 0) html += '<button type="button" class="more" data-act="open-section" data-id="' + esc(sec.id) + '"><span>+' + rest + ' more in ' + esc(sec.name) + '</span><span aria-hidden="true">›</span></button>';
      // Its channels, one line each: tap one for its videos, newest first
      if (srcs) html += '<div class="chl' + (list.length || crow ? '' : ' first') + '">' + visSources(sec.id).filter(function (x) { return !brokenDup(x); }).map(bandChannel).join('') + '</div>';
      html += '</section>';
    });
    // Pasted videos that belong to no section
    var loose = Object.keys(videos).map(function (id) { return entryFromVideo(videos[id]); }).filter(function (e) { return !e.section && !isDoneE(e) && !twinOf(videos[e.key]); })
      .sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
    // Pasted always shows, with a URL button to play any YouTube link
    var urlBtn = '<button type="button" class="urlb" data-act="paste-url" aria-label="Play a YouTube link">+ URL</button>';
    if (!loose.length) html += '<section class="band c0" aria-label="Pasted"><div class="hd x3"><button type="button" class="tg" data-act="paste-url" aria-label="Pasted: nothing yet. Play a YouTube link"><h2>Pasted</h2></button>' + urlBtn + '<button type="button" class="tm mono" data-act="open-pasted" aria-label="Open Pasted: 0">0 ›</button></div></section>';
    else if (!isOpenBand('_pasted')) html += bandHead('_pasted', 'c0', 'Pasted', String(loose.length), 'open-pasted', false, urlBtn) + '</section>';
    else {
      html += bandHead('_pasted', 'c0', 'Pasted', String(loose.length), 'open-pasted', true, urlBtn) +
        '<ul>' + loose.slice(0, 3).map(function (e) { return bandRow(e, 'h'); }).join('') + '</ul>' +
        (loose.length > 3 ? '<button type="button" class="more" data-act="open-pasted"><span>+' + (loose.length - 3) + ' more pasted</span><span aria-hidden="true">›</span></button>' : '') + '</section>';
    }
    // Make a new category (it lands after Sleep, above Pasted)
    html += '<button type="button" class="addcat" data-act="add-section"><span>+ Add category</span><span aria-hidden="true">›</span></button>';
    $('#bands').innerHTML = html;
    fitAll($('#bands'));
    // Pick up from: always three rows in the same order (Last in YouTube, Sleep, Entertainment); an empty one says so quietly
    PICK_SECS.forEach(function (sid, i) {
      var r = pk.rows[i], b = $('#pk' + (i + 1)), name = r.sec ? r.sec.name : (sid === 'sleep' ? 'Sleep' : 'Entertainment');
      b.classList.toggle('ph', !r.e);
      if (r.e) {
        var pp = prog(r.e), at = Core.fmt(pp.t);
        b.disabled = false; b.setAttribute('data-act', 'play'); b.setAttribute('data-e', regE('h', r.e)); b.removeAttribute('data-id');
        $('#pk' + (i + 1) + 'K').textContent = name + (r.e.srcName ? ' · ' + r.e.srcName : '');
        $('#pk' + (i + 1) + 'T').innerHTML = '<span class="tt">' + esc(r.e.title) + '</span> <span class="mono">at ' + esc(at) + '</span>';
        b.setAttribute('aria-label', name + ': ' + r.e.title + ' at ' + at + '. Play');
      } else {
        b.disabled = !r.sec; b.setAttribute('data-act', 'open-section'); b.setAttribute('data-id', sid); b.removeAttribute('data-e');
        $('#pk' + (i + 1) + 'K').textContent = name;
        $('#pk' + (i + 1) + 'T').textContent = 'Nothing on the go';
        b.setAttribute('aria-label', name + ': nothing on the go. Open ' + name);
      }
    });
    // Last in YouTube: the newest video in the account's watch history (not the Sleep or Entertainment row's), at the spot YouTube saved
    // (exact when the history has the second, else from its red bar, "about"). The text opens the history, the square plays.
    var ly = pk.ly, lyOut = !!(Native.yt && ytOut), yl = $('#ytLast');
    yl.classList.toggle('ph', !lyOut && !ly);
    $('#ytLastTx').disabled = $('#ytLastPlay').disabled = !lyOut && !ly;
    if (lyOut) {
      $('#ytLastK').textContent = 'Last in YouTube · signed out';
      $('#ytLastT').innerHTML = 'YouTube signed Shelf out. <span class="mono">Tap to sign in again</span>';
      $('#ytLastTx').setAttribute('aria-label', 'YouTube signed Shelf out. Sign in again');
      $('#ytLastPlay').setAttribute('aria-label', 'Sign in to YouTube again');
    } else if (ly) {
      var lyDone = ly.pct != null && ly.pct >= 97;
      $('#ytLastK').textContent = 'Last in YouTube' + (ly.author ? ' · ' + ly.author : '');
      $('#ytLastT').innerHTML = '<span class="tt">' + esc(ly.title || 'YouTube video') + '</span> <span class="mono">' + (lyDone ? 'watched' : ly.t != null ? (ly.exact === false ? 'about ' : 'at ') + Core.fmt(ly.t) : '') + '</span>';
      $('#ytLastTx').setAttribute('aria-label', 'Last in YouTube: ' + (ly.title || 'video') + (ly.t != null && !lyDone ? ' at ' + Core.fmt(ly.t) : '') + '. Open your YouTube history');
      $('#ytLastPlay').setAttribute('aria-label', 'Play ' + (ly.title || 'video'));
    } else {
      $('#ytLastK').textContent = 'Last in YouTube';
      $('#ytLastT').textContent = Native.yt ? 'Nothing yet' : 'Shows in the Shelf app';
      $('#ytLastTx').setAttribute('aria-label', 'Last in YouTube: ' + (Native.yt ? 'nothing yet' : 'shows in the Shelf app'));
      $('#ytLastPlay').setAttribute('aria-label', 'Play');
    }
    // The three fold under "Pick up from" (open unless closed with its heading); folded, it counts the filled ones
    var pickN = [!!pk.rows[0].e, !!pk.rows[1].e, lyOut || !!ly].filter(Boolean).length, pickOpen = !isOpenBand('_pickShut');
    $('#pick').classList.toggle('open', pickOpen);
    $('#pick .tg').setAttribute('aria-expanded', String(pickOpen));
    $('#pickCar').innerHTML = I.down;
    $('#pickN').textContent = pickOpen ? '' : String(pickN);
    $('#summary').textContent = refreshing ? 'Checking for new uploads…' : '';
    var wn = $('#webNote');
    if (!feedsOn) {
      wn.hidden = false;
      if (isPhone) wn.textContent = 'New uploads and channels load in the Shelf app. Here you can pick up where you left off, or paste a YouTube link into Search.';
      else wn.innerHTML = 'Channels, search and history need the Shelf extension in Chrome. <button type="button" data-act="ext-setup">Set it up</button>';
    } else wn.hidden = true;
  }
  // Pick up from (Home, and the watch): always the same three rows: Last in YouTube, then the last thing played in Sleep and in
  // Entertainment. The course's next episode is the first row of the Medicine band.
  var PICK_SECS = ['sleep', 'ent'];
  // The video ids that stand for the same thing as an entry (an episode and its video)
  function twinIds(e) {
    if (!e) return {};
    var out = {}; out[e.key] = 1;
    if (e.type === 'audio' && arec[e.key]) { if (arec[e.key].yt) out[arec[e.key].yt] = 1; if (arec[e.key].video) out[arec[e.key].video] = 1; }
    return out;
  }
  function pickState() {
    var rows = PICK_SECS.map(function (id) { return { id: id, sec: lib.section(id) || null, e: startedEntries(id)[0] || null }; }), mine = {};
    rows.forEach(function (r) { var t = twinIds(r.e); Object.keys(t).forEach(function (k) { mine[k] = 1; }); });
    // The next episode of the course on the go; the same video as a top row gives way to the next unticked one
    var nc = upNextCourse(), npr = nc && cs.progress(nc.id), nx = npr && npr.next, ni = npr ? npr.notch : -1;
    if (nx && mine[nx.id]) {
      var arr = cs.items(nc.id), j;
      nx = null;
      for (j = npr.notch + 1; j < arr.length; j++) if (!cs.isDone(nc.id, arr[j].id) && !mine[arr[j].id]) { nx = arr[j]; ni = j; break; }
    }
    // Last in YouTube: the newest video in the history that isn't one of the other rows
    var ly = ytHist.filter(function (h) { return !mine[h.id]; })[0] || null;
    return { ly: ly, rows: rows, nc: nc || null, npr: npr || null, nx: nx || null, ni: ni };
  }
  // "11:57 pm"
  function clockText(t) { return SleepTimer.clock(t).replace('about ', ''); }

  // ---------- Pages ----------
  var stack = [], skipPops = 0;
  function push(view) { stack.push(view); renderPage(); $('#page').scrollTop = 0; renderTabs(); try { history.pushState({ shelf: stack.length }, ''); } catch (e) {} }
  function pop() { stack.pop(); if (stack.length) renderPage(); else { $('#page').hidden = true; renderHome(); refreshLastYT(); } renderTabs(); }
  window.addEventListener('popstate', function () { if (skipPops) { skipPops--; if (afterUnwind) afterUnwind(); return; } if (stack.length) pop(); });
  // Close every open page and take their history entries with them, then run "then" (a new tab's first page)
  var afterUnwind = null;
  function unwind(then) {
    var n = stack.length; stack = [];
    if (!n) { if (then) then(); return; }
    var fired = false, go = function () { if (fired) return; fired = true; if (afterUnwind === go) afterUnwind = null; if (then) then(); };
    skipPops++; afterUnwind = go;
    try { history.go(-n); } catch (e) { skipPops--; go(); return; }
    // If the browser never answers, don't leave the next Back swallowed
    setTimeout(function () { if (!fired) { skipPops = Math.max(0, skipPops - 1); go(); } }, 800);
  }
  function back() { try { history.back(); } catch (e) { pop(); } }
  // Tabs: Today is Home; Courses and Search each start a fresh page stack
  function goHome() {
    var n = stack.length;
    if (!n) { try { window.scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' }); } catch (e) {} return; }
    unwind(); $('#page').hidden = true; renderHome(); renderTabs(); refreshLastYT();
  }
  function openTab(view) {
    var v = stack[stack.length - 1];
    if (v && stack.length === 1 && v.name === view.name && v.id === view.id) { $('#page').scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' }); return false; }
    unwind(function () { push(view); }); return true;
  }
  function renderTabs() {
    var v = stack[stack.length - 1], on = v && v.name === 'courses' ? 'coursesBtn' : v && (v.name === 'mypls' || (v.name === 'plist' && stack[0].name === 'mypls')) ? 'plsBtn' : v && (v.name === 'search' || ((v.name === 'subch' || v.name === 'plist') && stack[0].name === 'search')) ? 'searchBtn' : 'todayBtn';
    ['todayBtn', 'coursesBtn', 'plsBtn', 'searchBtn'].forEach(function (id) { var b = document.getElementById(id); if (id === on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  }
  function itemHTML(e, scope, opts) {
    opts = opts || {};
    var p = prog(e), done = isDoneE(e), pc = p && p.dur ? Core.pct(p) : 0, th = thumbOf(e), d = (p && p.dur) || e.dur;
    var meta;
    if (started(e)) meta = '<b>' + esc(Core.fmt(p.t)) + (p.dur ? ' / ' + esc(Core.fmt(p.dur)) : '') + '</b> · resume';
    else meta = [d ? '<b>' + esc(Core.fmt(d)) + '</b>' : '', e.published ? esc(agoLong(e.published)) : '', done ? 'watched' : ''].filter(Boolean).join(' · ');
    return '<button type="button" class="item' + (done ? ' watched' : '') + '" data-act="play" data-e="' + regE(scope, e) + '">' +
      '<span class="th' + (e.type === 'audio' ? ' sq' : '') + '">' + (th ? '<img src="' + esc(th) + '" alt="" loading="lazy" decoding="async" onerror="this.remove()">' : '') + (d ? '<span class="len mono">' + esc(Core.fmt(d)) + '</span>' : '') + '</span>' +
      '<span class="tx"><span class="ch"><span>' + esc(e.srcName || (e.type === 'audio' ? 'Podcast' : 'YouTube')) + '</span>' + (opts.fresh || isNew(e) ? '<span class="nw">NEW</span>' : '') + '</span>' +
      '<span class="t">' + esc(e.title) + '</span>' +
      '<span class="meta mono">' + meta + '</span>' +
      (started(e) ? '<span class="pr"><i style="width:' + pc.toFixed(1) + '%"></i></span>' : '') + '</span></button>';
  }
  // A folded list: "Watched · 12", "Older · 8"
  // A folded list; it stays open or shut across re-renders of the same page
  var foldOpen = {};
  function foldKey(label) { var v = stack[stack.length - 1]; return (v ? v.name + ':' + (v.id || '') : 'home') + ':' + label; }
  function fold(label, html, n, open) {
    if (!n && !open) return '';
    var k = foldKey(label);
    if (!(k in foldOpen)) foldOpen[k] = !!open;
    var on = foldOpen[k];
    return '<details class="fold" data-k="' + esc(k) + '"' + (on ? ' open' : '') + '><summary><span>' + esc(label) + ' · ' + n + '</span>' + I.down + '</summary>' + html + '</details>';
  }
  document.addEventListener('toggle', function (e) { var d = e.target; if (d && d.classList && d.classList.contains('fold') && d.getAttribute('data-k')) foldOpen[d.getAttribute('data-k')] = d.open; }, true);
  function viewLabel(v) {
    if (!v) return 'Today';
    if (v.name === 'section') { var s = lib.section(v.id); return s ? s.name : 'Back'; }
    if (v.name === 'channel') { var c = lib.source(v.id); return c ? c.name : 'Back'; }
    if (v.name === 'subch' || v.name === 'plist') return v.title || 'Back';
    return { ythist: 'YouTube history', courses: 'Courses', search: 'Search', marks: 'Marks', pasted: 'Pasted', mypls: 'Playlists' }[v.name] || 'Back';
  }
  function ib(act, id, icon, label, on) { return '<button type="button" class="ib' + (on ? ' on' : '') + '" data-act="' + act + '"' + (id != null ? ' data-id="' + esc(id) + '"' : '') + ' aria-label="' + esc(label) + '">' + icon + '</button>'; }
  function topHTML(cls, title, meta, icons, extra) {
    return '<div class="top band ' + cls + '"><div class="eyebrow"><button type="button" class="back" data-act="back">' + I.back + '<span>' + esc(viewLabel(stack[stack.length - 2])) + '</span></button>' +
      (icons ? '<span class="iconrow">' + icons + '</span>' : '') + '</div>' + h1(title) + (meta ? '<div class="meta mono">' + meta + '</div>' : '') + (extra || '') + '</div>';
  }
  function h1(name) { return '<h1 class="fit">' + esc(name) + '</h1>'; }
  // Long names get narrower letters first (Archivo has a width axis), then smaller, so a word never breaks mid-way
  function fit(el, maxSize, minSize) {
    el.style.fontStretch = ''; el.style.fontSize = ''; el.classList.remove('wrap');
    if (el.scrollWidth <= el.clientWidth + 1) return;
    var stretch = 125, size = maxSize;
    while (el.scrollWidth > el.clientWidth + 1 && stretch > 75) { stretch -= 10; el.style.fontStretch = stretch + '%'; }
    while (el.scrollWidth > el.clientWidth + 1 && size > minSize) { size -= 2; el.style.fontSize = size + 'px'; }
    if (el.scrollWidth > el.clientWidth + 1) el.classList.add('wrap'); // several words: let it wrap between them
  }
  function fitAll(scope) {
    Array.prototype.forEach.call(scope.querySelectorAll('.band .hd h2'), function (h) { fit(h, innerWidth >= 900 ? 38 : 30, 22); });
    Array.prototype.forEach.call(scope.querySelectorAll('.top h1.fit'), function (h) { fit(h, 38, 24); });
  }
  window.addEventListener('resize', function () { fitAll(document); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { fitAll(document); });
  var chanNew = {}, confirmRemove = null; // keys that were new when the channel page opened
  // Unwatched first (the ones you're in the middle of on top), then the rest folded: at most 8 showing
  function listHTML(items, scope, opts, label, inOrder) {
    // A playlist stays in its own order: watched videos keep their place, the rest folds under More
    if (inOrder) {
      var top = items.slice(0, 12), rest = items.slice(12);
      return '<h2 class="subh"><span>' + label + '</span><span class="mono">' + items.length + '</span></h2>' +
        top.map(function (e) { return itemHTML(e, scope, opts && opts(e)); }).join('') +
        fold('More', rest.map(function (e) { return itemHTML(e, scope, opts && opts(e)); }).join(''), rest.length);
    }
    var todo = items.filter(function (e) { return !isDoneE(e); }), done = items.filter(isDoneE), h = '';
    var shown = todo.slice(0, 8), older = todo.slice(8);
    h += '<h2 class="subh"><span>' + label + '</span><span class="mono">' + todo.length + '</span></h2>';
    h += shown.map(function (e) { return itemHTML(e, scope, opts && opts(e)); }).join('');
    h += fold('Older', older.map(function (e) { return itemHTML(e, scope, opts && opts(e)); }).join(''), older.length);
    h += fold('Watched', done.slice(0, 30).map(function (e) { return itemHTML(e, scope); }).join(''), done.length);
    return h;
  }
  // A channel's or section's page: what you've started on top ("Keep going": the last three played in the past 30 days), then
  // everything in date order, newest first. Watched ones stay in place (greyed); the first 12 show, the rest fold under "Older".
  function pageListHTML(items, scope, opts, label, keep) {
    var cut = Date.now() - 30 * 86400000, seen = {}, h = '';
    var kg = keep.filter(function (e) { if (seen[e.type + e.key] || !started(e) || (prog(e).updated || 0) < cut) return false; seen[e.type + e.key] = 1; return true; })
      .sort(function (a, b) { return (prog(b).updated || 0) - (prog(a).updated || 0); }).slice(0, 3);
    var row = function (e) { return itemHTML(e, scope, opts && opts(e)); };
    if (kg.length) h += '<h2 class="subh"><span>Keep going</span><span class="mono">' + kg.length + '</span></h2>' + kg.map(row).join('');
    h += '<h2 class="subh"><span>' + label + '</span><span class="mono">' + items.length + '</span></h2>' + items.slice(0, 12).map(row).join('');
    return h + fold('Older', items.slice(12).map(row).join(''), Math.max(0, items.length - 12));
  }
  function renderPage() {
    var v = stack[stack.length - 1], pg = $('#page'), html = '';
    if (!v) return;
    reg.p = [];
    pg.hidden = false;
    if (v.name === 'section') {
      var sec = lib.section(v.id);
      if (!sec) { stack.pop(); return renderPage(); }
      var srcs = visSources(sec.id), nn = newCountFor(sec.id), med = sec.id === Courses.SEED.section && cs && cs.list().length;
      html += topHTML(bandClass(sec.id), sec.name, '<b>' + srcs.length + (srcs.length === 1 ? ' channel' : ' channels') + '</b>' + (nn ? ' · ' + nn + ' new' : ''),
        ib('add-channel', sec.id, I.plus, 'Add channel') + (nn ? ib('seen-section', sec.id, I.check, 'Mark all seen') : '') + (med ? ib('open-marks', null, I.mark, 'Marks') : '') + ib('edit-section', sec.id, I.dots, 'Edit section'));
      var misses = lib.seedMisses.filter(function (m) { return m.section === sec.id && !alreadyHave(m.input); });
      if (!feedsOn) html += '<p class="pnote">' + (isPhone ? 'Channels load in the Shelf app on your iPhone.' : 'Channels load with the Shelf extension in Chrome.') + '</p>';
      var items = feedEntries(sec.id);
      var have = {}; items.forEach(function (e) { have[e.key] = 1; });
      startedEntries(sec.id).forEach(function (e) { if (!have[e.key]) items.push(e); });
      items.sort(function (a, b) { return (b.published || 0) - (a.published || 0); });
      if (srcs.length && !items.length) html += '<p class="pnote">' + (refreshing ? 'Checking for new uploads…' : 'Nothing here yet. Open a channel below to see its videos.') + '</p>';
      else if (items.length) html += pageListHTML(items, 'p', null, 'Latest', startedEntries(sec.id));
      // Channels sit folded under the videos (open straight away when there are no videos yet)
      var ch = '';
      if (!srcs.length) ch += '<p class="pnote">No channels here yet. <button type="button" data-act="add-channel" data-id="' + esc(sec.id) + '">Add one</button></p>';
      srcs.forEach(function (s) {
        var st = lib.status(s.id), n = srcNewCount(s.id), hid = hidesShorts(s) ? lib.items(s.id).filter(isShort).length : 0;
        var sub = st && !st.ok ? '<span class="err">Couldn\'t update: ' + esc(st.error) + '</span>' : (n ? n + ' new' : st ? 'Updated ' + esc(Core.ago(st.fetched)) : 'Not checked yet') + (hid ? ' · ' + hid + ' Shorts hidden' : '');
        ch += '<button type="button" class="chrow" data-act="open-channel" data-id="' + esc(s.id) + '"><span class="av">' + esc(s.name.charAt(0)) + (s.image ? '<img src="' + esc(s.image) + '" alt="" loading="lazy" onerror="this.remove()">' : '') + '</span>' +
          '<span class="tx"><b>' + esc(s.name) + '</b><small>' + (s.type === 'podcast' ? (s.private ? 'Private podcast · ' : 'Podcast · ') : '') + sub + '</small></span><span class="chev">' + I.chev + '</span></button>';
        if (brokenDup(s)) ch += '<button type="button" class="more quiet" data-act="remove-dup" data-id="' + esc(s.id) + '"><span>' + esc(s.name) + ' is in here twice and this copy doesn\'t load</span><span class="mono">' + (confirmRemove === s.id ? 'Tap again' : 'Remove it') + '</span></button>';
      });
      // A channel Shelf couldn't find on its own is one quiet line with a way to add it
      misses.forEach(function (m) { ch += '<button type="button" class="more quiet" data-act="fix-seed" data-in="' + esc(m.input) + '" data-id="' + esc(sec.id) + '"><span>' + esc(m.input.replace(/^@/, '')) + ' · not found</span><span class="mono">+ Add it</span></button>'; });
      ch += '<button type="button" class="more" data-act="add-channel" data-id="' + esc(sec.id) + '"><span>+ Add channel</span><span class="mono">a link, @handle or name</span></button>';
      html += fold('Channels', ch, srcs.length, !items.length);
    } else if (v.name === 'channel') {
      var s = lib.source(v.id);
      if (!s) { stack.pop(); return renderPage(); }
      var st2 = lib.status(s.id), list = itemsOf(s).map(function (it) { return entryFromItem(s, it); }).sort(function (a, b) { return (b.published || 0) - (a.published || 0); }); // newest first
      var kind = s.type === 'podcast' ? (s.private ? 'Private podcast' : 'Podcast') : 'YouTube';
      html += topHTML(bandClass(s.section), s.name, st2 && !st2.ok ? '<span class="err">Couldn\'t update: ' + esc(st2.error) + '</span>' : '<b>' + kind + '</b> · latest ' + list.length + (st2 ? ' · updated ' + esc(Core.ago(st2.fetched)) : ''),
        ib('refresh-channel', s.id, I.refresh, 'Check for new uploads') + ib('channel-menu', s.id, I.dots, 'Section, Shorts or remove'));
      if (!list.length) html += '<p class="pnote">' + (st2 && !st2.ok ? 'Nothing loaded. Tap ↻ to try again.' : 'Loading…') + '</p>';
      else html += pageListHTML(list, 'p', function (e) { return { fresh: chanNew[e.key] }; }, s.type === 'podcast' ? 'Episodes' : 'Videos', list.concat(startedOfSource(s)));
      if (s.type === 'youtube') html += '<button type="button" class="more" data-act="chan-playlists" data-id="' + esc(s.id) + '" data-t="' + esc(s.name) + '"><span>Playlists</span><span class="mono">all of ' + esc(s.name) + '\'s ›</span></button><p class="pnote">YouTube lists only the latest 15 uploads here. For older ones, use Search.</p>';
      var also = s.type === 'youtube' && lib.sources(s.section).filter(function (t) { var sh = shadowOf(t); return sh && sh.id === s.id; })[0];
      if (also) html += '<button type="button" class="more quiet" data-act="open-channel" data-id="' + esc(also.id) + '"><span>Also here as a podcast</span><span class="mono">episodes ›</span></button>';
    } else if (v.name === 'pasted') {
      var vids = Object.keys(videos).map(function (id) { return entryFromVideo(videos[id]); }).filter(function (e) { return !e.section && !twinOf(videos[e.key]); })
        .sort(function (a, b) { return (isDoneE(a) - isDoneE(b)) || (b.updated || 0) - (a.updated || 0); });
      html += topHTML('c0', 'Pasted', vids.length + (vids.length === 1 ? ' video' : ' videos') + ' from channels you don\'t follow', ib('paste-url', null, I.plus, 'Play a YouTube link'));
      if (!vids.length) html += '<p class="pnote">Nothing pasted yet. Tap + to play a YouTube link.</p>';
      vids.forEach(function (e) { html += '<div class="irow">' + itemHTML(e, 'p') + ib('remove-video', e.key, I.x, 'Remove ' + e.title) + '</div>'; });
    } else if (v.name === 'ythist') {
      html += histPageHTML();
    } else if (v.name === 'courses') {
      html += coursesPage(v);
    } else if (v.name === 'mypls') {
      var mine = (mypls && mypls.list) || [];
      html += topHTML('c2', 'Playlists', '<b>Your YouTube playlists</b>' + (mine.length ? ' · ' + mine.length : ''), '');
      if (myplsMsg) html += '<button type="button" class="more quiet" data-act="' + (ytOut && Native.yt ? 'yt-resign' : 'mypls-retry') + '"><span>' + esc(myplsMsg) + '</span><span class="mono">↻</span></button>';
      else if (!mine.length) html += myplsBusy ? '<p class="pnote">Reading your playlists…</p>' : '<button type="button" class="more quiet" data-act="mypls-retry"><span>Read your playlists</span><span class="mono">↻</span></button>';
      html += mine.map(function (p) {
        var c = cs && cs.get(p.id);
        return '<button type="button" class="chrow plrow" data-act="open-plist" data-id="' + esc(p.id) + '" data-t="' + esc(p.title) + '"><span class="av mono">' + (p.count || '·') + '</span><span class="tx"><b>' + esc(p.title) + '</b><small>' + (p.count ? p.count + ' videos' : 'Playlist') + (c ? ' · in Courses' : '') + '</small></span><span class="chev">' + I.chev + '</span></button>';
      }).join('');
      if (mine.length && mypls.more) html += '<p class="pnote">YouTube sent the first ' + mine.length + ' playlists.</p>';
      if (mine.length) html += '<button type="button" class="more quiet" data-act="mypls-retry"><span>Updated ' + esc(Core.ago(mypls.at)) + '</span><span class="mono">' + (myplsBusy ? 'Checking…' : '↻ Refresh') + '</span></button>';
    } else if (v.name === 'search') {
      html += topHTML('c2', 'Search', '', '', '<form class="sform" id="sform"><input id="sq" type="search" enterkeyhint="search" autocomplete="off" placeholder="hyperkalemia, or paste a link" value="' + esc(v.q || '') + '" aria-label="Search YouTube, or paste a link"><button type="submit">Go</button></form>');
      html += subsHTML();
      if (v.msg) html += '<p class="pnote' + (v.err ? ' err' : '') + '">' + esc(v.msg) + '</p>';
      (v.results || []).forEach(function (r) {
        if (r.kind === 'channel') {
          var have2 = !!lib.source(r.id);
          html += '<div class="item"><span class="th sq">' + (r.thumb ? '<img src="' + esc(r.thumb) + '" alt="" loading="lazy" onerror="this.remove()">' : '') + '</span><span class="tx"><span class="ch"><span>Channel</span></span><span class="t">' + esc(r.title) + '</span>' +
            (have2 ? '<span class="meta">Already on your shelf</span>' : '<button type="button" class="btn addch" data-act="add-channel" data-in="' + esc(r.id) + '">+ Add channel</button>') + '</span></div>';
        } else {
          var e = { type: 'video', key: r.id, title: r.title, src: r.channelId, srcName: r.channel, published: r.published || 0, dur: r.dur || 0, thumb: r.thumb, section: lib.source(r.channelId) ? lib.source(r.channelId).section : null };
          html += itemHTML(e, 'p');
        }
      });
    } else if (v.name === 'subch') {
      var sl = v.list || [], onShelf = !!lib.source(v.id), pl = v.tab === 'playlists';
      html += topHTML('c2', v.title, '<b>YouTube</b>' + (pl ? (v.pls ? ' · ' + v.pls.length + ' playlists' : '') : sl.length ? ' · latest ' + sl.length : ''), '',
        '<div class="picks subtabs" role="group" aria-label="Show">' + ['videos', 'playlists'].map(function (t) { return '<button type="button" data-act="subch-tab" data-id="' + t + '" aria-pressed="' + ((t === 'playlists') === pl) + '">' + (t === 'videos' ? 'Videos' : 'Playlists') + '</button>'; }).join('') + '</div>' +
        (onShelf ? '' : '<button type="button" class="btn addch" data-act="add-channel" data-in="' + esc(v.id) + '">+ Add to your shelf</button>'));
      if (!pl) {
        if (v.msg) html += '<p class="pnote' + (v.err ? ' err' : '') + '">' + esc(v.msg) + '</p>';
        if (sl.length) html += listHTML(sl.map(function (x) { return { type: 'video', key: x.id, title: x.title, src: v.id, srcName: v.title, published: x.published, dur: x.dur, thumb: x.thumb }; }), 'p', null, 'Videos');
      } else {
        if (v.plMsg) html += '<p class="pnote' + (v.plErr ? ' err' : '') + '">' + esc(v.plMsg) + '</p>';
        var plRow = function (p) {
          var c = cs && cs.get(p.id);
          return '<button type="button" class="chrow plrow" data-act="open-plist" data-id="' + esc(p.id) + '" data-t="' + esc(p.title) + '"><span class="av mono">' + (p.count || '·') + '</span><span class="tx"><b>' + esc(p.title) + '</b><small>' + (p.count ? p.count + ' videos' : 'Playlist') + (c ? ' · in Courses' : '') + '</small></span><span class="chev">' + I.chev + '</span></button>';
        };
        var pls = v.pls || [];
        html += pls.slice(0, 10).map(plRow).join('') + fold('More playlists', pls.slice(10).map(plRow).join(''), Math.max(0, pls.length - 10));
      }
    } else if (v.name === 'plist') {
      var pv = v.list || [], have3 = cs && cs.get(v.id);
      html += topHTML('c2', v.title, '<b>Playlist</b>' + (pv.length ? ' · ' + pv.length + ' videos' : '') + (v.chTitle ? ' · ' + esc(v.chTitle) : ''), '',
        (cs && !v.priv ? (have3 ? '<button type="button" class="btn addch" data-act="pl-open-course" data-id="' + esc(have3.section || 'med') + '">In Courses ›</button>' : '<button type="button" class="btn addch" data-act="pl-course" data-id="' + esc(v.id) + '">+ Track as a course</button>') : '') +
        (v.mine ? (v.adding ? '<form class="sform" id="pladdForm"><input id="pl-q" type="search" enterkeyhint="search" autocomplete="off" placeholder="Search, or paste a link" value="' + esc(v.addQ || '') + '" aria-label="Find a video to add"><button type="submit">Go</button></form>' : '<button type="button" class="btn addch" data-act="pl-add-open">+ Add a video</button>') : ''));
      if (v.mine && v.adding) html += plAddHTML(v);
      if (v.msg) html += '<p class="pnote' + (v.err ? ' err' : '') + '">' + esc(v.msg) + '</p>';
      if (pv.length) html += listHTML(pv.map(function (x) { return { type: 'video', key: x.id, title: x.title, src: v.chId || '', srcName: v.chTitle || v.title, dur: x.dur || 0, thumb: 'https://i.ytimg.com/vi/' + x.id + '/mqdefault.jpg', list: v.id }; }), 'p', null, 'Videos', true);
    } else if (v.name === 'marks') {
      html += marksPage();
    }
    pg.className = 'page';
    pg.innerHTML = html;
    fitAll(pg);
    if (v.name === 'plist' && $('#pladdForm')) {
      $('#pladdForm').addEventListener('submit', function (ev) { ev.preventDefault(); plAddSearch(v, $('#pl-q').value.trim()); });
      if (!v.addFocused) { v.addFocused = true; setTimeout(function () { var q = $('#pl-q'); if (q) q.focus(); }, 50); }
    }
    if (v.name === 'search') {
      var f = $('#sform');
      f.addEventListener('submit', function (ev) { ev.preventDefault(); var q = $('#sq').value.trim(); if (isLinkish(q)) { prefs.lastQ = ''; handleText(q); } else runSearch(q); });
      if (!v.results && !v.msg && !v.focused && !Native.device) { v.focused = true; setTimeout(function () { var q = $('#sq'); if (q) q.focus(); }, 50); }
    }
  }
  // A pasted link in Search plays (or adds) instead of searching
  function isLinkish(q) {
    if (!q) return false;
    if (/#shelf=|#sync=/.test(q) || Courses.playlistId(q)) return true;
    // "hypokalemia" is 11 letters like a video id: only a real link counts
    if (/youtu\.?be|youtube\.com|^https?:\/\//i.test(q) && Core.findLinks(q).length) return true;
    var c = Feeds.parseChannelInput(q);
    return !!c && (c.kind === 'id' || c.kind === 'handle' || c.kind === 'page' || (c.kind === 'feed' && /^https?:\/\//i.test(q)));
  }
  function alreadyHave(input) { return lib.have(input); }
  function openSection(id) { push({ name: 'section', id: id }); }
  function openChannel(id) {
    var s = lib.source(id); chanNew = {};
    if (s) lib.items(id).forEach(function (it) { var e = entryFromItem(s, it); if (isNew(e)) chanNew[e.key] = 1; });
    confirmRemove = null;
    push({ name: 'channel', id: id });
    lib.markSeen(id);
    if (feedsOn) lib.refresh(id).then(function () { lib.saveCache(); renderAll(); });
  }

  // ---------- Search ----------
  var searchSeq = 0;
  function runSearch(q) {
    var v = stack[stack.length - 1]; if (!v || v.name !== 'search') return;
    v.q = q; v.msg = 'Searching…'; v.err = false; v.results = null; renderPage();
    var my = ++searchSeq;
    Search.run({ fetchJSON: fetchJSON, fetchText: fetchText }, q, prefs.apiKey).then(function (r) {
      if (my !== searchSeq) return;
      v.results = r; v.msg = r.length ? '' : 'No results for "' + q + '".'; renderPage();
    }, function (e) {
      if (my !== searchSeq) return;
      var m = e && e.message || 'Search failed.';
      if (!Native.net && !prefs.apiKey && /Shelf app/.test(m)) m = 'Search without a key works in the Shelf app on your iPhone and with the Shelf extension in Chrome. Here, add a Google key (self-check, Search key), or search on YouTube and paste the link.';
      v.msg = m; v.err = true; renderPage();
    });
  }

  // ---------- Subscriptions (Search page) ----------
  // The channels the YouTube account follows, read with Shelf's YouTube sign-in. A fold under the search box:
  // tap a channel for its latest videos, no home feed, no Shorts, no recommendations
  var SUBS_KEY = 'shelf.subs', SUBS_URL = 'https://www.youtube.com/feed/channels', subs = load(SUBS_KEY, null), subsBusy = false, subsErr = '';
  function loadSubs(force) {
    if (!Native.yt || subsBusy || (!force && subs && Date.now() - subs.at < 6 * 3600e3)) return;
    subsBusy = true; subsErr = '';
    readYT(SUBS_URL).then(function (r) {
      subsBusy = false;
      if (!r || !r.signedIn) subsErr = Native.ext ? 'Sign in to YouTube in Chrome to see your subscriptions here.' : 'Sign in to YouTube in the self-check to see your subscriptions here.';
      else if (!pageOk(r) && ytOut) subsErr = 'YouTube signed Shelf out. Tap here to sign in again.';
      else {
        var list = Courses.subChannels(r.data || '');
        if (list && list.length) { subs = { at: Date.now(), list: list }; store(SUBS_KEY, subs); }
        else subsErr = r.status !== 200 ? 'YouTube said ' + r.status + '. Tap to try again.' : "Shelf couldn't read your subscriptions page. Self-check › More › Copy YouTube report, and send it to Claude.";
      }
      renderSubs();
    }, function (e) { subsBusy = false; subsErr = "Couldn't reach YouTube: " + (e && e.message || e); renderSubs(); });
    renderSubs();
  }
  function renderSubs() { var v = stack[stack.length - 1]; if (v && v.name === 'search') keepTyping(renderPage); }
  function subsHTML() {
    if (!Native.yt) return '';
    var list = (subs && subs.list) || [], k = foldKey('Subscriptions');
    if (!(k in foldOpen)) foldOpen[k] = false;
    var h = '<details class="fold subs" data-k="' + esc(k) + '"' + (foldOpen[k] ? ' open' : '') + '><summary><span class="sh">Subscriptions</span><span class="mono">' + (list.length || (subsBusy ? '…' : '')) + '</span>' + I.down + '</summary>';
    if (subsErr) h += '<button type="button" class="more quiet" data-act="' + (ytOut ? 'yt-resign' : 'subs-retry') + '"><span>' + esc(subsErr) + '</span><span class="mono">↻</span></button>';
    else if (!list.length) h += '<p class="pnote">Reading your subscriptions…</p>';
    if (list.length) {
      h += '<div class="subgrid">' + list.map(function (c) {
        var mine = !!lib.source(c.id);
        return '<button type="button" class="sub" data-act="sub-open" data-id="' + esc(c.id) + '" data-t="' + esc(c.title) + '"><span class="av">' + esc(c.title.charAt(0)) + (c.thumb ? '<img src="' + esc(c.thumb) + '" alt="" loading="lazy" onerror="this.remove()">' : '') + (mine ? '<i aria-label="On your shelf"></i>' : '') + '</span><span class="nm">' + esc(c.title) + '</span></button>';
      }).join('') + '</div>';
      h += '<button type="button" class="more quiet" data-act="subs-retry"><span>Updated ' + esc(Core.ago(subs.at)) + '</span><span class="mono">' + (subsBusy ? 'Checking…' : '↻ Refresh') + '</span></button>';
    }
    return h + '</details>';
  }
  function openSub(id, title, tab) {
    if (lib.source(id) && !tab) return openChannel(id);
    var v = { name: 'subch', id: id, title: title, list: null, msg: 'Loading the latest videos…', tab: tab || 'videos' };
    push(v);
    if (tab === 'playlists') { loadPls(v); renderPage(); }
    fetchText('https://www.youtube.com/channel/' + id + '/videos', { Cookie: 'SOCS=CAI; CONSENT=YES+1' }).then(function (html) {
      var l = Courses.channelVideos(html, Date.now());
      v.list = l || []; v.msg = l && l.length ? '' : "Couldn't read this channel's videos. Try again in a minute."; v.err = !!v.msg;
      if (stack[stack.length - 1] === v) renderPage();
    }, function (e) { v.msg = (e && e.message) || "Couldn't load it."; v.err = true; if (stack[stack.length - 1] === v) renderPage(); });
  }

  // ---------- Playlists tab: the playlists on Mo's YouTube account (read with Shelf's YouTube sign-in) ----------
  var MYPLS_KEY = 'shelf.mypls', MYPLS_URL = 'https://www.youtube.com/feed/playlists', mypls = load(MYPLS_KEY, null), myplsBusy = false, myplsMsg = '';
  function loadMyPls(force) {
    if (!Native.yt) { myplsMsg = 'Your playlists show here in the Shelf app on your iPhone.'; return; }
    if (myplsBusy || (!force && mypls && Date.now() - mypls.at < 6 * 3600e3)) return;
    myplsBusy = true; myplsMsg = '';
    readYT(MYPLS_URL).then(function (r) {
      myplsBusy = false;
      if (!r || !r.signedIn) myplsMsg = Native.ext ? 'Sign in to YouTube in Chrome to see your playlists here.' : 'Sign in to YouTube in the self-check to see your playlists here.';
      else if (!r.ok && ytOut) myplsMsg = 'YouTube signed Shelf out. Tap here to sign in again.';
      else {
        var got = Courses.readPlaylists(Courses.initialData(r.data || '') || {}), l = got.items;
        if (l.length) { mypls = { at: Date.now(), list: l, more: !!got.token }; store(MYPLS_KEY, mypls); }
        else myplsMsg = r.status === 200 ? 'No playlists found on your YouTube account. Tap to try again.' : 'YouTube said ' + r.status + '. Tap to try again.';
      }
      renderMyPls();
    }, function (e) { myplsBusy = false; myplsMsg = "Couldn't reach YouTube: " + (e && e.message || e); renderMyPls(); });
    renderMyPls();
  }
  function renderMyPls() { var v = stack[stack.length - 1]; if (v && v.name === 'mypls') renderPage(); }
  // A private or unlisted playlist of Mo's only opens signed in
  function signedInList(pid) {
    if (!Native.yt) return Promise.reject(new Error('gone'));
    return Native.youtubeGet('https://www.youtube.com/playlist?list=' + pid).then(function (r) {
      var d = r && r.signedIn && r.status === 200 && Courses.initialData(r.data || '');
      var items = d ? Courses.readVideos(d).items : [];
      if (!items.length) throw new Error('gone');
      return { items: items, partial: items.length >= 100 ? -1 : 0, signed: true };
    });
  }

  // Adding to one of Mo's playlists: find the video in Shelf (search, a link, or one played lately), then YouTube's own
  // Save button does the adding (Shelf never sends changes to the account). Back in Shelf, the playlist reloads.
  function plAddHTML(v) {
    var have = {}; (v.list || []).forEach(function (x) { have[x.id] = 1; });
    var rows = v.addRes, head = 'Results';
    if (!rows) {
      head = 'Played lately in Shelf';
      rows = Object.keys(videos).map(function (k) { return videos[k]; }).filter(function (x) { return !have[x.id] && !x.audio; })
        .sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); }).slice(0, 4).map(function (x) { return { kind: 'video', id: x.id, title: x.title, channel: x.author }; });
    }
    rows = rows.filter(function (r) { return r.kind === 'video'; }).slice(0, 8);
    var h = v.addMsg ? '<p class="pnote' + (v.addErr ? ' err' : '') + '">' + esc(v.addMsg) + '</p>' : '';
    if (rows.length) h += '<p class="pnote">' + head + ' · tap one, then YouTube\'s <b>Save</b> and tick ' + esc(v.title) + '</p>';
    h += rows.map(function (r) {
      var inIt = have[r.id];
      return '<a class="chrow plrow" data-act="pl-save" data-id="' + esc(r.id) + '" href="' + esc(saveHref(r.id)) + '" target="_blank" rel="noopener"><span class="av mono">' + (inIt ? '✓' : '+') + '</span><span class="tx"><b>' + esc(r.title || 'This video') + '</b><small>' + (inIt ? 'Already in it' : (r.channel ? esc(r.channel) + ' · ' : '') + (Native.pageSheet ? 'Save ›' : 'Save in YouTube ↗')) + '</small></span></a>';
    }).join('');
    return h + '<button type="button" class="more quiet" data-act="pl-add-close"><span>Done adding</span><span class="mono">×</span></button>';
  }
  // The YouTube app (the bounce automation lets it through when auto-lock's Shortcut is set up), or the web page in a browser
  function saveHref(id) { return ytApp('https://www.youtube.com/watch?v=' + id, false); }
  function plSaved(v) { v.saving = 0; v.addRes = null; v.addQ = ''; if (mypls) mypls.at = 0; loadPlist(v); }
  var plAddSeq = 0;
  function plAddSearch(v, q) {
    v.addQ = q; v.addErr = false;
    if (!q) { v.addRes = null; v.addMsg = ''; renderPage(); return; }
    var ln = /youtu\.?be|youtube\.com|^https?:\/\//i.test(q) ? Core.parseLink(q) : null;
    if (ln) { var w = videos[ln.id]; v.addRes = [{ kind: 'video', id: ln.id, title: w && w.title || '', channel: w && w.author || '' }]; v.addMsg = ''; renderPage(); return; }
    v.addRes = []; v.addMsg = 'Searching…'; renderPage();
    var my = ++plAddSeq;
    Search.run({ fetchJSON: fetchJSON, fetchText: fetchText }, q, prefs.apiKey).then(function (r) {
      if (my !== plAddSeq) return;
      v.addRes = r; v.addMsg = r.some(function (x) { return x.kind === 'video'; }) ? '' : 'No videos for "' + q + '".';
      if (stack[stack.length - 1] === v) renderPage();
    }, function (e) { if (my !== plAddSeq) return; v.addMsg = (e && e.message) || 'Search failed.'; v.addErr = true; if (stack[stack.length - 1] === v) renderPage(); });
  }

  // A channel's playlists (its Playlists page), and one playlist's videos, without adding anything
  function loadPls(v) {
    if (v.pls || v.plBusy) return;
    if (!cs || !feedsOn) { v.plMsg = 'Playlists load in the Shelf app on your iPhone.'; return; }
    v.plBusy = true; v.plMsg = 'Loading playlists…'; v.plErr = false;
    cs.channelPlaylists('channel/' + v.id).then(function (l) {
      v.plBusy = false; v.pls = l || []; v.plMsg = v.pls.length ? '' : v.title + ' has no public playlists.';
      if (stack[stack.length - 1] === v) renderPage();
    }, function (e) { v.plBusy = false; v.plMsg = (e && e.message) || "Couldn't load the playlists."; v.plErr = true; if (stack[stack.length - 1] === v) renderPage(); });
  }
  function openPlist(pid, title) {
    var from = stack[stack.length - 1] || {};
    var v = { name: 'plist', id: pid, title: title, chId: from.id || '', chTitle: from.title || '', list: null, msg: 'Loading the videos…', mine: from.name === 'mypls' };
    push(v);
    if (!cs || !feedsOn) { v.msg = 'Playlists load in the Shelf app on your iPhone.'; renderPage(); return; }
    loadPlist(v);
  }
  function loadPlist(v) {
    var pid = v.id;
    cs.peek(pid).then(function (r) { return r.items && r.items.length ? r : signedInList(pid).catch(function () { return r; }); },
      function (e) { return signedInList(pid).catch(function () { throw e; }); }).then(function (r) {
      if (r.signed) v.priv = true;
      var seen = {}; v.list = (r.items || []).filter(function (x) { if (seen[x.id]) return false; seen[x.id] = 1; return true; });
      rememberPl(v);
      v.msg = v.list.length ? (r.partial ? 'YouTube sent only the first ' + v.list.length + ' videos.' : v.priv ? 'A private playlist: it plays here, but Courses can only track public ones.' : '') : 'This playlist has no videos Shelf can play.'; v.err = !v.list.length;
      if (stack[stack.length - 1] === v) renderPage();
    }, function (e) { v.msg = (e && e.message) || "Couldn't load the playlist."; v.err = true; if (stack[stack.length - 1] === v) renderPage(); });
  }

  // ---------- Feeds ----------
  function refreshAll(force) {
    if (!feedsOn || refreshing) return Promise.resolve();
    refreshing = true; renderSoon();
    var first = lib.seed();
    return first.then(function () { return Promise.all([lib.refreshAll(force, function () { renderSoon(); }), syncCourses(force)]); })
      .then(function () { refreshing = false; lib.saveCache(); lastRefresh = Date.now(); renderAll(); updateDot(); autoSummaries(); }, function () { refreshing = false; renderAll(); });
  }
  var lastRefresh = 0;

  // ---------- Video player ----------
  var player = null, playerReady = false, ytLoaded = false, ytFailed = false, current = null, pending = null, tick = null, lastErr = '';
  var capsOff = null, wantRate = 1, loadAt = 0, nextTimer = null, scrubbing = null, startOnce = null, keepSpot = null;
  // unsettledAt: the last time the player said anything but playing or paused (unstarted, buffering, cued, ended)
  var unsettledAt = 0;
  var armed = false, sawPlaying = false, loadStart = 0, startTimer = null, lastCaptureAt = 0, vTimer = null, vTimerMsg = '', wake = null, uiTick = null;
  window.onYouTubeIframeAPIReady = function () {
    ytLoaded = true; updateDot();
    var vars = { rel: 0, playsinline: 1, modestbranding: 1, autoplay: 1, cc_load_policy: 0 };
    if (/^https?:$/.test(location.protocol)) vars.origin = location.origin;
    player = new YT.Player('player', {
      width: '100%', height: '100%', playerVars: vars,
      events: {
        onReady: function () { playerReady = true; if (pending) { var p = pending; pending = null; loadVideo(p); } },
        onStateChange: onState,
        onPlaybackRateChange: function (e) {
          // A speed picked in YouTube's own menu sticks to the channel too, 1× included. Ignored: changes in the first
          // 2.5 s after a load (YouTube's own reset), during an ad (its length isn't the video's), and a drop to 1× or
          // below within 3 s of the player loading, buffering, cueing or ending (YouTube resets to 1× then, Mo doesn't)
          if (!current || !sawPlaying || Date.now() - loadAt < 2500 || e.data === wantRate) return;
          if (!(e.data > 1) && Date.now() - unsettledAt <= 3000) return;
          var vv = videos[current], pd = 0; try { pd = player.getDuration(); } catch (er) {}
          if (vv && vv.dur && pd && Math.abs(pd - vv.dur) > 2) return;
          setRateFor(current, e.data);
        },
        onError: onError
      }
    });
  };
  function loadYT() {
    var s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = function () { ytFailed = true; updateDot(); };
    document.head.appendChild(s);
    setTimeout(function () { if (!ytLoaded) { ytFailed = true; updateDot(); } }, 12000);
  }
  // Opened from a playlist (or a course, which is a playlist): YouTube opens it inside that playlist, so it carries on to the next one
  function listOf(v) { var w = videos[v.id], c = courseOf(v.id); return (w && w.list) || (c && c.course.id) || ''; }
  function ytLink(v) { var l = listOf(v); return 'https://www.youtube.com/watch?v=' + v.id + (l ? '&list=' + encodeURIComponent(l) : '') + (v.t > 5 && !v.done ? '&t=' + Math.floor(v.t) + 's' : ''); }
  function ensureVideo(o) {
    var now = Date.now(), v = videos[o.id];
    if (!v) v = videos[o.id] = { id: o.id, t: o.t || 0, dur: o.dur || 0, title: o.title || '', author: o.author || '', added: now, updated: now, done: false };
    if (o.title && !v.title) v.title = o.title;
    if (o.list) v.list = o.list;
    if (o.author && !v.author) v.author = o.author;
    if (o.channelId && !v.channelId) v.channelId = o.channelId;
    if (o.section && !v.section) v.section = o.section;
    if (o.t) { v.t = o.t; v.done = false; }
    return v;
  }
  // The players are modal: while one is open the page behind it is inert (no focus, no taps, hidden from VoiceOver),
  // and closing hands focus back to whatever opened it
  var sheetOpener = {};
  function behindSheets(on) { ['#home', '#page', '#mini', 'nav.tabs', '#vsheet', '#nsheet'].forEach(function (q) { var e = $(q); if (e && !e.classList.contains('open')) e.inert = on; }); }
  function openSheet(id) {
    var el = $(id), a = document.activeElement;
    if (!el.classList.contains('open')) sheetOpener[id] = a && a !== document.body && !el.contains(a) ? a : null;
    el.classList.add('open'); el.setAttribute('aria-hidden', 'false'); el.inert = false; el.style.transform = '';
    behindSheets(true); document.body.classList.add('sheet-on'); statusBar();
    var b = el.querySelector('[data-act^="close"]'); if (b) setTimeout(function () { try { b.focus({ preventScroll: true }); } catch (e) {} }, 300);
  }
  function closeSheet(id) {
    var el = $(id), wasOpen = el.classList.contains('open');
    el.classList.remove('open'); el.setAttribute('aria-hidden', 'true');
    var still = document.querySelector('.sheet.open');
    behindSheets(false); if (still) behindSheets(true);
    document.body.classList.toggle('sheet-on', !!still); statusBar();
    el.inert = !!still; el.style.transform = '';
    if (!wasOpen) return;
    var o = sheetOpener[id]; sheetOpener[id] = null;
    if (el.contains(document.activeElement) || document.activeElement === document.body) {
      try { if (o && o.isConnected && !o.closest('[hidden],[inert]') && o.getClientRects().length) o.focus({ preventScroll: true }); else if (document.activeElement && el.contains(document.activeElement)) document.activeElement.blur(); } catch (e) {}
    }
  }
  function openVideo(o) {
    if (engine && engine.state().playing) engine.pause();
    var v = ensureVideo(o);
    if (current && current !== v.id) capture(true);
    lastErr = ''; $('#perr').hidden = true;
    v.updated = Date.now(); saveVideos();
    $('#vTitle').textContent = v.title || 'YouTube video';
    $('#vCh').textContent = courseTag(v.id) || v.author || '';
    $('#vNext').hidden = true; clearTimeout(nextTimer); renderPlayerCourse(v.id); renderNextBtn(v.id);
    renderListen(v);
    $('#ytLink').href = webOut(ytLink(v)); syncYtOpen();
    wantRate = rateFor(v); renderRateUI(v); renderMarkBtn(Core.resumeAt(v));
    openSheet('#vsheet');
    clearInterval(uiTick); uiTick = setInterval(videoTick, 1000);
    vTmOpen = false; renderTimerUI('v');
    aiSumOpen = false; current = v.id; renderAiUI();
    if (ytFailed && !playerReady) {
      current = null;
      showError("Can't reach YouTube. Check your internet, or turn off any content blocker, then reopen Shelf.", v);
      return;
    }
    current = v.id; armed = false; sawPlaying = false; startOnce = o.start > 0 ? { id: v.id, t: o.start } : null; keepSpot = startOnce && v.t > o.start ? { id: v.id, t: v.t } : null;
    if (!playerReady) { pending = v.id; return; }
    loadVideo(v.id);
  }
  function loadVideo(id) {
    var v = videos[id]; if (!v) return;
    var start = startOnce && startOnce.id === id ? startOnce.t : Core.resumeAt(v); startOnce = null;
    if (v.done) { v.done = false; v.t = 0; saveVideos(); }
    loadStart = start;
    loadAt = Date.now();
    player.loadVideoById({ videoId: id, startSeconds: start });
    if (wantRate !== 1) { try { player.setPlaybackRate(wantRate); } catch (e) {} }
    clearTimeout(startTimer);
    startTimer = setTimeout(function () { if (current === id && !sawPlaying) $('#vCh').textContent = 'Tap the video to start.'; }, 3500);
  }
  function capture(final) {
    if (!player || !current || !playerReady || !videos[current]) return;
    var v = videos[current], t, d;
    try {
      var vd = player.getVideoData && player.getVideoData();
      if (vd && vd.video_id && vd.video_id !== current) return;
      t = player.getCurrentTime(); d = player.getDuration();
      if (vd) { if (vd.title && !v.title) { v.title = vd.title; $('#vTitle').textContent = v.title; } if (vd.author && !v.author) { v.author = vd.author; if (current === v.id) renderListen(v); } }
    } catch (e) { return; }
    if (typeof t !== 'number' || isNaN(t)) return;
    if (!armed) {
      if (!sawPlaying || t < loadStart - 3 || t > loadStart + 60) return;
      armed = true;
    }
    if (v.dur > 0 && d > 0 && d < v.dur * 0.9) return; // an ad or another video reporting
    if (d > 0) v.dur = d;
    if (t < 1 && v.t > 5) return; // the 0 reported while loading
    // Playing from a Mark: the saved spot further on stays until you watch past it
    if (keepSpot && keepSpot.id === current) { if (t < keepSpot.t && !v.done) return; keepSpot = null; }
    v.t = t; v.updated = Date.now(); lastCaptureAt = Date.now();
    saveVideos();
  }
  function onState(e) {
    var S = YT.PlayerState;
    watchNowSoon();
    var playing = e.data === S.PLAYING;
    if (!playing && e.data !== S.PAUSED) unsettledAt = Date.now();
    $('#vPlay').innerHTML = playing ? I.pause : I.play;
    $('#vPlay').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('#vPlay').classList.toggle('on', playing);
    if (playing) {
      sawPlaying = true; clearTimeout(startTimer);
      if (seekOnPlay) { var sp = seekOnPlay; seekOnPlay = null; try { if (sp.id === current && Math.abs(player.getCurrentTime() - sp.t) > 30) player.seekTo(sp.t, true); } catch (er) {} }
      clearInterval(tick); tick = setInterval(capture, 5000);
      if (player.getPlaybackRate && player.getPlaybackRate() !== wantRate) { try { player.setPlaybackRate(wantRate); } catch (er) {} }
      capture(); keepAwake(true);
      // No captions in Shelf's player (YouTube's account setting can switch them on in embeds)
      if (capsOff !== current) { capsOff = current; try { player.unloadModule('captions'); player.unloadModule('cc'); } catch (er) {} }
      var v = videos[current], tag = v && courseTag(v.id); if (v) $('#vCh').textContent = (tag || v.author || '') + (tag || v.author ? ' · ' : '') + (wake || Native.device ? 'screen stays on' : 'saving your spot');
    } else {
      clearInterval(tick); keepAwake(false);
      if (e.data === S.ENDED && current && videos[current] && armed) {
        var w = videos[current]; w.t = w.dur || w.t; w.done = true; w.updated = Date.now();
        var endTimer = vTimer && vTimer.mode === 'end', inCourse = courseOf(w.id);
        if (endTimer) vTimer = null;
        saveVideos();
        if (inCourse) cs.tick(inCourse.course.id, w.id, true);
        // In a course: offer the next episode instead of closing (unless the sleep timer said "end")
        var inPl = !inCourse && plOf(w.id);
        if (inCourse && !endTimer) { showNextUp(inCourse); renderAll(); }
        else if (inPl && !endTimer) { showPlNext(inPl); renderAll(); }
        else { closeVideo(true); toast(inCourse ? 'Finished and ticked. Sleep well.' : 'Finished. It stays in its channel, marked as watched.'); }
      } else if (e.data === S.PAUSED) capture(true);
    }
  }
  function onError(e) {
    if (!current) return;
    var v = videos[current];
    var msg = {
      2: "That link doesn't point to a real video. Check you copied the whole address.",
      5: "This video couldn't play here. Try opening it on YouTube.",
      100: 'This video was removed or made private by its owner.',
      101: "This video's owner only lets it play on YouTube itself.",
      150: "This video's owner only lets it play on YouTube itself.",
      153: 'YouTube needs Shelf opened from its web address. Close and reopen Shelf.'
    }[e.data] || 'YouTube had a problem playing this video (code ' + e.data + ').';
    clearTimeout(startTimer);
    showError(msg, e.data !== 153 ? v : null);
  }
  function showError(msg, v) {
    lastErr = msg;
    var html = '<span>' + esc(msg) + '</span>';
    if (v) html += '<a href="' + esc(webOut(ytLink(v))) + '" target="_blank" rel="noopener">Open on YouTube' + (v.t > 5 && !v.done ? ' at ' + Core.fmt(v.t) : '') + '</a>';
    var box = $('#perr'); box.innerHTML = html; box.hidden = false;
    updateDot();
  }
  function closeVideo(silent) {
    capture(true);
    // Closed in the last few seconds (end screen): it counts as watched, and ticks its course
    var cv = current && videos[current];
    if (cv && !cv.done && Core.isDone(cv.t, cv.dur)) { var cw = courseOf(cv.id); if (cw) { cv.done = true; cv.t = cv.dur; saveVideos(); cs.tick(cw.course.id, cv.id, true); } }
    try { player && player.pauseVideo(); } catch (e) {}
    clearInterval(tick); clearInterval(uiTick); clearTimeout(startTimer); clearTimeout(nextTimer); keepAwake(false); sleepDim(false);
    current = null; vTimer = null; vTimerMsg = ''; lastErr = '';
    closeSheet('#vsheet');
    renderAll(); watchNowSoon(true);
    if (!silent) refreshLastYT();
  }
  // ---------- Listen: the same show as a podcast, which keeps playing with the phone locked ----------
  // Only for channels that publish their videos as a podcast too (matched by name, then episode title and date).
  var twins = {};
  function twinSource(v) {
    var s = v.channelId && lib.source(v.channelId);
    if (!s && v.author) s = lib.sources().filter(function (x) { return x.type === 'youtube' && x.name.toLowerCase() === v.author.toLowerCase(); })[0];
    return s && s.type === 'youtube' ? s : null;
  }
  // A clip of a longer show (or a different cut) isn't its twin: lengths must be close (podcasts add a few minutes of ads)
  function twinFits(v, ep) { var d = v.dur || 0; return !!ep && (!d || !ep.duration || Math.abs(d - ep.duration) <= Math.max(600, 0.25 * d)); }
  // Listen shows on every YouTube video in the app; the podcast is looked up as the video opens, so a tap is usually instant
  function twinWho(v) { var s = twinSource(v); return s ? s.id : (v.author || ''); }
  function twinLook(v) {
    var tw = twins[v.id], who = twinWho(v);
    if (tw && (tw.busy || tw.r && !tw.r.offline && (tw.r.ep || Date.now() - tw.at < 10 * 60000))) return tw; // misses are asked again after 10 minutes, failures at once
    var it = (twinSource(v) && lib.items(twinSource(v).id).filter(function (x) { return x.id === v.id; })[0]) || null;
    var title = v.title || (it && it.title);
    if (!who || !title) return null;
    tw = twins[v.id] = { busy: true, at: Date.now(), r: null, published: it ? it.published : 0 };
    lib.twinLookup(who, { title: title, published: tw.published }).then(function (r) { tw.r = r; }, function () { tw.r = { offline: true }; })
      .then(function () { var w = tw.waiting; tw.busy = false; tw.waiting = false; tw.at = Date.now(); if (current === v.id) { listenLabel(v); if (w) offerTwin(v, tw.r); } });
    return tw;
  }
  function listenLabel(v) { var tw = v && twins[v.id]; $('#vListen').querySelector('span').textContent = tw && tw.waiting ? 'Finding podcast…' : 'Listen'; }
  function renderListen(v) {
    var mine = twinOf(v), on = Native.net && (mine || !!twinWho(v));
    $('#vListen').hidden = !on; layoutTwin();
    if (on && !mine) twinLook(v);
    listenLabel(v);
  }
  // Two buttons a row; an odd last one takes the whole row
  function layoutTwin() {
    var vis = Array.prototype.filter.call($('#vTwin').children, function (b) { b.style.gridColumn = ''; return !b.hidden; });
    if (vis.length > 1 && vis.length % 2) vis[vis.length - 1].style.gridColumn = '1 / -1';
  }
  function listen() {
    var v = current && videos[current];
    if (!v) return;
    if (twinOf(v)) { listenEp(v); return; }
    var tw = twinLook(v);
    if (!tw) { toast("Shelf doesn't know this video's channel, so it can't look for its podcast.", 'warn'); return; }
    if (tw.busy) { tw.waiting = true; listenLabel(v); return; }
    // Sure of the episode: play now, inside the tap (iOS only starts audio from a tap)
    if (tw.r && tw.r.ep && twinFits(v, tw.r.ep)) { playTwin(v, tw.r.ep, true); return; }
    offerTwin(v, tw.r);
  }
  // Back to the podcast episode this video was opened from, at the video's spot (no directory lookup)
  function listenEp(v) {
    var r = arec[v.ep], t = v.t || 0;
    capture(true);
    t = v.t || t;
    closeVideo(true); // its last save mirrors the place into the episode, so the episode's own fields are set after it
    r.t = r.dur && t > r.dur - 30 ? Math.max(0, r.dur - 60) : t; r.as = 'audio'; r.done = false; r.updated = Date.now(); saveAudio();
    openAudio({ key: v.ep, url: r.url, title: r.title, srcName: r.podcast, image: r.image, dur: r.dur, src: r.source });
    var st = engine.state(); if (st.episode && st.episode.guid === v.ep && Math.abs((st.t || 0) - r.t) > 5) engine.seek(r.t);
  }
  function offerTwin(v, r) {
    if (!r || r.offline) { toast("Couldn't reach the podcast directory. Check your internet and tap Listen again.", 'warn'); return; }
    if (r.none) { toast("This channel doesn't put its videos out as a podcast. Play locked opens it in YouTube instead.", '', { label: 'Play locked', fn: function () { $('#ytLink').click(); } }, 8000); return; }
    var fit = r.ep && twinFits(v, r.ep), list = (r.ep ? [r.ep] : []).concat(r.items || []);
    twinPick = { vid: v.id, list: list };
    $('#twinH').textContent = 'Podcast version';
    var h = '<p>' + (fit ? 'This looks like the same episode:' : r.ep ? 'Closest episode (a different length, so it may be a longer cut):' : "Shelf isn't sure which episode this is. Pick it:") + '</p><div class="tw-list">';
    list.forEach(function (ep, i) {
      h += '<button type="button" class="tw-ep' + (i === 0 && r.ep ? ' best' : '') + '" data-act="twin-pick" data-i="' + i + '"><b>' + esc(ep.title) + '</b><small class="mono">' +
        esc([ep.published ? Core.ago(ep.published) : '', ep.duration ? Core.fmt(ep.duration) : ''].filter(Boolean).join(' · ')) + '</small></button>';
    });
    h += '</div><p class="cnote">' + esc(r.podcast) + ' · plays with the phone locked, with the sleep timer.</p>';
    $('#twinBody').innerHTML = h; openDlg($('#twinDlg'));
  }
  var twinPick = null;
  function pickTwin(i) {
    var v = twinPick && videos[twinPick.vid], ep = twinPick && twinPick.list[i];
    $('#twinDlg').close();
    if (v && ep) playTwin(v, ep, twinFits(v, ep));
  }
  // linked: the same show as the video, so it starts at the video's spot and moves the video's place as it plays.
  // Otherwise (a longer cut) it starts where that episode was left, and the video's place is left alone.
  function playTwin(v, ep, linked) {
    if (current === v.id) capture(true);
    var t = v.t || 0;
    try { var pt = player.getCurrentTime(); if (current === v.id && armed && pt > 0) t = pt; } catch (e) {}
    if (ep.duration && t > ep.duration - 30) t = Math.max(0, ep.duration - 60); // a shorter cut: start near its end, not past it
    var old = arec[ep.guid] || {};
    arec[ep.guid] = Object.assign({}, old, { url: ep.url, title: ep.title, podcast: ep.podcast, image: ep.image || '', dur: ep.duration || old.dur || 0, updated: Date.now() },
      linked ? { video: v.id, t: t, done: false } : { video: '' });
    saveAudio();
    if (current) closeVideo(true);
    openAudio({ key: ep.guid, url: ep.url, title: ep.title, srcName: ep.podcast, image: ep.image, dur: ep.duration, src: '' });
    setTimeout(function () {
      var tm = engine.state().timer;
      toast((linked ? 'Podcast version from ' + Core.fmt(t) + '. You can lock the phone. The two can be a minute apart, so nudge it if needed.' : 'Playing the podcast episode. Your place in the video stays as it was.') + (tm ? ' 45-minute sleep timer on.' : ''));
    }, 450);
  }
  // ---------- The other way: a podcast episode's own YouTube video ----------
  // The episode a Listen started knows its video; others are looked up once (YouTube search, matched by title, the
  // channel's name and length), remembered in the episode's record (yt), and a miss is asked again a day later.
  // Kept apart from the episode records (localStorage shelf.podyt2, { guid: { id, guess, list, at } }), so a lookup never makes
  // an episode look started. A match is kept; a list with no sure match is asked again after a week; nothing found after a day;
  // an error after an hour (quota, key) or 5 minutes. The old shelf.podyt held misses made by a search that could not read
  // joint videos, so it is dropped.
  var PODYT_KEY = 'shelf.podyt2', podYt = {}, podYtSaved = null;
  try { localStorage.removeItem('shelf.podyt'); } catch (e) {}
  function podYtStore() { if (!podYtSaved) { try { podYtSaved = JSON.parse(rawGet(PODYT_KEY) || '{}') || {}; } catch (e) { podYtSaved = {}; } } return podYtSaved; }
  // The words YouTube is asked: the show and the title, without the marks that only get in its way
  function podQuery(ep) {
    var r = arec[ep.guid] || {};
    return ((ep.podcast || r.podcast || '') + ' ' + (ep.title || '')).replace(/[\u0022\u201c\u201d\u201e\u00ab\u00bb|()\[\]{}<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140).trim();
  }
  function podYtFresh(c) {
    if (!c) return false;
    if (c.busy || c.id) return true;
    var age = Date.now() - (c.at || 0);
    if (c.err) return age < (c.wait || 300e3);
    return age < ((c.list && c.list.length) ? 7 : 1) * 864e5;
  }
  function podYtKeep(guid, c) {
    var all = podYtStore(); all[guid] = { id: c.id || '', guess: !!c.guess, list: c.list || [], at: c.at || Date.now() };
    rawSet(PODYT_KEY, JSON.stringify(all), false);
  }
  function podYtLook(ep, force) {
    var r = arec[ep.guid] || {}, c = podYt[ep.guid] || podYtStore()[ep.guid];
    if (r.video) return { id: r.video };
    if (r.yt) return { id: r.yt, guess: !!r.ytg, list: c && c.list || [] };
    if (c && c.busy) return c;
    if (!force && podYtFresh(c)) return c;
    if (!ep.title) return null;
    var podcast = ep.podcast || r.podcast || '', dur = ep.duration || r.dur || 0;
    c = podYt[ep.guid] = { busy: true, at: Date.now() };
    Search.run({ fetchJSON: fetchJSON, fetchText: fetchText }, podQuery(ep), prefs.apiKey).then(function (res) {
      var v = Feeds.videoFor({ title: ep.title, duration: dur }, res, podcast), list = Feeds.videoChoices({ title: ep.title, duration: dur }, res, podcast, res.shows), sure = list.filter(function (x) { return x.own && x.fits === true; });
      c.list = list.map(function (x) { return { id: x.id, title: x.title, channel: x.channel, dur: x.dur }; });
      if (v) c.id = v.id;
      else if (sure.length === 1) { c.id = sure[0].id; c.guess = true; }
      else c.id = '';
      c.at = Date.now();
      podYtKeep(ep.guid, c);
    }).catch(function (e) { c.err = (e && e.message) || 'Search failed.'; c.wait = /allowance|key|Data API/i.test(c.err) ? 3600e3 : 300e3; })
      .then(function () { c.busy = false; c.at = Date.now(); renderAudio(); });
    return c;
  }
  // Listening moves the video's place along with it, never to the very end (so it is never ticked by the audio;
  // a podcast cut differently could otherwise finish a video that isn't finished)
  function syncTwin(r) {
    var v = r && r.video && videos[r.video];
    if (!v || v.done || r.done || !(r.t > 0)) return;
    var t = v.dur > 0 ? Math.min(r.t, v.dur - 30) : r.t;
    if (t <= (v.t || 0) + 1) return; // forward only: an older listen replayed later never rewinds the video
    v.t = t; v.updated = Date.now(); saveVideos();
  }
  // The podcast player's Video: the episode's own YouTube video, inside Shelf, at the same spot. While the lookup still runs the
  // button says so and carries on when it lands. A video Shelf is only fairly sure of plays with a way to pick another; when
  // it can't tell, a short list is offered once and the pick is remembered; a failed search says so and can be retried.
  var podVidWait = '', vidPick = null;
  function podVideo(force) {
    var st = engine && engine.state(), ep = st && st.episode;
    if (!ep) return;
    var f = podYtLook(ep, force === true);
    if (f && f.busy) { podVidWait = ep.guid; renderAudio(); return; }
    podVidWait = '';
    var q = podQuery(ep);
    if (f && f.id) {
      startPodVideo(ep, f.id, !!f.guess);
      if (f.guess) {
        var more = (f.list || []).filter(function (x) { return x.id !== f.id; }), name = (f.list || []).filter(function (x) { return x.id === f.id; })[0], shown = videos[f.id] && videos[f.id].title;
        toast('Playing \u201c' + ((name && name.title) || shown || ep.title) + '\u201d. Not this episode?', '', more.length ? { label: 'Pick another', fn: function () { offerVideoPick(ep, f.list, q); } } : { label: 'Search', fn: function () { searchFor(q); } }, 8000);
      }
      return;
    }
    if (f && f.list && f.list.length) { offerVideoPick(ep, f.list, q); return; }
    if (f && f.err) { toast("Couldn't reach YouTube to look for this episode's video.", 'warn', { label: 'Try again', fn: function () { podVideo(true); } }, 8000); return; }
    toast('Shelf found no video of this episode on YouTube.', '', { label: 'Search', fn: function () { searchFor(q); } }, 8000);
  }
  function searchFor(q) { if (nightOpen) closeNight(); unwind(function () { push({ name: 'search', q: q }); runSearch(q); }); }
  // The pick list: the videos that could be this episode. Reuses the podcast-version sheet.
  function offerVideoPick(ep, list, q) {
    vidPick = { ep: ep, list: list || [], q: q };
    $('#twinH').textContent = 'Which video is it?';
    var h = "<p>Shelf isn't sure which video is this episode. Pick it once and Shelf remembers.</p><div class=\"tw-list\">";
    vidPick.list.forEach(function (x, i) {
      h += '<button type="button" class="tw-ep" data-act="podvid-pick" data-i="' + i + '"><b>' + esc(x.title) + '</b><small class="mono">' +
        esc([x.channel, x.dur ? Core.fmt(x.dur) : ''].filter(Boolean).join(' · ')) + '</small></button>';
    });
    h += '<button type="button" class="tw-ep quiet" data-act="podvid-search"><b>None of these</b><small class="mono">Search YouTube in Shelf</small></button></div>';
    $('#twinBody').innerHTML = h; openDlg($('#twinDlg'));
  }
  function pickPodVideo(i) {
    var vp = vidPick, x = vp && vp.list[i];
    $('#twinDlg').close();
    if (!x) return;
    unlinkPodVideo(vp.ep.guid, (arec[vp.ep.guid] || {}).yt, x.id);
    startPodVideo(vp.ep, x.id);
    var c = podYt[vp.ep.guid] = Object.assign({}, podYt[vp.ep.guid] || podYtStore()[vp.ep.guid] || {}, { id: x.id, guess: false, list: vp.list, busy: false, at: Date.now() });
    delete c.err; delete c.wait;
    podYtKeep(vp.ep.guid, c);
  }
  // A wrongly guessed video stops being this episode's: a record Shelf made for the guess goes, any other keeps its place
  function unlinkPodVideo(guid, old, keep) {
    var ov = old && old !== keep && videos[old];
    if (!ov || ov.ep !== guid) return;
    if (ov.guessed) { delete videos[old]; markGone(old, true); } else { delete ov.ep; ov.updated = Date.now(); }
    saveVideos();
  }
  function startPodVideo(ep, id, guess) {
    var st = engine.state(), t = st.episode && st.episode.guid === ep.guid ? st.t || 0 : 0;
    engine.capture(true);
    engine.pause();
    if (st.timer) engine.setTimer(null); // it runs on the clock: it would stop the podcast as soon as it played again
    var r = arec[ep.guid] = Object.assign({}, aMeta[ep.guid] || {}, arec[ep.guid] || {}, { url: ep.url, title: ep.title, podcast: ep.podcast, image: ep.image || (arec[ep.guid] || {}).image || '', updated: Date.now() });
    if (!r.dur && (st.dur || ep.duration)) r.dur = st.dur || ep.duration;
    r.t = t; r.yt = id; r.as = 'video'; if (guess) r.ytg = 1; else delete r.ytg; saveAudio();
    var had = !!videos[id], v = ensureVideo({ id: id, title: ep.title, author: ep.podcast });
    if (guess && !had) v.guessed = 1; else if (!guess) delete v.guessed;
    v.t = t; v.done = false; v.ep = ep.guid; v.updated = Date.now();
    nightOpen = false; closeSheet('#nsheet');
    openVideo({ id: id, title: ep.title, author: ep.podcast });
    renderAudio(); renderAll();
  }
  function keepAwake(on) {
    Native.keepAwake(on); // the sure way, in shells from 6 Oct 2026; the web wake lock below for older ones
    try {
      if (on && !wake && navigator.wakeLock) navigator.wakeLock.request('screen').then(function (w) { wake = w; w.addEventListener('release', function () { wake = null; }); }, function () {});
      else if (!on && wake) { wake.release(); wake = null; }
    } catch (e) {}
  }
  function videoTick() {
    if (!player || !current || !playerReady) return;
    var t = 0, d = 0, st = -1;
    try { t = player.getCurrentTime() || 0; d = player.getDuration() || 0; st = player.getPlayerState(); } catch (e) {}
    if (!scrubbing) paintScrub('v', t, d, wantRate);
    renderMarkBtn(t);
    sleepDim(!!vTimer && st === 1);
    if (vTimer && SleepTimer.tick(vTimer, Date.now(), false) === 'stop') {
      vTimer = null; capture(true); sleepDim(false);
      try { player.pauseVideo(); } catch (e) {}
      vTimerMsg = 'Paused by the sleep timer. Sleep well.';
      renderTimerUI('v');
      return;
    }
    renderTimerUI('v');
  }
  // Sleep dim (shells from 6 Oct 2026): while a video plays with its sleep timer on, the screen drops to its lowest
  // after a minute untouched. A touch brings it back; the timer ending, a pause or closing the player undims it,
  // and the shell itself gives the brightness back whenever Shelf goes to the background.
  var dimmed = false, touchedAt = Date.now();
  function sleepDim(running) {
    var want = Native.device && running && Date.now() - touchedAt > 60000;
    if (want !== dimmed) { dimmed = want; Native.dim(want); }
  }
  ['pointerdown', 'keydown'].forEach(function (t) { document.addEventListener(t, function () { touchedAt = Date.now(); if (dimmed) { dimmed = false; Native.dim(false); } }, true); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      dimmed = false;
      clearTimeout(appFallback); // the YouTube app opened
      var handing = false;
      try { var h = JSON.parse(rawGet(HAND_KEY) || 'null'); if (h && !h.armed && Date.now() - h.at < 5000) { h.armed = true; h.at = Date.now(); rawSet(HAND_KEY, JSON.stringify(h), false); handing = true; } } catch (e) {}
      var wasPlaying = false; try { wasPlaying = !!current && player.getPlayerState() === YT.PlayerState.PLAYING; } catch (e) {}
      capture(true);
      if (engine) engine.capture(true);
      // YouTube doesn't allow its videos to keep playing in the background, so pause when Shelf is hidden
      if ((Native.inApp || isPhone) && current) { try { player.pauseVideo(); } catch (e) {} }
      lockPaused = wasPlaying && !handing && (Native.inApp || isPhone) ? current : null;
    } else {
      if (Date.now() - lastRefresh > 30 * 60000) refreshAll(false);
      // Back from saving a video to one of Mo's playlists in YouTube: show the playlist as it is now
      var tv = stack[stack.length - 1]; if (tv && tv.name === 'plist' && tv.saving && Date.now() - tv.saving < 3600e3) plSaved(tv);
      applyLook();
      renderAll();
      catchUp();
      if (ytSignWait) { ytSignWait = false; recheckYT(); } else refreshLastYT();
      checkBuild();
      // Locked while playing in Shelf: say how to keep it going next time
      if (lockPaused && lockPaused === current) toast('YouTube stops videos inside other apps when the phone locks. Play locked opens it in the YouTube app, where Premium keeps playing.', '', { label: 'Play locked', fn: function () { $('#ytLink').click(); } }, 10000);
      lockPaused = null;
    }
  });
  window.addEventListener('pagehide', function () { capture(true); if (engine) engine.capture(true); });
  // The app loads Shelf's page once, when it starts, and iOS keeps it running for days, so a fix on the site
  // doesn't reach the phone until Shelf is reopened. Coming back (at most once in 10 minutes), the site's build
  // mark is compared with this page's; a newer one reloads the page while nothing is going on (Home, no video,
  // no podcast playing, no sheet open). Everything is saved as it happens, so a reload loses nothing.
  var buildAt = 0;
  function checkBuild() {
    var mine = ($('meta[name="build"]') || {}).content || '';
    if (!Native.net || !mine || Date.now() - buildAt < 10 * 60000) return;
    buildAt = Date.now();
    fetchText(new URL('build.txt?' + Date.now(), location.href).href).then(function (t) {
      if (!t.trim() || t.trim() === mine) return;
      if (current || stack.length || (engine && engine.state().playing) || $('dialog[open]')) { buildAt = 0; return; } // next time
      location.reload();
    }, function () {});
  }

  // Back from the YouTube app: the place moves at once by the time away (at this video's speed), cued so Play
  // starts right there. In the iPhone app Shelf then reads where YouTube really stopped from the account's watch
  // history (the YouTube app saves it there; Mo said yes to this on 6 Oct 2026) and corrects the place quietly.
  // Never past the end; an Undo puts it back, and the scrub bar fine-tunes it.
  // The newest video in the YouTube app's watch history, for the "Pick up from" fold (kept between launches)
  var LY_KEY = 'shelf.lastyt', lastYT = null, lastYTAt = 0, YH_KEY = 'shelf.ythist', ytHist = [], ytHistAt = 0;
  try { lastYT = JSON.parse(rawGet(LY_KEY) || 'null'); } catch (e) {}
  // The recent videos of the same history (no Shorts), for the YouTube history page; Last in YouTube is the newest of them
  try { ytHist = JSON.parse(rawGet(YH_KEY) || 'null') || []; ytHistAt = +rawGet(YH_KEY + 'at') || 0; } catch (e) {}
  if (!ytHist.length && lastYT) ytHist = [lastYT];
  // A list saved before Shorts of up to 3 minutes were told apart may still hold some
  ytHist = ytHist.filter(function (h) { return !Courses.shortLike(h); }); if (lastYT && Courses.shortLike(lastYT)) lastYT = ytHist[0] || null;
  // YouTube can stop accepting Shelf's sign-in on its side while the phone still holds the cookies: its pages then
  // come back with no data (a redirect to Google's sign-in, or a page without ytInitialData). Shells from 12 Oct
  // 2026 heal that by themselves (readYT); otherwise the card says so and offers one tap to sign in again.
  var ytOut = rawGet('shelf.ytout') === '1';
  function setYtOut(on) { if (on === ytOut) return; ytOut = on; rawSet('shelf.ytout', on ? '1' : '0', false); renderHome(); renderSubs(); renderMyPls(); var hv = stack[stack.length - 1]; if (hv && hv.name === 'ythist') renderPage(); if ($('#checkDlg').open) fillCheck(); }
  function hasData(r) { return !!r && r.status === 200 && (r.data || '').indexOf('ytInitialData') >= 0; }
  // Signed in as far as the phone knows, but YouTube answered without its data: the sign-in lapsed on YouTube's side
  function lapsed(r) { return !!r && !!r.signedIn && (r.status === 200 ? !hasData(r) : r.status >= 300 && r.status < 400); }
  function pageOk(r) { return !!(r && r.ok); }
  // A youtube.com page read as the account, with the lapse handled: a lapsed answer first has the shell renew the
  // sign-in (a hidden web view on YouTube's sign-in link: signed in to Google still, YouTube signs in again with no
  // typing), then the page is read once more. At most one renewal every 15 minutes. r.ok: the page has its data.
  var healAt = 0;
  function readYT(url) {
    // With the extension the browser's own YouTube account answers: a page that says nobody is logged in is the signed-out state
    function mark(r) {
      if (r) {
        r.ok = hasData(r);
        if (Native.ext && r.status === 200 && !r.signedIn) { r.ok = false; setYtOut(true); }
        else if (r.ok) setYtOut(false); else if (lapsed(r)) setYtOut(true);
      }
      return r;
    }
    return Native.youtubeGet(url).then(function (r) {
      if (!lapsed(r) || !Native.canRefreshYT || Date.now() - healAt < 15 * 60000) return mark(r);
      healAt = Date.now();
      return Native.youtubeRefresh().then(function (a) { return a && a.signedIn ? Native.youtubeGet(url) : r; }).then(mark, function () { return mark(r); });
    });
  }
  // The sheet with YouTube's sign-in link: signed in to Google still, it closes by itself in a moment with nothing to
  // type (the old YouTube cookies are replaced); otherwise Google asks for the password once
  var resigning = false;
  // With the extension there is no sheet: YouTube's sign-in opens in a new tab (shelf=pass lets it through), and Shelf
  // reads the history again when this tab is shown again
  var ytSignWait = false;
  function signInAgain() {
    if (Native.ext) { ytSignWait = true; window.open('https://www.youtube.com/signin?shelf=pass', '_blank'); toast('Sign in to YouTube in the new tab, then come back here.'); return; }
    if (resigning) return; resigning = true; toast('Opening YouTube sign-in…');
    Native.signInYT().then(function (a) {
      resigning = false;
      if (a && a.state === 'in') { setYtOut(false); toast('Signed in to YouTube again. Reloading…'); setTimeout(function () { location.reload(); }, 900); }
      else toast("Google didn't finish signing you in. In the self-check, tap Sign out of YouTube, then Sign in to YouTube.", 'warn');
    }, function () { resigning = false; toast("Couldn't open the sign-in page. Close and reopen Shelf.", 'warn'); });
  }
  function recheckYT() {
    readYT(HIST_URL).then(function (r) {
      if (r && r.signedIn) { if (pageOk(r)) noteHistory(r.data || ''); toast('Signed in to YouTube.'); renderHome(); renderSubs(); renderMyPls(); if ($('#checkDlg').open) fillCheck(); }
      else { toast("YouTube isn't signed in yet. Try Sign in again.", 'warn'); }
    }, function () {});
  }
  function noteHistory(page) {
    var list = Courses.historyItems(page, 30); if (!list.length) return;
    list.forEach(function (h) { var sp = Courses.historySpot(page, h.id); h.exact = !!sp && sp.t != null; });
    ytHist = list; lastYT = list[0]; lastYTAt = ytHistAt = Date.now();
    rawSet(LY_KEY, JSON.stringify(lastYT), false); rawSet(YH_KEY, JSON.stringify(ytHist), false); rawSet(YH_KEY + 'at', String(ytHistAt), false);
    renderHome();
    var hv = stack[stack.length - 1]; if (hv && hv.name === 'ythist') renderPage();
  }
  // Play a history video in Shelf from YouTube's spot (from the start when YouTube shows it watched)
  function playHist(h) { if (h) openVideo({ id: h.id, t: h.pct != null && h.pct >= 97 ? 0 : h.t || 0, title: h.title, author: h.author }); }
  function histRow(h) {
    var done = h.pct != null && h.pct >= 97, pc = h.pct != null ? h.pct : (h.dur && h.t != null ? h.t / h.dur * 100 : null);
    var meta = done ? 'watched' : h.t != null ? '<b>' + (h.exact === false ? 'about ' : 'at ') + esc(Core.fmt(h.t)) + (h.dur ? ' / ' + esc(Core.fmt(h.dur)) : '') + '</b>' : (h.dur ? '<b>' + esc(Core.fmt(h.dur)) + '</b>' : '');
    return '<button type="button" class="item' + (done ? ' watched' : '') + '" data-act="yt-play" data-id="' + esc(h.id) + '">' +
      '<span class="th"><img src="https://i.ytimg.com/vi/' + esc(h.id) + '/mqdefault.jpg" alt="" loading="lazy" decoding="async" onerror="this.remove()">' + (h.dur ? '<span class="len mono">' + esc(Core.fmt(h.dur)) + '</span>' : '') + '</span>' +
      '<span class="tx"><span class="ch"><span>' + esc(h.author || 'YouTube') + '</span></span><span class="t">' + esc(h.title || 'YouTube video') + '</span>' +
      '<span class="meta mono">' + meta + '</span>' + (pc != null && !done ? '<span class="pr"><i style="width:' + Math.max(0, Math.min(100, pc)).toFixed(1) + '%"></i></span>' : '') + '</span></button>';
  }
  function histPageHTML() {
    var h = topHTML('c0', 'YouTube history', 'Videos only, no Shorts' + (ytHistAt ? ' · updated ' + esc(Core.ago(ytHistAt)) : ''), ib('yt-hist-refresh', null, I.refresh, 'Check your YouTube history again'));
    if (Native.yt && ytOut) return h + '<p class="pnote">YouTube signed Shelf out, so its history can\'t be read. <button type="button" data-act="yt-resign">Sign in again</button></p>';
    if (!ytHist.length) return h + '<p class="pnote">' + (Native.yt ? 'Nothing here yet. Videos you watch in YouTube show up here.' : 'Your YouTube history shows in the Shelf app.') + '</p>';
    var rows = ytHist.map(histRow);
    return h + '<h2 class="subh"><span>Recent</span><span class="mono">' + ytHist.length + '</span></h2>' + rows.slice(0, 12).join('') + fold('More', rows.slice(12).join(''), rows.length - 12);
  }
  var lyAgain = null;
  function refreshLastYT(force) {
    if (!Native.yt || (!force && Date.now() - lastYTAt < 30000)) return;
    lastYTAt = Date.now();
    readYT(HIST_URL).then(function (r) { if (pageOk(r)) noteHistory(r.data || ''); }, function () {});
    // The YouTube app saves its spot a little after you leave it, so look once more shortly after
    clearTimeout(lyAgain); lyAgain = setTimeout(function () { if (document.visibilityState === 'visible') readYT(HIST_URL).then(function (r) { if (pageOk(r)) noteHistory(r.data || ''); }, function () {}); }, 8000);
  }
  var catchSeq = 0, HAND_KEY = 'shelf.handoff', HIST_URL = 'https://www.youtube.com/feed/history', seekOnPlay = null, lockPaused = null, histNote = null;
  function catchUp() {
    var h = null; try { h = JSON.parse(rawGet(HAND_KEY) || 'null'); } catch (e) {}
    if (!h) return;
    rawSet(HAND_KEY, 'null', false);
    // What moves: the video, or a podcast episode handed to its video (h.ep)
    var v = h.ep ? arec[h.ep] : videos[h.id], away = (Date.now() - h.at) / 1000, rate = h.rate || 1;
    // Only when Shelf really went to YouTube (armed as it left), not after a night away or a cancelled tap
    if (!h.armed || !v || v.done || away < 15 || away > 8 * 3600 || Math.abs((v.t || 0) - h.t) > 30) return;
    var mine = ++catchSeq, at = h.t;
    function clamp(t) { return v.dur > 0 ? Math.min(t, Math.max(h.t, v.dur - 30)) : t; } // short of the end, so it isn't counted as watched
    function put(t) {
      at = t;
      if (h.ep) {
        v.t = t; v.updated = Date.now(); syncTwin(v); saveAudio();
        var est = engine && engine.state();
        if (est && est.episode && est.episode.guid === h.ep) engine.seek(t); // it saves the place itself
        renderAudio(); renderAll();
        return;
      }
      v.t = t; v.updated = Date.now(); saveVideos();
      if (current === v.id && playerReady) {
        var st = -1; try { st = player.getPlayerState(); } catch (e) {}
        try {
          if (st === YT.PlayerState.PLAYING || st === YT.PlayerState.BUFFERING) player.seekTo(t, true);
          // Paused: cue the video at the new spot, so Play starts there instead of seeking after it starts
          else { loadStart = t; loadAt = Date.now(); armed = false; sawPlaying = false; player.cueVideoById({ videoId: v.id, startSeconds: t }); }
        } catch (e) {}
        keepSpot = null; videoTick();
      }
      seekOnPlay = { id: v.id, t: t };
      renderAll();
    }
    function say(exact, why) {
      var msg = exact ? 'Moved your place to ' + Core.fmt(at) + ', where YouTube stopped.'
        : 'Moved your place to ' + Core.fmt(at) + ' for the time you were in YouTube' + (rate !== 1 ? ' at ' + rateTxt(rate) : '') + '.' +
          (why === 'signin' ? ' Sign in to YouTube in the self-check for the exact spot.' : why === 'out' ? ' YouTube signed Shelf out: tap Last in YouTube to sign in again for the exact spot.' : '');
      toast(msg, '', { label: 'Undo', fn: function () { catchSeq++; put(h.t); toast('Back at ' + Core.fmt(h.t) + '.'); } }, 20000);
    }
    var guess = clamp(h.t + away * rate);
    if (guess - h.t >= 5) put(guess);
    // Once: the phone can lock itself after Play locked
    if (!h.ep && prefs.autoLock == null && !prefs.lockOffered) { prefs.lockOffered = true; savePrefs(); setTimeout(function () { toast('Want the phone to lock by itself after Play locked?', '', { label: 'Set up', fn: openLockDlg }, 10000); }, 21000); }
    if (!Native.yt) { if (guess - h.t >= 5) say(false); return; }
    if (guess - h.t >= 5) say(false);
    var tries = 0;
    function note(n) { histNote = Object.assign({ at: Date.now(), tries: tries }, n); }
    (function look() {
      tries++;
      readYT(HIST_URL).then(function (r) {
        if (mine !== catchSeq) return; // another Play locked, or Undo, since
        if (!r) return note({ state: 'none' });
        if (!r.signedIn) { note({ state: 'signin' }); if (guess - h.t >= 5) say(false, 'signin'); return; }
        var page = r.data || '', ok = pageOk(r);
        if (ok) noteHistory(page);
        var spot = ok ? Courses.historySpot(page, h.id) : null;
        // Until the YouTube app saves the new spot, the history still shows where Shelf handed over (or not this video yet)
        if ((!spot || (spot.t != null && Math.abs(spot.t - h.t) < 3)) && tries < 5) return setTimeout(function () { if (mine === catchSeq) look(); }, 2500);
        if (!ok && ytOut) { note({ state: 'out' }); if (guess - h.t >= 5) say(false, 'out'); return; }
        note({ state: !ok ? 'page' : !spot ? 'missing' : 'found', status: r.status, size: page.length, videos: (page.match(/"videoId":"/g) || []).length, spot: spot });
        var t = spot && spot.t != null ? spot.t : !h.ep && spot && spot.pct != null && v.dur > 0 ? Math.min(Math.max(guess, spot.pct / 100 * v.dur), (spot.pct + 1) / 100 * v.dur) : null;
        if (t == null) return;
        if (h.ep && t <= h.t + 2) return; // a podcast takes only a spot further on (an old visit to the video can still show)
        t = clamp(t);
        if (Math.abs(t - at) >= 2) put(t);
        say(true);
      }, function (e) { if (mine === catchSeq) note({ state: 'error', msg: String(e && e.message || e) }); });
    })();
  }

  // ---------- Auto-lock after Play locked (an iPhone Shortcut, made once) ----------
  var LOCK_SHORTCUT = 'Shelf Play Locked';
  function openLockDlg() { renderLockDlg(); openDlg($('#lockDlg')); }
  function renderLockDlg() {
    var on = !!prefs.autoLock, b = $('#lockToggle');
    b.textContent = on ? 'Auto-lock is on' : 'Turn on auto-lock';
    b.className = on ? 'ghost' : 'primary';
    $('#lockMsg').textContent = on ? 'Play locked now opens YouTube and locks the phone 3 seconds later. Tap again to turn it off.' : '';
  }

  // ---------- Sleep timer UI (shared by both players) ----------
  var SEGS = [15, 30, 45, 60, 'end'];
  // Press and hold a number for a 1-minute test timer (for the done test)
  var holdT = null, held = false;
  function holdStart(e) {
    var b = e.target.closest('[data-act="timer"]'); if (!b) return;
    held = false; clearTimeout(holdT);
    holdT = setTimeout(function () { held = true; setTimer(b.getAttribute('data-p'), 1); toast('Test timer: 1 minute.'); }, 600);
  }
  function holdEnd() { clearTimeout(holdT); }
  ['#vSeg', '#nSeg'].forEach(function (sel) {
    var el = document.querySelector(sel);
    el.addEventListener('pointerdown', holdStart); el.addEventListener('pointerup', holdEnd); el.addEventListener('pointerleave', holdEnd); el.addEventListener('pointercancel', holdEnd);
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  });
  function buildSeg(sel, which) {
    $(sel).innerHTML = SEGS.map(function (m) { return '<button type="button" data-act="timer" data-p="' + which + '" data-m="' + m + '" aria-pressed="false"' + (m === 'end' ? ' aria-label="Stop at the end"' : ' aria-label="' + m + ' minutes"') + '>' + (m === 'end' ? 'End' : m) + '</button>'; }).join('');
  }
  function buildRates() {
    $('#vRate').innerHTML = VRATES.map(function (r) { return '<button type="button" data-act="v-rate" data-r="' + r + '" aria-pressed="false" aria-label="Speed ' + r + '"> ' + (r === 1 || r === 2 ? r + '×' : r) + '</button>'; }).join('');
  }
  function timerFor(which) { return which === 'v' ? vTimer : engine.state().timer; }
  function setTimer(which, m) {
    var cur = timerFor(which), same = cur && (cur.mode === 'end' ? m === 'end' : cur.minutes === +m);
    var val = same ? null : m === 'end' ? 'end' : +m;
    if (which === 'v') { vTimer = val == null ? null : SleepTimer.start(val); vTimerMsg = ''; vTmOpen = true; }
    else engine.setTimer(val);
    renderTimerUI(which);
    if (which === 'a') renderAudio();
    watchNowSoon();
  }
  var vTmOpen = false;
  function renderTimerUI(which, msg) {
    var t = timerFor(which), now = Date.now();
    Array.prototype.forEach.call(document.querySelectorAll((which === 'v' ? '#vSeg' : '#nSeg') + ' button'), function (b) {
      var m = b.getAttribute('data-m');
      b.setAttribute('aria-pressed', String(!!t && (t.mode === 'end' ? m === 'end' : String(t.minutes) === m)));
    });
    if (which === 'v') {
      // The numbers stay folded until you open them, or while a timer runs
      var lab = $('#vStops'), show = !!t || vTmOpen;
      $('#vSeg').hidden = !show; $('#vTmBtn').setAttribute('aria-expanded', String(show));
      if (!t) lab.textContent = msg || vTimerMsg || 'Off';
      else lab.innerHTML = t.mode === 'end' ? 'stops when it ends' : '<b>' + SleepTimer.countdown(SleepTimer.remaining(t, now)) + '</b> · stops ' + esc(clockText(t.endsAt));
      if (t && Native.device) lab.innerHTML += ' · dims after 1 min';
      return;
    }
    var cd = $('#nCd'), off = $('#nOff');
    cd.hidden = !t; off.hidden = !!t;
    if (!t) { off.textContent = msg || 'No sleep timer · tap a number'; return; }
    cd.innerHTML = '<small>Lights out in</small>' + (t.mode === 'end' ? 'End' : SleepTimer.countdown(SleepTimer.remaining(t, now))) +
      '<span class="at">' + (t.mode === 'end' ? 'when this episode ends' : 'about ' + esc(clockText(t.endsAt)) + ' · the volume fades over the last minute') + '</span>';
  }

  // ---------- Speed (remembered per channel and per podcast) ----------
  var VRATES = [1, 1.25, 1.5, 1.75, 2];
  function chanKey(v) {
    if (v.channelId) return v.channelId;
    var a = (v.author || '').toLowerCase(), s = a && lib.sources().filter(function (x) { return x.name.toLowerCase() === a; })[0];
    return s ? s.id : a || 'yt';
  }
  function chanName(v) { var s = v.channelId && lib.source(v.channelId); return (s && s.name) || v.author || 'This channel'; }
  function rateFor(v) { var r = prefs.rates && prefs.rates['v:' + chanKey(v)]; return r > 0 ? r : prefs.rate > 0 ? prefs.rate : 1; }
  function setRateFor(id, r) {
    var v = videos[id]; if (!v) return;
    prefs.rates = prefs.rates || {}; prefs.rates['v:' + chanKey(v)] = r; savePrefs();
    wantRate = r; renderRateUI(v);
  }
  function renderRateUI(v) {
    v = v || current && videos[current];
    Array.prototype.forEach.call(document.querySelectorAll('#vRate button'), function (b) { b.setAttribute('aria-pressed', String(+b.getAttribute('data-r') === wantRate)); });
    $('#vRate').setAttribute('aria-label', !v ? 'Speed' : 'Speed for ' + chanName(v) + ', remembered for the channel');
  }
  function podKey(guid) { var r = arec[guid] || {}, m = aMeta[guid] || {}; return 'a:' + (r.source || m.source || r.podcast || 'pod'); }
  function podRate(guid) { var r = prefs.rates && prefs.rates[podKey(guid)]; return r > 0 ? r : prefs.arate > 0 ? prefs.arate : 1; }

  // ---------- Time lines (tap or drag to seek) ----------
  function paintScrub(w, t, d, rate) {
    var pc = d ? Math.min(100, Math.max(0, t / d * 100)) : 0, left = Math.max(0, d - t);
    $('#' + w + 'Line').style.width = pc.toFixed(2) + '%'; $('#' + w + 'Knob').style.left = pc.toFixed(2) + '%';
    $('#' + w + 'T').textContent = Core.fmt(t); scrubAria($('#' + w + 'Scrub'), t, d);
    $('#' + w + 'Left').textContent = d ? '−' + Core.fmt(left) + (rate && rate !== 1 ? ' · at ' + rate + '× −' + Core.fmt(left / rate) : '') : '';
  }
  function scrubDrag(el, w, durOf, rateOf, seek) {
    var at = 0;
    function frac(e) { var r = el.querySelector('.line').getBoundingClientRect(); return r.width ? Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) : 0; }
    function move(e) { if (scrubbing !== w) return; var d = durOf(); at = frac(e) * d; paintScrub(w, at, d, rateOf()); }
    el.addEventListener('pointerdown', function (e) {
      if (e.button > 0 || !durOf()) return;
      scrubbing = w; try { el.setPointerCapture(e.pointerId); } catch (er) {}
      move(e);
    });
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', function (e) { if (scrubbing !== w) return; move(e); scrubbing = null; seek(at); });
    el.addEventListener('pointercancel', function () { scrubbing = null; });
  }

  // ---------- Swipe a sheet down to close it ----------
  // Past 120 px, or a quick flick, closes; less springs back. Only from the grabber and the top bar, so the
  // video, the chips and scrolling the sheet behave as normal.
  var swallowClick = 0;
  function sheetSwipe(el, handles, close) {
    var y0 = 0, t0 = 0, dy = 0, live = false, moved = false, pid = null;
    el.addEventListener('pointerdown', function (e) {
      if (e.button > 0 || !e.target.closest(handles) || e.target.closest('a')) return; // a link in the bar is a tap, never a swipe
      y0 = e.clientY; t0 = Date.now(); dy = 0; live = true; moved = false; pid = e.pointerId;
    });
    el.addEventListener('pointermove', function (e) {
      if (!live || e.pointerId !== pid) return;
      dy = Math.max(0, e.clientY - y0);
      if (!moved && dy > 8) { moved = true; el.classList.add('drag'); try { el.setPointerCapture(pid); } catch (er) {} }
      if (moved) { el.style.transform = 'translateY(' + dy + 'px)'; e.preventDefault(); }
    });
    function end(e) {
      if (!live || e.pointerId !== pid) return;
      live = false;
      if (!moved) return;
      swallowClick = Date.now() + 400;
      var fast = dy > 40 && dy / Math.max(1, Date.now() - t0) > 0.6;
      el.classList.remove('drag');
      el.style.transform = '';
      if (dy > 120 || fast) close();
    }
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    // A mouse drag on the bar must not turn into a text or link drag (that cancels the swipe)
    el.addEventListener('dragstart', function (e) { if (e.target.closest && e.target.closest(handles)) e.preventDefault(); });
  }
  document.addEventListener('click', function (e) { if (Date.now() < swallowClick) { e.stopPropagation(); e.preventDefault(); } }, true);

  // ---------- Mark (that's a card) ----------
  var noteFor = null;
  function renderMarkBtn(t) { var sp = $('#vMark span'); if (sp) sp.textContent = 'Mark ' + Core.fmt(t || 0); }
  function doMark(at) {
    if (!current || !videos[current]) return;
    var v = videos[current], t = 0, w = courseOf(current);
    try { t = player.getCurrentTime() || 0; } catch (e) {}
    if (at != null && at >= 0) t = at;  // the second shown on the watch
    var m = marks.add({ vid: current, title: v.title || 'YouTube video', t: t, course: w ? w.course.name : '' });
    try { navigator.vibrate && navigator.vibrate(12); } catch (e) {}
    var card = aiOn() && aiKey && isMed(current);
    toast('Marked ' + Core.fmt(m.t) + (card ? ' · drafting a card' : '.'), '', { label: 'Add note', fn: function () { openNote(m.id); } });
    if (card) queueCard(m.id);
    if (stack.length && stack[stack.length - 1].name === 'marks') renderPage();
  }
  function openNote(id) {
    var m = marks.get(id); if (!m) return;
    noteFor = id; $('#noteWhat').textContent = Core.fmt(m.t) + ' · ' + m.title; $('#noteInput').value = m.note || '';
    openDlg($('#noteDlg')); setTimeout(function () { $('#noteInput').focus(); }, 60);
  }
  // Closed without saving: the waiting card is drafted anyway
  $('#noteDlg').addEventListener('close', function () { var nf = noteFor; if (nf && cardTimers[nf] !== undefined) queueCard(nf, true); });
  $('#noteForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (noteFor) marks.setNote(noteFor, $('#noteInput').value);
    var nf = noteFor; $('#noteDlg').close();
    if (nf && cardTimers[nf] !== undefined) { queueCard(nf, true); toast('Note saved · drafting the card with it'); } else toast('Note saved.');
    if (stack.length && stack[stack.length - 1].name === 'marks') renderPage();
  });
  function marksPage() {
    var list = marks.list(), h = topHTML('c1', 'Marks', list.length ? list.length + (list.length === 1 ? ' moment' : ' moments') + ' saved from the player' : 'Moments saved from the player');
    if (!list.length) return h + '<p class="pnote">Nothing marked yet. While a video plays, tap Mark when something should become a card.</p>';
    h += '<div class="pad"><button type="button" class="primary" data-act="marks-copy">Copy for Anki</button><span class="small">Copies one card a line: a drafted card as it is, otherwise the moment on the front and its YouTube link on the back. In Anki on the Mac, File › Import, fields separated by Tab, allow HTML.</span></div>';
    h += '<h2 class="subh"><span>Newest first</span><span class="mono">' + list.length + '</span></h2>';
    list.forEach(function (m) {
      h += '<div class="mrow"><button type="button" data-act="mark-play" data-id="' + esc(m.id) + '"><b><span class="mono">' + Core.fmt(m.t) + '</span> · ' + esc(m.title) + '</b>' +
        '<small>' + (m.note ? esc(m.note) : (m.course ? esc(m.course) + ' · ' : '') + 'no note yet') + '</small></button>' +
        '<span class="iconrow">' + ib('mark-note', m.id, I.dots, 'Note for ' + Core.fmt(m.t)) + ib('mark-remove', m.id, I.x, 'Remove the mark at ' + Core.fmt(m.t)) + '</span>' + markCardHTML(m) + '</div>';
    });
    return h;
  }
  // A drafted card under its mark, folded
  function markCardHTML(m) {
    if (drafting[m.id]) return '<p class="mcard small" role="status">Drafting a card…</p>';
    if (m.card) {
      var c = m.card;
      return '<details class="mcard"><summary>Card drafted</summary>' + (c.stem ? '<p>' + esc(c.stem) + '</p>' : '') + '<p><b>' + esc([].concat(c.questions || []).join(' ')) + '</b></p>' +
        '<p>' + esc(String(c.answer || '').replace(/\*\*/g, '')) + (c.management ? ' ' + esc(String(c.management).replace(/\*\*/g, '')) : '') + '</p>' + (c.vs ? '<p>' + esc(c.vs) + '</p>' : '') + (c.why ? '<p class="small">Why: ' + esc(c.why) + '</p>' : '') +
        (aiOn() && aiKey ? '<button type="button" class="cbtn" data-act="mark-draft" data-id="' + esc(m.id) + '">Draft again</button>' : '') + '</details>';
    }
    if (aiOn() && aiKey && isMed(m.vid)) return '<div class="mcard"><button type="button" class="cbtn" data-act="mark-draft" data-id="' + esc(m.id) + '">Draft a card</button></div>';
    return '';
  }
  // What YouTube's history page sends Shelf for the newest video (that one item only), to paste to Claude when the
  // "Last in YouTube" time looks wrong
  function ytReport(b) {
    b.textContent = 'Reading your YouTube history…';
    Native.youtubeGet(HIST_URL).then(function (r) {
      var page = (r && r.data) || '', st = page.indexOf('ytInitialData'), m = st >= 0 && /"(?:videoId|contentId)":"([\w-]{11})"/.exec(page.slice(st));
      var at = m ? st + m.index : -1, l = Courses.historyLatest(page);
      var txt = 'Shelf YouTube report ' + new Date().toISOString() + '\nstatus ' + (r && r.status) + ' · from ' + ((r && r.host) || '(shell before 12 Oct)') + ' · signed in ' + (r && r.signedIn) + ' · logged in page ' + /"LOGGED_IN":true/.test(page) + ' · ' + page.length + ' chars · shell renews sign-in ' + !!Native.canRefreshYT +
        '\nfound: ' + JSON.stringify(l) +
        '\nmarkers: startTimeSeconds ' + (page.match(/"startTimeSeconds"/g) || []).length + ', startPercent ' + (page.match(/"startPercent"/g) || []).length + ', percentDurationWatched ' + (page.match(/"percentDurationWatched"/g) || []).length + ', &t= ' + (page.match(/(?:\\u0026|&)t=\d+s/g) || []).length +
        '\nfirst videos: ' + Courses.historyItems(page, 5).map(function (x) { return x.id + ' "' + x.title + '" t=' + x.t + ' pct=' + x.pct + ' dur=' + x.dur; }).join(' | ') +
        '\ntitle: ' + ((page.match(/<title[^>]*>([^<]{0,200})/i) || [])[1] || '(none)') + ' · ytInitialData ' + (page.indexOf('ytInitialData') >= 0) + ' · signed out by YouTube ' + ytOut +
        '\n\npage start:\n' + (at >= 0 ? page.slice(Math.max(0, at - 4000), at + 3000) : page.replace(/\s+/g, ' ').slice(0, 600));
      // Subscriptions page too, so a misread can be fixed from the real thing
      Native.youtubeGet(SUBS_URL).then(function (r2) { return r2; }, function () { return null; }).then(function (r2) {
        var sp = (r2 && r2.data) || '', ss = sp.indexOf('ytInitialData'), sc = Courses.subChannels(sp) || [], cm = ss >= 0 && /"(?:channelId|browseId)":"(UC[\w-]{22})"/.exec(sp.slice(ss));
        var sat = cm ? ss + cm.index : -1;
        txt += '\n\nsubscriptions: status ' + (r2 && r2.status) + ' · from ' + ((r2 && r2.host) || '?') + ' · ' + sp.length + ' chars · ' + sc.length + ' found: ' + sc.slice(0, 5).map(function (c) { return c.title; }).join(' | ') +
          '\nsubs page start:\n' + (sat >= 0 ? sp.slice(Math.max(0, sat - 1500), sat + 2500) : '(none)');
        copyText(txt, function () { b.textContent = 'Copied. Paste it to Claude'; toast('Copied. Paste it in the chat with Claude.'); });
      });
    }, function (e) { b.textContent = 'Copy YouTube report for Claude'; toast("Couldn't read YouTube: " + (e && e.message || e), 'warn'); });
  }
  function copyText(text, done) {
    var fail = function () { toast("Couldn't copy. Try again.", 'warn'); };
    try { navigator.clipboard.writeText(text).then(done, function () { Native.call('Clipboard', 'write', { string: text }).then(done, fail); }); }
    catch (e) { fail(); }
  }

  // ---------- Gemini (summaries, notes, drafted cards) ----------
  // Works in the app only: the key stays in the phone's storage and the requests go through iOS networking
  var ai = null, aiKey = '', aiHealth = { state: 'none', msg: '' }, aiSumOpen = false, aiAsk = {}, aiRenderT = null, cardTimers = {}, drafting = {};
  function aiOn() { return Native.inApp && !!ai; }
  function isMed(vid) {
    if (courseOf(vid)) return true;
    var v = videos[vid], sec = v && videoSection(v), s = sec && lib.section(sec);
    return sec === 'med' || !!(s && /medic/i.test(s.name || ''));
  }
  // A video's length (seconds) and whether anyone can watch it: the player or the course knows, else its YouTube page
  function videoSecs(vid) {
    var v = videos[vid], w = courseOf(vid), it = w && cs.items(w.course.id)[w.i];
    if (v && v.dur > 0) return Promise.resolve({ secs: v.dur, open: true });
    if (it && it.dur > 0) return Promise.resolve({ secs: it.dur, open: true });
    if (ai.len(vid)) return Promise.resolve(ai.len(vid));
    return fetchText('https://www.youtube.com/watch?v=' + vid).then(function (h) { var r = AI.parseWatch(h); if (r.secs || !r.open) ai.setLen(vid, r); return r; }, function () { return { secs: 0, open: true }; });
  }
  function aiPost(url, body, headers) {
    // A long video can take Gemini a couple of minutes; no answer after 4 is treated as busy
    return withTimeout(Native.httpPost(url, body, headers), 240000, 'slow').then(function (r) { return { status: r.status, text: r.text }; },
      function (e) { if (e && e.message === 'slow') return { status: 504, text: 'slow' }; throw e; });
  }
  var marksDirty = false;
  function renderAiSoon() { clearTimeout(aiRenderT); aiRenderT = setTimeout(function () { renderAiUI(); if ($('#notesDlg').open) fillNotes(); if (marksDirty && stack.length && stack[stack.length - 1].name === 'marks') renderPage(); marksDirty = false; }, 60); }
  function setHTML(el, h) { if (el.__h !== h) { el.__h = h; el.innerHTML = h; } }
  function testAi() {
    if (!aiOn() || !aiKey) { aiHealth = { state: 'none', msg: '' }; return Promise.resolve(); }
    aiHealth = { state: 'wait', msg: '' };
    return ai.test().then(function (r) { aiHealth = r.ok ? { state: 'ok', msg: '' } : { state: r.kind === 'offline' ? 'offline' : 'bad', msg: r.msg }; updateDot(); renderAiSoon(); });
  }
  function setAiKey(k) { aiKey = k; Native.prefSet(AI.KEY_PREF, k); if (ai) ai.clearErrors(); }
  function aiCheck() {
    if (!Native.inApp) return { ok: 1, text: AI.MSG.web };
    if (!aiKey) return { ok: 1, text: AI.MSG.nokey, fix: 'ai-key' };
    var used = AI.hours(ai.usedToday()) + ' of 8 video hours used today';
    if (aiHealth.state === 'wait') return { ok: 2, text: 'Checking your Gemini key…' };
    if (aiHealth.state === 'offline') return { ok: 1, text: 'Gemini: will check the key when you\'re online · ' + used, fix: 'ai-key' };
    if (aiHealth.state === 'bad' && aiHealth.msg === AI.MSG.key) return { ok: 0, text: 'Gemini: ' + AI.MSG.key, fix: 'ai-key' };
    var last = ai.last;
    if (last && last.kind === 'key') return { ok: 0, text: 'Gemini: ' + AI.MSG.key, fix: 'ai-key' };
    if (aiHealth.state === 'bad') return { ok: 1, text: 'Gemini: ' + aiHealth.msg + ' · ' + used, fix: 'ai-key' };
    if (last && /daily|busy/.test(last.kind) && Date.now() - last.at < 3600e3) return { ok: 1, text: 'Gemini: ' + last.msg + ' · ' + used, fix: 'ai-key' };
    return { ok: 1, text: 'Gemini: working · ' + used, fix: 'ai-key' };
  }
  // What the folded Summary row says on the right
  function aiShort(st, kind) {
    if (!aiKey) return 'add a key';
    if (st.state === 'ready') return kind === 'summary' ? 'ready' : '';
    if (st.state === 'queued' || st.state === 'working') return 'watching…';
    if (st.state === 'busy') return 'busy, retrying';
    if (st.state === 'offline') return 'offline';
    if (st.state === 'error') return "didn't work";
    return 'tap to make';
  }
  function renderAiUI() {
    var on = aiOn() && !!current;
    $('#vAiBtn').hidden = !on; $('#vNotes').hidden = !on; $('#vTwin').classList.toggle('ai', on); layoutTwin();
    if (!on) { $('#vAi').hidden = true; return; }
    var st = ai.status(current, 'summary');
    $('#vAiSt').textContent = aiShort(st, 'summary');
    $('#vAiBtn').setAttribute('aria-expanded', String(aiSumOpen));
    $('#vAi').hidden = !aiSumOpen;
    if (aiSumOpen) setHTML($('#vAi'), aiBodyHTML('summary', st));
  }
  // Shared states for Summary (in the player) and Notes (in its sheet)
  function aiBodyHTML(kind, st) {
    var vid = kind === 'notes' ? notesFor : current;
    if (!aiKey) return '<p class="msg">' + esc(AI.MSG.nokey) + '</p><button type="button" class="cbtn" data-act="ai-key">Add Gemini key</button>';
    if (st.state === 'ready') return kind === 'summary' ? summaryHTML(ai.get(vid, 'summary')) : notesHTML(ai.get(vid, 'notes'), vid);
    if (st.state === 'queued' || st.state === 'working') return '<p class="msg" role="status">Gemini is watching the video. A long one can take a minute or two.</p>';
    if (st.state === 'busy' || st.state === 'offline') return '<p class="msg" role="status">' + esc(st.msg) + '</p>';
    if (st.state === 'error') return '<p class="msg err" role="alert">' + esc(st.msg) + '</p>' + (st.msg === AI.MSG.key ? '<button type="button" class="cbtn" data-act="ai-key">Paste the key again</button>' : /it isn't public|resets at|longer than/.test(st.msg) ? '' : '<button type="button" class="cbtn" data-act="ai-go" data-id="' + kind + '">Try again</button>');
    var ask = aiAsk[vid + kind];
    if (ask && ask.err) return '<p class="msg err" role="alert">' + esc(ask.msg) + '</p>';
    if (ask) return '<p class="msg">' + esc(ask.msg) + '</p><button type="button" class="cbtn" data-act="ai-go" data-id="' + kind + '" data-force="1">Make it anyway</button>';
    return '<button type="button" class="cbtn" data-act="ai-go" data-id="' + kind + '">Make ' + (kind === 'summary' ? 'a summary' : 'notes') + '</button>';
  }
  function tt(t) { return t == null ? '' : '<button type="button" class="tt mono" data-act="ai-seek" data-t="' + t + '" aria-label="Play from ' + AI.fmt(t) + '">' + AI.fmt(t) + '</button>'; }
  function summaryHTML(s) {
    return (s.gist ? '<p class="gist">' + esc(s.gist) + '</p>' : '') + '<ol class="pts">' + s.points.map(function (p) { return '<li>' + (p.t == null ? '<span></span>' : tt(p.t)) + '<span>' + esc(p.text) + '</span></li>'; }).join('') + '</ol>';
  }
  function lines(list, f) { return list.length ? '<ul>' + list.map(f).join('') + '</ul>' : ''; }
  function at(t) { return t == null ? '' : '<span class="mono">' + AI.fmt(t) + '</span> '; }
  function notesHTML(n, vid) {
    var h = '<div class="nts">' + (n.topic ? '<p class="topic">' + esc(n.topic) + '</p>' : '');
    if (n.facts.length) h += '<h3>High-yield</h3>' + lines(n.facts, function (f) { return '<li>' + at(f.t) + esc(f.text) + '</li>'; });
    if (n.bullets.length) h += lines(n.bullets, function (f) { return '<li>' + at(f.t) + esc(f.text) + '</li>'; });
    if (n.tested.length) h += '<h3>How it\'s tested</h3>' + lines(n.tested, function (x) { return '<li>' + esc([x.clue, x.dx, x.next].filter(Boolean).join(' → ')) + '</li>'; });
    if (n.versus.length) h += '<h3>Versus</h3>' + lines(n.versus, function (x) { return '<li><b>' + esc(x.name) + '</b>' + (x.feature ? ': ' + esc(x.feature) : '') + '</li>'; });
    if (n.questions.length) h += '<h3>Questions</h3>' + lines(n.questions, function (x) { return '<li>' + at(x.t) + esc((x.clue ? x.clue + ' → ' : '') + x.answer) + (x.why ? ' <span class="small">' + esc(x.why) + '</span>' : '') + '</li>'; });
    h += '</div>';
    if (n.cards.length) h += '<button type="button" class="primary" data-act="notes-anki">Copy ' + n.cards.length + (n.cards.length === 1 ? ' card' : ' cards') + ' for Anki</button>';
    h += '<button type="button" class="ghost" data-act="notes-text">Copy as text</button>';
    if (n.cards.length) h += '<p class="small">Anki on the Mac: File › Import, fields separated by Tab, allow HTML. Text is for OneNote or Claude.</p>';
    return h;
  }
  var notesFor = null;
  function fillNotes() {
    var vid = notesFor; if (!vid) return;
    var v = videos[vid] || {};
    $('#notesH').textContent = 'Notes';
    setHTML($('#notesBody'), '<p class="small">' + esc(v.title || 'YouTube video') + '</p>' + aiBodyHTML('notes', ai.status(vid, 'notes')));
  }
  // Start a summary or notes for the open video. A long one asks first: it uses up the free hours
  function aiStart(kind, force) {
    var vid = kind === 'notes' ? notesFor : current; if (!vid || !aiKey) return;
    var v = videos[vid] || {};
    videoSecs(vid).then(function (r) {
      if (!r.open) { aiAsk[vid + kind] = { err: true, msg: AI.MSG.private }; renderAiSoon(); return; }
      var secs = r.secs || (player && current === vid ? safeDur() : 0);
      if (!force && secs > 5400) {
        aiAsk[vid + kind] = { msg: 'This video is ' + AI.hours(secs) + ' h long, so it uses ' + AI.hours(secs) + ' of today\'s 8 free video hours (' + AI.hours(ai.usedToday()) + ' used so far).' };
        renderAiSoon(); return;
      }
      delete aiAsk[vid + kind];
      // Refused before it started (today's free hours, or too long): say so where the button was
      ai.request({ vid: vid, kind: kind, title: v.title || '', med: isMed(vid), secs: secs || 600 }).catch(function (e) {
        if (e && e.msg && ai.status(vid, kind).state === 'none') aiAsk[vid + kind] = { err: true, msg: e.msg };
      }).then(renderAiSoon);
      renderAiSoon();
    });
  }
  function safeDur() { try { return player.getDuration() || 0; } catch (e) { return 0; } }
  // Automatic summaries after a refresh: new Medicine uploads and the course's next episode, one at a time
  var autoRunning = false;
  function autoSummaries() {
    if (!aiOn() || !aiKey || autoRunning) return;
    var list = feedEntries('med').filter(function (e) { return e.type === 'video' && isNew(e); }).slice(0, 10).map(function (e) { return { vid: e.key, title: e.title }; });
    var c = upNextCourse(), pr = c && cs.progress(c.id);
    if (pr && pr.next) list.unshift({ vid: pr.next.id, title: pr.next.title, secs: pr.next.dur });
    list = list.filter(function (x) { return ai.status(x.vid, 'summary').state === 'none'; });
    if (!list.length) return;
    autoRunning = true;
    (function next() {
      var x = list.shift();
      if (!x || ai.autoBlock(60) === 'count' || ai.autoBlock(60) === 'budget' || !aiKey) { autoRunning = false; return; }
      (x.secs ? Promise.resolve({ secs: x.secs, open: true }) : videoSecs(x.vid)).then(function (r) {
        if (!r.open || ai.autoBlock(r.secs)) return;
        return ai.request({ vid: x.vid, kind: 'summary', title: x.title, med: true, secs: r.secs, auto: true }).catch(function () {});
      }).then(next, next);
    })();
  }
  // Mark in a Medicine video: draft one card from the two minutes around it (after a moment, so a note can join it)
  function queueCard(mid, now) {
    clearTimeout(cardTimers[mid]);
    if (now) return draftCard(mid);
    cardTimers[mid] = setTimeout(function () { if (noteFor !== mid || !$('#noteDlg').open) draftCard(mid); }, 6000);
  }
  function draftCard(mid) {
    var m = marks.get(mid); if (!m || !aiOn() || !aiKey) return;
    clearTimeout(cardTimers[mid]); delete cardTimers[mid];
    drafting[mid] = true; marksDirty = true; renderAiSoon();
    videoSecs(m.vid).then(function (r) {
      return ai.request({ vid: m.vid, kind: 'card', t: m.t, secs: r.secs || 0, note: m.note, title: m.title, med: true, force: true });
    }).then(function (card) {
      delete drafting[mid]; marks.setCard(mid, card); marksDirty = true;
      toast('Marked ' + Core.fmt(m.t) + ' · card drafted');
      renderAiSoon();
    }, function (e) {
      delete drafting[mid]; marksDirty = true; renderAiSoon();
      if (e && e.kind !== 'nokey') toast("Couldn't draft the card for " + Core.fmt(m.t) + ': ' + ((e && e.msg) || 'try again later.'), 'warn');
    });
  }

  // ---------- Night player (podcasts) ----------
  var engine = null, aTick = null, nightOpen = false;
  var RATES = [1, 1.25, 1.5, 2, 0.8];
  function initAudio() {
    engine = AudioEngine.create({
      el: $('#audio'),
      load: function (g) { return arec[g] || null; },
      save: function (g, r) { arec[g] = Object.assign({}, arec[g] || {}, aMeta[g] || {}, r); syncTwin(arec[g]); saveAudio(); },
      onChange: function () { renderAudio(); renderSoon(); watchNowSoon(); }
    });
    // A podcast starting ends the self-check's sound test (the engine then takes the lock-screen controls back)
    $('#audio').addEventListener('play', function () { if (Native.tonePlaying) { Native.stopTone(); if ($('#checkDlg').open) fillCheck(); } clearInterval(aTick); aTick = setInterval(function () { engine.tick(); renderAudio(); }, 1000); });
    $('#audio').addEventListener('pause', function () { clearInterval(aTick); renderAudio(); });
  }
  function openAudio(e) {
    if (current) closeVideo(true);
    var had = arec[e.key] || {};   // what Shelf knows stays when the entry comes without it (from the watch, or the iPhone's own player)
    aMeta[e.key] = { source: e.src || had.source || '', image: e.image || had.image || '', published: e.published || had.published || 0, podcast: e.srcName || had.podcast || '' };
    nightOpen = true; openSheet('#nsheet');
    var st = engine.state(), same = st.episode && st.episode.guid === e.key;
    if (!same) engine.play({ guid: e.key, url: e.url, title: e.title, podcast: e.srcName, image: e.image, duration: e.dur });
    else if (!st.playing) {
      // Paused here, but played on since (on the watch, or by the iPhone for the watch): carry on from that newer place
      var r = arec[e.key];
      if (r && !r.done && Math.abs((r.t || 0) - (st.t || 0)) > 5) engine.seek(Core.resumeAt(r));
      engine.toggle();
    }
    engine.setRate(podRate(e.key));
    // At night a podcast starts with a 45-minute sleep timer, so it never has to be remembered half asleep
    if (!same && isNight() && !engine.state().timer) { engine.setTimer(45); setTimeout(function () { toast('45-minute sleep timer on. Tap a number to change it.'); }, 400); }
    renderAudio();
  }
  function renderAudio() {
    if (!engine) return;
    var st = engine.state(), ep = st.episode;
    var mini = $('#mini');
    mini.hidden = !ep || nightOpen;
    document.body.classList.toggle('mini-on', !mini.hidden);
    if (!ep) return;
    var left = st.dur ? Math.max(0, st.dur - st.t) : 0;
    $('#miniTitle').textContent = ep.title;
    $('#miniSub').textContent = (st.timer ? (st.timer.mode === 'end' ? 'stops at the end' : SleepTimer.countdown(SleepTimer.remaining(st.timer)) + ' to sleep') : (ep.podcast || '')) + (st.dur ? ' · ' + Core.fmt(left) + ' left' : '');
    var mp = st.playing ? 'pause' : 'play'; if ($('#miniPlay').getAttribute('data-g') !== mp) { $('#miniPlay').innerHTML = I[mp]; $('#miniPlay').setAttribute('data-g', mp); }
    $('#miniPlay').setAttribute('aria-label', st.playing ? 'Pause' : 'Play');
    if (!nightOpen) return;
    var r = arec[ep.guid] || {}, m = aMeta[ep.guid] || {};
    var src = lib.source(r.source || m.source);
    var nsec = src && lib.section(src.section);
    $('#nCh').textContent = (nsec ? nsec.name + ' · ' : '') + (ep.podcast || '') + (src && src.private ? ' · Private' : '');
    $('#nTitle').textContent = ep.title;
    $('#nEp').textContent = Core.fmt(st.t) + (st.dur ? ' / ' + Core.fmt(st.dur) + ' · ' + Core.left(st.t, st.dur).toLowerCase() : '') + (Native.inApp ? '' : ' · keep this tab open');
    var art = $('#nArt'); if (ep.image) { if (art.getAttribute('src') !== ep.image) art.src = ep.image; art.hidden = false; } else art.hidden = true;
    $('#nMsg').hidden = !st.message; $('#nMsg').textContent = st.message || '';
    if (scrubbing !== 'n') paintScrub('n', st.t, st.dur, st.rate);
    if ($('#nPlay').getAttribute('data-g') !== mp) { $('#nPlay').innerHTML = I[mp]; $('#nPlay').setAttribute('data-g', mp); }
    $('#nPlay').setAttribute('aria-label', st.playing ? 'Pause' : 'Play');
    $('#nRate').innerHTML = '<span>Speed <b>' + st.rate + '×</b></span><span>' + (st.rate === 1 ? 'tap to change' : 'remembered for this podcast') + '</span>';
    $('#nRate').setAttribute('aria-label', 'Speed ' + st.rate + ' times. Tap to change.');
    $('#nKeep').textContent = Native.inApp ? 'keeps playing, locked too' : 'keeps playing';
    var yt = podYtLook(ep);
    $('#nVid').hidden = !Native.net;
    var finding = podVidWait === ep.guid && !!yt && !!yt.busy;
    $('#nVid').querySelector('span').textContent = finding ? 'Finding video…' : 'Video';
    if (podVidWait === ep.guid && yt && !yt.busy) { podVidWait = ''; setTimeout(podVideo, 0); }
    $('#nYt').setAttribute('aria-label', yt && yt.id ? 'Play this episode on YouTube, at this spot' : 'Look for this episode on YouTube');
    renderTimerUI('a');
  }
  function closeNight() { nightOpen = false; closeSheet('#nsheet'); renderAudio(); renderAll(); }

  // ---------- Play anything ----------
  function play(e) {
    if (!e) return;
    if (e.type === 'audio') {
      if (!e.url) { var r = arec[e.key]; if (r && r.url) e.url = r.url; }
      // Last watched as the episode's video: open that, at the episode's spot
      var ar = arec[e.key];
      if (ar && ar.as === 'video' && ar.yt) {
        var ev = ensureVideo({ id: ar.yt, title: e.title, author: e.srcName });
        ev.t = ar.done ? 0 : Core.resumeAt(ar); ev.done = false; ev.ep = e.key; ev.updated = Date.now(); saveVideos();
        openVideo({ id: ar.yt, title: e.title, author: e.srcName });
        return;
      }
      if (!e.url) { toast("This episode's audio link is missing. Open its podcast and play it from there.", 'warn'); return; }
      openAudio(e);
    } else openVideo({ id: e.key, title: e.title, author: e.srcName, channelId: lib.source(e.src) ? e.src : '', section: e.section, dur: e.dur, list: e.list });
  }

  // ---------- A pasted link (Search box, ⌘V on the Mac, a shelf link) ----------
  function handleText(text, from) {
    text = String(text || '').trim();
    var shelf = text.match(/#shelf=([A-Za-z0-9_-]+)/);
    if (shelf) { importShelf(shelf[1]); renderAll(); return true; }
    var sl = text.match(/#sync=([0-9a-f]{64})/);
    if (sl) { openSyncJoin(sl[1]); return true; }
    var found = Core.findLinks(text), pl = Courses.playlistId(text);
    if (pl && !found.length) { openCourseAdd(text); return true; }
    if (found.length === 1) {
      openVideo({ id: found[0].id, t: found[0].t });
      if (pl && cs && !cs.get(pl)) setTimeout(function () { toast('This video is in a playlist.', '', { label: 'Track it', fn: function () { openCourseAdd(text); } }); }, 600);
      return true;
    }
    if (found.length > 1) {
      found.forEach(function (f) { ensureVideo({ id: f.id, t: f.t }); });
      saveVideos(); toast('Added ' + found.length + ' videos. They\'re under Pasted.');
      return true;
    }
    var c = text && Feeds.parseChannelInput(text);
    if (c && c.kind !== 'name') { openAdd(text); return true; }
    toast(text ? "That doesn't look like a YouTube link. Copy the address from YouTube and try again." : 'Nothing to open. Copy a YouTube link first.', 'warn');
    return false;
  }
  // A YouTube link that YouTube sent here (the Chrome extension puts it after #open=): a video plays, a playlist opens its
  // page, anything else is ignored quietly. The address is cleared so a reload doesn't open it again.
  function openIncoming() {
    // A sync link (Copy link for another device): asks whether to join, then the address is cleared
    var sm = location.hash.match(/^#sync=([0-9a-f]{64})/);
    if (sm) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} openSyncJoin(sm[1]); return; }
    var m = location.hash.match(/^#open=(.+)$/); if (!m) return;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    var url = m[1];
    if (!/^https?:/i.test(url)) { try { url = decodeURIComponent(url); } catch (e) { return; } }
    if (!/^https?:\/\/((www|m)\.)?(youtube\.com|youtu\.be)\//i.test(url)) return;
    var found = Core.findLinks(url), pl = Courses.playlistId(url);
    if (found.length === 1) handleText(url);
    else if (pl && !found.length) { if (current) closeVideo(); unwind(function () { openPlist(pl, ''); }); }
  }
  window.addEventListener('hashchange', openIncoming);
  document.addEventListener('paste', function (e) {
    var t = e.target, cd = e.clipboardData || window.clipboardData, txt = cd ? cd.getData('text') : '';
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName))) return;
    if (txt) { e.preventDefault(); handleText(txt); }
  });

  // ---------- Add channel ----------
  var addSec = null, adding = false;
  function openAdd(prefill, sectionId) {
    var secs = lib.sections();
    addSec = sectionId && lib.section(sectionId) ? sectionId : (stack.length && stack[stack.length - 1].name === 'section' ? stack[stack.length - 1].id : secs[0].id);
    $('#addPicks').innerHTML = secs.map(function (s) { return '<button type="button" data-act="add-pick" data-id="' + esc(s.id) + '" aria-pressed="' + (s.id === addSec) + '">' + esc(s.name) + '</button>'; }).join('');
    $('#addGo').textContent = 'Add to ' + lib.section(addSec).name;
    $('#addInput').value = prefill || '';
    $('#addMsg').textContent = feedsOn ? '' : 'Adding channels works in the Shelf app on your iPhone.';
    $('#addMsg').className = 'msgline';
    openDlg($('#addDlg'));
    if (!prefill && !isPhone) setTimeout(function () { $('#addInput').focus(); }, 50);
  }
  $('#addForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (adding) return;
    var val = $('#addInput').value.trim(), msg = $('#addMsg');
    if (!val) { msg.textContent = 'Paste a channel link first.'; msg.className = 'msgline err'; return; }
    adding = true; msg.textContent = 'Looking it up…'; msg.className = 'msgline'; $('#addGo').disabled = true;
    lib.add(val, addSec).then(function (s) {
      adding = false; $('#addGo').disabled = false;
      msg.textContent = 'Added ' + s.name + ' to ' + lib.section(s.section).name + '.'; msg.className = 'msgline ok';
      lib.saveCache(); renderAll();
      setTimeout(function () { if ($('#addDlg').open) $('#addDlg').close(); }, 900);
    }, function (err) {
      adding = false; $('#addGo').disabled = false;
      msg.textContent = (err && err.message) || "Couldn't add that."; msg.className = 'msgline err';
    });
  });

  // Channel options: its section, Shorts, remove
  function openChanMenu(id) {
    var s = lib.source(id); if (!s) return;
    if (!$('#chanDlg').open) confirmRemove = null;
    $('#chanH').textContent = s.name;
    $('#chanPicks').innerHTML = lib.sections().map(function (x) { return '<button type="button" data-act="move-channel" data-id="' + esc(s.id) + '" data-to="' + esc(x.id) + '" aria-pressed="' + (x.id === s.section) + '">' + esc(x.name) + '</button>'; }).join('');
    var hid = lib.items(s.id).filter(isShort).length;
    $('#chanShorts').innerHTML = s.type === 'podcast' ? '' : '<button type="button" class="ghost" style="width:100%" data-act="toggle-shorts" data-id="' + esc(s.id) + '" aria-pressed="' + hidesShorts(s) + '">' +
      (hidesShorts(s) ? 'Shorts hidden' + (hid ? ' (' + hid + ')' : '') + ' · tap to show them' : 'Shorts showing · tap to hide them') + '</button>';
    $('#chanDel').setAttribute('data-id', s.id); $('#chanDel').textContent = confirmRemove === s.id ? 'Tap again to remove' : 'Remove channel';
    openDlg($('#chanDlg'));
  }

  // ---------- Sections ----------
  var editing = null, secKind = 'video', confirmDel = false;
  function openSec(id) {
    editing = id || null; confirmDel = false;
    var s = id && lib.section(id);
    $('#secH').textContent = s ? 'Edit category' : 'New category';
    $('#secName').value = s ? s.name : '';
    secKind = s ? s.kind : 'video'; paintKind();
    $('#secMore').hidden = !s; $('#secNew').hidden = !s;
    $('#secDel').textContent = 'Delete category';
    $('#secMsg').textContent = ''; $('#secMsg').className = 'msgline';
    openDlg($('#secDlg'));
    if (!s && !isPhone) setTimeout(function () { $('#secName').focus(); }, 50);
  }
  function paintKind() { Array.prototype.forEach.call(document.querySelectorAll('#secKind button'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-kind') === secKind)); }); }
  $('#secKind').addEventListener('click', function (e) { var b = e.target.closest('[data-kind]'); if (b) { secKind = b.getAttribute('data-kind'); paintKind(); } });
  $('#secForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var msg = $('#secMsg');
    try {
      if (editing) { if (!lib.renameSection(editing, $('#secName').value)) throw new Error('Give the section a name.'); lib.setKind(editing, secKind); }
      else { var s = lib.addSection($('#secName').value, secKind); toast('Added ' + s.name + '. Tap it to add channels.'); }
      $('#secDlg').close(); renderAll();
    } catch (err) { msg.textContent = err.message; msg.className = 'msgline err'; }
  });

  // ---------- Courses (playlists ticked episode by episode) ----------
  var cs = null, openC = null, cwin = {}, cgrid = {}, cplace = {}, confirmCourse = null, cEdit = false;
  function postJSON(url, body, headers) {
    if (!Native.net) return Promise.reject(new Error('This needs the Shelf app on your iPhone or the Shelf extension in Chrome.'));
    return withTimeout(Native.httpPost(url, body, headers), 20000, 'No answer after 20 seconds.').then(function (r) {
      if (!r.ok) throw new Error('YouTube said ' + r.status + '.');
      return r.text;
    });
  }
  function epLabel(x, i) { return x.n ? String(x.n) : String(i + 1); }
  // "HY USMLE Q #1107 - Pediatrics" -> "Pediatrics"
  function shortTitle(t) { var s = String(t || '').replace(/^.*?#\s*\d+\s*[-–—:|]*\s*/, '').trim(); return s || String(t || ''); }
  // When every title shortens to the same words, the full title says more
  var repCache = {};
  function titleFor(c, x) {
    var arr = cs.items(c.id), key = c.id + arr.length;
    if (repCache[c.id] == null || repCache[c.id].key !== key) {
      var seen = {}, n = 0; arr.forEach(function (y) { var s = shortTitle(y.title); if (!seen[s]) { seen[s] = 1; n++; } });
      repCache[c.id] = { key: key, rep: arr.length > 3 && n < arr.length * 0.3 };
    }
    return repCache[c.id].rep ? x.title : shortTitle(x.title);
  }
  function spotOf(x) { var v = videos[x.id]; return v && !v.done && v.t > 5 ? Core.fmt(v.t) + ' / ' + Core.fmt(v.dur || x.dur) : x.dur ? Core.fmt(x.dur) : ''; }
  function rulerHTML(c, pr, arr) {
    var n = arr.length;
    if (!n) return '<span class="rl" aria-hidden="true"><i></i></span>';
    if (n <= 60) return '<span class="rl" aria-hidden="true">' + arr.map(function (x, i) { return '<i class="' + (cs.isDone(c.id, x.id) ? 'd' : '') + (i === pr.notch ? ' n' : '') + (c.pins[x.id] ? ' p' : '') + '"></i>'; }).join('') + '</span>';
    var h = '', run = -1, pc = function (v) { return (v / n * 100).toFixed(2) + '%'; };
    for (var i = 0; i <= n; i++) {
      var d = i < n && cs.isDone(c.id, arr[i].id);
      if (d && run < 0) run = i;
      if (!d && run >= 0) { h += '<b style="left:' + pc(run) + ';width:' + pc(i - run) + '"></b>'; run = -1; }
    }
    arr.forEach(function (x, j) { if (c.pins[x.id]) h += '<span class="pk" style="left:' + pc(j + 0.5) + '"></span>'; });
    if (pr.notch >= 0) h += '<span class="nk" style="left:' + pc(pr.notch + 0.5) + '"></span>';
    return '<span class="rl dense" aria-hidden="true">' + h + '</span>';
  }
  function courseShort(c, pr, arr) {
    var st = cs.status(c.id);
    if (!arr.length) return st.loading ? 'Loading episodes…' : !st.ok ? 'Couldn\'t load it. Tap to see why.' : c.seed ? 'Loading episodes…' : feedsOn || prefs.apiKey ? 'Not loaded yet' : 'Episodes load in the Shelf app';
    if (pr.state === 'done') return 'Done';
    if (pr.state === 'new') return pr.total + ' videos' + (pr.hours ? ' · ' + pr.hours : '');
    return (pr.total - pr.done) + ' left';
  }
  function courseSub(c, pr, arr) {
    if (!arr.length || pr.state === 'done') return courseShort(c, pr, arr);
    var pc = cs.pace(c.id), per = pc && pc.perDay ? Courses.perDay(pc.perDay) : '';
    if (pr.state === 'new') return pr.total + ' videos' + (pr.hours ? ' · ' + pr.hours : '') + (per ? ' · <b>' + per + '</b> by ' + esc(goalName()) : '');
    var late = pc.finishBy && pc.finishBy > Courses.exam().getTime();
    return '<b>' + pc.left + ' left</b>' + (per ? ' · ' + per : '') + (pc.finishBy ? ' · <span' + (late ? ' class="late"' : '') + '>done ' + shortDay(pc.finishBy) + ' at this week\'s pace</span>' : '');
  }
  function courseRow(c) {
    var arr = cs.items(c.id), pr = cs.progress(c.id), open = openC === c.id, nx = pr.next;
    var h = '<div class="course ' + pr.state + (open ? ' open' : '') + '">' +
      '<button type="button" class="cr" data-act="course-open" data-id="' + esc(c.id) + '" aria-expanded="' + open + '" aria-label="' + esc(c.name + ', ' + pr.done + ' of ' + pr.total + ' watched. ' + (open ? 'Close' : 'Open')) + '">' +
      '<span class="cl">' + esc(c.name) + '</span>' + rulerHTML(c, pr, arr) + '<span class="cn mono">' + (arr.length ? pr.done + '/' + pr.total : '–') + '</span>' +
      '<span class="cx mono">' + (open ? courseSub(c, pr, arr) : courseShort(c, pr, arr)) + '</span>' + (open && nx && pr.state !== 'new' ? '<span class="cx mono">Next · ' + esc(epLabel(nx, pr.notch)) + ' · ' + esc(shortTitle(nx.title)) + (spotOf(nx) ? ' · ' + esc(spotOf(nx)) : '') + '</span>' : '') + '</button>';
    if (cEdit) h += '<button type="button" class="cgo cdel' + (confirmCourse === c.id ? ' sure' : '') + '" data-act="course-remove" data-id="' + esc(c.id) + '" aria-label="' + esc((confirmCourse === c.id ? 'Tap again to remove ' : 'Remove ') + c.name) + '">' + (confirmCourse === c.id ? 'Sure?' : I.x) + '</button>';
    else if (nx) h += '<button type="button" class="cgo" data-act="ep-play" data-id="' + esc(c.id) + '" data-v="' + esc(nx.id) + '" aria-label="' + esc((pr.state === 'new' ? 'Start ' : 'Play next: ') + epLabel(nx, pr.notch)) + '">' + I.play + '</button>';
    else h += '<span class="cgo" aria-hidden="true">' + (pr.state === 'done' ? '✓' : '') + '</span>';
    var pins = arr.map(function (x, i) { return c.pins[x.id] ? { x: x, i: i } : null; }).filter(Boolean);
    if (pins.length && !open) h += '<span class="cpin mono"><span class="pin">‼</span> ' + esc(epLabel(pins[0].x, pins[0].i)) + ' · ' + esc(shortTitle(pins[0].x.title)) + (pins.length > 1 ? ' · +' + (pins.length - 1) : '') + '</span>';
    if (open && !cEdit) h += courseBody(c, pr, arr);
    return h + '</div>';
  }
  function courseBody(c, pr, arr) {
    var st = cs.status(c.id), link = 'https://www.youtube.com/playlist?list=' + encodeURIComponent(c.id), h = '<div class="cbody">';
    if (!st.ok && st.error) h += '<p class="cnote err">' + (/private or gone/.test(st.error) ? 'YouTube says this playlist is private or gone. Your ticks are kept.' : "Couldn't load this playlist from YouTube: " + esc(st.error) + ' Your ticks are safe.') +
      ' <button type="button" data-act="course-retry" data-id="' + esc(c.id) + '">Retry</button></p>';
    if (st.partial) h += '<p class="cnote">YouTube sent only the first ' + arr.length + (st.partial > 0 ? ' of ' + st.partial : '') + ' videos' + (c.seed ? ', so your place from the note waits for the rest' : '') + '. <button type="button" data-act="course-retry" data-id="' + esc(c.id) + '">Load the rest</button></p>';
    if (c.note) h += '<p class="cnote">' + esc(c.note) + '</p>';
    if (arr.length) {
      if (cplace[c.id]) h += '<form class="cplace" data-id="' + esc(c.id) + '"><label for="pl-' + esc(c.id) + '">Watched up to? The episode № from the title, or how many videos in</label>' +
        '<input id="pl-' + esc(c.id) + '" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="e.g. ' + esc(epLabel(arr[Math.max(0, pr.notch)] || arr[0], 0)) + '">' +
        '<span class="row"><button type="submit" class="cbtn solid">Tick up to here</button>' + (pr.done ? '' : '<button type="button" class="cbtn" data-act="course-place" data-id="' + esc(c.id) + '">Not started</button>') + '<button type="button" class="cbtn" data-act="course-pin-no" data-id="' + esc(c.id) + '">Pin ‼</button>' + '</span></form>';
      else if (pr.state === 'new') h += '<p class="cnote">Not started. Tap ▶ to start at the top, or Set place if you\'ve watched some on YouTube.</p>';
      h += cgrid[c.id] ? gridHTML(c, pr, arr) : windowHTML(c, pr, arr);
    }
    h += '<div class="cedge">' + (arr.length ? '<button type="button" data-act="course-grid" data-id="' + esc(c.id) + '">' + (cgrid[c.id] ? 'List' : 'Grid · ' + arr.length) + '</button>' +
      '<button type="button" data-act="course-place" data-id="' + esc(c.id) + '">Set place №</button>' : '') +
      '<a href="' + esc(webOut(link)) + '" target="_blank" rel="noopener">YouTube ↗</a>' +
      '<button type="button" class="danger" data-act="course-remove" data-id="' + esc(c.id) + '">' + (confirmCourse === c.id ? 'Tap again to remove' : 'Remove') + '</button></div>';
    return h + '</div>';
  }
  function windowHTML(c, pr, arr) {
    var w = cwin[c.id] || (cwin[c.id] = { b: 2, a: 3 });
    var center = pr.notch >= 0 ? pr.notch : arr.length - 1;
    var from = Math.max(0, center - w.b), to = Math.min(arr.length - 1, center + w.a), h = '';
    if (from > 0) h += '<button type="button" class="cmore" data-act="course-earlier" data-id="' + esc(c.id) + '"><span>▲ ' + from + ' earlier</span></button>';
    h += '<ul class="eps">';
    for (var i = from; i <= to; i++) {
      var x = arr[i], d = cs.isDone(c.id, x.id), lab = epLabel(x, i), bare = x.n != null && (titleFor(c, x), repCache[c.id].rep), da = ' data-id="' + esc(c.id) + '" data-v="' + esc(x.id) + '" data-i="' + i + '"';
      h += '<li class="epr' + (d ? ' d' : '') + (i === pr.notch ? ' n' : '') + '">' +
        '<button type="button" class="tk" data-act="ep-tick" data-hold="upto"' + da + ' aria-pressed="' + d + '" aria-label="' + esc((d ? 'Untick ' : 'Tick ') + lab + '. Hold to tick everything up to here.') + '"><span>' + (d ? '✓' : '') + '</span></button>' +
        // Titles that only repeat the number and the course's topic ("HY USMLE Q #1099 - Pediatrics") show just the number
        (bare ? '<span class="no"></span><button type="button" class="et bare mono" data-act="ep-play" data-hold="pin"' + da + ' aria-label="Play ' + esc(x.title) + '">' + (c.pins[x.id] ? '<span class="pin">‼</span> ' : '') + esc(lab) + '</button>'
          : '<span class="no mono">' + (c.pins[x.id] ? '<span class="pin">‼</span> ' : '') + esc(lab) + '</span>' +
        '<button type="button" class="et" data-act="ep-play" data-hold="pin"' + da + '>' + esc(titleFor(c, x)) + '</button>') +
        '<span class="du mono">' + esc(spotOf(x)) + '</span></li>';
    }
    h += '</ul>';
    if (to < arr.length - 1) h += '<button type="button" class="cmore" data-act="course-later" data-id="' + esc(c.id) + '"><span>▼ ' + (arr.length - 1 - to) + ' more</span></button>';
    return h;
  }
  function gridHTML(c, pr, arr) {
    return '<p class="cnote">Tap to tick one. Hold to tick everything up to it.</p><div class="epgrid">' + arr.map(function (x, i) {
      var d = cs.isDone(c.id, x.id), lab = epLabel(x, i);
      return '<button type="button" class="' + (d ? 'd' : '') + (i === pr.notch ? ' n' : '') + (c.pins[x.id] ? ' p' : '') + '" data-act="ep-tick" data-hold="upto" data-id="' + esc(c.id) + '" data-v="' + esc(x.id) + '" data-i="' + i + '" aria-pressed="' + d + '" aria-label="' + esc(lab + ': ' + shortTitle(x.title)) + '">' + esc(lab) + '</button>';
    }).join('') + '</div>';
  }
  function examHTML() {
    var td = cs.today(), days = cs.daysLeft(), past = cs.examPast(), max = Math.max.apply(null, td.week.concat([1]));
    return '<div class="exam"><div class="big mono"><small>' + esc(past ? goalName() : 'Days to ' + goalName()) + '</small>' + (past ? '✓' : days) + '</div><div class="nums mono">' +
      '<p><b>' + esc(DAYS[Courses.exam().getDay()].slice(0, 3) + ' ' + shortDay(Courses.exam().getTime())) + '</b> · ' + td.left + ' left</p>' +
      '<p>' + (past ? '<b>Date passed. Tap Goal to set a new one.</b>' : !td.left ? '<b>Every course done.</b>' : td.perDay ? '<b>' + esc(Courses.perDay(td.perDay)) + '</b> to finish in time' : '<b>It\'s today. Good luck.</b>') + '</p>' +
      '<p>Today <b>' + td.n + (td.secs ? ' · ' + Math.round(td.secs / 60) + ' min' : '') + '</b> · this week <b>' + td.weekN + '</b></p>' +
      '<div class="week" role="img" aria-label="Episodes ticked each day, last 7 days: ' + td.week.join(', ') + '">' + td.week.map(function (n) { return '<i class="' + (n ? '' : 'z') + '" style="height:' + (n ? Math.max(15, Math.round(n / max * 100)) : 8) + '%"></i>'; }).join('') + '</div>' +
      '</div></div>';
  }
  // The goal the pace counts down to: Step 2 CK on its day (Courses.EXAM) unless Mo changes it (prefs.goal)
  function goalName() { return (prefs.goal && prefs.goal.name) || 'Step 2 CK'; }
  function applyGoal() { var g = prefs.goal, d = g && g.date && /^\d{4}-\d\d-\d\d$/.test(g.date) ? new Date(+g.date.slice(0, 4), +g.date.slice(5, 7) - 1, +g.date.slice(8, 10)) : null; Courses.setExam(d); }
  function isoOf(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function goalISO() { return isoOf(Courses.exam()); }
  function todayISO() { return isoOf(new Date()); }
  function longDay(d) { return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }
  // Step 2 CK has moved: an early default said 30 Nov 2026, then it was 22 Dec 2026, and now it is Courses.EXAM. A
  // Step 2 goal saved on one of the old days moves to the real one. It is Shelf's own fix, not Mo's change, so it does
  // not get the time of now: its time is the goal's old time plus one. That is later than the copy it fixed, and than
  // any copy of it another device still holds, so the new day wins on every device, and two devices that fix the same
  // copy end the same. Anything Mo sets by hand later still wins. It runs at start and on every copy sync brings in
  // (adoptPrefs), so a copy with the old day and a later time cannot bring the old day back. True when it moved one.
  var GOAL_OLD_DAYS = ['2026-11-30', '2026-12-22'];
  function moveOldGoal() {
    var g = prefs.goal, real = isoOf(Courses.EXAM);
    if (!g || typeof g !== 'object' || g.date === real || GOAL_OLD_DAYS.indexOf(g.date) < 0 || !/step\s*2/i.test(g.name || '')) return false;
    g.date = real;
    prefs.at = prefs.at && typeof prefs.at === 'object' ? prefs.at : {};
    prefs.at.goal = (+prefs.at.goal || 0) + 1;
    return true;
  }
  // Pace: everything with numbers lives here, one tap away from Courses
  function leftSecs(c) { return cs.items(c.id).reduce(function (a, x) { return a + (cs.isDone(c.id, x.id) ? 0 : x.dur || 0); }, 0); }
  function hrs(sec) { var h = sec / 3600; return h >= 10 ? Math.round(h) + ' h' : h >= 1 ? (Math.round(h * 10) / 10) + ' h' : Math.max(1, Math.round(sec / 60)) + ' min'; }
  function paceHTML() {
    var h = '<button type="button" class="goal" data-act="edit-goal"><span><small>Goal</small><b>' + esc(goalName()) + '</b> · ' + esc(shortDay(Courses.exam().getTime())) + '</span><span class="mono">Edit</span></button>' + examHTML(), open = cs.list().filter(function (c) { var pr = cs.progress(c.id); return pr.total && pr.state !== 'done'; }), tot = 0, tsec = 0;
    h += '<ul class="plist">' + open.map(function (c) {
      var pr = cs.progress(c.id), pc = cs.pace(c.id), left = pr.total - pr.done, sec = leftSecs(c); tot += left; tsec += sec;
      var late = pc && pc.finishBy && pc.finishBy > Courses.exam().getTime();
      return '<li><b>' + esc(c.name) + '</b><span class="mono">' + left + ' left' + (sec ? ' · ' + hrs(sec) : '') + (pc && pc.perDay ? ' · ' + esc(Courses.perDay(pc.perDay)) : '') +
        (pc && pc.finishBy ? '<br><span' + (late ? ' class="late"' : '') + '>done ' + esc(shortDay(pc.finishBy)) + ' at this week\'s pace</span>' : '') + '</span></li>';
    }).join('');
    var td = cs.today();
    if (open.length > 1) h += '<li class="tot"><b>All</b><span class="mono">' + tot + ' left' + (tsec ? ' · ' + hrs(tsec) : '') + (td.perDay ? ' · ' + esc(Courses.perDay(td.perDay)) : '') + '</span></li>';
    return h + '</ul>';
  }
  function paceText() {
    var d = new Date(), days = cs.daysLeft(), td = cs.today(), lines = [];
    lines.push('My study plan, from my Shelf app (' + longDay(d) + ').');
    lines.push(cs.examPast() ? 'My goal, ' + goalName() + ', was on ' + longDay(Courses.exam()) + '.' : 'Goal: ' + goalName() + ' on ' + longDay(Courses.exam()) + ', ' + days + (days === 1 ? ' day' : ' days') + ' from today.');
    lines.push('Video courses (YouTube playlists):');
    cs.list().forEach(function (c) {
      var pr = cs.progress(c.id); if (!pr.total) return;
      var sec = leftSecs(c);
      lines.push('- ' + c.name + (c.channel ? ' (' + c.channel + ')' : '') + ': ' + pr.done + ' of ' + pr.total + ' watched' + (pr.state === 'done' ? ' (done)' : ', ' + (pr.total - pr.done) + ' left' + (sec ? ', about ' + hrs(sec) + ' of video' : '')));
    });
    lines.push('Watched today: ' + td.n + '. Last 7 days: ' + td.weekN + '.');
    lines.push('Work out how many videos a day I need to finish before ' + goalName() + ', which order to do the courses in, and a simple week-by-week schedule that leaves the last week for review. Keep it short.');
    return lines.join('\n');
  }
  function courseGroups(list) {
    var groups = { go: [], new: [], done: [] }, h = '';
    list.forEach(function (c) { var s = cs.progress(c.id).state; (groups[s === 'empty' ? (c.touched || c.seed ? 'go' : 'new') : s] || groups.new).push(c); });
    groups.go.sort(function (a, b) { return (b.touched || 0) - (a.touched || 0); });
    ['go', 'new', 'done'].forEach(function (g) {
      if (groups[g].length) h += '<div class="cgroup g-' + g + '">' + groups[g].map(courseRow).join('') + '</div>';
    });
    return h;
  }
  function coursesPage(v) {
    var sec = lib.section(v.id) || lib.sections()[0], all = cs.list().filter(function (c) { return courseSec(c) === sec.id; }), h = '';
    var chans = {}; all.forEach(function (c) { if (c.channel) chans[c.channel] = 1; });
    var who = Object.keys(chans).length === 1 ? Object.keys(chans)[0] : sec.name;
    h += topHTML(bandClass(sec.id), 'Courses', esc(who) + ' · ' + all.length + (all.length === 1 ? ' course' : ' courses'),
      ib('open-marks', null, I.mark, 'Marks') + ib('add-course', sec.id, I.plus, 'Add a playlist') + (cs.list().length || cs.misses.length ? ib('courses-edit', null, cEdit ? I.check : I.dots, cEdit ? 'Done removing' : 'Remove courses', cEdit) : ''));
    if (cEdit) h += '<p class="pnote">Tap × to remove a course, twice to be sure. Its ticks come back if you add it again. Tap ✓ at the top when done.</p>';
    if (cs.list().length && !cEdit) h += '<button type="button" class="more" data-act="open-pace"><span>Pace</span><span class="mono">' + (cs.examPast() ? 'what\'s left' : cs.daysLeft() + ' days to ' + esc(goalName())) + ' ›</span></button>';
    if (!feedsOn && !prefs.apiKey) h += '<p class="pnote">Episodes load in the Shelf app on your iPhone.</p>';
    h += courseGroups(all);
    if (!all.length) h += '<p class="pnote">No courses yet. Add a playlist and Shelf ticks it episode by episode.</p>';
    // A Mehlman playlist Shelf couldn't find on its own: one quiet line that adds it
    if (sec.id === Courses.SEED.section) cs.misses.forEach(function (m) {
      var mb = '<button type="button" class="more quiet" data-act="add-course" data-id="' + esc(sec.id) + '" data-fix="' + esc(m.name) + '"><span>' + esc(m.name) + ' · not found</span><span class="mono">+ Add playlist</span></button>';
      h += cEdit ? '<div class="irow">' + mb + ib('miss-drop', m.name, I.x, 'Hide ' + m.name) + '</div>' : mb;
    });
    // Courses kept in other sections follow under their own band colour
    lib.sections().forEach(function (o) {
      if (o.id === sec.id) return;
      var mine = cs.list().filter(function (c) { return courseSec(c) === o.id; });
      if (mine.length) h += '<h2 class="subh band ' + bandClass(o.id) + '"><span>' + esc(o.name) + '</span><span class="mono">' + mine.length + '</span></h2><div class="cgroup">' + mine.map(courseRow).join('') + '</div>';
    });
    h += '<button type="button" class="more" data-act="add-course" data-id="' + esc(sec.id) + '"><span>+ Add a playlist</span><span class="mono">a link, or type a name</span></button>';
    return h;
  }
  function courseSec(c) { return lib.section(c.section) ? c.section : lib.sections()[0].id; }
  function openCourses(secId) { cEdit = false; push({ name: 'courses', id: secId || 'med' }); }
  // Re-render without losing what's being typed in a Set place box
  function keepTyping(fn) {
    var a = document.activeElement, id = a && a.id && /^(pl-|sq$)/.test(a.id) ? a.id : null, val = id ? a.value : '', sel = id ? [a.selectionStart, a.selectionEnd] : null;
    var sq = $('#sq'), sqVal = sq ? sq.value : null;
    fn();
    // The Search box keeps what's typed even when it isn't focused
    var sq2 = $('#sq'); if (sq2 && sqVal !== null && sq2.value !== sqVal) sq2.value = sqVal;
    if (id) { var n = document.getElementById(id); if (n) { n.value = val; try { n.focus({ preventScroll: true }); if (sel && sel[0] != null) n.setSelectionRange(sel[0], sel[1]); } catch (e) {} } }
  }
  function syncCourses(force) {
    if (!cs || !(feedsOn || prefs.apiKey)) return Promise.resolve();
    return (feedsOn ? cs.seed() : Promise.resolve()).then(function () { return cs.loadAll(force, function () { renderSoon(); }); }).then(function () { renderSoon(); updateDot(); });
  }
  // Tick (or untick) one episode; the video's own saved spot agrees
  function setTick(cid, vid, on) {
    cs.tick(cid, vid, on);
    var v = videos[vid];
    if (v && on && !v.done) { v.done = true; v.updated = Date.now(); saveVideos(); }
    else if (v && !on && v.done) { v.done = false; if (v.dur && v.t >= v.dur - 20) v.t = 0; v.updated = Date.now(); saveVideos(); } // keeps a half-watched spot
    renderAll();
  }
  function playEp(cid, vid) {
    var c = cs.get(cid), x = c && cs.items(cid).filter(function (y) { return y.id === vid; })[0];
    if (!x) return;
    var src = lib.sources().filter(function (s) { return c.channel && s.name.toLowerCase() === c.channel.toLowerCase(); })[0];
    cs.touch(cid);
    openVideo({ id: vid, title: x.title, author: c.channel || '', channelId: src ? src.id : '', section: c.section, dur: x.dur });
  }
  function holdAct(el) {
    var cid = el.getAttribute('data-id'), vid = el.getAttribute('data-v'), i = +el.getAttribute('data-i'), c = cs.get(cid);
    if (!c) return;
    var arr = cs.items(cid), x = arr[i], lab = x ? epLabel(x, i) : '';
    try { navigator.vibrate && navigator.vibrate(12); } catch (e) {}
    if (el.getAttribute('data-hold') === 'upto') {
      var before = cs.tickUpTo(cid, i);
      renderAll();
      toast('Ticked everything up to ' + lab + ' (' + (i + 1) + ' of ' + arr.length + ').', '', { label: 'Undo', fn: function () { cs.restore(cid, before); renderAll(); } });
    } else {
      var on = !c.pins[vid];
      cs.pin(cid, vid, on); renderAll();
      toast(on ? 'Pinned ‼ ' + lab + '. It stays on ' + c.name + '\'s row.' : 'Unpinned ' + lab + '.');
    }
  }
  // Press and hold: 'upto' on a tick, 'pin' on a title
  var cHoldT = null, cHoldXY = null, cHeld = false, cSwallowUntil = 0;
  document.addEventListener('pointerdown', function (e) {
    var el = e.target.closest && e.target.closest('[data-hold]'); if (!el) return;
    cHoldXY = [e.clientX, e.clientY]; cHeld = false; clearTimeout(cHoldT);
    cHoldT = setTimeout(function () { cHeld = true; cSwallowUntil = Date.now() + 1500; holdAct(el); }, 600);
  });
  document.addEventListener('pointermove', function (e) { if (cHoldXY && Math.abs(e.clientX - cHoldXY[0]) + Math.abs(e.clientY - cHoldXY[1]) > 12) clearTimeout(cHoldT); });
  ['pointerup', 'pointercancel'].forEach(function (t) { document.addEventListener(t, function () { clearTimeout(cHoldT); cHoldXY = null; if (cHeld) { cHeld = false; cSwallowUntil = Date.now() + 450; } }); });
  document.addEventListener('contextmenu', function (e) { if (e.target.closest && e.target.closest('[data-hold]')) e.preventDefault(); });
  // Set place: an episode number from the titles
  document.addEventListener('submit', function (e) {
    var f = e.target.closest && e.target.closest('.cplace'); if (!f) return;
    e.preventDefault();
    var cid = f.getAttribute('data-id'), c = cs.get(cid), n = parseInt(f.querySelector('input').value, 10);
    if (!c || !n) { toast('Type a number: the episode № from the title, or how many videos in you are.', 'warn'); return; }
    var hits = cs.findNumber(cid, n), arr = cs.items(cid), numbered = arr.some(function (x) { return x.n != null; });
    function tickTo(i, said) {
      var before = cs.tickUpTo(cid, i);
      cplace[cid] = false; cwin[cid] = null;
      renderAll();
      toast(said + ' Ticked everything up to it.', '', { label: 'Undo', fn: function () { cs.restore(cid, before); renderAll(); } });
    }
    if (hits.length) return tickTo(hits[0], n + ' is ' + (hits[0] + 1) + ' of ' + arr.length + (hits.length > 1 ? ' (first of ' + hits.length + ')' : '') + '.');
    if (n > arr.length) { toast('No episode ' + n + ' in ' + c.name + ', and it has only ' + arr.length + ' videos.', 'warn'); return; }
    // Titles without numbers: the number is how many videos in
    if (!numbered) return tickTo(n - 1, 'Video ' + n + ' of ' + arr.length + '.');
    // Numbered titles but no match: could be a typo, so ask before ticking by count
    toast('No episode ' + n + ' in ' + c.name + '. Meant the first ' + n + ' videos?', 'warn', { label: 'Tick ' + n, fn: function () { tickTo(n - 1, 'Video ' + n + ' of ' + arr.length + '.'); } });
  });

  // URL: play (or add) whatever YouTube link goes in the box
  $('#urlForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var t = $('#urlInput').value.trim();
    if (!t) { $('#urlMsg').textContent = 'Paste a YouTube link first.'; $('#urlMsg').className = 'msgline err'; return; }
    if (!isLinkish(t)) { $('#urlMsg').textContent = "That isn't a YouTube link. It should start with youtube.com or youtu.be."; $('#urlMsg').className = 'msgline err'; return; }
    $('#urlDlg').close(); handleText(t);
  });
  // Edit the goal: a name and a date
  $('#goalForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var name = $('#goalName').value.trim().slice(0, 40), date = $('#goalDate').value;
    if (!name) { $('#goalMsg').textContent = 'Give it a name, like Step 2 CK or Paeds rotation.'; $('#goalMsg').className = 'msgline err'; return; }
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) { $('#goalMsg').textContent = 'Pick a date.'; $('#goalMsg').className = 'msgline err'; return; }
    if (date < todayISO()) { $('#goalMsg').textContent = 'That date has passed. Pick today or later.'; $('#goalMsg').className = 'msgline err'; return; }
    prefs.goal = { name: name, date: date }; savePrefs(); applyGoal();
    $('#goalDlg').close(); renderAll();
    $('#paceBody').innerHTML = paceHTML(); openDlg($('#paceDlg'));
    toast(cs.examPast() ? 'Goal saved.' : 'Goal saved: ' + cs.daysLeft() + ' days to ' + name + '.');
  });

  // Add a course
  var cAddSec = 'med', cFix = null, cAdding = false, chanLists = null;
  function openCourseAdd(prefill, secId, fixName) {
    cFix = fixName || null;
    var secs = lib.sections();
    cAddSec = secId && lib.section(secId) ? secId : lib.section('med') ? 'med' : secs[0].id;
    $('#courseSec').innerHTML = secs.map(function (s) { return '<button type="button" data-act="course-sec" data-id="' + esc(s.id) + '" aria-pressed="' + (s.id === cAddSec) + '">' + esc(s.name) + '</button>'; }).join('');
    $('#courseInput').value = prefill || '';
    $('#courseName').value = fixName || ''; $('#courseName').removeAttribute('data-auto');
    $('#courseMsg').textContent = feedsOn || prefs.apiKey ? '' : 'Adding courses works in the Shelf app on your iPhone.';
    $('#courseMsg').className = 'msgline';
    $('#courseH').textContent = fixName ? 'Find ' + fixName : 'Add a course';
    openDlg($('#courseDlg'));
    renderCoursePicks();
    if (feedsOn && !chanLists) cs.channelPlaylists(Courses.SEED.channel).then(function (l) { chanLists = l; renderCoursePicks(); }, function () {});
    if (!prefill && !isPhone) setTimeout(function () { $('#courseInput').focus(); }, 50);
  }
  function renderCoursePicks() {
    var q = $('#courseInput').value.trim().toLowerCase(), box = $('#coursePicks');
    if (!chanLists || Courses.playlistId(q) || /^https?:|youtu/.test(q)) { box.innerHTML = ''; return; }
    var have = {}; cs.list().forEach(function (c) { have[c.id] = 1; });
    var words = q.split(/\s+/).filter(Boolean);
    var hits = chanLists.filter(function (p) { var t = p.title.toLowerCase(); return !have[p.id] && words.every(function (w) { return t.indexOf(w) >= 0; }); });
    box.innerHTML = (hits.length ? '<span class="small">' + (q ? 'Mehlman playlists matching "' + esc(q) + '"' : 'From Mehlman Medical (type to narrow)') + '</span>' : q ? '<span class="small">No Mehlman playlist matches "' + esc(q) + '". Paste a link instead.</span>' : '') +
      hits.slice(0, 4).map(function (p) { return '<button type="button" data-act="course-pick" data-pl="' + esc(p.id) + '" data-t="' + esc(p.title) + '" aria-pressed="false"><span>' + esc(p.title) + '</span><span class="mono">' + (p.count || '') + '</span></button>'; }).join('') +
      (hits.length > 4 ? '<span class="small">+ ' + (hits.length - 4) + ' more. Type to narrow.</span>' : '');
  }
  $('#courseInput').addEventListener('input', renderCoursePicks);
  $('#courseName').addEventListener('input', function () { this.removeAttribute('data-auto'); });
  $('#courseForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (cAdding) return;
    var val = $('#courseInput').value.trim(), msg = $('#courseMsg'), name = $('#courseName').value.trim();
    var pid = Courses.playlistId(val);
    if (!pid && chanLists && val) {
      var only = Array.prototype.map.call(document.querySelectorAll('#coursePicks [data-pl]'), function (b) { return b.getAttribute('data-pl'); });
      if (only.length === 1) pid = only[0];
    }
    if (!pid) { msg.textContent = val ? "That's not a playlist link. It should contain list=." : 'Paste a playlist link first.'; msg.className = 'msgline err'; return; }
    cAdding = true; msg.textContent = 'Looking it up…'; msg.className = 'msgline'; $('#courseGo').disabled = true;
    var fromChan = chanLists && chanLists.some(function (p) { return p.id === pid; });
    cs.add(pid, { name: name || cFix || '', section: cAddSec, channel: fromChan ? 'Mehlman Medical' : '' }).then(function (c) {
      cAdding = false; $('#courseGo').disabled = false;
      if (cFix) cs.fixMiss(cFix, c);
      var pr = cs.progress(c.id);
      msg.textContent = 'Added ' + c.name + ' · ' + pr.total + ' videos' + (pr.hours ? ' · ' + pr.hours : '') + '.'; msg.className = 'msgline ok';
      openC = c.id; cplace[c.id] = pr.total > 0; renderAll(); updateDot();
      setTimeout(function () {
        if ($('#courseDlg').open) $('#courseDlg').close();
        // Straight to the new course, asking how far in you already are
        var v = stack[stack.length - 1], sid = c.section || cAddSec || 'med';
        if (!v || v.name !== 'courses' || (v.id && v.id !== sid)) openTab({ name: 'courses', id: sid });
        var tries = 0;
        (function focusRow() {
          var row = document.getElementById('pl-' + c.id);
          if (row && row.offsetParent) { row.scrollIntoView({ block: 'center' }); row.focus({ preventScroll: true }); }
          else if (++tries < 20) setTimeout(focusRow, 100);
        })();
      }, 900);
    }, function (err) {
      cAdding = false; $('#courseGo').disabled = false;
      msg.textContent = (err && err.message) || "Couldn't add that."; msg.className = 'msgline err';
    });
  });

  // In the player: which course this video is in, and what's next
  function courseOf(vid) { return cs ? cs.where(vid) : null; }
  function courseTag(vid) {
    var w = courseOf(vid); if (!w) return '';
    return w.course.name.toUpperCase() + ' · ' + (w.i + 1) + ' OF ' + cs.items(w.course.id).length;
  }
  function renderPlayerCourse(vid) {
    var w = courseOf(vid), box = $('#vCourse');
    if (!w) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = rulerHTML(w.course, cs.progress(w.course.id), cs.items(w.course.id));
  }
  // Playlists (not courses) play on in order, like YouTube's playlist mode. Shelf keeps the last few opened
  // playlists' video order so a video started from one knows what comes next, even after a restart.
  var PLQ_KEY = 'shelf.plq', plq = load(PLQ_KEY, {});
  function rememberPl(v) {
    if (!v.list || !v.list.length) return;
    plq[v.id] = { title: v.title || 'Playlist', at: Date.now(), items: v.list.map(function (x) { return { id: x.id, title: x.title || '', dur: x.dur || 0 }; }) };
    var ids = Object.keys(plq).sort(function (a, b) { return plq[b].at - plq[a].at; });
    ids.slice(6).forEach(function (k) { delete plq[k]; });
    store(PLQ_KEY, plq);
  }
  function plOf(vid) {
    if (courseOf(vid)) return null;
    var v = videos[vid], p = v && v.list && plq[v.list];
    if (!p) return null;
    for (var i = 0; i < p.items.length; i++) if (p.items[i].id === vid) return { id: v.list, pl: p, i: i };
    return null;
  }
  function plNext(w) { var k = w.i + 1; return k < w.pl.items.length ? { x: w.pl.items[k], i: k } : null; }
  function playPl(pid, vid) {
    var p = plq[pid], x = p && p.items.filter(function (y) { return y.id === vid; })[0];
    if (!x) return;
    p.at = Date.now(); store(PLQ_KEY, plq);
    openVideo({ id: vid, title: x.title, dur: x.dur, list: pid });
  }
  // The 5-second "Plays in" countdown under Next up; any other video, Stop or a closed player ends it
  function countdown(box, go) {
    var left = 5, vid = current;
    var step = function () {
      var cdn = $('#vNext .cdn');
      if (current !== vid || !cdn || box.hidden) return;
      if (document.visibilityState !== 'visible') { nextTimer = setTimeout(step, 1000); return; }
      if (--left <= 0) { go(); return; }
      cdn.textContent = 'Plays in ' + left + ' s'; nextTimer = setTimeout(step, 1000);
    };
    nextTimer = setTimeout(step, 1000);
  }
  function showPlNext(w) {
    var n = plNext(w), box = $('#vNext'), auto = prefs.autoNext !== false && n && document.visibilityState === 'visible';
    clearTimeout(nextTimer);
    if (n) box.innerHTML = '<small>Next up · ' + esc(w.pl.title) + ' · ' + (n.i + 1) + ' of ' + w.pl.items.length + '</small><b>' + esc(n.x.title || 'Next video') + (n.x.dur ? ' · ' + Core.fmt(n.x.dur) : '') + '</b>' +
      '<span class="cdn">' + (auto ? 'Plays in 5 s' : '') + '</span>' +
      '<div class="twin"><button type="button" class="act solid" data-act="pl-play" data-id="' + esc(w.id) + '" data-v="' + esc(n.x.id) + '"><span>Play next</span>' + I.play + '</button>' +
      (auto ? '<button type="button" class="act" data-act="next-cancel">Stop</button>' : '<button type="button" class="act" data-act="close-video">Done for now</button>') + '</div>' +
      '<button type="button" class="auto" data-act="auto-toggle">Autoplay next: ' + (prefs.autoNext === false ? 'off' : 'on') + '</button>';
    else box.innerHTML = '<small>' + esc(w.pl.title) + '</small><b>End of the playlist</b><div class="twin"><button type="button" class="act solid" data-act="close-video">Done</button></div>';
    box.hidden = false;
    $('#vNextBtn').hidden = true;
    try { box.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }); } catch (e) {}
    if (auto) countdown(box, function () { playPl(w.id, n.x.id); });
  }
  // The next unticked episode after position i (or the first gap earlier on)
  function nextAfter(c, i) {
    var arr = cs.items(c.id);
    for (var k = i + 1; k < arr.length; k++) if (!cs.isDone(c.id, arr[k].id)) return { x: arr[k], i: k };
    for (var j = 0; j < arr.length; j++) if (j !== i && !cs.isDone(c.id, arr[j].id)) return { x: arr[j], i: j };
    return null;
  }
  // In the player: "Next: 1123 ▶" beside Mark, inside a course
  function renderNextBtn(vid) {
    var w = courseOf(vid), n = w && nextAfter(w.course, w.i), b = $('#vNextBtn'), p = !w && plOf(vid), pn = p && plNext(p);
    b.hidden = !n && !pn; layoutTwin();
    if (pn) {
      b.setAttribute('data-act', 'pl-play'); b.setAttribute('data-id', p.id); b.setAttribute('data-v', pn.x.id);
      b.innerHTML = '<span>Next: ' + (pn.i + 1) + ' of ' + p.pl.items.length + '</span>' + I.play;
      b.setAttribute('aria-label', 'Play next in ' + p.pl.title + ': ' + (pn.x.title || 'next video'));
      return;
    }
    if (!n) return;
    b.setAttribute('data-act', 'ep-play'); b.setAttribute('data-id', w.course.id); b.setAttribute('data-v', n.x.id);
    b.innerHTML = '<span>Next: ' + esc(epLabel(n.x, n.i)) + '</span>' + I.play;
    b.setAttribute('aria-label', 'Play next: ' + epLabel(n.x, n.i) + ' ' + shortTitle(n.x.title));
  }
  function showNextUp(w) {
    var c = w.course, n = nextAfter(c, w.i), box = $('#vNext'), pr = cs.progress(c.id), auto = prefs.autoNext !== false && n && document.visibilityState === 'visible';
    clearTimeout(nextTimer);
    if (n) box.innerHTML = '<small>Next up · ' + esc(c.name) + '</small><b>' + esc(epLabel(n.x, n.i)) + ' · ' + esc(shortTitle(n.x.title)) + (n.x.dur ? ' · ' + Core.fmt(n.x.dur) : '') + '</b>' +
      '<span class="cdn">' + (auto ? 'Plays in 5 s' : '') + '</span>' +
      '<div class="twin"><button type="button" class="act solid" data-act="ep-play" data-id="' + esc(c.id) + '" data-v="' + esc(n.x.id) + '"><span>Play next</span>' + I.play + '</button>' +
      (auto ? '<button type="button" class="act" data-act="next-cancel">Stop</button>' : '<button type="button" class="act" data-act="close-video">Done for now</button>') + '</div>' +
      '<button type="button" class="auto" data-act="auto-toggle">Autoplay next: ' + (prefs.autoNext === false ? 'off' : 'on') + '</button>';
    else box.innerHTML = '<small>' + esc(c.name) + '</small><b>Course done · ' + pr.done + '/' + pr.total + '</b><div class="twin"><button type="button" class="act solid" data-act="course-back" data-id="' + esc(c.section || 'med') + '">Back to courses</button></div>';
    box.hidden = false;
    $('#vNextBtn').hidden = true;
    renderPlayerCourse(w.course.id && cs.items(c.id)[w.i] ? cs.items(c.id)[w.i].id : '');
    try { box.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }); } catch (e) {}
    // A question-bank session flows on: the next one starts after a 5-second countdown (Stop, or turn it off)
    if (auto) countdown(box, function () { playEp(c.id, n.x.id); });
  }

  // ---------- Apple Watch ----------
  // The watch shows what Home shows and controls what plays here (ios/App/App/ShelfWatch.swift on the phone,
  // ios/App/ShelfWatch on the watch, the shared shapes in ios/ShelfWatchKit). The page sends a snapshot when
  // anything changes and "now" while something plays; the watch's taps come back as commands, each answered once.
  var watch = { on: false, installed: false, reachable: false, last: '', lastNow: '', snapT: null, nowT: null, nowAt: 0, done: {}, at: 0, heard: 0 };
  function watchEntry(e, extra) {
    if (!e) return null;
    var p = prog(e) || {}, out = { type: e.type, key: e.key, title: e.title || (e.type === 'video' ? 'YouTube video' : 'Episode'), srcName: e.srcName || '', src: e.src || '',
      dur: Math.round(p.dur || e.dur || 0), t: Math.round(p.t || 0), done: !!p.done, isNew: isNew(e), section: e.section || '' };
    if (e.type === 'audio') { out.url = e.url || (arec[e.key] && arec[e.key].url) || ''; out.image = e.image || (arec[e.key] && arec[e.key].image) || ''; out.rate = podRate(e.key); }
    if (e.list) out.list = e.list;
    return Object.assign(out, extra || {});
  }
  function watchCourseEntry(c, x, i) {
    return { type: 'video', key: x.id, title: x.title || 'Episode', srcName: c.channel || c.name, src: '', dur: Math.round(x.dur || (videos[x.id] && videos[x.id].dur) || 0),
      t: Math.round((videos[x.id] && videos[x.id].t) || 0), done: cs.isDone(c.id, x.id), isNew: false, section: c.section || 'med', course: c.id, label: epLabel(x, i), short: shortTitle(x.title) };
  }
  function watchSnap() {
    var pk = pickState(), night = isNight(), pick = [];
    var wly = pk.ly;
    if (wly && !(Native.yt && ytOut)) {
      var lyDone = wly.pct != null && wly.pct >= 97;
      pick.push({ kind: 'lastyt', entry: { type: 'video', key: wly.id, title: wly.title || 'YouTube video', srcName: wly.author || '', src: '', dur: Math.round(wly.dur || 0),
        t: lyDone ? 0 : Math.round(wly.t || 0), done: lyDone, isNew: false, section: '', about: wly.exact === false } });
    }
    // The watch app knows these kinds: the Sleep row goes as 'bedtime', the Entertainment row as 'continue'
    if (pk.rows[0].e) pick.push({ kind: 'bedtime', entry: watchEntry(pk.rows[0].e) });
    if (pk.rows[1].e) pick.push({ kind: 'continue', entry: watchEntry(pk.rows[1].e) });
    if (pk.nx) pick.push({ kind: 'upnext', label: pk.nc.name + ' · ' + (pk.ni + 1) + ' of ' + pk.npr.total, entry: watchCourseEntry(pk.nc, pk.nx, pk.ni) });
    var sections = daySections().map(function (sec) {
      var br = bandRows(sec.id, 6), fresh = br.fresh, items = br.rows.map(function (e) { return watchEntry(e); });
      return { id: sec.id, name: sec.name, newCount: fresh.length, more: br.rest, items: items,
        channels: visSources(sec.id).filter(function (x) { return !brokenDup(x); }).map(function (x) { return { id: x.id, name: x.name, podcast: x.type === 'podcast', newCount: srcNewCount(x.id) }; }) };
    });
    var loose = Object.keys(videos).map(function (id) { return entryFromVideo(videos[id]); }).filter(function (e) { return !e.section && !isDoneE(e) && !twinOf(videos[e.key]); })
      .sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
    if (loose.length) sections.push({ id: '_pasted', name: 'Pasted', newCount: 0, more: Math.max(0, loose.length - 6), items: loose.slice(0, 6).map(function (e) { return watchEntry(e); }), channels: [] });
    var courses = cs ? cs.list().map(function (c) {
      var pr = cs.progress(c.id) || { total: 0, done: 0, state: 'empty' }, nx = pr.next ? watchCourseEntry(c, pr.next, pr.notch) : null;
      // ticks: one character per episode ("1" ticked), for the watch's ruler
      var tk = cs.items(c.id).map(function (x) { return cs.isDone(c.id, x.id) ? '1' : '0'; }).join('');
      return { id: c.id, name: c.name, done: pr.done, total: pr.total, state: pr.state, next: nx, notch: pr.notch, ticks: tk, touched: c.touched || 0, section: c.section || 'med' };
    }).sort(function (a, b) { return (b.state === 'go') - (a.state === 'go') || b.touched - a.touched; }) : [];
    var td = cs ? cs.today() : null, days = cs ? cs.daysLeft() : 0;
    return {
      v: 1, at: Date.now(), build: (document.querySelector('meta[name="build"]') || {}).content || '',
      night: night, visible: document.visibilityState === 'visible',
      now: watchNowState(), pick: pick, sections: sections, courses: courses,
      step2: cs ? { goal: goalName(), date: goalISO(), days: days, past: cs.examPast(), today: td.n, todayMins: Math.round(td.secs / 60), left: td.left, perDay: Math.round((td.perDay || 0) * 10) / 10, week: td.week } : null,
      rates: { video: VRATES, audio: RATES }, presets: SleepTimer.PRESETS, autoNext: prefs.autoNext !== false, ai: !!(aiOn() && aiKey)
    };
  }
  // What plays on the phone now (the open video comes first; else the podcast player)
  function watchNowState() {
    if (current && videos[current]) {
      var v = videos[current], t = v.t || 0, d = v.dur || 0, st = -1, w = courseOf(current), p = !w && plOf(current), n = w ? nextAfter(w.course, w.i) : p ? plNext(p) : null;
      try { if (player && playerReady) { t = player.getCurrentTime() || t; d = player.getDuration() || d; st = player.getPlayerState(); } } catch (e) {}
      var nxt = n ? (w ? { label: epLabel(n.x, n.i), title: shortTitle(n.x.title), key: n.x.id, course: w.course.id } : { label: (n.i + 1) + ' of ' + p.pl.items.length, title: n.x.title || '', key: n.x.id, list: p.id }) : null;
      return { kind: 'video', key: v.id, title: v.title || 'YouTube video', tag: courseTag(v.id) || v.author || '', t: Math.round(t * 10) / 10, dur: Math.round(d), playing: st === 1,
        buffering: st === 3 || (st === -1 && !sawPlaying), ended: st === 0, autoNext: prefs.autoNext !== false, rate: wantRate, timer: watchTimer(vTimer), next: nxt, notes: !!(ai && ai.get(v.id, 'summary')), at: Date.now() };
    }
    var es = engine && engine.state(), ep = es && es.episode;
    if (ep) return { kind: 'audio', key: ep.guid, title: ep.title || 'Episode', tag: ep.podcast || '', t: Math.round(es.t * 10) / 10, dur: Math.round(es.dur || 0), playing: es.playing,
      buffering: false, rate: es.rate, timer: watchTimer(es.timer), next: null, notes: false, message: es.message || '', url: ep.url || '', image: ep.image || '', at: Date.now() };
    return null;
  }
  function watchTimer(t) { return t ? (t.mode === 'end' ? { mode: 'end' } : { mode: 'min', minutes: t.minutes, endsAt: t.endsAt }) : null; }
  // A snapshot goes when something changed (at most every 0.8 s); "now" goes at once on a change, and every 5 s while playing
  function watchSoon() { if (!watch || !watch.on || !watch.installed) return; clearTimeout(watch.snapT); watch.snapT = setTimeout(watchPush, 800); }
  function watchPush() {
    if (!watch.on || !watch.installed) return;
    var snap; try { snap = watchSnap(); watch.err = ''; } catch (e) { watch.err = String((e && e.message) || e); return; }
    var key = JSON.stringify(Object.assign({}, snap, { at: 0, now: snap.now && Object.assign({}, snap.now, { at: 0, t: Math.round(snap.now.t / 30) }) }));
    if (key === watch.last) return;
    watch.last = key; watch.at = Date.now();
    Native.watchSend(snap);
  }
  function watchNowSoon(force) {
    if (!watch || !watch.on || !watch.installed) return;
    clearTimeout(watch.nowT);
    watch.nowT = setTimeout(function () {
      var n = watchNowState(), key = JSON.stringify(n && Object.assign({}, n, { at: 0, t: 0 }));
      if (!force && key === watch.lastNow && Date.now() - watch.nowAt < 5000) return;
      watch.lastNow = key; watch.nowAt = Date.now();
      if (watch.reachable) Native.watchNow({ now: n, at: Date.now() });
      watchSoon();
    }, 150);
  }
  setInterval(function () { if (watch.on && watch.reachable) { var n = watchNowState(); if (n && n.playing) watchNowSoon(true); } }, 5000);

  // ----- Commands from the watch -----
  function watchCmd(item) {
    var id = item && item.id; if (!id || watch.done[id]) return;
    watch.done[id] = Date.now(); watch.heard = Date.now();
    var c; try { c = JSON.parse(item.json || '{}'); } catch (e) { c = {}; }
    // A command that waited for Shelf to open: a play stays good for 15 minutes (tap the iPhone's notification), a tick
    // or a podcast spot for a week, Next for 5 minutes; a remote tap (pause, seek…) only for 10 s, so nothing moves out of the blue later
    var life = c.cmd === 'play' ? 15 * 60000 : c.cmd === 'tick' || c.cmd === 'audioSpot' ? 7 * 864e5 : c.cmd === 'next' ? 5 * 60000 : 10000;
    if (c.at && Date.now() - c.at > life) { Native.watchReply(id, { ok: false, why: 'old' }); return; }
    Promise.resolve().then(function () { return watchDo(c); }).then(function (r) {
      // Shelf is in the background: the iPhone keeps a play (or Next) and shows "Tap to play"; it comes back here when Shelf opens
      if (r && r.why === 'hidden' && (c.cmd === 'play' || c.cmd === 'next')) delete watch.done[id];
      Native.watchReply(id, r || { ok: true });
    }, function (e) { Native.watchReply(id, { ok: false, why: 'error', msg: String((e && e.message) || e) }); })
      .then(function () { watchNowSoon(true); watchSoon(); });
  }
  function watchAfter(ms, fn) { return new Promise(function (res) { setTimeout(function () { res(fn()); }, ms); }); }
  function watchPlaying(kind, key) {
    // Did it really start? (a video needs Shelf on screen; YouTube stops videos in apps in the background)
    return watchAfter(kind === 'video' ? 2500 : 1500, function () {
      var n = watchNowState();
      return n && n.key === key && (n.playing || n.buffering) ? { ok: true, playing: true, now: n } : { ok: false, why: document.visibilityState === 'visible' ? 'stalled' : 'hidden', now: n };
    });
  }
  function watchDo(c) {
    var hidden = document.visibilityState !== 'visible';
    switch (c.cmd) {
      case 'snap': return { ok: true, snap: watchSnap() };
      case 'play': {
        var e = c.entry; if (!e || !e.key) return { ok: false, why: 'missing' };
        if (e.course && cs && cs.get(e.course)) { if (hidden && e.type === 'video') return { ok: false, why: 'hidden' }; playEp(e.course, e.key); return watchPlaying('video', e.key); }
        if (e.type === 'video') {
          if (hidden) return { ok: false, why: 'hidden' };
          var ent = { type: 'video', key: e.key, title: e.title, srcName: e.srcName, src: e.src, section: e.section, dur: e.dur, list: e.list };
          // A video the phone hasn't kept (Last in YouTube) starts from the place the watch was shown, as the phone's own tap does
          var from = c.from != null ? c.from : !videos[e.key] && !e.done && e.t > 0 ? e.t : null;
          if (from != null) openVideo({ id: e.key, t: from, title: e.title, author: e.srcName, channelId: lib.source(e.src) ? e.src : '', section: e.section, dur: e.dur, list: e.list }); else play(ent);
          return watchPlaying('video', e.key);
        }
        if (!e.url && arec[e.key]) e.url = arec[e.key].url;
        if (!e.url) return { ok: false, why: 'nourl' };
        play({ type: 'audio', key: e.key, title: e.title, url: e.url, srcName: e.srcName, src: e.src, image: e.image, dur: e.dur, section: e.section });
        return watchPlaying('audio', e.key);
      }
      case 'toggle': case 'pause': case 'resume': {
        if (current) {
          if (hidden && c.cmd !== 'pause') return { ok: false, why: 'hidden' };
          try { var ps = player.getPlayerState(); if (c.cmd === 'pause' || (c.cmd === 'toggle' && ps === 1)) player.pauseVideo(); else player.playVideo(); } catch (er) {}
          return watchAfter(600, function () { return { ok: true, now: watchNowState() }; });
        }
        if (engine && engine.state().episode) {
          var on = engine.state().playing;
          if (c.cmd === 'pause' ? on : c.cmd === 'resume' ? !on : true) engine.toggle();
          return watchAfter(600, function () { var n = watchNowState(); return c.cmd !== 'pause' && !on && n && !n.playing && hidden ? { ok: false, why: 'hidden', now: n } : { ok: true, now: n }; });
        }
        return { ok: false, why: 'nothing' };
      }
      case 'seek': case 'seekTo': {
        if (current) { try { var to = c.cmd === 'seek' ? player.getCurrentTime() + (+c.by || 0) : +c.t; player.seekTo(Math.max(0, to), true); videoTick(); } catch (er) {} return watchAfter(300, function () { return { ok: true, now: watchNowState() }; }); }
        if (engine && engine.state().episode) { if (c.cmd === 'seek') engine.seekBy(+c.by || 0); else engine.seek(+c.t || 0); return { ok: true, now: watchNowState() }; }
        return { ok: false, why: 'nothing' };
      }
      case 'rate': {
        var r = +c.r; if (!(r > 0)) return { ok: false, why: 'missing' };
        if (current) { setRateFor(current, r); try { player.setPlaybackRate(r); } catch (er) {} videoTick(); return { ok: true, now: watchNowState() }; }
        var ast = engine && engine.state();
        if (ast && ast.episode) { engine.setRate(r); prefs.rates = prefs.rates || {}; prefs.rates[podKey(ast.episode.guid)] = r; savePrefs(); renderAudio(); return { ok: true, now: watchNowState() }; }
        return { ok: false, why: 'nothing' };
      }
      case 'timer': {
        var which = current ? 'v' : engine && engine.state().episode ? 'a' : null;
        if (!which) return { ok: false, why: 'nothing' };
        var m = c.m === 'off' || c.m == null ? null : c.m === 'end' ? 'end' : +c.m, cur = timerFor(which);
        if (m == null) { if (cur) setTimer(which, cur.mode === 'end' ? 'end' : cur.minutes); }  // setTimer toggles a timer that is already on off
        else if (!(cur && (cur.mode === 'end' ? m === 'end' : cur.minutes === m))) setTimer(which, m);
        if (which === 'a') renderAudio();
        return { ok: true, now: watchNowState() };
      }
      case 'mark': {
        if (!current) return { ok: false, why: 'nothing' };
        var mt = c.t != null && +c.t >= 0 ? +c.t : (function () { try { return player.getCurrentTime(); } catch (e) { return 0; } })();
        doMark(mt);
        return { ok: true, t: Math.round(mt) };
      }
      case 'next': {
        if (!current) return { ok: false, why: 'nothing' };
        if (hidden) return { ok: false, why: 'hidden' };
        var w = courseOf(current), pp = !w && plOf(current), n = w ? nextAfter(w.course, w.i) : pp ? plNext(pp) : null;
        if (!n) return { ok: false, why: 'end' };
        if (w) playEp(w.course.id, n.x.id); else playPl(pp.id, n.x.id);
        return watchPlaying('video', n.x.id);
      }
      case 'stop': {
        if (current) closeVideo(true); else if (engine && engine.state().playing) engine.pause();
        return { ok: true, now: watchNowState() };
      }
      case 'tick': {
        if (!cs || !cs.get(c.course)) return { ok: false, why: 'missing' };
        setTick(c.course, c.key, c.on !== false);
        var pr = cs.progress(c.course);
        return { ok: true, done: pr.done, total: pr.total };
      }
      case 'channel': {
        var src = lib.source(c.id); if (!src) return { ok: false, why: 'missing' };
        var go = function () { return { ok: true, items: itemsOf(src).slice(0, 20).map(function (it) { return watchEntry(entryFromItem(src, it)); }), status: lib.status(src.id) || null }; };
        if (!lib.items(src.id).length && feedsOn) return lib.refresh ? Promise.resolve(lib.refresh(src.id)).then(go, go) : go();
        return go();
      }
      case 'section': {
        if (c.id === '_pasted') return { ok: true, items: Object.keys(videos).map(function (id) { return entryFromVideo(videos[id]); }).filter(function (e) { return !e.section && !isDoneE(e) && !twinOf(videos[e.key]); })
          .sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); }).slice(0, 20).map(function (e) { return watchEntry(e); }) };
        if (!lib.section(c.id)) return { ok: false, why: 'missing' };
        var all = startedEntries(c.id).concat(feedEntries(c.id)), sn = {}, list = [];
        all.forEach(function (e) { if (!sn[e.key] && list.length < 20) { sn[e.key] = 1; list.push(watchEntry(e)); } });
        return { ok: true, items: list };
      }
      case 'course': {
        if (!cs || !cs.get(c.id)) return { ok: false, why: 'missing' };
        // A window of episodes: from c.from (default two before your place), c.n of them (default 8)
        var co = cs.get(c.id), arr = cs.items(c.id), pr2 = cs.progress(c.id), cn = Math.max(1, Math.min(40, +c.n || 8)),
          from = c.from != null ? Math.max(0, Math.min(arr.length - 1, +c.from)) : Math.max(0, (pr2.notch < 0 ? arr.length : pr2.notch) - 2);
        return { ok: true, items: arr.slice(from, from + cn).map(function (x, j) { return watchCourseEntry(co, x, from + j); }), from: from, count: arr.length, notch: pr2.notch, done: pr2.done, total: pr2.total };
      }
      case 'twin': {
        var v = videos[c.key] || (c.entry ? twinVideo(c.entry) : null);
        if (!v) return { ok: false, why: 'missing' };
        var tw = twinLook(v);
        if (!tw) return { ok: true, twin: null, why: 'nochannel' };
        return new Promise(function (res) {
          var tries = 0;
          (function wait() {
            if (!tw.busy || tries++ > 24) {
              var ep = tw.r && tw.r.ep, fits = ep && twinFits(v, ep);
              res({ ok: true, twin: ep ? { guid: ep.guid, url: ep.url, title: ep.title, podcast: ep.podcast || (tw.r && tw.r.podcast) || '', image: ep.image || '', dur: Math.round(ep.duration || 0), linked: !!fits,
                start: fits ? Math.round(v.t || 0) : Math.round((arec[ep.guid] && arec[ep.guid].t) || 0) } : null, none: !!(tw.r && tw.r.none), offline: !!(tw.r && tw.r.offline) });
              return;
            }
            setTimeout(wait, 500);
          })();
        });
      }
      case 'notes': {
        var s = ai && ai.get(c.key, 'summary');
        if (s) return { ok: true, summary: { gist: s.gist || '', points: (s.points || []).slice(0, 12).map(function (p) { return { t: p.t == null ? null : p.t, text: p.text }; }) } };
        if (!(aiOn() && aiKey)) return { ok: true, summary: null, why: 'noai' };
        var st = ai.status(c.key, 'summary');
        if (st.state === 'none' && c.make) {
          var vv = videos[c.key] || {};
          videoSecs(c.key).then(function (r) { if (r.open && (r.secs || 600) <= 5400) ai.request({ vid: c.key, kind: 'summary', title: vv.title || c.title || '', med: isMed(c.key), secs: r.secs || 600 }).catch(function () {}).then(renderAiSoon); });
          return { ok: true, summary: null, working: true };
        }
        return { ok: true, summary: null, working: st.state === 'busy' || st.state === 'queued', error: st.state === 'error' ? (st.msg || '') : '' };
      }
      case 'audioSpot': {
        // A podcast played on the watch: its spot comes back here (newest wins), and a linked video moves on with it
        var g = c.guid; if (!g) return { ok: false, why: 'missing' };
        var old = arec[g] || {};
        if ((old.updated || 0) > (c.updated || 0)) return { ok: true, kept: true };
        arec[g] = Object.assign({}, old, { t: +c.t || 0, dur: +c.dur || old.dur || 0, done: !!c.done, updated: +c.updated || Date.now(), url: c.url || old.url, title: c.title || old.title, podcast: c.podcast || old.podcast, image: c.image || old.image || '' },
          c.video ? { video: c.video } : {}, c.source && c.source !== 'watch' ? { source: c.source } : {});   // 'watch' says where it came from, not the podcast
        syncTwin(arec[g]); saveAudio(); renderSoon();
        return { ok: true };
      }
    }
    return { ok: false, why: 'unknown' };
  }
  // A video on the watch that the phone hasn't kept (a channel's list, Last in YouTube): looked up as is, not added to the phone's videos
  function twinVideo(e) { return { id: e.key, title: e.title || '', author: e.srcName || '', channelId: lib.source(e.src) ? e.src : '', section: e.section, dur: e.dur || 0, t: e.done ? 0 : e.t || 0, done: false }; }
  function watchStatus() {
    return Native.watchStatus().then(function (st) {
      if (!st) return;
      var was = watch.installed && watch.reachable;
      watch.installed = !!(st.paired && st.installed); watch.reachable = !!st.reachable; watch.paired = !!st.paired;
      if (watch.installed && (!was || !watch.last)) { watchPush(); watchNowSoon(true); }
    });
  }
  function watchBoot() {
    if (!Native.watchOn) return;
    watch.on = true;
    Native.watchListen('command', watchCmd);
    Native.watchListen('reach', function (e) { watch.reachable = !!(e && e.reachable); watch.installed = e && e.installed != null ? !!(e.paired && e.installed) : watch.installed; if (watch.reachable) { watchPush(); watchNowSoon(true); } });
    watchStatus().then(function () { return Native.watchInbox(); }).then(function (items) { (items || []).forEach(watchCmd); });
    document.addEventListener('visibilitychange', function () {
      // Going to the background: tell the watch at once (the page may be paused before a timer fires), so it shows "open Shelf"
      if (document.visibilityState !== 'visible') { clearTimeout(watch.snapT); watchPush(); }
      watchStatus(); watchNowSoon(true); watchSoon();
      if (document.visibilityState === 'visible') Native.watchInbox().then(function (items) { (items || []).forEach(watchCmd); });
    });
    setInterval(function () { var cut = Date.now() - 3600e3; Object.keys(watch.done).forEach(function (k) { if (watch.done[k] < cut) delete watch.done[k]; }); }, 600000);
  }
  function watchCheck() {
    if (!Native.inApp) return null;
    if (!Native.watchOn) return { ok: 1, text: 'Apple Watch: this copy of the Shelf app is older than the watch app. The next update adds it' };
    if (!watch.paired) return { ok: 1, text: 'Apple Watch: none paired with this iPhone' };
    if (!watch.installed) return { ok: 2, text: "Apple Watch: Shelf isn't on the watch yet. Watch app on the iPhone › Available Apps › Shelf › Install" };
    if (watch.err) return { ok: 2, text: 'Apple Watch: Shelf could not put together what the watch shows (' + watch.err + '). The watch keeps the last one' };
    return { ok: 1, text: 'Apple Watch: ' + (watch.reachable ? 'connected now' : 'Shelf is on the watch') + (watch.at ? ' · sent ' + Core.ago(watch.at) : '') + (watch.heard ? ' · last tap ' + Core.ago(watch.heard) : '') };
  }

  // ---------- Clicks ----------
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b) return;
    var act = b.getAttribute('data-act'), id = b.getAttribute('data-id');
    switch (act) {
      case 'play': case 'resume': play(regGet(b.getAttribute('data-e'))); break;
      case 'open-section': openSection(id); break;
      case 'open-channel': openChannel(id); break;
      case 'sub-open': openSub(id, b.getAttribute('data-t') || ''); break;
      case 'subs-retry': loadSubs(true); break;
      case 'subch-tab': var sv = stack[stack.length - 1]; if (sv && sv.name === 'subch') { sv.tab = id; if (id === 'playlists') loadPls(sv); renderPage(); } break;
      case 'chan-playlists': openSub(id, b.getAttribute('data-t') || '', 'playlists'); break;
      case 'open-plist': openPlist(id, b.getAttribute('data-t') || ''); break;
      case 'pl-add-open': var pav = stack[stack.length - 1]; if (pav && pav.name === 'plist') { pav.adding = true; pav.addFocused = false; pav.addRes = null; pav.addMsg = ''; renderPage(); } break;
      case 'pl-add-close': var pcv = stack[stack.length - 1]; if (pcv && pcv.name === 'plist') { pcv.adding = false; renderPage(); } break;
      case 'pl-save':
        var psv = stack[stack.length - 1]; if (!psv || psv.name !== 'plist') return;
        // Newer iPhone app: YouTube's page slides up inside Shelf; Done brings back the playlist, reloaded
        if (Native.pageSheet) {
          e.preventDefault();
          if (current) { try { player.pauseVideo(); } catch (er0) {} }
          Native.openPage('https://m.youtube.com/watch?v=' + id, 'Save to ' + psv.title).then(function () { plSaved(psv); }, function (er) { toast("Couldn't open YouTube's page: " + (er && er.message || er), 'warn'); });
          toast('Tap Save under the video, tick ' + psv.title + ', then Done.');
          return;
        }
        psv.saving = Date.now(); toast('In YouTube: tap Save, tick ' + psv.title + ', then come back.'); return;
      case 'my-playlists': loadMyPls(); openTab({ name: 'mypls' }); break;
      case 'mypls-retry': loadMyPls(true); break;
      case 'pl-course': var plv = stack[stack.length - 1]; openCourseAdd('https://www.youtube.com/playlist?list=' + id, 'med'); if (plv && plv.title) { $('#courseName').value = Courses.shortName(plv.title); $('#courseName').setAttribute('data-auto', '1'); } break;
      case 'pl-open-course': openCourses(id); break;
      case 'open-pasted': push({ name: 'pasted' }); break;
      case 'back': back(); break;
      case 'home': goHome(); break;
      case 'search': loadSubs(); if (!openTab({ name: 'search', q: prefs.lastQ || '' })) { var q = $('#sq'); if (q) q.focus(); } break;
      case 'refresh': refreshAll(true); break;
      case 'refresh-channel': lib.refresh(id, true).then(function () { lib.saveCache(); renderAll(); }); toast('Checking for new uploads…'); break;
      case 'add-channel': openAdd(b.getAttribute('data-in') || '', id); break;
      case 'fix-seed': openAdd(b.getAttribute('data-in'), id); break;
      case 'add-pick': addSec = id; Array.prototype.forEach.call(document.querySelectorAll('#addPicks button'), function (x) { x.setAttribute('aria-pressed', String(x === b)); }); $('#addGo').textContent = 'Add to ' + lib.section(id).name; break;
      case 'add-section': openSec(null); break;
      case 'v-timer-toggle': vTmOpen = !vTmOpen; renderTimerUI('v'); break;
      case 'paste-url': $('#urlInput').value = ''; $('#urlMsg').textContent = ''; openDlg($('#urlDlg')); setTimeout(function () { $('#urlInput').focus(); }, 60); break;
      case 'url-paste':
        Native.readClipboard().then(function (t) {
          t = (t || '').trim();
          if (!t) { $('#urlMsg').textContent = 'Nothing copied yet. Copy a YouTube link first, or type it in.'; $('#urlMsg').className = 'msgline err'; return; }
          $('#urlInput').value = t; $('#urlForm').requestSubmit ? $('#urlForm').requestSubmit() : $('#urlForm').dispatchEvent(new Event('submit', { cancelable: true }));
        }, function () { $('#urlMsg').textContent = "Couldn't read what you copied. Long-press the box and tap Paste."; $('#urlMsg').className = 'msgline err'; });
        break;
      case 'open-pace': $('#paceBody').innerHTML = paceHTML(); openDlg($('#paceDlg')); break;
      case 'edit-goal': $('#goalName').value = goalName(); $('#goalDate').min = todayISO(); $('#goalDate').value = goalISO(); $('#goalMsg').textContent = '';
        $('#goalDlg [data-act="goal-reset"]').textContent = 'Back to Step 2 CK, ' + shortDay(Courses.EXAM.getTime());
        if ($('#paceDlg').open) $('#paceDlg').close(); openDlg($('#goalDlg')); break;
      case 'goal-reset': delete prefs.goal; savePrefs(); applyGoal(); $('#goalDlg').close(); renderAll(); $('#paceBody').innerHTML = paceHTML(); openDlg($('#paceDlg')); toast('Goal back to Step 2 CK on ' + Courses.EXAM.getDate() + ' ' + MONTHS[Courses.EXAM.getMonth()] + '.'); break;
      case 'pace-copy': copyText(paceText(), function () { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy for Claude'; }, 2500); toast('Copied. Paste it into Claude.'); }); break;
      case 'yt-resign': signInAgain(); break;
      case 'ext-setup': openDlg($('#extDlg')); break;
      case 'yt-last': if (Native.yt && ytOut) { signInAgain(); break; } playHist(pickState().ly); break;
      case 'yt-hist': if (Native.yt && ytOut) { signInAgain(); break; } push({ name: 'ythist' }); refreshLastYT(true); break;
      case 'yt-hist-refresh': refreshLastYT(true); toast('Checking your YouTube history…'); break;
      case 'yt-play': playHist(ytHist.filter(function (h) { return h.id === id; })[0]); break;
      case 'goto-courses': openTab({ name: 'courses', id: 'med' }); break;
      case 'toggle-band': prefs.open = prefs.open || {}; if (prefs.open[id]) delete prefs.open[id]; else prefs.open[id] = 1; savePrefs(); renderHome(); var tg = document.querySelector('.band [data-act="toggle-band"][data-id="' + id + '"]'); if (tg) tg.focus({ preventScroll: true }); break;
      case 'edit-section': openSec(id); break;
      case 'sec-up': case 'sec-down': lib.moveSection(editing, act === 'sec-up' ? -1 : 1); renderAll(); break;
      case 'sec-delete':
        if (!confirmDel) { confirmDel = true; var to = lib.sections().filter(function (s) { return s.id !== editing; })[0]; b.textContent = 'Tap again: channels move to ' + (to ? to.name : '?'); break; }
        try { var toSec = lib.removeSection(editing); cs.list().forEach(function (c) { if (c.section === editing) cs.move(c.id, toSec); }); $('#secDlg').close(); if (stack.length) { unwind(); $('#page').hidden = true; } renderAll(); toast('Category deleted. Its channels moved.'); }
        catch (err) { $('#secMsg').textContent = err.message; $('#secMsg').className = 'msgline err'; }
        break;
      case 'seen-section': lib.sources(id).forEach(function (s) { lib.markSeen(s.id); }); renderAll(); break;
      case 'channel-menu': openChanMenu(id); break;
      case 'move-channel': lib.setSection(id, b.getAttribute('data-to')); openChanMenu(id); renderAll(); break;
      case 'toggle-shorts': var ts = lib.source(id); if (ts) { lib.setHideShorts(id, !hidesShorts(ts)); openChanMenu(id); renderAll(); } break;
      case 'remove-channel':
        if (confirmRemove !== id) { confirmRemove = id; b.textContent = 'Tap again to remove'; break; }
        var nm = lib.source(id).name; lib.remove(id); confirmRemove = null; lib.saveCache(); $('#chanDlg').close(); back(); toast('Removed ' + nm + '.'); break;
      case 'remove-dup':
        if (confirmRemove !== id) { confirmRemove = id; renderPage(); break; }
        var dn = lib.source(id); if (dn) { lib.remove(id); lib.saveCache(); toast('Removed the broken copy of ' + dn.name + '.'); } confirmRemove = null; renderAll(); break;
      case 'remove-video':
        var gone = videos[id]; delete videos[id]; markGone(id, true); saveVideos(); renderAll();
        if (!Object.keys(videos).some(function (k) { return !entryFromVideo(videos[k]).section; }) && stack.length && stack[stack.length - 1].name === 'pasted') back();
        // An Undo is a change of its own: it must beat the removal once that has reached the other devices
        toast('Removed.', '', { label: 'Undo', fn: function () { videos[id] = gone; gone.updated = Date.now(); markGone(id, false); saveVideos(); renderAll(); } });
        break;
      case 'close-video': closeVideo(); break;
      case 'open-courses': if (b.id === 'coursesBtn') openTab({ name: 'courses', id: id || 'med' }); else openCourses(id); break;
      case 'open-marks': push({ name: 'marks' }); break;
      case 'mark': doMark(); break;
      case 'listen': listen(); break;
      case 'pod-video': podVideo(); break;
      case 'lock-setup': openLockDlg(); break;
      case 'lock-toggle': prefs.autoLock = !prefs.autoLock; savePrefs(); renderLockDlg(); syncYtOpen(); if (prefs.autoLock) toast('Auto-lock on. Try Play locked on any video.'); break;
      case 'twin-pick': pickTwin(+b.getAttribute('data-i')); break;
      case 'podvid-pick': pickPodVideo(+b.getAttribute('data-i')); break;
      case 'podvid-search': $('#twinDlg').close(); if (vidPick) searchFor(vidPick.q); break;
      case 'ai-sum':
        aiSumOpen = !aiSumOpen; renderAiUI();
        if (aiSumOpen && aiKey && current && ai.status(current, 'summary').state === 'none' && !aiAsk[current + 'summary']) aiStart('summary');
        break;
      case 'ai-go': if (b.getAttribute('data-force')) delete aiAsk[(id === 'notes' ? notesFor : current) + id]; aiStart(id, !!b.getAttribute('data-force')); break;
      case 'ai-seek': try { player.seekTo(+b.getAttribute('data-t'), true); player.playVideo(); videoTick(); } catch (er) {} break;
      case 'ai-notes':
        if (!current) break;
        notesFor = current; fillNotes(); openDlg($('#notesDlg'));
        if (aiKey && ai.status(current, 'notes').state === 'none' && !aiAsk[current + 'notes']) aiStart('notes');
        break;
      case 'notes-anki': var na = ai.get(notesFor, 'notes'); if (na) copyText(AI.notesAnki(na), function () { toast('Copied ' + na.cards.length + (na.cards.length === 1 ? ' card' : ' cards') + '. In Anki: File › Import.'); }); break;
      case 'notes-text': var nt = ai.get(notesFor, 'notes'), nv = videos[notesFor] || {}; if (nt) copyText(AI.notesText(nt, nv.title, notesFor), function () { toast('Copied the notes as text.'); }); break;
      case 'ai-key':
        if ($('#checkDlg').open) $('#checkDlg').close(); if ($('#notesDlg').open) $('#notesDlg').close();
        $('#aiKeyInput').value = aiKey; $('#aiKeyMsg').textContent = ''; $('#aiKeyMsg').className = 'msgline'; openDlg($('#aiKeyDlg'));
        break;
      case 'ai-key-paste': Native.readClipboard().then(function (t) { $('#aiKeyInput').value = String(t || '').trim(); }, function () { $('#aiKeyMsg').textContent = 'Couldn\'t read the clipboard. Press and hold in the box, then Paste.'; $('#aiKeyMsg').className = 'msgline err'; }); break;
      case 'ai-key-remove': setAiKey(''); aiHealth = { state: 'none', msg: '' }; $('#aiKeyInput').value = ''; $('#aiKeyMsg').textContent = 'Removed. Summaries and notes are off until you add a key.'; $('#aiKeyMsg').className = 'msgline ok'; updateDot(); renderAiSoon(); break;
      case 'mark-draft': queueCard(id, true); break;
      case 'mark-play': var mk = marks.get(id); if (mk) openVideo({ id: mk.vid, start: Math.max(1, mk.t), title: mk.title }); break;
      case 'mark-note': openNote(id); break;
      case 'mark-remove': var gm = marks.remove(id); renderPage(); if (gm) toast('Mark removed.', '', { label: 'Undo', fn: function () { marks.restore(gm); renderAll(); } }); break;
      case 'marks-copy': var n0 = marks.count; copyText(marks.anki(), function () { b.textContent = 'Copied ' + n0 + (n0 === 1 ? ' card' : ' cards'); setTimeout(function () { b.textContent = 'Copy for Anki'; }, 2500); toast('Copied. In Anki: File › Import, then paste or pick the text.'); }); break;
      case 'v-rate': var vr = +b.getAttribute('data-r'); if (current) { setRateFor(current, vr); try { player.setPlaybackRate(vr); } catch (er) {} videoTick(); } break;
      case 'next-cancel': clearTimeout(nextTimer); var cdn = $('#vNext .cdn'); if (cdn) cdn.textContent = 'Autoplay stopped for this one.'; b.remove(); break;
      case 'auto-toggle': prefs.autoNext = prefs.autoNext === false; savePrefs(); b.textContent = 'Autoplay next: ' + (prefs.autoNext === false ? 'off' : 'on'); if (prefs.autoNext === false) { clearTimeout(nextTimer); var cd2 = $('#vNext .cdn'); if (cd2) cd2.textContent = ''; } break;
      case 'course-open':
        openC = openC === id ? null : id; confirmCourse = null;
        if (openC && !cs.items(id).length && !cs.status(id).loading && (feedsOn || prefs.apiKey)) cs.load(id, true).then(renderAll);
        renderAll(); break;
      case 'ep-play': if (Date.now() < cSwallowUntil) break; playEp(id, b.getAttribute('data-v')); break;
      case 'pl-play': playPl(id, b.getAttribute('data-v')); break;
      case 'ep-tick': if (Date.now() < cSwallowUntil) break; setTick(id, b.getAttribute('data-v'), !cs.isDone(id, b.getAttribute('data-v'))); break;
      case 'course-earlier': case 'course-later': var cw2 = cwin[id] || (cwin[id] = { b: 2, a: 3 }); if (act === 'course-earlier') cw2.b += 10; else cw2.a += 10; renderAll(); break;
      case 'course-grid': cgrid[id] = !cgrid[id]; renderAll(); break;
      case 'course-place': cplace[id] = !cplace[id]; renderAll(); if (cplace[id]) setTimeout(function () { var inp = document.getElementById('pl-' + id); if (inp) inp.focus(); }, 30); break;
      case 'course-pin-no':
        var pf = b.closest('.cplace'), pn = parseInt(pf && pf.querySelector('input').value, 10), pc2 = cs.get(id), ph = pn ? cs.findNumber(id, pn) : [];
        if (!ph.length) { toast(pn ? 'No episode ' + pn + ' in ' + pc2.name + '. Check the number in the video title.' : 'Type the episode number first, like 1607.', 'warn'); break; }
        var pv = cs.items(id)[ph[0]].id, pon = !pc2.pins[pv]; cs.pin(id, pv, pon); cplace[id] = false; renderAll();
        toast(pon ? 'Pinned ‼ ' + pn + '. It stays on ' + pc2.name + '\'s row.' : 'Unpinned ' + pn + '.'); break;
      case 'course-remove':
        if (confirmCourse !== id) { confirmCourse = id; renderAll(); break; }
        var rn = cs.get(id) ? cs.get(id).name : 'it';
        cs.remove(id); confirmCourse = null; openC = null; if (!cs.list().length && !cs.misses.length) cEdit = false; renderAll(); toast('Removed ' + rn + '. Its ticks come back if you add it again.'); break;
      case 'courses-edit': cEdit = !cEdit; confirmCourse = null; renderAll(); break;
      case 'miss-drop': cs.dropMiss(id); if (!cs.list().length && !cs.misses.length) cEdit = false; renderAll(); toast('Hidden. Add it any time with + Add a playlist.'); break;
      case 'course-retry': cs.load(id, true).then(function () { renderAll(); updateDot(); }); renderAll(); toast('Loading the playlist…'); break;
      case 'course-back': closeVideo(); openCourses(id); break;
      case 'add-course': openCourseAdd('', id, b.getAttribute('data-fix') || ''); break;
      case 'course-sec': cAddSec = id; Array.prototype.forEach.call(document.querySelectorAll('#courseSec button'), function (x) { x.setAttribute('aria-pressed', String(x === b)); }); break;
      case 'course-pick':
        $('#courseInput').value = 'https://www.youtube.com/playlist?list=' + b.getAttribute('data-pl');
        if (!$('#courseName').value.trim() || $('#courseName').getAttribute('data-auto') === '1') { $('#courseName').value = Courses.shortName(b.getAttribute('data-t')); $('#courseName').setAttribute('data-auto', '1'); }
        $('#coursePicks').innerHTML = '<span class="small">Picked: ' + esc(b.getAttribute('data-t')) + '. Tap Add.</span>'; break;
      case 'v-toggle': try { if (player.getPlayerState() === 1) player.pauseVideo(); else player.playVideo(); } catch (er) {} break;
      case 'v-back': case 'v-fwd': try { player.seekTo(Math.max(0, player.getCurrentTime() + (act === 'v-back' ? -15 : 15)), true); videoTick(); } catch (er) {} break;
      case 'timer': if (held) { held = false; break; } setTimer(b.getAttribute('data-p'), b.getAttribute('data-m')); break;
      case 'open-night': nightOpen = true; openSheet('#nsheet'); renderAudio(); break;
      case 'close-night': closeNight(); break;
      case 'audio-toggle': engine.toggle(); break;
      case 'a-back': engine.seekBy(-engine.BACK); break;
      case 'a-fwd': engine.seekBy(engine.FWD); break;
      case 'a-rate': var ast = engine.state(), nr = RATES[(RATES.indexOf(ast.rate) + 1) % RATES.length]; engine.setRate(nr); if (ast.episode) { prefs.rates = prefs.rates || {}; prefs.rates[podKey(ast.episode.guid)] = nr; savePrefs(); } break;
      case 'check': openCheck(); break;
      case 'look': $('#lookMsg').textContent = ''; $('#lookDlg [data-act="look-here"]').hidden = Native.inApp && !Native.canLocate; fillLook(); openDlg($('#lookDlg')); break;
      case 'look-set': prefs.look = id; savePrefs(); applyLook(); fillLook(); break;
      case 'look-here': lookHere(); break;
      case 'dismiss': var d = b.closest('dialog'); if (d) d.close(); break;
      case 'sync-open': case 'sync-close': case 'sync-start': case 'sync-join': case 'sync-copy': case 'sync-off': case 'sync-back': syncAct(act, b); break;
      case 'settings': $('#checkDlg').close(); $('#keyInput').value = prefs.apiKey || ''; $('#keyMsg').textContent = ''; openDlg($('#keyDlg')); break;
      case 'key-remove': delete prefs.apiKey; savePrefs(); $('#keyInput').value = ''; $('#keyMsg').textContent = 'Removed. Search reads YouTube\'s results page.'; $('#keyMsg').className = 'msgline ok'; break;
      case 'send': copyShelf(b); break;
      case 'yt-report': ytReport(b); break;
      case 'yt-sign': signInYT(b); break;
      case 'yt-settings': Native.openSettings().catch(function () { toast("Open the iPhone's Settings app, scroll down to Shelf, and turn on Allow Cross-Website Tracking.", 'warn'); }); break;
      case 'phone-retry': if (navigator.onLine === false) { toast("You're offline. Reconnect, then tap Try again.", 'warn'); break; } b.textContent = 'Reopening…'; capture(true); if (engine) engine.capture(true); setTimeout(function () { location.reload(); }, 300); break; // a fresh start reads the phone's copy again and merges it
      case 'tone':
        if (Native.tonePlaying) { Native.stopTone(); if (engine) engine.session(); fillCheck(); return; }
        if (engine.state().playing) engine.pause();
        if (current) closeVideo();
        Native.playTone().then(function () { fillCheck(); toast('Now lock your phone for 10 seconds, then come back.'); },
          function () { toast("The sound test couldn't start. Turn the volume up and try again.", 'warn'); });
        break;
    }
  });
  // A tap or a drag on a time line seeks (pointer events, above). Space or Enter on it does nothing (a keyboard "click"
  // has no position); the arrow keys step back and forward instead (the line is a slider for VoiceOver and keyboards).
  function scrubKeys(el, fwd, step) { // same steps as the player's own buttons: back 15 s, forward 15 s (video) or 30 s (podcast)
    el.addEventListener('keydown', function (ev) {
      var d = { ArrowLeft: -15, ArrowDown: -15, ArrowRight: fwd, ArrowUp: fwd }[ev.key];
      if (d != null) { ev.preventDefault(); step(d); }
    });
  }
  function scrubAria(el, t, d) { el.setAttribute('aria-valuemin', '0'); el.setAttribute('aria-valuemax', String(Math.round(d || 0))); el.setAttribute('aria-valuenow', String(Math.round(t || 0))); el.setAttribute('aria-valuetext', Core.fmt(t || 0) + (d ? ' of ' + Core.fmt(d) : '')); }
  // Play locked ↗ opens the video in the YouTube app at the spot playing now, where Premium keeps playing with
  // the phone locked (YouTube stops its embedded player in the background). In the iPhone app it uses the
  // youtube:// address, so iOS can't send it to Safari instead (Safari pauses on lock too); if no app opens
  // within 1.5 s, the web page opens. Back in Shelf, the place moves on by the time spent away (see catchUp).
  var appFallback = null;
  function handTarget(noLock) {
    var v = current && videos[current]; if (!v) return null;
    var t = v.t || 0; // the spot playing now (after a Mark, the saved spot can be further on)
    try { var pt = player.getCurrentTime(); if (armed && typeof pt === 'number' && pt > 0) t = pt; } catch (e) {}
    var web = ytLink({ id: v.id, t: t, done: v.done });
    // Auto-lock on: the "Shelf Play Locked" iPhone Shortcut opens YouTube, waits, then locks the phone (apps can't lock it themselves)
    // YouTube ↗ goes through the same Shortcut with "nolock" on the end: the Shortcut stops before locking, and its
    // "pass" note lets the YouTube guard automation (bounces you back to Shelf when you open YouTube yourself) let it through
    return { v: v, t: t, web: web, href: ytApp(web, !noLock), lock: !!prefs.autoLock, rate: wantRate || 1 };
  }
  // With the Chrome extension, YouTube sends every page it opens to Shelf; a link that leaves for YouTube on purpose
  // carries shelf=pass, which the extension lets through (the one place that adds it)
  function webOut(u) { return Native.ext && /^https:\/\/(www\.)?youtube\.com\//.test(u) ? u + (u.indexOf('?') < 0 ? '?' : '&') + 'shelf=pass' : u; }
  // A youtube.com address as Shelf opens it: the YouTube app (youtube://, so iOS can't hand it to Safari), through the
  // auto-lock Shortcut when that is set up (its "pass" note gets it past the YouTube guard automation; "nolock" on the
  // end stops it before it locks the phone); in a browser, the web page
  function ytApp(web, lock) {
    if (!Native.inApp) return webOut(web);
    var app = web.replace(/^https:/, 'youtube:');
    if (!prefs.autoLock) return app;
    return 'shortcuts://run-shortcut?name=' + encodeURIComponent(LOCK_SHORTCUT) + '&input=text&text=' + encodeURIComponent(app + (lock ? '' : (app.indexOf('?') < 0 ? '?' : '&') + 'shelf=nolock'));
  }
  // No YouTube app: the web page, if Shelf is still on screen a moment later (the Shortcut route has no such check)
  function appFallbackTo(web) {
    clearTimeout(appFallback);
    if (Native.inApp && !prefs.autoLock) appFallback = setTimeout(function () { if (document.visibilityState === 'visible') window.open(web, '_blank'); }, 1500);
  }
  function handOff(h) {
    catchSeq++; // a history check still running from the last return stops
    clearTimeout(appFallback);
    if (Native.inApp && !h.lock) appFallbackTo(h.web);
    try { player.pauseVideo(); } catch (e) {}
    rawSet(HAND_KEY, JSON.stringify({ id: h.v.id, t: h.t, at: Date.now(), rate: h.rate }), false);
  }
  // Today's YouTube button: the YouTube app, at its home
  if (Native.ext) $('#ytHome').href = webOut('https://www.youtube.com/');
  $('#ytHome').addEventListener('click', function () { var web = 'https://www.youtube.com/'; this.href = ytApp(web, false); appFallbackTo(web); });
  // The podcast player's YouTube ↗: the episode's own video at the spot playing now (found as the player opens), else
  // YouTube's search for it. Shelf pauses the podcast; back in Shelf its place moves on as a video's does (catchUp).
  $('#nYt').addEventListener('click', function (e) {
    var st = engine && engine.state(), ep = st && st.episode;
    if (!ep) { e.preventDefault(); return; }
    engine.capture(true);
    var t = st.t || 0, found = podYtLook(ep), id = found && found.id, web;
    if (id) web = 'https://www.youtube.com/watch?v=' + id + (t > 5 ? '&t=' + Math.floor(t) + 's' : '');
    else web = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(podQuery(ep));
    this.href = ytApp(web, false);
    catchSeq++;
    appFallbackTo(web);
    engine.pause();
    if (st.timer) engine.setTimer(null); // it runs on the clock: it would stop the podcast as soon as it played again
    // The YouTube app plays at its own speed, so the time away counts at 1×
    rawSet(HAND_KEY, id ? JSON.stringify({ id: id, ep: ep.guid, t: t, at: Date.now(), rate: 1 }) : 'null', false);
  });
  function rateTxt(r) { return r + '×'; }
  ['#ytLink', '#ytOpen'].forEach(function (sel) {
    $(sel).addEventListener('click', function (e) {
      capture(true); var h = handTarget(sel === '#ytOpen'); if (!h) { e.preventDefault(); return; }
      this.href = h.href;
      handOff(h);
    });
  });
  // "YouTube ↗" (open without locking) sits beside Play locked only while auto-lock is on; otherwise they'd be the same
  function syncYtOpen() { $('#ytOpen').hidden = !(Native.inApp && prefs.autoLock); }
  scrubKeys($('#vScrub'), 15, function (s) { try { player.seekTo(Math.max(0, player.getCurrentTime() + s), true); videoTick(); } catch (e) {} });
  scrubKeys($('#nScrub'), 30, function (s) { engine.seekBy(s); });
  scrubDrag($('#vScrub'), 'v', function () { try { return player && current ? player.getDuration() : 0; } catch (e) { return 0; } }, function () { return wantRate; }, function (t) { try { player.seekTo(t, true); } catch (e) {} videoTick(); });
  scrubDrag($('#nScrub'), 'n', function () { return engine ? engine.state().dur : 0; }, function () { return engine.state().rate; }, function (t) { engine.seek(t); renderAudio(); });
  // Swipe down on the grabber or the top bar closes a player or a sheet
  sheetSwipe($('#vsheet'), '.grab,.sh-top', function () { closeVideo(); });
  sheetSwipe($('#nsheet'), '.grab,.sh-top', function () { closeNight(); });
  Array.prototype.forEach.call(document.querySelectorAll('dialog'), function (d) { sheetSwipe(d, '.grab,.dh', function () { d.close(); }); });
  $('#aiKeyForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var k = $('#aiKeyInput').value.trim(), msg = $('#aiKeyMsg');
    if (!k) { msg.textContent = 'Paste the key first.'; msg.className = 'msgline err'; return; }
    // Any shape Google uses: the test call with Google decides whether it works
    k = k.replace(/\s+/g, '').replace(/^["']|["']$/g, ''); $('#aiKeyInput').value = k;
    if (k.length < 20) { msg.textContent = 'That\'s too short to be a key. Copy the whole key and paste it again.'; msg.className = 'msgline err'; return; }
    setAiKey(k); msg.textContent = 'Checking it with Google…'; msg.className = 'msgline';
    testAi().then(function () {
      if (aiHealth.state === 'ok') { $('#aiKeyDlg').close(); toast('Gemini key works. Summaries are on.'); autoSummaries(); }
      else if (aiHealth.state === 'offline') { msg.textContent = 'Saved. No internet to check it right now.'; msg.className = 'msgline'; }
      else { msg.textContent = aiHealth.msg; msg.className = 'msgline err'; }
    });
  });
  $('#keyForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var k = $('#keyInput').value.trim();
    k = k.replace(/\s+/g, '').replace(/^["']|["']$/g, '');
    if (k && k.length < 20) { $('#keyMsg').textContent = 'That\'s too short to be a key. Copy the whole key and paste it again.'; $('#keyMsg').className = 'msgline err'; return; }
    if (k) prefs.apiKey = k; else delete prefs.apiKey;
    savePrefs(); $('#keyDlg').close(); toast(k ? 'Saved. Search now uses your Google key.' : 'No key. Search reads YouTube\'s results page.');
  });
  // Backdrop click closes a dialog
  Array.prototype.forEach.call(document.querySelectorAll('dialog'), function (d) {
    d.addEventListener('click', function (e) {
      if (e.target !== d) return;
      var r = d.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
    });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    if ($('#vsheet').classList.contains('open')) closeVideo();
    else if (nightOpen) closeNight();
    else if (stack.length) back();
  });
  function openDlg(d) { if (d.showModal) { if (!d.open) d.showModal(); } else d.setAttribute('open', ''); }

  // ---------- Day or night look ----------
  // Auto (the default): light from an hour after sunrise, dark from an hour before sunset, by the sun where Mo is
  // (the town he typed, or his location, otherwise London). Light and Dark stay put. In the app, when Shelf's look
  // differs from the iPhone's own, the strip under the clock takes the iPhone's colours so the time stays readable.
  var LONDON = { name: 'London', lat: 51.5074, lon: -0.1278 }, lookTimer = null;
  var sysDark = (function () { try { return matchMedia('(prefers-color-scheme: dark)'); } catch (e) { return null; } })();
  // Tests set window.__hour (today at that hour) and window.__look
  function nowMs() { if (typeof window.__hour !== 'number') return Date.now(); var d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() + window.__hour * 36e5; }
  function lookPlace() { var l = prefs.loc; return l && isFinite(l.lat) && isFinite(l.lon) && l.name ? l : LONDON; }
  function lookMode() { var m = typeof window.__look === 'string' ? window.__look : prefs.look; return m === 'light' || m === 'dark' ? m : 'auto'; }
  function lookState() {
    var pl = lookPlace(), t = nowMs(), sun = Core.sunLook(t, pl.lat, pl.lon), mode = lookMode();
    return { mode: mode, light: mode === 'auto' ? sun.light : mode === 'light', sun: sun, place: pl, t: t };
  }
  function applyLook() {
    if (!prefs) return;
    var st = lookState(), theme = st.light ? 'light' : 'dark', root = document.documentElement, phoneDark = !!(sysDark && sysDark.matches);
    if (root.getAttribute('data-theme') !== theme) root.setAttribute('data-theme', theme);
    // Kept for the next launch's first paint, with the time it stops being right (Auto only)
    // plus, in Auto, the light hours of the next two weeks, so a launch at any time of day opens in the right look
    try { localStorage.setItem('shelf.look', JSON.stringify({ t: theme, u: st.mode === 'auto' ? st.sun.next : 0, w: lightWindows(st), app: Native.inApp && !Native.device ? 1 : 0 })); } catch (e) {}
    root.classList.toggle('app', Native.inApp && !Native.device); root.classList.toggle('ph-dark', phoneDark); root.classList.toggle('ph-light', !phoneDark);
    statusBar();
    Array.prototype.forEach.call(document.querySelectorAll('meta[name="theme-color"]'), function (m) { m.setAttribute('content', theme === 'light' ? '#FFFFFF' : '#0A0A0E'); });
    var b = $('#lookBtn');
    if (b.getAttribute('data-g') !== theme) { b.innerHTML = theme === 'light' ? I.sun : I.moon; b.setAttribute('data-g', theme); }
    b.setAttribute('aria-label', 'Look: ' + theme + (st.mode === 'auto' ? ', by the sun' : '') + '. Change it.');
    // Wake up for the next change (and at least every half hour, as timers sleep while the phone does)
    clearTimeout(lookTimer);
    if (st.mode === 'auto') lookTimer = setTimeout(applyLook, Math.max(1000, Math.min(st.sun.next - st.t + 1000, 30 * 60000)));
    if ($('#lookDlg').open) fillLook();
  }
  // In shells from 6 Oct 2026 the clock itself changes colour: dark on the light look, white on the dark look and over the players
  // The shell paints behind the page in the same look (and keeps the light hours for its next launch), so nothing flashes white
  function statusBar() {
    if (!Native.device) return;
    var th = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark', st = prefs ? lookState() : null;
    Native.statusBar(document.body.classList.contains('sheet-on') || th === 'dark' ? 'light' : 'dark', { look: th, mode: st ? st.mode : 'auto', windows: st ? lightWindows(st) : [] });
  }
  // [from, to] of the light look for today and the next 13 days (Auto only)
  function lightWindows(st) {
    if (st.mode !== 'auto') return [];
    var d = new Date(st.t), out = [];
    for (var i = 0; i < 14; i++) {
      var s = Core.sunLook(new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, 12).getTime(), st.place.lat, st.place.lon);
      if (s.to > s.from) out.push([s.from, s.to]);
    }
    return out;
  }
  function sameDay(a, b) { return new Date(a).toDateString() === new Date(b).toDateString(); }
  function fillLook() {
    var st = lookState(), s = st.sun;
    Array.prototype.forEach.call(document.querySelectorAll('#lookPicks button'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-id') === st.mode)); });
    var when, at = function (t) { return esc(clockText(t)); };
    if (st.mode !== 'auto') when = (st.light ? 'Light' : 'Dark') + ' all the time.';
    else if (s.to <= s.from && !st.light) when = 'Dark all day today: the sun is up for under two hours.';
    else if (st.light) when = 'Light until ' + at(s.next) + ', then dark.';
    else when = 'Dark until ' + at(s.next) + (sameDay(s.next, st.t) ? '' : ' tomorrow') + ', then light.';
    $('#lookWhen').innerHTML = when;
    $('#lookRule').textContent = 'Auto is light from an hour after sunrise to an hour before sunset' + (s.to > s.from ? ': ' + clockText(s.from) + ' to ' + clockText(s.to) + ' today.' : '.');
    $('#lookWhere').textContent = 'Sun times for ' + st.place.name;
  }
  function setPlace(pl) { prefs.loc = pl; savePrefs(); applyLook(); fillLook(); }
  // A town typed in the sheet: Open-Meteo's free place search (no key), British places first
  $('#lookForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var q = $('#lookTown').value.trim(), msg = $('#lookMsg');
    if (!q) { msg.textContent = 'Type your town first.'; msg.className = 'msgline err'; return; }
    msg.textContent = 'Looking it up…'; msg.className = 'msgline';
    get('https://geocoding-api.open-meteo.com/v1/search?count=5&language=en&format=json&name=' + encodeURIComponent(q)).then(function (r) {
      var list = []; try { list = JSON.parse(r.text).results || []; } catch (er) {}
      var hit = list.filter(function (x) { return x.country_code === 'GB'; })[0] || list[0];
      if (!r.ok) { msg.textContent = "Couldn't look it up: the place search said " + r.status + '. Try again later.'; msg.className = 'msgline err'; return; }
      if (!hit || !isFinite(hit.latitude) || !isFinite(hit.longitude)) { msg.textContent = 'No town called "' + q + '" found. Try the nearest bigger town.'; msg.className = 'msgline err'; return; }
      setPlace({ name: String(hit.name).slice(0, 40), lat: Math.round(hit.latitude * 100) / 100, lon: Math.round(hit.longitude * 100) / 100 });
      msg.textContent = 'Using ' + hit.name + (hit.admin1 ? ', ' + hit.admin1 : '') + '.'; msg.className = 'msgline ok';
      $('#lookTown').value = '';
    }, function (er) { msg.textContent = (er && er.message) || "Couldn't look it up. Check your internet."; msg.className = 'msgline err'; });
  });
  function lookHere() {
    var msg = $('#lookMsg');
    var no = function (why) { msg.textContent = why + ' Type your town instead.'; msg.className = 'msgline err'; };
    if (Native.device) {
      msg.textContent = 'Asking where you are…'; msg.className = 'msgline';
      return Native.locate().then(function (p) {
        setPlace({ name: 'your location', lat: Math.round(p.lat * 100) / 100, lon: Math.round(p.lon * 100) / 100 });
        msg.textContent = 'Using your location.'; msg.className = 'msgline ok';
      }, function (er) { msg.textContent = ((er && er.message) || "Couldn't get your location.") + ' Or type your town.'; msg.className = 'msgline err'; });
    }
    if (!navigator.geolocation) return no("This phone won't share its location with Shelf.");
    msg.textContent = 'Asking where you are…'; msg.className = 'msgline';
    try {
      navigator.geolocation.getCurrentPosition(function (p) {
        setPlace({ name: 'your location', lat: Math.round(p.coords.latitude * 100) / 100, lon: Math.round(p.coords.longitude * 100) / 100 });
        msg.textContent = 'Using your location.'; msg.className = 'msgline ok';
      }, function (er) {
        no(er && er.code === 1 ? (Native.inApp ? "The Shelf app isn't allowed to use location." : 'Location is turned off for this page.') : "Couldn't get your location.");
      }, { timeout: 10000, maximumAge: 864e5 });
    } catch (er) { no("Couldn't get your location."); }
  }
  if (sysDark && sysDark.addEventListener) sysDark.addEventListener('change', function () { applyLook(); });
  function lookCheck() {
    var st = lookState(), pl = st.place === LONDON && !prefs.loc ? "London's sun times (set your town with the sun button)" : st.place.name + "'s sun times";
    return { ok: 1, text: st.mode === 'auto' ? 'Look: ' + (st.light ? 'light' : 'dark') + ' by the sun, using ' + pl : 'Look: ' + st.mode + ' all the time (tap the sun button for Auto)' };
  }

  // ---------- Toast ----------
  var toastTimer = null;
  function toast(msg, kind, action, ms) {
    var t = $('#toast');
    t.className = 'toast show' + (kind ? ' ' + kind : '');
    t.innerHTML = '<span>' + esc(msg) + '</span>' + (action ? '<button type="button">' + esc(action.label) + '</button>' : '');
    if (action) t.querySelector('button').onclick = function () { action.fn(); t.className = 'toast'; };
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.className = 'toast'; }, ms || (action ? 6000 : 4000));
  }

  // ---------- Self-check ----------
  function checks() {
    var out = [];
    out.push(/^https?:$/.test(location.protocol) ? { ok: 1, text: 'Opened from its web address' }
      : { ok: 0, text: 'You opened the file directly. YouTube only plays when Shelf is opened from its web address.' });
    out.push(canSave && !lastSaveError ? { ok: 1, text: 'Saving works' }
      : !canSave && !Native.inApp ? { ok: 0, text: 'Your browser is blocking saving, so nothing will be remembered. In Safari, go to Settings, Privacy, and turn off "Block all cookies".' }
      : lastSaveError ? { ok: 0, text: 'Saving just failed. Storage may be full; remove a few pasted videos.' } : { ok: 1, text: 'Saving works' });
    out.push(navigator.onLine === false ? { ok: 0, text: "You're offline. Videos and new uploads need the internet; your spots are safe." } : { ok: 1, text: 'Connected to the internet' });
    out.push(ytLoaded ? { ok: 1, text: 'YouTube player is ready' }
      : ytFailed ? { ok: 0, text: "Can't reach YouTube. Check your internet, or turn off any content blocker, then reopen Shelf." }
      : { ok: 2, text: 'Still loading the YouTube player…' });
    if (lastErr) out.push({ ok: 2, text: 'Last video: ' + lastErr });
    if (current) {
      var ago = lastCaptureAt && armed ? Math.round((Date.now() - lastCaptureAt) / 1000) : null, playingNow = false;
      try { playingNow = player && player.getPlayerState() === 1; } catch (e) {}
      out.push(ago == null ? { ok: 2, text: 'Your spot saves a few seconds after the video starts' }
        : playingNow && ago > 20 ? { ok: 0, text: "Your spot hasn't saved for " + ago + ' seconds. Close the video and open it again; your last spot is kept.' }
        : { ok: 1, text: 'Saved your spot ' + (ago < 3 ? 'just now' : ago + ' seconds ago') });
    }
    if (feedsOn) {
      var srcs = lib.sources(), failed = srcs.filter(function (s) { var st = lib.status(s.id); return st && !st.ok && !brokenDup(s); });
      if (refreshing) out.push({ ok: 2, text: 'Checking your channels for new uploads…' });
      else if (srcs.length && failed.length === srcs.length) out.push({ ok: 0, text: "Couldn't check any of your channels. Check your internet, then tap the date at the top to try again." });
      else if (failed.length) out.push({ ok: 0, text: "Couldn't update " + failed.map(function (s) { return s.name + ' (' + lib.status(s.id).error + ')'; }).join(', ') + '. Open the channel and tap Refresh.' });
      else if (srcs.length) out.push({ ok: 1, text: 'Checked ' + srcs.length + ' channels for new uploads' + (lastRefresh ? ' ' + Core.ago(lastRefresh) : '') });
    } else out.push({ ok: 1, text: 'Channels and new uploads load in the Shelf app on your iPhone; here you can paste and resume' });
    if (cs && cs.list().length && (feedsOn || prefs.apiKey)) {
      var cbad = cs.list().filter(function (c) { return !cs.status(c.id).ok; });
      if (cs.busy) out.push({ ok: 2, text: 'Loading your courses…' });
      else if (cbad.length) out.push({ ok: 0, text: "Couldn't load " + cbad.map(function (c) { return c.name; }).join(', ') + ' from YouTube. Open Courses and tap Retry; your ticks are safe.' });
      else out.push({ ok: 1, text: 'Tracking ' + cs.list().length + (cs.list().length === 1 ? ' course' : ' courses') + ' episode by episode' });
    }
    out.push({ ok: 1, text: prefs.apiKey ? 'Search uses your Google key' : 'Search reads YouTube\'s results page (no key needed)' });
    out.push(aiCheck());
    out.push(lookCheck());
    var wc = watchCheck(); if (wc) out.push(wc);
    if (Native.inApp) {
      out.push({ ok: 1, text: 'Running inside the Shelf app' });
      out.push({ ok: 1, text: prefs.autoLock ? 'Play locked locks the phone by itself (Shortcut "' + LOCK_SHORTCUT + '")' : 'Play locked: the phone can lock by itself with a one-time Shortcut', fix: 'lock' });
      if (Native.device && ytOut) out.push({ ok: 0, text: "YouTube signed Shelf out on its side, so Shelf can't see your watch history, subscriptions or playlists" + (Native.canRefreshYT ? " (Shelf tried to renew the sign-in by itself and Google wouldn't)" : '') + ". Sign in again to fix it.", fix: 'yt-again' });
      else if (Native.device && lastYT) out.push({ ok: 1, text: 'Last in YouTube: ' + (lastYT.title || lastYT.id) + (lastYT.t == null ? ', no saved spot in your history yet' : lastYT.exact ? ' at ' + Core.fmt(lastYT.t) + ' (YouTube\'s saved second)' : ' about ' + Core.fmt(lastYT.t) + ' (from its ' + lastYT.pct + '% red bar' + (lastYT.dur ? ' of ' + Core.fmt(lastYT.dur) : '') + ')') });
      // The last return from YouTube: did the watch history give the exact spot? (in plain words, for a screenshot)
      if (histNote) {
        var hn = histNote, hw = ' (' + new Date(hn.at).toTimeString().slice(0, 5) + ')';
        out.push({ ok: 1, text: hn.state === 'found' ? 'Back from YouTube: exact spot from your watch history' + hw
          : hn.state === 'missing' ? 'Back from YouTube: your watch history loaded (' + hn.videos + ' videos) but didn\'t list that video after ' + hn.tries + ' tries, so Shelf counted the time away' + hw
          : hn.state === 'page' ? 'Back from YouTube: the watch history page didn\'t load (' + hn.status + ', ' + hn.size + ' characters), so Shelf counted the time away' + hw
          : hn.state === 'out' ? 'Back from YouTube: YouTube had signed Shelf out, so Shelf counted the time away' + hw
          : hn.state === 'signin' ? 'Back from YouTube: not signed in to YouTube, so Shelf counted the time away' + hw
          : 'Back from YouTube: couldn\'t read the watch history' + (hn.msg ? ': ' + hn.msg : '') + hw });
      }
      var ya = Native.ytAccount.state;
      out.push(ya === 'in' ? { ok: 1, text: 'Signed in to YouTube. With "Allow Cross-Website Tracking" on for Shelf (iPhone Settings for Shelf, below), the player uses your Premium. If ads still show, Play locked ↗ in the player opens the video in the YouTube app.' }
        : ya === 'out' ? { ok: 0, text: 'Not signed in to YouTube, so videos play with ads even with Premium.', fix: 'yt' }
        : ya === 'old' ? { ok: 0, text: "This copy of the Shelf app is older than the website, so it can't sign in to YouTube yet. On your Mac, run the installer again." }
        : ya === 'wait' ? { ok: 2, text: 'Checking your YouTube sign-in…' }
        : { ok: 0, text: "Couldn't check your YouTube sign-in. Close and reopen Shelf." });
      if (!Native.device) out.push({ ok: 1, text: 'An app update is ready: plug in your iPhone and run the install command again for the screen staying on during videos, Sleep dim and the clock colour' });
      if (!restored) out.push({ ok: 0, text: "The phone's storage didn't answer at start, so nothing is being backed up to it (your spots, ticks and channels stay in Shelf for now).", fix: 'retry' });
      if (Native.prefError) out.push({ ok: 0, text: "The phone's storage refused a save. Close and reopen Shelf; your last saved spots are kept." });
      var fs = Native.feedStatus;
      out.push(fs.state === 'ok' ? { ok: 1, text: fs.text } : fs.state === 'bad' ? { ok: 0, text: fs.text } : { ok: 2, text: 'Checking podcast feeds…' });
      var tr = Native.toneResult;
      out.push(Native.tonePlaying ? { ok: 2, text: 'Sound test playing. Lock your phone for 10 seconds, then come back.' }
        : !tr ? { ok: 1, text: 'Lock-screen sound: optional Sound test below (tap it, lock the phone for 10 seconds, come back)' }
        : tr.ok ? { ok: 1, text: 'Sound keeps playing on the lock screen' }
        : { ok: 0, text: 'Sound stopped when the screen locked. The app shell needs a fix and a rebuild in Xcode; tell Claude.' });
    }
    if (Native.ext) {
      var xs = Native.feedStatus;
      out.push(xs.state === 'bad' ? { ok: 0, text: 'The Shelf extension v' + Native.ext + " is on but can't read other sites. " + xs.text }
        : { ok: 1, text: 'Running with the Shelf extension v' + Native.ext });
      if (ytOut) out.push({ ok: 0, text: "YouTube isn't signed in in this browser, so Shelf can't see your watch history, subscriptions or playlists. Sign in again to fix it.", fix: 'yt-again' });
      else if (lastYT) out.push({ ok: 1, text: 'Last in YouTube: ' + (lastYT.title || lastYT.id) });
    }
    var sy = syncLine(); if (sy) out.push(sy);
    var n = Object.keys(videos).length + Object.keys(arec).length, ch = lib.sources().length;
    out.push({ ok: 1, text: ch + ' channel' + (ch === 1 ? '' : 's') + ' in ' + lib.sections().length + ' sections, ' + n + ' saved spot' + (n === 1 ? '' : 's') + ', kept ' + (Native.inApp ? 'on this phone' : 'in this browser') });
    return out;
  }
  var checkedAt = 0;
  function verdictOf(c) {
    var bad = c.filter(function (x) { return x.ok === 0; }), wait = c.some(function (x) { return x.ok === 2; });
    return { bad: bad, state: bad.length ? 'bad' : wait ? 'wait' : 'good',
      label: bad.length ? (bad.length === 1 ? 'One thing to fix' : bad.length + ' things to fix') : wait ? 'Getting ready' : 'All good' };
  }
  function updateDot() {
    var c = checks(), vd = verdictOf(c), btn = $('#statusBtn'), txt = $('#statusText');
    $('#statusDot').className = 'dot ' + vd.state;
    // Just the coloured square: green, amber while starting, red when something needs a look
    txt.textContent = vd.state === 'bad' ? (vd.bad.length === 1 ? '1 problem' : vd.bad.length + ' problems') : vd.label;
    txt.className = 'sr';
    checkedAt = Date.now();
    btn.setAttribute('aria-label', 'Self-check: ' + vd.label + '. Show details.');
    if ($('#checkDlg').open) fillCheck();
  }
  function fixBtn(kind) {
    var ya = Native.ytAccount.state;
    if (kind === 'yt') return '<button type="button" class="fix" id="ytBtn" data-act="yt-sign">' + (signingIn ? 'Signing in…' : ya === 'in' ? 'Sign out of YouTube' : 'Sign in to YouTube') + '</button>';
    if (kind === 'yt-again') return '<button type="button" class="fix" data-act="yt-resign">' + (resigning ? 'Signing in…' : 'Sign in again') + '</button>';
    if (kind === 'ai-key') return '<button type="button" class="fix" data-act="ai-key">' + (aiKey ? 'Gemini key' : 'Add Gemini key') + '</button>';
    if (kind === 'lock') return '<button type="button" class="fix" data-act="lock-setup">Auto-lock</button>';
    if (kind === 'retry') return '<button type="button" class="fix" id="retryBtn" data-act="phone-retry">Try again</button>';
    return '';
  }
  function fillCheck() {
    var c = checks(), vd = verdictOf(c), d = new Date(checkedAt || Date.now());
    var ok = c.filter(function (x) { return x.ok === 1; }).length;
    $('#checkVerdict').className = 'verdict ' + vd.state;
    $('#checkVerdict').innerHTML = '<i></i><span><b>' + esc(vd.label) + '</b><small class="mono">' + ok + ' of ' + c.length + ' checks passed · ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + '</small></span>';
    // Only what's wrong (or still loading), each with its fix
    $('#checkProblems').innerHTML = c.filter(function (x) { return x.ok !== 1; }).map(function (x) {
      return '<div class="prob' + (x.ok === 2 ? ' wait' : '') + '"><span class="ic" aria-hidden="true">' + (x.ok === 2 ? '…' : '!') + '</span><span>' + esc(x.text) + (x.fix ? '<br>' + fixBtn(x.fix) : '') + '</span></div>';
    }).join('');
    var ya = Native.ytAccount.state, signIn = Native.inApp && ya !== 'old', acts = '';
    if (Native.inApp) acts += '<button type="button" class="ghost" id="toneBtn" data-act="tone">' + (Native.tonePlaying ? 'Stop the sound test' : 'Sound test') + '</button>';
    acts += '<button type="button" class="ghost" id="sendBtn" data-act="send">Copy shelf link</button>';
    acts += '<button type="button" class="ghost" id="syncBtn" data-act="sync-open">Sync devices</button>';
    if (Native.yt) acts += '<button type="button" class="ghost" data-act="yt-report">Copy YouTube report for Claude</button>';
    if (signIn && ya === 'in') acts += '<button type="button" class="ghost" id="ytBtn" data-act="yt-sign">' + (signingIn ? 'Signing in…' : 'Sign out of YouTube') + '</button>';
    $('#checkActs').innerHTML = acts;
    $('#trackBtn').hidden = !signIn; $('#aiKeyBtn').hidden = !Native.inApp;
    $('#checkAllSum').textContent = 'Show all ' + c.length + ' checks';
    $('#checkList').innerHTML = c.map(function (x) {
      return '<li class="' + (x.ok === 1 ? 'ok' : x.ok === 2 ? 'wait' : 'bad') + '"><span class="ic" aria-hidden="true">' + (x.ok === 1 ? '✓' : x.ok === 2 ? '…' : '!') + '</span><span>' + esc(x.text) + ((x.fix === 'ai-key' && x.ok === 1 && !aiKey) || (x.fix === 'lock' && x.ok === 1) ? '<br>' + fixBtn(x.fix) : '') + '</span></li>';
    }).join('');
  }
  var signingIn = false;
  function signInYT(b) {
    if (signingIn) return;
    if (Native.ytAccount.state === 'in') {
      Native.signOutYT().then(function () { fillCheck(); updateDot(); toast('Signed out of YouTube.'); }, function () { toast("Couldn't sign out. Close and reopen Shelf.", 'warn'); });
      return;
    }
    signingIn = true; b.textContent = 'Signing in…'; fillCheck();
    Native.signInYT().then(function (a) {
      signingIn = false; fillCheck(); updateDot();
      // The player was made before the sign-in: a fresh page gives YouTube a player that knows the account
      if (a.state === 'in') { toast('Signed in to YouTube. Reloading so the player notices…'); setTimeout(function () { location.reload(); }, 900); }
      else toast("Google didn't finish signing you in. Videos still play; for Premium without ads, open them in the YouTube app (Play locked ↗ in the player).", 'warn');
    }, function () { signingIn = false; fillCheck(); toast("Couldn't open the sign-in page. Close and reopen Shelf.", 'warn'); });
  }
  function openCheck() { updateDot(); fillCheck(); openDlg($('#checkDlg')); }

  // ---------- Shelf link (spots to another device) ----------
  function copyShelf(btn) {
    capture(true);
    var link = location.origin + location.pathname + '#shelf=' + Core.encodeShelf(videos);
    copyText(link, function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy shelf link'; }, 2000); toast(isPhone ? 'Copied. Send it to your Mac and open it in Safari.' : 'Copied. Send it to your iPhone and paste it into Search in Shelf.'); });
  }
  function importShelf(code) {
    try {
      var r = Core.merge(videos, Core.decodeShelf(code));
      videos = r.videos; saveVideos();
      var n = r.added + r.updated;
      toast(n ? 'Got your spots: ' + r.added + ' new, ' + r.updated + ' updated.' : 'Your spots were already up to date.');
    } catch (e) { toast('That shelf link looks broken. Make a new one with Copy shelf link.', 'warn'); }
  }

  // ---------- Device sync (synclink.js holds the engine, sync.js the merges) ----------
  // Off until Mo starts it. Then the six stores go to the sync store, scrambled on the device, and come back merged
  // with his other devices' copies. With sync off nothing is ever sent.
  var SYNC_URL = 'https://shelf-sync.pages.dev/api/sync';
  var syncEng = null, syncAdopting = false, syncTimer = null, syncView = null, syncMsg = '', syncSure = false, holdWrites = false;
  function hhmm(t) { var d = new Date(t); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function dayTime(t) { var d = new Date(t); return d.getDate() + ' ' + MONTHS[d.getMonth()].slice(0, 3) + ', ' + hhmm(t); }
  // Refills a map in place: records already there stay the same objects
  function inPlace(into, from) {
    from = from && typeof from === 'object' ? from : {};
    Object.keys(into).forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(from, k)) delete into[k]; });
    Object.keys(from).forEach(function (k) {
      var o = into[k];
      if (o && typeof o === 'object' && from[k] && typeof from[k] === 'object') { Object.keys(o).forEach(function (x) { delete o[x]; }); Object.assign(o, from[k]); } else into[k] = from[k];
    });
  }
  // A merged copy goes in with no new times (the stores' own adopt), then Home draws again the soft way
  function adopting(doc, fn) {
    return function (m) {
      syncAdopting = true;
      try { fn(m); } finally { syncAdopting = false; }
      syncAfter(doc);
    };
  }
  function syncAfter(doc) {
    if (doc === 'library' && feedsOn) lib.sources().forEach(function (s) { if (!lib.status(s.id)) lib.refresh(s.id).then(function () { lib.saveCache(); renderSoon(); }); });
    if (doc === 'courses' && (feedsOn || prefs.apiKey)) cs.list().forEach(function (c) { if (!cs.items(c.id).length && !cs.status(c.id).loading) cs.load(c.id).then(function () { renderSoon(); }); });
    renderSoon();
  }
  function adoptPrefs(m) {
    m = m || {};
    Sync.PREF_FIELDS.concat(['rates', 'at']).forEach(function (k) { if (Object.prototype.hasOwnProperty.call(m, k)) prefs[k] = m[k]; else delete prefs[k]; });
    moveOldGoal(); // a copy that still has Step 2 CK on an old day: moved here too, and the check that brought it puts it back fixed
    store(PREF, prefs); prefSnap = prefShared(prefs); // taken again, so the next save stamps nothing it didn't change
    applyGoal();
    if (current && videos[current]) { wantRate = rateFor(videos[current]); renderRateUI(); }
    var ast = engine && engine.state(); if (ast && ast.episode) engine.setRate(podRate(ast.episode.guid));
  }
  function syncDocs() {
    return {
      videos: { read: function () { return { items: videos, gone: load(GKEY, {}) }; },
        adopt: adopting('videos', function (m) { inPlace(videos, m.items); rawSet(GKEY, JSON.stringify(m.gone || { v: {} }), false); saveVideos(); }) },
      audio: { read: function () { return arec; }, adopt: adopting('audio', function (m) { inPlace(arec, m); saveAudio(); }) },
      library: { read: function () { return lib.exportState(); }, adopt: adopting('library', function (m) { lib.adopt(m); }) },
      courses: { read: function () { return cs.exportState(); }, adopt: adopting('courses', function (m) { cs.adopt(m); }) },
      marks: { read: function () { return marks.exportState(); }, adopt: adopting('marks', function (m) { marks.adopt(m); }) },
      prefs: { read: function () { return prefs; }, adopt: adopting('prefs', adoptPrefs) }
    };
  }
  // In the iPhone app a plain fetch to another site never comes back to the page (the app routes it through its own
  // address), so it goes the native way, as JSON (the store takes either). Everywhere else: a plain fetch.
  function syncPost(url, text) {
    var p = Native.inApp ? Native.httpPost(url, JSON.parse(text), { 'Content-Type': 'application/json' })
      : fetch(url, { method: 'POST', body: text, headers: { 'Content-Type': 'text/plain' } }).then(function (r) { return r.text().then(function (t) { return { status: r.status, text: t }; }); });
    return withTimeout(p, 30000, 'slow').then(function (r) { return { status: r.status, text: r.text }; });
  }
  // Before a device's first sync: one copy of everything it holds, here and on the phone. True if either took it.
  function syncBackup() {
    var keys = {}; PHONE_KEYS().concat([GKEY]).forEach(function (k) { keys[k] = rawGet(k); });
    var s = JSON.stringify({ at: Date.now(), keys: keys }), web = false;
    if (canSave) { try { localStorage.setItem(BACKUP_KEY, s); web = localStorage.getItem(BACKUP_KEY) === s; } catch (e) { web = false; } }
    if (!Native.inApp) return web;
    return Native.call('Preferences', 'set', { key: BACKUP_KEY, value: s }).then(function () { return true; }, function () { return web; });
  }
  function backupOf(s) { var b = parseOr(s, null); return b && b.at > 0 && b.keys && typeof b.keys === 'object' ? b : null; }
  var phoneBackup = null;
  function readBackup() {
    var b = backupOf(rawGet(BACKUP_KEY));
    if (b || !Native.inApp) return Promise.resolve(b);
    return Native.prefGet(BACKUP_KEY).then(backupOf, function () { return null; });
  }
  // Put this device back: sync off, every backed-up key written back (here and on the phone), then a fresh start
  function putBack() {
    readBackup().then(function (b) {
      if (!b) { toast("Couldn't find the copy of this device.", 'warn'); return; }
      syncEng.off();
      capture(true);
      var keys = PHONE_KEYS().concat([GKEY]).filter(function (k) { return Object.prototype.hasOwnProperty.call(b.keys, k); });
      holdWrites = true;
      var writeWeb = function () { keys.forEach(function (k) { var v = b.keys[k]; try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} if (v == null) delete mem[k]; else mem[k] = v; }); };
      writeWeb();
      // The phone's copies too, after any save still on its way there, so the restore at start finds the same
      var phone = !Native.inApp ? Promise.resolve() : new Promise(function (res) { setTimeout(res, 450); }).then(function () {
        return Promise.all(keys.filter(function (k) { return k !== GKEY; }).map(function (k) {
          var v = b.keys[k];
          return (v == null ? Native.call('Preferences', 'remove', { key: k }) : Native.call('Preferences', 'set', { key: k, value: v })).catch(function () {});
        }).concat([Native.call('Preferences', 'set', { key: LINK_KEY, value: 'null' }).catch(function () {})]));
      });
      toast('Putting this device back as it was…');
      phone.then(function () { writeWeb(); setTimeout(function () { location.reload(); }, 300); });
    });
  }
  function syncChanged() { if ($('#syncDlg').open) fillSync(); if ($('#checkDlg').open) fillCheck(); }
  function syncTouched(doc) {
    syncEng.touched(doc);
    if (!syncEng.state().on) return;
    clearTimeout(syncTimer); syncTimer = setTimeout(syncCheck, 8100); // the engine pushes a store 8 s after its last change
  }
  function syncCheck() { return syncEng && syncEng.state().on ? syncEng.check().then(updateDot) : Promise.resolve(); }
  // The self-check's line, only while sync is on
  function syncLine() {
    var st = syncEng && syncEng.state(); if (!st || !st.on) return null;
    var offline = navigator.onLine === false;
    if (st.lastErr && Date.now() - st.errSince >= 5 * 60000 && !offline) return { ok: 0, text: 'Sync has not worked since ' + hhmm(st.lastOk || st.errSince) + ': ' + st.lastErr.replace(/\.$/, '') + '. Your changes are safe on this device.' };
    if (st.lastErr || !st.lastOk) return { ok: 2, text: 'Sync: checking…' };
    return { ok: 1, text: 'Sync: up to date, checked ' + hhmm(st.lastOk) };
  }
  function syncCounts() {
    var ticked = 0;
    cs.list().forEach(function (c) { Object.keys(c.ticks || {}).forEach(function (v) { if (c.ticks[v] === 1) ticked++; }); });
    return { ch: lib.sources().length, ticked: ticked };
  }
  function fillSync() {
    var st = syncEng.state(), h = '', msg = syncMsg ? '<div class="msgline err" role="status">' + esc(syncMsg) + '</div>' : '';
    if (syncView === 'busy') h = '<p class="syncst" role="status"><b>Checking…</b></p>';
    else if (syncView && syncView.join) {
      var n = syncCounts();
      h = '<p>Join your shelf on this device? It has ' + n.ch + ' channel' + (n.ch === 1 ? '' : 's') + ' and ' + n.ticked + ' ticked episode' + (n.ticked === 1 ? '' : 's') + ' of its own.</p>' + msg +
        '<button type="button" class="primary" data-act="sync-join" data-id="add">Add them to my shelf</button>' +
        '<p class="small">For a device you already use Shelf on.</p>' +
        '<button type="button" class="ghost" data-act="sync-join" data-id="replace">Replace them with my shelf</button>' +
        '<p class="small">For a new device, or one with nothing worth keeping. A copy is kept first.</p>' +
        '<button type="button" class="ghost" data-act="sync-close">Not now</button>';
    } else if (!st.on) {
      h = '<p>Keep this device the same as your others: channels, sections, spots, course ticks, marks and speeds.</p>' + msg +
        '<button type="button" class="primary" data-act="sync-start">Start sync here</button>' +
        '<p class="small">Already started on another device? Open its link on this one.</p>';
    } else {
      var line = st.lastErr ? st.lastErr : st.lastOk ? 'In sync · checked ' + hhmm(st.lastOk) : 'Checking…';
      h = '<p class="syncst" role="status"><b>' + esc(line) + '</b></p>' + msg +
        '<button type="button" class="primary" data-act="sync-copy">Copy link for another device</button>' +
        '<button type="button" class="ghost" data-act="sync-off">Turn sync off</button>';
      var b = backupOf(rawGet(BACKUP_KEY)) || phoneBackup;
      if (b) h += '<button type="button" class="ghost" data-act="sync-back">' + (syncSure ? 'Tap again to put this device back as it was on ' : 'Put this device back as it was on ') + esc(dayTime(b.at)) + '</button>';
    }
    setHTML($('#syncBody'), h);
  }
  function openSync() {
    syncView = null; syncMsg = ''; syncSure = false; fillSync(); openDlg($('#syncDlg'));
    if (!backupOf(rawGet(BACKUP_KEY)) && Native.inApp) readBackup().then(function (b) { phoneBackup = b; if ($('#syncDlg').open) fillSync(); });
  }
  function openSyncJoin(key) {
    if (!syncEng) return;
    var st = syncEng.state();
    if (st.on && st.link.slice(-64) === key) { toast('This device is already in sync with that shelf.'); syncCheck(); return; }
    syncView = { join: key }; syncMsg = ''; syncSure = false; fillSync(); openDlg($('#syncDlg'));
  }
  function syncDone(r) { syncView = null; syncMsg = r && !r.ok && !syncEng.state().on ? r.reason : ''; fillSync(); updateDot(); }
  function syncAct(act, b) {
    if (act === 'sync-open') { $('#checkDlg').close(); openSync(); }
    else if (act === 'sync-close') { syncView = null; $('#syncDlg').close(); }
    else if (act === 'sync-start') { syncView = 'busy'; syncMsg = ''; fillSync(); syncEng.start().then(syncDone); }
    else if (act === 'sync-join') {
      var jk = syncView && syncView.join; if (!jk) return;
      syncView = 'busy'; syncMsg = ''; fillSync();
      syncEng.join(jk, b.getAttribute('data-id')).then(function (r) { syncDone(r); if (r && !r.ok && syncEng.state().on) { syncMsg = r.reason; fillSync(); } });
    }
    else if (act === 'sync-copy') copyText(syncEng.state().link, function () { toast('Copied. Open it on the other device. In the Shelf app, paste it into Search. Anyone with this link can read your shelf, so send it only to yourself.', '', null, 10000); });
    else if (act === 'sync-off') { syncEng.off(); syncMsg = ''; syncSure = false; fillSync(); updateDot(); toast('Sync is off on this device. Everything here stays.'); }
    else if (act === 'sync-back') { if (!syncSure) { syncSure = true; fillSync(); return; } syncSure = false; putBack(); }
  }
  function syncBoot() {
    syncEng = SyncLink.create({
      get: rawGet, set: function (k, s) { rawSet(k, s); }, del: rawDel, post: syncPost, now: function () { return Date.now(); },
      subtle: window.crypto && window.crypto.subtle, random: function (n) { return window.crypto.getRandomValues(new Uint8Array(n)); },
      CompressionStream: window.CompressionStream, DecompressionStream: window.DecompressionStream,
      url: SYNC_URL, linkBase: location.origin + location.pathname, docs: syncDocs(), backup: syncBackup, changed: syncChanged
    });
    $('#syncDlg').addEventListener('close', function () { syncView = null; syncSure = false; });
    // When checks run: now (the restore at start is done), coming back to the page, back online, every 20 s while
    // visible, and 8 s after a change (syncTouched). Leaving the page: everything that differs goes at once.
    syncCheck();
    setInterval(function () { if (document.visibilityState === 'visible') syncCheck(); }, 20000);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') syncCheck(); else if (syncEng.state().on) syncEng.flush(); });
    window.addEventListener('online', syncCheck);
  }

  // ---------- Start ----------
  var restored = false, restoreFailed = false;
  function parseOr(s, bad) { try { var v = JSON.parse(s); return v && typeof v === 'object' ? v : bad; } catch (e) { return bad; } }
  // Which channel list to keep. Copies of the same list (same born): the one with more saves wins, and on a tie of
  // two copies from before save counting the phone's (it was written first). Two different lists: the older one,
  // since a list started from scratch while the phone couldn't be read must not replace the real one.
  function pickLibrary(web, phone) {
    if (!phone) return null; if (!web) return phone;
    if (web.born !== phone.born) return (phone.born || 0) < (web.born || 0) ? phone : null;
    var wr = web.rev || 0, pr = phone.rev || 0;
    return pr > wr || (pr === wr && !wr) ? phone : null;
  }
  function restoreFromPhone(wait) {
    if (!Native.inApp) return Promise.resolve();
    var keys = PHONE_KEYS().concat([LINK_KEY]);
    wait = wait || 2000;
    return withTimeout(Promise.all(keys.map(Native.prefGet)), wait, 'slow').then(function (r) {
      // Read and check everything first; a damaged phone record is ignored (the web copy then replaces it).
      // Nothing in here may throw: an exception would stop boot() and leave Home blank with no way out.
      try {
        var BAD = {}, ph = r.map(function (x) { return x == null ? null : parseOr(x, BAD); });
        ph = ph.map(function (x) { return x === BAD ? null : x; });
        var writes = [];
        if (ph[0]) { var m = Core.merge(load(KEY, {}), records(ph[0])); if (m.added || m.updated || !rawGet(KEY)) writes.push([KEY, JSON.stringify(m.videos)]); }
        if (ph[1] && !rawGet(PREF)) writes.push([PREF, r[1]]);
        if (ph[2]) { var la = load(AKEY, {}), pa = records(ph[2]); Object.keys(pa).forEach(function (g) { if (!la[g] || (pa[g].updated || 0) > (la[g].updated || 0)) la[g] = pa[g]; }); writes.push([AKEY, JSON.stringify(la)]); }
        if (ph[3] && pickLibrary(load(Library.KEY, null), ph[3])) writes.push([Library.KEY, r[3]]);
        if (ph[4]) { var lc = load(Courses.KEY, null); if (!lc || (ph[4].saved || 0) > (lc.saved || 0)) writes.push([Courses.KEY, r[4]]); }
        if (ph[5]) { var lm = load(Marks.KEY, null); if (!lm || (ph[5].saved || 0) > (lm.saved || 0)) writes.push([Marks.KEY, r[5]]); }
        if (ph[6]) { var lg = load(AI.KEY, null); if (!lg || (ph[6].saved || 0) > (lg.saved || 0)) writes.push([AI.KEY, r[6]]); }
        // The sync link, when the web view lost it. Its versions are dropped, so the first check takes every store
        // from the sync store and merges it before anything is put back (the data here came from the phone too)
        if (ph[7] && /^[0-9a-f]{64}$/.test(ph[7].key || '') && !rawGet(LINK_KEY) && !linkGone) { var lk = ph[7]; lk.docs = {}; writes.push([LINK_KEY, JSON.stringify(lk)]); }
        writes.forEach(function (w) { rawSet(w[0], w[1], false); });
        restored = true; restoreFailed = false;
      } catch (e) { restoreFailed = true; }
    }, function () { if (wait < 6000) return restoreFromPhone(6000); restoreFailed = true; }); // slow phone: one longer try, then a Try again in the self-check
  }
  // Only entries shaped like records (a null or stray value in a phone copy is dropped, not merged)
  function records(o) { var out = {}; if (o && typeof o === 'object' && !Array.isArray(o)) Object.keys(o).forEach(function (k) { if (o[k] && typeof o[k] === 'object') out[k] = o[k]; }); return out; }
  function boot() {
    videos = load(KEY, {}); prefs = load(PREF, {}); arec = load(AKEY, {});
    // A Step 2 CK goal saved on an old exam day moves to the real one (moveOldGoal). Made before the snapshot and saved
    // without savePrefs, so it is not stamped as a change Mo made now
    if (moveOldGoal()) store(PREF, prefs);
    prefSnap = prefShared(prefs);
    applyGoal(); applyLook();
    lib = Library.create({
      load: rawGet,
      save: function (k, v) { rawSet(k, v, k === Library.KEY); }, // the feed cache stays in the web view; the library itself is mirrored to the phone
      fetchText: fetchText
    });
    cs = Courses.create({
      load: rawGet,
      save: function (k, v) { rawSet(k, v, k === Courses.KEY); }, // ticks go to the phone too; the episode lists stay here
      fetchText: fetchText, postJSON: postJSON, now: function () { return Date.now(); },
      apiKey: function () { return prefs.apiKey || ''; },
      watched: function (vid) { return !!(videos[vid] && videos[vid].done); }
    });
    // Keep the phone's copy complete even before anything changes
    // Only after the phone's copy was read and merged, so a slow or empty start can't overwrite it
    if (Native.inApp && restored) PHONE_KEYS().concat([LINK_KEY]).forEach(function (k) { var v = rawGet(k); if (v) Native.prefSet(k, v); });
    marks = Marks.create({ load: rawGet, save: function (k, v) { rawSet(k, v); } });
    ai = AI.create({ load: rawGet, save: function (k, v) { rawSet(k, v); }, now: function () { return Date.now(); }, key: function () { return aiKey; }, post: aiPost, onChange: renderAiSoon });
    if (Native.inApp) Native.prefGet(AI.KEY_PREF).then(function (k) { aiKey = k || ''; testAi(); updateDot(); if (lastRefresh) autoSummaries(); }, function () {});
    if (restoreFailed) setTimeout(function () { toast("The phone's storage didn't answer, so changes aren't backed up to it yet. Tap the self-check to try again.", 'warn'); }, 800);
    buildSeg('#vSeg', 'v'); buildSeg('#nSeg', 'a'); buildRates();
    initAudio();
    var m = location.hash.match(/^#shelf=([A-Za-z0-9_-]+)/);
    if (m) { importShelf(m[1]); try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} }
    renderHome(); renderAudio(); renderTabs();
    syncBoot();
    openIncoming();
    loadYT();
    updateDot();
    if (Native.inApp) Native.checkYT().then(updateDot); // the corner turns green as soon as the sign-in is known
    setInterval(updateDot, 5000);
    setInterval(function () { if (document.visibilityState === 'visible') applyLook(); if (!stack.length && document.visibilityState === 'visible') keepTyping(renderHome); }, 60000);
    window.addEventListener('online', function () { updateDot(); if (ai) ai.retryHeld(); }); window.addEventListener('offline', updateDot);
    if (!canSave && !Native.inApp) setTimeout(function () { toast('Your browser is blocking saving, so nothing will be remembered. Tap the self-check for how to fix it.', 'warn'); }, 600);
    refreshAll(false);
    catchUp(); // Shelf was closed by iOS while the video played in YouTube
    refreshLastYT(true);
    watchBoot();
    // Test hook
    window.__shelf = { renderAll: renderAll, get videos() { return videos; }, get audio() { return arec; }, get lib() { return lib; }, get engine() { return engine; }, get sync() { return syncEng; }, syncNow: function () { return syncEng.check(); }, checks: checks, watchSnap: watchSnap, watchNowState: watchNowState, capture: capture, catchUp: catchUp, refreshLastYT: refreshLastYT, checkBuild: checkBuild, healAgain: function () { healAt = 0; },
      get current() { return current; }, get vTimer() { return vTimer; }, get marks() { return marks; }, get prefs() { return prefs; }, refreshAll: refreshAll, handleText: handleText, get stack() { return stack; }, get courses() { return cs; }, get ai() { return ai; }, get twins() { return twins; }, get podYt() { return podYt; }, syncTwin: syncTwin, renderHome: renderHome, push: push, get ytHist() { return ytHist; }, applyLook: applyLook, lookState: lookState, idle: function () { touchedAt = 0; videoTick(); }, get busy() { return refreshing || cs.busy || !lib.sources().length && feedsOn && !lib.seedMisses.length; } };
  }
  // Home must draw whatever the phone's storage did
  restoreFromPhone().catch(function () { restoreFailed = true; }).then(boot);
})();
