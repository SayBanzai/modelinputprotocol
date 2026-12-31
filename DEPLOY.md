# Deploying `modelinputprotocol.org` + `modelinputprotocol.com` (Hostinger -> Cloudflare Workers)

## Dual-Domain Split & Edge Architecture
- **Worker name**: `modelinputprotocol-org` (`packages/mip/worker/wrangler.jsonc`)
- **KV namespace**: `MIP_LICENSES` (`8640566f0df54ce0b2e9947fb40f5c13`) — stores idempotent `sess:<checkout_session_id>` -> signed Ed25519 `mip.seat-license/v1` records (`7`-day TTL).
- **`https://modelinputprotocol.org`** — Neutral Apache-2.0 open standard, JSON Schema (`/schema/v0.1.json`), Registry (`/registry.json`), SVG Badges (`/badge/:hostId.svg`, `/badge/:hostId-coexistence.svg`), MCP Registry domain proof (`/.well-known/mcp-registry-auth`), Ed25519 verification (`/api/verify-cert`), and readiness probe (`/api/health`).
- **`https://modelinputprotocol.com`** — Commercial hub for Reference Host #1 (Banzai), Stripe Checkout (`/api/checkout`), instant Ed25519 seat license fulfillment (`/api/fulfill`, `/api/stripe-webhook`), and paid vendor certification.

## 1. Point Both Hostinger Domains to Cloudflare DNS
1. Create a Cloudflare account and add both `modelinputprotocol.org` and `modelinputprotocol.com`.
2. Copy the two assigned Cloudflare nameservers (e.g. `*.ns.cloudflare.com`).
3. In Hostinger hPanel -> **Domains** -> select `modelinputprotocol.org` -> **DNS / Nameservers** -> **Change nameservers** -> paste the Cloudflare nameservers and save.
4. Repeat for `modelinputprotocol.com`.

## 2. Generate Authority Ed25519 Keys, Configure Secrets & Deploy Worker
The Worker supports two checkout modes:
- **Least-privilege Payment Link mode (production default)**: sets `STRIPE_LINK_PRO`, `STRIPE_LINK_TEAM`, `STRIPE_LINK_CERT` + `STRIPE_WEBHOOK_SECRET` + `MIP_LICENSES` KV + Ed25519 keys. No `STRIPE_SECRET_KEY` is required on the edge Worker.
- **API Checkout mode (optional)**: sets `STRIPE_SECRET_KEY` + `STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM`, `STRIPE_PRICE_CERT` (`allow_promotion_codes=true` is enabled automatically on created sessions).

`wrangler.jsonc` sets `"keep_vars": true` and enables Cloudflare Workers Logs + Traces (`observability.enabled`, `observability.logs.enabled`, `observability.traces.enabled`) so dashboard-configured secrets/vars are never wiped on deploy and structured JSON webhook/error logs are searchable in Cloudflare Observability.

```bash
cd packages/mip/worker
npx wrangler login

# Generate the MIP Authority Ed25519 signing keypair (keep .priv.pem secret!)
node ../bin/mip.mjs keygen --out ~/.mip-authority --prefix mip-auth

# Configure Wrangler secrets (Payment Link least-privilege mode)
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put STRIPE_LINK_PRO
npx wrangler secret put STRIPE_LINK_TEAM
npx wrangler secret put STRIPE_LINK_CERT
npx wrangler secret put MIP_AUTHORITY_KEY_ID
npx wrangler secret put MIP_AUTHORITY_PUBKEY_PEM < ~/.mip-authority/mip-auth-*.pub.pem
npx wrangler secret put MIP_AUTHORITY_PRIVKEY_PEM < ~/.mip-authority/mip-auth-*.priv.pem

# Optional: API Checkout mode secrets (instead of or alongside STRIPE_LINK_*)
# npx wrangler secret put STRIPE_SECRET_KEY
# npx wrangler secret put STRIPE_PRICE_PRO
# npx wrangler secret put STRIPE_PRICE_TEAM
# npx wrangler secret put STRIPE_PRICE_CERT

# Validate bundle & bindings without deploying
npx wrangler deploy --dry-run

# Deploy Worker + static site
npx wrangler deploy
```

## 3. Attach Both Custom Domains in Cloudflare
In Cloudflare Dashboard -> **Workers & Pages** -> `modelinputprotocol-org` -> **Settings** -> **Domains & Routes** -> **Add Custom Domain**:
- `modelinputprotocol.org`
- `www.modelinputprotocol.org` (auto-redirects `301` to apex)
- `modelinputprotocol.com`
- `www.modelinputprotocol.com` (auto-redirects `301` to apex)

## 4. Configure Stripe Webhook Endpoint
In Stripe Dashboard -> **Developers** -> **Webhooks** -> **Add endpoint**:
- URL: `https://modelinputprotocol.com/api/stripe-webhook`
- Events to subscribe:
  - `checkout.session.completed` (idempotently signs & stores `sess:<id>` in `MIP_LICENSES`; duplicate deliveries return `{ ok: true, fulfilled: true, idempotent: true }` with the original license)
  - `customer.subscription.deleted` (structured JSON audit log)
  - `invoice.payment_failed` (structured JSON warning log)
- Copy the signing secret (`whsec_...`) into `npx wrangler secret put STRIPE_WEBHOOK_SECRET`.

## 5. Stripe CLI Re-Auth & 100%-Off Promo Code Live Checkout Test Runbook

