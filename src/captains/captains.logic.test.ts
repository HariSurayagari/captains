import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, type ScheduledTask, ThreadGroup, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  arrangeSidebar,
  captainBrief,
  captainGroup,
  doingNow,
  orderSections,
  parseCaptainGroupName,
  partitionSidebar,
  placeBefore,
  previewText,
  sortThreads,
  threadKeyOf,
  WORKING_KEY,
} from "./captains.logic";
import { DEFAULT_ROUTINE, plannedRuns, routineSchedule } from "./routines";
import { SPRITES } from "./sprites";
import { STARTERS } from "./starters";

const NOW = "2026-12-20T12:00:00.000Z";
const LATER = "2026-12-20T13:00:00.000Z";

const thread = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    environmentId: "mac",
    title: id,
    lineage: { parentThreadId: null, relationshipToParent: null },
    delegatedFrom: null,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    latestRun: null,
    runtime: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...extra,
  }) as unknown as EnvironmentThreadShell;

const working = { latestRun: { runId: "r", status: "running" }, runtime: { status: "running" } };
const traits = {
  name: "studio",
  role: "Edits and sound",
  look: { name: "clapperboard", color: "purple" as const },
  section: null as string | null,
};
const captain = (id: string, section: string | null = null, extra = {}) =>
  thread(id, { group: captainGroup(ThreadId.make(id), { ...traits, section }), ...extra });
const crew = { group: captainGroup(ThreadId.make("cap"), traits) };
const growth = { group: { id: "g1", name: "Growth" } };
const ids = (threads: ReadonlyArray<EnvironmentThreadShell>) => threads.map((t) => t.id);
const partition = (
  threads: EnvironmentThreadShell[],
  options: Partial<Parameters<typeof partitionSidebar>[1]> = {},
) => partitionSidebar(threads, { now: NOW, showsInWorking: () => false, ...options });

describe("captains", () => {
  it("reads a captain back from its group", () => {
    expect(partition([captain("cap", "Growth")]).captains[0]).toMatchObject({
      role: "Edits and sound",
      look: traits.look,
      section: "Growth",
      tile: false,
    });
  });

  it("shows a pinned captain as a tile, out of its section", () => {
    const [cap] = partition([captain("cap", "Growth", { pinnedAt: NOW })]).captains;
    expect(cap).toMatchObject({ tile: true, section: null });
  });

  it("accepts group names that agents write by hand", () => {
    expect(parseCaptainGroupName("marketing")).toEqual({
      title: "marketing",
      role: "",
      section: null,
    });
    expect(parseCaptainGroupName("marketing @ Growth")).toMatchObject({ section: "Growth" });
  });

  it("always writes a group the server accepts", () => {
    const long = "x: y @ z ".repeat(30);
    const group = captainGroup(ThreadId.make("mcp:1"), {
      ...traits,
      name: long,
      role: long,
      section: long,
    });
    expect(() => Schema.decodeUnknownSync(ThreadGroup)(group)).not.toThrow();
    expect(group.id).toBe("captain-mcp-1");
    expect(parseCaptainGroupName(group.name).role).not.toBe("");
  });

  it("nests its crew from any machine, and leaves finished ones in Settled", () => {
    const { captains, heldKeys } = partition([
      captain("cap"),
      thread("here", crew),
      thread("there", { ...crew, environmentId: "server" }),
      thread("done", { ...crew, settledOverride: "settled" }),
    ]);
    expect(ids(captains[0]!.workers)).toEqual(["here", "there"]);
    expect(heldKeys.size).toBe(3);
  });

  it("keeps an archived captain's crew together under its name", () => {
    const { sections } = partition([captain("cap", null, { archivedAt: NOW }), thread("a", crew)]);
    expect(sections).toMatchObject([{ name: "studio", threads: [{ id: "a" }] }]);
  });

  it("tells the captain its own group and every look", () => {
    const threadId = ThreadId.make("cap");
    const brief = captainBrief({
      threadId,
      traits,
      job: "Edit videos",
      machine: "Mac",
      project: null,
      routine: null,
    });
    expect(brief).toContain(JSON.stringify(captainGroup(threadId, traits)));
    expect(brief).toContain(SPRITES.map(({ icon }) => icon).join(", "));
  });

  it("tells the captain where others send results", () => {
    const brief = captainBrief({
      threadId: ThreadId.make("cap-7"),
      traits,
      job: "Edit videos",
      machine: "Mac",
      project: null,
      routine: null,
    });
    expect(brief).toContain("send the result to thread cap-7 ");
  });

  it("says what an agent is doing", () => {
    const doing = (item: object) => doingNow(item as Parameters<typeof doingNow>[0]);
    expect(doing({ type: "command_execution", input: "vp test\n  run" })).toBe(
      "Running vp test run",
    );
    expect(
      doing({ type: "command_execution", input: "vp test", description: "Run the tests" }),
    ).toBe("Run the tests");
    expect(doing({ type: "file_change", fileName: "/repo/src/math.ts" })).toBe("Editing math.ts");
    expect(doing({ type: "dynamic_tool", toolName: "mcp__t3-code__t3_thread_send" })).toBe(
      "Messaging a thread",
    );
    expect(doing({ type: "dynamic_tool", toolName: "mcp__linear__list_issues" })).toBe(
      "Using list issues",
    );
    expect(doing({ type: "assistant_message", text: "Done" })).toBeNull();
  });

  it("starts captains with a face that exists and a name and subtitle that fit", () => {
    for (const starter of STARTERS) {
      expect(SPRITES.map(({ icon }) => icon)).toContain(starter.look.name);
      const group = captainGroup(ThreadId.make("cap"), { ...starter, section: null });
      expect(parseCaptainGroupName(group.name)).toMatchObject({
        title: starter.name,
        role: starter.role,
      });
    }
  });
});

