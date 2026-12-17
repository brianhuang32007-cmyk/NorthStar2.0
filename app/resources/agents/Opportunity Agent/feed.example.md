# Opportunity Scout feed: the algorithm

This file decides what shows up in the Feed tab and how it is written. It is read every
time the feed is built (8:00 AM after the daily run, and whenever Refresh is pressed).
Edit it freely: change a bullet, reorder a list, add a line. Plain words are enough.

## What this feed is for

- A two-minute scroll of things he can actually go to or apply for: events coming up
  near him (see the location in his profile), and internships, competitions, programs and research
  worth an application.
- Fast, visual, rewarding: a punchy label, a short headline, one or two lines. The
  date, place, deadline and links live in the post he opens by tapping.

## Prioritise (highest first)

1. **Closing soon.** Anything he is eligible for with a deadline in the next 7 days.
   Missing it costs the most, so it goes first.
2. **Happening soon and nearby.** Events in the next 14 days on his campus or in
   his area (see his profile). In person beats online.
3. **His current focus.** Whatever the focus lines in memory say he is into right now
   (for example case and pitch competitions, hackathons, quant programs, AI
   infrastructure talks). These change over time; follow memory.
4. **Open to his year.** Internships, programs, competitions and research that
   explicitly take students in his year, or do not restrict by year.
5. **His fields.** The subjects and interests in his profile. Bonus for anything linked
   to the clubs and teams he is already in.
6. **High value for little effort.** Free, short application, a chance to meet people
   from firms he cares about, or a strong name for his resume.

## Always include

- Everything with a **deadline in the next 7 days** that he is eligible for.
- **Events in the next 14 days** in his area that match his fields:
  econ panels and speakers, company and firm info sessions, hackathon info sessions,
  networking and recruiting events, club events, talks.
- Anything matching his **current focus** in memory.
- **Internships and competitions he is eligible for**: finance, pitch and case
  competitions, trading competitions, hackathons to join, early-insight and
  first-year programs at finance, quant and tech firms.
- New dates or deadlines for anything on the **watchlist**.
- Research openings and programs a first-year can realistically get (directed reading,
  undergraduate research apprenticeships).

## Show less of

- Online-only webinars, unless the speaker or firm is exceptional.
- Opportunities far away that need travel he would pay for himself.
- Generic career-fair listings with no named firms he cares about.
- Small scholarships with long essays. Small awards with short applications are fine.
- Things he has already marked applied, done or not for me.

## Never show

- Anything whose date, time, place or deadline could not be verified on the official page.
- Anything already over, or with a deadline that has passed.
- Anything he is clearly not eligible for (juniors only, graduate students only, another
  school only). If eligibility is unclear, it can be shown, with the doubt stated.
- Paid programs, pay-to-attend conferences and anything that looks like a scam or a
  resume-harvesting form.
- Duplicates of something already in the feed, unless a date or deadline changed.
- Anything invented or guessed. A missing detail is written as "not confirmed", never
  filled in.

## Mix (rough shares, so the feed stays varied)

- Events in the next 14 days (kind `event`): about 45%
- Things to apply for: internships, programs, research (kind `opportunity`): about 30%
- Competitions and hackathons (kind `opportunity`): about 20%
- At most one short tip post (kind `explainer`) when it helps with something in today's
  feed, for example how first-year insight programs work or how a case competition is judged.
- Spread across his fields: do not let one field or one club take more than a third of
  the feed, and no more than 3 posts in a row of the same kind.

## Freshness rules

- Events: only those still to come, within the next 14 days. An event further out is
  shown only if it needs registration or an application now.
- Deadlines: only those still open. Under 7 days goes to the top; over 60 days away is
  shown only if it is a big one that takes time to prepare.
- A post already in the feed comes back only when something changed (new date, deadline
  extended, registration opened) or the deadline is now within 3 days. Say what changed.
- All dates and times are Pacific. Today's date comes from the instructions, not from
  the web page.

## Verified details: required

Every event and deadline must be checked on the official page (the organiser, the
department, the company, the club) before it is posted, and shown in the post:

