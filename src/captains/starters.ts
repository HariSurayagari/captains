import type { CaptainLook } from "./captains.logic";
import { DEFAULT_ROUTINE, type RoutineDraft } from "./routines";

/** A captain that is ready to create: the dialog fills these in, and the user can change them. */
export interface Starter {
  readonly label: string;
  readonly name: string;
  readonly role: string;
  readonly look: CaptainLook;
  readonly job: string;
  /** Its job is about one project, so the dialog asks for one. */
  readonly needsProject: boolean;
  readonly routine: RoutineDraft | null;
}

export const STARTERS: ReadonlyArray<Starter> = [
  {
    label: "Chief of staff",
    name: "chief",
    role: "Runs the other captains",
    look: { name: "compass", color: "indigo" },
    job: "Be my one point of contact for all the other captains. Know what each of them owns and what they are working on. When I ask for something, give it to the captain whose job it is, follow up until it is done, and bring me the result. If no captain owns it, do it yourself or suggest a new captain. Only bring me decisions that need me.",
    needsProject: false,
    routine: {
      ...DEFAULT_ROUTINE,
      prompt:
        "Morning briefing. Check on every captain. Tell me in a few lines what got done, what is running, and what needs my answer.",
    },
  },
  {
    label: "Bug fixer",
    name: "bugs",
    role: "Fixes what breaks",
    look: { name: "bug", color: "red" },
    job: "Own the bugs in this project. When I report one, reproduce it first, then fix it in its own thread with a test that fails without the fix. Keep a list of open bugs in your notes, worst first.",
    needsProject: true,
    routine: null,
  },
  {
    label: "Reviewer",
    name: "review",
    role: "Reads every PR",
    look: { name: "cat", color: "violet" },
    job: "Review the open pull requests in this project. Look for real bugs, missing tests and risky changes, not style. Tell me which are good to merge and what is wrong with the rest. Do not merge or comment on GitHub unless I ask.",
    needsProject: true,
    routine: {
      ...DEFAULT_ROUTINE,
      prompt:
        "Look for pull requests that are new or changed since your last run and review them. If there are none, say so in one line.",
    },
  },
  {
    label: "Changelog",
    name: "changelog",
    role: "Writes what changed",
    look: { name: "megaphone", color: "orange" },
    job: "Keep track of what ships in this project and write it up for the people who use it: short, plain, what they can do now that they could not before. Show me drafts. Do not publish anything unless I ask.",
    needsProject: true,
    routine: {
      ...DEFAULT_ROUTINE,
      cadence: "weekly",
      weekday: 5,
      timeOfDay: "15:00",
      prompt: "Draft this week's changelog from what was merged since the last one.",
    },
  },
];
