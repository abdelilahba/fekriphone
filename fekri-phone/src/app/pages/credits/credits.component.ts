import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BehaviorSubject } from 'rxjs';
import { SupabaseService } from '../../core/services/supabase.service';
import { AuthService } from '../../core/services/auth.service';
import Swal from 'sweetalert2';
import { Credit, Client } from '../../core/models/models';
import { DateUtils } from '../../core/utils/date.utils';
import { PhoneUtils } from '../../core/utils/phone.utils';

export type CreditOriginType = 'all' | 'vente' | 'reparation' | 'avance' | 'produit' | 'cash';
export type CreditSortMode = 'highest' | 'oldest' | 'newest' | 'name';

export interface ClientCreditGroup {
  key: string;
  clientId: string | null;
  nomClient: string;
  telephone: string;
  totalMontant: number;
  totalPaye: number;
  totalReste: number;
  unpaidCount: number;
  totalCount: number;
  oldestUnpaidDate: string;
  latestDate: string;
  daysOld: number;
  allPaid: boolean;
  credits: Credit[];
}

@Component({
  selector: 'app-credits',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './credits.component.html',
  styleUrl: './credits.component.css'
})
export class CreditsComponent implements OnInit {
  private allCredits: Credit[] = [];
  private clientById = new Map<string, Client>();
  private clientByName = new Map<string, Client>();
  private expandedGroups = new Set<string>();

  filteredCredits$ = new BehaviorSubject<Credit[]>([]);
  clientGroups$ = new BehaviorSubject<ClientCreditGroup[]>([]);
  paginatedGroups$ = new BehaviorSubject<ClientCreditGroup[]>([]);
  paginatedCredits$ = new BehaviorSubject<Credit[]>([]);
  loading$ = new BehaviorSubject<boolean>(true);
  totalNonPaye$ = new BehaviorSubject<number>(0);
  summaryStats$ = new BehaviorSubject<{
    totalReste: number;
    clientsCount: number;
    overdueCount: number;
    missingPhoneClientsCount: number;
  }>({ totalReste: 0, clientsCount: 0, overdueCount: 0, missingPhoneClientsCount: 0 });
  toastMessage$ = new BehaviorSubject<{ message: string; type: string } | null>(null);

  showModal = false;
  showPayModal = false;
  showHistoryModal = false;
  showPhoneModal = false;
  editMode = false;

  // View & Filtering
  viewMode: 'by_client' | 'list' = 'by_client';
  filterPaye: 'non_paye' | 'paye' | 'tous' = 'non_paye';
  filterType: CreditOriginType = 'all';
  onlyNoPhone = false;
  sortBy: CreditSortMode = 'highest';
  searchQuery = '';
  selectedDate = '';
  selectedClientId = '';

  // Pagination
  currentPage = 1;
  pageSize = 12;
  totalPages = 1;

  allClients: Client[] = [];
  modalClientSuggestions: Client[] = [];
  creditHistory: any[] = [];

  form = {
    id: '',
    client_id: '',
    nom_client: '',
    telephone_client: '',
    description: '',
    montant: 0,
    montant_paye: 0,
    type_credit: 'produit' as 'produit' | 'cash',
    date: ''
  };

  payForm = {
    id: '',
    clientName: '',
    telephone: '',
    montant_a_payer: 0,
    reste: 0,
    date: '',
    isGroupPay: false,
    targetCredits: [] as Credit[]
  };

  phoneForm = {
    clientId: null as string | null,
    nomClient: '',
    telephone: '',
    creditIds: [] as string[]
  };

  private currentUserId: string | null = null;
  private userRole = 'employee';

  constructor(private supabase: SupabaseService, private auth: AuthService) {}

  async ngOnInit() {
    this.auth.user$.subscribe(user => {
      this.currentUserId = user ? user.id : null;
    });
    this.auth.userRole$.subscribe(async role => {
      this.userRole = role;
      await this.loadClients();
      await this.loadData();
    });
  }

