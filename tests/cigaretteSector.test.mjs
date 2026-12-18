import test,{after,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import {mkdtemp,rm} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const dom=new JSDOM('<html><body></body></html>',{url:'http://localhost'});
for(const key of ['window','document','navigator','HTMLElement','Node','Event','CustomEvent','localStorage'])Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true});
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const React=(await import('react')).default;
const {MemoryRouter}=await import('react-router-dom');
const {render,act,cleanup}=await import('@testing-library/react');
const dir=await mkdtemp(new URL('../node_modules/cigarette-sector-',import.meta.url));
await build({stdin:{contents:"export * from './src/lib/categories'; export {useCigaretteSales} from './src/lib/useCigaretteSales'; export {TutorialGuide} from './src/components/TutorialGuide';",resolveDir:process.cwd(),loader:'ts'},
 bundle:true,packages:'external',platform:'node',format:'esm',jsx:'automatic',outfile:`${dir}/sector.mjs`});
const {BUSINESS_SECTORS,sectorSellsCigarettes,sectorSuggestsFractionalSales,hydrateCloudCategories,saveBusinessSector,useCigaretteSales,TutorialGuide}=await import(pathToFileURL(`${dir}/sector.mjs`));
afterEach(()=>{cleanup();hydrateCloudCategories(undefined,[],'mercearia');});
after(async()=>{await rm(dir,{recursive:true,force:true});dom.window.close();});

test('fractional sales belong to shops that sell goods; the sector only suggests the first answer',()=>{
 const enabled=Object.fromEntries(BUSINESS_SECTORS.map(sector=>[sector.id,sectorSellsCigarettes(sector.id)]));
 assert.deepEqual(enabled,{mercearia:true,servicos:false,bar_lanchonete:true,varejo_geral:true,outro:true});
 const suggested=Object.fromEntries(BUSINESS_SECTORS.map(sector=>[sector.id,sectorSuggestsFractionalSales(sector.id)]));
 assert.deepEqual(suggested,{mercearia:true,servicos:false,bar_lanchonete:true,varejo_geral:false,outro:false});
 assert.equal(sectorSellsCigarettes('setor-antigo-desconhecido'),true);
});

test('the setting follows the store sector live, from the cloud and from Ajustes',async()=>{
 let seen;function Probe(){seen=useCigaretteSales();return null;}
 hydrateCloudCategories('loja',[],'servicos');
 render(React.createElement(Probe));assert.equal(seen,false);
 await act(async()=>hydrateCloudCategories('loja',[],'mercearia'));assert.equal(seen,true);
 // Without a signed-in store nothing is sent to the cloud, so the local choice is not rolled back.
 hydrateCloudCategories(undefined,[],'mercearia');
 await act(async()=>saveBusinessSector('servicos'));assert.equal(seen,false);
 await act(async()=>saveBusinessSector('bar_lanchonete'));assert.equal(seen,true);
});

test('the guide only talks about cigarette formats in shops that sell them',async()=>{
 const guide=step=>render(React.createElement(MemoryRouter,null,React.createElement(TutorialGuide,{onClose(){},initialStepIndex:step})));
 for(const step of [0,1,3]){
  hydrateCloudCategories('loja',[],'servicos');let ui=guide(step);
  assert.doesNotMatch(ui.container.textContent,/cigarro|carteira|maço/i,`step ${step}`);cleanup();
  hydrateCloudCategories('loja',[],'mercearia');ui=guide(step);
  assert.match(ui.container.textContent,/cigarro|carteira|maço/i,`step ${step}`);cleanup();
 }
});

test('services never need stock: cart checks skip them and reorder rules ignore them',async()=>{
 const {calculateStockUpdates,isService}=await import('../src/lib/productUnits.ts');
 const {getReorderPoint}=await import('../src/lib/stockSuggestions.ts');
 const {buildReplenishment}=await import('../src/lib/replenishment.ts');
 const service={id:'s',name:'Corte',kind:'service',type:'comum',stock:0,safetyStock:0,maxStock:0,dailyAverageSales:3,replacementDays:2,unitsPerPackage:1,purchaseForm:'unidade'};
 const product={id:'p',name:'Shampoo',type:'comum',stock:1,safetyStock:2,maxStock:10,dailyAverageSales:1,replacementDays:2,unitsPerPackage:1,purchaseForm:'unidade'};
 assert.equal(isService(service),true);assert.equal(isService(product),false);
 assert.deepEqual(calculateStockUpdates([{product:service,quantity:5,stockDeduction:1},{product,quantity:1,stockDeduction:1}],[service,product]),[{id:'p',newStock:0}]);
 assert.ok(0>getReorderPoint(service));
 assert.deepEqual(buildReplenishment([service,product],[],[]).map(item=>item.product.id),['p']);
});
