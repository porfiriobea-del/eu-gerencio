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
const {render,act,fireEvent,cleanup}=await import('@testing-library/react');
const dir=await mkdtemp(new URL('../node_modules/stock-edit-regression-',import.meta.url));
const mocks={
 api:`export const subscribeProducts=cb=>{globalThis.__stockRefresh=cb;cb([globalThis.__stockProduct]);return()=>{};};export const subscribeTodaySales=cb=>{cb([]);return()=>{};};export const updateProduct=async(id,data)=>{globalThis.__stockSaveCalls=(globalThis.__stockSaveCalls||0)+1;await globalThis.__stockPending;if(globalThis.__stockFailure)throw globalThis.__stockFailure;globalThis.__stockSaved={id,data};};export const getProductDuplicates=async()=>[];export const adjustProductStock=async()=>{};export const addProduct=async data=>{globalThis.__stockAdded=data;};export const addMultipleProducts=async()=>{};export const deleteProduct=async()=>{};export const deleteMultipleProducts=async()=>{};export const recordMovement=async()=>{};export const mergeProducts=async()=>{};export const getEffectiveOwnerId=()=> 'owner';`,
 preferencesContext:`export const usePreferences=()=>({languageMode:globalThis.__stockMode||'neutral',isBasicMode:false,simpleViewMode:false,v:(key,fallback)=>fallback||key,entityName:plural=>plural?'Produtos':'Produto'});`,
 permissionsContext:`export const usePermissions=()=>({isOwner:true});`,
 categories:`export const getAllCategories=()=>['Cigarros','Diversos','Bebidas'];export const saveCustomCategory=()=>{};export const getSavedBusinessSector=()=>globalThis.__sector||'mercearia';export const sectorSuggestsFractionalSales=sector=>['mercearia','bar_lanchonete'].includes(sector);`,
 useCigaretteSales:`export const useCigaretteSales=()=>globalThis.__cigaretteSales!==false;`,
 cloudStore:`export const deleteField=()=>({deleted:true});`,
 usageReporting:`export const reportUsage=()=>{};`,
 actionFeedback:`export class ConfirmationTimeoutError extends Error{};export const showToast=()=>{};export const showActionError=()=>{};`,
 geminiProductScanner:`export const recognizeProductFromImage=async()=>({});export const prepareProductImage=async()=>'';`,
 MobileStockList:`import React from 'react';export const MobileStockList=({products,onEdit})=>React.createElement('button',{onClick:()=>onEdit(products[0])},'Editar teste');`
};
for(const name of ['CostPriceReview','ProductCosts','ReplenishmentDuplicates','ProductImage','CigarettePurchaseOptions','StockLevelSuggestion','ProductDuplicateDialog','PocketTip','CatalogImportModal','CameraCaptureModal']){
 const file=name==='ProductCosts'?'CostPriceReview':name;
 mocks[file]=(mocks[file]||'')+`export const ${name}=()=>null;`;
}
await build({stdin:{contents:"export {default as Stock} from './src/pages/Stock';",resolveDir:process.cwd()},bundle:true,packages:'external',platform:'node',format:'esm',jsx:'automatic',outfile:`${dir}/stock.mjs`,plugins:[{name:'mock',setup(b){b.onResolve({filter:/^react$/},()=>({path:'react',external:true}));b.onResolve({filter:/.*/},a=>{const name=a.path.split('/').at(-1);return mocks[name]?{path:name,namespace:'mock'}:undefined;});b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],loader:'js'}));}}]});
const {Stock}=await import(pathToFileURL(`${dir}/stock.mjs`));
afterEach(()=>{cleanup();localStorage.clear();delete globalThis.__stockProduct;delete globalThis.__stockSaved;delete globalThis.__stockMode;delete globalThis.__stockRefresh;delete globalThis.__stockFailure;delete globalThis.__stockPending;delete globalThis.__stockSaveCalls;delete globalThis.__cigaretteSales;delete globalThis.__sector;delete globalThis.__stockAdded;});
after(async()=>{await rm(dir,{recursive:true,force:true});dom.window.close();});
async function setup(type,overrides={}){
 globalThis.__stockProduct={id:'p1',name:'Produto ORIGINAL',type,stockUnit:type==='cigarro'?'carteira':'unidade',category:type==='cigarro'?'Cigarros':'Diversos',stock:type==='cigarro'?33.1:4,initialStock:4,safetyStock:0,maxStock:50,unitCost:1,basePrice:2,priceCart:5,purchaseForm:type==='cigarro'?'pacote':'unidade',unitsPerPackage:type==='cigarro'?10:1,supplierPackageUnits:10,createdAt:1,dailyAverageSales:0,replacementDays:3,...overrides};
 let ui;await act(async()=>{ui=render(React.createElement(MemoryRouter,null,React.createElement(Stock)));});
 await act(async()=>fireEvent.click(ui.getByRole('button',{name:'Editar teste'})));return ui;
}
for(const mode of ['basic','neutral','technical'])test(`stock edit retains the entered limits and saves exact cigarette fractions (${mode})`,async()=>{
 globalThis.__stockMode=mode;const ui=await setup('cigarro');
 const max=ui.getByPlaceholderText('Ex: 50');fireEvent.change(max,{target:{value:'100'}});assert.equal(max.value,'100');
 const reserve=ui.getByText('Reserva de segurança (além das vendas até a entrega)').parentElement.querySelector('input');
 fireEvent.change(reserve,{target:{value:'5'}});assert.equal(reserve.value,'5');
 const group=ui.getByText('Estoque Atual Físico em Prateleira/Depósito:').parentElement.parentElement;
 const [packages,loose]=group.querySelectorAll('input');
 fireEvent.change(packages,{target:{value:'2'}});fireEvent.change(loose,{target:{value:'3.05'}});
 assert.equal(loose.value,'3.05');assert.ok(ui.getByText('Total Atual Físico: 23 carteiras e 1 cigarro'));
 const form=max.closest('form');assert.equal(form.checkValidity(),true);
 await act(async()=>fireEvent.submit(form));
 assert.equal(globalThis.__stockSaved.id,'p1');assert.equal(globalThis.__stockSaved.data.stock,23.05);assert.equal(globalThis.__stockSaved.data.maxStock,100);assert.equal(globalThis.__stockSaved.data.safetyStock,5);
});
test('ordinary-product stock can be edited, cleared and entered again without disappearing',async()=>{
 const ui=await setup('comum');
 const input=ui.getByText('Estoque Atual Físico (Unidades) *').parentElement.querySelector('input');
 fireEvent.change(input,{target:{value:'12'}});assert.equal(input.value,'12');
 fireEvent.change(input,{target:{value:''}});assert.equal(input.value,'');
 fireEvent.change(input,{target:{value:'8'}});assert.equal(input.value,'8');
 await act(async()=>fireEvent.submit(input.closest('form')));assert.equal(globalThis.__stockSaved.data.stock,8);
});

