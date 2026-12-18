import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BehaviorSubject } from 'rxjs';
import { SupabaseService } from '../../core/services/supabase.service';
import { AuthService } from '../../core/services/auth.service';
import Swal from 'sweetalert2';
import { Client, Credit } from '../../core/models/models';
import { PhoneUtils } from '../../core/utils/phone.utils';
import { DateUtils } from '../../core/utils/date.utils';

export type ClientFilterMode = 'all' | 'with_debt' | 'clear' | 'no_phone';
export type ClientSortMode = 'highest_debt' | 'newest' | 'name' | 'most_credits';

export interface ClientView {
  client: Client;
  effectivePhone: string;
  totalCredits: number;
  totalNonPaye: number;
  creditsCount: number;
  unpaidCount: number;
  lastCreditDate: string;
  matchingCredits: Credit[];
}

@Component({
  selector: 'app-clients',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './clients.component.html',
  styleUrl: './clients.component.css'
})
export class ClientsComponent implements OnInit {
  private allClients: Client[] = [];
  private allCredits: Credit[] = [];
  private allClientViews: ClientView[] = [];

  clients$ = new BehaviorSubject<Client[]>([]);
  filteredClients$ = new BehaviorSubject<ClientView[]>([]);
  paginatedClients$ = new BehaviorSubject<ClientView[]>([]);
  loading$ = new BehaviorSubject<boolean>(true);
  toastMessage$ = new BehaviorSubject<{ message: string; type: string } | null>(null);

  summary$ = new BehaviorSubject<{
    totalClients: number;
    withDebtCount: number;
    noPhoneCount: number;
    totalGlobalDebt: number;
  }>({ totalClients: 0, withDebtCount: 0, noPhoneCount: 0, totalGlobalDebt: 0 });

  searchQuery = '';
  filterMode: ClientFilterMode = 'all';
  sortBy: ClientSortMode = 'highest_debt';

  currentPage = 1;
  pageSize = 12;
  totalPages = 1;

  showModal = false;
  showCreditsModal = false;
  showPhoneModal = false;
  showPayModal = false;
  editMode = false;

  form = { id: '', nom: '', telephone: '', adresse: '' };
  phoneForm = { client: null as ClientView | null, telephone: '' };
  payForm = { credit: null as Credit | null, montant_a_payer: 0, reste: 0, date: '' };

  selectedClientView: ClientView | null = null;
  clientCredits: Credit[] = [];
  loadingCredits$ = new BehaviorSubject<boolean>(false);

  private currentUserId: string | null = null;
  userRole = 'employee';

  constructor(private supabase: SupabaseService, private auth: AuthService) {}

  ngOnInit() {
    this.auth.user$.subscribe(user => {
      this.currentUserId = user ? user.id : null;
    });
    this.auth.userRole$.subscribe(role => {
      this.userRole = role;
      this.loadData();
    });
  }

  async loadData() {
    try {
      this.loading$.next(true);
      const [clients, credits] = await Promise.all([
        this.supabase.getClients(),
        this.supabase.getCredits()
      ]);
      this.allClients = clients;
      this.allCredits = credits;
      this.clients$.next(clients);
      this.buildClientViews();
      this.applyFilter();
    } catch (error) {
      this.showToast('خطأ فالتحميل', 'error');
    } finally {
      this.loading$.next(false);
    }
  }

