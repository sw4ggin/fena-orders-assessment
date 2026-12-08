# AI usage

I used AI throughout this assessment, from reading the brief to the final review. I set the plan, the constraints and the business decisions, and reviewed the work phase by phase. The AI wrote most of the code and tests under those constraints. A dated log of notable moments is in [`ai-log.md`](ai-log.md).

## Tools used

- **Claude (chat)**: turning the brief into a phased implementation plan, and as a second opinion on each phase report before I approved it.
- **Claude Code** (terminal agent): implementation, tests, running the app and the test suite, documentation drafts.
- **A separate Claude Code review agent** in Phase 6, given the code but not the first agent's conclusions, to review the result independently.

## How I worked with the AI

The work was split into seven phases: analysis (no code), skeleton, pricing and order creation, payments and expiry, emails and refunds, frontend, docs and review. Phases 0 to 4 each ended with a stop for my review. Phases 5 and 6 ran unattended under written rules, and I reviewed the result afterwards.

Rules I set at the start and kept throughout:

- The AI never commits or pushes. I review the diff and commit myself.
- An unclear business rule is never decided silently. It goes into `DECISIONS.md` with the rejected alternative.
- Seed data must not be invented without my say-so.
- Money is integer minor units only.
- Existing tests may not be weakened to make a change pass.

Representative prompts (shortened):

> Whenever a business rule is unclear, do not silently pick one. Add it to docs/DECISIONS.md under "Assumptions" with the alternative you rejected and why. If the choice is costly to reverse, ask me first.

> Phase 0 — Analysis (no code). Read the PDF and seed data. Produce docs/DECISIONS.md draft: requirement gaps found, assumptions, state machine, data model, API outline, and anything in this prompt you would change.

> Refunds must not retry forever. Give them max attempts with backoff and a visible failed state that can be re-driven, same approach as emails. Add tests.

> Do not ask questions or wait for me. Pick the simplest option consistent with DECISIONS.md, record it there, add a line to ai-log.md. […] If something cannot be fixed in three attempts, write it up and move on. Do not weaken existing tests.

## Where the AI helped most

**Analysing requirements.** In Phase 0 it listed the gaps in the brief before any code existed: the coupon structure has no "used" flag, stock reservation is implied rather than stated, order currency and delivery country are independent, and a product may have no price in the customer's currency. It also noticed that no seed data came with the brief and stopped rather than inventing it.

**Research.** It checked the current standard VAT rates for the UK and Ireland against official sources before using them. It also found that several libraries had newer major versions than it knew well, pinned the versions it could work with reliably, and recorded that trade-off.

**Challenging my plan.** My first plan used Redis and BullMQ with an outbox relay. The AI argued this was heavier than the brief asked for and proposed keeping jobs in Postgres, so the email record is written in the same transaction as the payment. I accepted that, with explicit requirements for the job runner (row claiming with `SKIP LOCKED`, leases, bounded retries, a visible dead state).

**Concurrency design and tests.** Examples from the log:

- Two requests with the same idempotency key racing for the last unit in stock could return "out of stock" instead of the original order. It added a per-key advisory lock and a test with five identical parallel requests.
- A payment to an overdue order originally only refused. It changed this to expire the order in the same locked transaction, so stock is not held until the next sweep.
- The sweeper applies stock and counter updates in a fixed id order to match order creation and avoid deadlocks.
- A stale-writer guard stops a worker whose lease has expired from overwriting a newer attempt's result.

**Review and validation.** The independent review agent found eight issues and no high-severity bug; five were fixed (for example, a per-product quantity limit that could be bypassed with duplicate lines). One of its claims was wrong and was rejected after checking. For another, its suggested fix (`clock_timestamp()` in the locking query) was tested first and still failed, because Postgres evaluates the select list before waiting for the lock. The fix that worked was to lock first and read the clock in a second statement.

**Checks beyond unit tests.** A browser walkthrough at mobile and desktop widths found three display bugs the component tests had missed. Following the README on a clean copy found two setup bugs, including one specific to Windows.

## Where I corrected or overruled it

- **Coupons are reusable.** The AI recommended single-use coupons with a hold at order creation. I decided against it. TODO(author): one sentence with your reason.
- **Cancel action.** The AI's default was no cancel button for a pending order. I asked for one, sharing the release logic with expiry and counting as abandoned.
- **Refund retries.** The AI's first version retried a failing refund forever. I required a retry limit, a visible failed state and a way to re-drive it.
- **Dev endpoints.** I required the development endpoints to sit behind a flag that is off by default in production.
- **Job runner guarantees.** I accepted the Postgres-only approach only with the concurrency and crash-recovery requirements listed above, each covered by a test.
- **Document length.** The decisions file had grown to dozens of numbered points. I had it condensed to ten key points and one table.

The correction also went the other way once. In a review I referred to a coupon hold and a cancel action as already agreed. The AI checked the earlier decisions, pointed out that neither matched what had been decided, and asked before building anything. I would rather have that than an agent that builds on a wrong premise.

## What I verified myself

TODO(author): keep only the lines that are true, and add your own.

- Read `DECISIONS.md` in full and reviewed every decision made during the unattended phases.
- Walked through the main flows in the browser: order with a coupon, declined payment, successful payment, confirmation email, refund, cancel, expiry.
- Ran the failure demos: an email driven to the dead state and re-sent, a failed refund re-driven.
- Reviewed the diff of each phase before committing it.
- Cloned the repository into a clean folder and followed the README from scratch.
- Read the open findings from the review and decided which to leave as known limitations.