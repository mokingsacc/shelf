// Runs on YouTube's own pages (top frame only, so players embedded in Shelf are untouched).
// Always: hides the home page, Shorts, trending and suggested videos, and turns autoplay off.
// With the switch on (storage "bounce"), sends any page but this tab's passed page to Shelf, also when YouTube moves
// inside the page (clicking its logo loads no page, so the redirect rules never see it).
(function () {
  var SHELF = 'https://mokingsacc.github.io/shelf/';
  var PASSED = 'shelf-passed';
  var FEEDS = ['/feed/trending', '/feed/explore', '/feed/news_destination', '/gaming'];
  // A copy of the start of quiet.json, in force before it loads, so a feed never flashes
  var FIRST = ['home', 'shorts', 'feeds'].reduce(function (a, at) {
    return a.concat(['html[data-shelf-at="' + at + '"] ytd-page-manager', 'html[data-shelf-at="' + at + '"] #page-manager']);
  }, []);
  var AUTOPLAY = '.ytp-autonav-toggle-button[aria-checked="true"]';
  var AUTOPLAY_RE = /^\.ytp-[a-z0-9-]+(\[aria-checked="true"\])?$/;
  var LINE_CSS = '#shelf-quiet{position:fixed;top:40%;left:0;right:0;z-index:1;text-align:center;pointer-events:none;' +
    'font:14px/1.6 Roboto,Arial,sans-serif;color:var(--yt-spec-text-secondary,#606060)}' +
    '#shelf-quiet a{pointer-events:auto;color:inherit;text-decoration:underline;margin-left:6px}';
  var style = document.createElement('style');
  var bundled = null, stored = null, list = null;
  var bounce = null; // the switch; null until storage has answered
  var lastHref = '', leaving = false, line = null;
  var lookUntil = 0, clicked = false; // autoplay: looked for after each navigation, clicked at most once

  function where() {
    var p = location.pathname;
    if (p === '/') return 'home';
    if (p.indexOf('/shorts') === 0 || p === '/feed/shorts') return 'shorts';
    if (FEEDS.some(function (f) { return p === f || p.indexOf(f + '/') === 0; })) return 'feeds';
    return 'other';
  }
  // Which page this is, for the passed page: the first part of the path, plus the video or the playlist
  function key() {
    var q = new URLSearchParams(location.search);
    var k = location.pathname.split('/')[1] || '';
    if (k === 'watch') k += ' ' + (q.get('v') || '');
    if (k === 'playlist') k += ' ' + (q.get('list') || '');
    return k;
  }
  // Selectors only: nothing that could close the rule and add other CSS
  function okList(o) {
    return !!o && typeof o.v === 'number' && Array.isArray(o.hide) &&
      o.hide.every(function (s) { return typeof s === 'string' && !/[{}<>@;]/.test(s); });
  }
  // One rule per selector, so one the browser does not know drops alone
  function paint() {
    list = bundled;
    if (stored && (!bundled || stored.v > bundled.v)) list = stored;
    style.textContent = FIRST.concat(list ? list.hide : []).map(function (s) { return s + '{display:none !important}'; }).join('\n') + '\n' + LINE_CSS;
  }
  function allowed() {
    if (location.pathname.indexOf('/signin') === 0) return true;
    var k = null;
    try { k = sessionStorage.getItem(PASSED); } catch (e) {}
    return k !== null && k === key();
  }
  function leave() {
    leaving = true;
    var p = location.pathname;
    location.replace(p === '/watch' || p === '/playlist' ? SHELF + '#open=' + location.href : SHELF);
  }
  // The quiet line on an emptied page, built without HTML strings (YouTube enforces Trusted Types)
  function showLine(on) {
    if (on && !line) {
      line = document.createElement('div');
      line.id = 'shelf-quiet';
      line.appendChild(document.createTextNode('Nothing here on purpose.'));
      var a = document.createElement('a');
      a.href = SHELF;
      a.textContent = 'Open Shelf';
      line.appendChild(a);
    }
    if (on && !line.isConnected && document.body) document.body.appendChild(line);
    if (!on && line && line.isConnected) line.remove();
  }
  function autoplayOff() {
    if (clicked || Date.now() > lookUntil) return;
    var sel = list && typeof list.autoplayOff === 'string' && AUTOPLAY_RE.test(list.autoplayOff) ? list.autoplayOff : AUTOPLAY;
    var b = document.querySelector(sel);
    if (b) { clicked = true; b.click(); }
  }
  function check() {
    var root = document.documentElement;
    if (!root || leaving) return;
    if (!style.isConnected) root.appendChild(style);
    var at = where();
    if (root.getAttribute('data-shelf-at') !== at) root.setAttribute('data-shelf-at', at);
    if (location.href !== lastHref) { lastHref = location.href; lookUntil = Date.now() + 20000; clicked = false; }
    if (bounce === true && !allowed()) return leave();
    showLine(at !== 'other');
    autoplayOff();
  }

  // Arriving from Shelf (its links carry shelf=pass): this page stays allowed in this tab
  if (new URLSearchParams(location.search).get('shelf') === 'pass') {
    try { sessionStorage.setItem(PASSED, key()); } catch (e) {}
  }
  // The list that came with the extension: quiet.js runs just before this file and holds a copy of quiet.json
  if (typeof SHELF_QUIET !== 'undefined' && okList(SHELF_QUIET)) bundled = SHELF_QUIET;
  paint();
  if (document.documentElement) check();
  else {
    var wait = new MutationObserver(function () { if (document.documentElement) { wait.disconnect(); check(); } });
    wait.observe(document, { childList: true });
  }
  ['yt-navigate-start', 'yt-navigate-finish', 'popstate'].forEach(function (n) { window.addEventListener(n, check, true); });
  // Once a second: a cheap look at the address, and the autoplay switch while it is being looked for
  setInterval(function () {
    if (location.href !== lastHref || !style.isConnected) check();
    else autoplayOff();
  }, 1000);

  chrome.storage.local.get(['bounce', 'quiet'], function (o) {
    bounce = !!(o && o.bounce === true);
    stored = o && okList(o.quiet) ? o.quiet : null;
    paint();
    check();
  });
  chrome.storage.onChanged.addListener(function (c, area) {
    if (area !== 'local') return;
    if (c.quiet) { stored = okList(c.quiet.newValue) ? c.quiet.newValue : null; paint(); }
    if (c.bounce) { bounce = c.bounce.newValue === true; check(); }
  });
})();