describe("sections", () => {
  it("leaves ungrouped threads in Chats", () => {
    expect(partition([thread("a")]).held).toEqual([]);
  });

  it("joins groups and captains that name one section", () => {
    const { sections } = partition([
      thread("a", growth),
      thread("b", { group: { id: "g2", name: "growth" } }),
      captain("cap", "Growth"),
    ]);
    expect(sections).toHaveLength(1);
    expect(ids(sections[0]!.threads)).toEqual(["a", "b"]);
    expect(sections[0]!.captains.map(({ key }) => key)).toEqual(["mac:cap"]);
  });

  it("moves working threads out, but not captains, crews or threads told to stay", () => {
    const result = partition(
      [
        thread("chat", working),
        thread("sectioned", { ...growth, ...working }),
        thread("stays", { ...growth, ...working }),
        captain("cap", null, working),
        thread("crew", { ...crew, ...working }),
      ],
      { showsInWorking: (entry) => entry.id !== "stays" },
    );
    expect(ids(result.working)).toEqual(["chat", "sectioned"]);
    expect(ids(result.sections[0]!.threads)).toEqual(["stays"]);
    expect(ids(result.captains[0]!.workers)).toEqual(["crew"]);
  });

  it("follows the project filter", () => {
    const { held } = partition([thread("a", growth), thread("b", growth)], {
      inScope: (entry) => entry.id === "b",
    });
    expect(ids(held)).toEqual(["b"]);
  });

  it("keeps the user's order and empty sections, then adds new ones", () => {
    const { sections } = partition([
      thread("a", growth),
      thread("b", { group: { id: "g3", name: "Bugs" } }),
    ]);
    const names = orderSections(sections, ["ideas", "growth"], ["Ideas"]).map(({ name }) => name);
    expect(names).toEqual(["Ideas", "Growth", "Bugs"]);
  });

  it("sorts pinned threads first", () => {
    const list = [
      thread("old"),
      thread("new", { createdAt: LATER }),
      thread("pinned", { pinnedAt: NOW }),
    ];
    expect(ids(sortThreads(list, "recent"))).toEqual(["pinned", "new", "old"]);
  });
});

