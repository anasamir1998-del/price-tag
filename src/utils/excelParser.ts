import * as XLSX from 'xlsx';
import { ProductItem, FieldMapping } from '../types';
import { downloadFile } from './fileDownloader';

/**
 * Parse an uploaded Excel or CSV file into column names and rows
 */
export async function parseExcelFile(file: File): Promise<{
  columns: string[];
  rows: ProductItem[];
  sheetNames: string[];
}> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = (e) => {
      try {
        const data = e.target?.result;
        const workbook = XLSX.read(data, { type: 'binary', cellDates: true });
        const sheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[sheetName];

        const matrix = XLSX.utils.sheet_to_json<any[]>(worksheet, { header: 1, defval: '' });
        if (matrix.length === 0) {
          resolve({ columns: [], rows: [], sheetNames: workbook.SheetNames });
          return;
        }

        // Skip leading report/title rows: pick the first row in the top 10 rows with the richest headers
        let headerRowIdx = 0;
        let bestScore = -1;
        const scanLimit = Math.min(matrix.length, 10);
        for (let r = 0; r < scanLimit; r++) {
          const row = Array.isArray(matrix[r]) ? matrix[r] : [];
          const nonEmptyCount = row.filter((cell) => String(cell ?? '').trim() !== '').length;
          if (nonEmptyCount > bestScore && nonEmptyCount >= 2) {
            bestScore = nonEmptyCount;
            headerRowIdx = r;
          }
        }

        const rawHeaders = Array.isArray(matrix[headerRowIdx]) ? matrix[headerRowIdx] : [];
        const maxCols = matrix
          .slice(headerRowIdx, Math.min(matrix.length, headerRowIdx + 20))
          .reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), rawHeaders.length);

        const seenHeaders = new Set<string>();
        const columns: string[] = [];
        for (let c = 0; c < maxCols; c++) {
          let base = String(rawHeaders[c] ?? '').trim();
          if (!base) base = `عمود_${c + 1}`;
          let uniqueCol = base;
          let dup = 2;
          while (seenHeaders.has(uniqueCol)) {
            uniqueCol = `${base}_${dup++}`;
          }
          seenHeaders.add(uniqueCol);
          columns.push(uniqueCol);
        }

        const importSeed = Date.now().toString(36);
        const dataRows = matrix.slice(headerRowIdx + 1);
        const rows: ProductItem[] = [];
        for (let rIdx = 0; rIdx < dataRows.length; rIdx++) {
          const rawRow = Array.isArray(dataRows[rIdx]) ? dataRows[rIdx] : [];
          const hasAnyValue = columns.some((_, cIdx) => String(rawRow[cIdx] ?? '').trim() !== '');
          if (!hasAnyValue) continue;

          const itemObj: Record<string, any> = {};
          for (let cIdx = 0; cIdx < columns.length; cIdx++) {
            itemObj[columns[cIdx]] = rawRow[cIdx] ?? '';
          }
          rows.push({
            ...itemObj,
            id: `item_${importSeed}_${rows.length + 1}`,
          });
        }

        resolve({
          columns,
          rows,
          sheetNames: workbook.SheetNames,
        });
      } catch (err) {
        reject(err);
      }
    };

    reader.onerror = (err) => reject(err);
    reader.readAsBinaryString(file);
  });
}

const OLD_PRICE_COLUMN_KEYWORDS = ['سابق', 'قبل', 'قديم', 'old', 'before', 'was', 'prev', 'original'];

function isOldPriceColumnName(col: string): boolean {
  const normalized = col.trim().toLowerCase();
  return OLD_PRICE_COLUMN_KEYWORDS.some((kw) => normalized.includes(kw));
}

/**
 * Automatically suggest field mappings based on column name heuristics
 */
