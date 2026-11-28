import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

import { DEFAULT_DATA_DIR, expandHome, loadSettings, SETTINGS_FILE, type SettingValues } from './env.ts';
import { APP_CALENDAR_APP, USER_CALENDAR_APP } from './install.ts';
import { ORGANIZATION_FILE, ORGANIZATION_FOLDER } from './organizationfile.ts';
import { parseWeekdays, type Weekday } from './schedule.ts';
import { PROFILES, TOOLS_FOLDER, type Profile } from './stores.ts';

export { PROFILES, type Profile };

/**
 * How the pull request board reaches GitHub. See `board.ts` and `github.ts`.
 *
 * The board is the one part of the dashboard that gathers anything itself, so its
 * settings are grouped rather than spread through the rest of the config.
 */
export interface GitHubConfig {
  /**
   * `DAILY_FOCUS_GITHUB=off` turns the board off entirely, and the ticket board
   * stops asking GitHub too; nothing is polled.
   */
  enabled: boolean;
  /**
   * Logins to poll as, each resolved to a token through `gh auth token --user`.
   * Empty means "whatever account gh has active", which is the zero-config case.
   */
  accounts: readonly string[];
  /**
   * Search qualifiers restricting which PRs count, already in GitHub's syntax:
   * `org:acme` or `repo:acme/webapp`. Empty means every PR the account authored.
   */
  scope: readonly string[];
  /**
   * Check names that stand for the whole merge policy of their repository, exactly
   * as GitHub spells them.
   *
   * Some repositories put review policy, ownership and security behind one status
   * check and let that check speak for all of it. Such a check pending means the
   * merge is refused, but says nothing about whose action is missing — reviewers',
   * the author's, or an automated system's — so the board gives it a bucket of its
   * own rather than guessing, unless its title matches `mergeGateReviews`. Which
   * names those are is a property of the user's repositories, never of this
   * project: nothing is recognised unless it is configured here, and an empty
   * list simply means no row gets that treatment.
   */
  mergeGateChecks: readonly string[];
  /**
   * A pending gate's title that means approvals are all it still wants, matched
   * against the whole title and ignoring case. A row whose pending gates all
   * match waits on reviewers instead of on the gate. Null when switched off.
   *
   * It reads only the checks named in `mergeGateChecks`, so its default does
   * nothing until a gate is named. See `DEFAULT_MERGE_GATE_REVIEWS`.
   */
  mergeGateReviews: RegExp | null;
  /** Minutes between polls while a browser is watching. */
  pollMinutes: number;
  /**
   * The gh binary as set, or `gh` when it isn't, which `resolveTool` looks for on
   * PATH and then among the CLIs Daily Focus fetched. Overridable because a
   * launchd job's PATH rarely has Homebrew on it.
   */
  ghPath: string;
  /**
   * The user's merge helper: a program of their own that queues or merges a
   * pull request the way their company does, which the board offers beside
   * GitHub's merge where it says so. Null when none is set, the default. See
   * `mergehelper.ts` for what it is asked.
   */
  mergeHelper: string | null;
}

/**
 * How the agenda reaches the calendar: Calendar.app on a Mac, connected Google
 * and Microsoft accounts elsewhere. See `calendar.ts`, `calendaraccounts.ts` and
 * `calendarboard.ts`.
 *
 * The brief is written once at dawn, so a meeting declined at eleven leaves a gap
 * the dashboard cannot see. This is the live read that closes it; when it is off,
 * or has never succeeded, the agenda falls back to the events in the brief.
 */
export interface CalendarConfig {
  /** `DAILY_FOCUS_CALENDAR=off` turns the live read off; the brief's events are used. */
  enabled: boolean;
  /**
   * Calendar names exactly as **Calendar.app**, or the connected account, spells
   * them, which is not always how the briefing agent's source list spells them — the two reach the same calendars
   * through different accounts. Deliberately not read from `sources.md`: that file
   * is the agent's, the server has never opened it, and the two lists answer
   * different questions now that neither depends on the other.
   *
   * A name matching several calendars keeps all of them, since a calendar shared
   * from a second account appears once per account. Empty means nothing is read.
   */
  names: readonly string[];
  /**
   * The user's own addresses, used to find their own reply among an event's
   * attendees in Calendar.app; connected accounts say which reply is the user's
   * themselves. Needed because `isCurrentUser` is false for every attendee of every
   * event on a Google account synced through Calendar.app, so an address is the
   * only reliable way to tell a meeting you declined from one you're going to.
   */
  addresses: readonly string[];
  /** Minutes between reads while a browser is watching. */
  pollMinutes: number;
  /**
   * The helper bundle: the one `daily-focus build-calendar` installs for every
   * copy, when it exists, otherwise the one a checkout's `npm run build:calendar`
   * builds in place.
   */
  appPath: string;
}