  private buildClientViews() {
    this.allClientViews = this.allClients.map(client => {
      const normalizedName = (client.nom || '').trim().toLowerCase();
      const matchingCredits = this.allCredits.filter(cr =>
        cr.client_id === client.id ||
        (!cr.client_id && (cr.nom_client || '').trim().toLowerCase() === normalizedName)
      );

      let effectivePhone = PhoneUtils.cleanDisplay(client.telephone);
      if (!effectivePhone) {
        const creditWithPhone = matchingCredits.find(cr => PhoneUtils.cleanDisplay(cr.telephone_client));
        if (creditWithPhone) {
          effectivePhone = PhoneUtils.cleanDisplay(creditWithPhone.telephone_client);
        }
      }

      const unpaidCredits = matchingCredits.filter(cr => !cr.est_paye);
      const totalCredits = matchingCredits.reduce((s, cr) => s + Number(cr.montant || 0), 0);
      const totalNonPaye = unpaidCredits.reduce((s, cr) => s + this.getReste(cr), 0);
      const lastCreditDate = matchingCredits.reduce((latest, cr) => {
        const d = (cr.date || '').split(' ')[0];
        return d > latest ? d : latest;
      }, '');

      return {
        client,
        effectivePhone,
        totalCredits,
        totalNonPaye,
        creditsCount: matchingCredits.length,
        unpaidCount: unpaidCredits.length,
        lastCreditDate,
        matchingCredits
      };
    });

    const withDebtCount = this.allClientViews.filter(v => v.totalNonPaye > 0).length;
    const noPhoneCount = this.allClientViews.filter(v => !v.effectivePhone).length;
    const totalGlobalDebt = this.allCredits
      .filter(c => !c.est_paye)
      .reduce((s, c) => s + this.getReste(c), 0);

    this.summary$.next({
      totalClients: this.allClientViews.length,
      withDebtCount,
      noPhoneCount,
      totalGlobalDebt
    });
  }

  get hasActiveFilters(): boolean {
    return !!(this.searchQuery.trim() || this.filterMode !== 'all');
  }

  setFilterMode(mode: ClientFilterMode) {
    this.filterMode = mode;
    this.applyFilter();
  }

  resetFilters() {
    this.searchQuery = '';
    this.filterMode = 'all';
    this.applyFilter();
  }

  applyFilter() {
    let result = [...this.allClientViews];

    if (this.filterMode === 'with_debt') {
      result = result.filter(v => v.totalNonPaye > 0);
    } else if (this.filterMode === 'clear') {
      result = result.filter(v => v.totalNonPaye <= 0);
    } else if (this.filterMode === 'no_phone') {
      result = result.filter(v => !v.effectivePhone);
    }

    const q = this.searchQuery.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    if (q) {
      result = result.filter(v => {
        const nameMatch = (v.client.nom || '').toLowerCase().includes(q);
        const addrMatch = (v.client.adresse || '').toLowerCase().includes(q);
        const phoneDigits = v.effectivePhone.replace(/\D/g, '');
        const phoneMatch =
          v.effectivePhone.toLowerCase().includes(q) ||
          (qDigits.length > 0 && phoneDigits.includes(qDigits));
        return nameMatch || addrMatch || phoneMatch;
      });
    }

    result.sort((a, b) => {
      switch (this.sortBy) {
        case 'highest_debt':
          if (b.totalNonPaye !== a.totalNonPaye) return b.totalNonPaye - a.totalNonPaye;
          return a.client.nom.localeCompare(b.client.nom, 'ar');
        case 'most_credits':
          if (b.unpaidCount !== a.unpaidCount) return b.unpaidCount - a.unpaidCount;
          return b.creditsCount - a.creditsCount;
        case 'name':
          return a.client.nom.localeCompare(b.client.nom, 'ar');
        case 'newest':
        default:
          return (b.client.created_at || '').localeCompare(a.client.created_at || '');
      }
    });

    this.filteredClients$.next(result);
    this.currentPage = 1;
    this.paginate(result);
  }

  paginate(items?: ClientView[]) {
    const all = items || this.filteredClients$.value;
    this.totalPages = Math.max(1, Math.ceil(all.length / this.pageSize));
    const start = (this.currentPage - 1) * this.pageSize;
    this.paginatedClients$.next(all.slice(start, start + this.pageSize));
  }

  goToPage(p: number) {
    if (p < 1 || p > this.totalPages) return;
    this.currentPage = p;
    this.paginate();
  }

  getPages(): number[] {
    return Array.from({ length: this.totalPages }, (_, i) => i + 1);
  }

