import {
  DELETE_EVERYWHERE_LABEL,
  removeFromMachineLabel,
} from "@t3tools/client-runtime/state/folder-removal";
import {
  type LauncherListItem,
  type LauncherNewProjectItem,
  type LauncherRowItem,
  launcherTargetPath,
} from "@t3tools/client-runtime/state/launcher-list";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { View, type ViewStyle } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { ProjectTile } from "../../components/ProjectFavicon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import {
  ThreadListSectionDivider,
  type ThreadRowMetrics,
  useThreadRowMetrics,
} from "../threads/thread-list-items";
import {
  THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE,
  THREAD_LIST_TILE_ROW_CONTAINER_STYLE,
} from "../threads/thread-list-row-appearance";

type Pane = "screen" | "sidebar";

const ROW_CONTAINER_STYLE = [
  THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE,
  THREAD_LIST_TILE_ROW_CONTAINER_STYLE,
];

const rowContentStyle = (metrics: ThreadRowMetrics): ViewStyle => ({
  marginLeft: metrics.compactTileSize,
  minHeight: metrics.compactTileSize,
  paddingHorizontal: 12,
  paddingVertical: 4,
});

function LauncherSectionRow(props: { readonly pane: Pane }) {
  const gt = useGT();
  return <ThreadListSectionDivider label={gt`New thread in…`} pane={props.pane} />;
}

function LauncherNoticeRow(props: { readonly detail: string; readonly pane: Pane }) {
  const gt = useGT();
  const tone = props.pane === "sidebar" ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <View className={cn("py-2", props.pane === "sidebar" ? "px-3" : "px-5")}>
      <Text
        className={cn("text-sm", tone)}
      >{gt`Your GitHub repositories could not be listed`}</Text>
      <Text className={cn("mt-0.5 text-xs", tone)} numberOfLines={2}>
        {props.detail}
      </Text>
    </View>
  );
}

/** A place to start a thread in, drawn like a thread row with a new-thread mark for its time. */
function LauncherRow(props: {
  readonly item: LauncherRowItem;
  readonly pane: Pane;
  readonly environmentLabel: string | null;
  readonly machineName: string;
  readonly environmentMachine: EnvironmentMachineKind | undefined;
  readonly opening: boolean;
  readonly disabled: boolean;
  readonly onPress: (item: LauncherRowItem) => void;
  readonly onRemove: ((item: LauncherRowItem, everywhere: boolean) => void) | null;
}) {
  const { item } = props;
  const gt = useGT();
  const messages = useMessages();
  const metrics = useThreadRowMetrics();
  const sidebarPane = props.pane === "sidebar";
  const mutedIcon = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  const detailTone = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-tertiary";
  const titleTone = sidebarPane ? "text-drawer-foreground" : "text-foreground";
  const isRemoteOnly = item.target.kind === "clone";
  const mention = isRemoteOnly ? gt`On GitHub only` : item.mention;
  const detail = [props.environmentLabel, item.detail].filter(Boolean).join(" · ");
  const content = (
    <View className="flex-row items-center gap-2" style={rowContentStyle(metrics)}>
      <View className="min-w-0 flex-1">
        <Text
          className={cn("text-base font-t3-medium", titleTone)}
          numberOfLines={1}
          onTextLayout={metrics.onTitleTextLayout}
        >
          {item.title}
        </Text>
        {detail === "" && mention === null ? null : (
          <View className="mt-1 flex-row items-center gap-1">
            {props.environmentLabel !== null && props.environmentMachine ? (
              <EnvironmentMachineSymbol
                kind={props.environmentMachine}
                size={metrics.machineIconSize}
                tintColorClassName={mutedIcon}
              />
            ) : null}
            {isRemoteOnly ? (
              <SymbolView
                name="cloud"
                size={metrics.machineIconSize}
                tintColorClassName={mutedIcon}
                type="monochrome"
              />
            ) : null}
            <Text className={cn("min-w-0 flex-1 text-xs", detailTone)} numberOfLines={1}>
              {mention === null ? null : (
                <Text
                  className={cn("text-xs", isRemoteOnly ? detailTone : "text-warning-foreground")}
                >
                  {isRemoteOnly ? mention : `● ${mention}`}
                </Text>
              )}
              {mention !== null && detail !== "" ? " · " : null}
              {detail}
            </Text>
          </View>
        )}
      </View>
      {props.opening ? (
        <AppActivityIndicator size="small" colorClassName="accent-primary" />
      ) : (
        <SymbolView
          name="plus.bubble"
          size={metrics.projectIconSize * 0.9}
          tintColorClassName="accent-primary"
          type="monochrome"
        />
      )}
    </View>
  );
  const row = (
    <RowPressable
      accessibilityLabel={gt`New thread in ${{ name: item.title }}`}
      accessibilityRole="button"
      accessibilityState={{ busy: props.opening, disabled: props.disabled }}
      disabled={props.disabled}
      interactionClassName={sidebarPane ? "bg-thread-hover" : "bg-row-hover"}
      onPress={() => props.onPress(item)}
    >
      <ProjectTile
        project={{
          environmentId: item.environmentId,
          workspaceRoot: launcherTargetPath(item.target),
          title: item.title,
        }}
        size={metrics.compactTileSize}
      />
      {content}
    </RowPressable>
  );
  const { onRemove } = props;
  const actions = [
    ...(isRemoteOnly
      ? []
      : [
          {
            id: "remove",
            title: messages(removeFromMachineLabel(props.machineName)),
            image: "trash",
          },
        ]),
    ...(item.provider === null
      ? []
      : [
          {
            id: "delete",
            title: messages(DELETE_EVERYWHERE_LABEL),
            image: "trash",
            attributes: { destructive: true },
          },
        ]),
  ];
  return (
    <View style={ROW_CONTAINER_STYLE}>
      {onRemove === null ? (
        row
      ) : (
        <Menu
          accessibilityLabel={item.title}
          actions={actions}
          onPressAction={({ nativeEvent }) => onRemove(item, nativeEvent.event === "delete")}
          shouldOpenOnLongPress
        >
          {row}
        </Menu>
      )}
    </View>
  );
}

