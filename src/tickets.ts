/**
 * Whether a Jira ticket's status matches what its pull requests say — and, for
 * the tab's Working on view, which tickets the statuses say are in progress.
 * Pure, for the reason `prs.ts` is: the verdict depends on the user's private
 * configuration, so it is derived on every read and never stored.
 */

import type { Action, InProgressTicket, Ticket, TicketCourt, TicketRow } from './types.ts';
import { canonicalId } from './ids.ts';
import { foldActionLog } from './store.ts';

/** Order the courts render in: closest to finished first. */
const COURT_ORDER: readonly TicketCourt[] = ['settled', 'started', 'idle'];

export function ticketCourtOrder(court: TicketCourt): number {
  return COURT_ORDER.indexOf(court);
}

/**
 * Whether the ticket sits in one of the statuses the user has listed — the hold
 * statuses, or the ones the Working on view shows.
 *
 * Case-insensitive and trimmed, which is deliberately looser than the exact match
 * `matchMergeGates` uses, because the lists are different kinds of thing. A
 * merge-gate check name is GitHub's own string, copied from a ruleset; a status
 * name is one the user reads off a Jira board and retypes, and one real board
 * spelled "In Progress" and "In progress" in two projects. And the costs run
 * opposite ways: a gate matched wrongly invents a claim about a repository's
 * policy, while a status matched wrongly only changes which rows show — on
 * screen, and put right by editing one line.
 */
function inStatus(ticket: Ticket, statuses: readonly string[]): boolean {
  const status = ticket.workflowStatus.trim().toLowerCase();
  if (status === '') return false;
  return statuses.some((listed) => listed.trim().toLowerCase() === status);
}

/**
 * What looks wrong about this ticket's status, or null when nothing does.
 *
 * The order the questions are asked in is written out rather than left implicit,
 * as it is above `judge` in `prs.ts`. The three conditions happen to be mutually
 * exclusive — the first needs a pull request with none open, the second needs one
 * open, the third needs none at all — so the order is for the reader rather than
 * for the result, and any future court has to earn its place in it.
 *
 *   1. every linked pull request is closed, and the ticket isn't Done
 *   2. the status says the work hasn't begun, and a pull request is open
 *   3. the status claims work in flight with no code linked to it at all
 *
 * What is deliberately *not* asked: whether an open pull request is still a draft,
 * which is the difference between "In Progress" and "In Review" and the one
 * transition this board says nothing about. A draft counts as open here, so the
 * first question passes over it — but that is a fact `jira.ts` has to go and
 * establish rather than one JQL hands over, since `.open` excludes drafts. What
 * stays out of scope is the *court*: saying "this is still a draft, so you are
 * not really In Review" would need to know which pull request, and the only join
 * to one is a key in a branch name that more than a third of real pull requests
 * don't carry.
 *
 * The first question also demands `allPrsClosed` rather than reading it off
 * `hasAnyPr && !hasOpenPr`. Those two cannot distinguish "every pull request is
 * closed" from "the panel could not be read", and this court is the one that
 * tells the user to go and finish something.
 *
 * `holdStatuses` silences all three, and is asked before any of them. Each
 * question reads what the status ought to be off the pull requests, and a status
 * the user has named as a deliberate hold — Blocked, On Hold, Waiting — says that
 * this one doesn't follow the code on purpose.
 *
 * It used to silence only the third, on the theory that "your pull requests all
 * merged" left a hold with nothing to be blocked on. But closed pull requests don't
 * prove a ticket finished, which is the first question's own caveat, and the usual
 * way to be Blocked with everything merged is a first part landed and the rest
 * waiting on somebody else. The first court's hint asks the user to say what is
 * still to come; the hold already says so, in Jira, where the team can see it, and
 * a snooze was the only way to quiet the row, on a guess at when the blocker would
 * clear. The second question is no better a signal on a hold the site files under
 * To Do: an open pull request on a blocked ticket is usually waiting on the same
 * blocker. What this gives up is the ticket that went back to work and was never
 * moved out of its hold. The user picks the statuses, so how much that hides is
 * theirs to set.
 */
export function judge(ticket: Ticket, holdStatuses: readonly string[] = []): TicketCourt | null {
  if (ticket.statusCategory === 'done') return null;
  if (inStatus(ticket, holdStatuses)) return null;
  if (ticket.hasAnyPr && !ticket.hasOpenPr && ticket.allPrsClosed) return 'settled';
  if (ticket.statusCategory === 'new' && ticket.hasOpenPr) return 'started';
  if (ticket.statusCategory === 'indeterminate' && !ticket.hasAnyPr) return 'idle';
  return null;
}

