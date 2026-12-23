import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV12ToV13 } from "./transformers/v12-to-v13.js";

export class V12toV13Migration extends StorageMigration {
  from = 12;

  to = 13;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV12ToV13({ project });
  }
}
