## 21 December 2026: proposal, stages of 750 and 1,000 visitors (for review, not run)

Not a result. Nothing above 500 visitors has been run, and no figure in this section is a measurement of capacity.
(Written before the 16:00 UTC run above; the proposal text below is unchanged.)
The change is in `scripts/load/`, `.github/workflows/capacity.yml` and this file, and takes effect only when the pull
request that adds it is merged after review. Revised 21 Dec after the orchestrator's review.

- **Same test, same thresholds, same stop rules.** `read-mix.js` is unchanged (SHA-256 7cc2ed4d…0e09). A stage meets
  the target when page p95 is under 800 ms, API p95 under 1,500 ms, 5xx under 0.5% and no PM2 process restarted, over
  a fully measured 90-second hold. A stage stops at once (k6 aborts) when page p95 passes 2 s or 5xx passes 0.5%, and
  the runner stops on any 429, any HTTP error, a health or release change or the 180-second stage deadline. The run
  ends at the first stage that fails; a stage starts only if the stage before it passed. The first five stages stay
  directly comparable with every earlier run.
- **500 stays the default; 750 only by name, behind two reviewed locks.** The workflow gains a `max_visitors` input
  (500, 750 or 1,000; default 500). The runner refuses, before any request, a value above `APPROVED_MAX_VISITORS` in
  `capacity-guards.mjs`: 750 by the authorisation commit in this change, so 1,000 is refused. The relay that starts
  runs rebuilds every dispatch from checked fields: as installed it refuses any `max_visitors` at all (tested on a copy:
  500, 750 and 1,000 all refused), so every run gets 500 until the reviewed relay change (marque-handover, founder
  paste `confine-capacity-750`) lets it pass 500 or 750 and still refuses 1,000. A run reaches 750 only when it asks
  for 750 by name, after both are in place. 1,000 needs the same two changes again, and only after a 750 stage has
  passed with every check.
- **An absolute traffic deadline, with watchdogs.** The relay refuses a `not_before` from 01:50 to 05:30 Lagos and
  relies on load ending by `not_before` + 33 minutes (a 30-minute start window, then one stage). The runner enforces
  that directly: no health check (8 s), browser page load (40 s) or k6 stage (180 s deadline, one 5 s poll, 10 s kill
  grace) starts unless it ends by that deadline and outside 02:45 to 05:30 Lagos. Two watchdogs then hold the hard
  stop (the deadline, or the maintenance window if sooner) whatever a step is waiting on, a stalled navigation or page
  read included: inside each script a timer kills k6 or closes the browser and exits; outside Node, the workflow runs
  each traffic step under `timeout -s KILL` for the seconds left (`seconds-left.mjs`), and Chromium ends with its
  process (checked with a real Chromium: killing Node during a page read that never returns leaves no browser
  running). The tests pin the clock and cover the boundaries: the last moment a stage may start and one millisecond
  after it, a start at the end of the 30-minute window, a start hours late, the latest `not_before` the relay accepts
  (01:49:59 Lagos, so the deadline is 02:22:59), starts that would reach 02:45 or 05:30, a late run that does the one
  stage that fits, and a navigation and a page read that never return (the watchdog ends both at the hard stop). The
  job timeout (30 minutes, 25 before) is a third bound only.
- **The ceiling is checked before any traffic.** The workflow's first step checks `max_visitors` against the reviewed
  ceiling before anything is installed, and the browser step and the stages each check it again before their first
  request, so a run asking for more than review approved sends nothing at all.
- **Recorded at every stage.** Into the run's manifest, exactly as k6 measured them (nothing rounded): requests and
  requests a second, page and API median and p95, 5xx and failed-request rates with their counts, every status code, TCP connect p99 (the runner's distance), data received and sent
  (Mbit/s); and the generator's own CPU (average and peak), lowest memory available, peak load and network throughput,
  read from `/proc` every 5 seconds. If the generator averaged 90% CPU or more, or ran under 256 MB of memory, no
  higher stage starts, because it would measure the generator. On the server, the maintainer's monitor reads every
  30 seconds through the run: PM2 restarts and CPU per process, memory available, the longest running statement,
  deadlocks and edge upstream errors, and cancels the run on a restart, memory under 1 GiB, a deadlock, a statement
  over 60 s, 20 or more edge errors in one reading, or two readings lost in a row. Real runs are started only while
  that monitor is running.
- **Unchanged lane.** The relay's budgets and dispatch rules (2 real runs a day, 6 a week, 60 minutes after the last,
  15 minutes between dispatches, `not_before` refused from 01:50 to 05:30 Lagos) are not changed. The workflow keeps
  `contents: read` and no secrets.
- **Browser page loads, separately.** k6 fetches no images, scripts or fonts, and `read-mix.js` never requests
  `/register` or `/positions`. Before the stages, `scripts/load/browser-pages.mjs` loads `/register`, `/positions` and
  `/quest` in headless Chromium. Per page at 1440 x 900: three cold loads, one priming load and one warm reload in the
  same context; at 390 x 844: one cold load. Then four cold `/register` loads at once. That is 22 page loads
  attempted; the three priming loads are not recorded, so 19 are recorded when all complete. Each load is capped at
  30 s and the step at 5 minutes. It records time to first byte, DOM ready, load, largest contentful paint, bytes by
  kind, pictures that did not load and console errors. These are page loads by one browser: never visitors, never
  concurrent visitors, and never part of or compared with a k6 capacity figure. Production health and release are
  checked before the step and before each page. The step stops at once, closes the browser so loads in flight end
  too, and fails the job so no k6 stage starts, on a document that is not 200, any response 429 or 5xx (pictures,
  scripts and data included), a navigation that throws (a timeout, a reset connection, anything) or a health or
  release change. Only a Chromium that never started, or a time bound reached before a load, lets the stages run.