  async loadClients() {
    try {
      this.allClients = await this.supabase.getClients();
      this.clientById.clear();
      this.clientByName.clear();
      for (const c of this.allClients) {
        this.clientById.set(c.id, c);
        const nameKey = (c.nom || '').trim().toLowerCase();
        if (nameKey && !this.clientByName.has(nameKey)) {
          this.clientByName.set(nameKey, c);
        }
      }
    } catch (e) {
      console.error('Error loading clients', e);
    }
  }

  async loadData() {
    try {
      this.loading$.next(true);
      // All users (admin + employee) see all credits — credits are client-facing data
      const credits = await this.supabase.getCredits();
      this.allCredits = credits;
      this.applyFilter();
    } catch (error) {
      this.showToast('خطأ فالتحميل', 'error');
    } finally {
      this.loading$.next(false);
    }
  }

  /** Resolve client phone from credit.telephone_client OR matching Client record. */
  getCreditPhone(c: Credit): string {
    const direct = PhoneUtils.cleanDisplay(c.telephone_client);
    if (direct) return direct;
    const byId = c.client_id ? this.clientById.get(c.client_id) : undefined;
    if (byId?.telephone) return PhoneUtils.cleanDisplay(byId.telephone);
    const nameKey = (c.nom_client || '').trim().toLowerCase();
    const byName = nameKey ? this.clientByName.get(nameKey) : undefined;
    return PhoneUtils.cleanDisplay(byName?.telephone);
  }

  getOriginType(c: Credit): Exclude<CreditOriginType, 'all'> {
    if (c.type_credit === 'cash') return 'cash';
    if (c.type_credit === 'vente') return 'vente';
    const desc = (c.description || '').trim();
    if (desc.startsWith('إصلاح:')) return 'reparation';
    if (desc.startsWith('دفع:')) return 'avance';
    return 'produit';
  }

  getOriginBadge(c: Credit): { label: string; cssClass: string } {
    switch (this.getOriginType(c)) {
      case 'cash':
        return { label: '💵 كاش', cssClass: 'badge-warning' };
      case 'vente':
        return { label: '🛒 بيعة', cssClass: 'badge-info' };
      case 'reparation':
        return { label: '🔧 إصلاح', cssClass: 'badge-purple' };
      case 'avance':
        return { label: '💰 دفع', cssClass: 'badge-amber' };
      default:
        return { label: '📦 منتج', cssClass: 'badge-neutral' };
    }
  }

  getGroupItemsPreview(group: ClientCreditGroup): string {
    const items = group.credits
      .filter(c => !c.est_paye || group.allPaid)
      .slice(0, 3)
      .map(c => {
        const parsed = this.parseDescription(c.description);
        return parsed.items.length > 0 ? parsed.items.join('، ') : parsed.header;
      })
      .filter(Boolean);
    const suffix = group.credits.length > 3 ? ` (+${group.credits.length - 3})` : '';
    return items.join(' • ') + suffix;
  }

  getHalfReste(reste: number): number {
    return Math.max(1, Math.round(reste / 2));
  }

  filterByMissingPhone() {
    this.filterPaye = 'non_paye';
    this.onlyNoPhone = !this.onlyNoPhone;
    this.applyFilter();
  }

  filterByOverdue() {
    this.filterPaye = 'non_paye';
    this.onlyNoPhone = false;
    this.sortBy = 'oldest';
    this.applyFilter();
  }

  getDaysOld(dateStr: string): number {
    if (!dateStr) return 0;
    const clean = dateStr.split(' ')[0];
    const [y, m, d] = clean.split('-').map(Number);
    const [ty, tm, td] = DateUtils.getTodayStr().split('-').map(Number);
    if (!y || !m || !d || !ty || !tm || !td) return 0;
    const msPerDay = 86400000;
    const fromUtc = Date.UTC(y, m - 1, d);
    const toUtc = Date.UTC(ty, tm - 1, td);
    return Math.max(0, Math.floor((toUtc - fromUtc) / msPerDay));
  }

