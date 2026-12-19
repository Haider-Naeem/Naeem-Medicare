// src/utils/batchUtils.js
// Helpers for multi-batch inventory, expiry tracking, and FEFO (First Expired, First Out) allocation.

const MONTH_MAP = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
};

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Normalize various expiry date formats into "YYYY-MM" (or "YYYY-MM-DD" if day given).
 * Supports: "2026-08", "2026-08-31", "08/2026", "08-26", "AUG 2026", "AUG-26", "2026/08"
 */
export function normalizeExpiryDate(input) {
  if (!input) return '';
  const str = String(input).trim();
  if (!str) return '';

  // Already YYYY-MM or YYYY-MM-DD
  let m = str.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?$/);
  if (m) {
    const year = m[1];
    const month = m[2].padStart(2, '0');
    if (parseInt(month, 10) >= 1 && parseInt(month, 10) <= 12) {
      return `${year}-${month}`;
    }
  }

  // MM/YYYY or MM-YYYY or MM/YY or MM-YY
  m = str.match(/^(\d{1,2})[-/.\s](\d{2}|\d{4})$/);
  if (m) {
    const monthNum = parseInt(m[1], 10);
    let year = m[2];
    if (year.length === 2) year = `20${year}`;
    if (monthNum >= 1 && monthNum <= 12) {
      return `${year}-${String(monthNum).padStart(2, '0')}`;
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY
  m = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    const monthNum = parseInt(m[2], 10);
    let year = m[3];
    if (year.length === 2) year = `20${year}`;
    if (monthNum >= 1 && monthNum <= 12) {
      return `${year}-${String(monthNum).padStart(2, '0')}`;
    }
  }

  // MMM YYYY or MMM-YY or MMM/2026 (e.g., AUG 2026, OCT-27)
  m = str.match(/^([a-zA-Z]{3,9})[-/.\s,]+(\d{2}|\d{4})$/);
  if (m) {
    const mon = MONTH_MAP[m[1].toLowerCase()];
    let year = m[2];
    if (year.length === 2) year = `20${year}`;
    if (mon) return `${year}-${mon}`;
  }

  // YYYY MMM (e.g., 2026 AUG)
  m = str.match(/^(\d{4})[-/.\s]+([a-zA-Z]{3,9})$/);
  if (m) {
    const mon = MONTH_MAP[m[2].toLowerCase()];
    if (mon) return `${m[1]}-${mon}`;
  }

  return '';
}

/**
 * Returns a Date representing the end of the expiry month (or exact day if YYYY-MM-DD).
 */
export function getExpiryEndDate(expiryStr) {
  const norm = normalizeExpiryDate(expiryStr);
  if (!norm) return null;
  const [y, m] = norm.split('-').map(Number);
  // Day 0 of next month = last day of expiry month
  return new Date(y, m, 0, 23, 59, 59, 999);
}

/**
 * Compute expiry status and days remaining.
 */
export function getExpiryStatus(expiryStr) {
  const endDate = getExpiryEndDate(expiryStr);
  if (!endDate) {
    return { status: 'none', daysLeft: null, label: 'No Expiry' };
  }
  const now = new Date();
  const diffMs = endDate.getTime() - now.getTime();
  const daysLeft = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

  if (daysLeft < 0) {
    return { status: 'expired', daysLeft, label: 'Expired' };
  }
  if (daysLeft <= 90) {
    return { status: 'expiring_soon', daysLeft, label: `Exp in ${daysLeft}d` };
  }
  return { status: 'valid', daysLeft, label: formatExpiryLabel(expiryStr) };
}

/**
 * Format "2026-08" -> "Aug 2026"
 */
export function formatExpiryLabel(expiryStr) {
  const norm = normalizeExpiryDate(expiryStr);
  if (!norm) return '—';
  const [y, m] = norm.split('-').map(Number);
  return `${MONTH_NAMES[m - 1] || m} ${y}`;
}

/**
 * Create a unique batch ID.
 */