export function autoSuggestMappings(
  templateFields: string[],
  fileColumns: string[]
): FieldMapping[] {
  const mappingsByField = new Map<string, string>();
  const usedColumns = new Set<string>();

  const aliases: Record<string, string[]> = {
    product_name: ['اسم المنتج', 'اسم الصنف', 'الصنف', 'المنتج', 'product', 'name', 'product_name', 'item_name', 'title'],
    price: ['السعر', 'سعر البيع', 'السعر الحالي', 'price', 'sale_price', 'current_price', 'amount', 'unit_price'],
    old_price: ['السعر السابق', 'السعر قبل الخصم', 'السعر القديم', 'old_price', 'original_price', 'before_price', 'was_price'],
    cost_price: ['سعر التكلفة', 'التكلفة', 'تكلفة', 'سعر الشراء', 'سعر الجملة', 'الجملة', 'cost', 'cost_price', 'purchase_price', 'wholesale'],
    barcode: ['الباركود', 'رقم الباركود', 'كود الصنف', 'barcode', 'barcode_val', 'upc', 'ean', 'sku', 'code', 'item_code'],
    unit: ['الوحدة', 'وحدة القياس', 'الوزن', 'unit', 'uom', 'weight', 'size', 'حجم'],
    print_quantity: ['عدد الملصقات', 'عدد النسخ', 'الكمية', 'العدد', 'quantity', 'qty', 'copies', 'count', 'print_qty', 'print_quantity'],
    currency: ['العملة', 'currency', 'curr'],
    discount_percentage: ['نسبة الخصم', 'الخصم', 'discount', 'discount_percent', 'promo'],
    category: ['القسم', 'الفئة', 'المجموعة', 'category', 'group', 'dept'],
    origin: ['بلد المنشأ', 'المنشأ', 'الصنع', 'origin', 'made_in', 'country'],
    description: ['الوصف', 'تفاصيل', 'المواصفات', 'description', 'desc', 'details'],
    promo_period: ['فترة العرض', 'مدة العرض', 'تاريخ العرض', 'promo_period', 'offer_period', 'valid_until'],
  };

  const isColumnAllowedForField = (tField: string, col: string): boolean => {
    if (tField === 'price') return !isOldPriceColumnName(col);
    if (tField === 'old_price') return isOldPriceColumnName(col);
    return true;
  };

  // Pass 1: Exact Match
  templateFields.forEach((tField) => {
    const possibleMatches = aliases[tField] || [tField];

    for (const col of fileColumns) {
      if (usedColumns.has(col) || !isColumnAllowedForField(tField, col)) continue;
      const normalizedCol = col.trim().toLowerCase();
      if (possibleMatches.some((alias) => normalizedCol === alias.toLowerCase())) {
        mappingsByField.set(tField, col);
        usedColumns.add(col);
        break;
      }
    }
  });

  // Pass 2: Contained Alias Match (column contains alias)
  templateFields.forEach((tField) => {
    if (mappingsByField.has(tField)) return;
    const possibleMatches = aliases[tField] || [tField];

    for (const col of fileColumns) {
      if (usedColumns.has(col) || !isColumnAllowedForField(tField, col)) continue;
      const normalizedCol = col.trim().toLowerCase();
      if (possibleMatches.some((alias) => normalizedCol.includes(alias.toLowerCase()))) {
        mappingsByField.set(tField, col);
        usedColumns.add(col);
        break;
      }
    }
  });

  const mappings: FieldMapping[] = [];
  templateFields.forEach((tField) => {
    const matchedColumn = mappingsByField.get(tField);
    if (matchedColumn) {
      mappings.push({
        templateField: tField,
        fileColumn: matchedColumn,
      });
    }
  });

  return mappings;
}

/**
 * Generate and download a sample Excel file with rich Arabic/English data
 */
