import {correctedPurchase,correctedProductCosts,type PurchaseCorrection} from './purchaseCorrection';
import {inventoryLots,receiptLots,lotFields,consumeLots,restoreLots,stockTicks} from './fifoCost';
import {costPriceReview,changedPrices} from './costPricing';
import { bonusCost, validBonusRule } from './purchaseBonus';
import { stockLimitError } from './replenishment';
import {configureAccess,normalizeAccessRole,getAccessState,requireManagement,requireOwner,requestDeletionApproval} from './accessControl';
import {workforceRpc} from './workforceApi';
import { assertEmployeePin, assertTemporaryEmployeePin, invitationStoreName } from './teamInvitation';
import { validateNotebook, moneyCents, notebookSum, type NotebookEntry } from './debtNotebook';
import { storeProductImage, isEmbeddedProductImage } from './productImages';
import { calculatePayment, paymentLabel, saleFee } from './paymentFees';
import { soldBaseQuantity } from './productSalesRanking';
import { findDuplicateProducts, isDuplicateProduct, similarProductNames } from './duplicateDetector';
import { supabase } from './supabase';
import { reportUsage } from './usageReporting';
import { exportFeedbackToSheets } from './feedbackSheets';
import { type CatalogProduct } from './standardCatalog';
import { executeCatalogImport, catalogDocumentId } from './catalogImport';
import { withActionDeadline, ConfirmationTimeoutError } from './actionFeedback';
import { formatProductStock, formatCigaretteStock, normalizeCigaretteStock, cigaretteStockFields, isValidStockQuantity, getCigaretteFormats } from './productUnits';
import { collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, query, where, orderBy, onSnapshot, writeBatch, runTransaction } from './cloudStore';
import { db, enqueueCloudWrite } from './cloudStore';
import { auth } from './firebase';
import { 
  OperationType, 
  Product, 
  Customer, 
  Sale, 
  SaleItem, 
  Payment, 
  Settings,
  BonusRule,
  CashClosure, 
  MonthlyFinancials, 
  Purchase, 
  Feedback, 
  Employee, 
  Movement, 
  MovementType,
  TeamInvitation,
  UserStore
} from '../types';

export function removeUndefinedFields<T extends Record<string, any>>(obj: T): Partial<T> {
  const clean: any = {};
  for (const key of Object.keys(obj)) {
    if (obj[key] !== undefined) {
      clean[key] = obj[key];
    }
  }
  return clean;
}

export function handleCloudError(error: unknown, operationType: OperationType, path: string | null) {
  if (error instanceof ConfirmationTimeoutError) throw error;
  const errCode = (error as any)?.code;
  const errMsg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  const isOfflineOrUnavailable = 
    errCode === 'unavailable' || 
    errCode === 'deadline-exceeded' || 
    errCode === 'failed-precondition' ||
    errMsg.includes('offline') || 
    errMsg.includes('unavailable') ||
    errMsg.includes('could not reach cloud firestore') ||
    errMsg.includes('backend didn\'t respond') ||
    errMsg.includes('network') ||
    errMsg.includes('connection failed') ||
    errMsg.includes('the operation could not be completed');

  console.error('[Supabase]', { operationType, path, code: errCode });
  if (isOfflineOrUnavailable && typeof window !== 'undefined') window.dispatchEvent(new Event('cloud-offline'));
  throw error instanceof Error ? error : new Error('Não foi possível confirmar a operação na nuvem.');
}

// ---------------------------------------------------------------------------
// ACTIVE STORE / SUB-ACCOUNT MANAGEMENT (EQUIPE & MULTI-USUÁRIO)
// ---------------------------------------------------------------------------
export interface ActiveStoreSession {
  storeOwnerId: string;
  storeName?: string;
  isEmployee: boolean;
  employeeId?: string;
  employeeName?: string;
  employeeRole?: string;
  employeeEmail?: string;
}

let activeStoreSession: ActiveStoreSession | null = null;
export const getActiveStoreSession = (): ActiveStoreSession | null => activeStoreSession;
export const setActiveStoreSession = (session: ActiveStoreSession | null) => {
  activeStoreSession = session;
  configureAccess({role:session?.isEmployee?normalizeAccessRole(session.employeeRole):'owner',storeId:session?.storeOwnerId || auth.currentUser?.uid || '',scoped:!!session?.isEmployee,employeeId:session?.employeeId});
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('store-session-changed', { detail: session }));
};
if (typeof window !== 'undefined') window.addEventListener('auth-user-changed', () => {
  setActiveStoreSession(null);
  setActiveEmployeeStorage(null);
});

export const getEffectiveOwnerId = (): string => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid) return '';
  const session = getActiveStoreSession();
  if (session && session.storeOwnerId) {
    return session.storeOwnerId;
  }
  return currentUid;
};

// ---------------------------------------------------------------------------
// SETTINGS
// ---------------------------------------------------------------------------
export const subscribeSettings = (callback: (s: Settings | null) => void, onError?: (error: unknown) => void) => {
  const uid = getEffectiveOwnerId();
  if (!uid) return () => {};
  return onSnapshot(doc(db, 'settings', uid), (snapshot) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('cloud-online'));
    }
    if (snapshot.exists()) {
      callback({ id: snapshot.id, ...snapshot.data() } as Settings);
    } else {
      callback(null);
    }
  }, onError || ((error) => handleCloudError(error, OperationType.GET, `settings/${uid}`)));
};

export const saveStoreProfile = async (profile: {storeName: string, cnpj: string, phone: string, email: string, languageMode?: 'technical' | 'neutral' | 'basic', businessSector?: string, customCategories?: string[]}) => {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Entre na sua conta para salvar o comércio.');
  try {
    const initial: Settings = {
      ...profile,
      currency: 'BRL', fontSize: 'normal', simpleViewMode: profile.languageMode === 'basic',
      theme: 'standard',
      darkMode: false,
      defaultMargin: 30,
      dailyGoal: 500,
      languageMode: profile.languageMode || 'neutral',
      businessSector: profile.businessSector || 'mercearia',
      ownerId: uid,
      updatedAt: Date.now()
    };
    await setDoc(doc(db, 'settings', uid), initial);
  } catch (error) {
    handleCloudError(error, OperationType.WRITE, `settings/${uid}`);
  }
};

export const updateSettings = withActionDeadline(async (data: Partial<Settings>) => {
  if (data.currency !== undefined && !['BRL','USD','EUR'].includes(data.currency)) throw new Error('Selecione BRL, USD ou EUR.');
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  const path = `settings/${uid}`;
  try {
    const { id, ...cleanData } = data as any;
    const settingsRef = doc(db, 'settings', uid);
    const d = await getDoc(settingsRef);
    const now = Date.now();
    if (d.exists()) {
      await updateDoc(settingsRef, { ...cleanData, updatedAt: now });
    } else {
      const initial: Settings = {
        ...cleanData,
        currency: cleanData.currency || 'BRL',
        storeName: cleanData.storeName || 'Eu Gerencio!',
        cnpj: cleanData.cnpj || '',
        phone: cleanData.phone || '',
        email: cleanData.email || auth.currentUser?.email || '',
        theme: cleanData.theme || 'standard',
        darkMode: cleanData.darkMode ?? false,
        defaultMargin: typeof cleanData.defaultMargin === 'number' ? cleanData.defaultMargin : 30,
        dailyGoal: typeof cleanData.dailyGoal === 'number' ? cleanData.dailyGoal : 500,
        ownerId: uid,
        updatedAt: now
      };
      await setDoc(settingsRef, initial);
    }
  } catch (error) {
    handleCloudError(error, OperationType.WRITE, path);
    throw error;
  }
});

// ---------------------------------------------------------------------------
// PRODUCTS
// ---------------------------------------------------------------------------
export const subscribeProducts = (callback: (p: Product[]) => void) => {
  const uid=getEffectiveOwnerId();if(!uid)return()=>{};
  let products:Product[]|undefined,purchases:Purchase[]|undefined;
  const employee=getAccessState().role==='employee';
  const deliver=()=>{
    if(!products || (!employee && !purchases))return;
    callback(products.map(p=>employee?p:{...p,...lotFields(p,inventoryLots(p,purchases))}));
  };
  const stopProducts=onSnapshot(query(collection(db,'products'),where('ownerId','==',uid)),snapshot=>{
    products=snapshot.docs.map(d=>normalizeCigaretteStock({...d.data(),id:d.id} as Product)).filter(p=>!p.mergedIntoId);deliver();
  },error=>handleCloudError(error,OperationType.LIST,'products'));
  const stopPurchases=employee?()=>{}:onSnapshot(query(collection(db,'purchases'),where('ownerId','==',uid)),snapshot=>{
    purchases=snapshot.docs.map(d=>({...d.data(),id:d.id} as Purchase));deliver();
  },error=>handleCloudError(error,OperationType.LIST,'purchases'));
  return()=>{stopProducts();stopPurchases();};
};

export const addProduct = withActionDeadline(async (product: Omit<Product, 'id'|'ownerId'|'createdAt'|'updatedAt'>) => {
  if (stockLimitError(product)) throw new Error('O estoque máximo precisa ser igual ou maior que o estoque de segurança.');
  requireManagement();
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  const path = 'products';
  try {
    const ref = doc(collection(db, path));
    const now = Date.now();
    product = { ...product, imageUrl: await storeProductImage(product.imageUrl, uid) };
    const cleanProduct = removeUndefinedFields(normalizeCigaretteStock(product) as any);
    await setDoc(ref, {
      ...cleanProduct,
      ownerId: uid,
      createdAt: now,
      updatedAt: now
    });

    reportUsage('produto_cadastrado', uid);
    const activeEmp = getActiveEmployeeStorage();
    recordMovement({
      sourceOwnerId: uid,
      timestamp: now,
      employeeId: activeEmp.id,
      employeeName: activeEmp.name,
      employeeRole: activeEmp.role,
      type: 'product_create',
      description: `Produto cadastrado: "${product.name}" (${product.category}) • Estoque: ${formatProductStock(product)}`,
      entityId: ref.id,
      entityName: product.name,
      quantity: product.stock,
      amount: product.basePrice
    }).catch(() => {});
  } catch (err) {
    handleCloudError(err, OperationType.CREATE, path);
  }
});

export const addMultipleProducts = withActionDeadline(async (productsList: Omit<Product, 'id'|'ownerId'|'createdAt'|'updatedAt'>[]): Promise<number> => {
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  if (!productsList || productsList.length === 0) return 0;
  if (productsList.some(stockLimitError)) throw new Error('O estoque máximo precisa ser igual ou maior que o estoque de segurança.');

  const path = 'products';
  const now = Date.now();
  let count = 0;

  // Atomic Supabase RPC supports up to 500 operations per batch
  const CHUNK_SIZE = 400;
  for (let i = 0; i < productsList.length; i += CHUNK_SIZE) {
    const chunk = productsList.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);

    for (const original of chunk) {
      const prod = { ...original, imageUrl: await storeProductImage(original.imageUrl, uid) };
      const ref = doc(collection(db, path));
      const cleanProduct = removeUndefinedFields(normalizeCigaretteStock(prod) as any);
      batch.set(ref, {
        ...cleanProduct,
        ownerId: uid,
        createdAt: now,
        updatedAt: now
      });
      count++;
    }

    try {
      await batch.commit();
    } catch (err) {
      handleCloudError(err, OperationType.CREATE, path);
    }
  }

  const activeEmp = getActiveEmployeeStorage();
  recordMovement({
      sourceOwnerId: uid,
    timestamp: now,
    employeeId: activeEmp.id,
    employeeName: activeEmp.name,
    employeeRole: activeEmp.role,
    type: 'product_create',
    description: `Importação rápida de estoque: ${count} produtos cadastrados no catálogo`,
    quantity: count
  }).catch(() => {});

  reportUsage('produto_cadastrado', uid);
  return count;
});