### 5.1 Re-Authenticate Stripe CLI (`banzai` project)
```bash
# Browser-based re-auth for the banzai Stripe CLI profile
stripe login --project-name banzai

# For headless / agent / non-TTY shells, use the two-step non-interactive flow:
# stripe login --project-name banzai --non-interactive
# stripe login --project-name banzai --complete '<poll-url-from-json>'

# Confirm active profile and account status
stripe config --list --project-name banzai
stripe whoami --project-name banzai
```
> If running live-mode commands (`--live`), confirm `stripe whoami --project-name banzai` shows live access (or switch accounts with `stripe switch --project-name banzai`).

### 5.2 Create a Single-Use 100%-Off Promo Code (Live Mode)
Ensure **Allow promotion codes** is enabled on the target Stripe Payment Link in Stripe Dashboard (API Checkout sessions created by `POST /api/checkout` already pass `allow_promotion_codes=true`).

```bash
# 1. Create a 100%-off single-use coupon (omit --live for Stripe test mode)
stripe coupons create --live --project-name banzai \
  --percent-off 100 \
  --duration once \
  --max-redemptions 1 \
  --name "MIP Live Smoke Test 100% Off"

# 2. Bind a single-use promotion code to the returned coupon ID (<COUPON_ID>)
stripe promotion_codes create --live --project-name banzai \
  --promotion.type coupon \
  --promotion.coupon <COUPON_ID> \
  --code MIPSMOKE100 \
  --max-redemptions 1 \
  --active=true
```

### 5.3 Execute End-to-End Live Checkout & Fulfillment Verification
1. Start live structured log tailing in a second terminal:
   ```bash
   cd packages/mip/worker
   npx wrangler tail modelinputprotocol-org --format pretty
   ```
2. Open `https://modelinputprotocol.com/commercial` and click **Buy a Pro seat** (or invoke `POST https://modelinputprotocol.com/api/checkout` with `{"sku":"banzai_pro"}` and open `checkoutUrl`).
3. On Stripe Checkout, apply promo code `MIPSMOKE100` so the total becomes `$0.00` (`payment_status: "no_payment_required"`) and complete checkout.
4. Confirm Stripe redirects back to `https://modelinputprotocol.com/?checkout=success&session_id=cs_live_...`, `commercial.js` polls `/api/fulfill?session_id=cs_live_...`, and the signed Ed25519 `mip.seat-license/v1` JSON appears with the **Download mip-license.json** button.
5. Verify the downloaded license offline with Banzai:
   ```bash
   banzai mip-activate ~/Downloads/mip-license.json
   banzai mip-status
   ```
6. **Verify webhook idempotency**: in Stripe Dashboard -> **Developers** -> **Webhooks** -> select the `checkout.session.completed` event -> click **Resend**. Confirm HTTP `200` with `"idempotent": true` and `wrangler tail` logs `"event":"mip_license_idempotent_hit"` without re-signing a duplicate license.
7. **Clean up test artifacts** in Stripe immediately after verification:
   ```bash
   stripe promotion_codes update <PROMO_ID> --live --project-name banzai --active=false
   stripe subscriptions cancel <SUB_ID> --live --project-name banzai
   ```

## 6. KV (`MIP_LICENSES`) & Live Endpoint Verification Commands

### 6.1 Remote KV Inspection (`MIP_LICENSES` = `8640566f0df54ce0b2e9947fb40f5c13`)
Always pass `--remote` in Wrangler v4 so commands query production Cloudflare KV instead of local simulation state.

```bash
cd packages/mip/worker

# List all fulfilled checkout session keys in production KV
npx wrangler kv key list --namespace-id 8640566f0df54ce0b2e9947fb40f5c13 --prefix "sess:" --remote

# Read a specific fulfilled session record
npx wrangler kv key get "sess:cs_live_..." --namespace-id 8640566f0df54ce0b2e9947fb40f5c13 --remote --text

# Verify /api/fulfill returns the cached signed license for the same session
curl -sS "https://modelinputprotocol.com/api/fulfill?session_id=cs_live_..."

# Remove a smoke-test KV record after verification (optional)
npx wrangler kv key delete "sess:cs_live_..." --namespace-id 8640566f0df54ce0b2e9947fb40f5c13 --remote
```

### 6.2 Read-Only Production Endpoint & Security Header Audit
```bash
# Readiness health checks (never expose secret values)
curl -sS https://modelinputprotocol.org/api/health
curl -sS https://modelinputprotocol.com/api/health
curl -sS https://modelinputprotocol.com/api/catalog

# Verify production security headers on HTML, SVG badges, and MCP registry proof
curl -sSI https://modelinputprotocol.org/ | grep -iE '^(http/|strict-transport-security|referrer-policy|x-content-type-options)'
curl -sSI https://modelinputprotocol.org/badge/banzai.svg | grep -iE '^(http/|content-type|access-control-allow-origin|strict-transport-security|referrer-policy|x-content-type-options)'
curl -sS https://modelinputprotocol.org/.well-known/mcp-registry-auth

# Verify schema, registry, and www -> apex 301 redirects
curl -sSI https://modelinputprotocol.org/schema/v0.1.json | head -n 10
curl -sSI https://modelinputprotocol.org/registry.json | head -n 10
curl -sSI https://www.modelinputprotocol.org/ | grep -iE '^(http/|location|strict-transport-security)'
curl -sSI https://www.modelinputprotocol.com/ | grep -iE '^(http/|location|strict-transport-security)'
```

## 7. Publish TypeScript & Python SDKs
```bash
cd packages/mip && npm run build && npm publish --access public
cd packages/mip-py && uv build && uv publish
```