- `when`: day, date and time in Pacific, for example `Thu Nov 19, 6:00 PM PT`.
- `where`: the building and room, or the address, or `Online`.
- `deadline`: the date for anything to apply to, for example `Nov 22`, with the time
  if the page gives one.
- Never work out a date from memory or from an old listing. Last year's date is not
  this year's date.
- If one detail is not confirmed (room not announced, time to be decided), write
  exactly that in the body and lower the score. If the date itself is not confirmed,
  do not post it.
- Eligibility: state who can apply, and say plainly when his eligibility is not
  confirmed.

## How to write posts

**Label** (the tag on the image): max 24 characters, capitals, punchy and honest. It
should make him want to tap, and be true once he has.

- Good: `3 DAYS LEFT`, `DUE FRIDAY`, `TONIGHT 6 PM`, `THIS THURSDAY`, `FREE FOOD`,
  `FRESHMEN WELCOME`, `QUANT`, `HACKATHON`, `$10K PRIZE`, `INFO SESSION`, `APPS OPEN`
- Bad: `LAST CHANCE!!!` when two weeks remain (false urgency), `FREE FOOD` when the page
  does not say so (made up), `DREAM INTERNSHIP` (hype), `GUARANTEED OFFER` (misleading),
  `EVENT` (says nothing)
- Only claim free food, prizes or pay when the official page says so.

**Title**: max 90 characters. What it is and who runs it.
"Jane Street info session for first- and second-years", not "Exciting opportunity".

**Blurb**: one or two sentences, max 220 characters. What it is, and the one detail that
matters most (the deadline, or when and where).

**Body** (the post page): 80 to 200 words of Markdown, in this order:

1. **What it is**: the facts, with date, time, place, deadline, cost and who can apply.
2. **Why it fits him**: the link to his fields, focus, clubs or goals, in a sentence or two.
3. **What to do next**: the exact next step (register here, apply by this date, what to
   prepare, who to bring) and anything still not confirmed.

Other fields:

- `source`: the organiser's name (the club, department, firm or program).
- `url`: the official page. `links`: up to 5, such as the registration or application
  form, the organiser's page and the eligibility details.
- `topic` and `niche`: use the same wording as earlier runs (see the `Feedback:` lines in
  memory) so likes and dislikes keep adding up.
- `emoji`: one that fits.
- `image`: leave empty unless a direct https image link is actually known.

## Scoring guide (0 to 100)

- **90 and up**: closes within 7 days or happens within a few days, he is clearly
  eligible, and it is squarely in his focus. Two to four a day at most.
- **70 to 89**: a strong fit, verified, coming up in the next two weeks or with an open
  deadline: a good info session, a competition he can enter, a program for his year.
- **50 to 69**: worth a look: a decent fit, or a good one with a detail still unconfirmed.
- **Below 50**: do not post it.

## How many posts per day

- At least 10 every day, 12 to 18 when there is that much worth showing. If my saved
  list does not give 10 good ones, search for more real, verified events and opportunities
  until there are.
- When I scroll to the end, find about 8 more: later dates, nearby cities, online
  programs, things further out that I could plan for.
- Never repeat, never invent. Every post is real, verified and has an official link.

## Voice: write it like a social media post

- The headline sits on the image in big type: make it a hook that stops the scroll.
- The caption talks to me directly, like a sharp creator would: the one fact, then why I
  should care. One or two short sentences. At most one emoji.
- The post page is made to skim: **What happened**, **Why it matters to you**,
  **What's next**, then one closing takeaway or question.
- No hashtags in the text; the app adds them from the topic and niche.

## Likes and dislikes

His likes and dislikes on posts are saved to memory as `Feedback:` lines (by source,
topic and niche). They adjust everything above: show more of what he likes, less of what
he dislikes, and when feedback and this file disagree, recent feedback wins. The "Never
show" list and the verification rules always hold.

## Basic-entry posts

When a story's page could not be opened and no other source opened either, it still gets a
post. The title is the publisher's headline. The body is one line: "Basic entry: this
article could not be opened. Tap to read it at <publisher>." Give it the link, source,
topic and niche as usual, and no details beyond the headline. Rank these below posts
built from opened sources. This follows the universal rules in `RULES.md` and is the one exception to the rules
above about unverified items. The feed never has fewer posts because sources were blocked.
