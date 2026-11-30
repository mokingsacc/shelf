var SHELF = 'https://mokingsacc.github.io/shelf/';
var on = false;
function ask(msg) {
  return new Promise(function (res) {
    chrome.runtime.sendMessage(msg, function (r) { void chrome.runtime.lastError; res(r || {}); });
  });
}
function show(r) {
  on = !!(r && r.bounce);
  document.getElementById('state').textContent = on ? 'YouTube opens Shelf.' : 'YouTube is open, without its feeds.';
  document.getElementById('toggle').textContent = on ? 'Let YouTube open again' : 'Open Shelf instead of YouTube';
}
document.getElementById('toggle').addEventListener('click', function () {
  ask({ op: 'bounce', on: !on }).then(show);
});
document.getElementById('open').addEventListener('click', function () {
  chrome.tabs.query({ url: SHELF + '*' }, function (tabs) {
    if (tabs && tabs.length) {
      chrome.tabs.update(tabs[0].id, { active: true });
      chrome.windows.update(tabs[0].windowId, { focused: true });
    } else chrome.tabs.create({ url: SHELF });
    window.close();
  });
});
ask({ op: 'state' }).then(show);