function LauncherNewProjectRow(props: {
  readonly item: LauncherNewProjectItem;
  readonly pane: Pane;
  readonly disabled: boolean;
  readonly onPress: (item: LauncherNewProjectItem) => void;
}) {
  const { item } = props;
  const gt = useGT();
  const metrics = useThreadRowMetrics();
  const sidebarPane = props.pane === "sidebar";
  const title = gt`New project “${{ name: item.name }}”...`;
  const content = (
    <>
      <View
        className="absolute bottom-0 left-0 top-0 items-center justify-center bg-subtle-strong"
        style={{ width: metrics.compactTileSize }}
      >
        <SymbolView
          name="folder.badge.plus"
          size={metrics.compactTileSize * 0.5}
          tintColorClassName="accent-primary"
          type="monochrome"
        />
      </View>
      <View className="justify-center" style={rowContentStyle(metrics)}>
        <Text
          className={cn(
            "text-base font-t3-medium",
            sidebarPane ? "text-drawer-foreground" : "text-foreground",
          )}
          numberOfLines={1}
          onTextLayout={metrics.onTitleTextLayout}
        >
          {title}
        </Text>
        <Text
          className={cn(
            "mt-1 text-xs",
            sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-tertiary",
          )}
          numberOfLines={1}
        >
          {item.detail}
        </Text>
      </View>
    </>
  );
  return (
    <View style={ROW_CONTAINER_STYLE}>
      <RowPressable
        accessibilityLabel={title}
        accessibilityRole="button"
        accessibilityState={{ disabled: props.disabled }}
        disabled={props.disabled}
        interactionClassName={sidebarPane ? "bg-thread-hover" : "bg-row-hover"}
        onPress={() => props.onPress(item)}
      >
        {content}
      </RowPressable>
    </View>
  );
}

/** Any launcher item of a thread list, for the folded and the unfolded layout alike. */
export function LauncherListRow(props: {
  readonly item: LauncherListItem;
  readonly pane: Pane;
  readonly launcher: {
    readonly open: (item: LauncherRowItem) => void;
    readonly openingKey: string | null;
    readonly nameProject: (item: LauncherNewProjectItem) => void;
    readonly remove: ((item: LauncherRowItem, everywhere: boolean) => void) | null;
  };
  readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
  readonly machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind | undefined>;
}) {
  const { item, pane, launcher } = props;
  switch (item.type) {
    case "launcher-section":
      return <LauncherSectionRow pane={pane} />;
    case "launcher-notice":
      return <LauncherNoticeRow detail={item.detail} pane={pane} />;
    case "launcher-new-project":
      return (
        <LauncherNewProjectRow
          item={item}
          pane={pane}
          disabled={launcher.openingKey !== null}
          onPress={launcher.nameProject}
        />
      );
    case "launcher-row":
      return (
        <LauncherRow
          item={item}
          pane={pane}
          environmentLabel={
            props.environmentLabelsById.size > 1
              ? (props.environmentLabelsById.get(item.environmentId) ?? null)
              : null
          }
          environmentMachine={props.machineByEnvironmentId.get(item.environmentId)}
          opening={launcher.openingKey === item.key}
          disabled={launcher.openingKey !== null}
          onPress={launcher.open}
          onRemove={launcher.remove}
          machineName={props.environmentLabelsById.get(item.environmentId) ?? ""}
        />
      );
  }
}