describe("arrangement", () => {
  const prefs: Parameters<typeof arrangeSidebar>[1] = {
    sort: "recent",
    sectionOrder: [],
    emptySections: [],
    captainOrder: [],
    sectionSort: () => ({}),
    isCollapsed: () => false,
    showsCrew: () => true,
  };
  const everything = () =>
    partition(
      [
        captain("cap", null, { pinnedAt: NOW }),
        thread("crew", crew),
        captain("row"),
        thread("busy", working),
        thread("a", growth),
        captain("lead", "Growth"),
      ],
      { showsInWorking: () => true },
    );

  it("lists the visible rows top to bottom", () => {
    const { tiles, rows, visibleKeys } = arrangeSidebar(everything(), prefs);
    expect([tiles.length, rows.length]).toEqual([1, 1]);
    expect(visibleKeys).toEqual(
      ["cap", "crew", "row", "busy", "lead", "a"].map((id) => `mac:${id}`),
    );
  });

  it("leaves out what is collapsed", () => {
    const { visibleKeys } = arrangeSidebar(everything(), {
      ...prefs,
      isCollapsed: (key) => key === WORKING_KEY || key === "growth",
      showsCrew: () => false,
    });
    expect(visibleKeys).toEqual(["mac:cap", "mac:row"]);
  });

  it("puts captains in the user's order, new ones last", () => {
    const { rows } = arrangeSidebar(partition([captain("new"), captain("a"), captain("b")]), {
      ...prefs,
      captainOrder: ["mac:b", "mac:a"],
    });
    expect(rows.map(({ key }) => key)).toEqual(["mac:b", "mac:a", "mac:new"]);
  });

  it("keeps a section's own order, with new threads on top", () => {
    const list = [thread("a"), thread("b", { pinnedAt: NOW }), thread("fresh")];
    const order = placeBefore(list.slice(0, 2).map(threadKeyOf), ["mac:b"], "mac:a");
    expect(ids(sortThreads(list, "manual", order))).toEqual(["fresh", "b", "a"]);
  });

  it("places several rows together, and at the end when nothing follows", () => {
    expect(placeBefore(["a", "b", "c", "d"], ["d", "a"], "c")).toEqual(["b", "d", "a", "c"]);
    expect(placeBefore(["a", "b"], ["a"], null)).toEqual(["b", "a"]);
  });

  it("previews a message as plain text", () => {
    expect(previewText("## Done\n\n- **Cut** the [intro](x.mp4)\n```sh\nls\n```")).toBe(
      "Done Cut the intro",
    );
  });
});

describe("routines", () => {
  const routine = (task: Partial<ScheduledTask>) => ({
    environmentId: EnvironmentId.make("mac"),
    task: { id: "t", enabled: true, nextRunAt: NOW, ...task } as ScheduledTask,
    timeZone: "UTC",
  });
  const week = Date.parse(NOW) + 7 * 86_400_000;

  it("plans weekday runs and skips the weekend", () => {
    // 2026-12-21 is a Monday.
    const runs = plannedRuns(
      [
        routine({
          schedule: routineSchedule(DEFAULT_ROUTINE),
          nextRunAt: "2026-12-21T09:00:00.000Z",
        }),
      ],
      week,
    );
    expect(runs.map(({ at }) => new Date(at).getUTCDay())).toEqual([1, 2, 3, 4, 5]);
  });

  it("counts a task that repeats within a day once a day", () => {
    const schedule = routineSchedule({ ...DEFAULT_ROUTINE, cadence: "hourly", everyHours: 4 });
    expect(plannedRuns([routine({ schedule })], week)).toHaveLength(7);
  });

  it("leaves out paused tasks", () => {
    const schedule = routineSchedule(DEFAULT_ROUTINE);
    expect(plannedRuns([routine({ schedule, enabled: false })], week)).toEqual([]);
  });
});
