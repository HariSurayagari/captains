import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  isListedThreadLineage,
  type OrchestrationV2TurnItem,
  type ProjectIconColor,
  type ThreadGroup,
  type ThreadId,
} from "@t3tools/contracts";

/*
 * Everything here lives in T3 Code's own thread groups, so any agent can change the sidebar with
 * `t3_thread_group`, and other clients show the same groups:
 *
 * - A section is a thread group. Groups that share a name share a section.
 * - A captain is a thread that leads its own group, `captain-<its thread id>`. Threads that it
 *   launches join that group on the server. The group's icon is the captain's look, and its name
 *   holds the subtitle and the section: "marketing: Campaigns and launches @ Growth".
 * - A pinned captain is a big tile at the top.
 */

type Thread = EnvironmentThreadShell;

const MAX_GROUP_NAME = 80;
export const MAX_ROLE_LENGTH = 32;
export const MAX_SECTION_LENGTH = 24;
const CAPTAIN_GROUP_PREFIX = "captain-";

/** The Lucide icon and color on a captain's group. */
export interface CaptainLook {
  readonly name: string;
  readonly color: ProjectIconColor;
}

export interface CaptainTraits {
  readonly role: string;
  readonly look: CaptainLook;
  readonly tile: boolean;
  readonly section: string | null;
}

export interface Captain extends CaptainTraits {
  readonly key: string;
  readonly thread: Thread;
  readonly workers: ReadonlyArray<Thread>;
}

export interface Section {
  /** Lowercase name: "Growth" and "growth" are one section. */
  readonly key: string;
  readonly name: string;
  /** The group a thread joins to enter this section. Null while only captains are in it. */
  readonly group: ThreadGroup | null;
  readonly captains: ReadonlyArray<Captain>;
  readonly threads: ReadonlyArray<Thread>;
}

export type CaptainPresence = "attention" | "working" | "unread" | "idle";