for(const mode of ['basic','neutral','technical'])test(`Heineken Long saves 24 units and a 150 supplier package cost and reopens independently of FIFO (${mode})`,async()=>{
 globalThis.__stockMode=mode;const ui=await setup('comum',{name:'Heineken Long',category:'Bebidas',purchaseForm:'fardo',unitsPerPackage:6,unitCost:4.5,lastCost:5.5});
 const qty=ui.getByText(/^Quantas unidades vêm no fardo/).parentElement.querySelector('input');
 const cost=ui.getByPlaceholderText('Ex: 38.00');
 fireEvent.change(qty,{target:{value:''}});assert.equal(qty.value,'');
 fireEvent.change(qty,{target:{value:'24'}});fireEvent.change(cost,{target:{value:'150'}});
 assert.equal(qty.value,'24');assert.equal(cost.value,'150');assert.equal(cost.closest('form').checkValidity(),true);
 await act(async()=>fireEvent.submit(cost.closest('form')));
 const payload=globalThis.__stockSaved.data;assert.equal(payload.unitsPerPackage,24);assert.equal(payload.supplierPackageCost,150);assert.equal(payload.unitCost,6.25);assert.equal(payload.stock,undefined);assert.equal(payload.basePrice,undefined);
 // Simulate the server keeping the old FIFO cost, as it must for known existing lots.
 const updated={...globalThis.__stockProduct};for(const [key,value] of Object.entries(payload)){if(value&&typeof value==='object'&&value.deleted)delete updated[key];else updated[key]=value;}updated.unitCost=4.5;
 await act(async()=>globalThis.__stockRefresh([updated]));await act(async()=>fireEvent.click(ui.getByRole('button',{name:'Editar teste'})));
 assert.equal(ui.getByPlaceholderText('Ex: 38.00').value,'150');assert.equal(ui.getByText(/^Quantas unidades vêm no fardo/).parentElement.querySelector('input').value,'24');
});

