'use strict';
const crypto=require('crypto');
const H=s=>crypto.createHash('sha256').update(s).digest('hex');
function parse(raw){
 if(raw.includes('\x1b'))throw Error('ANSI diagnostic output forbidden, pretty=false required');
 const lines=raw.replace(/\r\n/g,'\n').split('\n'),diagnostics=[];let current=null;
 const finish=()=>{if(current){current.message=current.lines.join('\n');delete current.lines;current.messageSHA256=H(current.message);diagnostics.push(current);current=null;}};
 for(const line of lines){
  const m=/^(.*?)\((\d+),(\d+)\): error TS(\d+): (.*)$/.exec(line);
  if(m){finish();let path=m[1].replace(/^\/app\//,'');if(path.startsWith('../'))path=require('path').posix.normalize('apps/web/'+path);current={path,line:Number(m[2]),column:Number(m[3]),code:Number(m[4]),lines:[m[5]]};}
  else if(line===''){continue;}
  else if(current&&/^\s+/.test(line)){current.lines.push(line);}
  else throw Error('unparsed compiler output line '+JSON.stringify(line));
 }
 finish();const markers=(raw.match(/error TS\d+:/g)||[]).length;if(markers!==diagnostics.length)throw Error('parsed count mismatch');
 return diagnostics;
}
function identity(d){return JSON.stringify([d.path,d.line,d.column,d.code,d.messageSHA256]);}
function classify(raw,exit,expected){
 const actual=parse(raw),own=actual.filter(d=>!d.path.startsWith('node_modules/')&&!d.path.startsWith('apps/web/node_modules/'));
 const multiset=a=>a.map(identity).sort();const match=JSON.stringify(multiset(actual))===JSON.stringify(multiset(expected));
 return {diagnostics:actual,parsedCount:actual.length,ownSourceCount:own.length,thirdPartyCount:actual.length-own.length,expectedCount:expected.length,multisetMatch:match,pass:own.length===0&&match&&(expected.length?exit===2:exit===0)};
}
module.exports={H,parse,identity,classify};
