import { Component, OnInit, ChangeDetectorRef, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BehaviorSubject } from 'rxjs';
import { SupabaseService } from '../../core/services/supabase.service';
import { AIService } from '../../components/ai-assistant/ai-assistant';
import { ThermalPrintService } from '../../core/services/thermal-print.service';
import { Produit, Categorie } from '../../core/models/models';
import { resolveCategoryImage } from '../../core/models/category-icons';
import Swal from 'sweetalert2';
import * as JsBarcodeModule from 'jsbarcode';
import * as QRCodeModule from 'qrcode';
import { BarcodeScannerComponent } from '../../components/barcode-scanner/barcode-scanner.component';
const JsBarcode = (JsBarcodeModule as any).default || JsBarcodeModule;
const QRCode = (QRCodeModule as any).default || QRCodeModule;

@Component({
  selector: 'app-produits',
  standalone: true,
  imports: [CommonModule, FormsModule, BarcodeScannerComponent],
  templateUrl: './produits.component.html',
  styleUrl: './produits.component.css'
})
export class ProduitsComponent implements OnInit {
  produits: Produit[] = [];
  filteredProduits$ = new BehaviorSubject<Produit[]>([]);
  categories$ = new BehaviorSubject<Categorie[]>([]);
  loading$ = new BehaviorSubject<boolean>(true);
  showModal = false;
  showCameraScanner = false;
  editMode = false;
  searchTerm = '';
  filterCategorie = '';
  stockFilter: 'all' | 'low' | 'out' = 'all';
  sortBy: 'name' | 'price_asc' | 'price_desc' | 'qty_asc' | 'qty_desc' | 'newest' = 'name';
  priceMissingFilter: 'all' | 'missing' = 'all';
  toastMessage$ = new BehaviorSubject<{ message: string; type: string } | null>(null);
  currentPage = 1;
  pageSize = 10;
  totalPages = 1;
  paginatedProduits$ = new BehaviorSubject<Produit[]>([]);

  form = {
    id: '', nom: '', categorie_id: '', prix_achat: 0,
    prix_vente: 0, quantite: 0, code_barre: '', description: ''
  };

  private categories: Categorie[] = [];

  // Scanned Invoice Logic
  showScanModal = false;
  isScanning = false;
  scannedProducts: any[] = [];

  // Fast Inventory Sync
  isQuickInventoryMode = false;
  readonly resolveImg = resolveCategoryImage;

  stockCapital = {
    totalCost: 0,
    totalSale: 0,
    expectedProfit: 0,
    totalUnits: 0,
    missingBuyPriceCount: 0,
    filteredCost: 0,
    filteredUnits: 0,
    isFiltered: false
  };

  toggleQuickInventory() {
    this.isQuickInventoryMode = !this.isQuickInventoryMode;
    if (this.isQuickInventoryMode) {
      this.showToast('تم تفعيل الـ جرد السريع ⚡', 'info');
    }
  }

  async updateStockDirectly(p: Produit, newQtyString: string) {
    const newQty = parseInt(newQtyString, 10);
    if (isNaN(newQty) || newQty < 0) return;
    if (newQty === p.quantite) return;
    
    try {
      // Just update it silently and fast, no logs required by user request for stock sync
      await this.supabase.updateProduit(p.id, { quantite: newQty });
      p.quantite = newQty;
      this.recomputeStockCapital();
    } catch (e) {
      this.showToast('وقع مشكل في تعديل المخزون', 'error');
    }
  }

  constructor(private supabase: SupabaseService, private aiService: AIService, private cdr: ChangeDetectorRef, public thermalPrint: ThermalPrintService) {}

  ngOnInit() { this.loadData(); }

  async loadData() {
    try {
      this.loading$.next(true);
      const [produits, categories] = await Promise.all([
        this.supabase.getProduits(),
        this.supabase.getCategories()
      ]);
      this.produits = produits;
      this.categories = categories;
      this.categories$.next(categories);
      this.applyFilter();
    } catch (error) {
      this.showToast('خطأ فالتحميل', 'error');
    } finally {
      this.loading$.next(false);
    }
  }

