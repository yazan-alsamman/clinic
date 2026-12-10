/** تنسيق مبالغ وأسماء أقسام الحساب المالي (مشترك بين قائمة المرضى وملف المريض وتقارير البشرة) */

export function fmtSyp(n: number | null | undefined) {
  return `${Math.round(Number(n) || 0).toLocaleString('ar-SY')} ل.س`
}

const DEPT_LABEL: Record<string, string> = {
  laser: 'ليزر',
  dermatology: 'جلدية',
  dental: 'أسنان',
  skin: 'بشرة',
  solarium: 'سولاريوم',
}

export function deptLabel(d: string) {
  return DEPT_LABEL[d] || d
}

export function skinStatusLabel(r: { status: string; valueSyp: number; paidSyp: number; remainingSyp: number }) {
  if (r.status === 'free') return 'بدون رسم'
  if (r.status === 'cancelled') return 'ملغاة'
  if (r.valueSyp > 0 && r.remainingSyp <= 0) return 'مسدّدة'
  if (r.paidSyp > 0) return 'مدفوعة جزئياً'
  return r.status === 'pending_payment' ? 'بانتظار التحصيل' : 'غير مسدّدة'
}
