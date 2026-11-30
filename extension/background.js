// Shelf extension: reads other sites for the Shelf page, and (when switched on) sends YouTube to Shelf.

// Patterns turn into regular expressions ("https://host/path/*"), from the manifest only
function patternToRegExp(p) {
  return new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
}
function fromShelfPage(sender) {
  if (!sender || sender.id !== chrome.runtime.id || !sender.url) return false;
  var m = chrome.runtime.getManifest().content_scripts[0].matches;
  return m.some(function (p) { return patternToRegExp(p).test(sender.url); });
}

var BAD_HEADER = /^(cookie|cookie2|user-agent|origin|referer|host|sec-.*|proxy-.*)$/i;
function allowedUrl(s) {
  var u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return u;
  return null;
}
function isYouTube(u) { return u.hostname === 'youtube.com' || /\.youtube\.com$/.test(u.hostname); }

function doFetch(a) {
  a = a || {};
  var u = allowedUrl(a.url);
  if (!u) return Promise.reject(new Error('That address is not allowed.'));
  var method = String(a.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') return Promise.reject(new Error('That method is not allowed.'));
  var headers = {};
  Object.keys(a.headers || {}).forEach(function (k) { if (!BAD_HEADER.test(k)) headers[k] = String(a.headers[k]); });
  // Only a read of YouTube goes out as the browser's signed-in account; a POST never carries its cookies
  var opts = { method: method, headers: headers, credentials: isYouTube(u) && method === 'GET' ? 'include' : 'omit', cache: 'no-store' };
  if (method === 'POST' && a.body != null) opts.body = typeof a.body === 'string' ? a.body : JSON.stringify(a.body);
  return fetch(u.href, opts).then(function (r) {
    return r.text().then(function (t) { return { status: r.status, ok: r.ok, text: t, url: r.url }; });
  });
}

// The YouTube redirect is a switch (storage "bounce"), off unless Mo turns it on in the popup
function setBounce(on) {
  return chrome.declarativeNetRequest.updateEnabledRulesets(on ? { enableRulesetIds: ['bounce'] } : { disableRulesetIds: ['bounce'] });
}
function state() {
  return chrome.storage.local.get('bounce').then(function (o) { return { bounce: o.bounce === true }; });
}
function settle() {
  return state().then(function (s) { return setBounce(s.bounce); });
}
// Once per install or update: the switch starts off, and the old 15-minute pass is cleared away
function firstRun() {
  return chrome.storage.local.get('bounce').then(function (o) {
    chrome.alarms.clear('bounce-on');
    return chrome.storage.local.remove('bounceOffUntil').then(function () {
      if (typeof o.bounce !== 'boolean') return chrome.storage.local.set({ bounce: false });
    });
  });
}
// Shelf's own reads of YouTube go out the way the phone app's do, without an Origin header: YouTube answers a plain
// request, but its "load more" may refuse one that names an extension as where it comes from
function plainReads() {
  var doms = ['youtube.com'];
  if ((chrome.runtime.getManifest().host_permissions || []).some(function (h) { return /^http:\/\/localhost\//.test(h); })) doms.push('localhost'); // the test's copy
  return chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [100], addRules: [{ id: 100, priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
    condition: { initiatorDomains: [chrome.runtime.id], requestDomains: doms, resourceTypes: ['xmlhttprequest'] } }] }).catch(function () {});
}

// The hide list for YouTube's pages, fixable without reinstalling: Shelf's site serves a newer copy. Kept only when it is
// plain selectors (nothing that could close the rule and add other CSS); guard.js takes it over its own when its v is larger.
// An optional autoplayOff names the autoplay switch; one that is not a plain player class is dropped.
var QUIET_URL = 'https://mokingsacc.github.io/shelf/yt-quiet.json';
var AUTOPLAY_RE = /^\.ytp-[a-z0-9-]+(\[aria-checked="true"\])?$/;
function goodQuiet(o) {
  if (!o || typeof o !== 'object' || typeof o.v !== 'number' || !isFinite(o.v) || !Array.isArray(o.hide) || o.hide.length > 80) return null;
  if (!o.hide.every(function (s) { return typeof s === 'string' && s.length <= 200 && !/[{}<>@;]/.test(s); })) return null;
  var q = { v: o.v, hide: o.hide.slice() };
  if (typeof o.autoplayOff === 'string' && AUTOPLAY_RE.test(o.autoplayOff)) q.autoplayOff = o.autoplayOff;
  return q;
}
function fetchQuiet() {
  return fetch(QUIET_URL, { cache: 'no-store', credentials: 'omit' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (o) {
    var q = goodQuiet(o);
    if (!q) return false;
    return chrome.storage.local.set({ quiet: q }).then(function () { return true; });
  }).catch(function () { return false; });
}

// New files in the folder are picked up without a click: when the manifest on disk names another version, reload,
// once per version (the version reloaded for is remembered, so this can never loop)
function shouldReload(onDisk, running, reloadedFor) { return !!onDisk && onDisk !== running && onDisk !== reloadedFor; }
function selfCheck() {
  return fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (m) {
    var v = m && m.version;
    return chrome.storage.local.get('reloadedFor').then(function (o) {
      if (!shouldReload(v, chrome.runtime.getManifest().version, o.reloadedFor)) return false;
      return chrome.storage.local.set({ reloadedFor: v }).then(function () { chrome.runtime.reload(); return true; });
    });
  }).catch(function () { return false; });
}

function wake() {
  plainReads();
  chrome.alarms.create('quiet', { periodInMinutes: 6 * 60 });
  chrome.alarms.create('self-check', { periodInMinutes: 5 });
  fetchQuiet();
  selfCheck();
  return settle();
}
chrome.alarms.onAlarm.addListener(function (a) {
  if (a.name === 'quiet') fetchQuiet();
  else if (a.name === 'self-check') selfCheck();
});
chrome.storage.onChanged.addListener(function (c, area) { if (area === 'local' && c.bounce) settle(); });
chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener(function () { firstRun().then(wake, wake); });

chrome.runtime.onMessage.addListener(function (msg, sender, send) {
  var fromPopup = sender && sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('popup.html');
  var fromPage = fromShelfPage(sender);
  if (!msg || (!fromPage && !fromPopup)) return false;
  var job;
  if (msg.op === 'fetch' && fromPage) job = doFetch(msg.args);
  else if (msg.op === 'state') job = state();
  else if (msg.op === 'bounce' && fromPopup) job = chrome.storage.local.set({ bounce: msg.on === true }).then(settle).then(state);
  else return false;
  job.then(send, function (e) { send({ error: String((e && e.message) || e) }); });
  return true;
});