/**
 * How the ticket board reaches Jira. See `jira.ts`, `tickets.ts` and
 * `ticketboard.ts`.
 *
 * The third thing the dashboard gathers itself, and for the pull request board's
 * reason: whether a ticket's status matches its pull requests is state rather
 * than judgement, and the point of a row is that the user goes and fixes it — so
 * it has to disappear when they do, which a morning brief written at dawn can
 * never do.
 */
export interface JiraConfig {
  /** `DAILY_FOCUS_JIRA=off` turns the board off entirely; nothing is read. */
  enabled: boolean;
  /**
   * Project keys to limit the search to. Empty means every project the account
   * can see, which is the zero-config case and usually right — the candidate set
   * is already narrowed to tickets assigned to the user.
   */
  projects: readonly string[];
  /**
   * Statuses in which standing still is deliberate rather than an oversight, as
   * this Jira names them, matched ignoring case: Blocked, On Hold, Waiting for
   * customer.
   *
   * A ticket in one of these says its status doesn't follow the code on purpose,
   * so none of the Out of sync checks is asked of it (`judge` in `tickets.ts`).
   * Which statuses those are is a property of the user's workflow and never of
   * this project, so nothing is recognised unless it is configured here, and an
   * empty list simply leaves every row in place.
   */
  holdStatuses: readonly string[];
  /**
   * The statuses the ticket board's Working on view shows, spelled as this Jira
   * spells them — the ones meaning the user is working on a ticket, as against
   * the ones where it waits on somebody else, like In Review.
   *
   * Jira files both kinds under one category, so only the names can tell them
   * apart, and which name means which is the user's workflow rather than this
   * project's. Empty shows everything Jira has in progress.
   */
  inProgressStatuses: readonly string[];
  /** Minutes between reads while a browser is watching. */
  pollMinutes: number;
  /**
   * The Atlassian site host browse links are built from, when `acli`'s own answer
   * isn't the one wanted. Null means use whichever site `acli` authenticated to.
   */
  site: string | null;
  /** The acli binary. Overridable for the reason `ghPath` is. */
  acliPath: string;
}

/** A coding-agent CLI the dashboard knows how to run headless. */
export type CliName = 'claude' | 'codex';

export const CLI_NAMES: readonly CliName[] = ['claude', 'codex'];

/** Which CLI answers when the user asks the assistant for help. */
export type AssistantAgent = CliName;

export const ASSISTANT_AGENTS: readonly AssistantAgent[] = CLI_NAMES;

/**
 * How the on-demand assistant runs. See `assistant.ts`.
 *
 * Not the morning agent. That one is scheduled, unattended and writes the brief;
 * this one is a CLI the dashboard runs headless when the user asks for help with
 * one item, in a chat they started. The two never share a setting, and the
 * vocabulary is kept apart on purpose: "agent" is the morning one, "assistant"
 * is this.
 */
export interface AssistantConfig {
  /** `DAILY_FOCUS_ASSISTANT=claude` or `codex`; null means off, which is the default. */
  agent: AssistantAgent | null;
  /** The CLI binary. Overridable for the reason `ghPath` is. */
  binPath: string;
  /**
   * Model and effort, passed through to the CLI untouched. Null means no flag,
   * which leaves the CLI on whatever the user configured in it: the zero-config
   * case, and usually the right one.
   */
  model: string | null;
  effort: string | null;
  /**
   * Tool permissions handed to Claude Code, in its own `--allowedTools` syntax.
   * The assistant runs with prompts disabled, so a tool not on this list is
   * denied outright. The default covers the two CLIs the boards already lean on,
   * fetching a page, and the claude.ai Gmail connector, which is how a draft
   * reaches the thread.
   * Codex has no equivalent; see `codex.ts` for what it is held to instead.
   */
  tools: readonly string[];
  /**
   * `DAILY_FOCUS_ASSISTANT_COMPUTER_USE`: whether Codex may keep the plugins that
   * act in the user's apps and browser. Off by default. Claude Code ignores it;
   * its tool list decides.
   */
  computerUse: boolean;
  /**
   * `DAILY_FOCUS_ASSISTANT_AUTO`: whether the dashboard asks on its own about
   * pull requests waiting on the user (see `autoask.ts`). Off by default: it
   * spends the CLI's usage without anyone pressing anything.
   */
  auto: boolean;
  /** `DAILY_FOCUS_ASSISTANT_AUTO_LIMIT`: how many turns it may start on its own a day. */
  autoLimit: number;
  /**
   * `DAILY_FOCUS_DONE_CHECK_LIMIT`: how many done checks may start on their own
   * a day, behind the same switch as `auto` (see `donecheck.ts`). Its own count,
   * since a check is a longer read at a higher effort than an answer ahead.
   */
  doneCheckLimit: number;
}

