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

// The pages that load no workspace, so the splash in index.html shows only the logo there, not its
// "Loading your workspace…" bar: the routes BootGate lets straight through (components/BootGate.tsx
// BYPASS, /s/<token>, the help center), and the public homepage (lib/publicHome,
// pages/HomePage.tsx) for a signed-out visitor: a deployment with it on, the root, no token saved.
// When a signed-in visitor lands on that root, mark data-boot="app" so the prerendered home.html
// hides its marketing markup behind the normal loading splash until the workspace mounts.
(function () {
  try {
    var p = location.pathname;
    var bypass = ['/login', '/enroll', '/setup', '/team-invite', '/privacy', '/delete-account', '/delete-data', '/download', '/preview/open'].indexOf(p) >= 0 ||
      p.indexOf('/s/') === 0 || p === '/help' || p.indexOf('/help/') === 0;
    var isHomepage = document.documentElement.getAttribute('data-homepage') === 'on' && p === '/';
    var signedIn = !!localStorage.getItem('orbit_token');
    if (bypass || (isHomepage && !signedIn)) {
      document.documentElement.setAttribute('data-boot', 'public');
    } else if (isHomepage && signedIn) {
      document.documentElement.setAttribute('data-boot', 'app');
    }
  } catch (e) {}
})();

// This classic script runs in the head, before the splash markup is parsed.
// Mutation observers run before rendering, so the caption is set on its first paint.
(function () {
  var preference;
  try { preference = localStorage.getItem('orbit-ui-language'); } catch (e) {}
  // Mirror uiLanguagePreference before the app loads. An explicit system choice follows the browser.
  if (preference !== 'system' && preference !== 'en' && preference !== 'zh-Hans' && location.hostname === 'orbitd.work') {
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
    caption.textContent = language === 'zh-Hans' ? '正在加载工作区…' : 'Loading your workspace…';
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