test('editing an existing photo does not resend it when only packaging, supplier price and physical stock change',async()=>{
 const ui=await setup('comum',{name:'Heineken long',category:'Bebidas',purchaseForm:'fardo',unitsPerPackage:6,stock:27,initialStock:32,unitCost:0,imageUrl:'data:image/jpeg;base64,legacy-incomplete'});
 const qty=ui.getByText(/^Quantas unidades vêm no fardo/).parentElement.querySelector('input'),cost=ui.getByPlaceholderText('Ex: 38.00');
 fireEvent.change(qty,{target:{value:'24'}});fireEvent.change(cost,{target:{value:'150'}});
 const group=ui.getByText('Estoque Atual Físico em Prateleira/Depósito:').parentElement.parentElement;fireEvent.change(group.querySelectorAll('input')[1],{target:{value:'8'}});
 await act(async()=>fireEvent.submit(cost.closest('form')));
 const saved=globalThis.__stockSaved.data;assert.equal(saved.unitsPerPackage,24);assert.equal(saved.supplierPackageCost,150);assert.equal(saved.stock,32);assert.equal(saved.imageUrl,undefined);
});
for(const mode of ['basic','neutral','technical'])test(`save failure preserves the form, actual reason and editable values for retry (${mode})`,async t=>{
 t.mock.method(console,'warn',()=>{});globalThis.__stockMode=mode;const ui=await setup('comum');
 const max=ui.getByPlaceholderText('Ex: 50');fireEvent.change(max,{target:{value:'100'}});globalThis.__stockFailure=new Error('Os lotes não conferem com o estoque.');
 await act(async()=>fireEvent.submit(max.closest('form')));
 assert.equal(max.value,'100');assert.ok(ui.getByRole('alert').textContent.includes('Os lotes não conferem'));assert.ok(ui.getByRole('button',{name:'Salvar Produto'}));assert.equal(ui.getByRole('button',{name:'Salvar Produto'}).disabled,false);
 delete globalThis.__stockFailure;await act(async()=>fireEvent.submit(max.closest('form')));assert.equal(globalThis.__stockSaved.data.maxStock,100);assert.equal(ui.queryByPlaceholderText('Ex: 50'),null);
});
test('rapid repeated submits share one in-flight save and release the button only after confirmation',async()=>{
 let release;globalThis.__stockPending=new Promise(resolve=>{release=resolve;});const ui=await setup('comum');const form=ui.getByPlaceholderText('Ex: 50').closest('form');
 await act(async()=>{fireEvent.submit(form);fireEvent.submit(form);});assert.equal(globalThis.__stockSaveCalls,1);assert.ok(ui.getByRole('button',{name:'stock.saveWorking'}).disabled);
 await act(async()=>release());assert.equal(ui.queryByPlaceholderText('Ex: 50'),null);
});

