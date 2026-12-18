import { moneyLocale } from './currency';
import type { Product, SaleFormat } from '../types';

export const CIGARETTE_UNITS = { unit: 0.05, halfCart: 0.5, cart: 1, pack: 10 } as const;

export function getPackageUnits(product: Pick<Product, 'type' | 'unitsPerPackage'>): number {
  return product.type === 'cigarro' ? CIGARETTE_UNITS.pack : Math.max(1, Number(product.unitsPerPackage) || 1);
}

/** Supplier half packs do not redefine the POS sale pack. */
export function getPurchasePackageUnits(product: Pick<Product, 'type' | 'unitsPerPackage' | 'supplierPackageUnits'>): number {
  return product.type === 'cigarro' ? product.supplierPackageUnits === 5 ? 5 : 10 : getPackageUnits(product);
}

/** Services (manicure, corte, conserto) are sold without stock, purchases or lots. */
export function isService(product?: Pick<Product, 'kind'> | null): boolean {
  return product?.kind === 'service';
}

type SaleFormatProduct = Pick<Product, 'type' | 'unitsPerPackage' | 'purchaseForm'> & Partial<Pick<Product, 'saleFormats' | 'priceUnit'>>;

/** Sale formats offered at the register. Products saved before this choice keep the legacy rule. */
export function productSaleFormats(product: SaleFormatProduct): SaleFormat[] {
  if (product.type === 'cigarro') return Number(product.priceUnit) > 0 ? ['maco', 'unidade'] : ['maco'];
  const chosen = (product.saleFormats || []).filter(format => format === 'unidade' || format === 'pacote' || format === 'fardo');
  if (product.saleFormats?.length) return chosen;
  return Math.max(1, Number(product.unitsPerPackage) || 1) > 1 ? ['unidade', product.purchaseForm === 'fardo' ? 'fardo' : 'pacote'] : ['unidade'];
}
export function sellsUnit(product: SaleFormatProduct): boolean {
  return product.type === 'cigarro' || productSaleFormats(product).includes('unidade');
}
export function sellsPackage(product: SaleFormatProduct): boolean {
  return product.type !== 'cigarro' && getPackageUnits(product) > 1 && productSaleFormats(product).some(format => format === 'pacote' || format === 'fardo');
}

export function getCigaretteFormats(product: Pick<Product, 'basePrice' | 'priceUnit' | 'priceHalfCart' | 'priceCart' | 'pricePack'>) {
  // Missing/zero prices disable a format; never infer prices from basePrice.
  return [
    { label: '10 carteiras fechadas', units: CIGARETTE_UNITS.pack, price: Number(product.pricePack) },
    { label: 'Carteira (1 carteira fechada)', units: CIGARETTE_UNITS.cart, price: Number(product.priceCart) },
    { label: 'Meia Carteira (10 unidades)', units: CIGARETTE_UNITS.halfCart, price: Number(product.priceHalfCart) },
    { label: 'Unidade Avulsa (1 cigarro)', units: CIGARETTE_UNITS.unit, price: Number(product.priceUnit) }
  ].filter(format => Number.isFinite(format.price) && format.price > 0);
}

interface StockLine {
  product: Pick<Product, 'id' | 'name'>;
  quantity: number;
  stockDeduction: number;
}

/** Compare and subtract in integer twentieths to avoid fractional drift. */
export function calculateStockUpdates(lines: StockLine[], products: (Pick<Product, 'id' | 'name' | 'stock'> & Partial<Pick<Product, 'kind'>>)[]) {
  const deductions = new Map<string, number>();
  for (const line of lines) {
    const id = line.product.id;
    if (!id || !Number.isSafeInteger(line.quantity) || line.quantity < 1 ||
        !isValidStockQuantity(line.stockDeduction) || line.stockDeduction <= 0) {
      throw new Error('Quantidade ou formato de venda inválido.');
    }
    deductions.set(id, (deductions.get(id) ?? 0) + line.quantity * Math.round(line.stockDeduction * 20));
  }
  return Array.from(deductions, ([id, units]) => {
    const product = products.find(product => product.id === id);
    if (product?.kind === 'service') return null;
    if (!product || !isValidStockQuantity(product.stock) || Math.round(product.stock * 20) < units) {
      throw new Error(`Estoque insuficiente para ${product?.name ?? 'este produto'}. Revise o carrinho.`);
    }
    return { id, newStock: (Math.round(product.stock * 20) - units) / 20 };
  }).filter((update): update is { id: string; newStock: number } => update !== null);
}