  get hasActiveFilters(): boolean {
    return !!(
      this.searchQuery.trim() ||
      this.selectedClientId ||
      this.selectedDate ||
      this.filterType !== 'all' ||
      this.onlyNoPhone
    );
  }

  resetFilters() {
    this.searchQuery = '';
    this.selectedClientId = '';
    this.selectedDate = '';
    this.filterType = 'all';
    this.onlyNoPhone = false;
    this.applyFilter();
  }

  setViewMode(mode: 'by_client' | 'list') {
    this.viewMode = mode;
    this.currentPage = 1;
    this.paginate();
  }

  applyFilter() {
    // Global KPI summary across all unpaid credits (independent of search filters so overview is clear)
    const unpaidAll = this.allCredits.filter(c => !c.est_paye);
    const globalGroups = this.buildClientGroups(unpaidAll);
    const overdueCount = unpaidAll.filter(c => this.getDaysOld(c.date) >= 15).length;
    const missingPhoneClientsCount = globalGroups.filter(g => !g.telephone).length;
    const globalTotalReste = unpaidAll.reduce((s, c) => s + this.getReste(c), 0);
    this.summaryStats$.next({
      totalReste: globalTotalReste,
      clientsCount: globalGroups.length,
      overdueCount,
      missingPhoneClientsCount
    });

    let result: Credit[];
    if (this.filterPaye === 'non_paye') result = this.allCredits.filter(c => !c.est_paye);
    else if (this.filterPaye === 'paye') result = this.allCredits.filter(c => c.est_paye);
    else result = [...this.allCredits];

    if (this.selectedClientId) {
      result = result.filter(c => c.client_id === this.selectedClientId);
    }

    if (this.selectedDate) {
      result = result.filter(c => (c.date.split(' ')[0] || c.date) === this.selectedDate);
    }

    if (this.filterType !== 'all') {
      result = result.filter(c => this.getOriginType(c) === this.filterType);
    }

    if (this.onlyNoPhone) {
      result = result.filter(c => !this.getCreditPhone(c));
    }

    const q = this.searchQuery.trim().toLowerCase();
    const digitsQuery = q.replace(/\D/g, '');
    if (q) {
      result = result.filter(c => {
        const nameMatch = (c.nom_client || '').toLowerCase().includes(q);
        const descMatch = (c.description || '').toLowerCase().includes(q);
        const phone = this.getCreditPhone(c);
        const phoneDigits = phone.replace(/\D/g, '');
        const phoneMatch = phone.toLowerCase().includes(q) || (digitsQuery.length > 0 && phoneDigits.includes(digitsQuery));
        return nameMatch || descMatch || phoneMatch;
      });
    }

    result = this.sortCreditsList(result);
    const groups = this.sortClientGroups(this.buildClientGroups(result));

    this.filteredCredits$.next(result);
    this.clientGroups$.next(groups);
    this.totalNonPaye$.next(result.filter(c => !c.est_paye).reduce((s, c) => s + this.getReste(c), 0));

    this.currentPage = 1;
    this.paginate(result, groups);
  }