async function openNewProduct(){
 globalThis.__stockProduct={id:'p1',name:'Produto ORIGINAL',type:'comum',stockUnit:'unidade',category:'Diversos',stock:4,initialStock:4,safetyStock:0,maxStock:50,unitCost:1,basePrice:2,purchaseForm:'unidade',unitsPerPackage:1,createdAt:1,dailyAverageSales:0,replacementDays:3};
 let ui;await act(async()=>{ui=render(React.createElement(MemoryRouter,null,React.createElement(Stock)));});
 await act(async()=>fireEvent.click(ui.getAllByRole('button',{name:/Novo Produto/})[0]));
 const category=ui.getByText('Categoria *').closest('.col-span-1').querySelector('select');assert.ok([...category.options].some(option=>option.value==='Cigarros'));
 return {ui,category};
}
const QUESTION='Você vende em valores diversificados/fracionados?';
const option=(ui,name)=>ui.getByRole('checkbox',{name});
test('service shops do not see the fractional question, and a cigarette category does not turn a product into cigarettes',async()=>{
 globalThis.__cigaretteSales=false;globalThis.__sector='servicos';const {ui,category}=await openNewProduct();
 assert.equal(ui.queryByText(QUESTION),null);assert.equal(ui.queryByRole('checkbox',{name:'Maço (para cigarro)'}),null);
 await act(async()=>fireEvent.change(category,{target:{value:'Cigarros'}}));
 assert.equal(ui.queryByText('Preços de Venda por Formato de Cigarro'),null);assert.equal(ui.queryByText(QUESTION),null);
});
test('a cigarette already registered keeps its question, maço and prices in a service shop',async()=>{
 globalThis.__cigaretteSales=false;const ui=await setup('cigarro',{priceUnit:0.5});
 assert.ok(ui.getByText(QUESTION));assert.equal(option(ui,'Maço (para cigarro)').checked,true);assert.equal(option(ui,'Unidade avulsa').checked,true);
 assert.ok(ui.getByText('Preços de Venda por Formato de Cigarro'));assert.ok(ui.getByLabelText(/Preço da Unidade Avulsa/));
});
test('mercearia starts with Sim, lets several formats be marked and saves unit + fardo for the register',async()=>{
 const {ui}=await openNewProduct();
 assert.ok(ui.getByText(QUESTION));assert.equal(ui.getByRole('radio',{name:'Sim'}).checked,true);
 for(const name of ['Unidade avulsa','Pacote','Fardo / Caixa','Maço (para cigarro)'])assert.ok(option(ui,name));
 assert.equal(option(ui,'Unidade avulsa').checked,true);
 await act(async()=>fireEvent.click(option(ui,'Fardo / Caixa')));
 assert.equal(option(ui,'Fardo / Caixa').checked,true);assert.equal(option(ui,'Unidade avulsa').checked,true);
 assert.ok(ui.getByText(/Venda por Fardo Fechado/));
 // Pacote and fardo/caixa share the single closed package of the product.
 await act(async()=>fireEvent.click(option(ui,'Pacote')));assert.equal(option(ui,'Fardo / Caixa').checked,false);assert.equal(option(ui,'Pacote').checked,true);
 await act(async()=>fireEvent.click(option(ui,'Fardo / Caixa')));
 const form=option(ui,'Pacote').closest('form');
 const name=[...form.querySelectorAll('input')].find(input=>input.type==='text'&&!input.placeholder.includes('http'));fireEvent.change(name,{target:{value:'Guaraná lata'}});
 const price=ui.getByText(/Preço de Venda da Unidade Avulsa/).parentElement.querySelector('input');fireEvent.change(price,{target:{value:'5'}});
 await act(async()=>fireEvent.submit(form));
 assert.deepEqual(globalThis.__stockAdded?.saleFormats,['unidade','fardo']);assert.equal(globalThis.__stockAdded.type,'comum');assert.equal(globalThis.__stockAdded.purchaseForm,'fardo');
 assert.equal(globalThis.__stockAdded.sellsFractional,undefined);
});
test('choosing maço turns the product into cigarette formats and unticking the single unit removes the avulso price',async()=>{
 const {ui}=await openNewProduct();
 await act(async()=>fireEvent.click(option(ui,'Maço (para cigarro)')));
 assert.ok(ui.getByText('Preços de Venda por Formato de Cigarro'));assert.ok(ui.getByLabelText(/Preço da Unidade Avulsa/));
 await act(async()=>fireEvent.click(option(ui,'Unidade avulsa')));assert.equal(ui.queryByLabelText(/Preço da Unidade Avulsa/),null);
 await act(async()=>fireEvent.click(option(ui,'Maço (para cigarro)')));assert.equal(ui.queryByText('Preços de Venda por Formato de Cigarro'),null);
});
test('answering Não keeps a simple product and blocks saving Sim without any format',async()=>{
 const {ui}=await openNewProduct();
 await act(async()=>fireEvent.click(ui.getByRole('radio',{name:'Não'})));assert.equal(ui.queryByRole('checkbox',{name:'Pacote'}),null);
 await act(async()=>fireEvent.click(ui.getByRole('radio',{name:'Sim'})));
 await act(async()=>fireEvent.click(option(ui,'Unidade avulsa')));
 const form=option(ui,'Pacote').closest('form');await act(async()=>fireEvent.submit(form));
 assert.equal(globalThis.__stockAdded,undefined);assert.ok(ui.getByText('Marque pelo menos uma forma de venda.'));
});
test('service shops register a service with price, material cost and duration, without purchase or stock fields',async()=>{
 globalThis.__cigaretteSales=false;globalThis.__sector='servicos';const {ui}=await openNewProduct();
 assert.ok(ui.getByRole('heading',{name:'Novo Serviço'}));
 assert.equal(ui.getByRole('radio',{name:/^Serviço/}).checked,true);
 const form=ui.getByLabelText(/Preço do serviço/).closest('form');
 assert.doesNotMatch(form.textContent,/Forma como você compra|Estoque Inicial|Estoque Atual Físico|Reserva de segurança|Validade/);
 fireEvent.change(ui.getByLabelText(/Nome do serviço/),{target:{value:'Manicure'}});
 fireEvent.change(ui.getByLabelText(/Preço do serviço/),{target:{value:'35'}});
 fireEvent.change(ui.getByLabelText(/Custo do material por atendimento/),{target:{value:'4'}});
 fireEvent.change(ui.getByLabelText(/Duração do atendimento/),{target:{value:'0'}});
 await act(async()=>fireEvent.submit(form));assert.equal(globalThis.__stockAdded,undefined);assert.ok(ui.getByText('Informe a duração em minutos (de 1 a 1440).'));
 fireEvent.change(ui.getByLabelText(/Duração do atendimento/),{target:{value:'45'}});
 assert.match(ui.getByText(/Lucro por atendimento/).closest('[role="status"]').textContent,/31/);
 await act(async()=>fireEvent.submit(form));
 const saved=globalThis.__stockAdded;
 assert.equal(saved.kind,'service');assert.equal(saved.serviceDurationMinutes,45);assert.equal(saved.basePrice,35);assert.equal(saved.unitCost,4);
 assert.equal(saved.stock,0);assert.equal(saved.safetyStock,0);assert.equal(saved.maxStock,0);assert.equal(saved.unitsPerPackage,1);assert.deepEqual(saved.saleFormats,['unidade']);
});
test('service shops can still register a product for resale with stock and purchases',async()=>{
 globalThis.__cigaretteSales=false;globalThis.__sector='servicos';const {ui}=await openNewProduct();
 await act(async()=>fireEvent.click(ui.getByRole('radio',{name:/^Produto para revenda/})));
 assert.ok(ui.getByRole('heading',{name:'Novo Produto'}));assert.ok(ui.getByText(/Forma como você compra/));assert.equal(ui.queryByLabelText(/Preço do serviço/),null);
 assert.equal(ui.queryByText(QUESTION),null);
});
test('an existing service opens as a service and product shops never see the service choice',async()=>{
 globalThis.__stockProduct={id:'s1',name:'Corte',type:'comum',kind:'service',serviceDurationMinutes:30,stockUnit:'unidade',category:'Diversos',stock:0,initialStock:0,safetyStock:0,maxStock:0,unitCost:2,basePrice:40,purchaseForm:'unidade',unitsPerPackage:1,createdAt:1,dailyAverageSales:0,replacementDays:0};
 let ui;await act(async()=>{ui=render(React.createElement(MemoryRouter,null,React.createElement(Stock)));});
 await act(async()=>fireEvent.click(ui.getByRole('button',{name:'Editar teste'})));
 assert.ok(ui.getByRole('heading',{name:'Editar Serviço'}));assert.equal(ui.getByLabelText(/Duração do atendimento/).value,'30');assert.equal(ui.queryByRole('radio',{name:/^Serviço/}),null);
 cleanup();const {ui:shop}=await openNewProduct();assert.equal(shop.queryByRole('radio',{name:/^Serviço/}),null);assert.ok(shop.getByText(/Forma como você compra/));
});