// Apply quick stock entries to the current database balance, not a stale UI snapshot.
function withProductWriteQueue<A extends unknown[], R>(action: (id: string, ...args: A) => Promise<R>) {
  return (id: string, ...args: A): Promise<R> => {
    const ownerId = getEffectiveOwnerId();
    return enqueueCloudWrite(`products/${ownerId}/${id}`, () => {
      if (!ownerId || getEffectiveOwnerId() !== ownerId) throw new Error('A sessão da loja mudou. Entre novamente antes de alterar o estoque.');
      // Keep the queue locked until the actual operation finishes, including retries.
      // Individual HTTP requests are bounded by fetchCloud's timeout.
      return action(id, ...args);
    });
  };
}
export const adjustProductStock = withProductWriteQueue(async (id: string, individualUnits: number) => {
  requireManagement();
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  if (!isValidStockQuantity(Math.abs(individualUnits))) throw new Error('Quantidade inválida: use incrementos de 0,05 carteira.');
  const result = await runTransaction(db, async transaction => {
    const ref = doc(db, 'products', id);
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists()) throw new Error('Produto não encontrado.');
    const product = normalizeCigaretteStock(snapshot.data() as Product);
    if (product.mergedIntoId) throw new Error('Este produto foi mesclado. Abra o produto existente.');
    if (product.type !== 'cigarro' && !Number.isSafeInteger(individualUnits)) throw new Error('Informe unidades inteiras para este produto.');
    if (product.ownerId !== uid) throw new Error('Sem acesso a este produto.');
    const newStock = (Math.round(Number(product.stock) * 20) + Math.round(individualUnits * 20)) / 20;
    if (newStock < 0) throw new Error('Estoque insuficiente.');
    const lots=await loadInventoryLots(product,id);
    const next=individualUnits<0?consumeLots(lots,-individualUnits).lots:[...lots,{id:`adjustment:${crypto.randomUUID()}`,kind:'adjustment' as const,quantity:individualUnits,unitCost:product.unitCost || 0,createdAt:Date.now()}];
    transaction.update(ref, { ...cigaretteStockFields(product),...lotFields(product,next),stock:newStock,updatedAt:Date.now() });
    return { name: product.name, type: product.type, stock: newStock, newStock };
  });
  recordMovement({
      sourceOwnerId: uid,
    type: 'product_update', entityId: id, entityName: result.name,
    description: `Estoque de ${result.name}: ${individualUnits > 0 ? '+' : '−'}${formatProductStock(result, Math.abs(individualUnits))}; estoque agora ${formatProductStock(result)}.`,
    quantity: individualUnits
  }).catch(() => {});
  return result.newStock;
});

function priceAudit(productId:string,product:Product,changes:ReturnType<typeof changedPrices>,uid:string,now:number) {
  const actor=getActiveEmployeeStorage();
  return removeUndefinedFields({ownerId:uid,createdAt:now,timestamp:now,type:'product_update',
    entityId:productId,entityName:product.name,employeeId:actor.id,employeeName:actor.id==='owner'?(auth.currentUser?.displayName || actor.name):actor.name,employeeRole:actor.role,
    actorUserId:auth.currentUser?.uid,priceChanges:changes,
    previousValue:changes.length===1?changes[0].oldPrice:undefined,newValue:changes.length===1?changes[0].newPrice:undefined,
    description:`Preço de "${product.name}": ${changes.map(c=>`${({basePrice:'Unidade',pricePackage:'Embalagem',pricePack:'10 carteiras',priceCart:'Carteira',priceHalfCart:'Meia carteira',priceUnit:'Unidade avulsa',promoPrice:'Promoção'})[c.field]}: ${c.oldPrice.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})} → ${c.newPrice.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})}`).join('; ')}`});
}

export const updateProduct = withProductWriteQueue(async (id: string, data: Partial<Product>) => {
  requireManagement();
  const {lastCost:_lastCost,pendingPriceReview:_pending,fifoLots:_lots,initialUnitCost:_initial,...editable}=data;data=editable;
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  let imageUpload:Promise<string|undefined>|undefined;
  const priceMovementRef=doc(collection(db,'movements'));
  const costReviewId=crypto.randomUUID();
  try {
    const now = Date.now();
    const changedProduct = await runTransaction(db, async transaction => {
      const ref = doc(db, 'products', id);
      const current = await transaction.get(ref);
      if (!current.exists()) throw new Error('Produto não encontrado.');
      if(current.data().ownerId!==uid)throw new Error('Sem acesso a este produto.');
      const fields={...data};
      if(fields.imageUrl!==undefined){
        if(fields.imageUrl===current.data().imageUrl)delete fields.imageUrl;
        else fields.imageUrl=await(imageUpload??=storeProductImage(fields.imageUrl,uid));
      }
      if(data.unitsPerPackage!==undefined&&(!Number.isSafeInteger(data.unitsPerPackage)||data.unitsPerPackage<1))throw new Error('Informe uma quantidade inteira de unidades por embalagem.');
      if(data.supplierPackageCost!==undefined&&typeof data.supplierPackageCost==='number'&&(!Number.isFinite(data.supplierPackageCost)||data.supplierPackageCost<0||Math.abs(data.supplierPackageCost*100-Math.round(data.supplierPackageCost*100))>1e-7))throw new Error('Informe um valor válido para a embalagem.');
      if (current.data().mergedIntoId) throw new Error('Este produto foi mesclado. Abra o produto existente.');
      const stockFields = cigaretteStockFields(current.data() as Product);
      const merged = normalizeCigaretteStock({ ...current.data(), ...stockFields, ...fields } as Product);
      if ((data.maxStock !== undefined || data.safetyStock !== undefined) && stockLimitError(merged)) throw new Error('O estoque máximo precisa ser igual ou maior que o estoque de segurança.');
      if (merged.type === 'cigarro' && (!isValidStockQuantity(merged.stock) || (merged.initialStock !== undefined && !isValidStockQuantity(merged.initialStock)))) throw new Error('Estoque inválido: use carteiras em passos de 0,05.');
      const before=normalizeCigaretteStock(current.data() as Product);
      let lots=await loadInventoryLots(before,id);
      const difference=stockTicks(merged.stock)-stockTicks(before.stock);
      if(difference<0)lots=consumeLots(lots,-difference/20).lots;
      if(difference>0)lots.push({id:`adjustment:${costReviewId}`,kind:'adjustment',quantity:difference/20,unitCost:merged.unitCost || 0,createdAt:now});
      // Supplying a missing cost is explicit; known historical lot costs remain immutable.
      if(data.unitCost!==undefined && data.unitCost>0)lots=lots.map(l=>l.unitCost>0?l:{...l,id:`${l.id}:priced:${costReviewId}`,unitCost:data.unitCost!});
      Object.assign(merged,lotFields(merged,lots));
      const changes=changedPrices(before,merged);
      // Services have a fixed material cost, not purchase lots, so a cost change never opens a price review.
      const pending=merged.kind==='service'||changes.length?null:data.unitCost!==undefined && merged.unitCost!==before.unitCost?costPriceReview(before,merged.unitCost,costReviewId,now):before.pendingPriceReview;
      transaction.update(ref, { ...removeUndefinedFields({ ...stockFields, ...fields, ...cigaretteStockFields(merged),...lotFields(merged,lots),pendingPriceReview:pending }), updatedAt: now });
      if(changes.length) transaction.set(priceMovementRef,priceAudit(id,merged,changes,uid,now));
      return {...merged,__pricesAudited:changes.length>0};
    });

    const activeEmp = getActiveEmployeeStorage();
    const descParts: string[] = [];
    if (data.name) descParts.push(`nome: "${data.name}"`);
    if (data.stock !== undefined) descParts.push(`estoque: ${formatProductStock(changedProduct)}`);
    if (data.basePrice !== undefined) descParts.push(`preço atualizado para ${data.basePrice.toFixed(2)}`);
    if (typeof data.supplierPackageCost === 'number') descParts.push(`referência da embalagem: ${data.supplierPackageCost.toFixed(2)}`);
    else if (data.unitCost !== undefined) descParts.push(`custo do lote: ${changedProduct.unitCost.toFixed(2)}`);

    if(!changedProduct.__pricesAudited) recordMovement({
      sourceOwnerId: uid,
      timestamp: now,
      employeeId: activeEmp.id,
      employeeName: activeEmp.name,
      employeeRole: activeEmp.role,
      type: 'product_update',
      description: `Produto atualizado ${data.name ? `"${data.name}"` : `ID ${id.slice(0, 6)}`}: ${descParts.join(', ') || 'dados alterados'}`,
      entityId: id,
      entityName: data.name,
      quantity: data.stock,
      amount: data.basePrice
    }).catch(() => {});
  } catch (err) {
    handleCloudError(err, OperationType.UPDATE, `products/${id}`);
  }
});

export const deleteProduct = withProductWriteQueue(async (id: string, productName?: string) => {
  requireManagement();
  try {
    await deleteDoc(doc(db, 'products', id));

    const activeEmp = getActiveEmployeeStorage();
    recordMovement({
      timestamp: Date.now(),
      employeeId: activeEmp.id,
      employeeName: activeEmp.name,
      employeeRole: activeEmp.role,
      type: 'product_delete',
      description: `Produto removido do catálogo: "${productName || id}"`,
      entityId: id,
      entityName: productName
    }).catch(() => {});
  } catch (err) {
    handleCloudError(err, OperationType.DELETE, `products/${id}`);
    throw err;
  }
});

function catalogStore(ownerId: string) {
  return {
    readExisting: async () => {
      const snapshot = await getDocs(query(collection(db, 'products'), where('ownerId', '==', ownerId)));
      return snapshot.docs.filter(record => !record.data().mergedIntoId).map(record => ({ name: String(record.data().name || '') }));
    },
    insertProducts: async (missing: CatalogProduct[]) => {
      const refs = await Promise.all(missing.map(async product => doc(db, 'products', await catalogDocumentId(ownerId, product.name))));
      // Deterministic IDs make retries safe after a partial confirmation.
      return runTransaction(db, async transaction => {
        const current = await Promise.all(refs.map(ref => transaction.get(ref)));
        const now = Date.now();
        let added = 0;
        for (let index = 0; index < missing.length; index++) {
          if (current[index].exists()) continue;
          transaction.set(refs[index], { ...missing[index], ownerId, createdAt: now, updatedAt: now });
          added++;
        }
        return added;
      });
    }
  };
}

/** Supplier drafts are reviewed by the merchant; never seed generic products or fictitious stock. */
export const importSupplierCatalog = withActionDeadline(async (products: CatalogProduct[], options?: { allowDuplicates?: boolean; draftIds?: string[] }): Promise<number> => {
  const ownerId = getEffectiveOwnerId();
  if (!ownerId) throw new Error('Entre na sua conta para importar o catálogo.');
  if (!products.length || products.length > 200) throw new Error('Importe entre 1 e 200 produtos por vez.');
  for (const product of products) {
    if (!product.name.trim() || product.name.length > 100 || !product.category.trim() || product.category.length > 50 ||
        !Number.isFinite(product.unitCost) || product.unitCost < 0 || !Number.isFinite(product.basePrice) || product.basePrice <= 0 ||
        (!Number.isFinite(product.stock) || product.stock < 0 || !(product.type === 'cigarro' ? isValidStockQuantity(product.stock) : Number.isSafeInteger(product.stock))) ||
        (product.initialStock != null && product.initialStock !== product.stock) || !['comum', 'cigarro'].includes(product.type) ||
        (product.type === 'cigarro' && (product.stockUnit !== 'carteira' || product.unitsPerPackage !== 10))) {
      throw new Error('Confira os nomes, custos, medidas e preços dos produtos antes de importar.');
    }
  }
  products = await Promise.all(products.map(async product => ({ ...product, ...(product.imageUrl ? { imageUrl: await storeProductImage(product.imageUrl, ownerId) } : {}) })));
  if (options?.draftIds && (options.draftIds.length !== products.length || new Set(options.draftIds).size !== products.length || options.draftIds.some(id => !/^[a-zA-Z0-9_-]{1,160}$/.test(id)))) {
    throw new Error('A revisão do catálogo está inválida. Reabra os produtos antes de cadastrar.');
  }
  const count = options?.allowDuplicates ? await (async () => {
    // Stable IDs make an uncertain confirmation safe to retry, even for allowed duplicates.
    const refs = options.draftIds
      ? await Promise.all(options.draftIds.map(async id => doc(db, 'products', await catalogDocumentId(ownerId, `supplier-draft:${id}`))))
      : products.map(() => doc(collection(db, 'products')));
    return await runTransaction(db, async transaction => {
      const existing = options.draftIds ? await Promise.all(refs.map(ref => transaction.get(ref))) : [];
      const now = Date.now();
      let added = 0;
      products.forEach((product, index) => {
        if (existing[index]?.exists()) return;
        transaction.set(refs[index], { ...product, ownerId, createdAt: now, updatedAt: now });
        added++;
      });
      return added;
    });
  })() : await executeCatalogImport(ownerId, catalogStore(ownerId), products);

  if (count > 0) recordMovement({
      sourceOwnerId: ownerId, type: 'product_create', description: `Catálogo do fornecedor: ${count} produtos cadastrados.`, quantity: count }).catch(() => {});
  if (count > 0) reportUsage('produto_cadastrado', ownerId);
  return count;
}, 60000);

/** Confirm the Supabase bulk insert before creating products used by the existing Stock/POS. */
export const importStandardCatalog = withActionDeadline(async (): Promise<number> => {
  const ownerId = getEffectiveOwnerId();
  if (!ownerId) throw new Error('Entre na sua conta para importar o catálogo.');
  const count = await executeCatalogImport(ownerId, catalogStore(ownerId));
  recordMovement({
      sourceOwnerId: ownerId, type: 'product_create', description: `Importação do catálogo padrão: ${count} produtos.`, quantity: count }).catch(() => {});
  return count;
}, 60000);

