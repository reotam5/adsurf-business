'use strict';
// Synthetic only. No product imports, shell, network, npm or compiler.
const fs=require('node:fs'),a=require('node:assert/strict');
a.equal(process.getuid(),1000);a.equal(process.getgid(),1000);if(process.argv[1]!=='group')a.deepEqual(process.getgroups(),[1000]);
const mode=process.argv[1],root=fs.statSync('/stage');a.equal(root.uid,1001);a.equal(root.gid,1001);a.equal(root.mode&511,0o757);
if(mode==='group'){a(process.getgroups().includes(1001));let denied=false;try{fs.writeFileSync('/stage/group-write','forbidden');}catch(e){denied=e.code==='EACCES';}a(denied);process.stdout.write(JSON.stringify({status:'MATCHING_GROUP_WRITE_DENIED',groups:process.getgroups()})+'\n');
}else if(mode==='ordinary'||mode==='failed'){
 let denied=false;try{fs.readdirSync('/private');}catch(e){denied=e.code==='EACCES';}a(denied,'0700 host parent must deny traversal');
 fs.writeFileSync('/stage/plain','synthetic');a.equal(fs.statSync('/stage/plain').mode&511,0o644);
 if(mode==='failed'){
  fs.mkdirSync('/stage/private-temp',{mode:0o700});fs.writeFileSync('/stage/private-temp/leaf','x');
  fs.symlinkSync('/outside-must-not-be-followed','/stage/unknown-link');
  const fd=fs.openSync('/stage/sparse','wx');fs.ftruncateSync(fd,256*1024**2+1);fs.closeSync(fd);
  for(let i=0;i<1001;i++)fs.closeSync(fs.openSync('/stage/leaf-'+i,'wx'));
 }
 process.stdout.write(JSON.stringify({status:'SYNTHETIC_TREE_READY',mode,uid:process.getuid(),gid:process.getgid(),groups:process.getgroups(),parentDenied:denied})+'\n');
}else if(mode==='writer'){
 fs.writeFileSync('/stage/writer-ready','ready');let n=0;
 const timer=setInterval(()=>fs.writeFileSync('/stage/pulse',String(++n)),20);
 setTimeout(()=>{clearInterval(timer);process.exit(0);},15000);
}else throw Error('unknown synthetic fixture mode');
