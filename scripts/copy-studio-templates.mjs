import {cp,mkdir} from 'node:fs/promises';
const source=new URL('../apps/api/src/studio/templates/',import.meta.url),destination=new URL('../apps/api/dist/studio/templates/',import.meta.url);
await mkdir(destination,{recursive:true});await cp(source,destination,{recursive:true});
console.log('Copied studio creative templates into runtime build.');
