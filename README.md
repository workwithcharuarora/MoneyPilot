# MoneyPilot — Track Today. Plan Tomorrow.

A free, public, multi-user personal finance application. Milestone 2, Task 01 enables email/password authentication. Financial modules remain previews.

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
  migrations/             Reserved; no SQL or financial tables
  functions/              Reserved; no Edge Functions
```

The public landing page is at `/`. Auth routes are `/login`, `/registration` (alias `/signup`), `/verify-email`, `/forgot-password`, `/reset-password` and `/auth/callback`. Guests opening onboarding or a workspace route are sent to login with an internal return URL.

## Supabase and Netlify setup

1. In Supabase Authentication, enable the Email provider and **Confirm email**. Set the Site URL to `https://moneypilot-finance.netlify.app`.
2. Add `https://moneypilot-finance.netlify.app/auth/callback` to the redirect allowlist. For local development, also allow `http://localhost:4200/auth/callback`.
3. In **Authentication → Email Templates**, set the confirmation and password recovery link targets as shown below. The app supplies the full callback URL through `RedirectTo` and validates these single-use token hashes with Supabase. The URL fragment keeps the token out of hosting request logs. Keep email-provider click tracking off for these links.

   | Template | Link target |
   | --- | --- |
   | Confirm signup | `{{ .RedirectTo }}#token_hash={{ .TokenHash }}&amp;type=email` |
   | Reset password | `{{ .RedirectTo }}#token_hash={{ .TokenHash }}&amp;type=recovery` |

4. Configure custom SMTP and Supabase Auth email rate limits before accepting external accounts. The app adds a 60-second resend cooldown per address in the current tab. Supabase enforces the server-side limits.
5. In Netlify, provide `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` as build environment variables. The feature branch uses the canonical production callback outside loopback development, so use localhost and a test Supabase project for live auth verification before release.

## UI and accessibility

The landing page includes a labelled illustrative dashboard, features, planned how-it-works flow, privacy information, native expandable FAQs and registration links. All financial amounts are fictional. No analytics, external fonts, customer information or bank integrations are included.

Responsive grids and navigation support mobile and desktop. The UI uses semantic landmarks, labelled navigation/theme controls, visible focus, a keyboard skip link, native details/summary, reduced-motion support and light/dark colors. System theme changes are applied live; explicit preferences are stored locally with a storage-denied fallback. Manual assistive-technology review remains advisable before production.

## Data scope

Client-side guards control navigation. Future financial tables must enforce and test per-user row-level security in Supabase. This milestone requires no database migrations.

## Validation

Run `npm ci`, `npm run build` and `npm test` from `frontend`. Angular tests use mocked Supabase responses and do not need real user records. Foundation details are in `docs/task-1-report.md`.