  async loadClientCredits(view: ClientView) {
    try {
      this.loadingCredits$.next(true);
      this.selectedClientView = view;
      const byId = await this.supabase.getClientCredits(view.client.id);
      const idSet = new Set(byId.map((c: Credit) => c.id));
      const extras = view.matchingCredits.filter(c => !idSet.has(c.id));
      this.clientCredits = [...byId, ...extras].sort((a, b) => {
        if (a.est_paye !== b.est_paye) return a.est_paye ? 1 : -1;
        return (b.date || '').localeCompare(a.date || '');
      });
      this.showCreditsModal = true;
    } catch (error) {
      this.showToast('خطأ فالتحميل ديال الديون', 'error');
    } finally {
      this.loadingCredits$.next(false);
    }
  }

  openAdd() {
    this.editMode = false;
    this.form = { id: '', nom: '', telephone: '', adresse: '' };
    this.showModal = true;
  }

  openEdit(view: ClientView) {
    this.editMode = true;
    this.form = {
      id: view.client.id,
      nom: view.client.nom,
      telephone: view.effectivePhone || view.client.telephone || '',
      adresse: view.client.adresse || ''
    };
    this.showModal = true;
  }

  openQuickPhone(view: ClientView) {
    this.phoneForm = {
      client: view,
      telephone: view.effectivePhone || ''
    };
    this.showPhoneModal = true;
  }

  closePhoneModal() {
    this.showPhoneModal = false;
  }

  async saveQuickPhone() {
    const view = this.phoneForm.client;
    const cleanPhone = this.phoneForm.telephone.trim();
    if (!view || !cleanPhone) {
      this.showToast('خصك تدخل رقم الهاتف', 'error');
      return;
    }
    try {
      await this.supabase.updateClient(view.client.id, { telephone: cleanPhone });
      for (const cr of view.matchingCredits) {
        await this.supabase.updateCredit(cr.id, {
          telephone_client: cleanPhone,
          ...(cr.client_id ? {} : { client_id: view.client.id })
        });
      }
      this.showToast('تحفظ رقم الهاتف ✅', 'success');
      this.closePhoneModal();
      await this.loadData();
      if (this.showCreditsModal && this.selectedClientView?.client.id === view.client.id) {
        const refreshed = this.allClientViews.find(v => v.client.id === view.client.id);
        if (refreshed) await this.loadClientCredits(refreshed);
      }
    } catch {
      this.showToast('وقع مشكل فـ حفظ الرقم', 'error');
    }
  }

  openPayCredit(credit: Credit) {
    const reste = this.getReste(credit);
    if (reste <= 0) return;
    this.payForm = {
      credit,
      montant_a_payer: reste,
      reste,
      date: DateUtils.getWorkingDate()
    };
    this.showPayModal = true;
  }

  closePayModal() {
    this.showPayModal = false;
  }

  async confirmPayCredit() {
    const credit = this.payForm.credit;
    const amount = Number(this.payForm.montant_a_payer);
    if (!credit || !amount || amount <= 0) {
      this.showToast('خصك تدخل مبلغ صحيح', 'error');
      return;
    }
    const applied = Math.min(amount, this.payForm.reste);
    try {
      const nouveauMontant = Number(credit.montant_paye) + applied;
      await this.supabase.addPaiement(credit.id, applied, this.payForm.date);
      await this.supabase.updateCredit(credit.id, {
        montant_paye: nouveauMontant,
        est_paye: nouveauMontant >= credit.montant
      });
      this.showToast('تخلص بنجاح ✅', 'success');
      this.closePayModal();
      await this.loadData();
      if (this.selectedClientView) {
        const refreshed = this.allClientViews.find(v => v.client.id === this.selectedClientView!.client.id);
        if (refreshed) await this.loadClientCredits(refreshed);
      }
    } catch {
      this.showToast('وقع مشكل', 'error');
    }
  }

  closeModal() { this.showModal = false; }
  closeCreditsModal() { this.showCreditsModal = false; }

