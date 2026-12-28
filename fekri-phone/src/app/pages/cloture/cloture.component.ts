import { Component, OnInit, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { SupabaseService } from '../../core/services/supabase.service';
import { AuthService } from '../../core/services/auth.service';
import { DateUtils } from '../../core/utils/date.utils';
import Swal from 'sweetalert2';

export interface UnclosedDay {
  date: string;
  label: string;
  caisse: number;
}

@Component({
  selector: 'app-cloture',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './cloture.component.html',
  styleUrl: './cloture.component.css'
})
export class ClotureComponent implements OnInit {
  loading$ = new BehaviorSubject<boolean>(true);
  unclosedLoading$ = new BehaviorSubject<boolean>(true);
  unclosedDays$ = new BehaviorSubject<UnclosedDay[]>([]);
  toastMessage$ = new BehaviorSubject<{ message: string; type: string } | null>(null);

  // Stats
  ventesTotal = 0;
  reparationsTotal = 0;
  avancesTotal = 0;
  depensesTotal = 0;
  montantTheorique = 0;
  ventesCash = 0;
  ventesCredit = 0;
  paiementsTotal = 0;
  creditsCashTotal = 0;

  // Form
  montantReel: number | null = null;
  note = '';
  ecart = 0;
  showResult = false;
  showCaissePopup = false;
  isSubmitting = false;

  // History
  historique: any[] = [];
  showHistorique = false;

  // State
  alreadyClosed = false;
  todayCloture: any = null;
  isInPreviousDayMode = false;
  activeDate = '';

  // Catch-up mode: closing a specific past missed day
  catchUpDate: string | null = null;
  catchUpDateLabel = '';

  constructor(
    private supabase: SupabaseService,
    private auth: AuthService,
    private route: ActivatedRoute,
    private router: Router,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit() {
    // Check if we're in catch-up mode (closing a past missed day)
    this.route.queryParams.subscribe(params => {
      if (params['date']) {
        this.catchUpDate = params['date'];
        this.catchUpDateLabel = new Date(this.catchUpDate + 'T12:00:00').toLocaleDateString('ar-MA', {
          weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
        });
      } else {
        this.catchUpDate = null;
        this.catchUpDateLabel = '';
      }
      this.resetForm();
      this.loadData();
    });
  }

  private resetForm() {
    this.montantReel = null;
    this.note = '';
    this.ecart = 0;
    this.showResult = false;
    this.alreadyClosed = false;
    this.todayCloture = null;
  }

  async loadData() {
    try {
      this.loading$.next(true);
      const today = this.catchUpDate ?? DateUtils.getWorkingDate();
      this.activeDate = today;

      // Single Promise.all — no separate getDailyQuickStats() call
      // to avoid doubling the number of round-trips to Supabase.
      const [ventes, revenus, depenses, avances, paiements, creditsCash, existing, hist] = await Promise.all([
        this.supabase.client.from('ventes').select('montant_total, montant_paye').eq('date', today),
        this.supabase.client.from('revenus_reparation').select('montant').eq('date', today),
        this.supabase.client.from('depenses').select('montant').eq('date', today),
        this.supabase.client.from('avances').select('montant').eq('date', today),
        this.supabase.client.from('credit_paiements').select('montant').eq('date', today),
        this.supabase.client.from('credits').select('montant').eq('date', today).eq('type_credit', 'cash'),
        this.supabase.client.from('clotures_caisse').select('*').eq('date', today).limit(1),
        this.supabase.client.from('clotures_caisse')
          .select('*, profiles!user_id(name)')
          .order('date', { ascending: false })
          .limit(200)
      ]);

      let ventesTotalCash = 0;
      let ventesTotalCredit = 0;

      (ventes.data || []).forEach((v: any) => {
        const montant = Number(v.montant_total || 0);
        const paye = (v.montant_paye !== undefined && v.montant_paye !== null) ? Number(v.montant_paye) : montant;
        ventesTotalCash += paye;
        ventesTotalCredit += (montant - paye);
      });

      this.ventesTotal = (ventes.data || []).reduce((s: number, v: any) => s + Number(v.montant_total || 0), 0);
      this.ventesCash = ventesTotalCash;
      this.ventesCredit = ventesTotalCredit;

      this.reparationsTotal = (revenus.data || []).reduce((s: number, r: any) => s + Number(r.montant || 0), 0);
      this.avancesTotal     = (avances.data || []).reduce((s: number, a: any) => s + Number(a.montant || 0), 0);
      this.depensesTotal    = (depenses.data || []).reduce((s: number, d: any) => s + Number(d.montant || 0), 0);
      this.paiementsTotal   = (paiements.data || []).reduce((s: number, p: any) => s + Number(p.montant || 0), 0);
      this.creditsCashTotal = (creditsCash.data || []).reduce((s: number, c: any) => s + Number(c.montant || 0), 0);

      // Compute caisse directly — no extra network call
      this.montantTheorique =
        ventesTotalCash +
        this.reparationsTotal +
        this.avancesTotal +
        this.paiementsTotal -
        this.depensesTotal -
        this.creditsCashTotal;

      // Already closed?
      this.alreadyClosed = !!(existing.data && existing.data.length > 0);
      if (this.alreadyClosed) {
        this.todayCloture = existing.data![0];
        this.isInPreviousDayMode = DateUtils.isInPreviousDayMode();
      }

      this.historique = hist.data || [];

    } catch (error) {
      console.error('Cloture loadData error:', error);
      this.showToast('خطأ فالتحميل', 'error');
    } finally {
      this.loading$.next(false);
      this.cdr.detectChanges();
    }

    // Load all unclosed days asynchronously so the page renders immediately
    if (!this.catchUpDate) {
      this.loadUnclosedDays();
    } else {
      this.unclosedLoading$.next(false);
    }
  }

  calculateEcart() {
    if (this.montantReel !== null) {
      this.ecart = this.montantReel - this.montantTheorique;
      this.showResult = true;
    }
  }

  async submitCloture() {
    if (this.isSubmitting) return;
    if (this.montantReel === null) {
      this.showToast('خصك تدخل المبلغ اللي لقيتي فالصندوق', 'error');
      return;
    }

    const uid = this.auth.currentUser?.id;
    if (!uid) {
      await Swal.fire({
        title: 'انتهت الجلسة',
        text: 'خصك تعاود تدخل للحساب ديالك قبل ما تسد الصندوق.',
        icon: 'error',
        confirmButtonText: 'حسناً'
      });
      return;
    }

    const ecartType = this.ecart < 0 ? 'نقص ❌' : this.ecart > 0 ? 'زيادة ✅' : 'مقاد 100% ✅';
    const targetDate = this.catchUpDate ?? DateUtils.getWorkingDate();

    const result = await Swal.fire({
      title: 'تأكيد إقفال الصندوق',
      html: `
        <div style="text-align: right; font-size: 15px; line-height: 2;">
          <p>📅 <b>التاريخ:</b> ${targetDate}</p>
          <p>💰 <b>الحساب النظري:</b> ${this.formatMAD(this.montantTheorique)}</p>
          <p>🏦 <b>الفلوس الحقيقية:</b> ${this.formatMAD(this.montantReel)}</p>
          <p>${this.ecart === 0 ? '✅' : '⚠️'} <b>الفرق:</b> ${this.formatMAD(this.ecart)} (${ecartType})</p>
          ${this.note ? `<p>📝 <b>الملاحظة:</b> ${this.note}</p>` : ''}
        </div>
      `,
      icon: this.ecart === 0 ? 'success' : 'warning',
      showCancelButton: true,
      confirmButtonColor: this.ecart === 0 ? '#10b981' : '#f59e0b',
      cancelButtonColor: '#6b7280',
      confirmButtonText: '🔒 سد الصندوق',
      cancelButtonText: 'إلغاء'
    });

    if (!result.isConfirmed) return;

    this.isSubmitting = true;
    this.cdr.detectChanges();

    try {
      // Insert cloture
      const { error } = await this.supabase.client
        .from('clotures_caisse')
        .insert({
          date: targetDate,
          montant_theorique: this.montantTheorique,
          montant_reel: this.montantReel,
          ecart: this.ecart,
          note: this.note || null,
          user_id: uid
        });
      if (error) throw error;

      // Log activity & send Telegram notification
      await this.supabase.logActivity('CLOTURE_CAISSE', {
        date: targetDate,
        montant_theorique: this.montantTheorique,
        montant_reel: this.montantReel,
        ecart: this.ecart,
        note: this.note
      }, uid);

      // Send the daily recap report to Telegram (before switching to next day)
      await this.supabase.sendDailyRecapTelegram(targetDate, {
        montant_theorique: this.montantTheorique,
        montant_reel: this.montantReel!,
        ecart: this.ecart,
        note: this.note || undefined
      });

      // Only mark localStorage as closed if it's the actual working date (not a catch-up)
      if (!this.catchUpDate) {
        DateUtils.setClosed();
      } else {
        // Mark the catch-up date as closed in localStorage too
        localStorage.setItem(`cloture_${this.catchUpDate}`, 'true');
      }

      this.showToast('تم إقفال الصندوق بنجاح ✅', 'success');

      if (this.catchUpDate) {
        const navResult = await Swal.fire({
          title: '✅ تسد بنجاح!',
          html: `
            <div style="text-align:right; direction:rtl; line-height:2; font-size:15px;">
              <p>تسد صندوق <b>${this.catchUpDateLabel}</b> بنجاح! 🎉</p>
              <p style="color:#6b7280; font-size:13px;">تقدر ترجع لصندوق اليوم باش تسد أي نهار آخر مزال ما تسداش.</p>
            </div>
          `,
          icon: 'success',
          showCancelButton: true,
          confirmButtonText: '🔒 رجوع لإقفال الصندوق',
          cancelButtonText: '🏠 الرئيسية',
          confirmButtonColor: '#10b981',
          cancelButtonColor: '#6b7280',
          allowOutsideClick: false
        });
        if (navResult.isConfirmed) {
          this.router.navigate(['/cloture']);
        } else {
          this.router.navigate(['/']);
        }
      } else {
        // Normal flow: reload to refresh all dates
        setTimeout(() => window.location.reload(), 1000);
      }
    } catch (error: any) {
      console.error('submitCloture error:', error);
      await Swal.fire({
        title: 'وقع مشكل فالحفظ ❌',
        text: error?.message || 'تعذر تسجيل إقفال الصندوق. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.',
        icon: 'error',
        confirmButtonText: 'حسناً'
      });
    } finally {
      this.isSubmitting = false;
      this.cdr.detectChanges();
    }
  }

  toggleHistorique() {
    this.showHistorique = !this.showHistorique;
  }

  toggleCaissePopup() {
    this.showCaissePopup = !this.showCaissePopup;
  }

  formatMAD(a: number): string { return Number(a).toLocaleString('ar-MA') + ' د.م'; }

  formatDate(d: string): string {
    return new Date(d).toLocaleDateString('ar-MA', { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric' });
  }

  showToast(msg: string, type: string) {
    this.toastMessage$.next({ message: msg, type });
    setTimeout(() => this.toastMessage$.next(null), 3000);
  }

  async toggleDayMode() {
    if (this.isInPreviousDayMode) {
      DateUtils.clearPreviousDayMode();
    } else {
      const result = await Swal.fire({
        title: 'الرجوع لليوم السابق؟',
        text: 'بينما نتا فاليوم السابق، أي حاجة غاتقيد غاتمشي للحساب ديال هاد النهار لي سديتي.',
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'أيه، نرجع لليوم السابق',
        cancelButtonText: 'لا، خليني فاليوم الجديد',
        confirmButtonColor: '#10b981'
      });
      if (result.isConfirmed) {
        DateUtils.setPreviousDayMode();
      } else {
        return;
      }
    }
    this.isInPreviousDayMode = DateUtils.isInPreviousDayMode();
    this.showToast('تم تغيير وضع التاريخ بنجاح ✅', 'success');
    setTimeout(() => window.location.reload(), 1000);
  }

  private unclosedLoadSeq = 0;

  private normalizeDate(raw: string | null | undefined): string {
    if (!raw) return '';
    const d = raw.trim().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '';
  }

  /** Fetch all rows before a given date using range pagination (bypasses the 1000-row PostgREST cap). */
  private async fetchAllRows(
    table: string,
    columns: string,
    beforeDate: string,
    extraFilter?: (query: any) => any
  ): Promise<any[]> {
    const pageSize = 1000;
    const allRows: any[] = [];
    let from = 0;

    while (true) {
      let query = this.supabase.client
        .from(table)
        .select(columns)
        .lt('date', beforeDate)
        .order('date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, from + pageSize - 1);

      if (extraFilter) {
        query = extraFilter(query);
      }

      const { data, error } = await query;
      if (error) throw error;
      if (!data || data.length === 0) break;

      allRows.push(...data);
      if (data.length < pageSize) break;
      from += pageSize;
    }

    return allRows;
  }

  /** Load ALL past days that had activity but have no cloture record. */
  private async loadUnclosedDays() {
    const seq = ++this.unclosedLoadSeq;
    this.unclosedLoading$.next(true);
    this.cdr.detectChanges();

    try {
      const todayStr = DateUtils.getTodayStr();

      const [closedRows, ventesRows, repRows, depRows, avancesRows, creditsCashRows, paiementsRows] = await Promise.all([
        this.fetchAllRows('clotures_caisse', 'id, date', todayStr),
        this.fetchAllRows('ventes', 'id, date, montant_total, montant_paye', todayStr),
        this.fetchAllRows('revenus_reparation', 'id, date, montant', todayStr),
        this.fetchAllRows('depenses', 'id, date, montant', todayStr),
        this.fetchAllRows('avances', 'id, date, montant', todayStr),
        this.fetchAllRows('credits', 'id, date, montant', todayStr, q => q.eq('type_credit', 'cash')),
        this.fetchAllRows('credit_paiements', 'id, date, montant', todayStr)
      ]);

      if (seq !== this.unclosedLoadSeq) return;

      const closedSet = new Set<string>();
      for (const row of closedRows) {
        const d = this.normalizeDate(row.date);
        if (d) closedSet.add(d);
      }

      const activeDates = new Set<string>();
      const ventesMap = new Map<string, number>();
      for (const v of ventesRows) {
        const d = this.normalizeDate(v.date);
        if (!d) continue;
        activeDates.add(d);
        const total = Number(v.montant_total || 0);
        const paye = (v.montant_paye !== undefined && v.montant_paye !== null) ? Number(v.montant_paye) : total;
        ventesMap.set(d, (ventesMap.get(d) || 0) + paye);
      }

      const sumByDate = (rows: any[]) => {
        const map = new Map<string, number>();
        for (const r of rows) {
          const d = this.normalizeDate(r.date);
          if (!d) continue;
          activeDates.add(d);
          map.set(d, (map.get(d) || 0) + Number(r.montant || 0));
        }
        return map;
      };

      const repMap = sumByDate(repRows);
      const depMap = sumByDate(depRows);
      const avancesMap = sumByDate(avancesRows);
      const creditsMap = sumByDate(creditsCashRows);
      const paiementsMap = sumByDate(paiementsRows);

      const unclosed = Array.from(activeDates)
        .filter(d => d < todayStr && !closedSet.has(d))
        .sort((a, b) => b.localeCompare(a))
        .map(d => {
          const caisse = (ventesMap.get(d) || 0)
            + (repMap.get(d) || 0)
            + (avancesMap.get(d) || 0)
            + (paiementsMap.get(d) || 0)
            - (depMap.get(d) || 0)
            - (creditsMap.get(d) || 0);
          return {
            date: d,
            label: new Date(d + 'T12:00:00').toLocaleDateString('ar-MA', {
              weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
            }),
            caisse
          };
        });

      this.unclosedDays$.next(unclosed);
    } catch (e) {
      if (seq !== this.unclosedLoadSeq) return;
      console.warn('loadUnclosedDays error (non-critical):', e);
      this.unclosedDays$.next([]);
    } finally {
      if (seq === this.unclosedLoadSeq) {
        this.unclosedLoading$.next(false);
        this.cdr.detectChanges();
      }
    }
  }

  goToCatchUp(dateStr: string) {
    this.router.navigate(['/cloture'], { queryParams: { date: dateStr } });
  }
}
