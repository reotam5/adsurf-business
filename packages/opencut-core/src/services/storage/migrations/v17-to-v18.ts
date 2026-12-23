import { StorageMigration, type StorageMigrationRunArgs } from "./base.js";
import type { MigrationResult, ProjectRecord } from "./transformers/types.js";
import { transformProjectV17ToV18 } from "./transformers/v17-to-v18.js";

export class V17toV18Migration extends StorageMigration {
  from = 17;

  to = 18;

  async run({ project }: StorageMigrationRunArgs): Promise<MigrationResult<ProjectRecord>> {
    return transformProjectV17ToV18({ project });
  }
}
