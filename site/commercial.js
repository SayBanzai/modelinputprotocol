// modelinputprotocol.com: checkout, and the license after it. The Worker (../worker/src/index.ts) answers /api.
const $ = (id) => document.getElementById(id), status = $('checkout-status'), buttons = [...document.querySelectorAll('[data-sku]')];
const params = new URLSearchParams(location.search);

// Nobody can pay before the site can hand over the license.
fetch('/api/catalog').then((r) => r.json()).then((c) => c.checkoutReady && c.fulfillmentReady, () => false).then((ready) => {
  if (ready) return;
  for (const b of buttons) b.disabled = true;
  if (!params.has('session_id')) status.textContent = 'Checkout opens soon.';
});

for (const b of buttons) b.addEventListener('click', async () => {
  status.textContent = 'Opening checkout…';
  try {
    const res = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sku: b.dataset.sku }) });
    const data = await res.json();
    if (res.ok && data.checkoutUrl) location.href = data.checkoutUrl;
    else status.textContent = data.error || `Checkout is not available (${res.status}).`;
  } catch { status.textContent = 'Checkout did not answer. Try again in a moment.'; }
});

if (params.get('checkout') === 'success' && params.get('session_id')) {
  const sid = params.get('session_id');
  let retryTimer = null;
  let attempts = 0;
  const pollFulfill = () => {
    attempts += 1;
    status.textContent = attempts === 1
      ? 'Checking your payment and making your license…'
      : `Waiting for Stripe confirmation (attempt ${attempts}/8)…`;
    fetch(`/api/fulfill?session_id=${encodeURIComponent(sid)}`).then(async (r) => {
      const data = await r.json();
      if (r.status === 202 && data.pending && attempts < 8) {
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { retryTimer = null; pollFulfill(); }, 1500);
        return;
      }
      if (!r.ok || !data.license) { status.textContent = data.error || 'The license could not be made.'; return; }
      const json = JSON.stringify(data.license, null, 2);
      $('license-json-box').textContent = json;
      if (data.activateCommand) $('activate-cmd').textContent = data.activateCommand;
      let revokeTimer = null;
      $('download-license-btn').addEventListener('click', () => {
        const a = document.createElement('a');
        const url = URL.createObjectURL(new Blob([`${json}\n`], { type: 'application/json' }));
        a.href = url;
        a.download = 'mip-license.json';
        a.click();
        if (revokeTimer) clearTimeout(revokeTimer);
        revokeTimer = setTimeout(() => { URL.revokeObjectURL(url); revokeTimer = null; }, 1000);
      });
      $('fulfillment-box').hidden = false;
      status.textContent = '';
      $('fulfillment-box').scrollIntoView({ behavior: 'smooth' });
    }).catch(() => { status.textContent = 'The license service did not answer. Reload this page to try again.'; });
  };
  pollFulfill();
}
