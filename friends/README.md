# Setting up the friends’ copy

A second copy of Ligatures, with its own database and its own Google project, so nothing friends do touches yours. It’s invitation only. Gmail is on, through Google’s sign-in; Log Updates is off.

Do these once.

1. **Cloudflare.** Under Workers & Pages, create a Pages project by direct upload, named `ligatures-friends`, with `main` as its production branch. Then create a D1 database, also named `ligatures-friends`.
2. **Google.** In [Google Cloud](https://console.cloud.google.com), make a new project. Don’t reuse the existing one: its limit of 100 people is for life.
   - Turn on the People API and the Gmail API.
   - On the consent screen, choose External and add these scopes: `contacts`, `gmail.send`, and `gmail.readonly`.
   - Google won’t publish an app without a homepage, a privacy policy, and terms of service. The main copy’s pages (`public/about.html`, `privacy.html`, `terms.html`) describe only that copy, so write the friends’ versions into `friends/public/` under the same names, and use `/about`, `/privacy`, and `/terms` on the friends’ address.
   - Publish the app, so its status is “In production”. In “Testing”, everyone is signed out of Google every seven days. Don’t submit it for verification.
   - Create an OAuth client (Web application) with this redirect address: `https://ligatures-friends.pages.dev/api/auth/google/callback`. If Cloudflare gave the project a different address, use that one.
3. **Secrets.** In the Pages project’s settings, add these for production, as secrets:
   - `GOOGLE_CLIENT_SECRET`, from step 2.
   - `TOKEN_ENCRYPTION_KEY`, from `openssl rand -base64 32`. Keep a copy in a password manager.
   - `INVITE_CODES`, one or more long random codes separated by commas, such as from `openssl rand -hex 16`.
4. **Deploys.** The repository’s `CLOUDFLARE_API_TOKEN` also needs the “Cloudflare Pages: Edit” permission.
5. **Settings.** Put the new client ID and database ID in `wrangler.toml`, next to this file. Neither is a secret. The next push to `main` deploys it.

Invite people with `https://ligatures-friends.pages.dev/?invite=CODE`. Removing a code stops new sign-ups with it; people who already joined keep their accounts.

## Google’s limits

- Google doesn’t need to verify an app used by [fewer than 100 people you know personally](https://developers.google.com/identity/protocols/oauth2/policies). Until it does, people see a “Google hasn’t verified this app” warning, which the sign-in page explains.
- Opening it to people you don’t know needs verification, and Gmail reading then needs the paid yearly security assessment.

## Address lookups

Everyone shares one lookup a second, which is [OpenStreetMap’s limit](https://operations.osmfoundation.org/policies/nominatim/) for a whole app. That suits a handful of friends. For more, set `GEOCODER_URL` to a paid service that works the same way.
