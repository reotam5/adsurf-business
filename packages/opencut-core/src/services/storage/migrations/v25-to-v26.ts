import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV25ToV26 } from "./transformers/v25-to-v26.js";

export class V25toV26Migration extends StorageMigration {
  from = 25;

  to = 26;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV25ToV26({ project });
  }
}