- **Headroom read first.** The read-only `diag network` check (handover #23) ran on 21 Dec 09:28 UTC: virtio
  network card, one receive and one send queue, link speed not reported by the driver (the provider sets the port
  limit), fq_codel and cubic, slow start after idle off, no receive or send errors or drops since boot. At 500
  visitors on 21 Dec the generator received about 323 Mbit/s. If traffic grows in proportion, 1,000 visitors would
  need about twice that, which may be above the port's limit; that is a planning figure, not a measurement. A stage
  that fails while the server's CPU and database stay idle points at the network or the generator, and is reported as
  a failure all the same.
- **Distance.** GitHub picks the runner. Every stage records TCP connect p99, so each result says whether it came
  from a near or a far runner; a pass from a far runner remains the evidence that a pass does not depend on distance.
- **Publication.** Only a stage that completed its 90-second hold and met every threshold is published, as visitors
  of the read mix (simulated readers, not people, and never transactions or money moved). Nothing is extrapolated
  beyond the highest stage that passed.

## 21 December 2026, 16:00 UTC: first stage of 750 visitors, page target missed

Release 2fe79fd (the showroom changes), same workload file (`read-mix.js` SHA-256 7cc2ed4d…0e09), thresholds and stop
rules as the 07:27 run below. The first run allowed to reach 750, after review of the change below, the relay change
(marque-handover #24) and dry run `dry-20261221t1229z-750`. The orchestrator approved one guarded run.

- Real run `real-20261221t1600z-750` ([run 50840486316](https://github.com/talk2francis/Marque/actions/runs/50840486316)),
  16:00 UTC (17:00 Lagos). Artifact zip SHA-256 94b83080…c5f1.

| Visitors | Requests | Requests/s | Page p95 | API p95 | 5xx | Connect p99 | Hold | Result |
|---|---|---|---|---|---|---|---|---|
| 25 | 2,297 | 19.8 | 0.31 s | 0.20 s | 0 | 148 ms | complete | met |
| 50 | 4,517 | 38.9 | 0.32 s | 0.23 s | 0 | 147 ms | complete | met |
| 100 | 9,226 | 79.5 | 0.31 s | 0.21 s | 0 | 147 ms | complete | met |
| 250 | 21,976 | 188.7 | 0.63 s | 0.44 s | 0 | 148 ms | complete | met |
| 500 | 44,179 | 379.1 | 0.55 s | 0.31 s | 0 | 149 ms | complete | met |
| 750 | 60,164 | 495.7 | 1.13 s | 0.70 s | 0 | 150 ms | complete | page target missed; run ended |

At 750 the hold completed with no 5xx and no failed request, and API p95 (0.70 s) was inside its target, but page p95
was 1.13 s against the 800 ms target, so the stage failed and k6 ended with its threshold code. No higher stage exists
in this run, and 1,000 is not authorised: it needs a 750 stage that met every check.

**Server, read every 30 seconds through the run (28 readings).** No PM2 restart, memory available never under 18.5 GiB,
whole-host CPU at most 50% and load at most 4.93 (during the 750 stage), no statement over 1 s, no deadlock, no edge
upstream error. The read-only `diag network` check ran during the 750 hold (16:14:40 UTC, 10 s): the server sent
about 517 Mbit/s and received about 11 Mbit/s, with no receive or send errors or drops since boot. The driver does
not report a link speed (virtual card; the provider sets the port limit).

**Generator.** One GitHub runner. Its CPU averaged 28% (peak 38%) at 750 and its memory never fell under 13.9 GiB, so
it was not saturated by the run's own rule. k6 received about 382 Mbit/s averaged over the 750 stage, ramp included
(5.8 GB). The runner's interface counters read about twice k6's own byte count at every stage (for example 612 against
292 Mbit/s at 500), so they are not used as a throughput figure here.

**Where the time went at 750.** Median page time stayed near the round trip (207 ms against 161 ms at 500). The tail
grew in two places: time to first byte p95 434 ms (243 ms at 500) and time spent receiving the body p95 541 ms
(179 ms at 500). This is consistent with a limit on the network path or the port, and with queuing in the web
process; the run does not separate the two, and neither has been tested. It is recorded as a failure.

**Against 21 December 07:27 (the 500 baseline).** This runner was farther away: TCP connect p99 about 149 ms at every
stage against 90 ms (median time to first byte about 155 ms against 94 ms), so every request carried about 60 ms more
round trip. At 500 visitors: 379.1 requests a second against 413.5 (each simulated reader waits for its responses, so
a longer round trip means fewer requests), page p95 0.55 s against 0.31 s, API p95 0.31 s against 0.19 s, zero 5xx in
both. The 500 stage met every threshold from this farther runner, which is evidence that the 500 pass does not depend
on the nearer runner's distance. 500 visitors remains the highest stage that has met every check; nothing is
extrapolated beyond it.

**Offline analysis of the artifacts (21 Dec, no new traffic).** Per route, over the 90-second holds only
(`/work/capacity/bin/routes.py` and `whatif.py` on the raw k6 output).

Measured:
- At 750, 6.3% of requests took over 800 ms (3,288 of 52,043); at 500 in this run 1.8%; at 500 in the 07:27 run,
  from the nearer runner, 0.1%. Distance roughly multiplied the slow share by 18 at 500, and 750 visitors multiplied it
  by 3.5 again.
- No single route causes the tail. Slow requests follow traffic share: job rooms 26% (24% of requests), the home page
  12% (5% of requests), marketplace search 11% (14%), every other page 5 to 8%.
- The home page is the heaviest response: 303 KB as k6 receives it (k6 does not ask for compression), against 99 to
  185 KB for the other pages, 99 to 115 KB for job rooms, 58 KB for a marketplace list and under 8 KB for the small
  APIs. It has the longest download at 750 (receive p95 1,039 ms, against 500 to 700 ms for other pages).
- k6 measures uncompressed transfer; browsers do not. In the browser step the documents arrived compressed: /quest
  24 KB against 185 KB uncompressed (7.7 times smaller).
- At 750, time to first byte p95 rose to 434 ms (243 ms at 500) on every route alike, and receive p95 to 541 ms
  (179 ms). The 308 redirect for /agents/56/341554 carries a 15.8 KB body.
- Server: CPU at most 50%, memory never under 18.5 GiB, no restart, no error; about 517 Mbit/s sent in the 10-second
  network reading. Per-process web CPU was recorded only as a sum (at most 54%), so queuing inside one web process
  cannot be read from this run.

Estimates from the same samples (counterfactuals, not measurements):
- If the home page behaved like the other pages, page p95 at 750 would be about 1.02 s instead of 1.07 s
  (per-request basis): not enough alone.
- If every page's receive time were capped at its own route's median, page p95 at 750 would be about 0.53 s. The
  tail is mostly download time that varies under load, not server compute.

Hypotheses, not tested: the network path or the provider's port limit near the 500 Mbit/s the server sent; TCP
loss and retransmission under that load (not measured: the network check reads no retransmission counters); queuing
in the web process for the time-to-first-byte part.

Targeted recommendations (none applied; each needs its own review):
1. **Smaller pages for the same content.** The home page document is 303 KB uncompressed. Bringing it to the size of
   the other pages (about 100 KB) cuts about 11 KB from the average request in this mix (about 103 KB), roughly 11% of
   bytes; halving job-room documents too (about 25% of bytes) brings the total to about 23%. These are byte figures; the
   latency effect has to be measured.
2. **A bare 308 for redirected agent pages.** Saves 15.8 KB on 5% of requests (under 1% of bytes): small, cheap.
3. **Measure before the next run.** Add TCP retransmission and socket counters to the read-only network check, and
   per-process web CPU to the monitor, so the next run can tell the network from the web process. Repeat the
   comparison from a near runner before attributing the miss to load alone.
4. **A separately labelled companion measurement with compression on,** matching what browsers receive (about 7 to 8
   times fewer bytes for documents), reported beside, never in place of, the comparable uncompressed series.

**Browser page loads (separate, before the stages).** 22 attempted, 19 recorded, step passed, no 429 or 5xx, no
console error. These are single-browser loads, not visitors, and are not compared with the k6 figures.

## 21 December 2026, 07:27 UTC: retest after the UI pack

Release 9b461cd (the UI pack and the Venus liquidation health fix), same workload file (`read-mix.js` SHA-256
7cc2ed4d…0e09), thresholds and stop rules as the 20 December 15:56 run below, so the two are directly comparable.
Started by the capacity lane after dry run `dry-20261221t0432z-uipack` passed.

- Real run `real-20261221t0727z-uipack` ([run 50751385696](https://github.com/talk2francis/Marque/actions/runs/50751385696)),
  07:27 UTC (08:27 Lagos). Artifact SHA-256 bcddcd7d…f9db1.

| Visitors | Requests | Requests/s | Page p95 | API p95 | 5xx | Hold | Result |
|---|---|---|---|---|---|---|---|
| 25 | 2,454 | 21.3 | 0.18 s | 0.12 s | 0 | complete | met |
| 50 | 4,892 | 42.2 | 0.19 s | 0.12 s | 0 | complete | met |
| 100 | 9,679 | 83.6 | 0.19 s | 0.14 s | 0 | complete | met |
| 250 | 23,424 | 201.5 | 0.37 s | 0.25 s | 0 | complete | met |
| 500 | 48,001 | 413.5 | 0.31 s | 0.19 s | 0 | complete | met |

Host, read every 30 seconds through the run: no PM2 restart, memory available never under 18.3 GiB, no statement
over 1 s, no edge upstream error.

**Against 20 December 15:56.** At 500 visitors: 413.5 requests a second against 390.0, page p95 0.31 s against
0.50 s, API p95 0.19 s against 0.31 s, zero 5xx in both. The pages did not get heavier in a way that matters (97.6 KB
per request against 95.9 KB; the generator received about 323 Mbit/s against 299). The runner was at a similar
distance (TCP connect p99 at 500 visitors 90 ms in both runs), so this is again not the far-runner check: one run from
a distant runner is still the evidence that the pass does not depend on distance. 500 visitors is the highest stage
the workload has; nothing here says what happens above it.

## 20 December 2026, 15:56 UTC: after turning off TCP slow start after idle

Same release (eb29e8a8), workload file, thresholds and stop rules as the morning baseline below. One server change
in between: the handover runbook `tcp-idle` set `net.ipv4.tcp_slow_start_after_idle` from 1 to 0 at 15:56 UTC, so a
connection keeps its sending window across a visitor's pause.

- Real run `real-20261220t1556z-tcpidle` ([run 50646947957](https://github.com/talk2francis/Marque/actions/runs/50646947957)),
  15:56 UTC (16:56 Lagos). Artifact SHA-256 ff17c502…e5aa, equal to GitHub's digest.

| Visitors | Requests | Requests/s | Page p95 | API p95 | 5xx | Hold | Result |
|---|---|---|---|---|---|---|---|
| 25 | 2,436 | 21.0 | 0.14 s | 0.11 s | 0 | complete | met |
| 50 | 4,734 | 40.9 | 0.37 s | 0.32 s | 0 | complete | met |
| 100 | 9,767 | 84.2 | 0.19 s | 0.15 s | 0 | complete | met |
| 250 | 23,134 | 199.2 | 0.40 s | 0.26 s | 0 | complete | met |
| 500 | 45,389 | 390.0 | 0.50 s | 0.31 s | 0 | complete | met |

Host, read every 30 seconds through the run: no PM2 restart, memory available never under 17.4 GiB, no database
deadlock, no statement over 1 s, no edge upstream error.

**What changed and what did not.** The median time spent receiving a body at 25 visitors fell from 264 ms to 1.4 ms:
that is the change at work. This runner was also nearer the server than the morning one (TCP connect p99 58 ms
against 129 ms), so part of the lower time to first byte (median 92 ms against 134 ms) is distance, not the server.
A run from a far runner is the check that the pass does not depend on distance. At 500 the generator received
about 299 Mbit/s; the next limit to look at is bandwidth and page weight, not CPU.

## 20 December 2026, 07:25 UTC: first baseline on the current production server

Release eb29e8a8, unchanged workload (`read-mix.js` SHA-256 7cc2ed4d…0e09, the same file as the 16 November runs),
thresholds and stop rules. Started by the capacity lane after a dry run.

- Dry run `dry-20261220t0709z` ([run 50594894689](https://github.com/talk2francis/Marque/actions/runs/50594894689)):
  no requests, plan 25 to 500 visitors, artifact SHA-256 0f593157…c98a, equal to GitHub's own digest.
- Real run `real-20261220t0725z` ([run 50596297916](https://github.com/talk2francis/Marque/actions/runs/50596297916)),
  07:25 UTC (08:25 Lagos). The measured traffic over the previous 24 hours was flat at about 0.2 requests a second.
  Artifact SHA-256 bbcef4a1…fd3c, equal to GitHub's digest.

| Visitors | Requests | Requests/s | Page p95 | API p95 | 5xx | Hold | Result |
|---|---|---|---|---|---|---|---|
| 25 | 1,895 | 16.3 | 0.67 s | 0.41 s | 0 | complete | met |
| 50 | 3,884 | 33.3 | 0.65 s | 0.41 s | 0 | complete | met |
| 100 | 7,692 | 66.0 | 0.67 s | 0.41 s | 0 | complete | met |
| 250 | 19,186 | 164.5 | 0.66 s | 0.41 s | 0 | complete | met |
| 500 | 34,479 | 295.2 | 1.62 s | 0.83 s | 0 | complete | page target missed; run stopped |

Host, read every 30 seconds through the run: no PM2 restart, memory available never under 18.4 GiB, no database
deadlock, no statement over 5 s, no edge upstream error.

**What limits it.** The time to the first byte stayed about 134 ms (one round trip from the generator) up to 250
visitors. Most page time was receiving the body: 60 to 300 KB (uncompressed, since this generator does not ask for
compression), in 2 to 4 more round trips, at every load level. That is the kernel restarting each connection's sending
window after the visitors' pauses. The server's CPUs were mostly idle. At 500 the generator received about
227 Mbit/s, and both the first byte and the receive time grew (p95 0.44 s and 0.89 s). The next change is the
`tcp-idle` runbook (handover PR #22), measured by re-running this test unchanged.

## 18 December 2026: how capacity runs are started and recorded from now on

Not yet measured on the new production server. The record's latest featured run is still the old server's.

The workload (`scripts/load/read-mix.js`, k6 0.54.0 by checksum), the thresholds (page p95 under 800 ms, API p95
under 1,500 ms, 5xx under 0.5%, no restart) and the stop rules (first failed stage, any 429, a health or release
change, the stage deadline) are unchanged. Stages are 25, 50, 100, 250 and 500 visitors. A run may be started by
the maintainer's automation as well as by hand, within fixed limits enforced outside this repository:

- only the guarded workflow, from `main`, for the release production is serving at that moment;
- never two runs at once, never a reused run key, never a start that could put load on 02:45 to 05:30 Lagos;
- at most 2 real runs a day and 6 a week, at least 60 minutes after the last one ended; a dry run first;
- the run is cancelled at once if a persistent process restarts, host memory falls under 1 GiB, or errors appear.

Every run, passed, failed or stopped, is written down with its workflow link, release, times, the SHA-256 of its
artifact and each stage's figures. A stage that did not complete its 90-second hold is not a measurement. A figure
reaches `docs/evidence/capacity-record.json` and the site only through a reviewed pull request, and nothing is
extrapolated beyond the highest stage that passed.

## 16 November 2026: why every November stage failed, and the change

Not yet measured on production. This entry records the cause and what the next run must report.

Cause: nearly every route renders per request (131 `force-dynamic` segments), a render costs a large share of a CPU
second, and the workers' event loops were blocked by a few of them at a time, so cached pages queued behind them. No
tuning inside the app could change that. The fix is an edge cache in front of the web slot
(docs/operations/EDGE-CACHE.md), with the load script and thresholds unchanged.

On a two-core stand-in with the same cost profile and the unchanged script: direct, 25 users, page p95 829 ms (fail);
through the edge from a cold cache, 25 users 355 ms, 50 and 100 users 1 ms, 250 users 235 requests a second at 1 ms
with no errors. A stand-in is not the production result.

The next production run must state for each stage whether Job Rooms were already stored, and the edge's hit share
from `/__edge/stats`.

## 13 November 2026, 21:07 UTC: catalogue binding still misses latency

[Uninstrumented run 43507778448](https://github.com/talk2francis/Marque/actions/runs/43507778448) tested live and generator release d20100f with the original workload and targets. It reached 25 peak visitors and stopped before the hold: page p95 **14,866 ms**, API p95 **10,855 ms**. Its 21 HTTP requests comprised 20 successes and one redirect, with no completed HTTP errors or persistent restarts. Minimum observed available memory was 5,524,520 KiB. No higher stage ran. The aborted 0.95 requests/second is not sustained throughput. Capacity remains unestablished and Adopt stays withheld.

Subsequent original-workload runs were diagnostics, separately labelled rather than substituted for capacity acceptance:

| Diagnostic | Page p95 | API p95 | Completed HTTP | Result |
| --- | --- | --- | --- | --- |
| [43508693790](https://github.com/talk2francis/Marque/actions/runs/43508693790), temporary scheduling preference | 11,661 ms | 1,925 ms | 43 successes, 4 redirects | Failed at 25 peak, before hold |
| [43511118154](https://github.com/talk2francis/Marque/actions/runs/43511118154), one-worker allocation sampling | 4,886 ms | 3,798 ms | 44 successes, 2 redirects | Failed at 25 peak, before hold |
| [43513520698](https://github.com/talk2francis/Marque/actions/runs/43513520698), native call-chain sampling | 7,815 ms | 2,679 ms | 64 successes, 4 redirects | Failed at 25 peak, before hold |

All three retained zero completed HTTP errors and no persistent restarts; no higher stage ran. Different random requests, cache state and instrumentation prevent treating their differences as isolated causal improvements. The scheduling preference was reverted, its fallback timer cancelled, and temporary inspectors and native sampling closed. No CPU quota was found. Native samples identified substantial garbage-collection and compilation work; a complete-manifest reproduction then identified retained framework VM contexts. [Candidate scope, exact field parity and remaining acceptance requirements](../operations/CLIENT-MANIFEST-REALMS-2026-11-13.md).

## 13 November 2026, 17:23 UTC: maintained read models still miss latency

[External run 43472294781](https://github.com/talk2francis/Marque/actions/runs/43472294781) used release 37ab51e with the original workload and targets. It reached 25 peak visitors and stopped before the hold: page p95 **6,272 ms**, API p95 **8,497 ms**. Its 38 HTTP requests comprised 36 successes and two redirects, with no completed HTTP errors or persistent restarts. Minimum observed available memory was 5,830,768 KiB. No higher stage ran. The aborted 1.73 requests/second is not sustained throughput. Capacity remains unestablished and Adopt stays withheld.

A separate [diagnostic run 43478321086](https://github.com/talk2francis/Marque/actions/runs/43478321086) used the same workload while sampling one live worker. It also stopped at 25 peak visitors before the hold: page p95 8,747 ms and API p95 2,211 ms, 55 successes and five redirects, no completed HTTP errors or persistent restarts. Profiling makes this a diagnostic observation rather than an uninstrumented capacity measurement. The loopback inspector was closed and serving PIDs and restart counters were unchanged. The trace captured query construction, rendering and garbage collection, with substantial sampling gaps; it does not attribute every delay to one function or establish a CPU hardware fault. No passing result is substituted for either failure.

## 13 November 2026, 15:27 UTC: shared-read release still fails latency

[External run 43452766214](https://github.com/talk2francis/Marque/actions/runs/43452766214) used live and generator release 6273b25 with the unchanged workload and targets. It reached 25 peak visitors and aborted before the hold: page p95 **8,717 ms**, API p95 **11,005 ms**. Thirty-one HTTP requests comprised 29 successes and two redirects, with no completed HTTP errors or persistent restarts. No higher stage ran. Minimum observed available memory was 5,353,924 KiB. Its aborted 1.41 requests/second is not sustained throughput.

Functional and compiled acceptance passed, but shared-read coordination has not resolved the latency bottleneck. The stage observer captured a registry query running beyond 12 seconds. Separate read-only query plans also show substantial candidate-cardinality underestimates and repeated intermediate-result scans. Alternative plans require complete-result parity and measured improvement before implementation. All failures remain recorded and Adopt publication stays withheld.


## 13 November 2026, 12:45 and 13:42 UTC: further first-stage failures

Both runs used live and generator release 3639502 with the original workload and targets. Each reached 25 peak virtual visitors, aborted before the hold and attempted no higher stage.

| External run | HTTP requests | Page p95 | API p95 | Completed script-read 5xx rate |
| --- | --- | --- | --- | --- |
| [43427915442](https://github.com/talk2francis/Marque/actions/runs/43427915442) | 43: 37 successes, 5 redirects, 1 unavailable | 5,916 ms | 5,417 ms | 1/38 (2.63%) |
| [43435902914](https://github.com/talk2francis/Marque/actions/runs/43435902914) | 51: 49 successes, 2 redirects | 5,920 ms | 2,747 ms | 0/49 (0%) |

No persistent process restarted. Minimum observed available memory was 6,238,356 KiB and 6,134,320 KiB respectively. The aborted averages, 1.95 and 2.32 requests/second, are not sustained throughput. Online nonunique quote/probe indexes and ordinary VACUUM preceded the second run; these uncontrolled runs do not establish their isolated effect. Capacity remains unproven and Adopt publication stays withheld. See [shared read coordination](../operations/SHARED-READS-2026-11-13.md) for the next candidate and its limits.


## 13 November 2026, 08:09 UTC: coordinated catalogue release still misses latency

[External run 43390999342](https://github.com/talk2francis/Marque/actions/runs/43390999342) tested live and generator release 3184f81 using the original workload and stop rules. It reached 25 virtual visitors, then stopped before the hold: page p95 **11,432 ms**, API p95 **5,015 ms**. The 54 HTTP requests were 52 successful responses and two redirects, with zero completed HTTP errors and no persistent process restarts. No higher stage ran. Its aborted 2.46 requests/second is not sustained throughput. The observer retained at least 6,039,696 KiB available memory.

The stage observer saw one catalogue query leader; the prior overlapping broad refreshes were reduced, but latency still failed. Separate read-only diagnostics identified historical verification fan-out and background scan work as additional contributors. Their capped/profiled times are not production capacity. [Candidate scope, feature-preservation requirements and limits](../operations/HISTORICAL-PROOF-READS-2026-11-13.md). Adopt remains withheld; all failed aggregates are retained.

## 13 November 2026, 07:07 UTC: rendering follow-up still fails the first stage

[External run 43383364290](https://github.com/talk2francis/Marque/actions/runs/43383364290) tested live and generator release bffa7f5 with the unchanged November workload and targets. The first target was 25 users; it reached 24 before aborting, with page p95 **6,187 ms** and API p95 **9,748 ms**. Thirty HTTP requests comprised 28 successes, one redirect and one marketplace-search 503. The 5xx rate is 1/29 completed script reads (3.45%); redirects are outside that denominator. No hold completed and no higher stage ran. The 1.50 requests/second aborted average is not sustained capacity. Persistent restart counters stayed unchanged and the supervisor retained at least 5,467,420 KiB available memory.

The actual-stage database observer captured three overlapping catalogue query leaders, two with parallel workers, plus other aggregates. Both observed marketplace deadline warnings are retained; the client's one completed 503 does not include the second server response around cancellation. A subsequent short live-worker profile used a loopback-only inspector, closed it and verified unchanged serving PIDs/restart counters. Its ordinary-traffic sample was mostly idle and its six sequential reads succeeded; those diagnostic observations do not reproduce or negate the concurrent failure. Shared base-catalogue refresh coordination is being validated. All count, quote-expiry, admission and test rules remain unchanged.

At the owner's request the capacity-test section is withheld from /adopt until a meaningful completed passing result is reviewed. Status and this technical history retain actual failures. The publishing hold is already live; no automatic republishing is enabled.

## 12 November 2026, 23:42 UTC: Job Room follow-up still misses latency

[External run 43330998606](https://github.com/talk2francis/Marque/actions/runs/43330998606) tested serving and generator release 5437604c382d38f3fcd9207dcd6030bfdba41589 with the original workload hash and unchanged targets. It reached 25 peak users, then aborted before the hold: page p95 **6,346 ms**, API p95 **1,937 ms**. The 116 HTTP requests were 108 successful responses and eight redirects, with zero HTTP errors or persistent process restarts. Neither latency target passed. Its aborted average of 5.27 requests/second is not sustained throughput; no higher stage ran.

The actual-stage observer found the two serving web workers busy across its sampled 20.8-second window, with over 6 GiB available memory. Parent cgroups imposed no CPU quota and all six CPUs were allowed. A separate capped, cache-isolated warm-render profile identified catalogue projection/serialization and garbage collection; these diagnostics are not capacity measurements or proof of every delay. The next batch addresses event-loop blocking, duplicate refreshes, worker allocation and per-worker Job Room module initialization. All earlier failures remain retained.

## 12 November 2026, 17:51 UTC: refreshed reads, latency still missed

[Run 43273718671](https://github.com/talk2francis/Marque/actions/runs/43273718671) tested release `b67f005f01abc7a0a8c1b99b40fd060c6a7a19d7` after the accepted deployment and quote-worker activation, using the unchanged November workload and guards. It reached 25 users but aborted before the hold: page p95 **9,535 ms**, API p95 **2,604 ms**. Its 50 HTTP requests were 45 successful responses and five redirects; there were zero HTTP errors, admission rejections or persistent process restarts. The aborted 2.27 requests/second is not sustained throughput. Higher stages were not attempted.

The database observer confirmed a single serial registry aggregate, but its full count still read wide identity pages. Other background aggregates sorted all category rows and compiled expensive freshness expressions. The next database-only rollout adds three prepared covering/time indexes and a JIT-off default for new application sessions, without changing queries or counted populations. Read-only comparisons retained complete results; these diagnostic timings do not establish a capacity pass. [Configuration, measured plans and limits](../operations/DATABASE-READ-PERFORMANCE-2026-11-12.md).

## 12 November 2026, 16:33 UTC: continued external retest

[Run 43259875614](https://github.com/talk2francis/Marque/actions/runs/43259875614) used deployed release `69e9dc4165f2789148131f2fc915c9e5642c70a0`, with the identical November workload hash and all original targets and admission controls. It reached 25 users, then aborted before the hold: page p95 **8,802 ms**, API p95 **2,568 ms**. Its 51 HTTP requests comprised 45 successful responses and six redirects, with zero HTTP errors and no persistent process restarts. The aborted average of 2.32 requests/second is not sustained throughput. Higher stages were not attempted.

A bounded private database observer sampled every two seconds. It captured expensive full-history quote-probe selection and concurrent registry aggregate work during the failure. At one later read-only snapshot, the exact latest-probe rewrite retained all 2,565 observations; its plan executed in 302 ms versus 3,751 ms for the original and avoided the original temporary-file spill. A separate snapshot also matched all recovery rows. These are query diagnostics under different conditions, not a capacity measurement. Cross-process registry refresh coalescing and bounded serial aggregation are being validated alongside the worker read repair. All failed runs remain in the dated history.

## 12 November 2026: first repaired release, external retest

[Run 43210667907](https://github.com/talk2francis/Marque/actions/runs/43210667907) used release `f4a4d2285ae7499f2388d967bed4b595c86392ee` and the unchanged November workload (`7cc2ed4ddaf1d7224cdada6b5d252f8f048f1b5999eaba350a2d973ed0308e09`). The first stage reached 25 users, then aborted on latency before a 90-second hold: page p95 **7,700 ms**, API p95 **4,633 ms**. There were 54 HTTP requests (47 successful responses and seven redirects), 47 logical reads, zero HTTP errors, zero persistent process restarts and no admission rejection. Its aborted 2.45 requests/second is not sustained throughput. Higher stages were not attempted.

Private host samples retained at least 6,065 MiB available memory and no CPU throttling or sampled steal time. The failure does not establish a memory shortage. Builders, Judge, job-room and agent-page reads accounted for the slowest observed routes. Subsequent read-only diagnosis found a full-registry background funnel query repeatedly sorting/materialising hundreds of thousands of identities and spilling temporary files. A complete-count rewrite, local transaction bounds and cold/error read fixes are under validation. These query diagnostics do not establish a capacity pass; the next external run must measure that separately.

# LOAD-TEST.md

## 11 November 2026: external run failed its first stage

The scheduled 21:00 UTC test ran against release `87118f208578417d1da2f9896e03ecf382444248`. [External workflow 43099335414](https://github.com/talk2francis/Marque/actions/runs/43099335414) stopped at its first target of 25 virtual visitors, reaching a peak of 24 before aborting after about 20 seconds. No 90-second hold completed. The 50, 100 and 250 stages were not attempted.

| Target visitors | Peak | Logical reads | Requests/s | Page p95 | API p95 | Logical-read 5xx | Hold completed | Targets met |
|---|---|---|---|---|---|---|---|---|
| 25 | 24 | 23 | 1.35 | 6.12 s | 10.25 s | 4.35% (1 read) | No | No |

The HTTP client recorded 27 HTTP requests including redirects: 22 HTTP 200, four HTTP 308 and one HTTP 503. The rate is an aborted-run average, not sustained throughput. Server observations also recorded a second marketplace 503 around generator shutdown; this is separate from the completed client measurements. Both marketplace failures reached the application's 12-second request deadline. Host samples showed no persistent process restart and at least 5,657 MiB available memory; that alone does not rule out CPU, I/O or database contention.

The one-shot timer has expired. The traffic-free setup [run 42989158840](https://github.com/talk2francis/Marque/actions/runs/42989158840) made no requests and is not a capacity result. Raw host records and request-level diagnostics remain in private operational storage; the public capacity record contains aggregate measurements only.

## 12 November repair and retest procedure

The repair narrows the ordinary mainnet catalogue to classified and quoted identities while preserving full owner partitions for identity counts, all eligibility rules, explicit unclassified browsing and cross-network reads. It adds a partial classification index, corrects latest-probe ordering to match the existing index, batches canonical task-specific agent evidence, coalesces immutable job and policy reads, and serves dated last-good public projections during refresh. Isolated database tests compare the narrowed result with the original projection and verify the probe index plan. Diagnostic timings are not capacity passes.

The owner requested a fresh external run after the repaired release is deployed and accepted. Pin the new live release and a fresh start window; wait for normal old-slot retirement and finish all build/browser work first. Use the unchanged November request mix and thresholds below, with all release, host and admission guards enabled. Record each attempted stage, actual peak, completed hold, threshold outcome and any HTTP error. Stop at the first unsuccessful stage. An aborted run establishes no supported visitor count.

`/status` reads the schema-validated aggregate record at `MARQUE_ROOT/docs/evidence/capacity-record.json`. Completing a hold and passing targets are displayed separately. Append verified measurements atomically after reviewing client and host evidence, then commit the aggregate file and report. Application rebuilds are unnecessary for measurement-only updates. If the runtime record is missing or invalid, the page visibly labels its bundled historical fallback. Explicit generator failures, including admission errors, cannot become passes merely because latency targets were met.

The generator pins k6 0.54.0 and records the SHA-256 of the unchanged November `read-mix.js`. It attempts 25, 50, 100, 250 and (since 17 December 2026, for the larger production server) 500 virtual users in order, with the original 20-second ramp, 90-second hold, 5-second ramp-down and 20 seconds between successful stages. No cold job-room prewarming, workload substitution, forged client IPs or rate-limit bypass is allowed. The first unsuccessful stage stops all higher stages. Existing page/API latency targets and 5xx stop rules remain enforced. An HTTP 429 additionally stops the test; other HTTP errors also prevent a stage passing. One external source IP can reach an admission limit, which must be reported separately from backend capacity.

The external runner checks health and the exact deployed release every five seconds. The VPS supervisor records memory, CPU counters, load, memory pressure and persistent Marque restart counters, cancelling on health/release changes, persistent process changes or available memory below 1 GiB. The normal short-lived Charters keys process is excluded from persistent restart comparisons. A build in progress prevents dispatch. The start window expires after 30 minutes, so a delayed/rebooted timer cannot start a daytime load test. Workflow artifacts retain raw metrics, summaries and failed attempts for 30 days; the supervisor downloads them to the VPS. A traffic-free workflow dry run validates the wiring before the scheduled test. Completed holds and aborted attempts must be distinguished in the resulting report.

This external generator and its additional admission/host guards differ from the historical same-VPS runs. Results must carry those method differences and cannot establish a ranking against a different project or workload.

## 6 November 2026: current workload, aborted at every attempted level

Release `0e9f5c59444a0036a05f0f9e0d0bf742864abdbf`, production through Caddy, 02:30:15 to 02:33:15 UTC. The November mix includes marketplace search and previously unviewed mainnet and testnet job rooms, with receipt, chain and IPFS reads. It is different from the September mix below. These brief aborted attempts do not establish a supported visitor count or a comparable throughput improvement.

| Attempted visitors | Requests | Requests/s | Page p95 | API p95 | 5xx | Completed hold |
|---|---|---|---|---|---|---|
| 25 | 32 | 1.46 | 9.36 s | 8.09 s | 0% | No |
| 50 | 52 | 2.38 | 4.80 s | 6.37 s | 0% | No |
| 100 | 88 | 4.02 | 6.53 s | 10.54 s | 0% | No |
| 250 | 147 | 7.58 | 9.67 s | 12.23 s | 1.36% (2 requests) | No |

Every stage aborted after about 20 seconds on the page latency stop rule. The installed k6 returned exit code 69. The wrapper only recognized 108, so it continued to the next stage. It now stops on every nonzero exit, including threshold misses, generator failures and interrupts, and cleans up its monitors. Regression tests exercise 69, 99, 108 and 1 without generating traffic. No new production load was run to write this report.

Marque restart counters were 69 through the end of the 100 stage and 70 before the 250 stage. This is one restart between stages, with zero inside each sampled stage; the counters alone do not prove its cause. The host began with a one-minute load average of 5.16; Postgres and the two web processes were active. Kerb's processes were stopped. The generator ran on the same VPS, so its CPU and memory are included. The close guard still passed for all nine wallets afterward.

Original files: `/root/.marque/load/20261106T023015Z-0e9f5c5/`. Public, unchanged metric exports from both runs: [capacity evidence](../evidence/capacity-2026-11-06/). `/status` and `/adopt` display both dated runs and state that the current capacity target was missed.

The September measurements below remain historical observations. Neither their route mix nor their process ceilings describe the current release.

P2-11 load test, Sun 27 Sep 2026, 01:50 to 02:32 UTC, against production (`https://marque.trade`, through Caddy).

## Method

- Tool: k6 0.54, `scripts/load/read-mix.js`, run by `scripts/load/run.sh`, one stage at a time: 25, 50, 100 and 250 virtual users, each a 20 s ramp, 90 s hold and 5 s ramp-down, 20 s apart.
- Read mix: 65% pages (`/`, `/register`, `/register/yield`, `/agents/keel`, `/quest`), 35% APIs (`/api/v1/phase2/coverage`, `/api/v1/phase2/wallet/<addr>`), each virtual user pausing 0.5 to 1.5 s between requests.
- Targets (P2-11): p95 under 800 ms for pages, under 1.5 s for APIs, 5xx under 0.5%, no PM2 restarts.
- Box: the Contabo VPS, 6 vCPU, 12 GB RAM. It also runs Kerb (a separate project: web, API, attesters, indexer), Postgres 16 and Redis, and k6 itself ran on it, so every figure below includes the load generator's own CPU.
- CPU and memory: `vmstat 5` and `free -m` sampled through each stage (raw files in `/root/.marque/load/<run>/`, on the VPS). Resting baseline before any test: about 45% CPU busy (Kerb's attester near 30% of a core, Kerb API and web, Postgres), 3.7 GB of swap in use.

## Result (run 3, release a448e4a): passes through 100 users

| Stage | Requests | Rate | Page p50 | Page p95 | Page p99 | API p50 | API p95 | 5xx | PM2 restarts | CPU busy | Memory used (max) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 25 VUs | 2,392 | 20.7/s | 24 ms | **93 ms** | 154 ms | 18 ms | **142 ms** | 0.00% | 0 | 80% | 8,258 MB |
| 50 VUs | 4,922 | 42.5/s | 20 ms | **116 ms** | 296 ms | 14 ms | **97 ms** | 0.00% | 0 | 73% | 8,242 MB |
| 100 VUs | 8,672 | 74.6/s | 83 ms | **462 ms** | 851 ms | 53 ms | **489 ms** | 0.00% | 0 | 95% | 8,322 MB |
| 250 VUs | 19,043 | 163.6/s | 214 ms | **1,123 ms** | 2,720 ms | 108 ms | **1,804 ms** | 0.00% | 0 | 91% | 8,493 MB |

- 25, 50 and 100 users: every target met.
- 250 users: no errors and no restarts, but page p95 1,123 ms (target 800) and API p95 1,804 ms (target 1,500) miss. The box is saturated (9% idle), with k6 and Kerb on the same cores. The launch runbook's trigger for a second VPS is a miss at 100 users, which did not happen; a second box stays unrequested (gate G-C1).

## How it got there

| Run | Release | Change | Page p95 at 25 / 100 / 250 | API p95 at 100 | 5xx at 250 |
|---|---|---|---|---|---|
| 1 | fc54557 | baseline: every page rendered per request on one Node process | 2,706 / 20,783 / 30,001 ms | 10,087 ms | 11.78% (timeouts) |
| 2 | da508ed | home, marketplace, `/quest` served from Next's page cache (30 s); two web processes per slot | 761 / 5,245 / 17,008 ms | 699 ms | 0.00% |
| 3 | a448e4a | category shelves and storefronts page-cached too (dynamic segments need `generateStaticParams`) | 93 / 462 / 1,123 ms | 489 ms | 0.00% |

Run 1 capped near 15 requests a second: one Next process is one core, and the heavy pages (home, storefronts) cost 100 to 200 ms of CPU each. The pages in the mix are the same for every visitor (wallet state is fetched client side), so caching them for 30 s removes the render from the request path. Run 2's two PM2 restarts were the new alert monitor exceeding its own 150 MB ceiling while tail-parsing 20,000 access-log lines; it now reads the last 4 MB (ceiling 300 MB), and run 3 had none.

## Memory budget (P2-11 item 4)

Box: 11,960 MB. Postgres resident about 960 MB (shared_buffers 128 MB). Redis 5 MB resident, now capped at 256 MB (`volatile-lru`, persisted with `config rewrite`). About 1 GB kept for the kernel and page cache. That leaves about 9.7 GB for PM2 processes, shared with Kerb.

| Marque process | Measured (27 Sep, idle) | Ceiling |
|---|---|---|
| marque-web, marque-web-b (2 processes each, one slot live except 5 min after a deploy) | 175 to 230 MB per process | 800 MB per process |
| marque-ingest | 152 MB | 500 MB |
| marque-probe | 136 MB | 400 MB |
| marque-classify | 132 MB | 300 MB |
| marque-pancake-watch | 172 MB | 350 MB |
| marque-conform | 152 MB | 400 MB |
| marque-quotes | 188 MB | 400 MB |
| marque-indexer | 175 MB | 400 MB |
| marque-keeper | 168 MB | 350 MB |
| six reference sellers | 155 to 185 MB each (wrapper plus child) | 300 MB each |
| marque-alerts | 72 MB | 300 MB |

- Ceilings sum to 5.95 GB with one web slot (two processes), 7.55 GB for the 5 minutes both slots run. Measured Marque use is about 2.6 GB. Kerb's own ceilings sum to 7.2 GB against about 1.4 GB used; the combined ceilings exceed the box, but they are leak guards, not reservations, and real use leaves about 4 GB available.
- Found and fixed: the workers ran under the `tsx` CLI, which spawns a child, so PM2 watched a 19 MB wrapper and no worker ceiling could ever fire. Workers now run as one process (`node --import tsx`), and PM2 sees their real memory.
- Not changed: the six sellers exit at startup under PM2 with `node --import tsx` (they run fine by hand), so they stay on the wrapper; `ops/marque-alerts.mjs` sums each seller's process tree against the 300 MB ceiling instead (D2-11-03).

## Reproduce

```
bash scripts/load/run.sh https://marque.trade /root/.marque/load/<name>
```

## 12 November, database access-path retest

[External run 43283433112](https://github.com/talk2francis/Marque/actions/runs/43283433112) kept web release b67f005 after database migration 0036 and the scoped JIT default; generator/database source was 46c6d9b. The original workload hash and all targets/guards were unchanged. The first stage reached 25 virtual users and stopped before its hold, with 93 HTTP requests (88 successful responses and five redirects), page p95 6,769.97 ms, API p95 1,101.91 ms, zero completed HTTP errors/5xx and no persistent process restarts. No 50, 100 or 250 stage ran. The 4.23 requests/second figure is an aborted-run average, not sustained throughput. API latency met its target in this attempt; the overall test failed.

The subsequent Job Room diagnosis found one submission-block query per delivered hire during feedback attribution, including clients with no feedback. Two read-only jobs outside the workload returned identical complete results after batching: query counts fell from 13 to 10 and from 15 to 9. Their separate diagnostic timings are not a traffic-capacity comparison. Further immutable-description sharing, background Lens refresh and bounded deliverable hedging are in validation. Production activation and a new guarded external test remain required.
