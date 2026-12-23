import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV21ToV22 } from "./transformers/v21-to-v22.js";

export class V21toV22Migration extends StorageMigration {
  from = 21;

  to = 22;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV21ToV22({ project });
  }
}