/** A local time of day, as `DAILY_FOCUS_AGENT_AT` gives it. */
export interface TimeOfDay {
  hour: number;
  minute: number;
}

/**
 * How the dashboard runs the morning agent: on its own clock each scheduled
 * morning, and by hand when the user asks for a fresh brief. See `agent.ts`.
 *
 * The same agent either way, on the same wrapper prompt, in the store. Its
 * settings are its own rather than borrowed from the assistant's: the brief is
 * typically written by another CLI, another model and at another effort than a
 * quick answer about one row.
 */
export interface AgentRunConfig {
  /** `DAILY_FOCUS_AGENT=codex` or `claude`; null means off, which is the default. */
  cli: CliName | null;
  /**
   * The local time the dashboard starts the agent on each scheduled day: 07:00
   * unless `DAILY_FOCUS_AGENT_AT` says otherwise. Null when that is `off`, which
   * leaves runs to the refresh icon, or when the agent is off.
   */
  at: TimeOfDay | null;
  /** The CLI binary. Overridable for the reason `ghPath` is. */
  binPath: string;
  /** Passed through untouched, as the assistant's are. Null means no flag. */
  model: string | null;
  effort: string | null;
  /**
   * Tool permissions handed to Claude Code for reaching its sources, as for the
   * assistant. Writing the brief is not on this list: `briefWritingTools` is
   * added by the runner for a run and withheld for a follow-up question, so a
   * chat about a finished brief cannot rewrite it. Codex ignores this; its
   * sandbox, confined to the store, and the connector rules in `codex.ts` are
   * the policy.
   */
  tools: readonly string[];
  /**
   * Whether the agent searches the mail account's Trash as well. Off by default:
   * deleted mail is mail the user finished with. The agent learns it from
   * `agentSettingsFile`, never from the wrapper prompt.
   */
  searchTrash: boolean;
}

/**
 * Everything the dashboard is configured with. The store's `settings.json`, which
 * the settings page writes, holds all of it but where the store is and how the
 * server listens, which come from the environment or the flags that set it; see
 * `env.ts`. Under it comes the organization setup the user adopted, if any, and
 * under that the defaults, each of which suits most people.
 */