export function createBatchId() {
  return `b_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Normalize a medicine's batches array (backwards-compatible with legacy medicines).
 */
export function normalizeBatches(med) {
  if (!med) return [];
  const defaultUnitsPerPack = Number(med.unitsPerPack) || 1;
  const defaultPackPurchase = Number(med.packPurchaseRate) || 0;
  const defaultPackRetail = Number(med.packRetailRate) || 0;

  if (Array.isArray(med.batches)) {
    return med.batches.map((b) => {
      const upp = Number(b.unitsPerPack) || defaultUnitsPerPack;
      const ppr = b.packPurchaseRate !== undefined ? Number(b.packPurchaseRate) : defaultPackPurchase;
      const prr = b.packRetailRate !== undefined ? Number(b.packRetailRate) : defaultPackRetail;
      return {
        batchId: b.batchId || createBatchId(),
        batchNumber: (b.batchNumber || '').trim(),
        expiryDate: normalizeExpiryDate(b.expiryDate || ''),
        mfgDate: normalizeExpiryDate(b.mfgDate || ''),
        packPurchaseRate: ppr,
        packRetailRate: prr,
        unitsPerPack: upp,
        purchasePerUnit: b.purchasePerUnit !== undefined ? Number(b.purchasePerUnit) : ppr / upp,
        retailPerUnit: b.retailPerUnit !== undefined ? Number(b.retailPerUnit) : prr / upp,
        units: Math.max(0, Number(b.units) || 0),
        addedAt: b.addedAt || '',
      };
    });
  }

  // Legacy medicine without batches array
  const units = Math.max(0, Number(med.totalUnits) || 0);
  if (units <= 0) return [];

  return [
    {
      batchId: 'legacy',
      batchNumber: 'Legacy Stock',
      expiryDate: normalizeExpiryDate(med.expiryDate || ''),
      mfgDate: '',
      packPurchaseRate: defaultPackPurchase,
      packRetailRate: defaultPackRetail,
      unitsPerPack: defaultUnitsPerPack,
      purchasePerUnit: defaultPackPurchase / defaultUnitsPerPack,
      retailPerUnit: defaultPackRetail / defaultUnitsPerPack,
      units,
      addedAt: med.createdAt || '',
    },
  ];
}

/**
 * Sort batches in FEFO order:
 * 1. Non-expired dated batches (earliest expiry first)
 * 2. Undated batches (oldest added first)
 * 3. Expired batches (earliest expiry first), unless excludeExpired = true
 */
export function sortBatchesFEFO(batches, { excludeExpired = false } = {}) {
  const list = (batches || []).filter((b) => (b.units || 0) > 0);

  const rank = (b) => {
    const exp = getExpiryStatus(b.expiryDate);
    if (exp.status === 'valid' || exp.status === 'expiring_soon') return 0;
    if (exp.status === 'none') return 1;
    return 2; // expired
  };

  const filtered = excludeExpired ? list.filter((b) => rank(b) < 2) : list;

  return [...filtered].sort((a, b) => {
    const rA = rank(a);
    const rB = rank(b);
    if (rA !== rB) return rA - rB;

    if (a.expiryDate && b.expiryDate) {
      if (a.expiryDate < b.expiryDate) return -1;
      if (a.expiryDate > b.expiryDate) return 1;
    }
    return (a.addedAt || '').localeCompare(b.addedAt || '');
  });
}

/**
 * Merge a new batch into existing batches if same batchNumber + expiryDate + rates,
 * otherwise append as a new batch.
 */
export function mergeOrAddBatch(existingBatches, newBatch) {
  const list = [...(existingBatches || [])];
  const normBatchNo = (newBatch.batchNumber || '').trim().toLowerCase();
  const normExpiry = normalizeExpiryDate(newBatch.expiryDate || '');
  const ppr = Number(newBatch.packPurchaseRate) || 0;
  const prr = Number(newBatch.packRetailRate) || 0;

  const matchIdx = list.findIndex((b) => {
    const bNo = (b.batchNumber || '').trim().toLowerCase();
    const bExp = normalizeExpiryDate(b.expiryDate || '');
    const sameBatchNo = bNo === normBatchNo;
    const sameExpiry = bExp === normExpiry;
    const samePurchase = Math.abs((Number(b.packPurchaseRate) || 0) - ppr) < 0.01;
    const sameRetail = Math.abs((Number(b.packRetailRate) || 0) - prr) < 0.01;
    return sameBatchNo && sameExpiry && samePurchase && sameRetail;
  });

  if (matchIdx !== -1) {
    list[matchIdx] = {
      ...list[matchIdx],
      units: (Number(list[matchIdx].units) || 0) + (Number(newBatch.units) || 0),
    };
  } else {
    const upp = Number(newBatch.unitsPerPack) || 1;
    list.push({
      batchId: newBatch.batchId || createBatchId(),
      batchNumber: (newBatch.batchNumber || '').trim() || `LOT-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}`,
      expiryDate: normExpiry,
      mfgDate: normalizeExpiryDate(newBatch.mfgDate || ''),
      packPurchaseRate: ppr,
      packRetailRate: prr,
      unitsPerPack: upp,
      purchasePerUnit: ppr / upp,
      retailPerUnit: prr / upp,
      units: Math.max(0, Number(newBatch.units) || 0),
      addedAt: newBatch.addedAt || new Date().toISOString(),
    });
  }

  return list;
}

/**
 * Recompute top-level medicine summary fields from its batches array.
 * Keeps active FEFO batch rates at the top level for backwards compatibility.
 */
export function computeMedicineSummaryFromBatches(med, rawBatches) {
  const activeBatches = (rawBatches || []).filter((b) => (Number(b.units) || 0) > 0);
  const sortedFEFO = sortBatchesFEFO(activeBatches);

  const totalUnits = activeBatches.reduce((sum, b) => sum + (Number(b.units) || 0), 0);
  const unitsPerPack = Number(med.unitsPerPack) || 1;
  const totalPacks = Math.floor(totalUnits / unitsPerPack);
  const stockStatus = totalUnits > 10 ? 'In Stock' : totalUnits > 0 ? 'Low Stock' : 'Out of Stock';

  // Nearest expiry among all active batches that have an expiryDate (including expired so alerts show!)
  const datedActive = activeBatches
    .filter((b) => b.expiryDate)
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  const nearestExpiry = datedActive.length > 0 ? datedActive[0].expiryDate : '';

  const leadBatch = sortedFEFO[0];
  const packPurchaseRate = leadBatch ? leadBatch.packPurchaseRate : (Number(med.packPurchaseRate) || 0);
  const packRetailRate = leadBatch ? leadBatch.packRetailRate : (Number(med.packRetailRate) || 0);
  const purchasePerUnit = leadBatch ? leadBatch.purchasePerUnit : packPurchaseRate / unitsPerPack;
  const retailPerUnit = leadBatch ? leadBatch.retailPerUnit : packRetailRate / unitsPerPack;

  return {
    batches: activeBatches,
    totalUnits,
    totalPacks,
    stockStatus,
    nearestExpiry,
    packPurchaseRate,
    packRetailRate,
    purchasePerUnit,
    retailPerUnit,
  };
}

/**
 * Allocate requested quantity across a medicine's batches using FEFO.
 * alreadyUsedByBatch: { [batchId]: qtyAlreadyInCart }
 */
export function allocateFEFO(med, requestedQty, alreadyUsedByBatch = {}) {
  const qty = Math.max(0, parseInt(requestedQty, 10) || 0);
  const batches = sortBatchesFEFO(normalizeBatches(med));

  let remaining = qty;
  const allocations = [];

  for (const batch of batches) {
    if (remaining <= 0) break;
    const used = alreadyUsedByBatch[batch.batchId] || 0;
    const avail = Math.max(0, (batch.units || 0) - used);
    if (avail <= 0) continue;

    const take = Math.min(avail, remaining);
    const expStatus = getExpiryStatus(batch.expiryDate);
    allocations.push({
      batchId: batch.batchId,
      batchNumber: batch.batchNumber || 'Standard',
      expiryDate: batch.expiryDate || '',
      quantity: take,
      purchasePerUnit: Number(batch.purchasePerUnit) || 0,
      retailPerUnit: Number(batch.retailPerUnit) || 0,
      unitsPerPack: Number(batch.unitsPerPack) || 1,
      isExpired: expStatus.status === 'expired',
      expiryStatus: expStatus.status,
    });
    remaining -= take;
  }

  return {
    allocations,
    totalAllocated: qty - remaining,
    shortfall: remaining,
  };
}

/**
 * Deduct sold items (with optional batchId) from a medicine's batches using FEFO fallback.
 * Returns Firestore update payload.
 */
export function deductBatchesFEFO(med, soldItems) {
  const batches = normalizeBatches(med).map((b) => ({ ...b }));

  for (const item of soldItems) {
    let remaining = Math.max(0, Number(item.quantity) || 0);
    if (remaining <= 0) continue;

    // 1. Deduct from specific batchId if provided
    if (item.batchId) {
      const target = batches.find((b) => b.batchId === item.batchId && b.units > 0);
      if (target) {
        const take = Math.min(target.units, remaining);
        target.units -= take;
        remaining -= take;
      }
    }

    // 2. Fallback: deduct remaining in FEFO order
    if (remaining > 0) {
      const fefoOrder = sortBatchesFEFO(batches);
      for (const sortedB of fefoOrder) {
        if (remaining <= 0) break;
        const actual = batches.find((b) => b.batchId === sortedB.batchId);
        if (!actual || actual.units <= 0) continue;
        const take = Math.min(actual.units, remaining);
        actual.units -= take;
        remaining -= take;
      }
    }
  }

  return computeMedicineSummaryFromBatches(med, batches);
}

/**
 * Restore returned/deleted sale items back into a medicine's batches.
 * Returns Firestore update payload.
 */
export function restoreBatchesStock(med, itemsToRestore) {
  const batches = normalizeBatches(med).map((b) => ({ ...b }));

  for (const item of itemsToRestore) {
    const qty = Math.max(0, Number(item.quantity) || 0);
    if (qty <= 0) continue;

    const existing = item.batchId
      ? batches.find((b) => b.batchId === item.batchId)
      : null;

    if (existing) {
      existing.units += qty;
    } else if (item.batchId || item.batchNumber || item.expiryDate) {
      const upp = Number(med.unitsPerPack) || 1;
      const pUnit = Number(item.purchaseRate) || Number(med.purchasePerUnit) || 0;
      const rUnit = Number(item.retailRate) || Number(med.retailPerUnit) || 0;
      batches.push({
        batchId: item.batchId || createBatchId(),
        batchNumber: item.batchNumber || 'Restored',
        expiryDate: normalizeExpiryDate(item.expiryDate || ''),
        mfgDate: '',
        packPurchaseRate: pUnit * upp,
        packRetailRate: rUnit * upp,
        unitsPerPack: upp,
        purchasePerUnit: pUnit,
        retailPerUnit: rUnit,
        units: qty,
        addedAt: new Date().toISOString(),
      });
    } else if (batches.length > 0) {
      batches[0].units += qty;
    } else {
      const upp = Number(med.unitsPerPack) || 1;
      const ppr = Number(med.packPurchaseRate) || 0;
      const prr = Number(med.packRetailRate) || 0;
      batches.push({
        batchId: 'legacy',
        batchNumber: 'Restored Stock',
        expiryDate: '',
        mfgDate: '',
        packPurchaseRate: ppr,
        packRetailRate: prr,
        unitsPerPack: upp,
        purchasePerUnit: ppr / upp,
        retailPerUnit: prr / upp,
        units: qty,
        addedAt: new Date().toISOString(),
      });
    }
  }

  return computeMedicineSummaryFromBatches(med, batches);
}

/**
 * Calculate total inventory purchase & retail value accurately across all batches.
 */
export function calculateInventoryBatchTotals(inventory) {
  let totalPurchase = 0;
  let totalRetail = 0;
  let expiredCount = 0;
  let expiringSoonCount = 0;

  (inventory || [])
    .filter((m) => !m.isDeleted)
    .forEach((med) => {
      const batches = normalizeBatches(med);
      if (batches.length > 0) {
        let hasExpired = false;
        let hasExpiringSoon = false;
        batches.forEach((b) => {
          totalPurchase += (b.purchasePerUnit || 0) * (b.units || 0);
          totalRetail += (b.retailPerUnit || 0) * (b.units || 0);
          if (b.units > 0 && b.expiryDate) {
            const st = getExpiryStatus(b.expiryDate).status;
            if (st === 'expired') hasExpired = true;
            else if (st === 'expiring_soon') hasExpiringSoon = true;
          }
        });
        if (hasExpired) expiredCount += 1;
        else if (hasExpiringSoon) expiringSoonCount += 1;
      } else {
        totalPurchase += (med.purchasePerUnit || 0) * (med.totalUnits || 0);
        totalRetail += (med.retailPerUnit || 0) * (med.totalUnits || 0);
      }
    });

  return { totalPurchase, totalRetail, expiredCount, expiringSoonCount };
}
