This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Payments (Stripe Connect)

Paid tickets are **direct charges** on each host's connected Stripe account. Stripe's
processing fee is debited from the host; Commons takes `communities.platform_fee_bps`
(default 500 = 5%) of the base ticket price as an application fee. Fee maths lives in
`lib/fees.ts` (`npm test` runs its unit tests).

### Environment variables

| Variable | Purpose |
| --- | --- |
| `STRIPE_SECRET_KEY` | Platform secret key |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the **platform** webhook endpoint |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | Signing secret for the **Connect** webhook endpoint |
| `NEXT_PUBLIC_SITE_URL` | Public origin, e.g. `https://commons-khaki.vercel.app` (Checkout + onboarding return URLs) |

### Stripe webhook endpoints

Both point at `https://<site>/api/webhooks/stripe`; the route accepts either signing secret.

1. **Platform endpoint** ("Events on your account") — `account.updated`
2. **Connect endpoint** ("Events on connected accounts") — `checkout.session.completed`,
   `checkout.session.expired`, `account.updated`

Checkout sessions live on the host's account, so `checkout.session.*` only arrive at the
Connect endpoint. Locally:

```bash
stripe listen --forward-to localhost:3000/api/webhooks/stripe --forward-connect-to localhost:3000/api/webhooks/stripe
```

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