export interface Config {
  profile: Profile;
  /** Directory holding items.json and actions.jsonl. */
  dataDir: string;
  /**
   * Where the CLIs Daily Focus fetched for the user live: one folder in the data
   * folder, beside the stores, which both profiles share. See `tools.ts`.
   */
  toolsDir: string;
  itemsFile: string;
  actionsFile: string;
  /** The standing objective, in the user's words, saved from the dashboard or by hand. */
  focusFile: string;
  /** The store's own settings, written by the settings page. See `env.ts`. */
  settingsFile: string;
  /**
   * The source list the briefing agent reads: which calendars, which account, which
   * recurring documents. The user's words, saved from the dashboard's editor. The
   * server reads it only for that editor and the setup check; it never goes into
   * the state every tab is sent.
   */
  sourcesFile: string;
  /**
   * The morning prompt, and the payload schema it validates against. Both are
   * authored in this repo and linked into the store each time the dashboard starts,
   * so the briefing agent needs nothing outside its own directory — see
   * `prompts/README.md` and `links.ts`. The server never opens either.
   */
  promptFile: string;
  /** The prompt in this repo that `promptFile` links to, chosen by the profile. */
  promptSource: string;
  schemaFile: string;
  /** The schema in this repo that `schemaFile` links to. */
  schemaSource: string;
  /**
   * The copies the dashboard makes in place of those links on Windows, by hash.
   * See `links.ts`.
   */
  copiesFile: string;
  /** Dated snapshots of past briefs, written by the server. */
  archiveDir: string;
  port: number;
  host: string;
  /**
   * Whether the agenda looks for free windows and counts focus time left. That
   * needs a start and end to the day, which an evening at home does not have, so
   * the personal profile defaults to off: events only, no "Free · 5 h" rows.
   */
  freeWindows: boolean;
  /** Local hour the working day starts, for free-window detection. */
  workStartHour: number;
  workEndHour: number;
  /** A gap this long or longer counts as a focus window. */
  minFreeWindowMinutes: number;
  /** Scheduled hours before a refresh is expected, followed by a 45-minute grace period. */
  staleAfterHours: number;
  /**
   * Weekdays the dashboard starts the briefing agent on, 0 = Sunday. Null means
   * Mon–Fri, which `schedule.ts` fills in so the audit can say it was assumed.
   */
  agentDays: readonly Weekday[] | null;
  /** The live pull request board. */
  github: GitHubConfig;
  /** Where prs.json lives: the board's last good fetch, written by the server. */
  pullsFile: string;
  /** The live agenda. */
  calendar: CalendarConfig;
  /**
   * Where an older Daily Focus kept its last calendar read. Removed at start:
   * the read is kept in memory now, out of the morning agent's folder.
   */
  calendarFile: string;
  /** The calendar accounts connected off a Mac: who each is, and its sealed sign-in. */
  calendarAccountsFile: string;
  /** The Jira ticket board. */
  jira: JiraConfig;
  /** Where tickets.json lives: the board's last good read, written by the server. */
  ticketsFile: string;
  /** Where timezone.json lives: the zone the browser last reported; see `zone.ts`. */
  timeZoneFile: string;
  /** The on-demand assistant. */
  assistant: AssistantConfig;
  /** Append-only record of every assistant turn, written by the server. */
  assistantLogFile: string;
  /**
   * The assistant's working directory: an empty directory inside the store. It
   * gets no checkout on purpose. Anything that needs one is a job for a real
   * coding session, and running here with nothing to edit is what makes the
   * boundary a property of the process rather than a line in a prompt.
   */
  assistantDir: string;
  /**
   * The assistant's instructions, linked into the store as the morning prompt is.
   * Unlike that one, the server does open this: it is the server that starts the
   * assistant, so it is the server that hands over the text.
   * `assistantPromptSource` is the copy in this repo it falls back to when the
   * link is missing.
   */
  assistantPromptFile: string;
  assistantPromptSource: string;
  /**
   * Append-only record of every done check: what was checked, when, and the
   * verdict or why there is none. Written by the server alone. See `donecheck.ts`.
   */
  doneCheckLogFile: string;
  /**
   * What the done check is told, read from this copy of the package as setup's
   * prompt is: only the server starts it, so nothing in the store names it.
   */
  doneCheckPromptSource: string;
  /** The morning agent, when the dashboard starts it by hand. */
  agent: AgentRunConfig;
  /** Append-only record of every run the dashboard started, written by the server. */
  agentLogFile: string;
  /**
   * The settings the agent itself reads, written by the runner before each run so
   * the store holds everything a run depends on. See `agentSettings` in `agent.ts`.
   */
  agentSettingsFile: string;
  /**
   * The setup screen's progress: each answer, and what the CLI proposed for each
   * question. Written by the dashboard alone, and kept after setup finishes as
   * the record that it did. See `onboarding.ts`.
   */
  onboardingFile: string;
  /** Where setup's CLI sessions run: an empty directory, as the assistant's is, since they only read. */
  onboardingDir: string;
  /**
   * The organization setup the user adopted, and the ones they put off: written
   * by the dashboard alone, from a click. Its settings come under the store's
   * own (`env.ts`). See `organization.ts`.
   */
  organizationFile: string;
  /** The files that setup pinned, each run only at the hash the user approved. */
  organizationDir: string;
  /**
   * What setup's CLI sessions are told, read from this copy of the package
   * rather than linked into the store: they start from the setup screen, which
   * this server draws, and nothing else ever reads it.
   */
  onboardingPromptSource: string;
}

function intSetting(name: string, fallback: number, values: SettingValues): number {
  const raw = values[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`${name} must be a number, got ${JSON.stringify(raw)}`);
  }
  return n;
}

/**
 * A whole number within a range, or a startup error naming the setting. The
 * settings page checks a change by building the config from it, so a bound here
 * is also what keeps an unusable value from being saved there.
 */