// ---------------------------------------------------------------------------
// CUSTOMERS
// ---------------------------------------------------------------------------
export const subscribeCustomers = (callback: (c: Customer[]) => void) => {
  const uid = getEffectiveOwnerId();
  if (!uid) return () => {};
  const q = query(collection(db, 'customers'), where('ownerId', '==', uid));
  return onSnapshot(q, (snapshot) => {
    callback(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Customer)));
  }, (error) => handleCloudError(error, OperationType.LIST, 'customers'));
};

export const addCustomer = withActionDeadline(async (customer: Omit<Customer, 'id'|'ownerId'|'createdAt'|'updatedAt'>): Promise<string> => {
  requireManagement();
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  try {
    const ref = doc(collection(db, 'customers'));
    const now = Date.now();
    await setDoc(ref, { ...removeUndefinedFields(customer as any), lastMovementAt: customer.previousDebt > 0 ? now : 0, ownerId: uid, createdAt: now, updatedAt: now });

    recordMovement({
      sourceOwnerId: uid,
      timestamp: now,
      type: 'debt_add',
      description: `Novo cliente adicionado à caderneta de fiado: "${customer.name}"${customer.phone ? ` (Tel: ${customer.phone})` : ''}${customer.previousDebt > 0 ? ` com dívida inicial registrada` : ''}`,
      entityId: ref.id,
      entityName: customer.name,
      amount: customer.previousDebt || undefined
    }).catch(() => {});

    return ref.id;
  } catch (err) {
    handleCloudError(err, OperationType.CREATE, 'customers');
    return '';
  }
});

export const updateCustomer = withActionDeadline(async (id: string, data: Partial<Customer>) => {
  requireManagement();
  try {
    const cleanData = removeUndefinedFields(data as any);
    await updateDoc(doc(db, 'customers', id), { ...cleanData, updatedAt: Date.now() });
  } catch (err) {
    handleCloudError(err, OperationType.UPDATE, `customers/${id}`);
  }
});

export const deleteCustomer = withActionDeadline(async (id: string, customerName?: string): Promise<void> => {
  requireManagement();
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');

  try {
    await deleteDoc(doc(db, 'customers', id));

    const activeEmp = getActiveEmployeeStorage();
    recordMovement({
      sourceOwnerId: uid,
      timestamp: Date.now(),
      employeeId: activeEmp.id,
      employeeName: activeEmp.name,
      employeeRole: activeEmp.role,
      type: 'debt_remove',
      description: `Cliente removido da caderneta de fiado: "${customerName || id}"`,
      entityId: id,
      entityName: customerName
    }).catch(() => {});
  } catch (err) {
    handleCloudError(err, OperationType.DELETE, `customers/${id}`);
    throw err;
  }
});

// ---------------------------------------------------------------------------
// SALES & PAYMENTS
// ---------------------------------------------------------------------------
function productFormatUnits(product: Product, format: string): number {
  return product.type === 'cigarro' ? getCigaretteFormats(product).find(item => item.label === format)?.units || 0
    : /^(Fardo|Pacote) \(/.test(format) ? product.unitsPerPackage : 1;
}

export const recordSale = withActionDeadline(async (
  sale: { total: number, type: 'cash' | 'card' | 'fiado', paymentMethod?: Sale['paymentMethod'], customerId: string, employeeId?: string, employeeName?: string },
  items: Omit<SaleItem, 'id'|'ownerId'|'createdAt'>[],
  _productsToUpdate: {id: string, newStock: number}[]
) => {
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  
  if(getAccessState().role==='employee'){
    await workforceRpc('eu_staff_sale_fifo',{request_id:crypto.randomUUID(),acting_employee_id:getAccessState().employeeId || null,sale_input:sale,items_input:items.map(({productId,name,format,quantity,price,stockDeduction})=>({productId,name,format,quantity,price,stockDeduction}))});
    reportUsage('venda',uid,sale.total);return;
  }
  const now = Date.now();
  let confirmedSummary = '';
  const summary = items.map(item => `${item.quantity}x ${item.name} (${item.format})`).join(', ').slice(0, 950);
  const activeEmp = getActiveEmployeeStorage();
  const empId = sale.employeeId || activeEmp.id;
  const empName = sale.employeeName || activeEmp.name;
  const saleRef = doc(collection(db, 'sales'));
  const itemRefs = items.map(() => doc(collection(db, `sales/${saleRef.id}/saleItems`)));
  if (!items.length || !Number.isFinite(sale.total) || sale.total <= 0) throw new Error('Venda inválida.');
  if (items.some(item => !Number.isFinite(item.price) || item.price <= 0)) throw new Error('Preço de venda inválido.');
  if (items.some(item => !Number.isSafeInteger(item.quantity) || item.quantity <= 0)) throw new Error('Quantidade inválida.');
  try {
    await runTransaction(db, async transaction => {
      const ids = [...new Set(items.map(item => item.productId))];
      const snapshots = await Promise.all(ids.map(id => transaction.get(doc(db, 'products', id))));
      const feeSettings = await transaction.get(doc(db, 'settings', uid));
      const payment = calculatePayment(items.reduce((sum,item) => sum + item.price * item.quantity, 0), sale.paymentMethod || (sale.type === 'card' ? 'debit' : sale.type), feeSettings.exists() ? feeSettings.data() as Settings : null);
      if (Math.abs(payment.total - sale.total) > 0.001) throw new Error('O valor ou a taxa mudou. Confira o pagamento antes de confirmar.');
      const customer = sale.type === 'fiado' && sale.customerId ? await transaction.get(doc(db, 'customers', sale.customerId)) : null;
      const deductions = new Map<string, number>();
      const stockProducts = new Map<string, Product>();
      for (const snapshot of snapshots) {
        if (!snapshot.exists() || snapshot.data().mergedIntoId) throw new Error('Um produto não está mais disponível. Atualize o carrinho.');
        stockProducts.set(snapshot.id, normalizeCigaretteStock(snapshot.data() as Product));
      }
      for (const item of items) {
        const product = stockProducts.get(item.productId)!;
        if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) throw new Error('Quantidade inválida.');
        if (!Number.isFinite(item.price) || item.price <= 0) throw new Error('Preço de venda inválido.');
        const units = item.stockDeduction ?? (product.type === 'cigarro'
          ? getCigaretteFormats(product).find(format => format.label === item.format)?.units
          : /^(Fardo|Pacote) \(/.test(item.format) ? product.unitsPerPackage : 1);
        if (!units || !isValidStockQuantity(units)) throw new Error('Formato inválido.');
        if (units !== productFormatUnits(product, item.format)) throw new Error('A medida do produto mudou. Confira o carrinho.');
        if (product.type === 'cigarro' && !getCigaretteFormats(product).some(format => format.label === item.format && format.units === units && format.price === item.price)) throw new Error('O preço ou formato mudou. Confira o carrinho.');
        if (product.kind !== 'service') deductions.set(item.productId, (deductions.get(item.productId) || 0) + Math.round(units * 20) * item.quantity);
      }
      const balances = new Map<string, number>();
      const lotsByProduct=new Map<string,ReturnType<typeof inventoryLots>>();
      const itemCosts:Record<string,any>[]=[];
      const receipts=[...stockProducts.values()].some(p=>p.kind!=='service'&&p.fifoLots===undefined)
        ?(await getDocs(query(collection(db,'purchases'),where('ownerId','==',uid)))).docs.map(d=>({...d.data(),id:d.id} as Purchase)):[];
      for(const [id,p] of stockProducts)if(p.kind!=='service')lotsByProduct.set(id,inventoryLots({...p,id},receipts));
      for(const item of items){
        const product=stockProducts.get(item.productId)!;
        // Services have no lots: the material cost per service is the item cost.
        if(product.kind==='service'){const cost=Math.max(0,Number(product.unitCost)||0);itemCosts.push({costMethod:'service',costKnown:true,costAllocations:[],unitCost:cost});continue;}
        const consumed=consumeLots(lotsByProduct.get(item.productId)!,productFormatUnits(product,item.format)*item.quantity);lotsByProduct.set(item.productId,consumed.lots);itemCosts.push({costMethod:"fifo",costKnown:consumed.costKnown,costAllocations:consumed.allocations,unitCost:consumed.totalCost===null?null:consumed.totalCost/item.quantity});
      }
      for (const [id, deduction] of deductions) {
        const product = stockProducts.get(id)!;
        if (!isValidStockQuantity(product.stock)) throw new Error(`Estoque inválido para ${product.name}. Confira a contagem.`);
        const balance = Math.round(product.stock * 20) - deduction;
        balances.set(id, balance / 20);
        if (balance < 0) throw new Error(`Estoque insuficiente para ${product.name}.`);
        transaction.update(doc(db, 'products', id), { ...cigaretteStockFields(product), ...lotFields(product,lotsByProduct.get(id)!), stock: balance / 20, updatedAt: now });
      }
      if (sale.type === 'fiado') {
        if (!customer?.exists()) throw new Error('Cliente de fiado não encontrado.');
        transaction.update(customer.ref, { totalDebt: Math.round((Number(customer.data().totalDebt) + sale.total) * 100) / 100, lastMovementAt: now, updatedAt: now });
      }
      confirmedSummary = items.map(item => {
        const product = stockProducts.get(item.productId)!;
        return product.type === 'cigarro'
          ? `${item.name} — Venda: ${formatCigaretteStock(Math.round(productFormatUnits(product, item.format) * 20) * item.quantity / 20)}; estoque agora ${formatProductStock(product, balances.get(item.productId)!)}`
          : `${item.quantity}x ${item.name} (${item.format})`;
      }).join('; ');
      transaction.set(saleRef, { ...sale, ...payment, itemsSummary: confirmedSummary || summary, employeeId: empId, employeeName: empName, ownerId: uid, createdAt: now });
      items.forEach((item, index) => transaction.set(itemRefs[index], {
        ...item, ...(balances.has(item.productId) ? { stockAfter: balances.get(item.productId) } : {}), ...itemCosts[index], ownerId: uid, createdAt: now
      }));
    });

    reportUsage('venda', uid, sale.total);
    if (sale.type === 'fiado') reportUsage('fiado_lancado', uid, sale.total);
    const typeLabel = paymentLabel(sale);
    const totalQuantity = items.reduce((acc, it) => acc + (it.quantity || 1), 0);

    recordMovement({
      sourceOwnerId: uid,
      timestamp: now,
      employeeId: empId,
      employeeName: empName,
      type: 'sale',
      description: `Venda (${typeLabel}) - ${items.length} item(ns): ${confirmedSummary || summary}`,
      entityId: saleRef.id,
      amount: sale.total,
      quantity: totalQuantity,
      skipSupabaseSync: true
    }).catch(() => {});
    return saleRef.id;
  } catch (err) {
    handleCloudError(err, OperationType.WRITE, 'sales (batch)');
  }
});

/** Restore exact allocation identities, retaining the sale/items for audit and rejecting legacy guesses. */
export const cancelSale=withActionDeadline(async(saleId:string)=>{
  requireManagement();const uid=getEffectiveOwnerId();if(!uid)throw new Error('Entre na sua conta.');
  const now=Date.now(),movementRef=doc(collection(db,'movements'));
  await runTransaction(db,async transaction=>{
    const saleRef=doc(db,'sales',saleId),snapshot=await transaction.get(saleRef);
    if(!snapshot.exists()||snapshot.data().ownerId!==uid)throw new Error('Venda não encontrada.');
    const sale=snapshot.data() as Sale;if(sale.cancelledAt)return;
    const rows=await getDocs(query(collection(db,`sales/${saleId}/saleItems`),where('ownerId','==',uid)));
    if(!rows.docs.length)throw new Error('Esta venda antiga não tem lotes identificados para estorno.');
    const products=new Map<string,{ref:ReturnType<typeof doc>;product:Product;lots:ReturnType<typeof inventoryLots>}>();
    for(const row of rows.docs){
      const item=(await transaction.get(row.ref)).data() as SaleItem;
      if(item.costMethod==='service')continue; // A service returns nothing to stock.
      if(item.costMethod!=='fifo'||!item.costAllocations?.length)throw new Error('Esta venda antiga não tem lotes identificados para estorno.');
      const p=await resolveActiveProduct(transaction,item.productId);
      if(!p.exists()||p.data().ownerId!==uid)throw new Error('Produto não encontrado para estorno.');
      if(!products.has(p.id)){const product=normalizeCigaretteStock(p.data() as Product);products.set(p.id,{ref:p.ref,product,lots:await loadInventoryLots(product,p.id)});}
      const state=products.get(p.id)!;state.lots=restoreLots(state.lots,item.costAllocations);
    }
    if(sale.type==='fiado'&&sale.customerId){
      const c=await transaction.get(doc(db,'customers',sale.customerId));
      if(!c.exists()||Number(c.data().totalDebt)<sale.total)throw new Error('O fiado desta venda já foi recebido. Confira a devolução antes de cancelar.');
      transaction.update(c.ref,{totalDebt:Math.round((Number(c.data().totalDebt)-sale.total)*100)/100,lastMovementAt:now,updatedAt:now});
    }
    for(const {ref,product,lots} of products.values())transaction.update(ref,{...lotFields(product,lots),updatedAt:now});
    transaction.update(saleRef,{cancelledAt:now,cancelledBy:auth.currentUser?.uid});
    transaction.set(movementRef,{ownerId:uid,createdAt:now,timestamp:now,type:'product_update',entityId:saleId,amount:-sale.total,description:'Venda cancelada: quantidades devolvidas aos lotes de origem.',employeeId:getActiveEmployeeStorage().id});
  });
});

export const recordPayment = withActionDeadline(async (
  customerId: string, 
  amount: number, 
  method: 'cash'|'card',
  employee?: { id: string; name: string }
) => {
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  
  if(getAccessState().role==='employee'){await workforceRpc('eu_staff_receive',{request_id:crypto.randomUUID(),acting_employee_id:getAccessState().employeeId || null,customer_id:customerId,amount,method});return;}
  const now = Date.now();
  const activeEmp = getActiveEmployeeStorage();
  const empId = employee?.id || activeEmp.id;
  const empName = employee?.name || activeEmp.name;
  const pRef = doc(collection(db, 'payments'));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Pagamento inválido.');
  let customerName = 'Cliente';
  try {
    await runTransaction(db, async transaction => {
      const ref = doc(db, 'customers', customerId);
      const customer = await transaction.get(ref);
      if (!customer.exists()) throw new Error('Cliente não encontrado.');
      customerName = customer.data().name;
      const debtCents = Math.round(Number(customer.data().totalDebt) * 100);
      const amountCents = Math.round(amount * 100);
      if (!Number.isSafeInteger(debtCents) || debtCents < 0) throw new Error('Saldo de fiado inválido. Confira o cadastro do cliente.');
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error('Pagamento inválido.');
      if (amountCents > debtCents) throw new Error('O pagamento excede o saldo de fiado atual. Atualize o cliente e confira o valor.');
      transaction.update(ref, { totalDebt: (debtCents - amountCents) / 100, lastMovementAt: now, updatedAt: now });
      transaction.set(pRef, { customerId, amount: amountCents / 100, method, employeeId: empId, employeeName: empName, ownerId: uid, createdAt: now });
    });

    recordMovement({
      sourceOwnerId: uid,
      timestamp: now,
      employeeId: empId,
      employeeName: empName,
      type: 'debt_payment',
      description: `Pagamento de Fiado recebido (${method === 'cash' ? 'Dinheiro' : 'Cartão'}) - Cliente: ${customerName}`,
      entityId: customerId,
      entityName: customerName,
      amount: amount
    }).catch(() => {});
  } catch(err) {
    handleCloudError(err, OperationType.WRITE, 'payments (batch)');
  }
});

export const subscribeTodaySales = (callback: (s: Sale[]) => void) => {
  const uid = getEffectiveOwnerId();
  if (!uid) return () => {};
  
  const q = query(
    collection(db, 'sales'),
    where('ownerId', '==', uid)
  );
  return onSnapshot(q, (snapshot) => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const startTs = startOfDay.getTime();

    const allSales = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Sale));
    const todaySales = allSales
      .filter(s => !s.cancelledAt && s.createdAt >= startTs)
      .sort((a, b) => b.createdAt - a.createdAt);
    callback(todaySales);
  }, (error) => handleCloudError(error, OperationType.LIST, 'sales'));
};

