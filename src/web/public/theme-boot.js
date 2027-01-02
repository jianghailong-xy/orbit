// Resolve the theme before first paint so dark users never flash a white
// screen. Mirrors lib/theme: 'system' follows the OS, else explicit choice.
//
// A file of its own because the page's Content-Security-Policy (src/web/nginx.conf) runs no inline
// script, and a plain file in public/ because only a classic script holds the parser until it has
// run: a module script, which is what Vite bundles, runs after the first paint.
(function () {
  try {
    var m = localStorage.getItem('orbit-theme') || 'system';
    var dark =
      m === 'dark' ||
      (m === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    // Same first-paint reasoning as the theme above: Safari reads theme-color at
    // load, so setting it here stops the address bar flashing the wrong shade.
    // Hexes mirror --bg-base in index.css (also duplicated in lib/theme.tsx).
    var mc = document.getElementById('theme-color');
    if (mc) mc.setAttribute('content', dark ? '#202023' : '#ffffff');
  } catch (e) {}
})();

// Decide how `#boot` paints before the bundle loads (mirrored from lib/bootScope.ts and verified by
// bootScope.test.ts):
// - `data-boot="app"` on signed-in workspace pages ("Loading your workspace…"), which also hides the
//   prerendered home.html's marketing markup behind the splash on `/`;
// - `data-boot="page"` on other gated pages (Settings, Admin, CLI login, runner browser, and signed-out
//   setup checks) so every gated route shows the progress bar ("Loading…");
// - unset on bypass routes (/login, /s/*, /help/*, etc.) and on the signed-out public homepage.
var bootMode = null;
(function () {
  try {
    var p = location.pathname.replace(/^\/a\/[^/]+(?=\/|$)/, '') || '/';
    var bypass = ['/login', '/enroll', '/setup', '/team-invite', '/join', '/privacy', '/delete-account', '/delete-data', '/download', '/preview/open'].indexOf(p) >= 0 ||
      p.indexOf('/s/') === 0 || p === '/help' || p.indexOf('/help/') === 0;
    var signedIn = !!localStorage.getItem('orbit_token');
    var publicHome = !signedIn && p === '/' && document.documentElement.getAttribute('data-homepage') === 'on';
    if (!bypass && !publicHome) {
      var workspace = signedIn &&
        ['', 'account', 'agents', 'documents', 'drive', 'files', 'following', 'get-started', 'guide', 'invite', 'lists', 'projects',
          'runners', 'scheduled', 'sessions', 'tasks', 'teams', 'waiting', 'welcome', 'wiki', 'workspaces'].indexOf(p.split('/')[1]) >= 0 &&
        (p.indexOf('/runners') !== 0 || /^\/runners\/(?:register|[^/]+\/new)\/?$/.test(p)) &&
        !/^\/(?:drive|files|documents)\/storage(?:\/|$)/.test(p) &&
        !/^\/wiki\/[^/]+\/settings\/?$/.test(p);
      bootMode = workspace ? 'app' : 'page';
      document.documentElement.setAttribute('data-boot', bootMode);
    }
  } catch (e) {}
})();

// This classic script runs in the head, before the splash markup is parsed.
// Mutation observers run before rendering, so the caption is set on its first paint.
(function () {
  var preference;
  try { preference = localStorage.getItem('orbit-ui-language'); } catch (e) {}
  // Mirror uiLanguagePreference before the app loads. An explicit system choice follows the browser.
  if (preference !== 'system' && preference !== 'en' && preference !== 'zh-Hans' && (location.hostname === 'orbitd.work' || location.hostname === 'www.orbitd.work')) {
    preference = 'zh-Hans';
  }
  var language = preference === 'en' || preference === 'zh-Hans' ? preference : 'en';
  if (preference !== 'en' && preference !== 'zh-Hans') {
    var candidates = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ''];
    for (var i = 0; i < candidates.length; i++) {
      var tag = candidates[i].toLowerCase();
      if (/^zh-hant(?:-|$)|^zh-(tw|hk|mo)(?:-|$)|^en(?:-|$)/.test(tag)) break;
      if (/^zh-hans(?:-|$)|^zh-(cn|sg)(?:-|$)|^zh$/.test(tag)) {
        language = 'zh-Hans';
        break;
      }
    }
  }
  document.documentElement.lang = language;
  function paintCaption() {
    var caption = document.querySelector('#boot .boot-cap');
    if (!caption) return false;
    caption.textContent = bootMode === 'app'
      ? (language === 'zh-Hans' ? '正在加载工作区…' : 'Loading your workspace…')
      : (language === 'zh-Hans' ? '正在加载…' : 'Loading…');
    return true;
  }
  if (!paintCaption()) {
    var observer = new MutationObserver(function () {
      if (paintCaption()) observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('DOMContentLoaded', function () { observer.disconnect(); }, { once: true });
  }
})();
