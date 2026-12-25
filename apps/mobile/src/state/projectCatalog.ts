import { createProjectCatalogAtoms } from "@t3tools/client-runtime/state/project-catalog";

import { connectionAtomRuntime } from "../connection/runtime";

export const projectCatalog = createProjectCatalogAtoms(connectionAtomRuntime);
