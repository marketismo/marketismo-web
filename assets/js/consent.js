(function () {
  var KEY = 'mk-consent';
  var GTM_ID = 'GTM-PH86G99C';
  var GA_ID = 'G-5F8SS1MTLP';
  var gtmLoaded = false;
  var banner = document.getElementById('mk-consent');
  var reopen = document.getElementById('mk-consent-reopen');

  // Google gets nothing until the visitor accepts: GTM (and GA inside it) only loads here.
  function loadGtm() {
    if (gtmLoaded) return;
    gtmLoaded = true;
    window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtm.js?id=' + GTM_ID;
    document.head.appendChild(s);
  }

  function apply(state) {
    var v = state === 'granted' ? 'granted' : 'denied';
    // Stops GA straight away if someone accepts and then changes their mind
    window['ga-disable-' + GA_ID] = v === 'denied';
    gtag('consent', 'update', {
      'ad_storage': v,
      'ad_user_data': v,
      'ad_personalization': v,
      'analytics_storage': v
    });
    window.dataLayer.push({ event: 'mk_consent_update', mk_consent_state: v });
    if (v === 'granted') loadGtm();
  }

  function read() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function save(v) { try { localStorage.setItem(KEY, v); } catch (e) {} }

  var stored = read();
  if (stored === 'granted' || stored === 'denied') { apply(stored); }
  else { banner.hidden = false; }

  banner.addEventListener('click', function (ev) {
    var btn = ev.target.closest('[data-consent]');
    if (!btn) return;
    var state = btn.getAttribute('data-consent');
    save(state);
    apply(state);
    banner.hidden = true;
    if (reopen) reopen.focus();
  });

  if (reopen) {
    reopen.addEventListener('click', function () {
      banner.hidden = false;
      var first = banner.querySelector('[data-consent]');
      if (first) first.focus();
    });
  }
})();