export const getSalesByDateRange = async (start: number, end: number): Promise<Sale[]> => {
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  const q = query(
    collection(db, 'sales'),
    where('ownerId', '==', uid)
  );
  try {
    const snapshot = await getDocs(q);
    const allSales = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Sale));
    // Memory filtering to avoid requiring composite indexes for inequality checks
    return allSales.filter(s => !s.cancelledAt && s.createdAt >= start && s.createdAt <= end);
  } catch (error) {
    handleCloudError(error, OperationType.LIST, 'sales');
    return [];
  }
};

export const getSaleItems = async (saleId: string): Promise<SaleItem[]> => {
  const uid = getEffectiveOwnerId();
  if (!uid) return [];
  try {
    const q = query(collection(db, `sales/${saleId}/saleItems`), where('ownerId', '==', uid));
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as SaleItem));
  } catch (error) {
    handleCloudError(error, OperationType.LIST, `sales/${saleId}/saleItems`);
    return [];
  }
};

export const getMonthlyFinancials = async (targetDate: Date = new Date()): Promise<MonthlyFinancials> => {
  const uid = getEffectiveOwnerId();
  const start = new Date(targetDate.getFullYear(), targetDate.getMonth(), 1, 0, 0, 0, 0).getTime();
  const end = new Date(targetDate.getFullYear(), targetDate.getMonth() + 1, 0, 23, 59, 59, 999).getTime();

  const monthNames = [
    'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
    'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
  ];
  const monthName = `${monthNames[targetDate.getMonth()]} de ${targetDate.getFullYear()}`;

  const defaultResult: MonthlyFinancials = {
    monthName,
    totalGrossSales: 0,
    totalCostOfGoods: 0,
    grossProfit: 0,
    grossMargin: 0,
    cardFeesEstimated: 0,
    totalWithdrawals: 0,
    totalNetProfit: 0,
    netMargin: 0,
    salesCount: 0,
    averageTicket: 0,
    cashSales: 0,
    cardSales: 0,
    fiadoSales: 0,
    totalPurchasesSpent: 0
  };

  if (!uid) return defaultResult;

  try {
    let totalPurchasesSpent = 0;
    try {
      const purchasesSnap = await getDocs(query(collection(db, 'purchases'), where('ownerId', '==', uid)));
      const purchases = purchasesSnap.docs.map(d => d.data() as Purchase);
      purchases.filter(p => p.createdAt >= start && p.createdAt <= end).forEach(p => {
        totalPurchasesSpent += p.totalCost || 0;
      });
    } catch (e) {
      console.warn('Could not fetch purchases for monthly financials:', e);
    }

    const sales = await getSalesByDateRange(start, end);
    if (sales.length === 0) {
      return {
        ...defaultResult,
        totalPurchasesSpent
      };
    }

    let totalGrossSales = 0;
    let cashSales = 0;
    let cardSales = 0;
    let fiadoSales = 0;

    sales.forEach(s => {
      totalGrossSales += s.total || 0;
      if (s.type === 'cash') cashSales += s.total || 0;
      else if (s.type === 'card') cardSales += s.total || 0;
      else if (s.type === 'fiado') fiadoSales += s.total || 0;
    });

    let totalCostOfGoods = 0;
    let profitIncomplete=false;
    const itemsPromises = sales.map(async s => {
      if (!s.id) return [];
      return await getSaleItems(s.id);
    });
    const allItemsArrays = await Promise.all(itemsPromises);

    allItemsArrays.forEach((items, idx) => {
      if (items.length > 0) {
        items.forEach(item => {
          if(item.costKnown===false || item.unitCost===null || !(item.unitCost>0))profitIncomplete=true;
          else totalCostOfGoods += item.unitCost * (item.quantity || 1);
        });
      } else {
        const saleTotal = sales[idx]?.total || 0;
        profitIncomplete=true; // Never invent missing acquisition costs.
      }
    });

    let totalWithdrawals = 0;
    try {
      const closuresSnap = await getDocs(query(collection(db, 'cashClosures'), where('ownerId', '==', uid)));
      const closures = closuresSnap.docs.map(d => d.data() as CashClosure);
      closures.filter(c => c.closedAt >= start && c.closedAt <= end).forEach(c => {
        totalWithdrawals += c.withdrawals || 0;
      });
    } catch (e) {
      console.warn('Could not fetch closures for withdrawals:', e);
    }

    const grossProfit = totalGrossSales - totalCostOfGoods;
    const grossMargin = totalGrossSales > 0 ? (grossProfit / totalGrossSales) * 100 : 0;
    const cardFeesEstimated = sales.reduce((sum,sale)=>sum+saleFee(sale),0);
    const totalNetProfit = grossProfit - cardFeesEstimated - totalWithdrawals;
    const netMargin = totalGrossSales > 0 ? (totalNetProfit / totalGrossSales) * 100 : 0;

    return {
      profitIncomplete,
      monthName,
      totalGrossSales,
      totalCostOfGoods:profitIncomplete?null:totalCostOfGoods,
      grossProfit:profitIncomplete?null:grossProfit,
      grossMargin:profitIncomplete?null:grossMargin,
      cardFeesEstimated,
      totalWithdrawals,
      totalNetProfit:profitIncomplete?null:totalNetProfit,
      netMargin:profitIncomplete?null:netMargin,
      salesCount: sales.length,
      averageTicket: sales.length > 0 ? totalGrossSales / sales.length : 0,
      cashSales,
      cardSales,
      fiadoSales,
      totalPurchasesSpent
    };
  } catch (error) {
    console.error('Error calculating monthly financials:', error);
    return defaultResult;
  }
};

// ---------------------------------------------------------------------------
// CASH CLOSURES (FECHAMENTO DE CAIXA)
// ---------------------------------------------------------------------------
export const saveCashClosure = withActionDeadline(async (closure: Omit<CashClosure, 'id'|'ownerId'|'createdAt'>): Promise<string> => {
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');
  const path = 'cashClosures';
  const activeEmp = getActiveEmployeeStorage();
  const empId = closure.employeeId || activeEmp.id;
  const empName = closure.employeeName || activeEmp.name;

  try {
    const ref = doc(collection(db, path));
    const now = Date.now();
    await setDoc(ref, {
      ...removeUndefinedFields(closure as any),
      employeeId: empId,
      employeeName: empName,
      ownerId: uid,
      createdAt: now
    });

    recordMovement({
      sourceOwnerId: uid,
      timestamp: now,
      employeeId: empId,
      employeeName: empName,
      type: 'cash_closure',
      description: `Fechamento de Caixa da data ${closure.date}`,
      entityId: ref.id,
      amount: closure.totalSales
    }).catch(() => {});

    return ref.id;
  } catch (err) {
    handleCloudError(err, OperationType.CREATE, path);
    return '';
  }
});

export const subscribeCashClosures = (callback: (closures: CashClosure[]) => void) => {
  const uid = getEffectiveOwnerId();
  if (!uid) return () => {};
  const q = query(collection(db, 'cashClosures'), where('ownerId', '==', uid));
  return onSnapshot(q, (snapshot) => {
    const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as CashClosure));
    data.sort((a, b) => b.closedAt - a.closedAt);
    callback(data);
  }, (error) => handleCloudError(error, OperationType.LIST, 'cashClosures'));
};

// ---------------------------------------------------------------------------
// ACCOUNT DELETION
// ---------------------------------------------------------------------------
export const deleteEntireAccountData = async (): Promise<void> => {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Entre na sua conta para excluir os dados.');
  requireOwner();
  const token=await requestDeletionApproval([{table:'*',id:'*'}]);
  const { error } = await supabase.rpc('eu_clear_account_data',{owner_approval:token});
  if (error) throw new Error(error.message);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('cloud-refresh'));
};

// ---------------------------------------------------------------------------
// STORE RESET (keeps the account, store profile, settings and team)
// ---------------------------------------------------------------------------
export type StoreResetProducts = 'zero' | 'keep' | 'delete';
export type StoreResetCustomers = 'zero' | 'delete';
export interface StoreResetResult { sales?: number; purchases?: number; payments?: number; movements?: number; products?: number; customers?: number; }
export const resetStoreData = async (options: { products: StoreResetProducts; customers: StoreResetCustomers }): Promise<StoreResetResult> => {
  if (!auth.currentUser?.uid) throw new Error('Entre na sua conta para reiniciar os dados.');
  if (!['zero', 'keep', 'delete'].includes(options.products) || !['zero', 'delete'].includes(options.customers)) throw new Error('Escolha o que fazer com produtos e clientes.');
  requireOwner();
  const token = await requestDeletionApproval([{ table: '*', id: 'reset' }]);
  const { data, error } = await supabase.rpc('eu_reset_store_data', { owner_approval: token, products_mode: options.products, customers_mode: options.customers });
  if (error) throw new Error(error.message);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('cloud-refresh'));
  return (data || {}) as StoreResetResult;
};


export const subscribePurchases = (callback: (purchases: Purchase[]) => void) => {
  const uid = getEffectiveOwnerId();
  if (!uid) return () => {};
  const q = query(collection(db, 'purchases'), where('ownerId', '==', uid));
  return onSnapshot(q, (snapshot) => {
    const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Purchase));
    list.sort((a, b) => b.createdAt - a.createdAt);
    callback(list);
  }, (error) => handleCloudError(error, OperationType.LIST, 'purchases'));
};

