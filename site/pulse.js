// Counts page views in Pulse, our own analytics. No cookies, and nothing is stored in the browser.
(() => {
  // Only the real sites, not previews or a local copy.
  if (!/^modelinputprotocol\.(org|com)$/.test(location.hostname)) return;
  // ponytail: skips EU visitors by time zone, which also skips the rest of Europe. Use the server's country to be exact.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  if (/^(Europe\/|Atlantic\/(Azores|Canary|Madeira|Reykjavik)|Asia\/(Nicosia|Famagusta)|Africa\/Ceuta)/.test(zone)) return;
  navigator.sendBeacon?.(
    'https://pulse-production-c388a2ff.up.railway.app/api/collect',
    JSON.stringify({ a: 'mip', t: 'pv', h: location.hostname, p: location.pathname, r: document.referrer.split(/[?#]/)[0] }),
  );
})();
