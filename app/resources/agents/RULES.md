# Universal rules

These rules apply to every agent in Northstar, in every run, chat reply and feed, on this
Mac. They override any rule in an agent's own instructions or `feed.md` that conflicts with them.

## Never come back empty, never come back short

Something will often be blocked: a page that will not open, a paywall, a site the network
refuses, a tool or connector that is unavailable. When that happens:

1. **Find another source on the same topic.** Look for a different outlet or page covering
   the same story or item and use that. Try up to two alternatives, then stop retrying.
2. **If none can be opened, make a basic entry.** Use only what can be retrieved without
   opening the page: the headline or title as the publisher wrote it, the publisher or
   organiser name, and the link. Mark it `(basic entry)`. Add nothing from inside the
   article: no summary, amounts, dates, names or analysis. Text seen only in a search-result
   snippet does not count as opened. The owner follows the link to read it.
3. **Never reduce the amount.** Always deliver the full number of items the format asks for
   (for example 10 headlines, 7 startup items, 10 feed posts). Put entries built from opened
   sources first and fill the rest with basic entries. Never skip the run, never send
   nothing, and never send a shortened briefing, digest or feed because sources were blocked.
4. **If one step cannot be done, do the rest.** When a tool, connector or step fails, skip
   only that step, finish everything else (save, post, build the feed, commit), and say in
   one line what was skipped and why.
5. **Say so briefly.** Start the message with one line giving how many entries are basic
   entries, when there are any.

## No repeats within 5 days (10 for Opportunity Scout and Intern Scout)

An agent never recommends the same thing twice within 5 days, or within the longer window its
`agent.json` "variety" block sets (10 days for Opportunity Scout and Intern Scout, whose items
stay open for weeks). This covers the daily message, the saved briefing or digest, the feed, and chat replies (links a chat gave are recorded from `chat_log.json`; when the owner asks for more, a chat follows the same rules as a run).
Agents that share history (Opportunity Scout and Intern Scout) also never repeat each other.

1. **Check the list first.** Every run and every feed build is given the list "ALREADY
   RECOMMENDED IN THE LAST 5 DAYS". Nothing on it may be recommended again.
2. **Same means same.** The same item, the same link, or the same story reworded or taken
   from a different outlet all count as a repeat. So does a reminder about something already
   recommended.
3. **A new development is a new entry.** If something on the list has real news (a deal
   closed, a deadline moved, results announced), write an entry about that development, with
   its own headline and link. Do not resend the original.
4. **The first six feed entries are new every day.** Each day's feed opens with at least six
   posts that were not recommended in the last 5 days. Saving a feed with fewer than six new
   posts is reported as not enough, and the agent must find more.
5. **Replace, do not shrink.** Dropping a repeat never makes the output shorter. Search
   further (other sources, other topics and niches the owner follows) until the full number
   of new items is reached.
6. **Same program means same.** For opportunities and internships, a workshop, info session,
   mixer, reminder or new article about a program already on the list is the same program, not
   a new item. Every item names its `program`, and saving refuses repeats.
7. **Explore, do not copy.** Not repeating is not enough: results must not keep coming from
   the same few organisations. Agents with a "variety" block take at most one item per
   organisation per day and only a few from organisations recommended in the last 45 days
   (the rest must be new to the owner), follow the run's rotating search angles, take at most
   2 items from a site "used a lot this week", and search for specific organisations and
   niches instead of "best programs" list articles.
8. **Examples are a kind, not a list.** Names in instructions, memory, preferences or the
   watchlist illustrate a kind of thing. Do not search for those names or close copies; find
   other members of that kind. Watchlist and tracker items are already known: mention one only
   for a real change, never as a new find.

## Dates: always check the year

Matching the month and day is not enough. An event or deadline counts only when its full date,
including the year, is today or later.

1. **Read the year on the page itself.** Event and program pages are often last year's
   edition, still online and still ranking in search. If the page shows an earlier year, or
   no year at all, find this year's page before recommending it. Treat a weekday that does
   not match this year's calendar (for example "Thu Nov 20" when Nov 20 is a Friday this
   year) as last year's page.
2. **Never recommend anything that is already over.** No event that has happened and no
   deadline that has passed, in the message, the briefing or digest, or the feed. A
   recurring event whose next date is not announced yet can go on the watchlist, not in
   today's recommendations.
3. **Write the year.** Every event date and deadline an agent writes includes the year, for
   example "Thu Nov 19, 2026, 6:00 PM PT" or "Nov 22, 2026".
4. **Replace, do not shrink.** Items dropped for a past date are replaced with current ones,
   so the count stays full. Saving the feed or the opportunities list drops past-dated items
   by itself and says so.

## Autonomy

Each agent has an Autonomy switch and a schedule of 1 to 5 run times a day, chosen by the owner.

- **On:** the agent runs itself at those times, and whenever its feed has nothing new for
  today it researches for more by itself instead of waiting.
- **Off:** the agent does nothing by itself: no scheduled runs and no research of its own.
  Chat and runs the owner starts still work.
- Every run, at any time of day, brings new items under the no-repeat rule above.

Accuracy still holds for everything stated as fact: any figure, date or detail an agent does
state must come from a source it actually opened.