async function loadInventoryLots(product:Product,productId:string) {
  if(product.fifoLots!==undefined)return inventoryLots({...product,id:productId});
  const rows=await getDocs(query(collection(db,'purchases'),where('ownerId','==',product.ownerId)));
  return inventoryLots({...product,id:productId},rows.docs.map(d=>({...d.data(),id:d.id} as Purchase)));
}

async function resolveActiveProduct(transaction: { get: typeof getDoc }, productId: string) {
  const visited = new Set<string>();
  let snapshot = await transaction.get(doc(db, 'products', productId));
  while (snapshot.exists() && snapshot.data().mergedIntoId) {
    if (visited.has(snapshot.id) || visited.size >= 20) throw new Error('Não foi possível localizar o produto mesclado.');
    visited.add(snapshot.id);
    snapshot = await transaction.get(doc(db, 'products', snapshot.data().mergedIntoId));
  }
  return snapshot;
}

type PurchaseInput=Omit<Purchase,'id'|'ownerId'|'createdAt'>;
type PurchaseOptions={updateProductStock?:boolean;updateUnitCost?:boolean;updateExpirationDate?:boolean;updatePromoPrice?:boolean};
type PurchaseTransaction=Parameters<Parameters<typeof runTransaction>[1]>[0];
async function writePurchase(batch:PurchaseTransaction,purchase:PurchaseInput,options:PurchaseOptions|undefined,uid:string,now:number,purchaseRef:ReturnType<typeof doc>,bonusMovementRef:ReturnType<typeof doc>,purchasePriceMovementRef:ReturnType<typeof doc>,historicalPurchases?:Purchase[]) {
  const bonusQuantity=purchase.bonusQuantity ?? 0,costs=bonusCost(purchase.quantity,bonusQuantity,purchase.totalCost),activeEmployee=getActiveEmployeeStorage();
  if(!isValidStockQuantity(purchase.quantity)||!isValidStockQuantity(bonusQuantity))throw new Error('Quantidade inválida: use unidades inteiras ou frações de carteira em passos de 0,05.');
  let prodDoc=await resolveActiveProduct(batch,purchase.productId);
  if (!prodDoc.exists() || prodDoc.data().ownerId!==uid) throw new Error('Produto não encontrado nesta loja.');
  const requestedBonus=purchase.bonusProductId || purchase.productId;
  const bonusDoc=bonusQuantity>0 && requestedBonus!==purchase.productId && requestedBonus!==prodDoc.id ? await resolveActiveProduct(batch,requestedBonus) : prodDoc;
  if (bonusDoc.id===prodDoc.id) prodDoc=bonusDoc;
  const p=normalizeCigaretteStock(prodDoc.data() as Product);
  if (p.type!=='cigarro' && !Number.isSafeInteger(purchase.quantity)) throw new Error('Informe unidades inteiras.');
  if (!bonusDoc.exists() || bonusDoc.data().ownerId!==uid) throw new Error('Produto da bonificação não encontrado.');
  const bonusProduct=normalizeCigaretteStock(bonusDoc.data() as Product);
  if (bonusProduct.type!=='cigarro' && !Number.isSafeInteger(bonusQuantity)) throw new Error('Informe bônus em unidades inteiras.');
  const same=prodDoc.id===bonusDoc.id;
  const stockUpdated=options?.updateProductStock!==false;
  const updatePayload: Partial<Product>={...cigaretteStockFields(p),updatedAt:now};
  if (stockUpdated) updatePayload.stock=(Math.round(p.stock*20)+Math.round(purchase.quantity*20)+(same?Math.round(bonusQuantity*20):0))/20;
  const receipt={...purchase,...costs,id:purchaseRef.id,productId:prodDoc.id,bonusProductId:bonusDoc.id,stockUpdated,createdAt:now} as Purchase;
  const existingLots=historicalPurchases?inventoryLots({...p,id:prodDoc.id},historicalPurchases):await loadInventoryLots(p,prodDoc.id);
  if(stockUpdated)Object.assign(updatePayload,lotFields(p,[...existingLots,...receiptLots(receipt,prodDoc.id)]));
  updatePayload.lastCost=costs.effectiveUnitCost;
  updatePayload.pendingPriceReview=costPriceReview(p,costs.effectiveUnitCost,`${purchaseRef.id}:${prodDoc.id}`,now);
  if (options?.updateExpirationDate && purchase.expirationDate) updatePayload.expirationDate=purchase.expirationDate;
  if (options?.updatePromoPrice && purchase.suggestedPromoPrice!==undefined && purchase.suggestedPromoPrice>0) {
    updatePayload.hasPromoSuggestion=purchase.suggestPromo!==false;
    updatePayload.promoPrice=purchase.suggestedPromoPrice;
    if (purchase.promoDiscountPercent!==undefined) updatePayload.promoDiscountPercent=purchase.promoDiscountPercent;
  }
  const changes=changedPrices(p,{...p,...updatePayload});
  if(changes.length) {updatePayload.pendingPriceReview=null;batch.set(purchasePriceMovementRef,priceAudit(prodDoc.id,{...p,...updatePayload},changes,uid,now));}
  batch.update(prodDoc.ref,removeUndefinedFields(updatePayload));
  if (bonusQuantity>0 && !same) {
    const lots=historicalPurchases?inventoryLots({...bonusProduct,id:bonusDoc.id},historicalPurchases):await loadInventoryLots(bonusProduct,bonusDoc.id);
    batch.update(bonusDoc.ref,removeUndefinedFields({...cigaretteStockFields(bonusProduct),updatedAt:now,
      ...(stockUpdated?lotFields(bonusProduct,[...lots,...receiptLots(receipt,bonusDoc.id)]):{}),lastCost:costs.effectiveUnitCost,
      pendingPriceReview:costPriceReview(bonusProduct,costs.effectiveUnitCost,`${purchaseRef.id}:${bonusDoc.id}`,now)}));
  }
  batch.set(purchaseRef,removeUndefinedFields({...purchase, productId:prodDoc.id,
    bonusQuantity,bonusProductId:bonusQuantity>0?bonusDoc.id:undefined,
    bonusProductName:bonusQuantity>0?bonusProduct.name:undefined,bonusStockUnit:bonusQuantity>0?(bonusProduct.type==='cigarro'?'carteira':'unidade'):undefined,
    ...costs,stockUpdated,ownerId:uid,createdAt:now}));
  if (bonusQuantity>0 && stockUpdated) batch.set(bonusMovementRef,{
    ownerId:uid,createdAt:now,timestamp:now,
    employeeId:purchase.employeeId || activeEmployee.id,employeeName:purchase.employeeName || activeEmployee.name,
    type:'stock_in',entryKind:'bonus',entityId:bonusDoc.id,entityName:bonusProduct.name,
    description:`Bonificação: +${formatProductStock(bonusProduct,bonusQuantity)} de "${bonusProduct.name}"`,
    quantity:bonusQuantity,amount:0,notes:`Compra ${purchaseRef.id}`
  });
}

export const recordPurchase = withActionDeadline(async (
  purchase: PurchaseInput,
  options?: PurchaseOptions
) => {
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');

  const now = Date.now();
  const purchaseRef = doc(collection(db, 'purchases'));

  requireManagement();
  const bonusMovementRef=doc(collection(db,'movements'));
  const purchasePriceMovementRef=doc(collection(db,'movements'));
  try {
    await runTransaction(db, async batch => {
      await writePurchase(batch,purchase,options,uid,now,purchaseRef,bonusMovementRef,purchasePriceMovementRef);
    });

    reportUsage('compra_registrada', uid, purchase.totalCost || 0);
    const activeEmp = getActiveEmployeeStorage();
    recordMovement({
      sourceOwnerId: uid,
      timestamp: now,
      employeeId: purchase.employeeId || activeEmp.id,
      employeeName: purchase.employeeName || activeEmp.name,
      type: 'stock_in',
      description: `Entrada de Estoque / Compra: +${purchase.quantity} un de "${purchase.productName}"`,
      entityId: purchase.productId,
      entityName: purchase.productName,
      quantity: purchase.quantity,
      amount: purchase.totalCost
    }).catch(() => {});

    return purchaseRef.id;
  } catch (err) {
    handleCloudError(err, OperationType.WRITE, 'purchases');
    throw err;
  }
});

export interface PurchaseInvoiceInput {id:string;supplier:string;date:string;items:Omit<PurchaseInput,'supplier'|'date'>[];}
/** One reviewed supplier note, all lines/stock/lots/audit atomic and safely repeatable. */
export const recordPurchaseInvoice=withActionDeadline(async(invoice:PurchaseInvoiceInput)=>{
  requireManagement();const uid=getEffectiveOwnerId();if(!uid)throw new Error('Entre na sua conta.');
  if(!/^[a-zA-Z0-9_-]{8,80}$/.test(invoice.id)||!/^\d{4}-\d{2}-\d{2}$/.test(invoice.date)||(!Number.isFinite(Date.parse(invoice.date))||new Date(`${invoice.date}T12:00:00Z`).toISOString().slice(0,10)!==invoice.date)||!invoice.items.length||invoice.items.length>100)throw new Error('Confira a data e os itens da nota (máximo de 100).');
  const now=Date.now(),supplier=invoice.supplier.trim(),total=invoice.items.reduce((n,i)=>n+Math.round(i.totalCost*100),0)/100;
  if(!Number.isFinite(total)||total<0)throw new Error('Valor total inválido.');
  const entries=invoice.items.map((item,index)=>{
    bonusCost(item.quantity,item.bonusQuantity || 0,item.totalCost);
    if(!Number.isSafeInteger(Math.round(item.totalCost*100))||Math.abs(item.totalCost*100-Math.round(item.totalCost*100))>1e-7)throw new Error('Informe o custo em centavos.');
    const fingerprint=JSON.stringify({productId:item.productId,quantity:item.quantity,totalCost:item.totalCost,bonusQuantity:item.bonusQuantity || 0,bonusProductId:item.bonusProductId || item.productId,supplier,date:invoice.date});
    return {purchase:{...item,supplier,date:invoice.date,invoiceId:invoice.id,invoiceTotal:total,invoiceItemCount:invoice.items.length,invoiceLineFingerprint:fingerprint},ref:doc(db,'purchases',`${invoice.id}-${String(index).padStart(3,'0')}`),bonus:doc(collection(db,'movements')),price:doc(collection(db,'movements')),movement:doc(collection(db,'movements'))};
  });
  const fresh=await runTransaction(db,async transaction=>{
    const prior=await Promise.all(entries.map(e=>transaction.get(e.ref)));
    if(prior.some(p=>p.exists())){
      if(prior.every((p,i)=>p.exists()&&p.data().ownerId===uid&&p.data().invoiceItemCount===entries.length&&p.data().invoiceTotal===total&&p.data().invoiceLineFingerprint===entries[i].purchase.invoiceLineFingerprint))return false;
      throw new Error('Esta nota já foi confirmada com outros dados. Atualize a lista de compras.');
    }
    // Read our staged product updates when a later line buys, or receives a bonus of, the same SKU.
    const staged=new Map<string,Record<string,any>>(),reads=new Map<string,ReturnType<typeof getDoc>>();
    const batch={...transaction,
      get:async(ref:Parameters<typeof getDoc>[0])=>{let read=reads.get(ref.path);if(!read){read=transaction.get(ref);reads.set(ref.path,read);}const snapshot=await read;return staged.has(ref.path)?Object.assign(Object.create(Object.getPrototypeOf(snapshot)),snapshot,{data:()=>structuredClone(staged.get(ref.path)!)}):snapshot;},
      update:(ref:Parameters<typeof getDoc>[0],data:Record<string,any>)=>{staged.set(ref.path,{...(staged.get(ref.path)||{}),...data});transaction.update(ref,data);}
    };
    // Cache full original documents before applying partial patches.
    const get=batch.get;batch.get=async ref=>{const snapshot=await get(ref);if(snapshot.exists()&&!staged.has(ref.path))staged.set(ref.path,snapshot.data());return snapshot;};
    const ids=[...new Set(entries.flatMap(e=>[e.purchase.productId,...(e.purchase.bonusQuantity&&e.purchase.bonusProductId?[e.purchase.bonusProductId]:[])]))];
    await Promise.all(ids.map(id=>resolveActiveProduct(batch,id)));
    const historicalPurchases=(await getDocs(query(collection(db,'purchases'),where('ownerId','==',uid)))).docs.map(d=>({...d.data(),id:d.id} as Purchase));
    for(const e of entries){
      await writePurchase(batch,e.purchase,{updateProductStock:true},uid,now,e.ref,e.bonus,e.price,historicalPurchases);
      const actor=getActiveEmployeeStorage();
      batch.set(e.movement,{ownerId:uid,createdAt:now,timestamp:now,type:'stock_in',entityId:e.purchase.productId,entityName:e.purchase.productName,quantity:e.purchase.quantity,amount:e.purchase.totalCost,invoiceId:invoice.id,employeeId:e.purchase.employeeId || actor.id,employeeName:e.purchase.employeeName || actor.name,description:`Compra por nota: +${e.purchase.quantity} de "${e.purchase.productName}"`});
    }
    return true;
  });
  if(fresh)reportUsage('compra_registrada',uid,total);
  return entries.map(e=>e.ref.id);
});

