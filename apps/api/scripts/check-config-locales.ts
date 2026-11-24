// No network, database, provider requests or application writes.
// Run: node --import tsx apps/api/scripts/check-config-locales.ts
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {fileURLToPath} from 'node:url';
// Catalog imports initialize a lazy DB client but never query it here. A
// non-routable placeholder keeps this offline check independent of secrets.
process.env.DATABASE_URL ??= 'postgres://unused:unused@127.0.0.1:1/unused';
const {STUDIO_MODELS}=await import('../src/node-studio/catalog.js');


const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const entries=new Map<string,Set<string>>();
const add=(value:unknown,source:string)=>{if(typeof value==='string'&&value.trim()){const sources=entries.get(value)??new Set();sources.add(source);entries.set(value,sources);}};
const schema=(value:unknown,source:string):void=>{if(!value||typeof value!=='object')return;if(Array.isArray(value)){value.forEach(v=>schema(v,source));return;}for(const [key,child] of Object.entries(value)){if(key==='title')add(child,source);else schema(child,source);}};
// Enumerate actual declarations, including generated/audited contracts, rather
// than a fixed model list. Transport docs, rule IDs, model brands and saved
// user text are not configuration copy and are deliberately not collected.
const contracts=STUDIO_MODELS.flatMap(model=>model.capabilities?.contract?[[model.id,model.capabilities.contract] as const]:[]);
for(const model of STUDIO_MODELS){const presentation=(v:unknown):void=>{if(!v||typeof v!=='object')return;if(Array.isArray(v)){v.forEach(presentation);return;}for(const [key,value]of Object.entries(v)){if(['label','hint','helper'].includes(key))add(value,`${model.id}:parameters`);else if(key!=='doc')presentation(value);}};presentation(model.parameters);add(model.label,`${model.id}:catalog label`);const advanced=model.parameters.advanced;if(Array.isArray(advanced))for(const field of advanced){add(field.label,`${model.id}:legacy`);add(field.hint,`${model.id}:hint`);}}
for(const [id,c]of contracts){for(const action of c.resultActions??[])add(action.label,`${id}:result action`);for(const m of c.modes)add(m.label,`${id}:mode`);for(const f of [...c.roles,...c.settings]){add(f.label,`${id}:field`);schema(f.schema,`${id}:schema`);}schema(c.schema,`${id}:schema`);for(const setting of c.settings){const options=(v:unknown):void=>{if(!v||typeof v!=='object')return;if(Array.isArray(v)){v.forEach(options);return;}for(const [k,x]of Object.entries(v)){if(k==='enum'&&Array.isArray(x))x.filter(v=>typeof v==='string'&&!/(?:voice|model|template|persona)/i.test(setting.key)&&!/^(?:[\d.:]+(?:[pPkK])?|(?:mp4|mov|png|webp|jpeg|gif|svg))$/.test(v)).forEach(v=>add(v,`${id}:option`));else options(x);}};options(setting.schema);}}
// Catalog presentation overrides are user-facing too (e.g. trim helper text).
const catalog=ts.createSourceFile('catalog.ts',fs.readFileSync(path.join(root,'apps/api/src/node-studio/catalog.ts'),'utf8'),ts.ScriptTarget.Latest,true);
const catalogVisit=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&node.name.getText(catalog)==='capabilityFieldPresentation'&&node.initializer){const visit=(child:ts.Node)=>{if(ts.isPropertyAssignment(child)&&['label','helper'].includes(child.name.getText(catalog).replace(/^['"]|['"]$/g,''))&&ts.isStringLiteral(child.initializer))add(child.initializer.text,'catalog presentation');ts.forEachChild(child,visit);};visit(node.initializer);}ts.forEachChild(node,catalogVisit);};catalogVisit(catalog);
const editor=path.join(root,'apps/web/src/editor');
// Web presentation maps and literal helper text. Only strings containing JA
// or literal t() calls are copy here; import names, CSS, paths, keys and raw
// enum tokens are not. Nested/dynamic labels are supplied by the registry walk.
for(const filename of fs.readdirSync(editor).filter(f=>/^capability-.*\.tsx?$/.test(f))){const source=ts.createSourceFile(filename,fs.readFileSync(path.join(editor,filename),'utf8'),ts.ScriptTarget.Latest,true);const visit=(node:ts.Node)=>{if(ts.isStringLiteral(node)&&(/[\u3040-\u30ff\u3400-\u9fff]/u.test(node.text)||(ts.isCallExpression(node.parent)&&node.parent.arguments[0]===node&&/^(?:i18n\.)?t$/.test(node.parent.expression.getText(source)))))add(node.text,filename);ts.forEachChild(node,visit);};visit(source);}
function literal(node:ts.Expression|undefined):any {if(!node)return undefined;if(ts.isStringLiteral(node))return node.text;if(ts.isObjectLiteralExpression(node))return Object.fromEntries(node.properties.flatMap(p=>ts.isPropertyAssignment(p)?[[p.name.getText().replace(/^['"]|['"]$/g,''),literal(p.initializer)]]:[]));return undefined;}
// Legacy Node controls use web-side fallbacks when the catalog omits label.
// Audit all four parameter label/value/unit maps, plus the role/media maps
// used around model configuration. AST values are data, never executed.
const parameterFallbackMaps = new Set([
  'PARAM_LABEL_JA', 'PARAM_LABEL_SHORT_JA', 'VALUE_LABEL_JA', 'PARAM_VALUE_UNIT_JA',
]);
for (const filename of ['nodes.tsx', 'model-ports.ts', 'model-presentation.ts', 'named-output.ts', 'node-label.ts', 'connection-menu-plan.ts', 'capability-preview.ts', 'editor.tsx']) {
  const src = ts.createSourceFile(filename, fs.readFileSync(path.join(editor, filename), 'utf8'), ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) && ts.isCallExpression(node.parent) && node.parent.arguments[0] === node && /^(?:i18n\.)?t$/.test(node.parent.expression.getText(src))) add(node.text, filename + ':translation call');
    if (filename === 'nodes.tsx') {
      if (ts.isVariableDeclaration(node) && parameterFallbackMaps.has(node.name.getText(src)) && node.initializer) {
        const sourceName = filename + ':' + node.name.getText(src);
        const collect = (child: ts.Node) => {
          if (ts.isStringLiteral(child)) add(child.text, sourceName);
          ts.forEachChild(child, collect);
        };
        collect(node.initializer);
      }
    } else if (['model-ports.ts','model-presentation.ts','named-output.ts'].includes(filename) && ts.isStringLiteral(node) && /[\u3040-\u30ff\u3400-\u9fff]/u.test(node.text)) {
      add(node.text, filename);
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
}
const source=ts.createSourceFile('i18n.ts',fs.readFileSync(path.join(root,'apps/web/src/i18n.ts'),'utf8'),ts.ScriptTarget.Latest,true);let existing:any;const find=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='resources')existing=literal(node.initializer);ts.forEachChild(node,find);};find(source);
const config=JSON.parse(fs.readFileSync(path.join(root,'apps/web/src/config-locales.json'),'utf8'));
if(/kie(?:[\s_-]*ai)?/i.test(JSON.stringify(config)))throw new Error('Provider name found in shipped configuration locale keys or values');
const resources={en:{...existing.en.translation,...config.en},ja:{...existing.ja.translation,...config.ja}};
const missing:string[]=[];
for(const [key,sources]of entries){for(const lang of ['en','ja'] as const){const value=resources[lang][key];if(typeof value!=='string'||!value.trim())missing.push(`${lang}: ${JSON.stringify(key)} (${[...sources].join(', ')})`);}}
if(process.argv.includes('--inventory'))console.log(JSON.stringify([...entries.keys()].sort(),null,2));
else if(missing.length){console.error(`Missing config translations (${missing.length}):\n${missing.join('\n')}`);process.exitCode=1;}
else console.log(`ok: ${entries.size} configuration labels, modes, schema titles and helpers checked in EN and JA`);
