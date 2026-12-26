import {
  describeProjectRemoval,
  projectRemovalFailureTitle,
  projectRemovalTitle,
  type ProjectRemovalChoice,
} from "@t3tools/client-runtime/state/folder-removal";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectRemovalError, type ProjectRemovalTarget } from "@t3tools/contracts/projectCatalog";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { Notice } from "../../components/ui/Notice";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useEnvironments } from "../../state/environments";
import { projectCatalog } from "../../state/projectCatalog";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { SlideToConfirm } from "./SlideToConfirm";

const isRemovalError = Schema.is(ProjectRemovalError);

type ProjectRemovalSheetProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly name: string;
  readonly everywhere: boolean;
  readonly path?: string;
  readonly nameWithOwner?: string;
}>;

/** Says what a folder or repository still holds, then removes it. */
export function ProjectRemovalSheet({ route }: ProjectRemovalSheetProps) {
  const { everywhere, name } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const target: ProjectRemovalTarget =
    route.params.path === undefined
      ? { nameWithOwner: route.params.nameWithOwner ?? "" }
      : { path: route.params.path };
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const { environments } = useEnvironments();
  const machine =
    environments.find((environment) => environment.environmentId === environmentId)?.label ?? "";
  const plan = useEnvironmentQuery(projectCatalog.removalPlan({ environmentId, input: target }));
  const folders = useEnvironmentQuery(projectCatalog.folders({ environmentId, input: {} }));
  const repositories = useEnvironmentQuery(
    projectCatalog.repositories({ environmentId, input: {} }),
  );
  const work = useEnvironmentQuery(projectCatalog.work({ environmentId, input: {} }));
  const remove = useAtomCommand(projectCatalog.remove, { reportFailure: false });
  const [isRemoving, setIsRemoving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  // While a refresh runs the last answer may be out of date, so nothing can be confirmed on it.
  const view =
    plan.data === null || plan.isPending
      ? null
      : describeProjectRemoval(
          {
            plan: plan.data,
            everywhere,
            machine,
            otherMachines: environments
              .filter((environment) => environment.environmentId !== environmentId)
              .map((environment) => environment.label),
          },
          messages,
        );
  const primary = view?.primary ?? null;
  const secondary = view?.secondary ?? null;

  const run = async (choice: ProjectRemovalChoice) => {
    if (view === null || isRemoving) return;
    setIsRemoving(true);
    setFailure(null);
    const result = await remove({
      environmentId,
      input: { target, everywhere, work: choice.work, stopThreads: view.stopThreads },
    });
    setIsRemoving(false);
    folders.refresh();
    repositories.refresh();
    work.refresh();
    if (result._tag === "Success") {
      navigation.goBack();
      if (result.value.status === "resolving") {
        const { threadId } = result.value;
        navigation.dispatch(StackActions.push("Thread", { environmentId, threadId }));
      }
      return;
    }
    const error = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
    setFailure(
      [
        messages(projectRemovalFailureTitle(isRemovalError(error) ? error.reason : null)),
        ...(error instanceof Error ? [error.message] : []),
      ].join("\n"),
    );
    plan.refresh();
  };

  return (
    <FitSheet
      header={
        <SheetHeader
          title={projectRemovalTitle({ name, machine, everywhere }, messages)}
          onClose={() => navigation.goBack()}
          dismissDisabled={isRemoving}
        />
      }
      contentContainerClassName="gap-5 px-5 pt-4 pb-2"
      showsVerticalScrollIndicator={false}
    >
      {failure === null ? null : <Notice tone="danger" message={failure} />}
      {view === null ? (
        plan.error !== null && !plan.isPending ? (
          <Notice tone="danger" message={plan.error} />
        ) : (
          <View className="flex-row items-center gap-3 py-4">
            <AppActivityIndicator size="small" colorClassName="accent-foreground-muted" />
            <Text className="min-w-0 flex-1 text-foreground-secondary">
              {gt`Checking what has not been pushed…`}
            </Text>
          </View>
        )
      ) : (
        <>
          <Text className="text-foreground-secondary">{view.summary}</Text>
          {view.notes.map((note) => (
            <View key={note.key} className="gap-1">
              <Text
                className={
                  note.tone === "warning" ? "font-t3-medium" : "text-sm text-foreground-muted"
                }
              >
                {note.text}
              </Text>
              {note.details.map((detail) => (
                <Text key={detail} className="text-xs text-foreground-muted" selectable>
                  {detail}
                </Text>
              ))}
            </View>
          ))}
        </>
      )}
      {primary === null ? null : (
        <View className="gap-3 pt-1">
          {everywhere ? (
            <SlideToConfirm
              label={isRemoving ? gt`Deleting…` : primary.label}
              disabled={isRemoving}
              onConfirm={() => void run(primary)}
            />
          ) : (
            <Button
              fullWidth
              tone={primary.work === "save" ? "primary" : "danger"}
              label={primary.label}
              loading={isRemoving}
              onPress={() => void run(primary)}
            />
          )}
          {secondary === null ? null : (
            <Button
              fullWidth
              tone="text"
              label={secondary.label}
              disabled={isRemoving}
              onPress={() => void run(secondary)}
            />
          )}
        </View>
      )}
    </FitSheet>
  );
}
