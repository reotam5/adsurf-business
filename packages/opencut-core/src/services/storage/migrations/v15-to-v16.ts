import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV15ToV16 } from "./transformers/v15-to-v16.js";

export class V15toV16Migration extends StorageMigration {
  from = 15;

  to = 16;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV15ToV16({ project });
  }
}