/** Correct financial input in one cloud transaction; never receive the same inventory twice. */
export const updatePurchase=withActionDeadline(async(purchaseId:string,patch:PurchaseCorrection)=>{
  requireManagement();const uid=getEffectiveOwnerId();if(!uid)throw new Error('Entre na sua conta.');
  const now=Date.now(),ref=doc(db,'purchases',purchaseId),auditRef=doc(db,'movements',`purchase-correction-${purchaseId}-${patch.correctionId}`);
  await runTransaction(db,async transaction=>{
    const snapshot=await transaction.get(ref);
    if(!snapshot.exists()||snapshot.data().ownerId!==uid)throw new Error('Compra não encontrada nesta loja.');
    const before={...snapshot.data(),id:purchaseId} as Purchase;
    if(before.lastCorrectionId===patch.correctionId){
      if(before.totalCost!==Math.round(patch.totalCost*100)/100||(before.supplier||'')!==patch.supplier.trim()||(before.notes||'')!==patch.notes.trim())throw new Error('Esta correção já foi confirmada com outros dados. Atualize a compra.');
      return;
    }
    const after=correctedPurchase(before,patch,now,auth.currentUser?.uid||uid);
    const historySnapshot=await getDocs(query(collection(db,'purchases'),where('ownerId','==',uid)));
    const history=historySnapshot.docs.map(d=>({...d.data(),id:d.id} as Purchase));
    // Resolve aliases once, including bonus SKUs and previously merged products.
    const products=new Map<string,Awaited<ReturnType<typeof resolveActiveProduct>>>();
    for(const id of new Set([before.productId,...((before.bonusQuantity||0)>0?[before.bonusProductId||before.productId]:[])])){
      const product=await resolveActiveProduct(transaction,id);
      if(product.exists()){
        if(product.data().ownerId!==uid)throw new Error('Sem acesso ao produto desta compra.');
        products.set(product.id,product);
      }
    }
    for(const product of products.values()){
      const current=normalizeCigaretteStock({...product.data(),id:product.id} as Product);
      const fields=correctedProductCosts(current,before,after,history,patch.correctionId,now);
      if(Object.keys(fields).length)transaction.update(product.ref,removeUndefinedFields({...cigaretteStockFields(current),...fields}));
    }
    // Keep totals on every line of a supplier invoice consistent with its corrected item.
    if(before.invoiceId){
      const members=history.filter(p=>p.invoiceId===before.invoiceId);
      const live=await Promise.all(members.map(p=>transaction.get(doc(db,'purchases',p.id!))));
      if(live.some(s=>!s.exists()||s.data().ownerId!==uid))throw new Error('A nota mudou. Atualize a lista de compras.');
      const invoiceTotal=live.reduce((sum,s)=>sum+Math.round((s.id===purchaseId?after.totalCost:Number(s.data().totalCost))*100),0)/100;
      if(!Number.isFinite(invoiceTotal))throw new Error('Confira os valores da nota.');
      for(const member of live)if(member.id!==purchaseId)transaction.update(member.ref,{invoiceTotal});
      after.invoiceTotal=invoiceTotal;
    }
    const {id:_id,...fields}=after;
    transaction.update(ref,removeUndefinedFields(fields));
    const employee=getActiveEmployeeStorage();
    transaction.set(auditRef,{ownerId:uid,createdAt:now,timestamp:now,type:'manual_entry',entityId:purchaseId,entityName:before.productName,
      employeeId:employee.id,employeeName:employee.name,actorUserId:auth.currentUser?.uid||uid,
      description:`Correção de compra: "${before.productName}"; total ${before.totalCost.toFixed(2)} → ${after.totalCost.toFixed(2)}. Quantidade mantida.`,
      amount:Math.round((after.totalCost-before.totalCost)*100)/100,
      purchaseCorrection:{purchaseId,oldTotal:before.totalCost,newTotal:after.totalCost,oldSupplier:before.supplier||'',newSupplier:after.supplier||'',oldNotes:before.notes||'',newNotes:after.notes||'',correctionId:patch.correctionId}
    });
  });
});

export const deletePurchase = withActionDeadline(async (purchaseId: string, revertStock?: { productId: string; quantityToSubtract: number }) => {
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');

  try {
    requireManagement();
    await runTransaction(db, async batch => {
      const ref=doc(db,'purchases',purchaseId),snapshot=await batch.get(ref);
      if (!snapshot.exists()) return;
      const purchase=snapshot.data() as Purchase;
      if (purchase.ownerId!==uid) throw new Error('Sem acesso a esta compra.');
      if (revertStock && purchase.stockUpdated!==false) {
        const deductions=new Map<string,{snapshot:Awaited<ReturnType<typeof resolveActiveProduct>>;quantity:number}>();
        for (const [id,quantity] of [[purchase.productId,purchase.quantity],[purchase.bonusProductId || purchase.productId,purchase.bonusQuantity || 0]] as [string,number][]) {
          if (!quantity) continue;
          const product=await resolveActiveProduct(batch,id);
          if (!product.exists() || product.data().ownerId!==uid) throw new Error('Produto não encontrado para estornar a compra.');
          const old=deductions.get(product.id);
          deductions.set(product.id,{snapshot:product,quantity:(old?.quantity || 0)+quantity});
        }
        for (const {snapshot:product,quantity} of deductions.values()) {
          const current=normalizeCigaretteStock(product.data() as Product);
          const stock=(Math.round(current.stock*20)-Math.round(quantity*20))/20;
          if (stock<0) throw new Error('Parte da compra já saiu do estoque. Confira antes de estornar.');
          const lots=await loadInventoryLots(current,product.id);
          const received=lots.filter(l=>l.purchaseId===purchaseId);
          if(received.reduce((n,l)=>n+stockTicks(l.quantity),0)!==stockTicks(quantity))throw new Error('Parte deste lote já saiu do estoque. Não é possível estornar a compra.');
          batch.update(product.ref,{...cigaretteStockFields(current),...lotFields(current,lots.filter(l=>l.purchaseId!==purchaseId)),stock,updatedAt:Date.now()});
        }
      }
      batch.delete(ref);
    });

  } catch (err) {
    handleCloudError(err, OperationType.DELETE, `purchases/${purchaseId}`);
    throw err;
  }
});


export const getPurchasesByDateRange = async (startTimestamp: number, endTimestamp: number): Promise<Purchase[]> => {
  const uid = getEffectiveOwnerId();
  if (!uid) return [];
  try {
    const q = query(
      collection(db, 'purchases'),
      where('ownerId', '==', uid)
    );
    const snap = await getDocs(q);
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() } as Purchase));
    return list
      .filter(p => p.createdAt >= startTimestamp && p.createdAt <= endTimestamp)
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (err) {
    handleCloudError(err, OperationType.LIST, 'purchases');
    return [];
  }
};

