export { StorageMigration } from "./base.js";
import { V0toV1Migration } from "./v0-to-v1.js";
import { V1toV2Migration } from "./v1-to-v2.js";
import { V2toV3Migration } from "./v2-to-v3.js";
import { V3toV4Migration } from "./v3-to-v4.js";
import { V4toV5Migration } from "./v4-to-v5.js";
import { V5toV6Migration } from "./v5-to-v6.js";
import { V6toV7Migration } from "./v6-to-v7.js";
import { V7toV8Migration } from "./v7-to-v8.js";
import { V8toV9Migration } from "./v8-to-v9.js";
import { V9toV10Migration } from "./v9-to-v10.js";
import { V10toV11Migration } from "./v10-to-v11.js";
import { V11toV12Migration } from "./v11-to-v12.js";
import { V12toV13Migration } from "./v12-to-v13.js";
import { V13toV14Migration } from "./v13-to-v14.js";
import { V14toV15Migration } from "./v14-to-v15.js";
import { V15toV16Migration } from "./v15-to-v16.js";
import { V16toV17Migration } from "./v16-to-v17.js";
import { V17toV18Migration } from "./v17-to-v18.js";
import { V18toV19Migration } from "./v18-to-v19.js";
import { V19toV20Migration } from "./v19-to-v20.js";
import { V20toV21Migration } from "./v20-to-v21.js";
import { V21toV22Migration } from "./v21-to-v22.js";
import { V22toV23Migration } from "./v22-to-v23.js";
import { V23toV24Migration } from "./v23-to-v24.js";
import { V24toV25Migration } from "./v24-to-v25.js";
import { V25toV26Migration } from "./v25-to-v26.js";
import { V26toV27Migration } from "./v26-to-v27.js";
import { V27toV28Migration } from "./v27-to-v28.js";
import { V28toV29Migration } from "./v28-to-v29.js";
import { V29toV30Migration } from "./v29-to-v30.js";
import { V30toV31Migration } from "./v30-to-v31.js";
export { runStorageMigrations } from "./runner.js";

export type { MigrationProgress } from "./runner.js";

export const CURRENT_PROJECT_VERSION = 31;

export const migrations = [
  new V0toV1Migration(),
  new V1toV2Migration(),
  new V2toV3Migration(),
  new V3toV4Migration(),
  new V4toV5Migration(),
  new V5toV6Migration(),
  new V6toV7Migration(),
  new V7toV8Migration(),
  new V8toV9Migration(),
  new V9toV10Migration(),
  new V10toV11Migration(),
  new V11toV12Migration(),
  new V12toV13Migration(),
  new V13toV14Migration(),
  new V14toV15Migration(),
  new V15toV16Migration(),
  new V16toV17Migration(),
  new V17toV18Migration(),
  new V18toV19Migration(),
  new V19toV20Migration(),
  new V20toV21Migration(),
  new V21toV22Migration(),
  new V22toV23Migration(),
  new V23toV24Migration(),
  new V24toV25Migration(),
  new V25toV26Migration(),
  new V26toV27Migration(),
  new V27toV28Migration(),
  new V28toV29Migration(),
  new V29toV30Migration(),
  new V30toV31Migration(),
];
