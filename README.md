# Exchange Quest

Exchange Quest is a responsive weekly planner and experience journal for an exchange year. It runs in browser-only mode with local storage, or can use an optional password-protected Node and SQLite server for sync, AI ranking, and Google Calendar integration.

## Requirements

- Node.js 22.13 or newer
- npm

## Run in browser-only mode

```sh
npm install
npm run dev
```

Open the Vite URL printed in the terminal. This mode stores the profile, plans, and journal in that browser. The application can be used without configuring a server, AI provider, or Google account.

## GitHub Pages

The public Pages build uses browser-only storage. GitHub Pages does not run the optional Node server, so server login, server-side AI ranking, and OAuth sync are not available on that hosted site. Calendar links and `.ics` downloads continue to work.

The repository's GitHub Actions workflow builds the app for `/Week_Planner/` and deploys it when changes reach `main`. After the first workflow succeeds, the site is available at `https://trol5471.github.io/Week_Planner/`. Vite needs this repository path as its `base` for project Pages deployments; see [Vite's GitHub Pages guide](https://vite.dev/guide/static-deploy#github-pages).

## Run with the optional server

Copy `.env.example` to `.env`, then set a private password and a random session secret of at least 32 characters. Keep `.env` private; it contains credentials.

```sh
cp .env.example .env
```

For example, generate a session secret with `openssl rand -hex 32`. In one terminal start the server, and in another start Vite:

```sh
npm run dev:server
npm run dev
```

The Vite development server proxies API and OAuth requests to port 3001. Sign in under **Settings → Private server**. The server stores one user's data in `.data/exchange-quest.sqlite` by default. Set `APP_DATA_DIR` to a persistent directory when hosting it elsewhere.

For a production build and server:

```sh
npm run build
npm start
```

The Node server serves the built `dist` directory. Put it behind an HTTPS reverse proxy for internet access. Use a persistent disk and one server instance; this SQLite setup is not designed for ephemeral serverless storage or multiple replicas. Back up the database directory securely.

## Optional AI ranking

Set `AI_PROVIDER` to `anthropic` or `openai`, then provide the matching server-side API key and model name in `.env` (`ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`, or `OPENAI_API_KEY` and `OPENAI_MODEL`). Restart the server after changing configuration.

The local planner first filters out activities that do not fit the selected time, budget, location, starting point, and transportation. The AI receives a reduced profile and ranks only that feasible list; deterministic checks still validate the resulting schedule. The AI feature is optional and does not discover live local events.

## Optional Google Calendar sync

1. Create a Google Cloud project, enable the Google Calendar API, and configure OAuth consent.
2. Create an OAuth client of type **Web application**.
3. Add an authorized redirect URI that exactly matches `GOOGLE_REDIRECT_URI`. The local example is `http://localhost:3001/oauth/google/callback`; use your HTTPS domain for a hosted server.
4. Put the client ID and secret in `.env`. Generate a 32-byte token-encryption key with `openssl rand -base64 32` and set it as `TOKEN_ENCRYPTION_KEY`.
5. Restart the server and choose **Settings → Google Calendar → Connect Google Calendar**.

The server requests the Calendar events scope, stores refresh tokens encrypted in SQLite, and syncs approved activities to the primary calendar. Calendar connection and event operations require your own OAuth credentials. If you do not configure them, per-activity Google Calendar links and `.ics` export are available.

Google's setup references: [OAuth 2.0 for web server applications](https://developers.google.com/identity/protocols/oauth2/web-server) and [Create events](https://developers.google.com/workspace/calendar/api/guides/create-events).

## Planner data and practical limits

- Weekly availability, starting point, transport, energy, budget, and commitments are editable separately for each day.
- Unknown transportation blocks car-dependent suggestions. A possible ride remains tentative and is labeled that way.
- Activity duration is a planning estimate. Route travel times are not estimated; leave enough room in the availability window for travel and preparation.
- Suggestions do not assert current opening hours, prices, transit service, or event schedules. Verify those details directly before making plans.
- Place references include [City of Edmundston parks and outdoor spaces](https://edmundston.ca/en/our-city/municipal-facilities/parks-and-outdoor?tmpl=component), [City heritage and culture](https://edmundston.ca/en/our-city/heritage-culture), and [Tourism New Brunswick's Le Prospecteur trail listing](https://tourismnewbrunswick.ca/listing/le-prospecteur-hiking-trails-edmundston).
- The experience journal is private planner data. It is not counseling or a social/popularity score; progress counts activities the user marks completed.
- **Settings → Privacy & your data** can export a JSON backup and delete local or server data. Deleting server data also removes Exchange Quest synced Calendar events, asks Google to revoke the Calendar token, and clears the encrypted token from SQLite. A local copy stays on the device unless separately deleted.

## Checks

```sh
npm test
npm run build
```

AI and Google Calendar provider calls need valid credentials to exercise against those services.
