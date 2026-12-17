# Northstar agent store

Publish, browse, buy and install Northstar agents. One web-standard handler (`src/app.ts`) runs as a Vercel
Function (`api/index.ts`) and locally (`dev.ts`). Data lives in Postgres (Neon) in production and in
`.data/store.json` locally. Payments use Stripe Checkout; all revenue goes to the store owner's Stripe account
(paying publishers their share would need Stripe Connect, which is not built yet).

## Run locally
```bash
npm install
npm run dev          # http://127.0.0.1:7710  (the app uses this until NORTHSTAR_STORE_URL is set)
npm test
```

## Put it online (Vercel + Neon + Stripe)
1. **Vercel**: sign in at vercel.com, then from this folder run `npx vercel` and accept the defaults.
2. **Database**: in the Vercel project, open **Storage → Create Database → Neon (Postgres)** and connect it to
   the project. That sets `DATABASE_URL`. Tables are created on first use.
3. **Stripe** (test mode first): at dashboard.stripe.com → **Developers → API keys**, copy the secret key into the
   Vercel project's Environment Variables as `STRIPE_SECRET_KEY`.
4. **Webhook**: Stripe → **Developers → Webhooks → Add endpoint** with the URL
   `https://<your-store>.vercel.app/api/stripe/webhook` and the event `checkout.session.completed`. Copy its
   signing secret into Vercel as `STRIPE_WEBHOOK_SECRET`.
5. Optional: `STORE_URL=https://<your-store>.vercel.app` (used in Checkout return links).
6. Redeploy (`npx vercel --prod`), then point Northstar at it: add `NORTHSTAR_STORE_URL=https://<your-store>.vercel.app`
   to Northstar's `.env` and restart the memory service.

Test a purchase with Stripe's test card `4242 4242 4242 4242`, any future date and any CVC.

## API
See the header of `src/app.ts`. Identity is a random per-install key (`Authorization: Bearer …`); the store keeps
only its hash. Specs are validated: only catalog tools, size limits, and calendar/email/Sidekick actions always
require the user's approval.
