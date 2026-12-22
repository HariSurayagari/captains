import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { asLaunchingThread } from "@t3tools/client-runtime/state/thread-inbox";
import { type ComponentProps, memo, type PointerEvent as ReactPointerEvent } from "react";

import { useQuietThreadShell } from "../../state/entities";
import { SidebarThreadRow, SortableThreadRow } from "../sidebar/SidebarThreadRow";

type RowProps = Omit<ComponentProps<typeof SidebarThreadRow>, "sortable">;

const noRef = () => {};

/** T3 Code's own thread row, drawn in a section or under a captain and dragged from there. */
function HeldThreadRow({
  threadKey,
  onDragStart,
  ...props
}: RowProps & {
  readonly threadKey: string;
  readonly onDragStart: (threadKey: string, event: PointerEvent) => void;
}) {
  const live = useQuietThreadShell(scopeThreadRef(props.thread.environmentId, props.thread.id));
  // The same rule as rows in Chats: a runtime that only the listed copy has is a launch.
  const thread =
    live === null ? props.thread : props.thread.runtime !== null ? asLaunchingThread(live) : live;
  const { isRenaming } = props;
  const sortable = {
    listeners: {
      onPointerDown: (event: ReactPointerEvent) => {
        if (!isRenaming) onDragStart(threadKey, event.nativeEvent);
      },
    },
    setNodeRef: noRef,
    transform: null,
    transition: undefined,
    isDragging: false,
  };
  return <SidebarThreadRow key={props.variant} {...props} thread={thread} sortable={sortable} />;
}

export type ListedRowProps = RowProps & {
  readonly threadKey: string;
  /** Chats sorts its rows with dnd-kit. The sections above have their own drag. */
  readonly sorts: boolean;
  readonly contextDrag: boolean;
  readonly sortableDisabled: boolean;
  readonly onHeldDragStart: (threadKey: string, event: PointerEvent) => void;
};

/** One row for every list, so a thread looks and acts the same in Chats and in a section. */
export const ListedThreadRow = memo(function ListedThreadRow({
  threadKey,
  sorts,
  contextDrag,
  sortableDisabled,
  onHeldDragStart,
  ...props
}: ListedRowProps) {
  return sorts ? (
    <SortableThreadRow
      {...props}
      sortableId={threadKey}
      contextDrag={contextDrag}
      sortableDisabled={sortableDisabled}
    />
  ) : (
    <HeldThreadRow {...props} threadKey={threadKey} onDragStart={onHeldDragStart} />
  );
});
