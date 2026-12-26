import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { LauncherRowItem } from "@t3tools/client-runtime/state/launcher-list";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { CloudIcon, FolderIcon, MessageSquarePlusIcon } from "lucide-react";
import { useStore } from "zustand";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { sourceControlHostIcon } from "../CommandPaletteAddProject";
import {
  activeSearchResultIndex,
  type SearchHighlight,
  searchResultElementId,
} from "../sidebar/SidebarSearchResults";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Spinner } from "../ui/spinner";
import type { SidebarLauncher } from "./useSidebarLauncher";

const EXPANDED_KEY = "t4:sidebar:launcher-expanded";

export const useSidebarLauncherExpanded = () => useLocalStorage(EXPANDED_KEY, true, Schema.Boolean);

const scrollRowIntoView = (node: HTMLElement | null) => {
  node?.scrollIntoView({ block: "nearest" });
};

function LauncherRowDetail({ item }: { item: LauncherRowItem }) {
  const gt = useGT();
  const isRemoteOnly = item.target.kind === "clone";
  const mention = isRemoteOnly ? gt`On GitHub only` : item.mention;
  if (mention === null && item.detail === null) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      {isRemoteOnly ? <CloudIcon aria-hidden className="size-3 shrink-0" /> : null}
      <span className="min-w-0 truncate" dir="auto">
        {mention === null ? null : (
          <span className={cn(!isRemoteOnly && "text-warning-foreground")}>{mention}</span>
        )}
        {mention !== null && item.detail !== null ? " · " : null}
        {item.detail}
      </span>
    </span>
  );
}

function LauncherFailure({ detail }: { detail: string }) {
  const gt = useGT();
  return (
    <li className="list-none px-2.5 py-2 text-xs text-sidebar-muted-foreground">
      {gt`Your GitHub repositories could not be listed`}
      <span className="mt-0.5 line-clamp-3">{detail}</span>
    </li>
  );
}

/** A place to start a thread in, drawn like a thread row with a new-thread mark for its time. */
function SidebarLauncherRow(props: {
  item: LauncherRowItem;
  launcher: SidebarLauncher;
  /** Set for a row of the search results, whose focus stays in the search field. */
  result?: {
    index: number;
    isHighlighted: boolean;
    isKeyboardHighlighted: boolean;
    onHighlight: (index: number) => void;
    onSelect: (item: LauncherRowItem) => void;
  };
}) {
  const gt = useGT();
  const { item, launcher, result } = props;
  const isOpening = launcher.openingKey === item.key;
  const iconClassName = "size-4 shrink-0 text-(--sidebar-icon-color)";
  return (
    <li
      ref={result?.isKeyboardHighlighted ? scrollRowIntoView : undefined}
      role={result === undefined ? undefined : "presentation"}
      className="list-none"
    >
      <button
        type="button"
        aria-label={gt`New thread in ${{ name: item.title }}`}
        aria-busy={isOpening}
        aria-disabled={launcher.openingKey !== null}
        {...(result === undefined
          ? { "data-sidebar-row": item.key, onClick: () => void launcher.open(item) }
          : {
              id: searchResultElementId(result.index),
              role: "option",
              tabIndex: -1,
              "aria-selected": result.isHighlighted,
              onMouseMove: () => result.onHighlight(result.index),
              onPointerDown: (event) => event.preventDefault(),
              onClick: () => result.onSelect(item),
            })}
        onContextMenu={(event) => launcher.openContextMenu(item, event)}
        className={cn(
          "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 aria-disabled:cursor-default",
          result?.isHighlighted
            ? "bg-sidebar-row-active text-sidebar-foreground forced-colors:outline-solid forced-colors:outline-2 forced-colors:-outline-offset-2"
            : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          result?.isKeyboardHighlighted && "ring-2 ring-inset ring-ring",
        )}
      >
        {item.provider === null ? (
          <FolderIcon aria-hidden className={iconClassName} />
        ) : (
          sourceControlHostIcon(sourceControlClients.get(item.provider), iconClassName)
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-foreground" dir={textDirection(item.title)}>
            {item.title}
          </span>
          <LauncherRowDetail item={item} />
        </span>
        {isOpening ? (
          <Spinner size="md" tone="muted" className="shrink-0" />
        ) : (
          <MessageSquarePlusIcon aria-hidden className="size-4 shrink-0 text-primary" />
        )}
      </button>
    </li>
  );
}

/** Follows the threads of the sidebar; closed, it asks the server nothing. */
export function SidebarLauncherSection(props: {
  launcher: SidebarLauncher;
  expanded: boolean;
  onToggle: () => void;
}) {
  const gt = useGT();
  const { rows, failure, isAvailable } = props.launcher;
  if (!isAvailable || (props.expanded && rows.length === 0 && failure === null)) return null;
  return (
    <ul ref={attachSidebarTree} className="flex flex-col gap-px">
      <li className="mx-0.5 h-8 list-none">
        <CollapsibleSectionHeader
          data-sidebar-row="shelf:launcher"
          onClick={props.onToggle}
          expanded={props.expanded}
          accessory={
            props.expanded ? (
              <span className="font-normal tabular-nums">{rows.length}</span>
            ) : undefined
          }
        >
          {gt`New thread in…`}
        </CollapsibleSectionHeader>
      </li>
      {props.expanded
        ? rows.map((item) => (
            <SidebarLauncherRow key={item.key} item={item} launcher={props.launcher} />
          ))
        : null}
      {props.expanded && failure !== null ? <LauncherFailure detail={failure} /> : null}
    </ul>
  );
}

/** The rows a search finds, listed in the thread results after the threads. */
export function SidebarLauncherResults(props: {
  launcher: SidebarLauncher;
  /** Keys of every result, threads included, and where these rows start among them. */
  resultKeys: ReadonlyArray<string>;
  firstIndex: number;
  highlight: SearchHighlight;
  onHighlight: (index: number) => void;
  onSelect: (item: LauncherRowItem) => void;
}) {
  const gt = useGT();
  const activeIndex = useStore(props.highlight, ({ key }) =>
    activeSearchResultIndex(props.resultKeys, key, false),
  );
  const isKeyboard = useStore(props.highlight, (state) => state.isKeyboard);
  if (props.launcher.rows.length === 0) return null;
  return (
    <>
      <li role="presentation" className="mx-0.5 h-8 list-none">
        <CollapsibleSectionHeader>{gt`New thread in…`}</CollapsibleSectionHeader>
      </li>
      {props.launcher.rows.map((item, offset) => {
        const index = props.firstIndex + offset;
        const isHighlighted = activeIndex === index;
        return (
          <SidebarLauncherRow
            key={item.key}
            item={item}
            launcher={props.launcher}
            result={{
              index,
              isHighlighted,
              isKeyboardHighlighted: isHighlighted && isKeyboard,
              onHighlight: props.onHighlight,
              onSelect: props.onSelect,
            }}
          />
        );
      })}
    </>
  );
}
