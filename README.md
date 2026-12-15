# MoneyPilot — Track Today. Plan Tomorrow.

A free, public, multi-user personal finance application. Milestone 2 supports email/password authentication and Google sign-in. The finance MVP adds Accounts, Transactions, and Dashboard. See the [finance MVP guide](docs/finance-mvp.md) for rollout and verification.

## Requirements and local development

- Node.js 24.15+ (validated with 24.19.0), npm 11+
- Angular 22 (CLI 22.2.6; exact dependency versions in `frontend/package-lock.json`)
- Supabase CLI and Docker are optional for future local backend work; neither is needed to view this foundation.

```sh
cd frontend
npm ci
npm start
# http://localhost:4200
npm run build
npm test
```

Netlify builds from `frontend` and publishes `dist/frontend/browser`. The root `netlify.toml` rewrites application routes to `index.html` for direct links and reloads.

## Public environment configuration

Copy `.env.example` to `.env` in the repository root. Leave both values blank to run the preview without Supabase, or set only:

```dotenv
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_your_public_key
```

The `prestart`, `prebuild` and `pretest` hooks generate ignored `frontend/src/environments/environment.generated.ts`. CI may supply the same two environment variables directly. The generator uses an explicit allowlist, requires paired values, HTTPS and a publishable key prefix. It never serializes other environment variables. `.env` supports simple unquoted `KEY=value` entries.

**Both values are public and become part of the browser bundle.** Never put passwords, service-role/secret keys, JWT signing secrets or database connection strings in frontend configuration. The browser client persists sessions and automatically refreshes tokens. MoneyPilot handles email links explicitly through `/auth/callback`. With blank values, the public landing page works and auth forms report that authentication is unavailable.

## Structure

```text
frontend/
  scripts/                Public configuration generation
  src/app/
    core/theme/           Persisted light/dark/system preference
    core/supabase/        Reusable Supabase client
    layouts/              Public and future authenticated page shells
    shared/               Theme control and placeholder page
    features/
      landing/            Public landing page and fictional dashboard preview
      <feature>/          Lazy route configuration for each future feature
  src/environments/       Ignored generated public configuration
supabase/
  config.toml             Local Supabase project configuration
  migrations/             Financial schema and RLS
  tests/                  Isolated PostgreSQL integration tests
  functions/              Reserved; no Edge Functions
```

The public landing page is at `/`. Auth routes are `/login`, `/registration` (alias `/signup`), `/verify-email`, `/forgot-password`, `/reset-password` and `/auth/callback`. Guests opening onboarding or a workspace route are sent to login with an internal return URL.

## Supabase and Netlify setup

1. In Supabase Authentication, enable the Email provider and **Confirm email**. Set the Site URL to `https://moneypilot-finance.netlify.app`.
2. Add `https://moneypilot-finance.netlify.app/auth/callback` to the redirect allowlist. For local development, also allow `http://localhost:4200/auth/callback`.
3. Use the default confirmation and recovery email templates. Supabase verifies its default email link and redirects to `/auth/callback?code=…`. MoneyPilot exchanges the code using the Supabase SDK. Password reset requires the SDK’s verified recovery session.
4. On Free with default SMTP, use an email address belonging to the Supabase project’s organization team. Supabase limits built-in email delivery to team addresses and currently applies a shared two-email-per-hour limit per project. Signup, resend, and recovery share that capacity. MoneyPilot also applies a 60-second verification resend cooldown in the current tab. [Supabase default SMTP limits](https://supabase.com/docs/guides/auth/auth-smtp)
5. In Netlify, provide `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` as build environment variables. Email flows use the canonical Netlify callback outside loopback development.

Open each link on the same site origin and in the same browser profile that requested it. A different browser or a cleared profile lacks the local PKCE verifier. Supabase may have already confirmed your signup address, so try logging in if the exchange fails. For password recovery, request a fresh link from the browser where you plan to open it. Older pending links can lose their verifier when a newer email flow starts.

### Google sign-in

- In Supabase Authentication, keep Google enabled. Allow `https://moneypilot-finance.netlify.app/auth/callback?source=google` in Redirect URLs. For local or review testing, allow the matching origin’s `/auth/callback?source=google` URL. Google OAuth returns to the same origin that started the flow so the browser can exchange the PKCE code.
- In Google Cloud, the authorized redirect URI is the Supabase provider callback (`https://<project-ref>.supabase.co/auth/v1/callback` for the standard hosted project). Keep the Google client secret in the Supabase provider settings. The browser uses only the existing Supabase public configuration.
- Supabase handles automatic linking using provider-verified email and removes unconfirmed identities when applicable. MoneyPilot leaves linking to Supabase and performs no email-based profile lookup or creation. Future financial records and any one-per-user profile must use the Supabase user ID and ownership policies based on `auth.uid()`. [Supabase identity linking](https://supabase.com/docs/guides/auth/identities#how-auth-links-identities)

For a live check on an allowed origin, start from a protected route, sign in with the configured Google test account, and confirm that the app returns to that route. Reload to check session persistence and test logout, cancellation, and a mobile browser. For a verified email account with the same Google address, check that Supabase attaches the Google identity to the existing user ID.

## UI and accessibility

The landing page includes a labelled illustrative dashboard, features, planned how-it-works flow, privacy information, native expandable FAQs and registration links. All financial amounts are fictional. No analytics, external fonts, customer information or bank integrations are included.

Responsive grids and navigation support mobile and desktop. The UI uses semantic landmarks, labelled navigation/theme controls, visible focus, a keyboard skip link, native details/summary, reduced-motion support and light/dark colors. System theme changes are applied live; explicit preferences are stored locally with a storage-denied fallback. Manual assistive-technology review remains advisable before production.

## Data scope

Client-side guards control navigation. The database foundation enforces ownership through Supabase Row Level Security and owner-scoped foreign keys. See the [database foundation guide](docs/database-foundation.md) for the schema, local tests, and migration review.

## Validation

Run `npm ci`, `npm run build` and `npm test` from `frontend`. Angular tests use mocked Supabase responses and do not need real user records. Foundation details are in `docs/task-1-report.md`.
