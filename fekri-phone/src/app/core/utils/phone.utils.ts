/** Helpers for cleaning Moroccan / international phone numbers for dialing and WhatsApp. */
export class PhoneUtils {
  static cleanDisplay(phone?: string | null): string {
    return (phone || '').trim();
  }

  static toTelHref(phone?: string | null): string {
    const cleaned = (phone || '').replace(/[^\d+]/g, '');
    return cleaned ? `tel:${cleaned}` : '';
  }

  static toWhatsAppUrl(phone?: string | null, message = ''): string {
    let digits = (phone || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('00')) {
      digits = digits.slice(2);
    } else if (digits.startsWith('0')) {
      digits = '212' + digits.slice(1);
    } else if (digits.length === 9 && /^[5-7]/.test(digits)) {
      digits = '212' + digits;
    }
    return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
  }
}
