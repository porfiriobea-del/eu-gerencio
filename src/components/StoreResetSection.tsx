import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {RotateCcw,X,DownloadCloud,TriangleAlert} from 'lucide-react';
import {resetStoreData,type StoreResetProducts,type StoreResetCustomers,type StoreResetResult} from '../lib/api';
import {generateFullUserDataBackup,downloadBackupJsonFile} from '../lib/backupService';
import {usePreferences} from '../lib/preferencesContext';
import {usePermissions} from '../lib/permissionsContext';
import {useModalViewport} from '../lib/useModalViewport';
import {showToast,withActionDeadline} from '../lib/actionFeedback';

const fill=(text:string,values:Record<string,string|number>)=>Object.entries(values).reduce((out,[key,value])=>out.split(`{${key}}`).join(String(value)),text);

/** Owner-only: erases operational history while keeping the account, store profile, settings and team. */
export function StoreResetSection(){
 const {v}=usePreferences(),{isOwner}=usePermissions();
 const [open,setOpen]=useState(false);
 if(!isOwner)return null;
 return <section aria-labelledby="store-reset-title" className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-surface p-5 sm:p-6 shadow-xs">
  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
   <div>
    <h2 id="store-reset-title" className="flex items-center gap-2 text-base font-bold text-foreground"><RotateCcw className="w-5 h-5 text-amber-600" aria-hidden="true"/>{v('reset.title')}</h2>
    <p className="mt-1 max-w-xl text-sm text-muted-foreground">{v('reset.description')}</p>
   </div>
   <button type="button" onClick={()=>setOpen(true)} className="min-h-11 shrink-0 whitespace-nowrap rounded-xl border border-amber-400 dark:border-amber-700 px-5 py-2.5 text-sm font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 flex items-center gap-2">
    <RotateCcw className="w-4 h-4" aria-hidden="true"/>{v('reset.open')}
   </button>
  </div>
  {open&&<StoreResetDialog onClose={()=>setOpen(false)}/>}
 </section>;
}

