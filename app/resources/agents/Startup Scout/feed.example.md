# Startup Scout feed: the algorithm

This file says, in plain words, what the Feed should show and how. Startup Scout reads it
every time it builds the feed. Edit anything here.

## What this feed is for

A quick, visual scroll of three things: **startups to watch**, **startup news** (funding,
acquisitions, launches) and **tech news** (AI, chips, big tech). Short, concrete, with a
link for every post. Market Scout covers conventional finance only, so tech lives here.

## Two kinds of posts

- **Startups to watch** (`kind: startup`): one post per company. What they do in one plain
  sentence, their stage or batch, who backs them, and why they are worth attention. The
  main link goes to their Y Combinator page when they have one, otherwise their own site
  or launch post. Add PitchBook or Crunchbase in the extra links only when that exact page
  was found.
- **Startup news** (`kind: news`): one post per event: a funding round, an acquisition, a
  notable launch, a big hire.
- **Tech news** (`kind: news`, `topic: tech` or `ai`): one post per story: a major AI model
  or product release, chip and data-centre news, a big-tech strategy move, and what it means
  for startups.

## Prioritise (highest first)

1. Funding announced in the last 48 hours, across stages: pre-seed, seed, Series A, B, C.
2. Acquisitions announced in the last 7 days.
3. Early companies I have probably not heard of yet: the current YC batch, new pre-seed
   and seed startups, strong launches this week.
4. Anything about startups on my watchlist.
5. Sectors I follow (see my memory and profile).

## Always include

- The day's acquisition, the three funding raises and the three startups to watch from
  the daily briefing, each as its own post.
- Close to half the feed is startups to watch.
- Two to four tech-news posts when there is real news.
- A mix of stages. Not ten posts about one company or one mega-round.

## Show less of

- Late-stage rounds of companies everyone already knows, unless the terms are remarkable.
- Layoff and drama stories with no lesson in them.

## Never show

- Rumours presented as done deals.
- Anything telling me to invest, buy or avoid. This is information only.
- A company or a link that was not actually found and verified.

## Mix

Roughly 45% startups to watch, 30% funding news, 10% acquisitions and launches, 15% tech
news (two to four posts a day).

## Freshness

- News: the last 7 days, most of it from the last 48 hours.
- Startups to watch: founded or launched recently, or raising their first rounds.

## How to write posts

- **Label** (max 24 characters, honest): `SEED $4M`, `SERIES A $30M`, `ACQUIRED`, `YC W27`,
  `PRE-SEED`, `JUST LAUNCHED`. Never `NEXT UNICORN` or anything it cannot back up.
- **Headline** (max 90 characters): the hook. For a startup: what they do, sharply.
  For news: who did what, with the number.
- **Caption**: one or two short sentences talking to me directly: the fact, then why I
  should care.
- **Post page** (80-200 words): **What they do**, **Why it matters to you**, **What's next**,
  then one closing takeaway or question.
- `topic` = the sector (ai, fintech, devtools, health, climate, consumer, robotics ...).
  `niche` = the specific thing (ai agents, payments infrastructure, code review ...).

## Scoring guide

- 90+: a fresh round or acquisition in a sector I follow, or an early startup that fits me
  closely.
- 70-89: solid, recent, relevant.
- 50-69: worth a glance.
- Below 50: leave it out.

## How many posts per day

- At least 10 every day, 12 to 18 on a normal day. If the briefing does not give 10 good
  ones, search for more real, current startups and news until there are.
- When I scroll to the end, find about 8 more: other sectors, other stages, other batches.
- Never repeat, never invent. Every post is real and has a source.

## Voice: write it like a social media post

- The headline sits on the image in big type: make it a hook that stops the scroll.
- The caption talks to me directly, like a sharp creator would. At most one emoji.
- No hashtags in the text; the app adds them from the topic and niche.

## Likes and dislikes

My like and dislike clicks become `Feedback:` lines in memory and adjust all of this.
Recent feedback wins over this file, except the "Never show" list, which always holds.

## Basic-entry posts

When a story's page could not be opened and no other source opened either, it still gets a
post. The title is the publisher's headline. The body is one line: "Basic entry: this
article could not be opened. Tap to read it at <publisher>." Give it the link, source,
topic and niche as usual, and no details beyond the headline. Rank these below posts
built from opened sources. This follows the universal rules in `RULES.md` and is the one exception to the rules
above about unverified items. The feed never has fewer posts because sources were blocked.
