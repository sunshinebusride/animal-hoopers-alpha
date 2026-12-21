# Animal Hoopers alpha: setup

The game in this folder only starts after sign-in (email + 6-digit code). Saves live in Supabase.

## 1. Supabase
1. Create a project (Sydney region).
2. SQL Editor → New query → paste `schema.sql` → Run.
3. Authentication → Emails → "Magic Link" template: add the line `Your code: {{ .Token }}` so players get a 6-digit code. The link in the email also works.
4. Authentication → URL Configuration: set Site URL to the alpha's address (e.g. `https://animal-hoopers.pages.dev`) and add it under Redirect URLs.
5. Project Settings → API: copy the Project URL and the anon public key into `config.js`. Never put the service_role key anywhere in this folder.

## 2. Hosting (Cloudflare Pages)
Connect the GitHub repo. Framework: None. Build command: empty. Output directory: `/`.

## 3. Make Sam admin
Sign in once on the alpha, then run in the SQL Editor:
`update public.profiles set is_admin = true where id = (select id from auth.users where email = 'YOUR_EMAIL');`
Admins get the God profile, the God/Rookie switch and god mode. Everyone else plays as a Rookie under their coach name.

## Notes
- Supabase's built-in email sender is rate-limited (a few emails an hour). Fine for a handful of testers; add your own SMTP (e.g. Resend) before inviting more.
- Phase 1 trusts the browser: a player could edit their own coins. Phase 2 moves coins and pack opens into server functions before any real money.
- Shared tables (card mints, duel results) show coach names, never emails.
