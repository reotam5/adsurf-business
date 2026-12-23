import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV18ToV19 } from "./transformers/v18-to-v19.js";

export class V18toV19Migration extends StorageMigration {
  from = 18;

  to = 19;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV18ToV19({ project });
  }
}