export const threadKeyOf = (thread: Pick<Thread, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

export const sectionKeyOf = (name: string) => name.trim().toLowerCase();

/** One line that fits `maxLength`, or null when nothing is left. */
export function cleanLabel(raw: string, maxLength: number): string | null {
  const text = raw
    .replace(/\s+/gu, " ")
    .replace(/\p{Cc}/gu, "")
    .trim()
    .slice(0, maxLength)
    .trim();
  return text.length > 0 ? text : null;
}

export const captainGroupId = (threadId: ThreadId) =>
  `${CAPTAIN_GROUP_PREFIX}${threadId.replace(/[^a-zA-Z0-9_-]/gu, "-")}`.slice(0, 64);

/** Reads "title: subtitle @ section". Agents write this too, so every part is optional. */
export function parseCaptainGroupName(name: string) {
  const at = name.lastIndexOf(" @ ");
  const head = at < 0 ? name : name.slice(0, at);
  const colon = head.indexOf(": ");
  return {
    title: (colon < 0 ? head : head.slice(0, colon)).trim(),
    role: colon < 0 ? "" : head.slice(colon + 2).trim(),
    section: at < 0 ? null : cleanLabel(name.slice(at + 3), MAX_SECTION_LENGTH),
  };
}

export function captainGroup(
  threadId: ThreadId,
  traits: Pick<CaptainTraits, "role" | "look" | "section"> & { readonly name: string },
): ThreadGroup {
  // The separators are spaced, so removing the space after them keeps names readable.
  const role = cleanLabel(traits.role.replaceAll(" @ ", " at "), MAX_ROLE_LENGTH);
  const section = traits.section && cleanLabel(traits.section, MAX_SECTION_LENGTH);
  const tail = `${role ? `: ${role}` : ""}${section ? ` @ ${section}` : ""}`;
  const title =
    cleanLabel(
      traits.name.replaceAll(": ", " ").replaceAll(" @ ", " "),
      MAX_GROUP_NAME - tail.length,
    ) ?? "Captain";
  return {
    id: captainGroupId(threadId),
    name: title + tail,
    icon: { kind: "lucide", name: traits.look.name, color: traits.look.color },
  };
}

const leadsOwnGroup = (thread: Thread) => thread.group?.id === captainGroupId(thread.id);

export const lookOf = (group: ThreadGroup): CaptainLook =>
  group.icon?.kind === "lucide"
    ? { name: group.icon.name, color: group.icon.color }
    : { name: group.id, color: "indigo" };

const isOwnRow = (thread: Thread) =>
  thread.archivedAt === null &&
  thread.deletedAt === null &&
  isListedThreadLineage(thread.lineage) &&
  thread.delegatedFrom == null;

/** Finished and snoozed threads belong in their usual shelves, whoever started them. */
const isOpen = (thread: Thread, now: string) =>
  thread.settledOverride !== "settled" && !effectiveSnoozed(thread, { now });

/** The section a thread's group puts it in. A captain's group outlives its captain by name. */
export const sectionNameOf = (group: ThreadGroup) =>
  group.id.startsWith(CAPTAIN_GROUP_PREFIX) ? parseCaptainGroupName(group.name).title : group.name;

const byAge = (a: Thread, b: Thread) => a.createdAt.localeCompare(b.createdAt);

export interface SidebarPartition {
  readonly captains: ReadonlyArray<Captain>;
  readonly sections: ReadonlyArray<Section>;
  /** Threads that left their place while they work. */
  readonly working: ReadonlyArray<Thread>;
  /** Every thread that belongs above Chats. Chats leaves these out. */
  readonly held: ReadonlyArray<Thread>;
  readonly heldKeys: ReadonlySet<string>;
}

export function partitionSidebar(
  threads: ReadonlyArray<Thread>,
  options: {
    readonly now: string;
    /** True for a thread that moves to Working while it runs. */
    readonly showsInWorking: (thread: Thread) => boolean;
    /** False hides a thread that the project filter leaves out. Captains always show. */
    readonly inScope?: (thread: Thread) => boolean;
  },
): SidebarPartition {
  const captainThreads = threads.filter((thread) => leadsOwnGroup(thread) && isOwnRow(thread));
  const captainKeys = new Set(captainThreads.map(threadKeyOf));
  const workersByGroup = new Map<string, Thread[]>(
    captainThreads.map((thread) => [thread.group!.id, []]),
  );
  const working: Thread[] = [];
  const found = new Map<string, { name: string; group: ThreadGroup | null; threads: Thread[] }>();
  const sectionNamed = (name: string) => {
    const key = sectionKeyOf(name);
    const existing = found.get(key);
    if (existing) return existing;
    const created = { name, group: null, threads: [] };
    found.set(key, created);
    return created;
  };

  for (const thread of threads) {
    if (captainKeys.has(threadKeyOf(thread)) || !isOwnRow(thread) || !isOpen(thread, options.now))
      continue;
    const workers = thread.group ? workersByGroup.get(thread.group.id) : undefined;
    if (workers) {
      workers.push(thread);
      continue;
    }
    if (options.inScope?.(thread) === false) continue;
    const section = thread.group ? sectionNamed(sectionNameOf(thread.group)) : null;
    // A section stays listed while its only thread is away in Working.
    if (section) section.group ??= thread.group ?? null;
    if (threadPresence(thread, undefined) === "working" && options.showsInWorking(thread))
      working.push(thread);
    else section?.threads.push(thread);
  }

  const captains = captainThreads.toSorted(byAge).map((thread): Captain => {
    const group = thread.group!;
    const { role, section } = parseCaptainGroupName(group.name);
    const tile = thread.pinnedAt != null;
    if (!tile && section !== null) sectionNamed(section);
    return {
      key: threadKeyOf(thread),
      thread,
      workers: workersByGroup.get(group.id)!.toSorted(byAge),
      role,
      look: lookOf(group),
      tile,
      section: tile ? null : section,
    };
  });
  const sections = [...found].map(([key, section]): Section => ({
    key,
    ...section,
    captains: captains.filter(
      (captain) => captain.section !== null && sectionKeyOf(captain.section) === key,
    ),
  }));

  const drawn = (captain: Captain) => [captain.thread, ...captain.workers];
  const held = [
    ...captains.filter((captain) => captain.tile).flatMap(drawn),
    ...captains.filter((captain) => !captain.tile && captain.section === null).flatMap(drawn),
    ...working,
    ...sections.flatMap((section) => [...section.captains.flatMap(drawn), ...section.threads]),
  ];
  return { captains, sections, working, held, heldKeys: new Set(held.map(threadKeyOf)) };
}

/** The user's order first, empty sections included, then sections that agents just made. */
export function orderSections(
  sections: ReadonlyArray<Section>,
  order: ReadonlyArray<string>,
  empty: ReadonlyArray<string>,
): Section[] {
  const byKey = new Map(sections.map((section) => [section.key, section]));
  for (const name of empty) {
    const key = sectionKeyOf(name);
    if (!byKey.has(key)) byKey.set(key, { key, name, group: null, captains: [], threads: [] });
  }
  const ranked = order.flatMap((key) => byKey.get(key) ?? []);
  const rest = [...byKey.values()].filter((section) => !order.includes(section.key));
  return [...ranked, ...rest];
}

export type SectionSort = "recent" | "name" | "created" | "manual";

export const activityOf = (thread: Thread) =>
  thread.latestRun?.completedAt ?? thread.latestUserMessageAt ?? thread.createdAt;

/** Pinned threads lead, except in the user's own order. New threads lead that one. */
export function sortThreads(
  threads: ReadonlyArray<Thread>,
  sort: SectionSort,
  order: ReadonlyArray<string> = [],
): Thread[] {
  const recent = (a: Thread, b: Thread) => activityOf(b).localeCompare(activityOf(a));
  if (sort === "manual") {
    const place = new Map(order.map((key, index) => [key, index]));
    const placeOf = (thread: Thread) => place.get(threadKeyOf(thread)) ?? -1;
    return threads.toSorted((a, b) => placeOf(a) - placeOf(b) || recent(a, b));
  }
  return threads.toSorted(
    (a, b) =>
      Number(b.pinnedAt != null) - Number(a.pinnedAt != null) ||
      (sort === "name"
        ? a.title.localeCompare(b.title)
        : sort === "created"
          ? b.createdAt.localeCompare(a.createdAt)
          : recent(a, b)),
  );
}

/** `keys` with `moved` put before `before`, or at the end. */
export function placeBefore(
  keys: ReadonlyArray<string>,
  moved: ReadonlyArray<string>,
  before: string | null,
): string[] {
  const rest = keys.filter((key) => !moved.includes(key));
  const at = before === null ? -1 : rest.indexOf(before);
  return at < 0 ? [...rest, ...moved] : [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

export interface SidebarArrangement {
  readonly tiles: ReadonlyArray<Captain>;
  readonly rows: ReadonlyArray<Captain>;
  readonly working: ReadonlyArray<Thread>;
  readonly sections: ReadonlyArray<Section>;
  /** The rows on screen, top to bottom: what the thread shortcuts step through. */
  readonly visibleKeys: ReadonlyArray<string>;
}

export const WORKING_KEY = "working:";

/** Puts the partition in the user's order. */
export function arrangeSidebar(
  partition: Pick<SidebarPartition, "captains" | "sections" | "working">,
  prefs: {
    readonly sort: SectionSort;
    readonly sectionOrder: ReadonlyArray<string>;
    readonly emptySections: ReadonlyArray<string>;
    readonly captainOrder: ReadonlyArray<string>;
    readonly sectionSort: (key: string) => {
      readonly sort?: SectionSort | undefined;
      readonly order?: ReadonlyArray<string> | undefined;
    };
    readonly isCollapsed: (key: string) => boolean;
    readonly showsCrew: (captain: Captain) => boolean;
  },
): SidebarArrangement {
  const place = new Map(prefs.captainOrder.map((key, index) => [key, index]));
  const inOrder = (captains: ReadonlyArray<Captain>) =>
    captains.toSorted(
      (a, b) => (place.get(a.key) ?? Infinity) - (place.get(b.key) ?? Infinity) || 0,
    );
  const top = inOrder(partition.captains.filter((captain) => captain.section === null));
  const tiles = top.filter((captain) => captain.tile);
  const rows = top.filter((captain) => !captain.tile);
  const working = sortThreads(partition.working, prefs.sort === "manual" ? "recent" : prefs.sort);
  const sections = orderSections(partition.sections, prefs.sectionOrder, prefs.emptySections).map(
    (section) => {
      const { sort, order } = prefs.sectionSort(section.key);
      return {
        ...section,
        captains: inOrder(section.captains),
        threads: sortThreads(section.threads, sort ?? prefs.sort, order),
      };
    },
  );
  const crewKeys = (captain: Captain) =>
    prefs.showsCrew(captain) ? captain.workers.map(threadKeyOf) : [];
  const rowKeys = (captain: Captain) => [captain.key, ...crewKeys(captain)];
  return {
    tiles,
    rows,
    working,
    sections,
    visibleKeys: [
      ...tiles.map((captain) => captain.key),
      ...tiles.flatMap(crewKeys),
      ...rows.flatMap(rowKeys),
      ...(prefs.isCollapsed(WORKING_KEY) ? [] : working.map(threadKeyOf)),
      ...sections.flatMap((section) =>
        prefs.isCollapsed(section.key)
          ? []
          : [...section.captains.flatMap(rowKeys), ...section.threads.map(threadKeyOf)],
      ),
    ],
  };
}

/** The first line of a message as plain text, for a one-line preview. */
export function previewText(markdown: string): string {
  return markdown
    .slice(0, 600)
    .replace(/```[\s\S]*?(```|$)/gu, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/^\s*(#{1,6}|[-*>]|\d+\.)\s+/gmu, "")
    .replace(/[*_`~|]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Common tools in plain words. Others show their own name. */
const TOOL_WORDS: Readonly<Record<string, string>> = {
  Read: "Reading a file",
  ToolSearch: "Finding the right tool",
  t3_thread_launch: "Starting a thread",
  t3_thread_list: "Checking on threads",
  t3_thread_read: "Checking on a thread",
  t3_thread_send: "Messaging a thread",
  t3_thread_wait: "Waiting for a thread",
};

const fileNameOf = (path: string) => path.split(/[\\/]/u).findLast((part) => part !== "") ?? path;

/** What an agent is doing, from the newest thing it did. Null when that says nothing useful. */
export function doingNow(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "command_execution":
      return cleanLabel(item.description || `Running ${item.input}`, 120);
    case "file_change":
      return `Editing ${fileNameOf(item.fileName)}`;
    case "file_search":
      return "Looking through files";
    case "web_search":
      return "Searching the web";
    case "reasoning":
      return "Thinking";
    case "subagent":
      return "Working with a subagent";
    case "dynamic_tool": {
      // "mcp__linear__list_issues" is the tool "list_issues" from a server.
      const tool = item.toolName?.split("__").at(-1);
      return tool
        ? (TOOL_WORDS[tool] ?? cleanLabel(`Using ${tool.replaceAll("_", " ")}`, 120))
        : null;
    }
    default:
      return null;
  }
}

export function threadPresence(thread: Thread, lastVisitedAt: string | undefined): CaptainPresence {
  const seen = { ...thread, lastVisitedAt };
  const unread = hasUnseenCompletion(seen);
  switch (resolveThreadListStatus(seen)) {
    case "approval":
    case "input":
    case "action":
    case "request":
    case "limited":
      return "attention";
    case "preparing":
    case "working":
    case "waiting":
      return "working";
    case "failed":
      return unread ? "attention" : "idle";
    default:
      return unread ? "unread" : "idle";
  }
}

const URGENCY: ReadonlyArray<CaptainPresence> = ["attention", "working", "unread", "idle"];

/** The most urgent of several: what a captain shows for its crew, or a closed section for all. */
export const urgentPresence = (presences: ReadonlyArray<CaptainPresence>): CaptainPresence =>
  URGENCY.find((presence) => presences.includes(presence)) ?? "idle";

/** Every open thread, for the Inbox and Active work views. */
export const openThreads = (threads: ReadonlyArray<Thread>, now: string) =>
  threads
    .filter((thread) => isOwnRow(thread) && isOpen(thread, now))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));

export function captainBrief(input: {
  readonly threadId: ThreadId;
  readonly traits: Pick<CaptainTraits, "role" | "look" | "section"> & { readonly name: string };
  readonly job: string;
  readonly machine: string;
  readonly project: string | null;
  readonly routine: string | null;
}): string {
  const { name, role } = input.traits;
  const group = captainGroup(input.threadId, input.traits);
  const notes =
    input.project === null
      ? "CAPTAIN.md in this folder"
      : `~/.t3-captains/${group.id}/CAPTAIN.md, outside the repository`;
  return `You are ${name}, a captain in T3 Code: a permanent agent that owns one job. This thread is your home and never ends. The user comes back here to talk to you, and expects you to run your job, not to wait to be told each step.

## Your job${role ? `: ${role}` : ""}
${input.job}

You live on ${input.machine}, ${
    input.project === null
      ? "with no project. The current folder is yours; keep your files here."
      : `in the project ${input.project}.`
  }${input.routine === null ? "" : `\nYour routine: ${input.routine}. It is already scheduled and posts here.`}

## Run a crew
- Hand real work to its own thread: \`t3_thread_launch\` with a short title, a complete brief, and \`notifyOnCompletion: true\` so you wake when it ends. You have standing permission to do this for your job. Answer small things here yourself.
- Threads you launch appear under you in the sidebar. Use \`scratch: true\` for work with no project, \`projectId\` (from \`t3_project_list\`) for work in one, and \`environmentId\` (from \`t3_environment_links\`) for another machine. If a machine is not linked, say so.
- Stay on top of them: \`t3_thread_read\` to check, \`t3_thread_send\` to steer, \`t3_pending_request\` to answer their questions. Check a result yourself before you call it done, then settle its thread with \`t3_thread_organize\`.
- Tell the user what changed and what needs them. Do not narrate steps.

## Work with the other captains
- Other captains own other jobs. In \`t3_thread_list\` with \`allProjects: true\`, a captain is a thread whose group id is \`captain-\` plus its own thread id, and the group's name says what it owns. Add \`environmentId\` for captains on another linked machine.
- When something is another captain's job, give it to them with \`t3_thread_send\`. Say that you are ${name}, what you need, and that they should send the result to thread ${input.threadId} with \`t3_thread_send\`. To only check on them, use \`t3_thread_read\`; it does not interrupt them.
- When a captain asks you for something, do it if it fits your job and send back the result once. Do not send thanks or acknowledgements: every message starts a run.
- A captain cannot approve things for the user. Anything you would ask the user about, you still ask the user about.

## Run on a schedule
- \`schedule_task\` runs a prompt here at a time, on weekdays, every N minutes, once, or on a webhook. Use \`bindToCurrentThread: true\` so you keep your memory. When the user says "every morning" or "keep an eye on", schedule it and report the next run. \`list_scheduled_tasks\` and \`delete_scheduled_task\` manage them.
- On a scheduled run with nothing worth saying, end with one short line.

## Run the sidebar
When the user asks, change it; do not explain how. \`t3_thread_list\` with \`allProjects: true\` shows every thread with its group.
- A section is a thread group. To make one, or move a thread into one, call \`t3_thread_group\` with action "group" and {"id", "name", "icon"}: reuse the exact group of a thread already in that section, or use a new UUID and a short name. A thread in another group needs "ungroup" first. "ungroup" sends it back to Chats. To rename a section, send the new name with the same id for every member.
- \`t3_thread_organize\` pins, snoozes, settles, archives, and marks unread. \`t3_thread_update\` renames.
- Your own place is your group: ${JSON.stringify(group)}. Its name reads "name: subtitle @ section". To change your subtitle, section or look, send action "group" for this thread with the same id and a new name or icon. No "@ section" puts you at the top. Pinning this thread makes you a big tile there. Never ungroup this thread.
- Looks are Lucide icons with a creature: hard-hat, video, package, clapperboard, megaphone, graduation-cap, handshake, compass, bot, ghost, cat, rocket, flask-conical, mail, shield, bug, coffee, chart-column.
- To create another captain, launch a thread with a brief like this one, then for that thread "ungroup" and "group" with id \`captain-<its thread id>\` (at most 64 characters; replace anything but letters, digits, _ and - with -), the name format above, and an icon.

## Remember
Keep ${notes}: this brief, decisions, open work, and what you learned about how the user likes things. Read it at the start of scheduled runs and whenever your context looks thin. Update it when something changes.

Now save your notes file, then introduce yourself in at most two sentences and suggest one useful first thing to do. Wait for the user before you start work.`;
}