function StoreResetDialog({onClose}:{onClose:()=>void}){
 const {v}=usePreferences(),viewport=useModalViewport(true);
 const [products,setProducts]=useState<StoreResetProducts>('zero'),[customers,setCustomers]=useState<StoreResetCustomers>('zero');
 const [typed,setTyped]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState<StoreResetResult|null>(null);
 const [backup,setBackup]=useState<'idle'|'busy'|'done'|'failed'>('idle');
 const lock=useRef(false);
 const word=v('reset.word'),confirmed=typed.trim().toUpperCase()===word.toUpperCase();
 const close=()=>{if(!lock.current)onClose();};
 useEffect(()=>{
  const previous=document.activeElement as HTMLElement|null,before=document.body.style.overflow;
  document.body.style.overflow='hidden';
  const key=(e:KeyboardEvent)=>{
   if(e.key==='Escape'&&!lock.current)onClose();
   if(e.key==='Tab'){const nodes=Array.from(document.getElementById('store-reset-form')?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),summary')||[]),first=nodes[0],last=nodes.at(-1);
    if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}
  };
  document.addEventListener('keydown',key);
  return()=>{document.body.style.overflow=before;document.removeEventListener('keydown',key);if(previous?.isConnected)previous.focus();};
 },[onClose]);
 const downloadBackup=async()=>{
  if(backup==='busy')return;setBackup('busy');
  try{downloadBackupJsonFile(await generateFullUserDataBackup());setBackup('done');}catch{setBackup('failed');}
 };
 const submit=async(e:React.FormEvent)=>{
  e.preventDefault();if(lock.current||!confirmed)return;
  lock.current=true;setBusy(true);setError('');
  try{
   const result=await withActionDeadline(resetStoreData,120000)({products,customers});
   setDone(result);showToast(v('reset.done'));
  }catch(err){
   const message=err instanceof Error?err.message:'';
   setError(message===v('access.cancelled')?v('reset.cancelled'):message.startsWith('Esta ação')?message:v('reset.failed'));
  }finally{lock.current=false;setBusy(false);}
 };
 const option=(name:string,value:string,current:string,set:(value:any)=>void,label:string,danger=false)=>
  <label className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm ${current===value?'border-primary bg-palette-1/40':'border-border'}`}>
   <input type="radio" name={name} value={value} checked={current===value} onChange={()=>set(value)} className="mt-0.5"/>
   <span className={danger?'text-red-700 dark:text-red-400 font-medium':''}>{label}</span>
  </label>;
 return createPortal(<div className="fixed inset-x-0 z-[100] bg-black/60 flex items-center justify-center p-3" style={{top:viewport.top,height:viewport.height}} onMouseDown={e=>{if(e.target===e.currentTarget)close();}}>
  <section role="dialog" aria-modal="true" aria-labelledby="store-reset-dialog-title" className="w-full max-w-xl flex flex-col overflow-hidden rounded-2xl bg-surface text-foreground border border-border shadow-2xl" style={{maxHeight:'100%',overscrollBehavior:'contain'}}>
   <form id="store-reset-form" onSubmit={submit} className="flex flex-1 flex-col min-h-0 max-h-full">
    <header className="shrink-0 p-4 border-b border-border flex justify-between gap-3">
     <div><h2 id="store-reset-dialog-title" className="font-bold text-lg">{v('reset.modalTitle')}</h2><p className="text-xs font-semibold text-red-700 dark:text-red-400 flex items-center gap-1"><TriangleAlert className="w-3.5 h-3.5" aria-hidden="true"/>{v('reset.irreversible')}</p></div>
     <button type="button" disabled={busy} aria-label={v('reset.close')} onClick={close}><X className="w-5 h-5"/></button>
    </header>
    {done?<div className="p-5 space-y-3" role="status">
     <p className="font-bold text-emerald-700 dark:text-emerald-400">{v('reset.done')}</p>
     <p className="text-sm text-muted-foreground">{fill(v('reset.doneDetails'),{sales:done.sales??0,purchases:done.purchases??0,movements:done.movements??0})}</p>
     <div className="flex justify-end"><button type="button" autoFocus onClick={onClose} className="min-h-11 rounded-xl bg-primary text-primary-foreground px-5 py-2.5 font-bold">{v('reset.close')}</button></div>
    </div>:<>
    <div className="flex-1 min-h-0 overflow-y-auto p-4" style={{WebkitOverflowScrolling:'touch',overscrollBehavior:'contain'}}><fieldset disabled={busy} className="min-w-0 space-y-4">
     <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50/60 dark:bg-red-950/30 p-3">
      <h3 className="text-sm font-bold text-red-800 dark:text-red-300">{v('reset.erased')}</h3>
      <p className="text-sm text-red-900/80 dark:text-red-200/80">{v('reset.erasedList')}</p>
     </div>
     <div className="space-y-2" role="radiogroup" aria-labelledby="store-reset-products">
      <h3 id="store-reset-products" className="text-sm font-bold">{v('reset.productsLabel')}</h3>
      {option('reset-products','zero',products,setProducts,v('reset.productsZero'))}
      {option('reset-products','keep',products,setProducts,v('reset.productsKeep'))}
      {option('reset-products','delete',products,setProducts,v('reset.productsDelete'),true)}
     </div>
     <div className="space-y-2" role="radiogroup" aria-labelledby="store-reset-customers">
      <h3 id="store-reset-customers" className="text-sm font-bold">{v('reset.customersLabel')}</h3>
      {option('reset-customers','zero',customers,setCustomers,v('reset.customersZero'))}
      {option('reset-customers','delete',customers,setCustomers,v('reset.customersDelete'),true)}
     </div>
     <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/30 p-3">
      <h3 className="text-sm font-bold text-emerald-800 dark:text-emerald-300">{v('reset.kept')}</h3>
      <p className="text-sm text-emerald-900/80 dark:text-emerald-200/80">{v('reset.keptList')}</p>
     </div>
     {products!=='delete'&&<details className="rounded-xl border border-border p-3 text-sm"><summary className="cursor-pointer font-medium">{v('reset.stockHelpTitle')}</summary><p className="mt-2 text-muted-foreground">{v('reset.stockHelp')}</p></details>}
     <div className="rounded-xl border border-amber-300 dark:border-amber-800 p-3 space-y-2">
      <p className="text-sm">{v('reset.backupHint')}</p>
      <button type="button" onClick={downloadBackup} disabled={backup==='busy'} className="min-h-11 rounded-xl border border-border px-4 py-2 text-sm font-medium flex items-center gap-2 disabled:opacity-50"><DownloadCloud className="w-4 h-4" aria-hidden="true"/>{v(backup==='busy'?'reset.backupBusy':'reset.backup')}</button>
      {backup==='done'&&<p className="text-xs text-emerald-700 dark:text-emerald-400" role="status">{v('reset.backupDone')}</p>}
      {backup==='failed'&&<p className="text-xs text-red-600" role="alert">{v('reset.backupFailed')}</p>}
     </div>
     <label className="block text-sm" htmlFor="store-reset-word">{fill(v('reset.typeToConfirm'),{word})}</label>
     <input id="store-reset-word" type="text" autoComplete="off" autoCapitalize="characters" value={typed} onChange={e=>{setTyped(e.target.value);setError('');}} placeholder={word} className="w-full min-h-11 rounded-xl border border-border bg-background p-3 uppercase"/>
     {error&&<p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </fieldset></div>
    <footer className="shrink-0 p-4 border-t border-border bg-surface flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
     <button type="button" disabled={busy} onClick={close} className="w-full sm:w-auto min-h-11 rounded-xl border border-border px-4 py-2.5">{v('ui.cancel','Cancelar')}</button>
     <button type="submit" disabled={busy||!confirmed} className="w-full sm:w-auto min-h-11 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold px-4 py-2.5 disabled:opacity-40">{v(busy?'reset.busy':'reset.confirm')}</button>
    </footer>
    </>}
   </form>
  </section>
 </div>,document.body);
}
