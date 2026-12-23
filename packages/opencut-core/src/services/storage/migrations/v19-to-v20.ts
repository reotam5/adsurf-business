import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV19ToV20 } from "./transformers/v19-to-v20.js";

export class V19toV20Migration extends StorageMigration {
  from = 19;

  to = 20;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV19ToV20({ project });
  }
}