function boundedSetting(name: string, fallback: number, min: number, max: number, values: SettingValues): number {
  const n = intSetting(name, fallback, values);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(values[name])}`);
  }
  return n;
}

/**
 * A comma-separated list, trimmed, empties and duplicates dropped.
 *
 * Commas only, unlike `listSetting`: GitHub check names contain spaces often enough
 * that splitting on whitespace would turn one name into three that match nothing.
 */
function nameListSetting(name: string, values: SettingValues): string[] {
  const raw = values[name];
  if (raw === undefined) return [];
  const names: string[] = [];
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (trimmed !== '' && !names.includes(trimmed)) names.push(trimmed);
  }
  return names;
}

/** A comma- or whitespace-separated list, trimmed, empties dropped. */
function listSetting(name: string, values: SettingValues): string[] {
  const raw = values[name];
  if (raw === undefined) return [];
  return raw
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

/**
 * Turn the scope list into search qualifiers.
 *
 * An entry with a slash is a repository, anything else an organisation (or a
 * user, which GitHub's `org:` qualifier also accepts). Entries already written as
 * qualifiers pass through, so `org:acme` and `acme` mean the same thing.
 */
export function parseScope(entries: readonly string[]): string[] {
  const qualifiers: string[] = [];
  for (const entry of entries) {
    const bare = entry.replace(/^(org|repo|user):/i, '');
    if (bare === '') continue;
    const qualifier = bare.includes('/') ? `repo:${bare}` : `org:${bare}`;
    if (!qualifiers.includes(qualifier)) qualifiers.push(qualifier);
  }
  return qualifiers;
}

/**
 * The wording one widely used gate gives its title when approvals are all it
 * still wants: "1 pending: 2 approvals missing", or "2 approvals missing". A
 * title with anything else in its list ("2 issues: unsigned commits, 2 approvals
 * missing") doesn't match, and stays with the gate.
 */
export const DEFAULT_MERGE_GATE_REVIEWS = String.raw`(\d+ [a-z]+: )?\d+ approvals? missing`;

/**
 * A gate-title pattern as the board matches it: the whole title, ignoring case.
 *
 * Compiled on its own before it is anchored, because only a pattern that stands
 * alone has balanced parentheses: `a)|(b` would otherwise escape the anchors and
 * match inside any title.
 */
export function mergeGateReviewPattern(source: string): RegExp {
  new RegExp(source);
  return new RegExp(`^(?:${source})$`, 'i');
}

/** `DEFAULT_MERGE_GATE_REVIEWS` when unset or empty; `off` reads no gate's title. */
function gateReviewsSetting(name: string, values: SettingValues): RegExp | null {
  const raw = stringSetting(name, '', values);
  if (raw === '') return mergeGateReviewPattern(DEFAULT_MERGE_GATE_REVIEWS);
  if (raw.toLowerCase() === 'off') return null;
  try {
    return mergeGateReviewPattern(raw);
  } catch (error) {
    throw new Error(`${name} must be a regular expression, or off: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** An on/off switch; unset or empty means `fallback`. */
function flagSetting(name: string, fallback: boolean, values: SettingValues): boolean {
  const flag = (values[name] ?? '').trim().toLowerCase();
  if (flag === '') return fallback;
  return !['off', 'false', '0', 'no'].includes(flag);
}

function gitHubConfig(values: SettingValues): GitHubConfig {
  const pollMinutes = intSetting('DAILY_FOCUS_GITHUB_POLL_MINUTES', 5, values);
  if (pollMinutes < 1) {
    throw new Error(`DAILY_FOCUS_GITHUB_POLL_MINUTES must be at least 1, got ${pollMinutes}`);
  }
  return {
    enabled: flagSetting('DAILY_FOCUS_GITHUB', true, values),
    accounts: listSetting('DAILY_FOCUS_GITHUB_ACCOUNTS', values),
    scope: parseScope(listSetting('DAILY_FOCUS_GITHUB_SCOPE', values)),
    mergeGateChecks: nameListSetting('DAILY_FOCUS_GITHUB_MERGE_GATE_CHECKS', values),
    mergeGateReviews: gateReviewsSetting('DAILY_FOCUS_GITHUB_MERGE_GATE_REVIEWS', values),
    pollMinutes,
    ghPath: expandHome((values.DAILY_FOCUS_GH ?? '').trim() || 'gh'),
    // A path, `~` and all, or a name to look for on PATH; empty is none.
    mergeHelper: stringSetting('DAILY_FOCUS_MERGE_HELPER', '', values) ? expandHome(stringSetting('DAILY_FOCUS_MERGE_HELPER', '', values)) : null,
  };
}

function calendarConfig(values: SettingValues): CalendarConfig {
  const pollMinutes = intSetting('DAILY_FOCUS_CALENDAR_POLL_MINUTES', 5, values);
  if (pollMinutes < 1) {
    throw new Error(`DAILY_FOCUS_CALENDAR_POLL_MINUTES must be at least 1, got ${pollMinutes}`);
  }
  return {
    enabled: flagSetting('DAILY_FOCUS_CALENDAR', true, values),
    // Commas only, as for merge gate checks: calendar names contain spaces.
    names: nameListSetting('DAILY_FOCUS_CALENDARS', values),
    addresses: nameListSetting('DAILY_FOCUS_CALENDAR_ADDRESSES', values),
    pollMinutes,
    // What the user set, then the helper the Mac app carries, then the one
    // `daily-focus build-calendar` installs, then a checkout's own build.
    appPath: expandHome(
      (values.DAILY_FOCUS_CALENDAR_APP ?? '').trim() ||
        [APP_CALENDAR_APP, USER_CALENDAR_APP].find((path): path is string => path !== null && existsSync(path)) ||
        resolve(import.meta.dirname, '..', 'tools/dfcal/build/Daily Focus Calendar.app'),
    ),
  };
}

function jiraConfig(values: SettingValues, profile: Profile): JiraConfig {
  // Fifteen rather than the boards' five: status hygiene is never urgent, and
  // three searches a poll is a cost worth paying three times less often.
  const pollMinutes = intSetting('DAILY_FOCUS_JIRA_POLL_MINUTES', 15, values);
  if (pollMinutes < 1) {
    throw new Error(`DAILY_FOCUS_JIRA_POLL_MINUTES must be at least 1, got ${pollMinutes}`);
  }
  return {
    enabled: flagSetting('DAILY_FOCUS_JIRA', profile === 'work', values),
    projects: listSetting('DAILY_FOCUS_JIRA_PROJECTS', values),
    // Commas only, as for merge gate checks and calendars: status names contain
    // spaces almost by default — "In Review", "Waiting for customer".
    holdStatuses: nameListSetting('DAILY_FOCUS_JIRA_HOLD_STATUSES', values),
    inProgressStatuses: nameListSetting('DAILY_FOCUS_JIRA_IN_PROGRESS_STATUSES', values),
    pollMinutes,
    // Tolerates a pasted URL, since that is what is on screen when someone goes
    // looking for their site's name.
    site: stringSetting('DAILY_FOCUS_JIRA_SITE', '', values).replace(/^https?:\/\//i, '').replace(/\/.*$/, '') || null,
    acliPath: expandHome((values.DAILY_FOCUS_ACLI ?? '').trim() || 'acli'),
  };
}

/**
 * `off`, or one of the CLIs. Anything else throws: read as off, a typo would
 * quietly remove the assistant and nothing would say why.
 */
function cliSetting(name: string, values: SettingValues): CliName | null {
  const raw = stringSetting(name, 'off', values).toLowerCase();
  if (['off', 'false', '0', 'no', 'none'].includes(raw)) return null;
  if (!(CLI_NAMES as readonly string[]).includes(raw)) {
    throw new Error(`${name} must be off or one of ${CLI_NAMES.join(', ')}, got ${JSON.stringify(raw)}`);
  }
  return raw as CliName;
}

function assistantConfig(values: SettingValues): AssistantConfig {
  const agent = cliSetting('DAILY_FOCUS_ASSISTANT', values);
  // Commas only: a Claude Code permission rule has a space in it, `Bash(gh *)`.
  const tools = nameListSetting('DAILY_FOCUS_ASSISTANT_TOOLS', values);
  return {
    agent,
    binPath: expandHome((values.DAILY_FOCUS_ASSISTANT_BIN ?? '').trim() || (agent ?? 'claude')),
    model: stringSetting('DAILY_FOCUS_ASSISTANT_MODEL', '', values) || null,
    effort: stringSetting('DAILY_FOCUS_ASSISTANT_EFFORT', '', values) || null,
    tools: tools.length > 0 ? tools : DEFAULT_ASSISTANT_TOOLS,
    computerUse: flagSetting('DAILY_FOCUS_ASSISTANT_COMPUTER_USE', false, values),
    auto: flagSetting('DAILY_FOCUS_ASSISTANT_AUTO', false, values),
    autoLimit: boundedSetting('DAILY_FOCUS_ASSISTANT_AUTO_LIMIT', 10, 1, 100, values),
    doneCheckLimit: boundedSetting('DAILY_FOCUS_DONE_CHECK_LIMIT', 50, 1, 500, values),
  };
}

/**
 * What the assistant may reach for when nobody is there to answer a prompt: the
 * GitHub and Atlassian CLIs, fetching a page, and the Gmail connector for drafts.
 * Broader than the assistant needs: both CLIs can write, and the whole connector
 * includes sending. Its prompt forbids both, and narrowing the list is left to
 * the user; the README shows the Gmail tools a narrower list would name.
 */
export const DEFAULT_ASSISTANT_TOOLS: readonly string[] = ['Bash(gh *)', 'Bash(acli *)', 'WebFetch', 'mcp__claude_ai_Gmail'];

/**
 * What the morning agent may reach its sources with under Claude Code, unless
 * `DAILY_FOCUS_AGENT_TOOLS` says otherwise: the two CLIs, fetching a page, and
 * Gmail. Its other sources — calendar, chat, documents — are whichever
 * connectors the user has, under names only they know, so they are added by
 * setting the list.
 */
export const DEFAULT_AGENT_TOOLS: readonly string[] = ['Bash(gh *)', 'Bash(acli *)', 'WebFetch', 'mcp__claude_ai_Gmail'];

/**
 * What the morning agent may always do, whatever the list says, since a brief
 * can't be written without it: write `items.json`, directly or by way of a
 * temporary sibling and a rename, and nothing else in the store. The prompt and
 * schema are symlinks out of the store into this repo, so reading them is allowed
 * where they actually live as well.
 *
 * Writes are `Edit` rules: Claude Code applies those to every tool that writes a
 * file, the Write tool included, while a path in a `Write` rule matches nothing.
 * Under `Write(./items.json)`, a run that wrote `items.json` with the Write tool,
 * as Claude Code on Windows did, was refused and left no brief.
 */
export function briefWritingTools(): string[] {
  const repo = resolve(import.meta.dirname, '..');
  return [
    // `//` anchors a rule at the filesystem root; the path supplies one slash.
    `Read(/${repo}/prompts/**)`,
    `Read(/${repo}/schema/**)`,
    'Edit(./items.json)',
    'Edit(./items.json.*)',
    'Bash(mv items.json.* items.json)',
  ];
}

/** When the dashboard starts the agent unless told otherwise. */
export const DEFAULT_AGENT_AT: TimeOfDay = { hour: 7, minute: 0 };

function agentConfig(values: SettingValues): AgentRunConfig {
  const cli = cliSetting('DAILY_FOCUS_AGENT', values);
  const at = timeOfDaySetting('DAILY_FOCUS_AGENT_AT', values);
  // A time set by hand with no CLI would be a schedule that never fires, and
  // nothing on screen would say so. Refuse it at startup instead.
  if (at && !cli && stringSetting('DAILY_FOCUS_AGENT_AT', '', values) !== '') {
    throw new Error('DAILY_FOCUS_AGENT_AT needs DAILY_FOCUS_AGENT set to codex or claude');
  }
  // Commas only, for the reason the assistant's list gives.
  const tools = nameListSetting('DAILY_FOCUS_AGENT_TOOLS', values);
  return {
    cli,
    at: cli ? at : null,
    binPath: expandHome((values.DAILY_FOCUS_AGENT_BIN ?? '').trim() || (cli ?? 'codex')),
    model: stringSetting('DAILY_FOCUS_AGENT_MODEL', '', values) || null,
    effort: stringSetting('DAILY_FOCUS_AGENT_EFFORT', '', values) || null,
    tools: tools.length > 0 ? tools : DEFAULT_AGENT_TOOLS,
    searchTrash: flagSetting('DAILY_FOCUS_AGENT_SEARCH_TRASH', false, values),
  };
}

/** `06:30`, `6:30` or `18:00`, local time. Unset is 07:00; `off` leaves runs to the refresh icon. */
function timeOfDaySetting(name: string, values: SettingValues): TimeOfDay | null {
  const raw = stringSetting(name, '', values).toLowerCase();
  if (raw === '') return DEFAULT_AGENT_AT;
  if (['off', 'false', '0', 'no', 'none', 'never'].includes(raw)) return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (!match) throw new Error(`${name} must be a 24-hour time such as 06:30, or off, got ${JSON.stringify(raw)}`);
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/**
 * The days the agent runs, cron-numbered: `1-5`, `0-4`, `0,6`.
 *
 * Unset is not the same as "every day" — it means Mon–Fri, left to `schedule.ts`
 * to fill in. A bad spec throws at startup rather than being silently read as
 * Mon–Fri, since a wrong schedule makes the staleness banner lie.
 */
function weekdaysSetting(name: string, values: SettingValues): readonly Weekday[] | null {
  const raw = values[name];
  if (raw === undefined || raw.trim() === '') return null;
  try {
    return parseWeekdays(raw);
  } catch (error) {
    throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A string knob; an empty value means the default, as it does for numbers. */
function stringSetting(name: string, fallback: string, values: SettingValues): string {
  const raw = values[name];
  return raw === undefined || raw.trim() === '' ? fallback : raw.trim();
}

/** The working day's hours, which have to be hours of one day, in order. */
function workingDay(values: SettingValues): { workStartHour: number; workEndHour: number } {
  const workStartHour = boundedSetting('DAILY_FOCUS_WORK_START', 9, 0, 23, values);
  const workEndHour = boundedSetting('DAILY_FOCUS_WORK_END', 17, 1, 24, values);
  if (workEndHour <= workStartHour) {
    throw new Error(`DAILY_FOCUS_WORK_END (${workEndHour}) must be later than DAILY_FOCUS_WORK_START (${workStartHour})`);
  }
  return { workStartHour, workEndHour };
}

/** An unknown profile throws: read as `work`, it would quietly poll work accounts. */
function profileSetting(values: SettingValues): Profile {
  const raw = stringSetting('DAILY_FOCUS_PROFILE', 'work', values).toLowerCase();
  if (!(PROFILES as readonly string[]).includes(raw)) {
    throw new Error(`DAILY_FOCUS_PROFILE must be one of ${PROFILES.join(', ')}, got ${JSON.stringify(raw)}`);
  }
  return raw as Profile;
}

/**
 * Build the config. With no argument it reads the launch settings from the
 * environment and the rest from the store's settings; tests pass an explicit
 * object and touch neither.
 *
 * `DAILY_FOCUS_DATA` here is the store itself, which `layerSettings` puts in
 * place of the data folder the dashboard was given. Without one, it is the
 * profile's folder in the default data folder.
 */
export function loadConfig(values: SettingValues = loadSettings()): Config {
  const profile = profileSetting(values);
  const dataDir = expandHome(stringSetting('DAILY_FOCUS_DATA', `${DEFAULT_DATA_DIR}/${profile}`, values));
  return {
    profile,
    dataDir,
    // The data folder holds the stores, a folder per profile; a store from before
    // the folders is the data folder itself, until it is moved.
    toolsDir: resolve((PROFILES as readonly string[]).includes(basename(dataDir)) ? dirname(dataDir) : dataDir, TOOLS_FOLDER),
    itemsFile: resolve(dataDir, 'items.json'),
    actionsFile: resolve(dataDir, 'actions.jsonl'),
    focusFile: resolve(dataDir, 'focus.md'),
    settingsFile: resolve(dataDir, SETTINGS_FILE),
    sourcesFile: resolve(dataDir, 'sources.md'),
    promptFile: resolve(dataDir, 'prompt.md'),
    promptSource: resolve(import.meta.dirname, '..', 'prompts', `morning-brief-${profile}.md`),
    schemaFile: resolve(dataDir, 'items.schema.json'),
    schemaSource: resolve(import.meta.dirname, '..', 'schema', 'items.schema.json'),
    copiesFile: resolve(dataDir, 'copies.json'),
    archiveDir: resolve(dataDir, 'archive'),
    pullsFile: resolve(dataDir, 'prs.json'),
    calendarFile: resolve(dataDir, 'calendar.json'),
    calendarAccountsFile: resolve(dataDir, 'calendar-accounts.json'),
    ticketsFile: resolve(dataDir, 'tickets.json'),
    timeZoneFile: resolve(dataDir, 'timezone.json'),
    port: boundedSetting('DAILY_FOCUS_PORT', 4321, 0, 65535, values),
    host: stringSetting('DAILY_FOCUS_HOST', '127.0.0.1', values),
    freeWindows: flagSetting('DAILY_FOCUS_FREE_WINDOWS', profile !== 'personal', values),
    ...workingDay(values),
    minFreeWindowMinutes: boundedSetting('DAILY_FOCUS_MIN_FREE_WINDOW', 45, 1, 24 * 60, values),
    staleAfterHours: boundedSetting('DAILY_FOCUS_STALE_AFTER_HOURS', 24, 1, 24 * 30, values),
    agentDays: weekdaysSetting('DAILY_FOCUS_AGENT_DAYS', values),
    github: gitHubConfig(values),
    calendar: calendarConfig(values),
    jira: jiraConfig(values, profile),
    assistant: assistantConfig(values),
    assistantLogFile: resolve(dataDir, 'assistant.jsonl'),
    assistantDir: resolve(dataDir, 'assistant'),
    assistantPromptFile: resolve(dataDir, 'assistant.md'),
    assistantPromptSource: resolve(import.meta.dirname, '..', 'prompts', 'assistant.md'),
    doneCheckLogFile: resolve(dataDir, 'donecheck.jsonl'),
    doneCheckPromptSource: resolve(import.meta.dirname, '..', 'prompts', 'done-check.md'),
    agent: agentConfig(values),
    agentLogFile: resolve(dataDir, 'agent.jsonl'),
    agentSettingsFile: resolve(dataDir, 'agent-settings.json'),
    onboardingFile: resolve(dataDir, 'onboarding.json'),
    onboardingDir: resolve(dataDir, 'onboarding'),
    organizationFile: resolve(dataDir, ORGANIZATION_FILE),
    organizationDir: resolve(dataDir, ORGANIZATION_FOLDER),
    onboardingPromptSource: resolve(import.meta.dirname, '..', 'prompts', 'onboarding.md'),
  };
}
