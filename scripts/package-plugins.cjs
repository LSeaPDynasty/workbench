const fs=require('node:fs'),path=require('node:path');
require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../plugin-sources/sdk/contracts.ts')],outfile:path.join(__dirname,'../electron/plugin-contracts.cjs'),bundle:true,platform:'node',format:'cjs',target:'node22'});
const {validatePackage}=require('../electron/plugin-registry.cjs');
const root=path.resolve(__dirname,'..');
require('esbuild').buildSync({entryPoints:[path.join(root,'plugin-sources/json-tools/input.ts')],outfile:path.join(root,'plugins/json-tools/input.js'),bundle:true,platform:'browser',format:'iife',globalName:'JSONToolsInput',target:'es2022'});
require('esbuild').buildSync({entryPoints:[path.join(root,'plugin-sources/json-tools/compare.ts')],outfile:path.join(root,'plugins/json-tools/compare.js'),bundle:true,platform:'browser',format:'iife',globalName:'JSONToolsCore',target:'es2022'});
require('esbuild').buildSync({entryPoints:[path.join(root,'plugins/database/drivers.cjs')],outfile:path.join(root,'plugins/database/backend/drivers.cjs'),bundle:true,platform:'node',format:'cjs',minify:true,legalComments:'eof'});
fs.mkdirSync(path.join(root,'bundled-plugins'),{recursive:true});fs.mkdirSync(path.join(root,'plugin-packages'),{recursive:true});
function resources(dir,prefix=''){const files={};for(const entry of fs.readdirSync(dir,{withFileTypes:true})){if(!prefix&&entry.name==='manifest.json')continue;const rel=prefix+entry.name;if(entry.isDirectory())Object.assign(files,resources(path.join(dir,entry.name),rel+'/'));else files[rel]=fs.readFileSync(path.join(dir,entry.name),'utf8');}return files;}
const sources=fs.readdirSync(path.join(root,'plugins'),{withFileTypes:true}).filter(entry=>entry.isDirectory()&&fs.existsSync(path.join(root,'plugins',entry.name,'manifest.json'))).map(entry=>entry.name);
const catalog=[];
for(const name of sources){const dir=path.join(root,'plugins',name);const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));const files=resources(dir);files['tokens.css']=fs.readFileSync(path.join(root,'design/tokens.css'),'utf8');const pkg={manifest,files};validatePackage(pkg);const body=JSON.stringify(pkg);fs.writeFileSync(path.join(root,'plugin-packages',manifest.id+'-'+manifest.version+'.wbplugin'),body);if(name==='files'||name==='text')fs.writeFileSync(path.join(root,'bundled-plugins',manifest.id+'.wbplugin'),body);catalog.push({assetName:manifest.id+'-'+manifest.version+'.wbplugin',apiVersion:manifest.apiVersion,...(manifest.requirements?{requirements:manifest.requirements}:{})});console.log(manifest.id,Buffer.byteLength(body),'bytes');}

fs.writeFileSync(path.join(root,'plugin-packages/plugin-catalog.v1.json'),JSON.stringify({schemaVersion:1,packages:catalog},null,2));
