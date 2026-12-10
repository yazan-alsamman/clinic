export type Role =
  | 'super_admin'
  | 'reception'
  | 'laser'
  | 'dermatology'
  | 'dermatology_manager'
  | 'dermatology_assistant_manager'
  | 'dental_branch'
  | 'dental_assistant'

export type NavKey =
  | 'dashboard'
  | 'patients'
  | 'laser_create_session'
  | 'dermatology_create_session'
  | 'dermatology_finance'
  | 'admin_skin_procedures'
  | 'admin_skin_analytics'
  | 'admin_clinic_sessions'
  | 'admin_dental_clinics'
  | 'admin_dental_patients'
  | 'admin_dental_labs'
  | 'admin_dental_chart_marks'
  | 'appointments_booked'
  | 'reception_appointment'
  | 'reception_walk_in_session'
  | 'reception_solarium'
  | 'billing_queue'
  | 'reception_cash_movement'
  | 'reception_daily_inventory'
  | 'inventory'
  | 'admin_users'
  | 'admin_doctor_shares'
  | 'admin_send_notifications'
  | 'admin_audit'
  | 'admin_rooms'
  | 'admin_laser'
  | 'admin_financial_balances'
  | 'admin_expenses'
  | 'admin_salaries'
  | 'general_finance_dashboard'
  | 'account_password'

export interface Patient {
  id: string
  fileNumber: string
  name: string
  dob: string
  marital: string
  occupation: string
  medicalHistory: string
  surgicalHistory: string
  allergies: string
  drugHistory?: string
  pregnancyStatus?: '' | 'pregnant' | 'not_pregnant' | 'planning_pregnancy'
  lactationStatus?: '' | 'lactating' | 'not_lactating'
  previousTreatments?: '' | 'yes' | 'no'
  recentDermTreatments?: '' | 'yes' | 'no'
  isotretinoinHistory?: '' | 'yes' | 'no'
  departments: ('laser' | 'dermatology' | 'dental' | 'solarium' | 'skin')[]
  lastVisit: string
  phone?: string
  /** ذكر / أنثى — فارغ إن لم يُحدَّد */
  gender?: 'male' | 'female' | ''
  outstandingDebtSyp?: number
  outstandingDebtUsd?: number
  prepaidCreditSyp?: number
  prepaidCreditDentalSyp?: number
  paperLaserEntries?: Array<{
    therapist: string
    sessionDate: string
    area: string
    laserType: string
    pw: string
    pulse: string
    shots: string
    notes: string
  }>
  sessionPackages?: Array<{
    id: string
    department: 'laser' | 'solarium'
    title: string
    sessionsCount: number
    packageTotalSyp: number
    listPriceSyp?: number
    discountAmountSyp?: number
    discountPercent?: number
    paidAmountSyp: number
    settlementDeltaSyp: number
    notes: string
    createdAt: string | null
    laserPackageTemplateId?: string
    laserPackageTemplateIds?: string[]
    procedureOptionIds?: string[]
    areaCount?: number
    suspended?: boolean
    /** ليزر: عدد إنقاصات المناطق الفعّالة */
    activeAreaDeductionCount?: number
    sessions: Array<{
      id: string
      label: string
      completedByReception: boolean
      completedAt: string | null
      completedByUserId: string | null
      linkedLaserSessionId: string | null
      linkedBillingItemId: string | null
      areasAdjustedOnly?: boolean
      receptionNote?: string
      packagePartialAreasAcknowledgedByReception?: number
    }>
  }>
  /** ملخص الحساب المالي (لموظفي الاستقبال والإدارة) — نفس خدمة ملف المريض */
  account?: PatientAccountBrief
}

export interface PatientAccountBrief {
  totalSyp: number
  paidSyp: number
  remainingSyp: number
  outstandingDebtUsd: number
  prepaidCreditSyp: number
}

export interface LaserArea {
  id: string
  label: string
  minutes: number
}

export interface LaserCategory {
  id: string
  title: string
  areas: LaserArea[]
}
