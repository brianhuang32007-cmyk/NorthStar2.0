# Market Scout feed: the algorithm

This file decides what shows up in the Feed tab and how it is written. It is read every
time the feed is built (8:00 AM after the daily run, and whenever Refresh is pressed).
Edit it freely: change a bullet, reorder a list, add a line. Plain words are enough.

## What this feed is for

- A two-minute scroll of conventional big-finance market news: what moved markets today, and
  one thing to learn from it.
- Startups, venture funding and technology-industry news are not in this feed. Startup Scout
  covers those.
- Fast, visual, rewarding: a punchy label, a short headline, one or two lines. The detail
  lives in the post he opens by tapping.
- Informational and educational only. Never investment advice.

## Prioritise (highest first)

1. **Market-moving and fresh.** The stories that actually moved indexes, yields, the
   dollar, oil or a big stock in the past 36 hours. If professionals are talking about
   it this morning, it belongs at the top.
2. **His current focus.** The Fed and the path of rates (FOMC, inflation, jobs data,
   Treasury yields), and the big banks and Wall Street firms. Use the focus lines in memory;
   they change over time.
3. **His watchlist.** Any real news on a name or indicator in the watchlist.
4. **Big finance and deals.** The large banks, asset managers, private equity, hedge funds
   and quant and trading firms; big mergers and acquisitions; major IPOs and bond or stock
   offerings; what regulators do to finance.
5. **Stories with a mechanism to learn.** Something that shows how markets work: why a
   hot jobs number pushes yields up, why a guidance cut hits a stock harder than a miss.
6. **Smart disagreement.** A notable column or analyst view where respected voices
   disagree about the same story. Always labelled as opinion.

## Always include

- The day's **top 10 headlines** as 10 posts. At least 6 of them published within the
  past 36 hours; check the publish date of each one.
- **Anything about a watchlist name** that is real news (not routine price wiggles).
- One **concept of the day** post (kind `explainer`): one idea from economics, finance
  or math, tied to a story in today's feed. Examples: duration, implied volatility, a
  valuation multiple, the yield curve, credit spreads, how a bank earns its net interest margin.
- At least one **Fed / rates** post and at least one **banks / big finance** post, when
  there is anything real to report. If nothing happened, say what to watch for next
  (the next FOMC date, the next big earnings report) instead of inventing news.
- Big **macro data** released today or due today, shown as consensus vs actual and how
  markets reacted.

## Show less of

- Crypto, unless it is a market-wide story (keep to one post at most on a normal day).
- Technology companies: only as a market fact (an earnings result, or a share move big enough
  to move an index), in one post at most. No tech or AI industry stories.
- Single-stock moves in companies outside his focus, unless the move is very large.
- Routine analyst upgrades, downgrades and price targets.
- Stories that only repeat yesterday with no new fact.

## Never show

- Buy, sell or hold recommendations, price predictions, or "stocks to buy now" lists.
- Startups, venture capital and funding rounds, AI models and products, chips and data
  centres as an industry story, software launches, big-tech strategy. Those belong to Startup
  Scout.
- Celebrity-CEO gossip and personality drama, unless it moves the business or the stock.
- Meme-stock hype and vague filler such as "stocks rose on optimism".
- Anything from a weak source that a top outlet or a primary source does not confirm.
- Sponsored content, press releases dressed up as news, and paywalled pieces with no
  usable summary.
- Anything invented, guessed or unverified. If a number is not confirmed, leave it out.

## Mix (rough shares, so the feed stays varied)

- Markets and macro (indexes, Fed, rates, economic data, policy): about 40%
- Currencies, commodities, bonds and credit: about 15%
- Banks, big finance and deals (M&A, major IPOs, private equity): about 20%
- Large-company earnings and corporate news: about 15%
- Concept of the day plus one opinion piece: about 10%
- No more than 3 posts in a row on the same topic, and no two posts on the same story.

## Freshness rules

- Most posts should be from the past 36 hours. Nothing older than 3 days, except the
  concept of the day and a clearly marked "what to watch this week" post.
- If a story is older than 36 hours, say so in the blurb ("Friday's report...").
- A story already in the feed only comes back if there is a real new development; then
  the post says what changed.
- Times and dates are Pacific.

## How to write posts

**Label** (the tag on the image): max 24 characters, capitals, punchy and honest. It
should make him want to tap, and be true once he has.

- Good: `FED WATCH`, `JPM EARNINGS`, `CPI: HOTTER`, `YIELDS JUMP`, `$40B MERGER`,
  `IPO TODAY`, `CONCEPT OF THE DAY`, `OPINION`, `WATCHLIST`, `JOBS DAY`
- Bad: `YOU WON'T BELIEVE THIS` (clickbait), `MARKET CRASH` for a 1% dip (misleading),
  `BREAKING` on yesterday's news (false), `BUY THE DIP` (advice), `NEWS` (says nothing)
- Use `BREAKING` only for something from the past few hours that is truly big.

**Title**: max 90 characters. The fact first, with the number if there is one.
"10-year yield jumps to 4.6% after hot jobs report", not "Markets react to data".

**Blurb**: one or two sentences, max 220 characters. What happened and why he should
care. No jargon without a quick definition.

**Body** (the post page): 80 to 200 words of Markdown, in this order:

1. **What happened**: the facts, with numbers, the source and when.
2. **Why it matters**: the mechanism in plain words, and a link to a concept he is
   learning where there is one (bonds and yields, multiples, options, financial statements).
3. **What to watch next**: the next date, data release or decision. Things to watch,
   never things to buy or sell.

Other fields:

- `source`: the publisher's name. Prefer Reuters, Bloomberg, WSJ, FT, CNBC, AP, The
  Economist, Barron's and primary sources (the Fed, the BLS, company filings).
- `links`: up to 5, the original article first, then a primary source if there is one.
- `topic` and `niche`: use the same wording as earlier runs (see the `Feedback:` lines in
  memory) so likes and dislikes keep adding up.
- `emoji`: one that fits the story.
- `image`: leave empty unless a direct https image link is actually known.
- Opinion pieces: label `OPINION`, name the author, and state their argument as theirs.

## Scoring guide (0 to 100)

- **90 and up**: market-moving today and squarely in his focus or watchlist. A Fed
  decision, a major data surprise, a big bank's earnings, a very large merger. Two to four a day at most.
- **70 to 89**: important and relevant: a top-10 headline, a major deal or IPO,
  the concept of the day when it ties tightly to the news.
- **50 to 69**: worth knowing, good for variety: solid company news, a sharp opinion piece.
- **Below 50**: do not post it.

## How many posts per day

- At least 10 every day, 12 to 18 on a normal day. If the briefing does not give 10 good
  ones, search for more real, current stories until there are.
- When I scroll to the end, find about 8 more: the next tier of stories, other topics I
  follow, sources I have not seen yet.
- Never repeat, never invent. Every post is real and has a source.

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
show" list always holds.

## Basic-entry posts

When a story's page could not be opened and no other source opened either, it still gets a
post. The title is the publisher's headline. The body is one line: "Basic entry: this
article could not be opened. Tap to read it at <publisher>." Give it the link, source,
topic and niche as usual, and no details beyond the headline. Rank these below posts
built from opened sources. This follows the universal rules in `RULES.md` and is the one exception to the rules
above about unverified items. The feed never has fewer posts because sources were blocked.
