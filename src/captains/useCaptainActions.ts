import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  RuntimeMode,
  ScheduledTask,
  ThreadGroup,
  ThreadId,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { newMessageId, newThreadId, randomUUID } from "../../lib/utils";
import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  type Captain,
  captainBrief,
  captainGroup,
  type CaptainLook,
  type CaptainTraits,
  type Section,
  sectionKeyOf,
} from "./captains.logic";
import { showMove } from "./pendingMoves";
import { type Routine, type RoutineDraft, routineSchedule } from "./routines";

type Thread = EnvironmentThreadShell;
type NamedTraits = CaptainTraits & { readonly name: string };

export interface NewCaptain extends NamedTraits {
  readonly job: string;
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  /** Null gives the captain a folder of its own. */
  readonly project: { readonly id: ProjectId; readonly title: string } | null;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly routine: { readonly draft: RoutineDraft; readonly label: string } | null;
}

const QUIET = { reportFailure: false } as const;

const membersOf = (groupId: string) =>
  readThreadShells().filter((thread) => thread.group?.id === groupId);

export function useCaptainActions() {
  const m = useMessages();
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, QUIET);
  const setAutoSettle = useOrchestrationCommand(threadEnvironment.setAutoSettle, QUIET);
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, QUIET);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, QUIET);
  const pin = useOrchestrationCommand(threadEnvironment.pin, QUIET);
  const unpin = useOrchestrationCommand(threadEnvironment.unpin, QUIET);
  const openScratch = useAtomCommand(projectEnvironment.openScratch, QUIET);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, QUIET);
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, QUIET);
  const setTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, QUIET);
  const runTask = useAtomCommand(serverEnvironment.runScheduledTaskNow, QUIET);
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, QUIET);

  /** True when the command landed; a failure shows a toast. */
  const landed = (title: string, result: AtomCommandResult<unknown, unknown>): boolean => {
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ??
            "Check the connection to that machine and try again.",
        }),
      );
    }
    return false;
  };

  const enableGroups = async (environmentId: EnvironmentId, failed: string) =>
    readEnvironmentThreadGroupsEnabled(environmentId) ||
    landed(
      failed,
      await updateSettings({ environmentId, input: { patch: { threadGroupsEnabled: true } } }),
    );

  const regroup = async (
    changes: ReadonlyArray<{ readonly thread: Thread; readonly group: ThreadGroup | null }>,
  ): Promise<boolean> => {
    const failed = "Could not update the sidebar";
    const settle = changes.map(({ thread, group }) => showMove(thread, { group }));
    for (const environmentId of new Set(changes.map(({ thread }) => thread.environmentId)))
      if (!(await enableGroups(environmentId, failed))) {
        for (const done of settle) done(false);
        return false;
      }
    const results = await Promise.all(
      changes.map(async ({ thread, group }, index) => {
        const result = await setGroup({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, group, expectedGroup: thread.group ?? null },
        });
        settle[index]!(result._tag === "Success");
        return result;
      }),
    );
    const failure = results.find((result) => result._tag === "Failure");
    return failure === undefined || landed(failed, failure);
  };

  /** Writes a captain's group to it and its crew, so every client names the group alike. */
  const writeCaptain = (thread: Thread, traits: NamedTraits) => {
    const group = captainGroup(thread.id, traits);
    const crew = membersOf(group.id).filter((member) => member.id !== thread.id);
    return regroup([thread, ...crew].map((member) => ({ thread: member, group })));
  };

  const setPinned = async (thread: Thread, pinned: boolean) => {
    if ((thread.pinnedAt != null) === pinned) return true;
    const settle = showMove(thread, { pinnedAt: pinned ? new Date().toISOString() : null });
    const result = await (pinned ? pin : unpin)({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    });
    settle(result._tag === "Success");
    return landed("Could not move the captain", result);
  };

  const addRoutine = async (
    thread: Pick<
      Thread,
      "environmentId" | "id" | "projectId" | "title" | "modelSelection" | "runtimeMode"
    >,
    draft: RoutineDraft,
  ) =>
    landed(
      "Could not save the routine",
      await upsertTask({
        environmentId: thread.environmentId,
        input: {
          title: `${thread.title}: ${draft.prompt.split(/[.\n]/u)[0]!.slice(0, 60)}`,
          prompt: draft.prompt,
          enabled: true,
          schedule: routineSchedule(draft),
          projectId: thread.projectId,
          threadId: thread.id,
          threadMode: "continue",
          sendMode: "queue",
          workspaceStrategy: { type: "root" },
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: "default",
        },
      }),
    );

  const create = async (input: NewCaptain): Promise<ThreadId | null> => {
    const { environmentId, modelSelection, runtimeMode } = input;
    const failed = "Could not create the captain";
    // The server puts each thread an agent launches in the agent's own group, while groups are on.
    if (!(await enableGroups(environmentId, failed))) return null;
    let projectId = input.project?.id;
    if (projectId === undefined) {
      const scratch = await openScratch({ environmentId, input: {} });
      if (scratch._tag === "Failure") {
        landed(failed, scratch);
        return null;
      }
      projectId = scratch.value.id;
    }
    const threadId = newThreadId();
    const started = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: captainBrief({
            threadId,
            traits: input,
            job: input.job,
            machine: input.machine,
            project: input.project?.title ?? null,
            routine: input.routine?.label ?? null,
          }),
          attachments: [],
        },
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId,
            title: input.name,
            modelSelection,
            runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: new Date().toISOString(),
            group: captainGroup(threadId, input),
          },
        },
      },
    });
    if (!landed(failed, started)) return null;
    // The thread exists from here on, so open it even when a later step fails and says so.
    if (input.tile)
      landed("Could not make a big tile", await pin({ environmentId, input: { threadId } }));
    landed(
      "The captain may settle when idle",
      await setAutoSettle({ environmentId, input: { threadId, enabled: false } }),
    );
    if (input.routine)
      await addRoutine(
        {
          environmentId,
          id: threadId,
          projectId,
          title: input.name,
          modelSelection,
          runtimeMode,
        },
        input.routine.draft,
      );
    return threadId;
  };

  const edit = async (captain: Captain, next: NamedTraits): Promise<boolean> => {
    const { thread } = captain;
    if (next.name !== thread.title) {
      const renamed = await updateMetadata({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, title: next.name },
      });
      if (!landed("Could not rename the captain", renamed)) return false;
    }
    // Together, so a captain that moves between the top and a section does not stop halfway.
    const [grouped, pinned] = await Promise.all([
      writeCaptain(thread, next),
      setPinned(thread, next.tile),
    ]);
    return grouped && pinned;
  };

  /** Makes an existing thread a captain. With a job, it gets the same brief as a new one. */
  const promote = async (
    thread: Thread,
    traits: NamedTraits,
    brief: { readonly job: string; readonly machine: string; readonly project: string | null },
  ): Promise<boolean> => {
    if (!(await edit({ ...traits, key: "", thread, workers: [] }, traits))) return false;
    landed(
      "The captain may settle when idle",
      await setAutoSettle({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, enabled: false },
      }),
    );
    if (brief.job.length === 0) return true;
    return landed(
      "Could not send the job",
      await startTurn({
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: captainBrief({ threadId: thread.id, traits, ...brief, routine: null }),
            attachments: [],
          },
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        },
      }),
    );
  };

  const placeCaptain = (captain: Captain, place: Pick<CaptainTraits, "tile" | "section">) =>
    edit(captain, { ...captain, ...place, name: captain.thread.title });

  /** Puts threads in a section, new or not, or back in Chats. */
  const moveThreads = (
    threads: ReadonlyArray<Thread>,
    section: (Pick<Section, "name" | "group"> & { readonly icon?: CaptainLook | undefined }) | null,
  ) => {
    const group =
      section === null
        ? null
        : (section.group ?? {
            id: randomUUID(),
            name: section.name,
            ...(section.icon ? { icon: { kind: "lucide" as const, ...section.icon } } : {}),
          });
    return regroup(threads.map((thread) => ({ thread, group })));
  };

  /** Gives threads to a captain, as if it had launched them. */
  const joinCrew = (threads: ReadonlyArray<Thread>, captain: Captain) =>
    regroup(threads.map((thread) => ({ thread, group: captain.thread.group! })));

  /** Renames or recolors a section for every member, also those a filter or the archive hides. */
  const editSection = async (section: Section, name: string, icon: ThreadGroup["icon"]) => {
    const ids = new Set(
      section.threads.flatMap((thread) => thread.group?.id ?? []).concat(section.group?.id ?? []),
    );
    const members = readThreadShells().filter((thread) => ids.has(thread.group?.id ?? ""));
    const moved = await regroup(
      members.map((thread) => ({
        thread,
        group: { id: thread.group!.id, name, ...(icon ? { icon } : {}) },
      })),
    );
    if (sectionKeyOf(name) !== section.key || name !== section.name)
      for (const captain of section.captains)
        await placeCaptain(captain, { tile: false, section: name });
    return moved;
  };

  const dissolveSection = async (section: Section) => {
    const ids = new Set(
      section.threads.flatMap((thread) => thread.group?.id ?? []).concat(section.group?.id ?? []),
    );
    const members = readThreadShells().filter((thread) => ids.has(thread.group?.id ?? ""));
    const moved = await moveThreads(members, null);
    for (const captain of section.captains)
      await placeCaptain(captain, { tile: false, section: null });
    return moved;
  };

  /** Turns a captain into an ordinary thread, in a plain group with its crew if it has one. */
  const retire = async (captain: Captain) => {
    const { thread } = captain;
    const members = membersOf(thread.group!.id);
    const group =
      members.length > 1 ? { ...thread.group!, id: randomUUID(), name: thread.title } : null;
    if (!(await regroup(members.map((member) => ({ thread: member, group }))))) return;
    await setPinned(thread, false);
    await setAutoSettle({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, enabled: true },
    });
  };

  const onTask = (
    command: (value: {
      environmentId: EnvironmentId;
      input: { id: ScheduledTask["id"] };
    }) => Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    return async ({ environmentId, task }: Routine) =>
      landed(
        "Could not update the routine",
        await command({ environmentId, input: { id: task.id } }),
      );
  };

  return {
    create,
    edit,
    placeCaptain,
    promote,
    joinCrew,
    moveThreads,
    editSection,
    dissolveSection,
    retire,
    addRoutine,
    runRoutine: onTask(runTask),
    deleteRoutine: onTask(deleteTask),
    toggleRoutine: async ({ environmentId, task }: Routine) =>
      landed(
        "Could not update the routine",
        await setTaskEnabled({ environmentId, input: { id: task.id, enabled: !task.enabled } }),
      ),
  };
}