/**
 * The board: every fetched ticket that looks wrong, joined with the action log.
 *
 * A ticket nothing looks wrong about is dropped rather than carried as a row with
 * no court — including a snoozed one, since the snooze was about a complaint that no
 * longer stands.
 *
 * Only two things in the log are honoured, exactly as on the pull request board
 * and for the same reason. A snooze sets the row aside until its date; `foldActionLog`
 * has already turned an expired one back into open. Notes are shown. Done and
 * dismissed are ignored on purpose: the ids are shared with the brief, which may
 * raise "reply to the question on PROJ-8842", and marking that done says nothing
 * about the ticket's status. Nor would it need to — the fix for one of these rows
 * is a status change in Jira, and the next read drops the row on its own.
 *
 * Sorted by court only. `Array.prototype.sort` is stable, so rows keep the order
 * they arrived in within each court, which is Jira's own `ORDER BY updated ASC` —
 * least recently touched first. That ordering is the only claim this board makes
 * about age, because none of the timestamp fields survive `acli`'s search
 * whitelist and a made-up "5 days on the list" pill is worse than none.
 */
export function resolveTickets(
  tickets: readonly Ticket[],
  actions: readonly Action[],
  now: Date,
  holdStatuses: readonly string[] = [],
): TicketRow[] {
  const folded = foldActionLog(actions, now);

  const rows: TicketRow[] = [];
  for (const ticket of tickets) {
    const court = judge(ticket, holdStatuses);
    if (!court) continue;
    const log = folded.get(canonicalId(ticket.id));
    const row: TicketRow = {
      ...ticket,
      court,
      status: log?.status === 'snoozed' ? 'snoozed' : 'open',
      notes: log?.notes ?? [],
    };
    if (row.status === 'snoozed' && log?.snoozedUntil) row.snoozedUntil = log.snoozedUntil;
    rows.push(row);
  }

  return rows.sort((a, b) => ticketCourtOrder(a.court) - ticketCourtOrder(b.court));
}

/**
 * Every ticket whose status says it is in progress, for the tab's Working on
 * view: the tickets being worked on, whatever the courts make of them.
 *
 * "In progress" starts from Jira's `indeterminate` category rather than a list of
 * status names, for the reason the courts branch on it — the names are a site's
 * own. Left there, In Review is here, and so is a ticket in one of the user's hold
 * statuses.
 *
 * `inProgressStatuses` narrows it to the statuses the user names, because Jira
 * files "I am working on this" and "this waits on a reviewer" under the one
 * category and only the names tell them apart. So they come from configuration,
 * as the hold statuses do, and an empty list keeps the whole category. The list
 * only filters: it cannot admit a ticket from a category that isn't in progress.
 *
 * **Deliberately not disjoint from `resolveTickets`.** The two answer different
 * questions — the courts, whether a status looks wrong; this, what the statuses
 * say is under way — and a ticket can be both. An earlier version left out
 * anything a court flagged, and that removed exactly the tickets this is for: an
 * In Progress ticket with no pull request yet is work being done, and was missing
 * from the list of work being done because the idle court had it. The two are
 * separate views on the client, so a ticket in both is never on screen twice, and
 * the Working on row carries a flag pointing back at its court.
 *
 * So `judge` is not asked here, and neither the hold statuses nor a snooze reach
 * this list: both answer complaints, and nothing here is complaining.
 *
 * In the order Jira returned, which is least recently touched first, as in the
 * courts — so the ticket that has sat longest is the one at the top.
 */
export function resolveInProgress(
  tickets: readonly Ticket[],
  actions: readonly Action[],
  now: Date,
  inProgressStatuses: readonly string[] = [],
): InProgressTicket[] {
  const folded = foldActionLog(actions, now);
  return tickets
    .filter((ticket) => ticket.statusCategory === 'indeterminate')
    .filter((ticket) => inProgressStatuses.length === 0 || inStatus(ticket, inProgressStatuses))
    .map((ticket) => ({ ...ticket, notes: folded.get(canonicalId(ticket.id))?.notes ?? [] }));
}

/** How many rows sit in each court, plus the snoozed ones, for the badge and headers. */
export function countTickets(rows: readonly TicketRow[]): Record<TicketCourt | 'snoozed', number> {
  const counts: Record<TicketCourt | 'snoozed', number> = { settled: 0, started: 0, idle: 0, snoozed: 0 };
  for (const row of rows) {
    if (row.status === 'snoozed') counts.snoozed++;
    else counts[row.court]++;
  }
  return counts;
}