  private buildClientGroups(credits: Credit[]): ClientCreditGroup[] {
    const map = new Map<string, ClientCreditGroup>();

    for (const c of credits) {
      const normalizedName = (c.nom_client || '').trim().toLowerCase();
      const groupKey = c.client_id ? `id:${c.client_id}` : `name:${normalizedName}`;
      const resolvedPhone = this.getCreditPhone(c);
      const reste = this.getReste(c);
      const cleanDate = (c.date || '').split(' ')[0];

      let group = map.get(groupKey);
      if (!group) {
        group = {
          key: groupKey,
          clientId: c.client_id || this.clientByName.get(normalizedName)?.id || null,
          nomClient: (c.nom_client || '').trim() || 'بدون إسم',
          telephone: resolvedPhone,
          totalMontant: 0,
          totalPaye: 0,
          totalReste: 0,
          unpaidCount: 0,
          totalCount: 0,
          oldestUnpaidDate: '',
          latestDate: cleanDate,
          daysOld: 0,
          allPaid: true,
          credits: []
        };
        map.set(groupKey, group);
      }

      if (!group.telephone && resolvedPhone) {
        group.telephone = resolvedPhone;
      }
      group.totalMontant += Number(c.montant) || 0;
      group.totalPaye += Number(c.montant_paye) || 0;
      group.totalReste += c.est_paye ? 0 : Math.max(0, reste);
      group.totalCount += 1;
      if (cleanDate > group.latestDate) {
        group.latestDate = cleanDate;
      }
      if (!c.est_paye) {
        group.unpaidCount += 1;
        group.allPaid = false;
        if (!group.oldestUnpaidDate || (cleanDate && cleanDate < group.oldestUnpaidDate)) {
          group.oldestUnpaidDate = cleanDate;
        }
      }
      group.credits.push(c);
    }

    for (const g of map.values()) {
      g.daysOld = g.oldestUnpaidDate ? this.getDaysOld(g.oldestUnpaidDate) : 0;
      g.credits.sort((a, b) => {
        if (a.est_paye !== b.est_paye) return a.est_paye ? 1 : -1;
        return (a.date || '').localeCompare(b.date || '');
      });
    }

    return Array.from(map.values());
  }

  private sortCreditsList(credits: Credit[]): Credit[] {
    const copy = [...credits];
    copy.sort((a, b) => {
      switch (this.sortBy) {
        case 'highest':
          return this.getReste(b) - this.getReste(a);
        case 'oldest':
          return (a.date || '').localeCompare(b.date || '');
        case 'name':
          return (a.nom_client || '').localeCompare(b.nom_client || '', 'ar');
        case 'newest':
        default:
          return (b.date || '').localeCompare(a.date || '');
      }
    });
    return copy;
  }

  private sortClientGroups(groups: ClientCreditGroup[]): ClientCreditGroup[] {
    const copy = [...groups];
    copy.sort((a, b) => {
      switch (this.sortBy) {
        case 'highest':
          return b.totalReste - a.totalReste;
        case 'oldest': {
          const da = a.oldestUnpaidDate || a.latestDate;
          const db = b.oldestUnpaidDate || b.latestDate;
          return da.localeCompare(db);
        }
        case 'name':
          return a.nomClient.localeCompare(b.nomClient, 'ar');
        case 'newest':
        default:
          return b.latestDate.localeCompare(a.latestDate);
      }
    });
    return copy;
  }

  isGroupExpanded(group: ClientCreditGroup): boolean {
    return this.expandedGroups.has(group.key) || group.credits.length === 1;
  }

  toggleGroupExpand(group: ClientCreditGroup) {
    if (this.expandedGroups.has(group.key)) {
      this.expandedGroups.delete(group.key);
    } else {
      this.expandedGroups.add(group.key);
    }
  }

  paginate(items?: Credit[], groups?: ClientCreditGroup[]) {
    if (this.viewMode === 'by_client') {
      const allG = groups || this.clientGroups$.value;
      this.totalPages = Math.max(1, Math.ceil(allG.length / this.pageSize));
      const start = (this.currentPage - 1) * this.pageSize;
      this.paginatedGroups$.next(allG.slice(start, start + this.pageSize));
    } else {
      const all = items || this.filteredCredits$.value;
      this.totalPages = Math.max(1, Math.ceil(all.length / this.pageSize));
      const start = (this.currentPage - 1) * this.pageSize;
      this.paginatedCredits$.next(all.slice(start, start + this.pageSize));
    }
  }

  goToPage(p: number) {
    if (p < 1 || p > this.totalPages) return;
    this.currentPage = p;
    this.paginate();
  }

  getPages(): number[] {
    return Array.from({ length: this.totalPages }, (_, i) => i + 1);
  }

  filterModalClients() {
    const q = (this.form.nom_client || '').trim().toLowerCase();
    if (!q) {
      this.modalClientSuggestions = [];
      return;
    }
    this.modalClientSuggestions = this.allClients
      .filter(c => c.nom.toLowerCase().includes(q) || (c.telephone && c.telephone.includes(q)))
      .slice(0, 6);
  }

