# Leaders Secret Santa

Secret Santa for the leaders of فوج صيدا الأول, with one link for the whole group.

- **Leaders** open the main link, tap their name, pick a 4-digit PIN and add a wish list. After the draw, the same link shows who they're buying for and that person's wish list.
- **The organizer** opens `/admin`, signs in with the organizer password, adds names, budget and date, and draws. That page shows who has joined, can reset a leader's PIN, and can show the pairs if needed.

## Run on Render
- Web service: runtime Node, build `npm install`, start `npm start`
- `render.yaml` sets up the web service and links it to the `secret-santa-db` Postgres
- The first visit to `/admin` sets the organizer password (or set `ADMIN_PASSWORD` to fix one)
