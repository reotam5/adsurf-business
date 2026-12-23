import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV10ToV11 } from "./transformers/v10-to-v11.js";

export class V10toV11Migration extends StorageMigration {
  from = 10;

  to = 11;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV10ToV11({ project });
  }
}