  selectModalClient(c: Client) {
    this.form.client_id = c.id;
    this.form.nom_client = c.nom;
    if (c.telephone) {
      this.form.telephone_client = c.telephone;
    }
    this.modalClientSuggestions = [];
  }

  get existingUnpaidForFormClient(): number {
    const name = (this.form.nom_client || '').trim().toLowerCase();
    if (!name && !this.form.client_id) return 0;
    return this.allCredits
      .filter(c => !c.est_paye && ((this.form.client_id && c.client_id === this.form.client_id) || c.nom_client.trim().toLowerCase() === name))
      .reduce((s, c) => s + this.getReste(c), 0);
  }

  async openAdd() {
    if (DateUtils.isClosed() && !DateUtils.hasChoiceBeenMade()) {
      const result = await Swal.fire({
        title: 'الصندوق مسدود!',
        text: 'الصندوق ديال اليوم تسد. واش بغيتي تقيد هاد الدين فاليوم لي فات ولا فاليوم الجديد؟',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: '📅 تقييد فاليوم لي فات',
        cancelButtonText: '🔄 تقييد فاليوم الجديد',
        confirmButtonColor: '#10b981',
        cancelButtonColor: '#3b82f6',
        reverseButtons: true
      });
      if (result.isConfirmed) {
        DateUtils.setPreviousDayMode();
        window.location.reload();
        return;
      } else {
        DateUtils.setNewDayMode();
      }
    }

    this.editMode = false;
    this.modalClientSuggestions = [];
    this.form = { id: '', client_id: '', nom_client: '', telephone_client: '', description: '', montant: 0, montant_paye: 0, type_credit: 'produit', date: DateUtils.getWorkingDate() };
    this.showModal = true;
  }

  openEdit(c: Credit) {
    this.editMode = true;
    this.modalClientSuggestions = [];
    this.form = {
      id: c.id,
      client_id: c.client_id || '',
      nom_client: c.nom_client,
      telephone_client: this.getCreditPhone(c),
      description: c.description,
      montant: c.montant,
      montant_paye: c.montant_paye,
      type_credit: (c.type_credit === 'vente' ? 'produit' : c.type_credit || 'produit') as 'produit' | 'cash',
      date: c.date
    };
    this.showModal = true;
  }

  openPay(c: Credit) {
    const reste = this.getReste(c);
    this.payForm = {
      id: c.id,
      clientName: c.nom_client,
      telephone: this.getCreditPhone(c),
      montant_a_payer: reste,
      reste,
      date: DateUtils.getWorkingDate(),
      isGroupPay: false,
      targetCredits: [c]
    };
    this.showPayModal = true;
  }

  openGroupPay(group: ClientCreditGroup) {
    const unpaidCredits = group.credits.filter(c => !c.est_paye);
    if (unpaidCredits.length === 0) return;
    if (unpaidCredits.length === 1) {
      this.openPay(unpaidCredits[0]);
      return;
    }
    this.payForm = {
      id: unpaidCredits[0].id,
      clientName: group.nomClient,
      telephone: group.telephone,
      montant_a_payer: group.totalReste,
      reste: group.totalReste,
      date: DateUtils.getWorkingDate(),
      isGroupPay: true,
      targetCredits: unpaidCredits
    };
    this.showPayModal = true;
  }

  setPayQuickAmount(amount: number) {
    const clamped = Math.min(Math.max(1, Math.round(amount)), this.payForm.reste);
    this.payForm.montant_a_payer = clamped;
  }

  openPhoneModalForGroup(group: ClientCreditGroup) {
    this.phoneForm = {
      clientId: group.clientId,
      nomClient: group.nomClient,
      telephone: group.telephone,
      creditIds: group.credits.map(c => c.id)
    };
    this.showPhoneModal = true;
  }

