import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV3ToV4 } from "./transformers/v3-to-v4.js";

export class V3toV4Migration extends StorageMigration {
  from = 3;

  to = 4;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV3ToV4({ project });
  }
}