export function isValidStockQuantity(value: number): boolean {
  return Number.isFinite(value) && value >= 0 &&
    Math.abs(value * 20 - Math.round(value * 20)) < 1e-8;
}

/** Legacy cigarette records use individual cigarettes; convert once using a unit marker. */
export function normalizeCigaretteStock<T extends Partial<Product>>(product: T): T {
  if (product.type !== 'cigarro') return product;
  if (product.stockUnit === 'carteira') {
    const normalized = { ...product, unitsPerPackage: 10 };
    for (const field of ['stock', 'initialStock'] as const) {
      const value = product[field];
      if (value !== undefined && isValidStockQuantity(value)) normalized[field] = Math.round(value * 20) / 20;
    }
    return normalized;
  }
  const converted: any = { ...product, stockUnit: 'carteira', unitsPerPackage: 10, purchaseForm: 'pacote' };
  for (const field of ['stock', 'initialStock', 'safetyStock', 'maxStock', 'dailyAverageSales'] as const) {
    if (product[field] !== undefined) converted[field] = Number(product[field]) / 20;
  }
  if (product.unitCost !== undefined) converted.unitCost = Number(product.unitCost) * 20;
  return converted;
}

export function cigaretteStockFields(product: Partial<Product>): Partial<Product> {
  if (product.type !== 'cigarro') return {};
  const normalized = normalizeCigaretteStock(product);
  const fields: Partial<Product> = { stockUnit: 'carteira', unitsPerPackage: 10, purchaseForm: 'pacote' };
  for (const key of ['stock', 'initialStock', 'safetyStock', 'maxStock', 'dailyAverageSales', 'unitCost'] as const) {
    if (normalized[key] !== undefined) fields[key] = normalized[key];
  }
  return fields;
}

/** Display the physical balance using integer cigarettes, never supplier packages. */
export function stockInputValue(stock: number | string | null | undefined): number | '' {
  if (stock === undefined || stock === null || (typeof stock === 'string' && !stock.trim())) return '';
  const value = typeof stock === 'string' ? Number(stock.trim().replace(',', '.')) : stock;
  return !Number.isFinite(value) ? '' : Math.round((value + Number.EPSILON) * 100) / 100;
}

export function formatStockNumber(stock: number, language = 'pt-BR'): string {
  if (!Number.isFinite(stock)) return '—';
  const rounded = Math.round((stock + Number.EPSILON) * 100) / 100;
  return (Object.is(rounded, -0) ? 0 : rounded).toLocaleString(moneyLocale(language), { maximumFractionDigits: 2 });
}
export function formatCigaretteStock(stock: number, language = 'pt-BR'): string {
  const count = Math.round(stock * 20);
  if (!Number.isSafeInteger(count) || count < 0) return '—';
  const wallets = Math.floor(count / 20), loose = count % 20;
  const en = language === 'en', es = language === 'es';
  const wallet = en ? (wallets === 1 ? 'pack' : 'packs') : es ? (wallets === 1 ? 'cajetilla' : 'cajetillas') : (wallets === 1 ? 'carteira' : 'carteiras');
  const whole = `${formatStockNumber(wallets, language)} ${wallet}`;
  if (!loose) return whole;
  const and = en ? 'and' : es ? 'y' : 'e';
  if (loose === 10) return wallets ? `${whole} ${and} ${en ? 'a half' : es ? 'media' : 'meia'}` : en ? 'half a pack' : es ? 'media cajetilla' : 'meia carteira';
  const unit = en ? (loose === 1 ? 'cigarette' : 'cigarettes') : es ? (loose === 1 ? 'cigarrillo' : 'cigarrillos') : (loose === 1 ? 'cigarro' : 'cigarros');
  const remainder = `${loose} ${unit}`;
  return wallets ? `${whole} ${and} ${remainder}` : remainder;
}

export function formatProductStock(product: Pick<Product, 'type' | 'stock'>, stock = product.stock, language = 'pt-BR'): string {
  if (product.type === 'cigarro') return formatCigaretteStock(stock, language);
  const unit = language === 'en' ? (stock === 1 ? 'unit' : 'units') : stock === 1 ? 'unidade' : 'unidades';
  return `${formatStockNumber(stock, language)} ${language === 'es' ? (stock === 1 ? 'unidad' : 'unidades') : unit}`;
}
