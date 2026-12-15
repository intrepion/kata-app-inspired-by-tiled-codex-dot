
const os=require('node:os');
const A=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'), cp=require('node:child_process'), http=require('node:http');
const ts=require('typescript'), {createInstrumenter}=require('istanbul-lib-instrument'), C=require('istanbul-lib-coverage'), {chromium}=require('playwright');
(async()=>{
process.chdir(path.resolve(__dirname,'../..'));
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
for(const file of ['package.json','index.html','styles.css','favicon.svg','app.json','LICENSE','tests/archive.test.mjs','tests/model.test.mjs','tests/browser.html','tests/browser.js'])put(file,fs.readFileSync(file));
const merge=C.createCoverageMap({});
const combine=raw=>{for(const [filename,value] of Object.entries(raw)){A.ok(sourceFiles.includes(filename));for(const k of ['statementMap','fnMap','branchMap'])A.deepEqual(JSON.parse(JSON.stringify(value[k])),JSON.parse(JSON.stringify(layouts[filename][k])));}merge.merge(raw);};
put('coverage-model.cjs','process.on("exit", () => require("node:fs").writeFileSync('+JSON.stringify(nodeReport)+', JSON.stringify(globalThis.__tilehavenCoverage__)));');
put('suite.mjs',"await import('./tests/model.test.mjs');await import('./tests/archive.test.mjs');");
const modelLog=cp.execFileSync(process.execPath,['--require','./coverage-model.cjs','./suite.mjs'],{cwd:stage,encoding:'utf8'});
const passed=Number(/ pass (\d+)\b/.exec(modelLog)?.[1]);A.ok(passed>=13,'Expected all model regressions to run'); fs.writeFileSync(path.join(qa,'instrumented-model-results.txt'),modelLog);
combine(JSON.parse(fs.readFileSync(nodeReport,'utf8')));
put('coverage-server.cjs',[
 'const fs=require("node:fs"), http=require("node:http");',
 'const listen=http.Server.prototype.listen;',
 'http.Server.prototype.listen=function (port,host,callback) { this.once("listening",()=>process.send({port:this.address().port,requested:[port,host]})); return listen.call(this,0,"127.0.0.1",callback); };',
 'process.on("message", message=>{',
 ' if(message==="coverage") { fs.writeFileSync('+JSON.stringify(report)+',JSON.stringify(globalThis.__tilehavenCoverage__)); process.send({saved:true}); }',
 '});'
].join('\n'));
const fork=args=>cp.fork('scripts/server.mjs',args,{cwd:stage,execArgv:['--require','./coverage-server.cjs'],stdio:['ignore','pipe','pipe','ipc']});
let server=fork(['--port','0','--host','127.0.0.1']);
let browser, errors=[];
const serverMessage=predicate=>new Promise((resolve,reject)=>{
 const timeout=setTimeout(()=>{clean();reject(new Error('No server receipt'));},8000);
 const message=m=>{if(predicate(m)){clean();resolve(m);}};
 const fail=code=>{clean();reject(new Error('Server exited '+code));};
 const clean=()=>{clearTimeout(timeout);server.removeListener('message',message);server.removeListener('exit',fail);};
 server.on('message',message);server.on('exit',fail);
});
try{
const {port,requested}=await serverMessage(m=>m.port);A.deepEqual(requested,[0,'127.0.0.1']);
const url='http://127.0.0.1:'+port;

for(const name of ['/','/src/app.js','/app.json','/favicon.svg'])A.equal((await fetch(url+name)).status,200);
A.equal((await fetch(url+'/does-not-exist')).status,404);
const assets=await fetch(url+'/package.json');A.match(assets.headers.get('content-type'),/application\/json/);
const license=await fetch(url+'/LICENSE');A.equal(license.headers.get('content-type'),'application/octet-stream');A.match(await license.text(),/MIT License/);
browser=await chromium.launch({args:['--mute-audio']});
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

// Exercise browser shortcuts and edits that are not reached by the main raster suite.
if(await id("modal").isVisible())await press("closeModal");
await press('help');await canvas.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'g',bubbles:true})));
await id('modalBody').click({position:{x:8,y:8}});A.equal(await id('modal').isVisible(),true);
const dialogBox=await id('modal').boundingBox();
await page.mouse.click(dialogBox.x-10,dialogBox.y-10);A.equal(await id('modal').isVisible(),false);
await press('help');await id('modal').evaluate(el=>{
 const r=el.getBoundingClientRect();
 el.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:r.left+2,clientY:r.top+2}));
});
A.equal(await id('modal').isVisible(),true);await press('closeModal');
await press('loadMeadow');A.equal(await id('newTemplate').inputValue(),'meadow');
await id('newWidth').fill('3');await press('confirmAction');A.equal(await id('modal').isVisible(),true);
await id('newWidth').fill('8');await id('newHeight').fill('3');await press('confirmAction');A.equal(await id('modal').isVisible(),true);
await id('newHeight').fill('8');await id('newName').fill(' ');await press('confirmAction');
A.equal(await id('mapName').inputValue(),'Untitled world');
await id('mapName').fill(' ');await id('mapName').press('Tab');A.equal(await id('mapName').inputValue(),'Untitled world');
await page.locator('[data-tool="paint"]').click();
await id('mapName').fill('World');await id('mapName').press('e');
A.equal(await page.locator('[data-tool="paint"]').getAttribute('aria-pressed'),'true');
await id('mapName').fill('!!!');
const [unnamed]=await Promise.all([page.waitForEvent('download'),page.keyboard.press('Control+s')]);
A.equal(unnamed.suggestedFilename(),'tilehaven-map.tilehaven.json');A.equal(JSON.parse(fs.readFileSync(await unnamed.path())).name,'!!!');
await canvas.focus();
const [canvasSave]=await Promise.all([page.waitForEvent('download'),page.keyboard.press('Control+s')]);
A.deepEqual(JSON.parse(fs.readFileSync(await canvasSave.path())),JSON.parse(fs.readFileSync(await unnamed.path())));
await canvas.focus();await page.keyboard.press('Control+z');A.equal(await id('mapName').inputValue(),'Untitled world');
await page.keyboard.press('Meta+Shift+z');A.equal(await id('mapName').inputValue(),'!!!');
await page.keyboard.press('Meta+z');await page.keyboard.press('Control+y');A.equal(await id('mapName').inputValue(),'!!!');
const grid=await id('gridToggle').getAttribute('aria-pressed');
await page.keyboard.press('Control+g');A.equal(await id('gridToggle').getAttribute('aria-pressed'),grid);
await page.keyboard.press('Alt+g');A.equal(await id('gridToggle').getAttribute('aria-pressed'),grid);
await page.keyboard.press('g');A.notEqual(await id('gridToggle').getAttribute('aria-pressed'),grid);
await page.locator('[data-layer]').last().click();
const now=await save();A.notEqual(now.activeLayerId,activeId);
await id('layerList').evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));
A.equal((await save()).activeLayerId,now.activeLayerId);
await press('openProject');await id('fileInput').evaluate(el=>el.dispatchEvent(new Event('change')));
await id('fileInput').setInputFiles({name:'oversize.json',mimeType:'application/json',buffer:Buffer.alloc(2097153,32)});
await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('2 MB'));
A.equal(await id('mapName').inputValue(),'!!!');
await press('exportProject');
await page.evaluate(()=>{
 window.normalToBlob=HTMLCanvasElement.prototype.toBlob;
 HTMLCanvasElement.prototype.toBlob=function(cb){cb(null);};
});
await press('exportPng');await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('Could not encode PNG'));
await press('exportTiled');await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('Export failed'));
A.equal(await id('exportTiled').isEnabled(),true);
await page.evaluate(()=>{HTMLCanvasElement.prototype.toBlob=window.normalToBlob;delete window.normalToBlob;});
await press('closeModal');
await id('opacity').evaluate(el=>el.dispatchEvent(new Event('change',{bubbles:true})));
combine(await page.evaluate(()=>window.__tilehavenCoverage__));
checks.push('keyboard undo, redo and save; modal dismissal; map input validation; import size limit and raster encode failures');

