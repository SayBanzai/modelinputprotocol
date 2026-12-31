# Deploying `modelinputprotocol.org` + `modelinputprotocol.com` (Hostinger -> Cloudflare Workers)

## Dual-Domain Split
- **`https://modelinputprotocol.org`** — Neutral Apache-2.0 open standard, JSON Schema (`/schema/v0.1.json`), Registry (`/registry.json`), SVG Badges (`/badge/:hostId.svg`), Ed25519 verification (`/api/verify-cert`), and SDK docs.
- **`https://modelinputprotocol.com`** — Commercial hub for Reference Host #1 (Banzai), Stripe Checkout (`/api/checkout`), instant Ed25519 seat license fulfillment (`/api/fulfill`, `/api/stripe-webhook`), and paid vendor certification.

## 1. Point Both Hostinger Domains to Cloudflare DNS
1. Create a free Cloudflare account and add both `modelinputprotocol.org` and `modelinputprotocol.com`.
2. Copy the two assigned Cloudflare nameservers (e.g. `*.ns.cloudflare.com`).
3. In Hostinger hPanel -> **Domains** -> select `modelinputprotocol.org` -> **DNS / Nameservers** -> **Change nameservers** -> paste the Cloudflare nameservers and save.
4. Repeat for `modelinputprotocol.com`.

## 2. Generate Authority Ed25519 Keys & Deploy Worker
```bash
cd packages/mip/worker
npx wrangler login

# Generate the MIP Authority Ed25519 signing keypair (keep .priv.pem secret!)
node ../bin/mip.mjs keygen --out ~/.mip-authority --prefix mip-auth

# Configure Wrangler secrets
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put STRIPE_PRICE_PRO
npx wrangler secret put STRIPE_PRICE_TEAM
npx wrangler secret put STRIPE_PRICE_CERT
npx wrangler secret put MIP_AUTHORITY_PUBKEY_PEM < ~/.mip-authority/mip-auth-*.pub.pem
npx wrangler secret put MIP_AUTHORITY_PRIVKEY_PEM < ~/.mip-authority/mip-auth-*.priv.pem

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
- Event: `checkout.session.completed`
- Copy the signing secret (`whsec_...`) into `npx wrangler secret put STRIPE_WEBHOOK_SECRET`.

## 5. Publish TypeScript & Python SDKs
```bash
cd packages/mip && npm run build && npm publish --access public
cd packages/mip-py && python3 -m build && twine upload dist/*
```