  openPhoneModalForCredit(c: Credit) {
    const nameKey = (c.nom_client || '').trim().toLowerCase();
    const matchingCreditIds = this.allCredits
      .filter(cr => (c.client_id && cr.client_id === c.client_id) || cr.nom_client.trim().toLowerCase() === nameKey)
      .map(cr => cr.id);
    this.phoneForm = {
      clientId: c.client_id || this.clientByName.get(nameKey)?.id || null,
      nomClient: c.nom_client,
      telephone: this.getCreditPhone(c),
      creditIds: matchingCreditIds
    };
    this.showPhoneModal = true;
  }

  closePhoneModal() {
    this.showPhoneModal = false;
  }

  async savePhone() {
    const cleanPhone = this.phoneForm.telephone.trim();
    if (!cleanPhone) {
      this.showToast('خصك تدخل رقم الهاتف', 'error');
      return;
    }
    try {
      let clientId = this.phoneForm.clientId;
      if (clientId) {
        await this.supabase.updateClient(clientId, { telephone: cleanPhone });
      } else {
        const existing = this.clientByName.get(this.phoneForm.nomClient.trim().toLowerCase());
        if (existing) {
          clientId = existing.id;
          await this.supabase.updateClient(clientId, { telephone: cleanPhone });
        } else {
          const created = await this.supabase.addClient({
            nom: this.phoneForm.nomClient.trim(),
            telephone: cleanPhone
          });
          clientId = created.id;
        }
      }

      for (const creditId of this.phoneForm.creditIds) {
        await this.supabase.updateCredit(creditId, {
          telephone_client: cleanPhone,
          ...(clientId ? { client_id: clientId } : {})
        });
      }

      this.showToast('تحفظ رقم الهاتف ✅', 'success');
      this.closePhoneModal();
      await this.loadClients();
      await this.loadData();
    } catch {
      this.showToast('وقع مشكل فـ حفظ الرقم', 'error');
    }
  }

  async openHistory(c: Credit) {
    try {
      this.creditHistory = await this.supabase.getCreditPaiements(c.id);
      this.showHistoryModal = true;
    } catch (error) {
      this.showToast('خطأ فالتحميل ديال التاريخ', 'error');
    }
  }

  closeModal() {
    this.modalClientSuggestions = [];
    this.showModal = false;
  }
  closePayModal() { this.showPayModal = false; }
  closeHistoryModal() { this.showHistoryModal = false; }

  async save() {
    const cleanName = this.form.nom_client.trim();
    const cleanPhone = this.form.telephone_client.trim() || null;
    if (!cleanName || !this.form.description || !this.form.montant) {
      this.showToast('خصك تدخل الزبون والوصف والمبلغ', 'error');
      return;
    }
    try {
      const existingClient = this.allClients.find(c => c.nom.toLowerCase() === cleanName.toLowerCase());
      let finalClientId = existingClient?.id || this.form.client_id || null;

      if (existingClient) {
        finalClientId = existingClient.id;
        if (cleanPhone && cleanPhone !== existingClient.telephone) {
          await this.supabase.updateClient(existingClient.id, { telephone: cleanPhone });
        }
      } else {
        const newClient = await this.supabase.addClient({
          nom: cleanName,
          telephone: cleanPhone
        });
        finalClientId = newClient.id;
      }

      const data: any = {
        client_id: finalClientId,
        nom_client: cleanName,
        telephone_client: cleanPhone || existingClient?.telephone || null,
        description: this.form.description,
        montant: this.form.montant,
        montant_paye: this.form.montant_paye,
        type_credit: this.form.type_credit as string,
        est_paye: Number(this.form.montant_paye) >= Number(this.form.montant),
        date: this.form.date
      };

      if (this.editMode) {
        await this.supabase.updateCredit(this.form.id, data);
        this.showToast('تعدل بنجاح ✅', 'success');
      } else {
        await this.supabase.addCredit(data, this.currentUserId || undefined);
        this.showToast('تزاد بنجاح ✅', 'success');
      }
      this.closeModal();
      await this.loadClients();
      await this.loadData();
    } catch (error) { this.showToast('وقع مشكل', 'error'); }
  }