  applyFilter() {
    let result = [...this.produits];
    if (this.searchTerm) {
      const term = this.searchTerm.toLowerCase();
      result = result.filter(p =>
        p.nom.toLowerCase().includes(term) ||
        (p.code_barre && p.code_barre.includes(term))
      );
    }
    if (this.filterCategorie) {
      result = result.filter(p => p.categorie_id === this.filterCategorie);
    }
    // Stock filter
    if (this.stockFilter === 'out') {
      result = result.filter(p => p.quantite === 0);
    } else if (this.stockFilter === 'low') {
      result = result.filter(p => p.quantite > 0 && p.quantite <= 3);
    }

    // Price missing filter
    if (this.priceMissingFilter === 'missing') {
      result = result.filter(p => !p.prix_vente || p.prix_vente === 0 || !p.prix_achat || p.prix_achat === 0);
    }

    // Sorting
    result = this.sortProduits(result);

    this.filteredProduits$.next(result);
    this.recomputeStockCapital(result);
    this.currentPage = 1;
    this.paginate(result);
  }

  private recomputeStockCapital(filteredList?: Produit[]) {
    const filtered = filteredList || this.filteredProduits$.value || [];
    let totalCost = 0;
    let totalSale = 0;
    let totalUnits = 0;
    let missingBuyPriceCount = 0;

    for (const p of this.produits) {
      const qty = Math.max(0, Number(p.quantite || 0));
      if (qty <= 0) continue;
      const buy = Number(p.prix_achat || 0);
      const sell = Number(p.prix_vente || 0);
      totalUnits += qty;
      if (buy > 0) totalCost += qty * buy;
      else missingBuyPriceCount++;
      if (sell > 0) totalSale += qty * sell;
    }

    let filteredCost = 0;
    let filteredUnits = 0;
    for (const p of filtered) {
      const qty = Math.max(0, Number(p.quantite || 0));
      if (qty <= 0) continue;
      filteredUnits += qty;
      const buy = Number(p.prix_achat || 0);
      if (buy > 0) filteredCost += qty * buy;
    }

    this.stockCapital = {
      totalCost,
      totalSale,
      expectedProfit: Math.max(0, totalSale - totalCost),
      totalUnits,
      missingBuyPriceCount,
      filteredCost,
      filteredUnits,
      isFiltered: filtered.length !== this.produits.length
    };
  }

  filterMissingBuyPrices() {
    this.stockFilter = 'all';
    this.priceMissingFilter = 'missing';
    this.applyFilter();
  }

  setStockFilter(f: 'all' | 'low' | 'out') {
    this.stockFilter = f;
    this.applyFilter();
  }

  setSortBy(s: any) {
    this.sortBy = s;
    this.applyFilter();
  }

  togglePriceMissingFilter() {
    this.priceMissingFilter = this.priceMissingFilter === 'all' ? 'missing' : 'all';
    this.applyFilter();
  }

  private sortProduits(list: Produit[]): Produit[] {
    switch (this.sortBy) {
      case 'name':
        return list.sort((a, b) => a.nom.localeCompare(b.nom));
      case 'price_asc':
        return list.sort((a, b) => (a.prix_vente || 0) - (b.prix_vente || 0));
      case 'price_desc':
        return list.sort((a, b) => (b.prix_vente || 0) - (a.prix_vente || 0));
      case 'qty_asc':
        return list.sort((a, b) => a.quantite - b.quantite);
      case 'qty_desc':
        return list.sort((a, b) => b.quantite - a.quantite);
      case 'newest':
        // Assuming recently added products have higher IDs or we have a created_at field.
        // If created_at exists, use it. Otherwise, fallback to id string comparison (limited)
        return list.sort((a, b) => (b.id > a.id ? 1 : -1));
      default:
        return list;
    }
  }

  paginate(items?: Produit[]) {
    const all = items || this.filteredProduits$.value;
    this.totalPages = Math.max(1, Math.ceil(all.length / this.pageSize));
    const start = (this.currentPage - 1) * this.pageSize;
    this.paginatedProduits$.next(all.slice(start, start + this.pageSize));
  }

  goToPage(p: number) {
    this.currentPage = p;
    this.paginate();
  }

  getPages(): number[] {
    return Array.from({ length: this.totalPages }, (_, i) => i + 1);
  }

  openAdd() {
    this.editMode = false;
    this.form = { id: '', nom: '', categorie_id: this.categories[0]?.id || '', prix_achat: 0, prix_vente: 0, quantite: 0, code_barre: '', description: '' };
    this.showModal = true;
  }

  appendCap(cap: string) {
    if (!this.form.nom) this.form.nom = '';
    this.form.nom += cap;
    // Keep focus back on input
    setTimeout(() => {
      if (this.nomInput && this.nomInput.nativeElement) {
        this.nomInput.nativeElement.focus();
      }
    }, 10);
  }

