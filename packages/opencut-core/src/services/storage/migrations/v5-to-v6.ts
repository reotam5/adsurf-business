import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV5ToV6 } from "./transformers/v5-to-v6.js";

export class V5toV6Migration extends StorageMigration {
  from = 5;

  to = 6;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV5ToV6({ project });
  }
}
