
const os=require('node:os');
const A=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'), cp=require('node:child_process'), http=require('node:http');
const ts=require('typescript'), {createInstrumenter}=require('istanbul-lib-instrument'), C=require('istanbul-lib-coverage'), {chromium}=require('playwright');
(async()=>{
const head=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const qa=fs.mkdtempSync(path.join(os.tmpdir(),'tilehaven-report-'));
try {
const stage=path.join(qa,'instrumented'), report=path.join(qa,'server.json'), nodeReport=path.join(qa,'model.json');
fs.mkdirSync(stage,{recursive:true});
const sourceFiles=['src/app.ts','src/archive.ts','src/model.ts','src/tiles.ts','scripts/server.mjs'], layouts={};
const put=(filename,body)=>{const dest=path.join(stage,filename);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,body);};
const add=(filename, body)=>{const i=createInstrumenter({parserPlugins:filename.endsWith('.ts')?['typescript']:[],esModules:true,coverageVariable:'__tilehavenCoverage__'});const s=i.instrumentSync(body,filename);layouts[filename]=i.lastFileCoverage();return s;};
for(const filename of sourceFiles){
 let body=add(filename,fs.readFileSync(filename,'utf8'));
 if(filename.endsWith('.ts')){
  const compiled=ts.transpileModule(body,{fileName:filename,compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,strict:true},reportDiagnostics:true});
  A.deepEqual(compiled.diagnostics,[]);
  body=compiled.outputText;
 }
 put(filename.replace(/\.ts$/,'.js'),body);
}
for(const file of ['package.json','index.html','styles.css','favicon.svg','app.json','tests/archive.test.mjs','tests/model.test.mjs','tests/browser.html','tests/browser.js'])put(file,fs.readFileSync(file));
const merge=C.createCoverageMap({});
const combine=raw=>{for(const [filename,value] of Object.entries(raw)){A.ok(sourceFiles.includes(filename));for(const k of ['statementMap','fnMap','branchMap'])A.deepEqual(JSON.parse(JSON.stringify(value[k])),JSON.parse(JSON.stringify(layouts[filename][k])));}merge.merge(raw);};
put('coverage-model.cjs','process.on("exit", () => require("node:fs").writeFileSync('+JSON.stringify(nodeReport)+', JSON.stringify(globalThis.__tilehavenCoverage__)));');
put('suite.mjs',"await import('./tests/model.test.mjs');await import('./tests/archive.test.mjs');");
const modelLog=cp.execFileSync(process.execPath,['--require','./coverage-model.cjs','./suite.mjs'],{cwd:stage,encoding:'utf8'});
A.match(modelLog,/ pass 13\b/); fs.writeFileSync(path.join(qa,'instrumented-model-results.txt'),modelLog);
combine(JSON.parse(fs.readFileSync(nodeReport,'utf8')));
put('coverage-server.cjs',[
 'const fs=require("node:fs"), http=require("node:http");',
 'const listen=http.Server.prototype.listen;',
 'http.Server.prototype.listen=function (...args) { this.once("listening",()=>process.send({port:this.address().port})); return listen.apply(this,args); };',
 'process.on("message", message=>{',
 ' if(message==="coverage") { fs.writeFileSync('+JSON.stringify(report)+',JSON.stringify(globalThis.__tilehavenCoverage__)); process.send({saved:true}); }',
 '});'
].join('\n'));
const server=cp.fork('scripts/server.mjs',['--port','0','--host','127.0.0.1'],{cwd:stage,execArgv:['--require','./coverage-server.cjs'],stdio:['ignore','pipe','pipe','ipc']});
let browser, errors=[];
const serverMessage=predicate=>new Promise((resolve,reject)=>{
 const timeout=setTimeout(()=>{clean();reject(new Error('No server receipt'));},8000);
 const message=m=>{if(predicate(m)){clean();resolve(m);}};
 const fail=code=>{clean();reject(new Error('Server exited '+code));};
 const clean=()=>{clearTimeout(timeout);server.removeListener('message',message);server.removeListener('exit',fail);};
 server.on('message',message);server.on('exit',fail);
});
try{
const {port}=await serverMessage(m=>m.port);
const url='http://127.0.0.1:'+port;

for(const name of ['/','/src/app.js','/app.json','/favicon.svg'])A.equal((await fetch(url+name)).status,200);
A.equal((await fetch(url+'/does-not-exist')).status,404);
const assets=await fetch(url+'/package.json');A.match(assets.headers.get('content-type'),/application\/json/);
browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1300,height:950}}),checks=[];
page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(4000);
await page.route('**/*',r=>r.request().url().startsWith(url+'/')?r.continue():r.abort());
await page.addInitScript(()=>{
 window.addEventListener('pagehide',()=>{
  if(location.pathname==='/index.html'&&window.__tilehavenCoverage__){
   const saved=JSON.parse(sessionStorage.getItem('tilehaven-coverage')||'[]');
   saved.push(window.__tilehavenCoverage__);
   sessionStorage.setItem('tilehaven-coverage',JSON.stringify(saved));
  }
 });
});
A.equal((await page.goto(url+'/tests/browser.html')).status(),200);
await page.locator('#run').click();
await page.waitForFunction(()=>document.querySelector('#summary').textContent.includes('restoration attempted'),{},{timeout:35000});
const summary=await page.locator('#summary').innerText(), browserChecks=await page.locator('#results li').allTextContents();
A.match(summary,/\d+ passed, 0 failed/);
const dumps=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('tilehaven-coverage')||'[]'));
A.ok(dumps.length>=9,'Browser suite iframe reloads should retain authored coverage, got '+dumps.length);
for(const value of dumps)combine(value);
checks.push('existing same-origin browser suite, including project recovery and stroke undo/redo');
A.equal((await page.goto(url+'/index.html')).status(),200);
const id=x=>page.locator('#'+x), press=x=>id(x).click(), text=x=>id(x).innerText();
const save=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('tilehaven.project.v1')));
A.equal(await page.locator('.tile-button').count(),24);
await press('help');A.equal(await id('modal').isVisible(),true);await press('closeModal');
await press('newProject');await id('newName').fill('QA Meadow');
await id('newWidth').fill('8');await id('newHeight').fill('8');
await press('confirmAction');
A.equal(await id('mapName').inputValue(),'QA Meadow');
await page.locator('[data-filter="Nature"]').click();A.ok(await page.locator('.tile-button').count()<24);
await page.locator('.tile-button').first().click();await page.locator('[data-filter="All"]').click();
await press('fit');await press('zoomIn');await press('zoomOut');await press('gridToggle');
const canvas=id('map');
const draw=async (x,y,end)=>{
 const b=await canvas.boundingBox(), start={x:b.x+(x+.5)*b.width/8,y:b.y+(y+.5)*b.height/8};
 await page.mouse.move(start.x,start.y);await page.mouse.down();
 if(end)await page.mouse.move(b.x+(end[0]+.5)*b.width/8,b.y+(end[1]+.5)*b.height/8,{steps:3});
 await page.mouse.up();
};
await draw(0,0,[3,0]);A.match(await text('tileCount'),/4 placed/);
await page.locator('[data-tool="picker"]').click();await draw(0,0);
await page.locator('[data-tool="rectangle"]').click();await draw(0,1,[2,3]);A.match(await text('tileCount'),/13 placed/);
await page.locator('[data-tool="erase"]').click();await draw(0,0);A.match(await text('tileCount'),/12 placed/);
await page.locator('[data-tool="fill"]').click();await draw(7,7);
A.match(await text('tileCount'),/63 placed/);
await press('undo');A.match(await text('tileCount'),/12 placed/);
await press('addLayer');await press('renameLayer');await id('layerNameInput').fill('Overlay');await press('confirmAction');
await press('layerDown');await press('layerUp');
await id('opacity').evaluate(el=>{el.value='45';el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));});
A.match(await text('opacityValue'),/45%/);
A.ok((await save()).layers.some(l=>l.name==='Overlay'));
await press('deleteLayer');await press('confirmAction');
A.equal((await save()).layers.some(l=>l.name==='Overlay'),false);
await canvas.focus();await page.keyboard.press('b');await page.keyboard.press('ArrowRight');await page.keyboard.press('Space');
A.match(await text('cursorReadout'),/X/);
checks.push('real mouse stroke, picker/rectangle/erase/fill, grid/fit/zoom, layers/opacity/delete, keyboard painting');
const artifact=async(name,ext)=>{const [file]=await Promise.all([page.waitForEvent('download'),press(name)]);A.match(file.suggestedFilename(),ext);return fs.readFileSync(await file.path());};
const saved=await artifact('saveProject',/\.tilehaven\.json$/);
A.equal(JSON.parse(saved).name,'QA Meadow');
await press('exportProject');
const png=await artifact('exportPng',/\.png$/);
A.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
const zip=await artifact('exportTiled',/\.zip$/);
A.equal(zip.subarray(0,4).toString('hex'),'504b0304');
A.ok(zip.includes(Buffer.from('tilehaven-atlas.png')));
await press('closeModal');
await id('fileInput').setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{')});
await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('Could not open'));
await id('fileInput').setInputFiles({name:'import.json',mimeType:'application/json',buffer:saved});
await press('confirmAction');A.equal(await id('mapName').inputValue(),'QA Meadow');
combine(await page.evaluate(()=>window.__tilehavenCoverage__));
await page.reload();
A.equal(await id('mapName').inputValue(),'QA Meadow');
combine(await page.evaluate(()=>window.__tilehavenCoverage__));
checks.push('editable map download, real PNG and Tiled atlas ZIP export, malformed/valid imports and reload');
// Keyboard editing works without a pointer, and layer restrictions still apply.
await press('newProject');
await id('newWidth').fill('8');await id('newHeight').fill('8');
await press('confirmAction');
await canvas.focus();
await page.keyboard.press('r');
await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowUp');
await page.keyboard.press('Space');
await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowDown');
await page.keyboard.press('Enter');
A.match(await text('tileCount'),/4 placed/);
await page.keyboard.press('i');await page.keyboard.press('Enter');
A.equal(await page.locator('[data-tool="paint"]').getAttribute('aria-pressed'),'true');
await page.keyboard.press('e');await page.keyboard.press('Enter');
A.match(await text('tileCount'),/3 placed/);
await page.keyboard.press('i');await page.keyboard.press('Enter');
A.match(await text('toast'),/cell is empty/);
const activeId=(await save()).activeLayerId;
await page.locator(`[data-lock="${activeId}"]`).click();
await canvas.focus();await page.keyboard.press('b');await page.keyboard.press('Space');
A.match(await text('toast'),/Unlock the active layer/);
await page.locator(`[data-lock="${activeId}"]`).click();
await page.locator(`[data-visible="${activeId}"]`).click();
await canvas.focus();await page.keyboard.press('Space');
A.match(await text('toast'),/Show the active layer/);
A.match(await text('tileCount'),/3 placed/);
await page.locator(`[data-visible="${activeId}"]`).click();
await press('renameLayer');await id('layerNameInput').fill('   ');await id('layerNameInput').press('Enter');
A.equal(await id('modal').isVisible(),true);
A.equal(await id('layerNameInput').evaluate(el=>el.validationMessage),'Give the layer a name.');
await id('layerNameInput').fill('Keyboard overlay');await id('layerNameInput').press('Enter');
A.ok((await save()).layers.some(layer=>layer.id===activeId&&layer.name==='Keyboard overlay'));
combine(await page.evaluate(()=>window.__tilehavenCoverage__));
checks.push('keyboard rectangle, picker and erase; hidden/locked layer guard; layer name validation');

const got=serverMessage(m=>m.saved);server.send('coverage');await got;
combine(JSON.parse(fs.readFileSync(report,'utf8')));
A.deepEqual(merge.files().sort(),sourceFiles.sort());
A.deepEqual(errors,[]);
const files=Object.fromEntries(sourceFiles.map(r=>[r,merge.fileCoverageFor(r).toSummary().toJSON()]));
console.log(JSON.stringify({head,browser:browser.version(),scope:'all authored app, model, archive, tile atlas and HTTP server roots; generated JS, tests and packaging excluded',metrics:merge.getCoverageSummary().toJSON(),files,nodeTests:13,browserChecks,checks,missing:Object.fromEntries(sourceFiles.map(name=>{const v=merge.fileCoverageFor(name);return [name,Object.entries(v.branchMap).flatMap(([id,b])=>v.b[id].flatMap((n,k)=>n?[]:[{line:b.loc.start.line,type:b.type,alternative:k}]))];}))},null,2));
}finally{await browser?.close();server.kill();}
} finally { if(path.dirname(fs.realpathSync(qa))!==fs.realpathSync(os.tmpdir())||!path.basename(qa).startsWith("tilehaven-report-"))throw Error("Unexpected temporary coverage path");fs.rmSync(qa,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