  generateRandomBarcode() {
    const min = 1000000000000;
    const max = 9999999999999;
    const randomEAN13 = Math.floor(Math.random() * (max - min + 1)) + min;
    this.form.code_barre = randomEAN13.toString();
  }

  openCameraScanner() {
    this.showCameraScanner = true;
  }

  closeCameraScanner() {
    this.showCameraScanner = false;
  }

  onBarcodeScanned(code: string) {
    this.form.code_barre = code;
    this.showCameraScanner = false;
    this.showToast('تم مسح الباركود بنجاح: ' + code, 'success');
    this.cdr.detectChanges();
  }

  /** Connect USB thermal printer (one-time setup) */
  async connectPrinter() {
    try {
      await this.thermalPrint.connect();
      this.showToast(`✅ الطابعة متوصلة: ${this.thermalPrint.printerName}`, 'success');
    } catch (err: any) {
      this.showToast(err.message || 'فشل الاتصال بالطابعة', 'error');
    }
  }

  async printBarcode(p: Produit) {
    if (!p.code_barre) {
      this.showToast('هاد المنتج ماعندوش باركود، دير ليه تعديل وزيد الرقم', 'error');
      return;
    }

    // Build printer status text for dialog
    const usbStatus = this.thermalPrint.isSupported
      ? (this.thermalPrint.isConnected
        ? `<div style="background:#d1fae5;padding:8px 12px;border-radius:8px;margin-bottom:12px;font-size:13px;">🟢 طابعة USB متوصلة: <b>${this.thermalPrint.printerName}</b> (طباعة مباشرة)</div>`
        : `<div style="background:#fef3c7;padding:8px 12px;border-radius:8px;margin-bottom:12px;font-size:13px;">🟡 طابعة USB غير متوصلة — <a href="#" id="swal-connect-usb" style="color:#7c3aed;font-weight:bold;">وصّلها دابا</a> أو طبع عادي</div>`)
      : '';

    const { value: printOptions } = await Swal.fire({
      title: 'طباعة لصقة السلعة (Étiquette) 🏷️',
      html: `
        <div style="text-align: right; font-family: inherit; font-size: 14px;">
          ${usbStatus}
          <p style="margin-bottom: 12px;"><strong>المنتج:</strong> ${p.nom}</p>
          <div style="margin-bottom: 14px;">
            <label style="display: block; font-weight: bold; margin-bottom: 6px;">شكل الكود في اللصقة:</label>
            <div style="display: flex; gap: 12px;">
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer;">
                <input type="radio" name="codeType" value="barcode" checked id="swal-type-barcode">
                كودبار عادي (Barcode 1D)
              </label>
              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer;">
                <input type="radio" name="codeType" value="qrcode" id="swal-type-qrcode">
                QR Code (2D)
              </label>
            </div>
          </div>
          <div>
            <label style="display: block; font-weight: bold; margin-bottom: 6px;">عدد اللصقات:</label>
            <input type="number" id="swal-qty" class="swal2-input" value="1" min="1" max="100" style="width: 100px; margin: 0; padding: 6px 10px;">
          </div>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: this.thermalPrint.isConnected ? '🖨️ طباعة مباشرة (USB)' : '🖨️ طباعة',
      cancelButtonText: 'إلغاء',
      confirmButtonColor: '#7c3aed',
      didOpen: () => {
        // Allow connecting USB printer from within the dialog
        const connectLink = document.getElementById('swal-connect-usb');
        if (connectLink) {
          connectLink.addEventListener('click', async (e) => {
            e.preventDefault();
            try {
              await this.thermalPrint.connect();
              connectLink.closest('div')!.innerHTML = `<div style="background:#d1fae5;padding:8px 12px;border-radius:8px;font-size:13px;">🟢 طابعة USB متوصلة: <b>${this.thermalPrint.printerName}</b></div>`;
              const confirmBtn = Swal.getConfirmButton();
              if (confirmBtn) confirmBtn.textContent = '🖨️ طباعة مباشرة (USB)';
            } catch (err: any) {
              this.showToast(err.message || 'فشل الاتصال', 'error');
            }
          });
        }
      },
      preConfirm: () => {
        const isQr = (document.getElementById('swal-type-qrcode') as HTMLInputElement)?.checked;
        const qty = parseInt((document.getElementById('swal-qty') as HTMLInputElement)?.value || '1', 10);
        return {
          type: isQr ? 'qrcode' : 'barcode',
          copies: isNaN(qty) || qty <= 0 ? 1 : qty
        };
      }
    });

    if (!printOptions) return;
    const { type, copies } = printOptions;

    let dataUrl = '';
    if (type === 'qrcode') {
      try {
        dataUrl = await QRCode.toDataURL(p.code_barre, {
          width: 200,
          margin: 0,
          color: { dark: '#000000', light: '#ffffff' }
        });
      } catch (err) {
        this.showToast('وقع مشكل في توليد QR Code', 'error');
        return;
      }
    } else {
      const canvas = document.createElement('canvas');
      try {
        const cleanCode = p.code_barre.trim();
        JsBarcode(canvas, cleanCode, {
          format: "CODE128",
          width: 2,
          height: 52,
          displayValue: true,
          font: "monospace",
          fontSize: 16,
          fontOptions: "bold",
          textMargin: 4,
          margin: 4,
          background: "#ffffff",
          lineColor: "#000000"
        });
        dataUrl = canvas.toDataURL('image/png');
      } catch (err) {
        this.showToast('الكود بار لي دخلتي ما خدامش، خصو يكون عادي (أرقام وحروف بدون مسافات)', 'error');
        return;
      }
    }

    // ─── USB Direct Print (like OpenLabel+) ───
    if (this.thermalPrint.isConnected) {
      try {
        this.showToast('⏳ كايطبع...', 'info');
        await this.thermalPrint.printLabel(dataUrl, copies);
        this.showToast(`✅ تطبعو ${copies} لصقة بنجاح!`, 'success');
        return;
      } catch (err: any) {
        this.showToast('⚠️ فشلت الطباعة USB، كانجرب الطريقة العادية...', 'error');
        // Fall through to browser print as fallback
      }
    }

    // ─── Fallback: Browser Print Dialog ───
    const imgClass = type === 'qrcode' ? 'qr-img' : 'barcode-img';
    let html = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>طباعة لصقات</title>
        <style>
          * { margin: 0; padding: 0; box-sizing: border-box; }
          body { margin: 0; padding: 0; }
          @page { margin: 0; padding: 0; size: 35mm 20mm; }
          @media print { body { margin: 0; padding: 0; } }
          .label {
            width: 35mm; height: 20mm;
            display: flex; align-items: center; justify-content: center;
            overflow: hidden;
            page-break-after: always;
            padding: 1mm;
          }
          .barcode-img { width: 33mm; height: 18mm; object-fit: contain; }
          .qr-img { width: 18mm; height: 18mm; object-fit: contain; }
        </style>
      </head>
      <body>
    `;

    for (let i = 0; i < copies; i++) {
        html += `
        <div class="label">
          <img class="${imgClass}" src="${dataUrl}" />
        </div>`;
    }
    
    html += `</body></html>`;

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '-1000px';
    iframe.style.bottom = '-1000px';
    iframe.style.width = '35mm';
    iframe.style.height = '20mm';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(html);
      doc.close();
      
      iframe.onload = () => {
        setTimeout(() => {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
          setTimeout(() => { document.body.removeChild(iframe); }, 1000);
        }, 300);
      };
    }
  }

  openEdit(p: Produit) {
    this.editMode = true;
    this.form = {
      id: p.id, nom: p.nom, categorie_id: p.categorie_id,
      prix_achat: p.prix_achat, prix_vente: p.prix_vente,
      quantite: p.quantite, code_barre: p.code_barre || '', description: p.description || ''
    };
    this.showModal = true;
  }

  @ViewChild('nomInput') nomInput!: ElementRef;

  closeModal() { this.showModal = false; }

  async save(keepOpen: boolean = false) {
    if (!this.form.nom || !this.form.categorie_id) {
      this.showToast('خصك تدخل الإسم والفئة', 'error');
      return;
    }
    try {
      const data: any = {
        nom: this.form.nom, categorie_id: this.form.categorie_id,
        prix_achat: this.form.prix_achat, prix_vente: this.form.prix_vente,
        quantite: this.form.quantite,
        code_barre: this.form.code_barre || null,
        description: this.form.description || null
      };
      if (this.editMode) {
        await this.supabase.updateProduit(this.form.id, data);
        this.showToast('تعدل المنتج بنجاح ✅', 'success');
      } else {
        await this.supabase.addProduit(data);
        this.showToast('تزاد المنتج بنجاح ✅', 'success');
      }
      
      await this.loadData();

      if (keepOpen && !this.editMode) {
        // Keep the modal open, preserve the category but clear the rest
        const savedCatId = this.form.categorie_id;
        this.form = { id: '', nom: '', categorie_id: savedCatId, prix_achat: 0, prix_vente: 0, quantite: 0, code_barre: '', description: '' };
        
        // Refocus the input for blazing fast entry
        setTimeout(() => {
          if (this.nomInput && this.nomInput.nativeElement) {
            this.nomInput.nativeElement.focus();
          }
        }, 50);
      } else {
        this.closeModal();
      }
    } catch (error) {
      this.showToast('وقع مشكل، عاود حاول', 'error');
    }
  }

  async delete(p: Produit) {
    const result = await Swal.fire({
      title: 'واش بصح؟',
      text: `بغيتي تمسح "${p.nom}"?`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#ef4444',
      cancelButtonColor: '#6b7280',
      confirmButtonText: '🗑️ أيه، مسح',
      cancelButtonText: 'لا، خليه'
    });
    if (!result.isConfirmed) return;
    try {
      await this.supabase.deleteProduit(p.id);
      this.showToast('تمسح المنتج ✅', 'success');
      await this.loadData();
    } catch (error) {
      this.showToast('ما قدرش يتمسح، يقدر يكون مستعمل فالمبيعات', 'error');
    }
  }

  getCategoryName(id: string): string {
    return this.categories.find(c => c.id === id)?.nom || '';
  }

  formatMAD(amount: number): string {
    return Number(amount).toLocaleString('ar-MA') + ' د.م';
  }

  showToast(message: string, type: string) {
    this.toastMessage$.next({ message, type });
    setTimeout(() => this.toastMessage$.next(null), 3000);
  }

  getStockBadge(q: number): string {
    if (q === 0) return 'danger';
    if (q <= 5) return 'warning';
    return 'success';
  }

  getStockLabel(q: number): string {
    if (q === 0) return 'سالي';
    if (q <= 5) return 'قليل';
    return 'متوفر';
  }

  // Product detail
  selectedProduct: Produit | null = null;
  showDetailModal = false;

  viewProduct(p: Produit) {
    this.selectedProduct = p;
    this.showDetailModal = true;
  }

  closeDetailModal() {
    this.showDetailModal = false;
    this.selectedProduct = null;
  }

  getProfit(p: Produit): number {
    return p.prix_vente - p.prix_achat;
  }

  getCategoryIcon(id: string): string {
    const cat = this.categories.find(c => c.id === id);
    return (cat as any)?.icone || '📦';
  }

  // Quick Stock Adjustment
  showStockModal = false;
  stockProduct: Produit | null = null;
  stockNewQty = 0;

  openStockModal(p: Produit) {
    this.stockProduct = p;
    this.stockNewQty = p.quantite;
    this.showStockModal = true;
  }

  closeStockModal() {
    this.showStockModal = false;
    this.stockProduct = null;
  }

  adjustStock(delta: number) {
    this.stockNewQty = Math.max(0, this.stockNewQty + delta);
  }

  async saveStock() {
    if (!this.stockProduct) return;
    try {
      await this.supabase.updateProduit(this.stockProduct.id, { quantite: this.stockNewQty });
      this.showToast('تبدل المخزن ✅', 'success');
      this.closeStockModal();
      await this.loadData();
    } catch (error) {
      this.showToast('وقع مشكل', 'error');
    }
  }

  // ========== AI Invoice Scanner ==========
  async onFileSelected(event: any) {
    const file = event.target.files[0];
    if (!file) return;

    // reset input so the exact same file can be selected again if needed
    event.target.value = '';

    this.isScanning = true;
    this.scannedProducts = [];
    this.showScanModal = true;

    try {
      const base64Data = await this.compressImage(file);
      const mimeType = 'image/jpeg'; // After compression it's jpeg

      // Send to Gemini with categories list so AI can auto-detect
      const categoryNames = this.categories.map(c => c.nom);
      const extractedProducts = await this.aiService.parseInvoiceImage(base64Data, mimeType, categoryNames);
      
      this.scannedProducts = extractedProducts.map(p => {
        // Try to match AI's categorie_nom to a real category
        const matchedCat = this.categories.find(c =>
          c.nom.toLowerCase().includes((p.categorie_nom || '').toLowerCase()) ||
          (p.categorie_nom || '').toLowerCase().includes(c.nom.toLowerCase())
        );

        // Check if product already exists in current stock (by name similarity)
        const existingProduct = this.produits.find(ep =>
          ep.nom.toLowerCase().trim() === (p.nom || '').toLowerCase().trim()
        );

        return {
          ...p,
          selected: true,
          categorie_id: matchedCat?.id || '',
          categorie_nom: matchedCat?.nom || p.categorie_nom || '',
          existingProductId: existingProduct?.id || null,
          existingStock: existingProduct?.quantite || 0,
          existingPrixAchat: existingProduct?.prix_achat || 0,
          existingPrixVente: existingProduct?.prix_vente || 0,
          isExisting: !!existingProduct
        };
      });
      this.cdr.detectChanges();

    } catch (apiError: any) {
      console.error(apiError);
      const errorMsg = apiError.message || 'فشل قراءة الفاتورة! جرب صورة أوضح';
      this.showToast(errorMsg, 'error');
      this.closeScanModal();
    } finally {
      this.isScanning = false;
      this.cdr.detectChanges();
    }
  }

  // Compress large images to speed up AI parsing
  private compressImage(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e: any) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const MAX_WIDTH = 1200;
          const MAX_HEIGHT = 1200;
          let width = img.width;
          let height = img.height;

          if (width > height) {
            if (width > MAX_WIDTH) {
              height *= MAX_WIDTH / width;
              width = MAX_WIDTH;
            }
          } else {
            if (height > MAX_HEIGHT) {
              width *= MAX_HEIGHT / height;
              height = MAX_HEIGHT;
            }
          }

          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);
            // Compress generic JPEG (90% quality)
            const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
            // return only base64 string
            resolve(dataUrl.split(',')[1]);
          } else {
            reject(new Error('Canvas ctx null'));
          }
        };
        img.onerror = () => reject(new Error('Image creation failed'));
        img.src = e.target.result;
      };
      reader.onerror = () => reject(new Error('File reading failed'));
      reader.readAsDataURL(file);
    });
  }

  closeScanModal() {
    this.showScanModal = false;
    this.scannedProducts = [];
    this.isScanning = false;
  }

  // Apply a quick margin % to a single product
  applyMarginToProduct(product: any, percent: number) {
    if (product.prix_achat > 0) {
      product.prix_vente = Math.round(product.prix_achat * (1 + percent / 100));
    }
  }

  async saveScannedProducts() {
    const toSave = this.scannedProducts.filter(p => p.selected);
    if (toSave.length === 0) {
      this.showToast('عزل بعدا المنتجات لي بغيتي تحفظ', 'error');
      return;
    }

    try {
      this.isScanning = true;
      let addedCount = 0;
      let updatedCount = 0;

      const promises = toSave.map(async (p) => {
        if (p.isExisting && p.existingProductId) {
          // Product exists: add quantity + update prices if user changed them
          const newQty = (p.existingStock || 0) + (p.quantite || 0);
          const updateData: any = { quantite: newQty };
          
          // Update prix_achat if provided
          if (p.prix_achat > 0) updateData.prix_achat = p.prix_achat;
          // Update prix_vente if user set one
          if (p.prix_vente > 0) updateData.prix_vente = p.prix_vente;
          
          await this.supabase.updateProduit(p.existingProductId, updateData);
          updatedCount++;
        } else {
          // New product: insert it
          await this.supabase.addProduit({
            nom: p.nom,
            categorie_id: p.categorie_id || this.categories[0]?.id || null,
            quantite: p.quantite || 0,
            prix_achat: p.prix_achat || 0,
            prix_vente: p.prix_vente || 0,
            code_barre: p.code_barre || null,
            description: 'مضاف عبر الفاتورة الآلية'
          });
          addedCount++;
        }
      });

      await Promise.all(promises);

      let msg = '';
      if (addedCount > 0) msg += `تزادو ${addedCount} منتجات جدد ➕`;
      if (updatedCount > 0) msg += ` | تزاد الستوك ل ${updatedCount} منتجات موجودين 📦`;
      this.showToast(msg || 'تم بنجاح ✅', 'success');
      this.closeScanModal();
      await this.loadData();
    } catch (err) {
      console.error(err);
      this.showToast('مشكل أثناء حفظ المنتجات', 'error');
    } finally {
      this.isScanning = false;
    }
  }

}