// Pointer cancellation, shortcuts at history limits, and quotas use a fresh
// map so their assertions are independent of the example map's painted cells.
await press('newProject');await id('newWidth').fill('8');await id('newHeight').fill('8');await press('confirmAction');
A.match(await text('tileCount'),/^0 placed$/);
await canvas.focus();await page.keyboard.press('Control+z');await page.keyboard.press('Control+y');
A.match(await text('tileCount'),/^0 placed$/);
await page.keyboard.press('f');await page.keyboard.press('Space');
A.match(await text('tileCount'),/^64 placed$/);
await page.keyboard.press('Control+z');A.match(await text('tileCount'),/^0 placed$/);
await page.keyboard.press('e');
await page.locator('.tile-button').first().click();
A.equal(await page.locator('[data-tool="paint"]').getAttribute('aria-pressed'),'true');
await draw(0,0,[2,0]);await draw(0,0);
A.match(await text('tileCount'),/^3 placed$/);
await page.keyboard.press('e');await draw(0,0,[2,0]);
A.match(await text('tileCount'),/^0 placed$/);
await page.keyboard.press('b');
const box=await canvas.boundingBox(), mouseX=box.x+box.width*.23, mouseY=box.y+box.height*.23;
await page.mouse.move(mouseX,mouseY);await page.mouse.down();
await page.keyboard.press('ArrowRight');
await page.keyboard.press('e');await page.mouse.up();
A.match(await text('tileCount'),/^0 placed$/);
await page.keyboard.press('b');
await page.mouse.move(mouseX,mouseY);await page.mouse.down();
await page.keyboard.press('Escape');await page.mouse.up();
A.match(await text('tileCount'),/^0 placed$/);
await page.keyboard.press('r');await page.mouse.move(mouseX,mouseY);await page.mouse.down();
await page.mouse.move(box.x+box.width*.36,box.y+box.height*.36);
await page.mouse.move(box.x+box.width+10,box.y+box.height+10);
await page.mouse.up();A.match(await text('tileCount'),/^4 placed$/);
await canvas.evaluate(el=>{
 const r=el.getBoundingClientRect();
 el.dispatchEvent(new PointerEvent('pointerdown',{isPrimary:true,pointerId:90,clientX:r.left-5,clientY:r.top+10,bubbles:true}));
 el.dispatchEvent(new PointerEvent('pointermove',{isPrimary:true,pointerId:90,clientX:r.left-5,clientY:r.top+10,bubbles:true}));
 el.dispatchEvent(new PointerEvent('pointermove',{isPrimary:true,pointerId:90,clientX:r.left-5,clientY:r.top+10,bubbles:true}));
});
A.match(await text('tileCount'),/^4 placed$/);
await page.keyboard.press('b');
const currentLayer=(await save()).activeLayerId;
await page.locator(`[data-lock="${currentLayer}"]`).click();
await draw(7,7);
A.match(await text('toast'),/Unlock the active layer/);A.match(await text('tileCount'),/^4 placed$/);
await page.locator(`[data-lock="${currentLayer}"]`).click();
const beforeQuota=await save();
await page.evaluate(()=>{window.saveBeforeQuota=Storage.prototype.setItem;Storage.prototype.setItem=()=>{throw new DOMException('fixture quota','QuotaExceededError');};});
try{
 await draw(7,7);A.match(await text('tileCount'),/^5 placed$/);
 A.match(await text('saveStatus'),/storage unavailable/);A.deepEqual(await save(),beforeQuota);
}finally{
 await page.evaluate(()=>{Storage.prototype.setItem=window.saveBeforeQuota;delete window.saveBeforeQuota;});
}
await press('addLayer');A.match(await text('saveStatus'),/Saved in this browser/);
for(let i=0;i<4;i++)await press('addLayer');
A.equal(await page.locator('.layer').count(),8);
A.equal(await id('addLayer').isDisabled(),true);A.equal(await id('layerUp').isDisabled(),true);
for(let i=0;i<7;i++){await press('deleteLayer');await press('confirmAction');}
A.equal(await page.locator('.layer').count(),1);
A.equal(await id('deleteLayer').isDisabled(),true);A.equal(await id('layerDown').isDisabled(),true);
await canvas.focus();await page.keyboard.press('Control+z');
A.equal(await page.locator('.layer').count(),2);
await press('renameLayer');await id('layerNameInput').press('ArrowLeft');await press('cancelAction');
A.equal(await id('modal').isVisible(),false);
// Empty tile ID is an accepted public atlas draw input and should stay transparent.
const alpha=await page.evaluate(async()=>{
 const {drawTile}=await import('/src/tiles.js');
 const c=document.createElement('canvas');c.width=c.height=32;
 const ctx=c.getContext('2d');drawTile(ctx,0,0,0);
 return ctx.getImageData(0,0,32,32).data.some(Boolean);
});
A.equal(alpha,false);
combine(await page.evaluate(()=>window.__tilehavenCoverage__));
checks.push('real pointer cancellation and bounds, keyboard fill, autosave quota recovery and layer constraints');

