import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV20ToV21 } from "./transformers/v20-to-v21.js";

export class V20toV21Migration extends StorageMigration {
  from = 20;

  to = 21;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV20ToV21({ project });
  }
}
