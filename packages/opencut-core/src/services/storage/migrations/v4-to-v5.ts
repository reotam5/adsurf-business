import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV4ToV5 } from "./transformers/v4-to-v5.js";

export class V4toV5Migration extends StorageMigration {
  from = 4;

  to = 5;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV4ToV5({ project });
  }
}