export function downloadSampleExcel(): void {
  const sampleData = [
    {
      'اسم المنتج': 'زيت زيتون بكر ممتاز 1 لتر',
      'السعر': '34.50',
      'السعر السابق': '45.00',
      'الباركود': '6281001234567',
      'الوحدة': 'حبة',
      'عدد الملصقات': 2,
      'بلد المنشأ': 'إسبانيا',
      'نسبة الخصم': '23%',
      'القسم': 'الزيوت والمواد الغذائية',
    },
    {
      'اسم المنتج': 'حليب طويل الأجل كامل الدسم 1 لتر',
      'السعر': '5.75',
      'السعر السابق': '7.00',
      'الباركود': '6281007654321',
      'الوحدة': 'حبة',
      'عدد الملصقات': 4,
      'بلد المنشأ': 'السعودية',
      'نسبة الخصم': '18%',
      'القسم': 'الألبان',
    },
    {
      'اسم المنتج': 'أرز بسمتي هندي درجة أولى 5 كجم',
      'السعر': '42.00',
      'السعر السابق': '55.00',
      'الباركود': '6281009876543',
      'الوحدة': 'كيس',
      'عدد الملصقات': 3,
      'بلد المنشأ': 'الهند',
      'نسبة الخصم': '24%',
      'القسم': 'الحبوب والأرز',
    },
    {
      'اسم المنتج': 'شاي أسود فاخر 100 كيس',
      'السعر': '16.95',
      'السعر السابق': '21.00',
      'الباركود': '6281005432109',
      'الوحدة': 'علبة',
      'عدد الملصقات': 1,
      'بلد المنشأ': 'سريلانكا',
      'نسبة الخصم': '19%',
      'القسم': 'المشروبات الساخنة',
    },
    {
      'اسم المنتج': 'مسحوق غسيل أوتوماتيك 3 كجم',
      'السعر': '29.90',
      'السعر السابق': '39.90',
      'الباركود': '6281003456789',
      'الوحدة': 'كيس',
      'عدد الملصقات': 2,
      'بلد المنشأ': 'مصر',
      'نسبة الخصم': '25%',
      'القسم': 'المنظفات والعناية المنزلية',
    },
    {
      'اسم المنتج': 'عصير برتقال طبيعي 1.5 لتر',
      'السعر': '9.50',
      'السعر السابق': '',
      'الباركود': '6281008765432',
      'الوحدة': 'قارورة',
      'عدد الملصقات': 2,
      'بلد المنشأ': 'السعودية',
      'نسبة الخصم': '',
      'القسم': 'العصائر والمشروبات',
    },
  ];

  const worksheet = XLSX.utils.json_to_sheet(sampleData);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'قائمة المنتجات');

  // Adjust column widths
  worksheet['!cols'] = [
    { wch: 35 }, // اسم المنتج
    { wch: 12 }, // السعر
    { wch: 14 }, // السعر السابق
    { wch: 18 }, // الباركود
    { wch: 10 }, // الوحدة
    { wch: 14 }, // عدد الملصقات
    { wch: 14 }, // بلد المنشأ
    { wch: 12 }, // نسبة الخصم
    { wch: 25 }, // القسم
  ];

  const excelBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([excelBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  downloadFile(blob, 'sample_products_pricetags.xlsx');
}

/**
 * Export the current catalog (or selected/filtered subset) back to an Excel (.xlsx) file
 */
export function exportProductsToExcel(
  products: ProductItem[],
  mappings?: FieldMapping[],
  fileNamePrefix = 'PriceTags_Products'
): void {
  const colOf = (field: string) => mappings?.find((m) => m.templateField === field)?.fileColumn;
  const pick = (p: ProductItem, field: string, aliases: string[]): string => {
    const direct = p[field];
    if (direct !== undefined && direct !== null && String(direct).trim() !== '') {
      return String(direct).trim();
    }
    const mappedCol = colOf(field);
    if (mappedCol && p[mappedCol] !== undefined && p[mappedCol] !== null && String(p[mappedCol]).trim() !== '') {
      return String(p[mappedCol]).trim();
    }
    for (const a of aliases) {
      if (p[a] !== undefined && p[a] !== null && String(p[a]).trim() !== '') {
        return String(p[a]).trim();
      }
    }
    return '';
  };

  const rows = products.map((p) => ({
    'اسم المنتج': pick(p, 'product_name', ['اسم المنتج', 'اسم الصنف']),
    'السعر': pick(p, 'price', ['السعر', 'سعر البيع']),
    'السعر السابق': pick(p, 'old_price', ['السعر السابق', 'السعر قبل الخصم']),
    'سعر التكلفة': pick(p, 'cost_price', ['سعر التكلفة', 'التكلفة', 'سعر الشراء', 'سعر الجملة']),
    'الباركود': pick(p, 'barcode', ['الباركود', 'كود الصنف']),
    'الوحدة': pick(p, 'unit', ['الوحدة', 'الوزن']),
    'عدد الملصقات': Number(p.print_quantity || p.quantity) || 1,
    'نسبة الخصم': pick(p, 'discount_percentage', ['نسبة الخصم', 'الخصم']),
    'القسم': pick(p, 'category', ['القسم', 'الفئة']),
    'بلد المنشأ': pick(p, 'origin', ['بلد المنشأ', 'المنشأ']),
    'فترة العرض': pick(p, 'promo_period', ['فترة العرض', 'مدة العرض']),
  }));

  const worksheet = XLSX.utils.json_to_sheet(rows);
  worksheet['!cols'] = [
    { wch: 36 },
    { wch: 12 },
    { wch: 14 },
    { wch: 18 },
    { wch: 12 },
    { wch: 14 },
    { wch: 12 },
    { wch: 22 },
    { wch: 14 },
    { wch: 24 },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'الأصناف');
  const excelBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([excelBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const dateStamp = new Date().toISOString().slice(0, 10);
  downloadFile(blob, `${fileNamePrefix}_${dateStamp}.xlsx`);
}
