import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV14ToV15 } from "./transformers/v14-to-v15.js";

export class V14toV15Migration extends StorageMigration {
  from = 14;

  to = 15;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV14ToV15({ project });
  }
}
