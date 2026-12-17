import { Component, OnInit, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BehaviorSubject } from 'rxjs';
import { SupabaseService } from '../../core/services/supabase.service';
import { AuthService } from '../../core/services/auth.service';
import Swal from 'sweetalert2';
import { Depense } from '../../core/models/models';
import { DateUtils } from '../../core/utils/date.utils';
import { DepenseSuggestion, DepenseSuggestionUtils } from '../../core/utils/depense-suggestions.utils';

@Component({
  selector: 'app-depenses',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './depenses.component.html',
  styleUrl: './depenses.component.css'
})
export class DepensesComponent implements OnInit {
  depenses$ = new BehaviorSubject<Depense[]>([]);
  loading$ = new BehaviorSubject<boolean>(true);
  totalJour$ = new BehaviorSubject<number>(0);
  toastMessage$ = new BehaviorSubject<{ message: string; type: string } | null>(null);
  
  allDepenses: Depense[] = [];
  selectedDate: string = '';
  showModal = false;
  editMode = false;
  currentPage = 1;
  pageSize = 10;
  totalPages = 1;
  paginatedDepenses$ = new BehaviorSubject<Depense[]>([]);

  @ViewChild('montantInput') montantInput?: ElementRef<HTMLInputElement>;

  categoriesDepense = ['كراء', 'فواتير', 'نقل', 'مشتريات', 'صيانة', 'أخرى'];
  form = { id: '', description: '', montant: 0, categorie: '', date: '' };

  frequentDescriptions: DepenseSuggestion[] = [];
  allSuggestions: DepenseSuggestion[] = [];
  filteredSuggestions: DepenseSuggestion[] = [];
  showDescSuggestions = false;
  lastSuggestedMontant: number | null = null;

  constructor(private supabase: SupabaseService, private auth: AuthService) {}

  ngOnInit() { this.loadData(); }

  async loadData() {
    try {
      this.loading$.next(true);
      const depenses = await this.supabase.getDepenses();
      this.allDepenses = depenses;
      this.buildDescriptionSuggestions();
      if (!this.selectedDate) {
        this.selectedDate = DateUtils.getWorkingDate();
      }
      this.applyFilter();
    } catch (error) {
      this.showToast('خطأ فالتحميل', 'error');
    } finally {
      this.loading$.next(false);
    }
  }

  applyFilter() {
    let filtered = this.allDepenses;
    if (this.selectedDate) {
      filtered = this.allDepenses.filter(d => d.date === this.selectedDate);
    }
    
    this.depenses$.next(filtered);
    const total = filtered.reduce((s: number, d: any) => s + Number(d.montant), 0);
    this.totalJour$.next(total);
    
    this.currentPage = 1;
    this.paginate();
  }

  paginate() {
    const all = this.depenses$.value;
    this.totalPages = Math.max(1, Math.ceil(all.length / this.pageSize));
    const start = (this.currentPage - 1) * this.pageSize;
    this.paginatedDepenses$.next(all.slice(start, start + this.pageSize));
  }
  goToPage(p: number) { this.currentPage = p; this.paginate(); }
  getPages(): number[] { return Array.from({ length: this.totalPages }, (_, i) => i + 1); }

  async openAdd() {
    // Check if register is closed and prompt for mode
    if (DateUtils.isClosed() && !DateUtils.hasChoiceBeenMade()) {
      const result = await Swal.fire({
        title: 'الصندوق مسدود!',
        text: 'الصندوق ديال اليوم تسد. واش بغيتي تقيد هاد المصروف فاليوم لي فات ولا فاليوم الجديد؟',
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
    this.showDescSuggestions = false;
    this.lastSuggestedMontant = null;
    this.form = { id: '', description: '', montant: 0, categorie: '', date: DateUtils.getWorkingDate() };
    this.filterDescriptions();
    this.showModal = true;
  }

  openEdit(d: Depense) {
    this.editMode = true;
    this.showDescSuggestions = false;
    this.lastSuggestedMontant = null;
    this.form = { id: d.id, description: d.description, montant: d.montant, categorie: d.categorie || '', date: d.date };
    this.filterDescriptions();
    this.showModal = true;
  }

  closeModal() {
    this.showDescSuggestions = false;
    this.showModal = false;
  }

  buildDescriptionSuggestions() {
    this.allSuggestions = DepenseSuggestionUtils.buildSuggestions(this.allDepenses);
    this.frequentDescriptions = this.allSuggestions.slice(0, 8);
  }

  onDescriptionFocus() {
    this.filterDescriptions();
    this.showDescSuggestions = this.filteredSuggestions.length > 0;
  }

  onDescriptionInput() {
    this.lastSuggestedMontant = null;
    this.filterDescriptions();
    this.showDescSuggestions = this.filteredSuggestions.length > 0;
  }

  onDescriptionBlur() {
    this.showDescSuggestions = false;
  }

  filterDescriptions() {
    this.filteredSuggestions = DepenseSuggestionUtils.filterSuggestions(this.allSuggestions, this.form.description, 8);
  }

  selectSuggestion(s: DepenseSuggestion) {
    this.form.description = s.description;
    if (s.categorie) {
      this.form.categorie = s.categorie;
    }
    this.lastSuggestedMontant = s.lastMontant > 0 ? s.lastMontant : null;
    this.showDescSuggestions = false;
    setTimeout(() => {
      this.montantInput?.nativeElement?.focus();
    }, 30);
  }

  applyLastMontant() {
    if (this.lastSuggestedMontant && this.lastSuggestedMontant > 0) {
      this.form.montant = this.lastSuggestedMontant;
    }
  }

  async save() {
    const cleanDesc = (this.form.description || '').trim();
    const amount = Number(this.form.montant);
    if (!cleanDesc || !amount || amount <= 0) {
      this.showToast('خصك تدخل الوصف والمبلغ', 'error');
      return;
    }
    try {
      const data = { description: cleanDesc, montant: amount, categorie: this.form.categorie || null, date: this.form.date };
      if (this.editMode) {
        await this.supabase.updateDepense(this.form.id, data);
        this.showToast('تعدل بنجاح ✅', 'success');
      } else {
        const uid = this.auth.currentUser?.id;
        await this.supabase.addDepense(data, uid);
        this.showToast('تزاد بنجاح ✅', 'success');
      }
      this.closeModal();
      await this.loadData();
    } catch (error) {
      this.showToast('وقع مشكل', 'error');
    }
  }

  async delete(d: Depense) {
    const result = await Swal.fire({
      title: 'واش بصح؟',
      text: 'بغيتي تمسح هاد المصروف?',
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
      await this.supabase.deleteDepense(d.id, uid);
      this.showToast('تمسح ✅', 'success');
      await this.loadData();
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