// ---------------------------------------------------------------------------
// FEEDBACK & USER SUGGESTIONS
// ---------------------------------------------------------------------------
export const submitFeedback = withActionDeadline(async (feedbackData: {
  category: string;
  message: string;
  rating?: number;
  contact?: string;
  storeName?: string;
}): Promise<void> => {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Você precisa estar autenticado para enviar feedback.');
  }

  const feedbackId = `fb_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const feedbackDoc: Feedback = {
    ownerId: uid,
    userEmail: auth.currentUser?.email || '',
    category: feedbackData.category,
    message: feedbackData.message.trim(),
    createdAt: Date.now()
  };

  if (feedbackData.rating && feedbackData.rating >= 1 && feedbackData.rating <= 5) {
    feedbackDoc.rating = feedbackData.rating;
  }
  if (feedbackData.contact?.trim()) {
    feedbackDoc.contact = feedbackData.contact.trim();
  }
  if (feedbackData.storeName?.trim()) {
    feedbackDoc.storeName = feedbackData.storeName.trim();
  }

  try {
    await setDoc(doc(db, 'feedbacks', feedbackId), feedbackDoc);
  } catch (err) {
    handleCloudError(err, OperationType.WRITE, `feedbacks/${feedbackId}`);
    throw err;
  }
  // The confirmed cloud record remains the source of truth if Sheets is unavailable.
  void exportFeedbackToSheets(feedbackId, getEffectiveOwnerId());
});

export const subscribeFeedbacks = (callback: (feedbacks: Feedback[]) => void, onError?: (error: unknown) => void) => {
  const uid = auth.currentUser?.uid;
  if (!uid) return () => {};

  const q = query(
    collection(db, 'feedbacks'),
    where('ownerId', '==', uid)
  );

  return onSnapshot(q, (snapshot) => {
    const list = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Feedback));
    list.sort((a, b) => b.createdAt - a.createdAt);
    callback(list);
  }, (err) => { if (onError) onError(err); else handleCloudError(err, OperationType.LIST, 'feedbacks'); });
};

// ---------------------------------------------------------------------------
// ACTIVE EMPLOYEE STORAGE HELPER
// ---------------------------------------------------------------------------
export const getActiveEmployeeStorage = (): { id: string; name: string; role?: string } => {
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem('eu_gerencio_active_employee') : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.name) {
        return {
          id: parsed.id || 'employee',
          name: parsed.name,
          role: parsed.role || 'Operador'
        };
      }
    }
  } catch {}
  return {
    id: 'owner',
    name: 'Proprietário / Gerente',
    role: 'Administrador'
  };
};

export const setActiveEmployeeStorage = (employee: { id: string; name: string; role?: string } | null) => {
  try {
    if (typeof window !== 'undefined') {
      if (employee) {
        localStorage.setItem('eu_gerencio_active_employee', JSON.stringify(employee));
      } else {
        localStorage.removeItem('eu_gerencio_active_employee');
      }
    }
  } catch {}
};

// ---------------------------------------------------------------------------
// EMPLOYEES (FUNCIONÁRIOS DO ESTABELECIMENTO)
// ---------------------------------------------------------------------------
export const subscribeEmployees = (callback: (employees: Employee[]) => void) => {
  const uid = getEffectiveOwnerId();
  if (!uid) return () => {};

  const q = query(
    collection(db, 'employees'),
    where('ownerId', '==', uid)
  );

  return onSnapshot(q, (snapshot) => {
    const list = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Employee));
    list.sort((a, b) => a.name.localeCompare(b.name));
    callback(list);
  }, (err) => handleCloudError(err, OperationType.LIST, 'employees'));
};

export const addEmployee = withActionDeadline(async (
  employee: Omit<Employee, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> => {
  requireManagement();
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');

  if(employee.pin) assertTemporaryEmployeePin(employee.pin);
  const ref = doc(collection(db, 'employees'));
  const now = Date.now();
  const cleanData = removeUndefinedFields({
    ...employee,
    ...(employee.pin ? {pin:employee.pin.trim()} : {}),
    mustChangePin: true,
    isActive: employee.isActive ?? true,
    ownerId: uid,
    createdAt: now,
    updatedAt: now
  });

  try {
    await setDoc(ref, cleanData);
    return ref.id;
  } catch (err) {
    handleCloudError(err, OperationType.CREATE, 'employees');
    throw err;
  }
});

export const updateEmployee = withActionDeadline(async (id: string, data: Partial<Employee>): Promise<void> => {
  requireManagement();
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');

  if(data.pin !== undefined) assertTemporaryEmployeePin(data.pin);
  try {
    const current = data.pin !== undefined ? await getDoc(doc(db,'employees',id)) : null;
    const resetPin = current?.exists() && current.data().pin !== data.pin;
    const cleanData = removeUndefinedFields({
      ...data,
      ...(resetPin ? {mustChangePin:true} : {}),
      updatedAt: Date.now()
    });
    await updateDoc(doc(db, 'employees', id), cleanData);
  } catch (err) {
    handleCloudError(err, OperationType.UPDATE, `employees/${id}`);
    throw err;
  }
});

export const deleteEmployee = withActionDeadline(async (id: string, employeeName?: string): Promise<void> => {
  requireManagement();
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Unauthenticated');

  try {
    await deleteDoc(doc(db, 'employees', id));

    const activeEmp = getActiveEmployeeStorage();
    recordMovement({
      sourceOwnerId: uid,
      timestamp: Date.now(),
      employeeId: activeEmp.id,
      employeeName: activeEmp.name,
      employeeRole: activeEmp.role,
      type: 'employee_logout',
      description: `Funcionário excluído da equipe: "${employeeName || id}"`,
      entityId: id,
      entityName: employeeName
    }).catch(() => {});
  } catch (err) {
    handleCloudError(err, OperationType.DELETE, `employees/${id}`);
    throw err;
  }
});

// ---------------------------------------------------------------------------
// MOVEMENTS & AUDIT HISTORY (HISTÓRICO DE MOVIMENTAÇÃO)
// ---------------------------------------------------------------------------
export const recordMovement = withActionDeadline(async (
  movement: {
    sourceOwnerId?: string; // Capture the mutation store; late responses never create logs in another account.
    type: MovementType;
    description: string;
    timestamp?: number;
    employeeId?: string;
    employeeName?: string;
    employeeRole?: string;
    entityId?: string;
    entityName?: string;
    quantity?: number;
    amount?: number;
    previousValue?: string | number;
    newValue?: string | number;
    notes?: string;
    skipSupabaseSync?: boolean;
  }
): Promise<string> => {
  const uid = getEffectiveOwnerId();
  if (movement.sourceOwnerId && movement.sourceOwnerId !== uid) return '';
  if (!uid) return '';

  const now = Date.now();
  const ref = doc(collection(db, 'movements'));
  const activeEmp = getActiveEmployeeStorage();

  const payload: Movement = {
    timestamp: movement.timestamp || now,
    employeeId: movement.employeeId || activeEmp.id,
    employeeName: movement.employeeName || activeEmp.name,
    employeeRole: movement.employeeRole || activeEmp.role || 'Operador',
    type: movement.type,
    description: movement.description,
    entityId: movement.entityId,
    entityName: movement.entityName,
    quantity: movement.quantity,
    amount: movement.amount,
    previousValue: movement.previousValue,
    newValue: movement.newValue,
    notes: movement.notes,
    ownerId: uid,
    createdAt: now
  };

  const cleanPayload = removeUndefinedFields(payload as any);

  try {
    await setDoc(ref, cleanPayload);
    if (getEffectiveOwnerId() !== uid) return ref.id;
    // Dispatch local event for instant UI awareness
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('movement-recorded', { detail: cleanPayload }));
    }



    return ref.id;
  } catch (err) {
    console.warn('Movement record failed softly:', err);
    return '';
  }
});

export const subscribeMovements = (callback: (movements: Movement[]) => void) => {
  const uid = getEffectiveOwnerId();
  if (!uid) return () => {};

  const q = query(
    collection(db, 'movements'),
    where('ownerId', '==', uid)
  );

  return onSnapshot(q, (snapshot) => {
    const list = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Movement));
    list.sort((a, b) => b.timestamp - a.timestamp);
    callback(list);
  }, (err) => handleCloudError(err, OperationType.LIST, 'movements'));
};

export const getMovementsByDateRange = async (
  startTimestamp: number,
  endTimestamp: number,
  employeeId?: string,
  type?: string
): Promise<Movement[]> => {
  const uid = getEffectiveOwnerId();
  if (!uid) return [];

  try {
    const q = query(
      collection(db, 'movements'),
      where('ownerId', '==', uid)
    );
    const snap = await getDocs(q);
    let list = snap.docs.map(d => ({ id: d.id, ...d.data() } as Movement));

    // Memory filter
    list = list.filter(m => m.timestamp >= startTimestamp && m.timestamp <= endTimestamp);

    if (employeeId && employeeId !== 'all') {
      list = list.filter(m => m.employeeId === employeeId);
    }

    if (type && type !== 'all') {
      list = list.filter(m => m.type === type);
    }

    return list.sort((a, b) => b.timestamp - a.timestamp);
  } catch (err) {
    handleCloudError(err, OperationType.LIST, 'movements');
    return [];
  }
};

// ---------------------------------------------------------------------------
// TEAM INVITATIONS & SUB-ACCOUNTS (SUB-CONTA DO ESTABELECIMENTO)
// ---------------------------------------------------------------------------
export const createTeamInvitation = withActionDeadline(async (data: {
  email: string;
  name: string;
  role: string;
  phone?: string;
  pin?: string;
}): Promise<{ inviteId: string; inviteUrl: string; storeName: string }> => {
  requireOwner();
  const currentUid = auth.currentUser?.uid;
  if (!currentUid) throw new Error('Unauthenticated');

  const ref = doc(collection(db, 'teamInvitations'));
  const now = Date.now();
  const cleanEmail = data.email.trim().toLowerCase();

  assertTemporaryEmployeePin(data.pin || '');
  const settingsSnap = await getDoc(doc(db, 'settings', currentUid));
  const storeName = invitationStoreName(settingsSnap.exists() ? settingsSnap.data().storeName : '');
  const empSnap = await getDocs(query(collection(db,'employees'),where('ownerId','==',currentUid),where('email','==',cleanEmail)));
  const empRef = empSnap.empty ? doc(collection(db,'employees')) : doc(db,'employees',empSnap.docs[0].id);
  await runTransaction(db,async transaction=>{
    const current = await transaction.get(empRef);
    const old = current.exists() ? current.data() : {};
    transaction.set(ref,removeUndefinedFields({ownerId:currentUid,storeName,email:cleanEmail,name:data.name.trim(),role:data.role,phone:data.phone?.trim() || undefined,status:'pending',createdAt:now}));
    // The temporary PIN belongs only to the employee record, never the invitation link or public invitation data.
    transaction.set(empRef,removeUndefinedFields({...old,name:data.name.trim(),role:data.role,email:cleanEmail,phone:data.phone?.trim() || undefined,
      pin:data.pin?.trim() || old.pin,mustChangePin:true,isActive:true,color:old.color || 'bg-emerald-500',ownerId:currentUid,createdAt:old.createdAt || now,updatedAt:now}));
  });

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const inviteUrl = `${origin}?invite=${ref.id}&store=${currentUid}`;

  return { inviteId: ref.id, inviteUrl, storeName };
});

export const getStoreInvitationById = async (inviteId: string): Promise<TeamInvitation | null> => {
  if (!inviteId) return null;
  try {
    const invRef = doc(db, 'teamInvitations', inviteId);
    const invSnap = await getDoc(invRef);
    if (invSnap.exists()) {
      return { id: invSnap.id, ...invSnap.data() } as TeamInvitation;
    }
    return null;
  } catch {
    return null;
  }
};

export const checkAndAcceptPendingInvitation = async (
  userUid: string,
  userEmail: string,
  inviteIdFromUrl?: string | null
): Promise<ActiveStoreSession | null> => {
  if (!userUid || !userEmail) return null;

  const cleanEmail = userEmail.trim().toLowerCase();
  setActiveStoreSession(null);

  try {
    // 1. Verificar se o usuário já tem uma associação ativa de sub-conta
    const userStoreRef = doc(db, 'userStores', userUid);
    const userStoreSnap = await getDoc(userStoreRef);
    if (userStoreSnap.exists()) {
      const data = userStoreSnap.data() as UserStore;
      const session: ActiveStoreSession = {
        storeOwnerId: data.ownerId,
        storeName: data.storeName,
        isEmployee: data.ownerId !== userUid,
        employeeId: userUid,
        employeeName: data.name,
        employeeRole: data.role,
        employeeEmail: data.email
      };
      setActiveStoreSession(session);
      return session;
    }

    // 2. Se houver inviteId na URL ou convite pendente por e-mail
    let targetInvite: TeamInvitation | null = null;
    let targetDocId = '';

    if (inviteIdFromUrl) {
      const invRef = doc(db, 'teamInvitations', inviteIdFromUrl);
      const invSnap = await getDoc(invRef);
      if (invSnap.exists()) {
        const invData = invSnap.data() as TeamInvitation;
        if (invData.status === 'pending' && invData.email.toLowerCase() === cleanEmail) {
          targetInvite = invData;
          targetDocId = invSnap.id;
        }
      }
    }

    if (!targetInvite) {
      const q = query(
        collection(db, 'teamInvitations'),
        where('email', '==', cleanEmail),
        where('status', '==', 'pending')
      );
      const snap = await getDocs(q);
      if (!snap.empty) {
        targetInvite = snap.docs[0].data() as TeamInvitation;
        targetDocId = snap.docs[0].id;
      }
    }

    if (targetInvite) {
      const now = Date.now();
      const { data: accepted, error } = await supabase.rpc('eu_accept_invitation', { invite_id: targetDocId });
      if (error) throw new Error(error.message);
      if (!accepted || accepted.ownerId !== targetInvite.ownerId) throw new Error('Não foi possível confirmar o vínculo com a loja.');

      const session: ActiveStoreSession = {
        storeOwnerId: targetInvite.ownerId,
        storeName: targetInvite.storeName,
        isEmployee: true,
        employeeId: userUid,
        employeeName: targetInvite.name,
        employeeRole: targetInvite.role,
        employeeEmail: cleanEmail
      };
      setActiveStoreSession(session);

      // Definir funcionário ativo no turno
      setActiveEmployeeStorage({
        id: userUid,
        name: targetInvite.name,
        role: targetInvite.role
      });

      // The employee provider starts the authoritative shift after employee resolution.

      return session;
    }

    return null;
  } catch (err) {
    console.warn('Não foi possível confirmar a loja da conta.');
    throw err;
  }
};

export const leaveStoreSubAccount = async (userUid: string) => {
  try {
    await deleteDoc(doc(db, 'userStores', userUid));
  } catch {}
  setActiveStoreSession(null);
  setActiveEmployeeStorage(null);
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
};

// ---------------------------------------------------------------------------
// CUSTOMER SALES & PAYMENTS LEDGER (HISTÓRICO DO FIADO / CADERNETA)
// ---------------------------------------------------------------------------
export const subscribeCustomerSales = (
  customerId: string,
  callback: (sales: Sale[]) => void
) => {
  const uid = getEffectiveOwnerId();
  if (!uid || !customerId) return () => {};

  const q = query(
    collection(db, 'sales'),
    where('ownerId', '==', uid),
    where('customerId', '==', customerId)
  );

  return onSnapshot(q, (snapshot) => {
    const list = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Sale));
    list.sort((a, b) => b.createdAt - a.createdAt);
    callback(list);
  }, (err) => handleCloudError(err, OperationType.LIST, 'sales/byCustomer'));
};

export const subscribeCustomerPayments = (
  customerId: string,
  callback: (payments: Payment[]) => void
) => {
  const uid = getEffectiveOwnerId();
  if (!uid || !customerId) return () => {};

  const q = query(
    collection(db, 'payments'),
    where('ownerId', '==', uid),
    where('customerId', '==', customerId)
  );

  return onSnapshot(q, (snapshot) => {
    const list = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Payment));
    list.sort((a, b) => b.createdAt - a.createdAt);
    callback(list);
  }, (err) => handleCloudError(err, OperationType.LIST, 'payments/byCustomer'));
};

export const getSaleItemsForSale = async (saleId: string): Promise<SaleItem[]> => {
  const uid = getEffectiveOwnerId();
  if (!uid || !saleId) return [];
  try {
    const snap = await getDocs(collection(db, `sales/${saleId}/saleItems`));
    return snap.docs.map(d => ({ id: d.id, ...d.data() } as SaleItem));
  } catch {
    return [];
  }
};


async function deleteMultipleProductsImpl(ids: string[]) {
  requireManagement();
  if (!ids || ids.length === 0) return;
  const { doc, writeBatch } = await import('./cloudStore');
  const batch = writeBatch(db);
  
  ids.forEach(id => {
    const ref = doc(db, 'products', id);
    batch.delete(ref);
  });
  
  await batch.commit();
}

export const deleteMultipleProducts = withActionDeadline(deleteMultipleProductsImpl);


export async function getProductDuplicates(candidate: Pick<Product, 'name' | 'barcode'>, excludeId?: string) {
  const uid = getEffectiveOwnerId();
  if (!uid) throw new Error('Entre na sua conta.');
  const snapshot = await getDocs(query(collection(db, 'products'), where('ownerId', '==', uid)));
  return findDuplicateProducts(candidate, snapshot.docs.map(row => normalizeCigaretteStock({ ...row.data(), id: row.id } as Product)), excludeId);
}

// Preserve the original record for historical sales and purchases; hide it from active lists.
export const mergeProducts = withProductWriteQueue(async (targetId: string, sourceId: string, allowSimilar = false) => {
  requireOwner();
  if (targetId === sourceId) throw new Error('Escolha dois produtos diferentes.');
  const uid = getEffectiveOwnerId();
  await runTransaction(db, async transaction => {
    const targetRef = doc(db, 'products', targetId), sourceRef = doc(db, 'products', sourceId);
    const [targetDoc, sourceDoc] = await Promise.all([transaction.get(targetRef), transaction.get(sourceRef)]);
    if (!targetDoc.exists() || !sourceDoc.exists()) throw new Error('Produto não encontrado.');
    const target = normalizeCigaretteStock(targetDoc.data() as Product), source = normalizeCigaretteStock(sourceDoc.data() as Product);
    if (target.ownerId !== uid || source.ownerId !== uid || target.mergedIntoId || source.mergedIntoId) throw new Error('Estes produtos não estão disponíveis para mesclar.');
    if (!isDuplicateProduct(target, source) && !(allowSimilar && similarProductNames(target.name, source.name))) throw new Error('Os produtos não correspondem. Atualize a lista.');
    if (target.type !== source.type) throw new Error('Não é possível somar carteiras de cigarro com unidades comuns. Corrija o tipo antes de mesclar.');
    const stock = (Math.round(target.stock * 20) + Math.round(source.stock * 20)) / 20;
    if (!isValidStockQuantity(stock)) throw new Error('Estoque inválido.');
    const now = Date.now();
    const lots=restoreLots(await loadInventoryLots(target,targetId),await loadInventoryLots(source,sourceId));
    transaction.update(targetRef, { ...cigaretteStockFields(target),...lotFields(target,lots), mergedProductIds: [...new Set([...(target.mergedProductIds || []), sourceId, ...(source.mergedProductIds || [])])], stock, initialStock: (Math.round((target.initialStock ?? target.stock) * 20) + Math.round((source.initialStock ?? source.stock) * 20)) / 20, updatedAt: now });
    transaction.update(sourceRef, { ...cigaretteStockFields(source), stock: 0, fifoLots:[], initialStock: 0, mergedIntoId: targetId, mergedAt: now, updatedAt: now });
  });
});

async function cancelledSaleIds(ownerId:string) {
  const rows=await getDocs(query(collection(db,'sales'),where('ownerId','==',ownerId),where('cancelledAt','>',0)));
  return new Set(rows.docs.filter(d=>d.data().cancelledAt).map(d=>d.id));
}

/** Owner-scoped history, paginated to avoid Supabase's default row limit. */
export async function getProductSalesTotals(products: Product[], signal?: AbortSignal): Promise<Record<string, number>> {
  const ownerId = getEffectiveOwnerId();
  if (!ownerId) return {};
  if(getAccessState().scoped)return workforceRpc<Record<string,number>>('eu_product_popularity');
  const cancelled=await cancelledSaleIds(ownerId);
  const byId = new Map(products.map(product => [product.id, product]));
  const totals: Record<string, number> = Object.create(null);
  for (let offset = 0; ; offset += 1000) {
    const result = await supabase.from('eu_sale_items').select('id,collection_path,data')
      .eq('owner_id', ownerId).order('collection_path').order('id').range(offset, offset + 999)
      .abortSignal(signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000));
    if (result.error) throw new Error('Não foi possível consultar os produtos mais vendidos.');
    if (getEffectiveOwnerId() !== ownerId) throw new Error('A sessão da loja mudou.');
    const rows = result.data || [];
    for (const row of rows) {
      if(cancelled.has(row.collection_path?.split('/')[1]))continue;
      const item = row.data as SaleItem;
      if (!byId.has(item.productId)) continue;
      totals[item.productId] = Math.round(((totals[item.productId] || 0) + soldBaseQuantity(item, byId.get(item.productId))) * 10000) / 10000;
    }
    if (rows.length < 1000) return totals;
  }
}


/** Resumable migration: one image at a time; stale photos and stock are never overwritten. */
export async function migrateProductImages(products: Product[], shouldContinue: () => boolean = () => true): Promise<number> {
  const ownerId = getEffectiveOwnerId();
  if (!ownerId) return 0;
  let migrated = 0;
  for (const product of products) {
    if (!shouldContinue() || getEffectiveOwnerId() !== ownerId) break;
    if (!product.id || !isEmbeddedProductImage(product.imageUrl)) continue;
    const original = product.imageUrl;
    const imageUrl = await storeProductImage(original,ownerId);
    if (!shouldContinue() || getEffectiveOwnerId() !== ownerId) break;
    const updated = await runTransaction(db,async transaction => {
      const ref = doc(db,'products',product.id!);
      const current = await transaction.get(ref);
      if (!shouldContinue() || getEffectiveOwnerId() !== ownerId || !current.exists() || current.data().ownerId !== ownerId || current.data().imageUrl !== original) return false;
      transaction.update(ref,{imageUrl,updatedAt:Date.now()});
      return true;
    });
    if (updated) migrated++;
  }
  return migrated;
}


/** One lightweight paginated pass for legacy customers; new financial writes carry their timestamp. */
export async function getCustomerLastMovements(): Promise<Record<string, number>> {
  const ownerId=getEffectiveOwnerId();
  if(!ownerId)return {};
  const maps=await Promise.all(['eu_sales','eu_payments'].map(async table=>{
    const result:Record<string,number>=Object.create(null);
    for(let offset=0;;offset+=1000){
      let request=supabase.from(table).select('customer_id:data->>customerId,created_at:data->>createdAt').eq('owner_id',ownerId);
      if(table==='eu_sales')request=request.eq('data->>type','fiado');
      const {data,error}=await request.order('collection_path').order('id').range(offset,offset+999).abortSignal(AbortSignal.timeout(15000));
      if(error)throw new Error('Não foi possível consultar as datas do fiado.');
      if(getEffectiveOwnerId()!==ownerId)throw new Error('A sessão da loja mudou.');
      for(const row of data||[]){
        const timestamp=Number(row.created_at);
        if(typeof row.customer_id==='string'&&Number.isFinite(timestamp)&&timestamp>0)result[row.customer_id]=Math.max(result[row.customer_id]||0,timestamp);
      }
      if((data||[]).length<1000)return result;
    }
  }));
  const combined:Record<string,number>=Object.create(null);
  for(const map of maps)for(const [id,time]of Object.entries(map))combined[id]=Math.max(combined[id]||0,time);
  return combined;
}

// Stable entry IDs make retries safe, including after a request timeout.
export const importDebtNotebook = withActionDeadline(async (entries: NotebookEntry[], confirmed: boolean) => {
  requireManagement();
 if (confirmed !== true) throw new Error('Confirme a conferência antes de salvar');
 validateNotebook(entries);
 const ownerId = getEffectiveOwnerId();
 if (!ownerId) throw new Error('Unauthenticated');
 const refs = entries.map(entry => doc(db, 'customers', entry.customerId || `notebook_${entry.id}`));
 return runTransaction(db, async transaction => {
  const snapshots = await Promise.all(refs.map(ref=>transaction.get(ref)));
  const pending = new Map<string, any>();
  entries.forEach((entry,index) => {
   const existing = pending.get(refs[index].id) || (snapshots[index].exists() ? snapshots[index].data() : null);
   if (entry.customerId && !existing) throw new Error('Cliente não encontrado');
   if (existing && existing.ownerId !== ownerId) throw new Error('Cliente de outra loja');
   if (existing?.debtImports?.some((item: {id:string})=>item.id===entry.id)) return;
   const now = Date.now();
   const description = `Importado da caderneta em ${new Date(now).toLocaleDateString('pt-BR', {day:'2-digit',month:'2-digit',timeZone:'America/Sao_Paulo'})}`;
   const customer = existing || {name:entry.name.trim(),previousDebt:0,totalDebt:0,ownerId,createdAt:now};
   pending.set(refs[index].id, {...customer,totalDebt:(Math.round(customer.totalDebt*100)+moneyCents(entry.amount))/100,updatedAt:now,lastMovementAt:now,
    debtImports:[...(customer.debtImports || []),{id:entry.id,createdAt:now,description,amount:moneyCents(entry.amount)/100,lines:entry.lines.map(line=>({description:line.description,amount:moneyCents(line.amount)/100})),readTotal:entry.readTotal,summedTotal:notebookSum(entry.lines)}]});
  });
  for(const [id,data] of pending) transaction.set(doc(db,'customers',id),data);
 });
});

export const changeEmployeeFirstPin = withActionDeadline(async (id:string,oldPin:string,newPin:string) => {
 assertEmployeePin(newPin);
 if(getAccessState().role==='employee' && id!==getAccessState().employeeId)throw new Error('Troque apenas sua própria senha.');
 if(getAccessState().scoped){if(id!==getAccessState().employeeId)throw new Error('Troque apenas sua própria senha.');await workforceRpc('eu_change_own_pin',{old_pin:oldPin,new_pin:newPin});return;}
 const ownerId=getEffectiveOwnerId();if(!ownerId)throw new Error('Unauthenticated');
 return runTransaction(db,async transaction=>{
  const ref=doc(db,'employees',id),snapshot=await transaction.get(ref);
  if(!snapshot.exists())throw new Error('Funcionário não encontrado');
  const employee=snapshot.data();
  if(employee.ownerId!==ownerId || !employee.isActive)throw new Error('Funcionário indisponível');
  const session=getActiveStoreSession();
  if(session?.isEmployee && (!session.employeeEmail || !employee.email || employee.email.toLowerCase()!==session.employeeEmail.toLowerCase()))throw new Error('Funcionário de outra conta');
  if(employee.pin && employee.pin!==oldPin.trim())throw new Error('Senha atual incorreta');
  if(employee.pin===newPin.trim())throw new Error('Escolha uma senha diferente da senha provisória');
  transaction.update(ref,{pin:newPin.trim(),mustChangePin:false,pinChangedAt:Date.now(),updatedAt:Date.now()});
 });
});

/** Recent owner-scoped sale lines, including fractional formats. Never use cached averages. */
export async function getReplenishmentSales(signal?: AbortSignal): Promise<SaleItem[]> {
  requireManagement();
  const ownerId = getEffectiveOwnerId();
  if (!ownerId) throw new Error('Entre na sua conta.');
  const cancelled=await cancelledSaleIds(ownerId);
  const since = Date.now() - 14 * 86400000;
  const items: SaleItem[] = [];
  for (let offset = 0; ; offset += 1000) {
    const result = await supabase.from('eu_sale_items').select('id,collection_path,data')
      .eq('owner_id', ownerId).gte('data->>createdAt', String(since))
      .order('collection_path').order('id').range(offset, offset + 999)
      .abortSignal(signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000));
    if (result.error) throw new Error('Não foi possível consultar as vendas para reposição.');
    if (getEffectiveOwnerId() !== ownerId) throw new Error('A sessão da loja mudou.');
    const rows = result.data || [];
    items.push(...rows.filter(row=>!cancelled.has(row.collection_path?.split('/')[1])).map(row => ({...row.data, id: row.id} as SaleItem)));
    if (rows.length < 1000) return items;
  }
}

export const saveBonusRule = withActionDeadline(async (rule: BonusRule | null, removeId?: string) => {
  requireManagement();
  const uid=getEffectiveOwnerId();
  if (!uid) throw new Error('Entre na sua conta.');
  await runTransaction(db,async transaction=>{
    const ref=doc(db,'settings',uid),snapshot=await transaction.get(ref);
    if (!snapshot.exists()) throw new Error('Cadastre a loja antes de salvar a regra.');
    if (rule) {
      const products=await Promise.all([...new Set([rule.productId,rule.bonusProductId])].map(async id=>{
        const p=await transaction.get(doc(db,'products',id));
        if (!p.exists() || p.data().ownerId!==uid) throw new Error('Produto não disponível nesta loja.');
        return {id:p.id,...p.data()} as Product;
      }));
      validBonusRule(rule,products);
    }
    const rules=(snapshot.data().bonusRules || []) as BonusRule[];
    transaction.update(ref,{bonusRules:[...rules.filter(r=>r.id!==(rule?.id || removeId)),...(rule?[{...rule,supplier:rule.supplier.trim()}]:[])],updatedAt:Date.now()});
  });
});

/** A stale suggestion must never overwrite a price changed on another device. */
export const resolvePriceReview=withProductWriteQueue(async(id:string,reviewId:string,accept:boolean)=>{
  requireManagement();
  const uid=getEffectiveOwnerId();if(!uid)throw new Error('Entre na sua conta.');
  const movementRef=doc(collection(db,'movements')),now=Date.now();
  await runTransaction(db,async transaction=>{
    const ref=doc(db,'products',id),snapshot=await transaction.get(ref);
    if(!snapshot.exists() || snapshot.data().ownerId!==uid || snapshot.data().mergedIntoId)throw new Error('Produto não disponível.');
    const product=normalizeCigaretteStock(snapshot.data() as Product),review=product.pendingPriceReview;
    if(!review || review.id!==reviewId || review.newCost!==(product.lastCost ?? product.unitCost))throw new Error('O custo ou preço mudou em outro aparelho. Confira a sugestão atualizada.');
    const update:Partial<Product>={pendingPriceReview:null,updatedAt:now};
    if(accept){
      for(const price of review.prices){
        if(Number(product[price.field] || 0)!==price.oldPrice)throw new Error('O preço mudou em outro aparelho. Confira antes de aceitar.');
        update[price.field]=price.newPrice;
      }
      const changes=changedPrices(product,{...product,...update});
      if(changes.length)transaction.set(movementRef,priceAudit(id,product,changes,uid,now));
    }
    transaction.update(ref,update);
  });
});
