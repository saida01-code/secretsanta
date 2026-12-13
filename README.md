# Leaders Secret Santa

Secret Santa for the leaders of فوج صيدا الأول, with one link for the whole group.

- **Leaders** open the main link, tap their name, pick a 4-digit PIN and add a wish list. After the draw, the same link shows who they're buying for and that person's wish list.
- **The organizer** opens `/admin`, signs in with the organizer password, adds names, budget and date, and draws. That page shows who has joined, can reset a leader's PIN, and can show the pairs if needed.

## Run on Render
- Web service: runtime Node, build `npm install`, start `npm start`
- Environment variables: `DATABASE_URL` (a Render Postgres) and `ADMIN_PASSWORD`
