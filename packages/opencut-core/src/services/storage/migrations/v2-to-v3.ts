import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV2ToV3 } from "./transformers/v2-to-v3.js";

export class V2toV3Migration extends StorageMigration {
  from = 2;

  to = 3;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV2ToV3({ project });
  }
}
