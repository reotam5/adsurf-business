import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV11ToV12 } from "./transformers/v11-to-v12.js";

export class V11toV12Migration extends StorageMigration {
  from = 11;

  to = 12;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV11ToV12({ project });
  }
}