  async save() {
    const cleanName = this.form.nom.trim();
    const cleanPhone = this.form.telephone.trim() || null;
    const cleanAddr = this.form.adresse.trim() || null;
    if (!cleanName) {
      this.showToast('خاصك تدخل الإسم', 'error');
      return;
    }

    const duplicate = this.allClients.find(
      c => c.nom.trim().toLowerCase() === cleanName.toLowerCase() && (!this.editMode || c.id !== this.form.id)
    );
    if (duplicate) {
      this.showToast('هاد الإسم ديال الزبون ديجا مسجل!', 'error');
      return;
    }

    try {
      if (this.editMode) {
        await this.supabase.updateClient(this.form.id, {
          nom: cleanName,
          telephone: cleanPhone,
          adresse: cleanAddr
        });
        const view = this.allClientViews.find(v => v.client.id === this.form.id);
        if (view) {
          for (const cr of view.matchingCredits) {
            await this.supabase.updateCredit(cr.id, {
              nom_client: cleanName,
              ...(cleanPhone ? { telephone_client: cleanPhone } : {})
            });
          }
        }
        this.showToast('تعدل بنجاح ✅', 'success');
      } else {
        await this.supabase.addClient({
          nom: cleanName,
          telephone: cleanPhone,
          adresse: cleanAddr
        });
        this.showToast('تزاد بنجاح ✅', 'success');
      }
      this.closeModal();
      await this.loadData();
    } catch (error) {
      this.showToast('وقع مشكل', 'error');
    }
  }

  async delete(view: ClientView) {
    const c = view.client;
    let warningText = `بغيتي تمسح الزبون "${c.nom}"?`;
    if (view.totalNonPaye > 0) {
      warningText = `⚠️ هاد الزبون باقي كيسالو المحل ${this.formatMAD(view.totalNonPaye)}! واش بصح بغيتي تمسحو؟`;
    }

    const result = await Swal.fire({
      title: 'واش بصح؟',
      text: warningText,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#ef4444',
      cancelButtonColor: '#6b7280',
      confirmButtonText: '🗑️ أيه، مسح',
      cancelButtonText: 'لا، خليه'
    });
    if (!result.isConfirmed) return;
    try {
      await this.supabase.deleteClient(c.id);
      this.showToast('تمسح ✅', 'success');
      await this.loadData();
    } catch (error) {
      this.showToast('وقع مشكل', 'error');
    }
  }

  getTelHref(phone: string): string {
    return PhoneUtils.toTelHref(phone);
  }

  sendWhatsApp(view: ClientView) {
    if (!view.effectivePhone) {
      this.openQuickPhone(view);
      this.showToast('زيد رقم الهاتف للزبون الأول 📞', 'error');
      return;
    }
    const message = view.totalNonPaye > 0
      ? `السلام عليكم ${view.client.nom}, بغيت نفكرك فمجموع الديون اللي باقي عليك: ${view.totalNonPaye} د.م. شكرا.`
      : `السلام عليكم ${view.client.nom}, مرحبا بك عند فكري فون!`;
    const url = PhoneUtils.toWhatsAppUrl(view.effectivePhone, message);
    window.open(url, '_blank');
  }

  parseDescription(desc: string): { header: string; items: string[] } {
    if (!desc) return { header: '', items: [] };
    if (desc.includes('||')) {
      const parts = desc.split('||').map(s => s.trim()).filter(s => s.length > 0);
      return { header: parts[0], items: parts.slice(1) };
    }
    if (desc.startsWith('باقي من ثمن') && desc.includes(' و ')) {
      const header = 'باقي من ثمن';
      const itemsStr = desc.substring(header.length).trim();
      const items = itemsStr.split(' و ').map(s => s.trim()).filter(s => s.length > 0);
      return { header, items };
    }
    return { header: desc, items: [] };
  }

  getReste(c: Credit): number { return Math.max(0, Number(c.montant) - Number(c.montant_paye)); }
  formatMAD(a: number): string { return Number(a).toLocaleString('ar-MA') + ' د.م'; }
  showToast(msg: string, type: string) {
    this.toastMessage$.next({ message: msg, type });
    setTimeout(() => this.toastMessage$.next(null), 3000);
  }
}
