# GlobeTrotter 🌍

**Smart Multi-City Trip & Budget Planner** — plan the trip, split the bill, chase the horizon.

Build day-by-day multi-city itineraries (Ahmedabad → Udaipur → Jaipur), watch budget
health in real time, split shared expenses with automatic who-owes-whom settlement,
clone community trips in one click, and generate smart packing lists.

## Demo accounts

| Role           | Email                            | Password    |
| -------------- | -------------------------------- | ----------- |
| Trip Organizer | `organizer@globetrotter.demo`    | `travel123` |
| Collaborator   | `collaborator@globetrotter.demo` | `travel123` |
| Explorer       | `explorer@globetrotter.demo`     | `travel123` |

## Features

- **Roles** — Organizer (create/publish/invite), Collaborator (suggest, vote, add
  expenses, edit schedules), Public Explorer/Guest (browse + clone public trips).
- **Multi-city itinerary builder** — sequential stops with arrival/departure dates,
  reorderable route timeline, day-by-day activities with time blocks and overlap
  conflict warnings.
- **Live budget & split engine** — estimated vs actual per category
  (Transport/Stay/Food/Activities), category caps, 80%+ health alerts, shared
  expenses with paid-by + split, minimum-transfer settle-up.
- **One-click cloning & sharing** — public share link (`/share/:tripId`, read-only),
  Remix/Clone with automatic date shifting.
- **Smart packing checklist** — auto-generated from duration, season and activity
  types (trekking vs beach vs road trip), check-off progress, custom items.
- **Budget Overrun Simulator** — sliders for extra nights, hotel upgrade % and extra
  activities with live per-person recalculation.
- **Discovery feed** — Pinterest-style masonry gallery with search and filters
  (Under ₹10,000, Weekend, 5-Day Road Trips, Beach, Trekking, Heritage).

## Stack

React 19 + Vite frontend · Express 5 API · JSON file database (seeded demo data) ·
Vercel serverless (`api/` + `vercel.json`, DB in `/tmp` on Vercel) · scrypt password
hashing + hashed token sessions.

> Note: on Vercel the JSON DB lives in ephemeral `/tmp`, so demo data resets when the
> function recycles. Perfect for demos/judging; swap in Postgres for production.

## Run locally

```bash
npm run install:all
npm run dev          # frontend :5173, backend :3001
```

## Verify

```bash
npm run check        # ESLint + Prettier + Vite production build
npm run smoke        # API smoke tests (auth, CRUD, conflicts, split, clone, packing…)
npm run prod         # build + serve everything from Express
```

## Deploy (Vercel Hobby, free, no card)

Import this repo in Vercel with **Root Directory `./`**, **Framework Preset: Other**.
`vercel.json` handles install (`npm ci && npm --prefix frontend ci`), build
(`npm run build`) and output (`frontend/dist`). No environment variables required.

## Security notes

- Auth tokens are HMAC-signed (7-day expiry) so they validate on every
  serverless instance. **Set `AUTH_SECRET` to a long random value in Vercel
  env vars for production** — without it a public demo fallback secret is used
  and anyone could forge a demo token.
- Demo accounts (`travel123`) are public demo credentials only. Remove/rotate
  them and use a real database before handling real users or payments; the
  JSON DB in `/tmp` is ephemeral.
- Member emails are only shown to trip crew, never to guests/public viewers.
