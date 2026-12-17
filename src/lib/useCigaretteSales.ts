import { useEffect, useState } from 'react';
import { getSavedBusinessSector, sectorSellsCigarettes } from './categories';

/** True when the store's business sector offers fractional cigarette sales; follows sector changes live. */
export function useCigaretteSales(): boolean {
  const [enabled, setEnabled] = useState(() => sectorSellsCigarettes(getSavedBusinessSector()));
  useEffect(() => {
    const update = () => setEnabled(sectorSellsCigarettes(getSavedBusinessSector()));
    update();
    window.addEventListener('cloud-categories', update);
    return () => window.removeEventListener('cloud-categories', update);
  }, []);
  return enabled;
}
