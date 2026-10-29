// No account credentials enter this process. Inputs are localized media URLs.
import {readFile} from 'node:fs/promises';
import {renderMedia,selectComposition} from '@remotion/renderer';
const [jobPath]=process.argv.slice(2);
if(!jobPath)throw new Error('Render job path required');
const {serveUrl,browserExecutable,inputProps,output}=JSON.parse(await readFile(jobPath,'utf8'));
const composition=await selectComposition({serveUrl,id:'AdSurf',inputProps,browserExecutable,timeoutInMilliseconds:60000});
await renderMedia({serveUrl,composition,inputProps,codec:'h264',outputLocation:output,browserExecutable,concurrency:1,timeoutInMilliseconds:60000});
