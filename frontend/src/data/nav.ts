import type { NavKey, Role } from '../types'

export const navItems: { key: NavKey; path: string; label: string }[] = [
  { key: 'dashboard', path: '/', label: 'لوحة التحكم' },
  { key: 'admin_send_notifications', path: '/admin/send-notifications', label: 'إرسال إشعارات' },
  { key: 'patients', path: '/patients', label: 'المرضى' },
  { key: 'laser_create_session', path: '/laser/create-session', label: 'إنشاء جلسة' },
  { key: 'dermatology_create_session', path: '/dermatology/create-session', label: 'إنشاء جلسة' },
  { key: 'dermatology_finance', path: '/dermatology/finance', label: 'مالية' },
  { key: 'appointments_booked', path: '/appointments', label: 'المواعيد المحجوزة' },
  { key: 'reception_appointment', path: '/reception/appointment', label: 'إضافة موعد' },
  { key: 'reception_walk_in_session', path: '/reception/walk-in-session', label: 'إنشاء جلسة بدون موعد' },
  { key: 'reception_solarium', path: '/reception/solarium', label: 'سولاريوم' },
  { key: 'billing_queue', path: '/billing', label: 'التحصيل' },
  { key: 'reception_cash_movement', path: '/reception/cash-movement', label: 'حركة الصندوق' },
  { key: 'reception_daily_inventory', path: '/reception/daily-inventory', label: 'جرد مالي يومي' },
  { key: 'inventory', path: '/inventory', label: 'المستودع' },
  { key: 'admin_users', path: '/admin/users', label: 'المستخدمون' },
  { key: 'admin_doctor_shares', path: '/admin/doctor-shares', label: 'نسب الأطباء' },
  { key: 'admin_skin_procedures', path: '/admin/skin-procedures', label: 'إجراءات البشرة' },
  { key: 'admin_skin_analytics', path: '/admin/skin-analytics', label: 'تقارير البشرة' },
  { key: 'admin_clinic_sessions', path: '/admin/clinic-sessions', label: 'جلسات العيادة' },
  { key: 'admin_dental_clinics', path: '/admin/dental-clinics', label: 'عيادات الأسنان' },
  { key: 'admin_dental_patients', path: '/admin/dental-patients', label: 'مرضى الأسنان' },
  { key: 'admin_dental_labs', path: '/admin/dental-labs', label: 'المخابر' },
  { key: 'admin_dental_chart_marks', path: '/admin/dental-chart-marks', label: 'علامات مخطط الأسنان' },
  { key: 'admin_audit', path: '/admin/audit', label: 'سجل النشاط' },
  { key: 'admin_rooms', path: '/admin/rooms', label: 'الغرف والتخصيص' },
  { key: 'admin_laser', path: '/admin/laser', label: 'ليزر' },
  { key: 'admin_financial_balances', path: '/admin/financial-balances', label: 'ذمم مالية' },
  { key: 'admin_expenses', path: '/admin/expenses', label: 'المصاريف' },
  { key: 'admin_salaries', path: '/admin/salaries', label: 'الرواتب' },
  { key: 'general_finance_dashboard', path: '/admin/finance-dashboard', label: 'لوحة المالية العامة' },
  { key: 'account_password', path: '/account/password', label: 'كلمة المرور' },
]

/** روابط «إنشاء جلسة» للأقسام — لا تُعرض في شريط مدير النظام (تكرار الاسم + غير ضروري للدور) */
const SUPER_ADMIN_HIDDEN_SESSION_KEYS = new Set<NavKey>([
  'laser_create_session',
  'dermatology_create_session',
])

const roleNav: Record<Role, NavKey[]> = {
  super_admin: navItems.filter((n) => !SUPER_ADMIN_HIDDEN_SESSION_KEYS.has(n.key)).map((n) => n.key),
  reception: [
    'dashboard',
    'patients',
    'appointments_booked',
    'reception_appointment',
    'reception_walk_in_session',
    'reception_solarium',
    'billing_queue',
    'reception_cash_movement',
    'reception_daily_inventory',
    'inventory',
    'account_password',
  ],
  laser: ['dashboard', 'appointments_booked', 'laser_create_session', 'account_password'],
  dermatology: [
    'dashboard',
    'patients',
    'appointments_booked',
    'dermatology_create_session',
    'account_password',
  ],
  dermatology_manager: [
    'dashboard',
    'patients',
    'appointments_booked',
    'reception_appointment',
    'dermatology_create_session',
    'dermatology_finance',
    'inventory',
    'account_password',
  ],
  dermatology_assistant_manager: [
    'dashboard',
    'patients',
    'appointments_booked',
    'dermatology_create_session',
    'inventory',
    'admin_expenses',
    'account_password',
  ],
  dental_branch: ['dashboard', 'patients', 'appointments_booked', 'admin_dental_labs', 'account_password'],
  dental_assistant: [
    'dashboard',
    'patients',
    'admin_dental_patients',
    'admin_dental_labs',
    'admin_expenses',
    'inventory',
    'account_password',
  ],
}

export function visibleNavForRole(role: Role) {
  /** مباشرة من القائمة لتفادي أي اختلاف بين roleNav و navItems */
  if (role === 'super_admin') {
    return navItems.filter((n) => !SUPER_ADMIN_HIDDEN_SESSION_KEYS.has(n.key))
  }
  const keysArr = roleNav[role]
  if (!keysArr?.length) return []
  const keys = new Set(keysArr)
  return navItems.filter((n) => keys.has(n.key))
}

export function roleLabel(role: Role): string {
  const map: Record<Role, string> = {
    super_admin: 'مدير النظام',
    reception: 'استقبال',
    laser: 'ليزر',
    dermatology: 'جلدية',
    dermatology_manager: 'مدير قسم الجلدية',
    dermatology_assistant_manager: 'مساعد رئيس قسم الجلدية',
    dental_branch: 'أسنان — فرع',
    dental_assistant: 'مساعدين أسنان',
  }
  return map[role] ?? 'مستخدم'
}

export function canAccessTab(role: Role, tab: 'laser' | 'dermatology' | 'dental'): boolean {
  if (role === 'super_admin') return true
  /** الاستقبال: نظرة عامة + الحساب فقط — بدون تبويبات ليزر/جلدية/أسنان */
  if (role === 'reception') return false
  if (role === 'laser') return tab === 'laser'
  if (role === 'dermatology' || role === 'dermatology_manager' || role === 'dermatology_assistant_manager') {
    return tab === 'dermatology'
  }
  if (role === 'dental_branch' || role === 'dental_assistant') return tab === 'dental'
  return false
}

/** تبويب البشرة في ملف المريض — استقبال + إدارة الجلدية + المدير */
export function canAccessSkinCareTab(role: Role | undefined): boolean {
  if (!role) return false
  if (role === 'super_admin' || role === 'reception') return true
  return (
    role === 'dermatology' ||
    role === 'dermatology_manager' ||
    role === 'dermatology_assistant_manager'
  )
}
