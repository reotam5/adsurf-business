// Generation pipeline removed per product reset (PRD 再構成).
// Worker stays alive so the compose service remains healthy; no jobs are processed.
console.info("AdSurf worker idle: project generation pipeline removed. Awaiting new PRD.");
setInterval(() => {}, 60_000);
