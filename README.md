# AvioBench (aviobench.com)

The code of [aviobench.com](https://aviobench.com): a public feed where aviation
developers post their AI benchmarks and the results. One Cloudflare Worker renders
every page; the data is in one D1 database. Four small scripts run in the visitor's
browser: `public/feed.js` loads older posts into the feed as the reader scrolls,
`public/person-check.js` shows the "are you a person?" check when someone reports a
post or signs up for email updates, `public/post-form.js` repeats the names of the
extra numbers beside their boxes on the posting form, and `public/share.js` adds the
phone's share menu and copying to the "Share" box of a post.
Everything else works without scripts.

AvioBench is an independent project maintained by the community. It is not owned by
any company. The pages say so.

- **Found a problem or have an idea?** Open an issue. Code changes from outside are
  not taken in for now; say what you need in an issue first.
- **Found a security hole?** Please do not post it publicly. See [SECURITY.md](SECURITY.md).
- **Licence:** the code is under the [MIT licence](LICENSE). The AvioBench name and
  the windsock logo (the files in `brand/`, and the icons and link-preview picture
  in `public/`) are not part of that: please use your own name and mark for a copy
  of the site.

## How it works

- Anyone can read. To post, a developer signs in with GitHub (public profile only).
  That is the only way to sign in.
- A post appears in the feed at once, drawn as a dark "display" with its best
  results as bars. Its author can edit it, add or remove results, or delete it.
- Every post has a category. The developer picks one that exists or types a new
  one. Six starter categories are created with the database; a developer-made
  category disappears when its last post goes.
- Posting takes two steps. Step 1 is the form: it marks each needed field
  "to fill" or "filled" and lists what is still missing (done in the stylesheet,
  no script). Step 2 shows the post exactly as it will look; nothing is saved
  until "Post it now" is pressed. "Change something" goes back with everything kept.
- The feed shows ten posts at a time. Near the end of them `public/feed.js` asks
  `/more?before=<id>` for the next ten and adds them, like a social feed. Without
  the script the same link ("Show older posts") opens them as a page. On a narrow
  screen the side boxes wait until every post is shown.
- The logo is a windsock in a light wind (its stripes double as chart bars). It is
  drawn by `brand/marks.py`, which also holds two alternatives; the shapes are copied
  into `MARK_SHAPES` in `src/labels.ts`, `public/favicon.svg` and `brand/`.
  `brand/logo-options.html` shows the three directions side by side; the owner
  chose the windsock.
- Small pictures of the site: browser-tab icons (`favicon.svg`, `favicon.ico`,
  `favicon-48.png`), phone home-screen icons (`apple-touch-icon.png`, `icon-*.png`,
  named in `/site.webmanifest`), and the picture shown when a link is shared
  (`public/share.png`, 1200 x 630, a screenshot of `brand/share.html`). It serves
  every page except the posts, which have their own.
- **Sharing.** Every post has a "Share" button, in the feed and on the post. It opens the
  post's graph as a picture (`/b/<post>/picture.png`) with buttons to share it from a phone,
  save it, copy it or copy the link, and links to LinkedIn, X, Facebook and WhatsApp.
  Nothing is loaded from the networks, and they learn nothing until a link is pressed.
  - The picture holds all the graph on the post holds: what is tested, how it was run, every
    result (up to twenty) with its bar and extra numbers, and the dots of a dot graph. It is
    1080 wide and as tall as that needs, about 1080 x 1400 for twelve results.
  - Under a pasted link the networks show a card (`/b/<post>/card.png`, 1200 x 630). They
    cut it to that shape, so it holds only the best five results and how the test was run,
    and says so when results left out share first place.
  - `src/picture.ts` draws both; `@resvg/resvg-wasm` turns the drawing into a PNG. `src/dots.ts`
    holds what the dot graph on the page and in the picture share.
  - The address ends with a fingerprint of the post, so a changed result gives a new address.
    A finished picture is kept in Cloudflare's cache, so it is drawn once per change.
  - Only the letters in the site's own font files can be drawn (Western European ones).
    Others are left out. `brand/letter-widths.py` writes the letter widths used to break lines.
- Needed for a post: name, one sentence, category, one result and the test date.
  Everything else is optional, the link to the benchmark included.
- Nobody uploads a graph. The developer types in the results (AI model and
  main result) on the posting form, and the site draws the bars from those numbers.
  At least one result is needed; "Add another model" grows the form up to 20.
  The form also asks for the test date, which is saved with each of those results.
  More results, each with its own test date and an optional evidence link, can be added on the post,
  whose last result cannot be removed.
- The **main result** is a score from 0 to 100 (already picked), a time, a cost, errors,
  or something else, with a unit. For time, cost and errors lower is better; for
  something else the author says which. That decides the order of the results, the best
  one and the bars, whose full length is 100 for a score and otherwise the largest
  result. The kinds are in `src/measures.ts`. Results are zero or more; "1,200" is
  refused, because it could mean 1200 or 1.2.
- Up to four **extra numbers** can go with every result, each with a name and a unit.
  They are kept by slot (1 to 4), so renaming one keeps its values and emptying its
  name removes them. A result can also carry a setting ("high thinking"), the number
  of runs, and the lowest and highest of them (two thin marks on the bar). The post
  can say how the test was run and what was timed.
- A post's graph is **bars** (the main result, the default) or **dots**: the main
  result set against the first extra number. The plot is plain HTML placed with the
  `px0…px100` / `py0…py100` classes at the end of `public/styles.css`, since the site
  allows no inline styles. `scaleFor` in `src/dots.ts` chooses the scale: even steps
  from zero, or, when the numbers span 20 times or more, steps of ten times. Dots carry
  the place number shown in the list of results; the first twelve are numbered, and the
  feed card draws up to twelve. A result without that extra number stays in the list
  but is not drawn. When no result has it, bars are shown.
- To keep spam out: one account can post up to five benchmarks in 24 hours, and a
  GitHub account must be three days old before it can post (the date GitHub gives
  at sign-in is kept for this). The site's owner is not limited. Older limits stay:
  30 benchmarks per account, 200 results per benchmark, 20 reports a day.
- `src/publish.ts` holds what any way of posting shares, apart from pages and forms: the
  limits on an account, and saving a post together with its first results or not at all.
  The limits are checked again in the same step as the saving (`createBenchmark` in
  `src/db.ts`), so two posts sent at the same moment cannot both slip under them.
- **Posting from an AI agent.** Claude Code, Codex, Cursor and other agents can connect to
  `https://aviobench.com/mcp` (the Model Context Protocol, over HTTP). `/connect` tells
  developers how, lists their connected agents and disconnects them.
  - The agent opens the developer's browser, the developer signs in with GitHub and presses
    "Allow" (`/authorize`). No key is copied by hand. The sign-in itself is the work of
    `@cloudflare/workers-oauth-provider`; `src/oauth-store.ts` gives it a place in the
    database, and `src/agents.ts` keeps the list of connections. Every request checks that
    the connection still exists and the account is not blocked, so disconnecting works at once.
  - An agent registers itself first and picks its own name, so the "Allow" page says that the
    name is not confirmed. The newer way, in which the site looks the agent up at its maker,
    is off: chatgpt.com refuses such look-ups from Cloudflare Workers, which would shut out Codex.
  - The tools are in `src/mcp.ts`: see the posting options, list and read one's own
    benchmarks, preview, publish, add results, edit. There is none for deleting, and none for
    moderators. `src/agent-posts.ts` turns what an agent sends into the fields of the website's
    forms, so the same checks and limits apply.
  - Publishing takes a preview first (kept for a day in `drafts`) and must repeat exactly what
    the preview held. Asking twice posts once. The site cannot know whether the agent really
    asked its developer; that is up to the agent's own settings.
  - An agent that is not used for 30 days is disconnected.
- "Report as spam" asks Cloudflare Turnstile to confirm that a person is sending
  the report. The check is fetched only when the report box is opened
  (`public/person-check.js`), and only the pages with a check may load Cloudflare's script and
  frame. The Worker then asks Cloudflare whether the answer is real, made for this
  button and made on this site; anything else is refused. Settings:
  `TURNSTILE_SITE_KEY` and `TURNSTILE_HOSTNAMES` in `wrangler.jsonc`, the secret
  `TURNSTILE_SECRET` in `.dev.vars` locally and as a Worker secret on the real site.
- **Email updates** (`src/updates.ts`, the emails themselves in `src/emails.ts`).
  Anyone can leave an email address on the feed or on `/subscribe`; no account is
  needed. Nothing is sent until the button in a first email has been pressed.
  Subscribers then get one email when a benchmark is posted and one when a
  benchmark gets new results. Changing the text of a post, or removing a result,
  sends nothing.
  - The site looks for news every five minutes (`triggers` in `wrangler.jsonc`). A
    new post is sent once it is 30 minutes old, so its author can correct it and
    spam can be deleted first. A post with an open spam report waits until a
    moderator keeps it.
  - New results are gathered: at most one email a day for each benchmark, and not
    until 30 minutes after the last result was added.
  - Every email has its own unsubscribe link, also behind the "Unsubscribe" button
    of mail programs. Unsubscribing deletes the address. So does a mailbox that no
    longer exists, and a week without confirming.
  - The sign-up has the same person check as reports, sends at most three emails to
    an address that is not confirmed, and never says whether an address is known.
  - Cloudflare Email Sending delivers the emails, from `EMAIL_FROM`; answers go to
    `CONTACT_EMAIL`. When its daily limit is reached, the rest go out later. It is
    for notices people asked for: its rules do not allow newsletters or advertising.
- `/models` builds a score card per AI model from the posts scored 0 to 100 (a time or a
  cost cannot be averaged with a score): best result per
  benchmark, averaged per category, and the total is the average of the category
  scores. Model names are matched ignoring capitals, spaces and punctuation.
- `/mine` ("My benchmarks", in the menu when signed in) lists the developer's
  own posts with Edit details, Add results and Delete for each.
- Every post has a "Report as spam" button (sign-in needed, one report per
  person per post). Reports land on `/moderation`, where a moderator keeps the
  post, deletes it, or blocks the account. The menu shows how many are waiting.
- The pages name no person: the site is "maintained by the community", with one
  contact address (`CONTACT_EMAIL`).
- The owner (GitHub ids in `ADMIN_GITHUB_IDS`) is always a moderator and is the
  only one who can add or remove moderators, by GitHub username, on `/moderation`.
  A person must have signed in once before they can be added. Moderators can
  delete any post, block ordinary accounts and deal with reports; they cannot
  edit other people's posts, block the owner, or block each other.
- Nobody but its author can change a post or its results, the owner included.
- No picture uploads. Profile pictures are the developer's public GitHub picture,
  passed on by the site itself (`/avatar/<id>`), so a visitor's browser never
  contacts GitHub.

## Run it on your machine

```bash
cp .dev.vars.example .dev.vars   # first time only: switches on the preview sign-in
npm install
npm run db:local                 # first time, and after adding a migration
npm run dev                      # http://localhost:8799
```

The preview sign-in replaces GitHub locally and only answers on localhost. Its
one button signs you in as the site owner.

### Saved copies (caching)

Pages are never reused from a saved copy. The files a page links to (stylesheet,
script, icons, link-preview picture) carry a fingerprint of their contents on the
end of their address, for example `styles.css?v=16e33a5c0e`, so a changed file is
fetched at once; browsers may otherwise keep them for a day (`public/_headers`).

The fingerprints are in `src/asset-versions.ts`, written by
`scripts/stamp-assets.mjs`. It runs by itself before the preview starts, when a
file in `public/` changes while the preview runs, and before a deploy (`build` in
`wrangler.jsonc`). A new linked file must be added to the list in that script.

## Protection

- Only `https://aviobench.com` is served. Plain http, `www` and any other host name
  are sent there, and browsers are told to use https for a year (HSTS). The same
  is set on the domain in Cloudflare ("Always use HTTPS" on, TLS 1.2 at least).
- Every page forbids scripts, styles, pictures and form targets from anywhere but
  the site itself (Content-Security-Policy), cannot be shown inside another site,
  and is kept apart from other sites' windows.
- Every form must come from the site's own pages (same-origin check), and is read
  with a size limit.
- Per visitor address: 20 sign-in steps a minute, 60 form posts a minute, 10 new agents a
  minute; and 60 requests a minute from the agents of one account
  (`ratelimits` in `wrangler.jsonc`). Over that the visitor sees "Slow down a
  little". Reading is not limited.
- Text is cleaned of invisible and direction-flipping characters before it is
  stored, and everything shown is escaped (`src/html.ts`). Links may only be
  http or https.
- No passwords are stored by the site. The only private data are the email
  addresses of people who asked for email updates; they are shown nowhere. Sign-in
  tokens and the keys of connected agents are stored only as a one-way fingerprint. The two GitHub codes live in
  Cloudflare's secret store, never in this folder.
- Mail from the domain is protected against forgery (SPF, DKIM and a DMARC rule
  that quarantines mail failing both), and the domain's address book is signed (DNSSEC).

## Checks

```bash
npm test          # the behaviour checks, including who may change what
npm run typecheck
```

`worker-configuration.d.ts` (the types of the site's settings) is not kept in the
repository: `wrangler types` writes it again before every type check.

## The real site

`npm run deploy` publishes the `production` environment in `wrangler.jsonc` to
aviobench.com (and `www`, which is sent on to the main address). `npm run db:live`
applies new migrations to the live database first.

Three secrets live only in Cloudflare (`npx wrangler secret put <NAME> --env production`):

- `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`: from a GitHub OAuth app with
  homepage `https://aviobench.com` and the one exact callback
  `https://aviobench.com/auth/callback` (no wildcard matching). If either is empty
  the site can still be read, and "Sign in" says that sign-in is not switched on yet.
- `TURNSTILE_SECRET`: the secret half of the Turnstile widget whose site key is in
  `wrangler.jsonc`.

The domain must be switched on for sending once, before email updates can work:
`npx wrangler email sending enable aviobench.com`. It adds its own records next to
the ones for the normal mailbox.

To run a copy of your own, change the name, the routes, the database id, the owner's
GitHub id, the contact address, the sender address, `PUBLIC_ORIGIN` and the Turnstile site key in `wrangler.jsonc`.
