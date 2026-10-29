import {bundle} from '@remotion/bundler';import path from 'node:path';
const output=await bundle({entryPoint:path.resolve('apps/web/src/remotion/index.tsx'),outDir:path.resolve('studio-render-bundle'),publicDir:null});console.log(output);
