// TRK #58: analytics page_path scrubbing pins (ids never leave the browser).
import assert from 'node:assert/strict';
import { safeAnalyticsPath } from '../apps/web/src/analytics.js';
assert.equal(safeAnalyticsPath('/studio/01HFAKEWORKFLOWID'), '/studio/:workflowId');
assert.equal(safeAnalyticsPath('/w/01HFAKEWORKFLOWID'), '/w/:workflowId');
assert.equal(safeAnalyticsPath('/studio/abc/extra'), '/studio/abc/extra');
assert.equal(safeAnalyticsPath('/billing'), '/billing');
assert.equal(safeAnalyticsPath('/'), '/');
assert.equal(safeAnalyticsPath(''), '/');
console.log('ANALYTICS_PATH_SCRUB_6_CHECKS_PASS');
