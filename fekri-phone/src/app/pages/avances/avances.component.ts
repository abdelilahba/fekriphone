import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BehaviorSubject } from 'rxjs';
import { SupabaseService } from '../../core/services/supabase.service';
import { AuthService } from '../../core/services/auth.service';
import Swal from 'sweetalert2';
import { Avance, Client } from '../../core/models/models';
import { DateUtils } from '../../core/utils/date.utils';

@Component({
  selector: 'app-avances',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './avances.component.html',
  styleUrl: './avances.component.css'
})
export class AvancesComponent implements OnInit {
  avances$ = new BehaviorSubject<Avance[]>([]);
  loading$ = new BehaviorSubject<boolean>(true);
  totalJour$ = new BehaviorSubject<number>(0);
  toastMessage$ = new BehaviorSubject<{ message: string; type: string } | null>(null);
  selectedDate: string = DateUtils.getWorkingDate();
  allAvancesData: Avance[] = [];
  showModal = false;
  editMode = false;
  currentPage = 1;
  pageSize = 10;
  totalPages = 1;
  paginatedAvances$ = new BehaviorSubject<Avance[]>([]);

  categoriesAvance = ['تسبيق إصلاح (عربون)', 'تسبيق بيع', 'أخرى'];
  form = { id: '', description: '', montant: 0, categorie: '', date: '' };

  // Credit fields
  isCredit = false;
  montantPaye: number | null = 0;
  nomClient = '';
  telephoneClient = '';
  clients: Client[] = [];
  filteredClients: Client[] = [];
  creditMap: Map<string, { nom_client: string; montant: number; montant_paye: number; est_paye: boolean }> = new Map();

  constructor(private supabase: SupabaseService, private auth: AuthService) {}

  ngOnInit() {
    this.loadData();
    this.loadClients();
    this.loadCreditsForAvances();
  }

  async loadClients() {
    try {
      this.clients = await this.supabase.getClients();
    } catch {}
  }

  filterClients() {
    const q = this.nomClient.trim().toLowerCase();
    if (!q) {
      this.filteredClients = [];
      return;
    }
    this.filteredClients = this.clients
      .filter(c => c.nom.toLowerCase().includes(q) || (c.telephone && c.telephone.includes(q)))
      .slice(0, 6);
  }

  selectClient(c: Client) {
    this.nomClient = c.nom;
    if (c.telephone) {
      this.telephoneClient = c.telephone;
    }
    this.filteredClients = [];
  }

  onCreditToggle() {
    if (this.isCredit) {
      this.montantPaye = 0;
    } else {
      this.nomClient = '';
      this.telephoneClient = '';
      this.montantPaye = 0;
      this.filteredClients = [];
    }
  }

  get cashPaye(): number {
    const total = Math.max(0, Number(this.form.montant) || 0);
    const paid = Math.max(0, Number(this.montantPaye ?? 0) || 0);
    return Math.min(paid, total);
  }

  get resteCredit(): number {
    if (!this.isCredit) return 0;
    const total = Math.max(0, Number(this.form.montant) || 0);
    return Math.max(0, total - this.cashPaye);
  }

  async loadCreditsForAvances() {
    try {
      const credits = await this.supabase.getCredits();
      const map = new Map<string, { nom_client: string; montant: number; montant_paye: number; est_paye: boolean }>();
      for (const c of credits) {
        if (c.description && c.description.startsWith('دفع: ')) {
          const desc = c.description.replace(/^دفع:\s*/, '').trim();
          const dateKey = c.date ? c.date.substring(0, 10) : '';
          const key = `${desc}|${dateKey}`;
          const existing = map.get(key);
          if (!existing) {
            map.set(key, {
              nom_client: c.nom_client,
              montant: Number(c.montant) || 0,
              montant_paye: Number(c.montant_paye) || 0,
              est_paye: c.est_paye
            });
          } else {
            existing.montant += Number(c.montant) || 0;
            existing.montant_paye += Number(c.montant_paye) || 0;
            existing.est_paye = existing.est_paye && c.est_paye;
          }
        }
      }
      this.creditMap = map;
    } catch {}
  }

  getCreditInfo(d: Avance) {
    const dateKey = d.date ? d.date.substring(0, 10) : '';
    return this.creditMap.get(`${(d.description || '').trim()}|${dateKey}`) || null;
  }

  getCreditReste(info: { montant: number; montant_paye: number }): number {
    return Math.max(0, info.montant - info.montant_paye);
  }

  getTotalAvance(d: Avance): number {
    const info = this.getCreditInfo(d);
    return Number(d.montant) + (info ? info.montant : 0);
  }

  async loadData() {
    try {
      this.loading$.next(true);
      this.allAvancesData = await this.supabase.getAvances();
      this.applyFilters();
    } catch (error) {
      this.showToast('خطأ فالتحميل', 'error');
    } finally {
      this.loading$.next(false);
    }
  }

  applyFilters() {
    let filtered = this.allAvancesData;
    if (this.selectedDate) {
      filtered = filtered.filter(a => a.date === this.selectedDate);
    }
    this.avances$.next(filtered);

    const total = filtered.reduce((s: number, a: any) => s + Number(a.montant), 0);
    this.totalJour$.next(total);
    this.currentPage = 1;
    this.paginate();
  }

