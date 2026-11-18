'use strict';
const fs=require('fs'),path=require('path');let found;
for(const d of process.env.PATH.split(path.delimiter)){const f=path.join(d,'tsc');try{fs.accessSync(f,fs.constants.X_OK);found=fs.realpathSync(f);break;}catch{}}
if(!found)throw Error('ordinary npm executable tsc resolution missing');console.log(JSON.stringify({cwd:process.cwd(),resolvedTsc:found,nodeExecutable:process.execPath,nodeVersion:process.version}));
