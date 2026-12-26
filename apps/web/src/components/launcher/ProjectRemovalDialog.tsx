import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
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
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectRemovalError, type ProjectRemovalTarget } from "@t3tools/contracts/projectCatalog";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

import { dispatchCommandPalette } from "../../commandPaletteStore";
import { useEnvironments } from "../../state/environments";
import { projectCatalog } from "../../state/projectCatalog";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SlideToConfirm } from "./SlideToConfirm";

export interface ProjectRemovalRequest {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly target: ProjectRemovalTarget;
  readonly everywhere: boolean;
}

const useRequest = create<{ request: ProjectRemovalRequest | null; session: number }>(() => ({
  request: null,
  session: 0,
}));

const isRemovalError = Schema.is(ProjectRemovalError);

/** Closes the palette, whose row this was asked from, and asks for confirmation. */
export function openProjectRemoval(request: ProjectRemovalRequest) {
  dispatchCommandPalette({ _tag: "SetOpen", open: false });
  useRequest.setState((state) => ({ request, session: state.session + 1 }));
}

export function ProjectRemovalDialogHost() {
  const { request, session } = useRequest();
  return request === null ? null : <ProjectRemovalDialog key={session} request={request} />;
}

function ProjectRemovalDialog({ request }: { readonly request: ProjectRemovalRequest }) {
  const { environmentId, everywhere, name, target } = request;
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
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
  const [failure, setFailure] = useState<{ title: string; detail: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const close = () => useRequest.setState({ request: null });
  const refreshLists = () => {
    folders.refresh();
    repositories.refresh();
    work.refresh();
  };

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

  const run = async (choice: ProjectRemovalChoice) => {
    if (view === null || isRemoving) return;
    setIsRemoving(true);
    setFailure(null);
    const result = await remove({
      environmentId,
      input: { target, everywhere, work: choice.work, stopThreads: view.stopThreads },
    });
    setIsRemoving(false);
    refreshLists();
    if (result._tag === "Success") {
      close();
      if (result.value.status === "removed") {
        toastManager.add({
          type: "success",
          title: gt`${{ name }} is in the Trash of ${{ machine }}`,
        });
        return;
      }
      toastManager.add({
        type: "info",
        title: gt`An agent is resolving the conflicts`,
        description: gt`Nothing was removed. Once it has pushed, remove the folder again.`,
      });
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, result.value.threadId)),
      });
      return;
    }
    const error = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
    setFailure({
      title: messages(projectRemovalFailureTitle(isRemovalError(error) ? error.reason : null)),
      detail: error instanceof Error ? errorDisplayMessage(error, messages) : null,
    });
    // Puts the slider back at its start.
    setAttempt((count) => count + 1);
    plan.refresh();
  };

  const primary = view?.primary ?? null;
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !isRemoving) close();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {projectRemovalTitle({ name, machine, everywhere }, messages)}
          </AlertDialogTitle>
          {view === null ? (
            plan.error !== null && !plan.isPending ? (
              <AlertDialogDescription>{plan.error}</AlertDialogDescription>
            ) : (
              <div className="flex items-center gap-2">
                <Spinner size="sm" tone="muted" />
                <AlertDialogDescription>
                  <T>Checking what has not been pushed…</T>
                </AlertDialogDescription>
              </div>
            )
          ) : (
            <AlertDialogDescription>{view.summary}</AlertDialogDescription>
          )}
        </AlertDialogHeader>
        {view === null || view.notes.length + (failure === null ? 0 : 1) === 0 ? null : (
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-6 pb-6 text-sm">
            {failure === null ? null : (
              <Alert variant="error">
                <TriangleAlertIcon />
                <AlertTitle>{failure.title}</AlertTitle>
                {failure.detail === null ? null : (
                  <AlertDescription>{failure.detail}</AlertDescription>
                )}
              </Alert>
            )}
            {view.notes.map((note) => (
              <div key={note.key} className="flex flex-col gap-1">
                <p className={note.tone === "warning" ? "font-medium" : "text-muted-foreground"}>
                  {note.text}
                </p>
                {note.details.length === 0 ? null : (
                  <ul className="font-mono text-muted-foreground text-xs leading-5 select-text">
                    {note.details.map((detail) => (
                      <li key={detail} className="wrap-anywhere">
                        {detail}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
        {everywhere && primary !== null ? (
          <div className="px-6 pb-4">
            <SlideToConfirm
              key={attempt}
              label={isRemoving ? gt`Deleting…` : primary.label}
              disabled={isRemoving}
              onConfirm={() => void run(primary)}
            />
          </div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={isRemoving} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          {view?.secondary ? (
            <Button
              variant="outline"
              disabled={isRemoving}
              onClick={() => void run(view.secondary!)}
            >
              {view.secondary.label}
            </Button>
          ) : null}
          {everywhere || primary === null ? null : (
            <Button
              variant={primary.work === "save" ? "default" : "destructive"}
              disabled={isRemoving}
              onClick={() => void run(primary)}
            >
              {isRemoving ? <Spinner size="sm" /> : null}
              {primary.label}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