  paginate() {
    const all = this.avances$.value;
    this.totalPages = Math.max(1, Math.ceil(all.length / this.pageSize));
    const start = (this.currentPage - 1) * this.pageSize;
    this.paginatedAvances$.next(all.slice(start, start + this.pageSize));
  }
  goToPage(p: number) { this.currentPage = p; this.paginate(); }
  getPages(): number[] { return Array.from({ length: this.totalPages }, (_, i) => i + 1); }

  async openAdd() {
    if (DateUtils.isClosed() && !DateUtils.hasChoiceBeenMade()) {
      const result = await Swal.fire({
        title: 'الصندوق مسدود!',
        text: 'الصندوق ديال اليوم تسد. واش بغيتي تقيد هاد الدفعة فاليوم لي فات ولا فاليوم الجديد؟',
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
    this.isCredit = false;
    this.montantPaye = 0;
    this.nomClient = '';
    this.telephoneClient = '';
    this.filteredClients = [];
    this.form = { id: '', description: '', montant: 0, categorie: '', date: DateUtils.getWorkingDate() };
    this.showModal = true;
  }

  openEdit(d: Avance) {
    this.editMode = true;
    this.isCredit = false;
    this.montantPaye = 0;
    this.nomClient = '';
    this.telephoneClient = '';
    this.filteredClients = [];
    this.form = { id: d.id, description: d.description, montant: d.montant, categorie: d.categorie || '', date: d.date };
    this.showModal = true;
  }

  closeModal() { this.showModal = false; }

  async save() {
    const desc = this.form.description.trim();
    const totalMontant = Number(this.form.montant);
    if (!desc || !totalMontant || totalMontant <= 0) {
      this.showToast('خصك تدخل الوصف والمبلغ', 'error');
      return;
    }

    if (!this.editMode && this.isCredit) {
      if (!this.nomClient.trim()) {
        this.showToast('خصك تدخل اسم الزبون للكريدي', 'error');
        return;
      }
      const enteredPaid = Number(this.montantPaye ?? 0);
      if (isNaN(enteredPaid) || enteredPaid < 0 || enteredPaid > totalMontant) {
        this.showToast('المبلغ المؤدى خصو يكون بين 0 و المبلغ الكلي', 'error');
        return;
      }
    }

    try {
      const uid = this.auth.currentUser?.id;
      const workingDate = this.form.date || DateUtils.getWorkingDate();

      if (this.editMode) {
        const data = {
          description: desc,
          montant: totalMontant,
          categorie: this.form.categorie || null,
          date: workingDate
        };
        await this.supabase.updateAvance(this.form.id, data);
        this.showToast('تعدل بنجاح ✅', 'success');
      } else {
        const cashPaid = this.isCredit ? this.cashPaye : totalMontant;
        const reste = this.isCredit ? Math.max(0, totalMontant - cashPaid) : 0;

        const data = {
          description: desc,
          montant: cashPaid,
          categorie: this.form.categorie || null,
          date: workingDate
        };
        await this.supabase.addAvance(data, uid);

        if (this.isCredit && reste > 0) {
          const cleanName = this.nomClient.trim();
          const cleanPhone = this.telephoneClient.trim() || null;
          let client = this.clients.find(c => c.nom.toLowerCase() === cleanName.toLowerCase());
          if (!client) {
            try {
              client = await this.supabase.addClient({
                nom: cleanName,
                telephone: cleanPhone
              });
            } catch {}
          }
          await this.supabase.addCredit({
            client_id: client?.id || null,
            nom_client: cleanName,
            telephone_client: cleanPhone || client?.telephone || null,
            description: `دفع: ${desc}`,
            montant: reste,
            montant_paye: 0,
            est_paye: false,
            type_credit: 'produit',
            date: workingDate
          }, uid);
          await this.loadClients();
        }
        this.showToast('تزاد بنجاح ✅', 'success');
      }
      this.closeModal();
      await this.loadData();
      await this.loadCreditsForAvances();
    } catch (error) {
      this.showToast('وقع مشكل', 'error');
    }
  }

  async delete(d: Avance) {
    const result = await Swal.fire({
      title: 'واش بصح؟',
      text: 'بغيتي تمسح هاد الدفعة?',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#ef4444',
      cancelButtonColor: '#6b7280',
      confirmButtonText: '🗑️ أيه، مسح',
      cancelButtonText: 'لا، خليه'
    });
    if (!result.isConfirmed) return;
    try {
      const uid = this.auth.currentUser?.id;
      await this.supabase.deleteAvance(d.id, uid);
      this.showToast('تمسح ✅', 'success');
      await this.loadData();
      await this.loadCreditsForAvances();
    } catch (error) {
      this.showToast('وقع مشكل', 'error');
    }
  }

  formatMAD(a: number): string { return Number(a).toLocaleString('ar-MA') + ' د.م'; }
  showToast(msg: string, type: string) {
    this.toastMessage$.next({ message: msg, type });
    setTimeout(() => this.toastMessage$.next(null), 3000);
  }
}