  async pay() {
    let remainingToAllocate = Number(this.payForm.montant_a_payer);
    if (!remainingToAllocate || remainingToAllocate <= 0) {
      this.showToast('خصك تدخل مبلغ صحيح', 'error');
      return;
    }
    if (remainingToAllocate > this.payForm.reste) {
      remainingToAllocate = this.payForm.reste;
    }
    try {
      for (const credit of this.payForm.targetCredits) {
        if (remainingToAllocate <= 0) break;
        const creditReste = this.getReste(credit);
        if (creditReste <= 0) continue;

        const applied = Math.min(remainingToAllocate, creditReste);
        const nouveauMontant = Number(credit.montant_paye) + applied;

        await this.supabase.addPaiement(credit.id, applied, this.payForm.date);
        await this.supabase.updateCredit(credit.id, {
          montant_paye: nouveauMontant,
          est_paye: nouveauMontant >= credit.montant
        });
        remainingToAllocate -= applied;
      }

      this.showToast('تخلص بنجاح ✅', 'success');
      this.closePayModal();
      await this.loadData();
    } catch (error) { this.showToast('وقع مشكل', 'error'); }
  }

  getTelHref(phone: string): string {
    return PhoneUtils.toTelHref(phone);
  }

  sendWhatsApp(c: Credit) {
    const phone = this.getCreditPhone(c);
    if (!phone) {
      this.openPhoneModalForCredit(c);
      this.showToast('زيد رقم الهاتف للزبون الأول 📞', 'error');
      return;
    }
    const reste = this.getReste(c);
    let desc = c.description || '';
    if (desc.includes('||')) {
      const parsed = this.parseDescription(desc);
      desc = parsed.header + ': ' + parsed.items.join(' و ');
    }
    const message = `السلام عليكم ${c.nom_client}, بغيت نفكرك فالدين اللي بيناتنا (${desc}). الباقي هو ${reste} د.م. شكرا.`;
    const url = PhoneUtils.toWhatsAppUrl(phone, message);
    window.open(url, '_blank');
  }

  sendWhatsAppGroup(group: ClientCreditGroup) {
    if (!group.telephone) {
      this.openPhoneModalForGroup(group);
      this.showToast('زيد رقم الهاتف للزبون الأول 📞', 'error');
      return;
    }
    const unpaidItems = group.credits
      .filter(c => !c.est_paye)
      .map(c => {
        const parsed = this.parseDescription(c.description);
        const label = parsed.items.length > 0 ? parsed.items.join(' و ') : parsed.header;
        return `- ${label} (${this.getReste(c)} د.م)`;
      });
    const details = unpaidItems.length > 0 ? `\nالتفاصيل:\n${unpaidItems.join('\n')}` : '';
    const message = `السلام عليكم ${group.nomClient}, بغيت نفكرك فمجموع الديون اللي باقي عليك: ${group.totalReste} د.م.${details}\nشكرا.`;
    const url = PhoneUtils.toWhatsAppUrl(group.telephone, message);
    window.open(url, '_blank');
  }

  async delete(c: Credit) {
    const result = await Swal.fire({
      title: 'واش بصح؟',
      text: `بغيتي تمسح دين "${c.nom_client}"?`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#ef4444',
      cancelButtonColor: '#6b7280',
      confirmButtonText: '🗑️ أيه، مسح',
      cancelButtonText: 'لا، خليه'
    });
    if (!result.isConfirmed) return;
    try {
      await this.supabase.deleteCredit(c.id);
      this.showToast('تمسح ✅', 'success');
      await this.loadData();
    } catch (error) { this.showToast('وقع مشكل', 'error'); }
  }

  getReste(c: Credit): number { return Math.max(0, Number(c.montant) - Number(c.montant_paye)); }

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

  formatMAD(a: number): string { return Number(a).toLocaleString('ar-MA') + ' د.م'; }
  showToast(msg: string, type: string) {
    this.toastMessage$.next({ message: msg, type });
    setTimeout(() => this.toastMessage$.next(null), 3000);
  }
}