const got=serverMessage(m=>m.saved);server.send('coverage');await got;
combine(JSON.parse(fs.readFileSync(report,'utf8')));
const closed=new Promise(resolve=>server.once('exit',resolve));server.kill();await closed;
server=fork([]);
const defaults=await serverMessage(m=>m.port);
A.deepEqual(defaults.requested,[4173,'127.0.0.1']);
const defaultReport=serverMessage(m=>m.saved);server.send('coverage');await defaultReport;
combine(JSON.parse(fs.readFileSync(report,'utf8')));
A.deepEqual(merge.files().sort(),sourceFiles.sort());
A.deepEqual(errors,[]);
if(process.argv[2])fs.writeFileSync(path.resolve(process.argv[2]),JSON.stringify(merge.toJSON()));
const files=Object.fromEntries(sourceFiles.map(r=>[r,merge.fileCoverageFor(r).toSummary().toJSON()]));
console.log(JSON.stringify({head,browser:browser.version(),scope:'all authored app, model, archive, tile atlas and HTTP server roots; generated JS, tests and packaging excluded',metrics:merge.getCoverageSummary().toJSON(),files,nodeTests:passed,browserChecks,checks,missing:Object.fromEntries(sourceFiles.map(name=>{const v=merge.fileCoverageFor(name);return [name,Object.entries(v.branchMap).flatMap(([id,b])=>v.b[id].flatMap((n,k)=>n?[]:[{line:b.loc.start.line,type:b.type,alternative:k}]))];}))},null,2));
}finally{await browser?.close();server.kill();}
} finally { if(path.dirname(fs.realpathSync(qa))!==fs.realpathSync(os.tmpdir())||!path.basename(qa).startsWith("tilehaven-report-"))throw Error("Unexpected temporary coverage path");fs.rmSync(qa,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
