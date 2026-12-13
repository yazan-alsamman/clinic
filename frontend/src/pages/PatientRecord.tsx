import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useClinic } from '../context/ClinicContext'
import { canAccessSkinCareTab, canAccessTab } from '../data/nav'
import { api, ApiError } from '../api/client'
import { LaserAddonServicesList, LaserPackageAreaLedgerCard } from '../components/LaserPackageAreaLedger'
import { useLaserPackageLedger } from '../utils/laserPackageLedger'
import { normalizeDecimalDigits } from '../utils/normalizeDigits'
import {
  PaymentChannelFields,
  usePaymentBankOptions,
  validatePaymentChannelBeforeSubmit,
  type PaymentChannel,
} from '../components/PaymentChannelFields'
import { BillingPaymentModal } from '../components/BillingPaymentModal'
import { PatientDiscountOverview } from '../components/PatientDiscountOverview'
import { computeDiscountPreview, displayPercent, type DiscountMode } from '../utils/discountEntry'
import { DentalOdontogram } from '../components/dental/DentalOdontogram'
import { DentalTreatmentPlan } from '../components/dental/DentalTreatmentPlan'
import { DentalGeneralProcedures } from '../components/dental/DentalGeneralProcedures'
import { DentalOrthodontics } from '../components/dental/DentalOrthodontics'
import { DentalExtraCredit } from '../components/dental/DentalExtraCredit'
import {
  netCollectedSypFromPayment,
  type BillingPaymentRequestBody,
} from '../utils/billingPaymentForm'
import {
  FULL_BODY_BOOKING_LABEL,
  FULL_BODY_SESSION_AREA_COUNT,
  isFullBodyLaserBookingText,
  normalizeLaserBookingText,
  parseBookedLaserAddonSegment,
  splitLaserOfferAreaLabels,
  laserProcedureMatchesRemainingPackageAreas,
} from '../data/laserFullBody'
import { PatientFinancialAccountPanel } from '../components/PatientFinancialAccount'
import { PatientSkinStats } from '../components/PatientSkinStats'
import type { LaserCategory, Patient, Role } from '../types'

type Tab =
  | 'overview'
  | 'account'
  | 'packages'
  | 'debt_settlement'
  | 'financial'
  | 'sessions'
  | 'laser'
  | 'dermatology'
  | 'dental'
  | 'skin_care'

type PendingPackagePayment = {
  kind: 'laser' | 'solarium'
  listDueSyp: number
  subtitle: string
  body: Record<string, unknown>
  onSuccess: () => void
}

const laserTypes = ['Mix', 'Yag', 'Alex'] as const

function parseLaserShotsForPricing(raw: string) {
  const num = Number.parseFloat(normalizeDecimalDigits(raw))
  if (!Number.isFinite(num) || num <= 0) return 0
  return Math.round(num)
}

type ClinicalLaserRow = {
  id: string
  treatmentNumber: number
  createdAt: string
  updatedAt?: string
  laserType: string
  room: string
  status: string
  operatorName: string
  areaIds: string[]
  notes: string
  pw: string
  pulse: string
  shotCount: string
  chargeByPulseCount?: boolean
  costSyp: number
  discountPercent: number
  sessionTypeLabel: string
  billingItemId?: string | null
  billingItemStatus?: string | null
  collectedAmountSyp?: number | null
  manualAreaLabels?: string[]
  isPackageSession?: boolean
  patientPackageId?: string
  patientPackageSessionId?: string
  laserCoverApplied?: boolean
  laserCoverSyp?: number
  /** مناطق الباكج غير الإضافات — لاستكمال جلسة باكج جزئية */
  packageNonAddonLineCount?: number
  lineItems?: Array<{
    procedureOptionId: string
    areaLabel: string
    pw: string
    pulse: string
    shotCount: string
    chargeByPulseCount: boolean
    isAddon: boolean
  }>
  packageAreaBreakdown?: {
    doneAreas: string[]
    remainingAreas: string[]
    remainingProcedureOptionIds?: string[]
    isPartial: boolean
  } | null
}

function formatPackageAreaList(labels: string[]): string {
  if (!labels.length) return '—'
  return labels.join('، ')
}

function PackageSessionAreasBreakdownView({
  breakdown,
  compact,
}: {
  breakdown: NonNullable<ClinicalLaserRow['packageAreaBreakdown']>
  compact?: boolean
}) {
  const fontSize = compact ? '0.8rem' : '0.88rem'
  return (
    <div style={{ display: 'grid', gap: compact ? '0.2rem' : '0.35rem', fontSize, lineHeight: 1.45 }}>
      <div>
        <span style={{ color: 'var(--success)', fontWeight: 600 }}>تمّت في هذه الجلسة: </span>
        <span>{formatPackageAreaList(breakdown.doneAreas)}</span>
      </div>
      {breakdown.remainingAreas.length > 0 ? (
        <div>
          <span style={{ color: 'var(--amber)', fontWeight: 600 }}>متبقية من الباكج: </span>
          <span>{formatPackageAreaList(breakdown.remainingAreas)}</span>
        </div>
      ) : breakdown.isPartial ? null : (
        <div style={{ color: 'var(--text-muted)', fontSize: compact ? '0.75rem' : '0.82rem' }}>
          اكتملت كل مناطق الباكج في هذه الجلسة.
        </div>
      )}
    </div>
  )
}

type ClinicalDermRow = {
  id: string
  businessDate: string
  areaTreatment: string
  sessionType: string
  costSyp: number
  discountPercent: number
  providerName: string
  notes: string
  createdAt: string
}

type DermatologyMaterialOption = {
  id: string
  sku: string
  name: string
  department: 'laser' | 'dermatology' | 'dermatology_private' | 'dental' | 'skin' | 'solarium'
  unit: string
  quantity: number
  unitCost: number
  /** تكلفة الوحدة بالدولار عندما لا يُستخدم سعر الليرة */
  unitCostUsd?: number
  active: boolean
}

type DermatologySelectedMaterial = {
  inventoryItemId: string
  quantity: string
}

type LaserProcedureItem = {
  id: string
  code: string
  name: string
  groupId: string
  groupTitle: string
  kind: 'area' | 'offer'
  priceSyp: number
  priceMaleSyp: number
  priceFemaleSyp: number
  areaCount: number
  active: boolean
  sortOrder: number
}

type LaserProcedureGroup = {
  id: string
  title: string
  items: LaserProcedureItem[]
}

type LaserSessionLineInput = {
  rowId: string
  procedureOptionId: string
  optionInstance: number
  areaLabel: string
  pw: string
  pulse: string
  shotCount: string
  chargeByPulseCount: boolean
  isAddon: boolean
}

function resolveLaserItemPriceByPatientGender(
  item: Pick<LaserProcedureItem, 'priceSyp' | 'priceMaleSyp' | 'priceFemaleSyp'>,
  patientGender: '' | 'male' | 'female',
) {
  const male = Number(item.priceMaleSyp ?? item.priceSyp) || 0
  const female = Number(item.priceFemaleSyp ?? item.priceSyp) || 0
  if (patientGender === 'male') return male
  if (patientGender === 'female') return female
  return female || male
}

function createLaserLineRow(partial?: Partial<LaserSessionLineInput>): LaserSessionLineInput {
  return {
    rowId: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    procedureOptionId: '',
    optionInstance: 1,
    areaLabel: '',
    pw: '',
    pulse: '',
    shotCount: '',
    chargeByPulseCount: false,
    isAddon: false,
    ...partial,
  }
}

type DermatologySessionRow = {
  id: string
  businessDate: string
  department: string
  procedureDescription: string
  sessionFeeSyp: number
  materialCostSypTotal: number
  materialChargeSypTotal: number
  amountDueSyp: number
  listAmountDueSyp?: number
  discountPercent?: number
  effectiveAmountDueSyp?: number
  billingStatus: string
  providerName: string
  providerUserId?: string
  notes: string
  createdAt: string
  createdByReceptionUserId?: string | null
  isPackagePrepaid?: boolean
  materials: Array<{
    inventoryItemId?: string
    sku?: string
    name: string
    quantity: number
    unit?: string
    unitCostSyp?: number
    lineCostSyp?: number
    chargedUnitPriceSyp?: number
    lineChargeSyp?: number
  }>
}

function ClinicalSessionNotesBlock({ notes, label = 'ملاحظات الأخصائي' }: { notes?: string; label?: string }) {
  const text = String(notes || '').trim()
  if (!text) return null
  return (
    <div style={{ marginTop: '0.55rem' }}>
      <p style={{ margin: '0 0 0.3rem', fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-muted)' }}>
        {label}
      </p>
      <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text)', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
        {text}
      </p>
    </div>
  )
}

function ClinicalSessionDetailExtras({
  session,
  showMaterials = true,
}: {
  session: DermatologySessionRow
  showMaterials?: boolean
}) {
  const hasMaterials = showMaterials && (session.materials?.length ?? 0) > 0
  const hasNotes = Boolean(String(session.notes || '').trim())
  if (!hasMaterials && !hasNotes) return null
  return (
    <div
      style={{
        marginTop: '0.65rem',
        paddingTop: '0.65rem',
        borderTop: '1px dashed var(--border)',
      }}
    >
      {hasMaterials ? (
        <DermatologySessionMaterialsDetail
          materials={session.materials}
          materialCostSypTotal={session.materialCostSypTotal}
        />
      ) : null}
      <ClinicalSessionNotesBlock notes={session.notes} />
    </div>
  )
}

function DermatologySessionMaterialsDetail({
  materials,
  materialCostSypTotal,
}: {
  materials: DermatologySessionRow['materials']
  materialCostSypTotal?: number
}) {
  if (!materials?.length) {
    return (
      <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>لا توجد مواد مستخدمة مسجّلة في هذه الجلسة.</p>
    )
  }
  return (
    <div>
      <p style={{ margin: '0 0 0.45rem', fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-muted)' }}>
        المواد والعيارات المستخدمة
      </p>
      <div className="table-wrap">
        <table className="data-table" style={{ fontSize: '0.84rem' }}>
          <thead>
            <tr>
              <th>المادة</th>
              <th>الكمية / العيار</th>
              <th>الوحدة</th>
              <th>تكلفة السطر (ل.س)</th>
            </tr>
          </thead>
          <tbody>
            {materials.map((m, idx) => (
              <tr key={`${m.inventoryItemId || m.name}-${idx}`}>
                <td>
                  <strong>{m.name || '—'}</strong>
                  {m.sku ? (
                    <span style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)' }} dir="ltr">
                      {m.sku}
                    </span>
                  ) : null}
                </td>
                <td style={{ fontVariantNumeric: 'tabular-nums' }}>{m.quantity}</td>
                <td>{m.unit || 'وحدة'}</td>
                <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {Math.round(Number(m.lineCostSyp) || 0).toLocaleString('ar-SY')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {materialCostSypTotal != null && materialCostSypTotal > 0 ? (
        <p style={{ margin: '0.45rem 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
          إجمالي تكلفة المواد:{' '}
          <strong style={{ color: 'var(--text)' }}>
            {Math.round(materialCostSypTotal).toLocaleString('ar-SY')} ل.س
          </strong>
        </p>
      ) : null}
    </div>
  )
}

type PatientPackageSession = {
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
}

type PatientPackage = {
  id: string
  department: 'laser' | 'solarium'
  title: string
  sessionsCount: number
  packageTotalSyp: number
  /** السعر قبل الخصم (0 في الباكجات القديمة) */
  listPriceSyp?: number
  discountAmountSyp?: number
  discountPercent?: number
  paidAmountSyp: number
  settlementDeltaSyp: number
  notes: string
  createdAt: string | null
  sessions: PatientPackageSession[]
  laserPackageTemplateId?: string
  laserPackageTemplateIds?: string[]
  procedureOptionIds?: string[]
  areaCount?: number
  suspended?: boolean
  activeAreaDeductionCount?: number
}

type LaserPackageTemplateListItem = {
  id: string
  name: string
  procedureOptionIds: string[]
  areaCount: number
  listPriceSyp: number
  active: boolean
}

function patientPackageHasUsedSession(pkg: PatientPackage): boolean {
  if ((pkg.activeAreaDeductionCount ?? 0) > 0) return true
  return (pkg.sessions || []).some(
    (s) =>
      s.completedByReception ||
      Boolean(s.linkedLaserSessionId) ||
      Boolean(s.areasAdjustedOnly) ||
      (s.packagePartialAreasAcknowledgedByReception ?? 0) > 0,
  )
}

function clinicalDeptLabelAr(d: string) {
  const m: Record<string, string> = {
    laser: 'ليزر',
    dermatology: 'جلدية',
    dental: 'أسنان',
    solarium: 'سولاريوم',
    skin: 'بشرة',
  }
  return m[d] || d
}

function inventoryDepartmentsQueryForClinicalDept(dept: string) {
  if (dept === 'laser') return 'laser'
  if (dept === 'dental') return 'dental'
  if (dept === 'skin') return 'skin'
  if (dept === 'dermatology') return 'dermatology,skin,solarium'
  if (dept === 'solarium') return 'solarium,skin'
  return 'dermatology,skin,solarium'
}

function canEditClinicalSessionRow(me: { id?: string; role?: Role }, row: DermatologySessionRow) {
  if (!me.id || !me.role) return false
  if (me.role === 'super_admin' || me.role === 'reception') return true
  return row.providerUserId === me.id
}

type ClinicalApptRow = {
  id: string
  businessDate: string
  time: string
  endTime: string
  providerName: string
  procedureType: string
}

const laserStatusAr: Record<string, string> = {
  scheduled: 'مجدولة',
  in_progress: 'قيد التنفيذ',
  completed_pending_collection: 'تمت بدون تحصيل',
  completed: 'مكتمل',
}

function formatLaserCollectedSyp(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount) || amount <= 0) return '—'
  return `${Math.round(Number(amount)).toLocaleString('ar-SY')} ل.س`
}

function formatClinicDate(iso: string | undefined) {
  if (!iso) return '—'
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    return d.toLocaleString('ar-SY', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

type ClinicalDentalSummary = {
  status: 'draft' | 'approved'
  notes?: string
  items: { label?: string; note?: string; tooth?: number }[]
  approvedAt?: string | null
} | null

function showOverviewAppointments(r: Role | undefined) {
  return (
    r === 'super_admin' ||
    r === 'reception' ||
    r === 'dermatology' ||
    r === 'dermatology_manager' ||
    r === 'dermatology_assistant_manager'
  )
}

function showOverviewLaser(r: Role | undefined) {
  return r === 'super_admin' || r === 'reception' || r === 'laser'
}

function showOverviewDerm(r: Role | undefined) {
  return (
    r === 'super_admin' ||
    r === 'reception' ||
    r === 'dermatology' ||
    r === 'dermatology_manager' ||
    r === 'dermatology_assistant_manager'
  )
}

function showOverviewDentalSummary(r: Role | undefined) {
  return r === 'super_admin' || r === 'reception' || r === 'dental_assistant'
}

function clinicalHistoryIntro(r: Role | undefined): string {
  if (r === 'laser') return 'جلسات الليزر المسجّلة لهذا المريض.'
  if (r === 'dermatology')
    return 'مواعيدك وإجراءاتك الجلدية المسجّلة لهذا المريض (حسب اسمك كمقدّم في النظام).'
  if (r === 'dermatology_manager' || r === 'dermatology_assistant_manager')
    return 'عرض المواعيد وإجراءات الجلدية لهذا المريض ضمن صلاحيات إدارة القسم.'
  if (r === 'dental_branch' || r === 'dental_assistant')
    return 'مواعيد الأسنان وملخص خطة الأسنان لهذا المريض.'
  return 'مواعيد محجوزة، جلسات ليزر، إجراءات جلدية، وخطة أسنان إن وُجدت.'
}

function resolveLaserAreaLabels(ids: string[], catalog: LaserCategory[]): string {
  if (!ids.length) return '—'
  const m = new Map<string, string>()
  for (const c of catalog) {
    for (const a of c.areas) m.set(a.id, a.label)
  }
  return ids.map((id) => m.get(id) ?? id).join(' — ')
}

function resolveLaserAreasDisplay(
  ids: string[],
  manual: string[] | undefined,
  catalog: LaserCategory[],
): string {
  const cat = resolveLaserAreaLabels(ids, catalog)
  const man = (manual ?? []).filter(Boolean).join(' — ')
  if (cat !== '—' && man) return `${cat} — ${man}`
  if (man) return man
  return cat
}

const GENDER_LABELS: Record<'male' | 'female' | '', string> = {
  '': 'غير محدد',
  male: 'ذكر',
  female: 'أنثى',
}

const YES_NO_LABELS: Record<'' | 'yes' | 'no', string> = {
  '': 'غير محدد',
  yes: 'نعم',
  no: 'لا',
}

const PREGNANCY_LABELS: Record<'' | 'pregnant' | 'not_pregnant' | 'planning_pregnancy', string> = {
  '': 'غير محدد',
  pregnant: 'حامل',
  not_pregnant: 'غير حامل',
  planning_pregnancy: 'تخطط للحمل',
}

const LACTATION_LABELS: Record<'' | 'lactating' | 'not_lactating', string> = {
  '': 'غير محدد',
  lactating: 'مرضع',
  not_lactating: 'غير مرضع',
}

function isFemaleMarried(gender: '' | 'male' | 'female' | undefined, marital: string | undefined): boolean {
  if (gender !== 'female') return false
  const m = String(marital || '')
    .trim()
    .toLowerCase()
  return ['متزوجة', 'متزوج', 'married'].includes(m)
}

type ClinicalHistorySnapshot = {
  laserSessions: ClinicalLaserRow[]
  dermatologyVisits: ClinicalDermRow[]
  appointments: ClinicalApptRow[]
  dentalPlan: ClinicalDentalSummary
}

function escapeHtmlPdf(text: string): string {
  const el = document.createElement('div')
  el.textContent = text
  return el.innerHTML
}

function buildPatientRecordPrintHtml(opts: {
  patient: Patient
  clinicalHistory: ClinicalHistorySnapshot | null
  laserCatalog: LaserCategory[]
  role: Role | undefined
  exporterName?: string
  exportedAtLabel: string
}): string {
  const { patient, clinicalHistory, laserCatalog, role, exporterName, exportedAtLabel } = opts
  const g =
    patient.gender === 'male' || patient.gender === 'female' ? patient.gender : ('' as const)
  const genderLabel = GENDER_LABELS[g]

  const demographicsRows = `
    <tr><th>رقم الإضبارة</th><td>${escapeHtmlPdf(patient.fileNumber || '—')}</td></tr>
    <tr><th>الاسم الكامل</th><td>${escapeHtmlPdf(patient.name)}</td></tr>
    <tr><th>تاريخ الميلاد</th><td>${escapeHtmlPdf(patient.dob?.trim() ? patient.dob : '—')}</td></tr>
    <tr><th>الحالة الاجتماعية</th><td>${escapeHtmlPdf(patient.marital?.trim() ? patient.marital : '—')}</td></tr>
    <tr><th>المهنة</th><td>${escapeHtmlPdf(patient.occupation?.trim() ? patient.occupation : '—')}</td></tr>
    <tr><th>الهاتف</th><td dir="ltr" style="text-align:right">${escapeHtmlPdf(patient.phone?.trim() ? patient.phone : '—')}</td></tr>
    <tr><th>الجنس</th><td>${escapeHtmlPdf(genderLabel)}</td></tr>
  `
  const femaleMarried = isFemaleMarried(g, patient.marital)
  const pregnancyLabel = PREGNANCY_LABELS[
    patient.pregnancyStatus === 'pregnant' ||
    patient.pregnancyStatus === 'not_pregnant' ||
    patient.pregnancyStatus === 'planning_pregnancy'
      ? patient.pregnancyStatus
      : ''
  ]
  const lactationLabel = LACTATION_LABELS[
    patient.lactationStatus === 'lactating' || patient.lactationStatus === 'not_lactating'
      ? patient.lactationStatus
      : ''
  ]
  const previousTreatmentsLabel = YES_NO_LABELS[
    patient.previousTreatments === 'yes' || patient.previousTreatments === 'no' ? patient.previousTreatments : ''
  ]
  const recentDermTreatmentsLabel = YES_NO_LABELS[
    patient.recentDermTreatments === 'yes' || patient.recentDermTreatments === 'no'
      ? patient.recentDermTreatments
      : ''
  ]
  const isotretinoinHistoryLabel = YES_NO_LABELS[
    patient.isotretinoinHistory === 'yes' || patient.isotretinoinHistory === 'no' ? patient.isotretinoinHistory : ''
  ]

  const historyBlock = `
    <h2>التاريخ الطبي العام</h2>
    <table>
      <tr><th style="width:28%">سوابق مرضية</th><td>${escapeHtmlPdf(patient.medicalHistory?.trim() ? patient.medicalHistory : '—')}</td></tr>
      <tr><th>سوابق جراحية</th><td>${escapeHtmlPdf(patient.surgicalHistory?.trim() ? patient.surgicalHistory : '—')}</td></tr>
      <tr><th>تحسس</th><td>${escapeHtmlPdf(patient.allergies?.trim() ? patient.allergies : '—')}</td></tr>
      <tr><th>سوابق دوائية</th><td>${escapeHtmlPdf(patient.drugHistory?.trim() ? patient.drugHistory : '—')}</td></tr>
      <tr><th>هل يوجد معالجات سابقة؟</th><td>${escapeHtmlPdf(previousTreatmentsLabel)}</td></tr>
      <tr><th>علاجات جلدية قريبة</th><td>${escapeHtmlPdf(recentDermTreatmentsLabel)}</td></tr>
      <tr><th>قصة علاج بالريتان</th><td>${escapeHtmlPdf(isotretinoinHistoryLabel)}</td></tr>
      ${
        femaleMarried
          ? `<tr><th>الحمل</th><td>${escapeHtmlPdf(pregnancyLabel)}</td></tr><tr><th>الإرضاع</th><td>${escapeHtmlPdf(lactationLabel)}</td></tr>`
          : ''
      }
    </table>
  `

  let clinicalBlock = ''
  if (!clinicalHistory) {
    clinicalBlock = `<p class="note">لم يُحمَّل السجل السريري (مواعيد، ليزر، جلدية، أسنان) أو تعذر جلبه.</p>`
  } else {
    const parts: string[] = []

    if (showOverviewAppointments(role)) {
      const rows =
        clinicalHistory.appointments.length === 0
          ? '<tr><td colspan="4" class="muted">لا مواعيد في النطاق المعروض.</td></tr>'
          : clinicalHistory.appointments
              .map(
                (a) =>
                  `<tr><td>${escapeHtmlPdf(a.businessDate)}</td><td>${escapeHtmlPdf(a.providerName)}</td><td>${escapeHtmlPdf(a.procedureType || '—')}</td><td>${escapeHtmlPdf(a.time + (a.endTime ? ` — ${a.endTime}` : ''))}</td></tr>`,
              )
              .join('')
      parts.push(
        `<h2>المواعيد المحجوزة</h2><table><thead><tr><th>التاريخ</th><th>المقدّم</th><th>نوع الإجراء</th><th>الوقت</th></tr></thead><tbody>${rows}</tbody></table>`,
      )
    }

    if (showOverviewLaser(role)) {
      const rows =
        clinicalHistory.laserSessions.length === 0
          ? '<tr><td colspan="8" class="muted">لا جلسات ليزر مسجّلة.</td></tr>'
          : clinicalHistory.laserSessions
              .map((s) => {
                const areas = s.packageAreaBreakdown
                  ? `تمّت: ${s.packageAreaBreakdown.doneAreas.join('، ') || '—'} — متبقية: ${s.packageAreaBreakdown.remainingAreas.join('، ') || '—'}`
                  : resolveLaserAreasDisplay(
                      s.areaIds ?? [],
                      s.manualAreaLabels,
                      laserCatalog,
                    )
                return `<tr>
                  <td>${s.treatmentNumber}</td>
                  <td>${escapeHtmlPdf(formatClinicDate(s.createdAt))}</td>
                  <td>${escapeHtmlPdf(`${s.laserType} — غرفة ${s.room}`)}</td>
                  <td>${escapeHtmlPdf(laserStatusAr[s.status] ?? s.status)}</td>
                  <td>${escapeHtmlPdf(s.operatorName)}</td>
                  <td>${escapeHtmlPdf(areas)}</td>
                  <td>${escapeHtmlPdf(formatLaserCollectedSyp(s.collectedAmountSyp ?? null))}</td>
                  <td>${escapeHtmlPdf(s.notes?.trim() || '—')}</td>
                </tr>`
              })
              .join('')
      parts.push(
        `<h2>جلسات الليزر</h2><table><thead><tr><th>رقم المعالجة</th><th>التاريخ والوقت</th><th>النوع / الغرفة</th><th>الحالة</th><th>المعالج</th><th>المناطق</th><th>التحصيل</th><th>ملاحظات</th></tr></thead><tbody>${rows}</tbody></table>`,
      )
    }

    if (showOverviewDerm(role)) {
      const rows =
        clinicalHistory.dermatologyVisits.length === 0
          ? '<tr><td colspan="7" class="muted">لا معاينات جلدية في النطاق المعروض.</td></tr>'
          : clinicalHistory.dermatologyVisits
              .map(
                (v) =>
                  `<tr><td>${escapeHtmlPdf(v.businessDate)}</td><td>${escapeHtmlPdf(v.sessionType || '—')}</td><td>${escapeHtmlPdf(v.areaTreatment || '—')}</td><td>${escapeHtmlPdf(v.providerName)}</td><td>${v.costSyp}</td><td>${v.discountPercent}%</td><td>${escapeHtmlPdf(v.notes?.trim() || '—')}</td></tr>`,
              )
              .join('')
      parts.push(
        `<h2>معاينات وإجراءات الجلدية</h2><table><thead><tr><th>يوم العمل</th><th>نوع الجلسة</th><th>المنطقة / المعالجة</th><th>المقدّم</th><th>الكلفة (ل.س)</th><th>الحسم</th><th>ملاحظات</th></tr></thead><tbody>${rows}</tbody></table>`,
      )
    }

    if (showOverviewDentalSummary(role)) {
      const dp = clinicalHistory.dentalPlan
      let inner = '<p class="muted">لا خطة أسنان مسجّلة لهذا المريض.</p>'
      if (dp) {
        const status = dp.status === 'approved' ? 'معتمدة' : 'مسودّة'
        const approved = dp.approvedAt ? ` — ${escapeHtmlPdf(formatClinicDate(dp.approvedAt))}` : ''
        const notesHtml = dp.notes?.trim()
          ? `<p style="white-space:pre-wrap">${escapeHtmlPdf(dp.notes.trim())}</p>`
          : ''
        const items =
          dp.items?.length ?
            `<ul>${dp.items.map((it) => `<li>${escapeHtmlPdf(it.label || it.note || `سن ${it.tooth ?? '—'}`)}</li>`).join('')}</ul>`
          : notesHtml
            ? ''
            : '<p class="muted">لا بنود في الخطة.</p>'
        inner = `<p><strong>الحالة:</strong> ${status}${approved}</p>${notesHtml}${items}`
      }
      parts.push(`<h2>خطة الأسنان (ملخص)</h2>${inner}`)
    }

    clinicalBlock = `<h2 style="margin-top:1.25rem">سجل الجلسات والمعاينات والمواعيد</h2>${parts.join('')}`
  }

  const meta = [
    escapeHtmlPdf(exportedAtLabel),
    exporterName ? `المصدِّر: ${escapeHtmlPdf(exporterName)}` : '',
  ]
    .filter(Boolean)
    .join(' — ')

  return `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="utf-8"/>
  <title>ملف المريض — ${escapeHtmlPdf(patient.name)}</title>
  <style>
    body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 16px; font-size: 12px; color: #111; }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    h2 { font-size: 1rem; margin: 1rem 0 0.5rem; }
    .meta { font-size: 0.85rem; color: #444; margin-bottom: 12px; }
    table { border-collapse: collapse; width: 100%; margin-bottom: 10px; }
    th, td { border: 1px solid #333; padding: 6px 8px; text-align: right; vertical-align: top; }
    th { background: #eee; }
    .note { color: #666; font-size: 0.9rem; }
    .muted { color: #666; }
  </style>
</head>
<body>
  <h1>ملف المريض</h1>
  <div class="meta">${meta}</div>
  <h2>البيانات الشخصية</h2>
  <table><tbody>${demographicsRows}</tbody></table>
  ${historyBlock}
  ${clinicalBlock}
</body>
</html>`
}

function openHtmlPrintWindow(html: string) {
  const w = window.open('', '_blank')
  if (!w) return
  w.document.open()
  w.document.write(html)
  w.document.close()
  w.focus()
  setTimeout(() => {
    w.print()
    w.close()
  }, 300)
}

export function PatientRecord() {
  const { id } = useParams()
  const [searchParams] = useSearchParams()
  const { user } = useAuth()
  const { businessDate: clinicBusinessDate, dayActive: clinicDayActive, usdSypRate } = useClinic()
  const role = user?.role as Role | undefined
  const canUsePaymentChannels = role === 'super_admin' || role === 'reception'
  const { banks: paymentBanks, loading: paymentBanksLoading } = usePaymentBankOptions(canUsePaymentChannels)
  const [patient, setPatient] = useState<Patient | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const [tab, setTab] = useState<Tab>(() => (user?.role === 'dental_branch' ? 'dental' : 'overview'))
  useEffect(() => {
    let requested = searchParams.get('tab')
    if (requested === 'solarium') requested = 'skin_care'
    if (user?.role === 'dental_branch') {
      setTab('dental')
      return
    }
    if (!requested) return
    const allowed: Tab[] = [
      'overview',
      'account',
      'packages',
      'debt_settlement',
      'financial',
      'sessions',
      'laser',
      'dermatology',
      'dental',
      'skin_care',
    ]
    if (allowed.includes(requested as Tab)) {
      setTab(requested as Tab)
    }
  }, [searchParams, user?.role])

  const [laserType, setLaserType] = useState<(typeof laserTypes)[number]>('Mix')
  const [laserCatalog, setLaserCatalog] = useState<LaserCategory[]>([])
  const [laserProcedureGroups, setLaserProcedureGroups] = useState<LaserProcedureGroup[]>([])
  const [laserProcedureLoading, setLaserProcedureLoading] = useState(false)
  const [laserProcedureErr, setLaserProcedureErr] = useState('')
  const [selectedLaserItemIds, setSelectedLaserItemIds] = useState<string[]>([])
  /** مناطق/عروض خارج الباكج — تُحسب على المريض فقط */
  const [selectedLaserAddonItemIds, setSelectedLaserAddonItemIds] = useState<string[]>([])
  const bookedLaserProcedureText = (searchParams.get('laserProc') || '').trim()
  const bookedLaserIsFullBody = useMemo(
    () => isFullBodyLaserBookingText(bookedLaserProcedureText),
    [bookedLaserProcedureText],
  )
  const bookedLaserSlotId = (searchParams.get('laserSlotId') || '').trim()
  /** من جدول المواعيد — يحدد إن كان الحجز كجلسة ضمن الباكج */
  const bookedLaserSlotPkgMode = (searchParams.get('laserSlotPkgMode') || '').trim()
  const bookedLaserPkgId = (searchParams.get('laserPkgId') || '').trim()
  const bookedLaserPkgIds = useMemo(() => {
    const raw = (searchParams.get('laserPkgIds') || '').trim()
    const many = raw
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    if (many.length) return [...new Set(many)]
    return bookedLaserPkgId ? [bookedLaserPkgId] : []
  }, [searchParams, bookedLaserPkgId])
  /** معرّفات المناطق خارج الباكج من الحجز (موثوقة أكثر من نص procedureType) */
  const bookedLaserAddonIdsFromQuery = useMemo(() => {
    const raw = (searchParams.get('laserAddonIds') || '').trim()
    if (!raw) return [] as string[]
    return [...new Set(raw.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean))]
  }, [searchParams])
  const bookedDermProcedureText = (searchParams.get('dermProc') || '').trim()
  const bookedDermSlotId = (searchParams.get('dermSlotId') || '').trim()
  const roomFromQuery = String(searchParams.get('laserRoom') || '').trim()
  const room: '1' | '2' = roomFromQuery === '2' ? '2' : '1'
  const [laserAreaModalOpen, setLaserAreaModalOpen] = useState(false)
  const [laserLineItems, setLaserLineItems] = useState<LaserSessionLineInput[]>([])
  /** يمنع إعادة تعبئة أسطر الباكج تلقائياً بعد حفظ جلسة لنفس الموعد */
  const laserPkgPrefillBlockedKeyRef = useRef('')
  /** يتخطى مزامنة أسطر الجدول مرة واحدة بعد تحميل جلسة باكج جزئية من الخادم */
  const laserPackageSkipLineAutosyncOnceRef = useRef(false)
  /** يمنع تكرار تعبئة جلسة الباكج الجزئية عند نفس نسخة البيانات */
  const laserPartialPrefillKeyRef = useRef('')
  const [laserPricePerPulseSyp, setLaserPricePerPulseSyp] = useState(0)
  /** سعر «كفر ليزر» كما يحدده المدير في إعدادات الليزر */
  const [laserCoverPriceSyp, setLaserCoverPriceSyp] = useState(0)
  const [laserCoverSelected, setLaserCoverSelected] = useState(false)
  const [laserNotes, setLaserNotes] = useState('')
  const [nextTreatmentHint, setNextTreatmentHint] = useState('—')
  const [savingLaser, setSavingLaser] = useState(false)
  const [laserSessionErr, setLaserSessionErr] = useState('')
  const [laserSessionOk, setLaserSessionOk] = useState('')
  const [dermProcedureDescription, setDermProcedureDescription] = useState('')
  const [dermSessionNotes, setDermSessionNotes] = useState('')
  const [clinicalSessionDetail, setClinicalSessionDetail] = useState<DermatologySessionRow | null>(null)
  const [dermFeeCurrency, setDermFeeCurrency] = useState<'SYP' | 'USD'>('SYP')
  const [dermSessionFeeSyp, setDermSessionFeeSyp] = useState('')
  const [dermSessionFeeUsd, setDermSessionFeeUsd] = useState('')
  const [dermDiscountPercent, setDermDiscountPercent] = useState('')
  /** خصم الجلدية: نسبة أو مبلغ ثابت (المبلغ بالليرة فقط) */
  const [dermDiscountMode, setDermDiscountMode] = useState<DiscountMode>('percent')
  const [dermMaterialsCatalog, setDermMaterialsCatalog] = useState<DermatologyMaterialOption[]>([])
  const [dermSelectedMaterials, setDermSelectedMaterials] = useState<DermatologySelectedMaterial[]>([])
  const [dermSaving, setDermSaving] = useState(false)
  const [dermErr, setDermErr] = useState('')
  const [dermOk, setDermOk] = useState('')
  const [dermSessions, setDermSessions] = useState<DermatologySessionRow[]>([])
  const [dermSessionsLoading, setDermSessionsLoading] = useState(false)
  const [recvAllSessions, setRecvAllSessions] = useState<DermatologySessionRow[]>([])
  const [laserClinSessions, setLaserClinSessions] = useState<DermatologySessionRow[]>([])
  const [solSessions, setSolSessions] = useState<DermatologySessionRow[]>([])
  const [recvDept, setRecvDept] = useState<'laser' | 'dermatology' | 'dental'>('dermatology')
  const [recvProviders, setRecvProviders] = useState<{ id: string; name: string }[]>([])
  const [recvProviderId, setRecvProviderId] = useState('')
  const [recvFeeSyp, setRecvFeeSyp] = useState('')
  const [recvSaving, setRecvSaving] = useState(false)
  const [recvErr, setRecvErr] = useState('')
  const [recvOk, setRecvOk] = useState('')
  const [sessionEditOpen, setSessionEditOpen] = useState(false)
  const [sessionEditId, setSessionEditId] = useState<string | null>(null)
  const [sessionEditDept, setSessionEditDept] = useState('')
  const [sessionEditProc, setSessionEditProc] = useState('')
  const [sessionEditNotes, setSessionEditNotes] = useState('')
  const [sessionEditCatalog, setSessionEditCatalog] = useState<DermatologyMaterialOption[]>([])
  const [sessionEditSelected, setSessionEditSelected] = useState<DermatologySelectedMaterial[]>([])
  const [sessionEditExistingMaterials, setSessionEditExistingMaterials] = useState<DermatologySessionRow['materials']>([])
  const [sessionEditSaving, setSessionEditSaving] = useState(false)
  const [sessionEditErr, setSessionEditErr] = useState('')
  const [sessionDeleteId, setSessionDeleteId] = useState<string | null>(null)
  const [sessionDeleteErr, setSessionDeleteErr] = useState('')
  const [clinicalHistory, setClinicalHistory] = useState<{
    laserSessions: ClinicalLaserRow[]
    dermatologyVisits: ClinicalDermRow[]
    appointments: ClinicalApptRow[]
    dentalPlan: ClinicalDentalSummary
  } | null>(null)
  const [clinicalHistoryErr, setClinicalHistoryErr] = useState('')
  const [clinicalHistoryLoading, setClinicalHistoryLoading] = useState(false)
  type PortalAccountDto = {
    hasPortal: boolean
    username: string
    portalEnabled: boolean
    mustChangePassword: boolean
    lastLoginAt: string | null
  }
  const [portalAccount, setPortalAccount] = useState<PortalAccountDto | null>(null)
  const [portalAccountLoading, setPortalAccountLoading] = useState(false)
  const [portalAccountErr, setPortalAccountErr] = useState('')
  const [portalRevealCreds, setPortalRevealCreds] = useState<{ username: string; password: string } | null>(
    null,
  )
  const [portalActionBusy, setPortalActionBusy] = useState(false)
  type FinancialEntry = {
    id: string
    billingItemId: string
    businessDate: string
    procedureLabel: string
    amountDueSyp: number
    appliedAmountSyp: number
    receivedAmountSyp: number
    settlementDeltaSyp: number
    settlementType: 'exact' | 'debt' | 'credit' | string
    method: string
    receivedAt: string | null
    receivedByName: string
  }
  const [financialEntries, setFinancialEntries] = useState<FinancialEntry[]>([])
  const [financialLoading, setFinancialLoading] = useState(false)
  const [financialErr, setFinancialErr] = useState('')
  const [financialSettleOpen, setFinancialSettleOpen] = useState(false)
  const [financialSettleSyp, setFinancialSettleSyp] = useState('')
  const [financialSettleChannel, setFinancialSettleChannel] = useState<PaymentChannel>('cash')
  const [financialSettleBankName, setFinancialSettleBankName] = useState('')
  const [financialSettleBusy, setFinancialSettleBusy] = useState(false)
  const [financialSettleErr, setFinancialSettleErr] = useState('')
  const [debtPayModalOpen, setDebtPayModalOpen] = useState(false)
  const [debtPayBusy, setDebtPayBusy] = useState(false)
  const [debtPayErr, setDebtPayErr] = useState('')
  const [debtPayOk, setDebtPayOk] = useState('')
  const [packageBusy, setPackageBusy] = useState(false)
  const [packageErr, setPackageErr] = useState('')
  const [packageOk, setPackageOk] = useState('')
  const [packageTitle, setPackageTitle] = useState('')
  const [packageSessionsCount, setPackageSessionsCount] = useState('6')
  /** مناطق الباكج المختار — لتحديد عدد جلسات مختلف لكل منطقة */
  const [laserSaleAreas, setLaserSaleAreas] = useState<{ key: string; label: string }[]>([])
  const [laserSaleAreaCounts, setLaserSaleAreaCounts] = useState<Record<string, string>>({})
  const [packageTotalSyp, setPackageTotalSyp] = useState('')
  const [packageNotes, setPackageNotes] = useState('')
  const [pkgPayModal, setPkgPayModal] = useState<PendingPackagePayment | null>(null)
  const [pkgPayModalBusy, setPkgPayModalBusy] = useState(false)
  const [pkgPayModalErr, setPkgPayModalErr] = useState('')
  const [laserPkgTemplates, setLaserPkgTemplates] = useState<LaserPackageTemplateListItem[]>([])
  const [laserPkgTplLoading, setLaserPkgTplLoading] = useState(false)
  const [laserTplPickIds, setLaserTplPickIds] = useState<string[]>([])
  const applyLaserTemplateSelection = useCallback(
    (ids: string[]) => {
      const selected = laserPkgTemplates.filter((t) => ids.includes(t.id))
      setPackageTitle(selected.map((t) => t.name).join(' + '))
      const sum = selected.reduce((s, t) => s + Math.max(0, Math.round(Number(t.listPriceSyp) || 0)), 0)
      setPackageTotalSyp(sum > 0 ? String(sum) : '')
    },
    [laserPkgTemplates],
  )
  const selectedLaserTemplates = useMemo(
    () => laserPkgTemplates.filter((t) => laserTplPickIds.includes(t.id)),
    [laserPkgTemplates, laserTplPickIds],
  )
  const laserTplCombinedListPrice = useMemo(
    () => selectedLaserTemplates.reduce((s, t) => s + Math.max(0, Math.round(Number(t.listPriceSyp) || 0)), 0),
    [selectedLaserTemplates],
  )
  const laserTplCombinedAreaCount = useMemo(
    () =>
      selectedLaserTemplates.reduce(
        (s, t) =>
          s + Math.max(1, Math.round(Number(t.areaCount) || 0), t.procedureOptionIds?.length || 0),
        0,
      ),
    [selectedLaserTemplates],
  )
  const [solariumPkgSessions, setSolariumPkgSessions] = useState('10')
  const [solariumPkgTotal, setSolariumPkgTotal] = useState('')
  const [solariumPkgNotes, setSolariumPkgNotes] = useState('')
  const [solariumPkgErr, setSolariumPkgErr] = useState('')
  const [solariumPkgOk, setSolariumPkgOk] = useState('')
  const [laserSessionDetail, setLaserSessionDetail] = useState<ClinicalLaserRow | null>(null)
  const [laserSessionCompleting, setLaserSessionCompleting] = useState(false)
  const [laserDetailActionErr, setLaserDetailActionErr] = useState('')

  const canEditPatientProfile = role === 'super_admin' || role === 'reception'

  const refreshClinicalSessionLists = useCallback(async () => {
    if (!id) return
    try {
      const res = await api<{ sessions: DermatologySessionRow[] }>(
        `/api/clinical/sessions/patient/${encodeURIComponent(id)}`,
      )
      const rows = res.sessions
      if (role === 'super_admin' || role === 'reception') setRecvAllSessions(rows)
      setDermSessions(rows.filter((s) => s.department === 'dermatology'))
      setLaserClinSessions(rows.filter((s) => s.department === 'laser'))
      setSolSessions(rows.filter((s) => s.department === 'skin'))
    } catch {
      /* lists unchanged */
    }
  }, [id, role])

  async function openSessionEdit(row: DermatologySessionRow) {
    setSessionEditErr('')
    setSessionEditId(row.id)
    setSessionEditDept(row.department)
    setSessionEditProc(row.procedureDescription || '')
    setSessionEditNotes(row.notes || '')
    setSessionEditExistingMaterials(Array.isArray(row.materials) ? row.materials : [])
    setSessionEditSelected([])
    try {
      const q = inventoryDepartmentsQueryForClinicalDept(row.department)
      const cat = await api<{ items: DermatologyMaterialOption[] }>(
        `/api/inventory/items?activeOnly=1&inStockOnly=1&departments=${encodeURIComponent(q)}`,
      )
      setSessionEditCatalog(cat.items)
    } catch {
      setSessionEditCatalog([])
    }
    setSessionEditOpen(true)
  }

  async function deleteClinicalSessionById(sessionId: string, label: string) {
    if (!id || role !== 'super_admin') return
    const ok = window.confirm(
      `حذف جلسة «${label}» نهائياً؟\n\nيُحذف بند التحصيل والفاتورة والسجل المالي المرتبط بها، ويُعاد ضبط ذمة المريض ورصيده. جلسة الباكج تُفك عن الباكج. لا يمكن التراجع.`,
    )
    if (!ok) return
    setSessionDeleteErr('')
    setSessionDeleteId(sessionId)
    try {
      await api(`/api/clinical/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
      if (sessionEditId === sessionId) {
        setSessionEditOpen(false)
        setSessionEditId(null)
      }
      if (laserSessionDetail?.id === sessionId) setLaserSessionDetail(null)
      await refreshClinicalSessionLists()
      const [patientRes, historyRes] = await Promise.all([
        api<{ patient: Patient }>(`/api/patients/${encodeURIComponent(id)}`),
        api<{
          laserSessions: ClinicalLaserRow[]
          dermatologyVisits: ClinicalDermRow[]
          appointments: ClinicalApptRow[]
          dentalPlan: ClinicalDentalSummary
        }>(`/api/patients/${encodeURIComponent(id)}/clinical-history`).catch(() => null),
      ])
      setPatient(patientRes.patient)
      if (historyRes) setClinicalHistory(historyRes)
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : 'تعذر حذف الجلسة'
      setSessionDeleteErr(msg)
      window.alert(msg)
    } finally {
      setSessionDeleteId(null)
    }
  }

  function sessionDeleteButton(sessionId: string, label: string) {
    if (role !== 'super_admin') return null
    return (
      <button
        type="button"
        className="btn btn-danger"
        style={{ fontSize: '0.78rem' }}
        disabled={sessionDeleteId === sessionId}
        onClick={(e) => {
          e.stopPropagation()
          void deleteClinicalSessionById(sessionId, label)
        }}
      >
        {sessionDeleteId === sessionId ? 'جاري الحذف…' : 'حذف'}
      </button>
    )
  }

  function toggleSessionEditMaterial(materialId: string, checked: boolean) {
    setSessionEditSelected((prev) => {
      const exists = prev.some((x) => x.inventoryItemId === materialId)
      if (checked && !exists) return [...prev, { inventoryItemId: materialId, quantity: '1' }]
      if (!checked && exists) return prev.filter((x) => x.inventoryItemId !== materialId)
      return prev
    })
  }

  function updateSessionEditMaterialLine(materialId: string, value: string) {
    setSessionEditSelected((prev) =>
      prev.map((line) => (line.inventoryItemId === materialId ? { ...line, quantity: value } : line)),
    )
  }

  const [overviewEdit, setOverviewEdit] = useState(false)
  const [overviewSaving, setOverviewSaving] = useState(false)
  const [overviewSaveErr, setOverviewSaveErr] = useState('')
  const [pdfExporting, setPdfExporting] = useState(false)
  const [overviewDraft, setOverviewDraft] = useState({
    fileNumber: '',
    name: '',
    dob: '',
    marital: '',
    occupation: '',
    medicalHistory: '',
    surgicalHistory: '',
    allergies: '',
    drugHistory: '',
    pregnancyStatus: '' as '' | 'pregnant' | 'not_pregnant' | 'planning_pregnancy',
    lactationStatus: '' as '' | 'lactating' | 'not_lactating',
    previousTreatments: '' as '' | 'yes' | 'no',
    recentDermTreatments: '' as '' | 'yes' | 'no',
    isotretinoinHistory: '' as '' | 'yes' | 'no',
    phone: '',
    gender: '' as '' | 'male' | 'female',
  })

  useEffect(() => {
    setOverviewEdit(false)
    setOverviewSaveErr('')
  }, [id])

  const startOverviewEdit = useCallback(() => {
    if (!patient) return
    setOverviewDraft({
      fileNumber: patient.fileNumber || '',
      name: patient.name,
      dob: patient.dob || '',
      marital: patient.marital || '',
      occupation: patient.occupation || '',
      medicalHistory: patient.medicalHistory || '',
      surgicalHistory: patient.surgicalHistory || '',
      allergies: patient.allergies || '',
      drugHistory: patient.drugHistory || '',
      pregnancyStatus:
        patient.pregnancyStatus === 'pregnant' ||
        patient.pregnancyStatus === 'not_pregnant' ||
        patient.pregnancyStatus === 'planning_pregnancy'
          ? patient.pregnancyStatus
          : '',
      lactationStatus:
        patient.lactationStatus === 'lactating' || patient.lactationStatus === 'not_lactating'
          ? patient.lactationStatus
          : '',
      previousTreatments:
        patient.previousTreatments === 'yes' || patient.previousTreatments === 'no'
          ? patient.previousTreatments
          : '',
      recentDermTreatments:
        patient.recentDermTreatments === 'yes' || patient.recentDermTreatments === 'no'
          ? patient.recentDermTreatments
          : '',
      isotretinoinHistory:
        patient.isotretinoinHistory === 'yes' || patient.isotretinoinHistory === 'no'
          ? patient.isotretinoinHistory
          : '',
      phone: patient.phone || '',
      gender: patient.gender === 'male' || patient.gender === 'female' ? patient.gender : '',
    })
    setOverviewSaveErr('')
    setOverviewEdit(true)
  }, [patient])

  const cancelOverviewEdit = useCallback(() => {
    setOverviewEdit(false)
    setOverviewSaveErr('')
  }, [])

  const saveOverview = useCallback(async () => {
    if (!id || !patient) return
    if (!overviewDraft.fileNumber.trim()) {
      setOverviewSaveErr('رقم الإضبارة مطلوب')
      return
    }
    setOverviewSaving(true)
    setOverviewSaveErr('')
    try {
      const data = await api<{ patient: Patient }>(`/api/patients/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fileNumber: overviewDraft.fileNumber,
          name: overviewDraft.name.trim() || 'مريض',
          dob: overviewDraft.dob,
          marital: overviewDraft.marital,
          occupation: overviewDraft.occupation,
          medicalHistory: overviewDraft.medicalHistory,
          surgicalHistory: overviewDraft.surgicalHistory,
          allergies: overviewDraft.allergies,
          drugHistory: overviewDraft.drugHistory,
          pregnancyStatus: isFemaleMarried(overviewDraft.gender, overviewDraft.marital)
            ? overviewDraft.pregnancyStatus
            : '',
          lactationStatus: isFemaleMarried(overviewDraft.gender, overviewDraft.marital)
            ? overviewDraft.lactationStatus
            : '',
          previousTreatments: overviewDraft.previousTreatments,
          recentDermTreatments: overviewDraft.recentDermTreatments,
          isotretinoinHistory: overviewDraft.isotretinoinHistory,
          phone: overviewDraft.phone,
          gender: overviewDraft.gender,
        }),
      })
      setPatient(data.patient)
      setOverviewEdit(false)
    } catch (e) {
      setOverviewSaveErr(e instanceof ApiError ? e.message : 'تعذر الحفظ')
    } finally {
      setOverviewSaving(false)
    }
  }, [id, patient, overviewDraft])
  const showFemaleMarriedOverview = isFemaleMarried(
    overviewEdit ? overviewDraft.gender : patient?.gender,
    overviewEdit ? overviewDraft.marital : patient?.marital,
  )

  const exportPatientPdf = useCallback(async () => {
    if (!id || !patient) return
    setPdfExporting(true)
    let ch: ClinicalHistorySnapshot | null = clinicalHistory
    let catalog = laserCatalog
    try {
      try {
        ch = await api<ClinicalHistorySnapshot>(
          `/api/patients/${encodeURIComponent(id)}/clinical-history`,
        )
      } catch {
        ch = clinicalHistory
      }
      if (!catalog.length && showOverviewLaser(role)) {
        try {
          const c = await api<{ categories: LaserCategory[] }>('/api/laser/catalog')
          catalog = c.categories
        } catch {
          catalog = []
        }
      }
      const html = buildPatientRecordPrintHtml({
        patient,
        clinicalHistory: ch,
        laserCatalog: catalog,
        role,
        exporterName: user?.name,
        exportedAtLabel: new Date().toLocaleString('ar-SY', {
          dateStyle: 'medium',
          timeStyle: 'short',
        }),
      })
      openHtmlPrintWindow(html)
    } finally {
      setPdfExporting(false)
    }
  }, [id, patient, clinicalHistory, laserCatalog, role, user?.name])

  const laserItemById = useMemo(() => {
    const map = new Map<string, LaserProcedureItem>()
    for (const g of laserProcedureGroups) {
      for (const item of g.items) map.set(item.id, item)
    }
    return map
  }, [laserProcedureGroups])

  const selectedLaserAddonItems = useMemo(
    () =>
      selectedLaserAddonItemIds
        .map((id) => laserItemById.get(id))
        .filter((x): x is LaserProcedureItem => Boolean(x)),
    [selectedLaserAddonItemIds, laserItemById],
  )

  const pricingGender: '' | 'male' | 'female' =
    patient?.gender === 'male' || patient?.gender === 'female' ? patient.gender : ''

  const laserAddonTotalSyp = useMemo(
    () =>
      selectedLaserAddonItems.reduce(
        (sum, item) => sum + resolveLaserItemPriceByPatientGender(item, pricingGender),
        0,
      ),
    [selectedLaserAddonItems, pricingGender],
  )

  const combinedLaserSaveIds = useMemo(
    () => [...new Set([...selectedLaserItemIds, ...selectedLaserAddonItemIds])],
    [selectedLaserItemIds, selectedLaserAddonItemIds],
  )

  const combinedLaserSaveItems = useMemo(
    () =>
      combinedLaserSaveIds
        .map((id) => laserItemById.get(id))
        .filter((x): x is LaserProcedureItem => Boolean(x)),
    [combinedLaserSaveIds, laserItemById],
  )

  const toggleLaserMainArea = useCallback((itemId: string) => {
    setSelectedLaserItemIds((prev) => (prev.includes(itemId) ? prev.filter((x) => x !== itemId) : [...prev, itemId]))
    setSelectedLaserAddonItemIds((prev) => prev.filter((x) => x !== itemId))
  }, [])

  const toggleLaserAddonArea = useCallback((itemId: string) => {
    setSelectedLaserAddonItemIds((prev) =>
      prev.includes(itemId) ? prev.filter((x) => x !== itemId) : [...prev, itemId],
    )
    setSelectedLaserItemIds((prev) => prev.filter((x) => x !== itemId))
  }, [])

  const openLaserSessionDetail = useCallback(
    async (s: ClinicalLaserRow) => {
      setLaserDetailActionErr('')
      setLaserSessionDetail(s)
      if (
        laserCatalog.length === 0 &&
        (role === 'super_admin' || role === 'reception' || role === 'laser')
      ) {
        try {
          const data = await api<{ categories: LaserCategory[] }>('/api/laser/catalog')
          setLaserCatalog(data.categories)
        } catch {
          /* أسماء المناطق اختيارية */
        }
      }
    },
    [laserCatalog.length, role],
  )

  const completeLaserSessionClinically = useCallback(async () => {
    if (!id || !laserSessionDetail) return
    setLaserDetailActionErr('')
    setLaserSessionCompleting(true)
    try {
      await api<{ session: { status: string } }>(
        `/api/laser/sessions/${encodeURIComponent(laserSessionDetail.id)}/status`,
        { method: 'PATCH', body: JSON.stringify({ status: 'completed' }) },
      )
      const data = await api<{
        laserSessions: ClinicalLaserRow[]
        dermatologyVisits: ClinicalDermRow[]
        appointments: ClinicalApptRow[]
        dentalPlan: ClinicalDentalSummary
      }>(`/api/patients/${encodeURIComponent(id)}/clinical-history`)
      setClinicalHistory(data)
      const row = data.laserSessions.find((x) => x.id === laserSessionDetail.id)
      if (row) setLaserSessionDetail(row)
    } catch (e) {
      setLaserDetailActionErr(e instanceof ApiError ? e.message : 'تعذر تحديث حالة الجلسة')
    } finally {
      setLaserSessionCompleting(false)
    }
  }, [id, laserSessionDetail])

  useEffect(() => {
    if (!id) return
    let cancelled = false
    ;(async () => {
      try {
        const data = await api<{ patient: Patient }>(`/api/patients/${id}`)
        if (!cancelled) {
          setPatient(data.patient)
          setLoadErr('')
        }
      } catch {
        if (!cancelled) {
          setPatient(null)
          setLoadErr('تعذر تحميل المريض')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id])

  useEffect(() => {
    if (!id || tab !== 'packages') return
    let cancelled = false
    setLaserPkgTplLoading(true)
    ;(async () => {
      try {
        const data = await api<{ templates: LaserPackageTemplateListItem[] }>('/api/laser/package-templates')
        if (!cancelled) setLaserPkgTemplates(data.templates || [])
      } catch {
        if (!cancelled) setLaserPkgTemplates([])
      } finally {
        if (!cancelled) setLaserPkgTplLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id, tab])

  useEffect(() => {
    if (!id || (tab !== 'overview' && tab !== 'packages' && tab !== 'laser')) return
    let cancelled = false
    setClinicalHistoryLoading(true)
    setClinicalHistoryErr('')
    ;(async () => {
      try {
        const data = await api<{
          laserSessions: ClinicalLaserRow[]
          dermatologyVisits: ClinicalDermRow[]
          appointments: ClinicalApptRow[]
          dentalPlan: ClinicalDentalSummary
        }>(`/api/patients/${encodeURIComponent(id)}/clinical-history`)
        if (!cancelled) {
          setClinicalHistory(data)
          setClinicalHistoryErr('')
        }
      } catch {
        if (!cancelled) {
          setClinicalHistory(null)
          setClinicalHistoryErr('تعذر تحميل سجل الجلسات والمعاينات')
        }
      } finally {
        if (!cancelled) setClinicalHistoryLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id, tab])

  useEffect(() => {
    setLaserCoverSelected(false)
  }, [id])

  useEffect(() => {
    if (tab !== 'laser' || !role || !canAccessTab(role, 'laser')) return
    let cancelled = false
    ;(async () => {
      setLaserProcedureLoading(true)
      setLaserProcedureErr('')
      try {
        const [catalogData, procData, pricingData] = await Promise.all([
          api<{ categories: LaserCategory[] }>('/api/laser/catalog'),
          api<{ groups: LaserProcedureGroup[] }>('/api/laser/procedure-options'),
          api<{ pricePerPulseSyp: number; laserCoverSyp?: number }>('/api/laser/pricing-settings').catch(() => ({
            pricePerPulseSyp: 0,
            laserCoverSyp: 0,
          })),
        ])
        if (!cancelled) {
          setLaserCatalog(catalogData.categories)
          setLaserProcedureGroups(procData.groups || [])
          setLaserPricePerPulseSyp(Math.max(0, Math.round(Number(pricingData.pricePerPulseSyp) || 0)))
          setLaserCoverPriceSyp(Math.max(0, Math.round(Number(pricingData.laserCoverSyp) || 0)))
          setSelectedLaserItemIds((prev) => {
            const validPrev = prev.filter((id) => (procData.groups || []).some((g) => g.items.some((x) => x.id === id)))
            const isWithAddonMode =
              bookedLaserSlotPkgMode === 'continue_package_with_addon' ||
              bookedLaserSlotPkgMode === 'use_package_with_addon'
            const isPackageMode =
              isWithAddonMode ||
              bookedLaserSlotPkgMode === 'use_package' ||
              bookedLaserSlotPkgMode === 'continue_package' ||
              bookedLaserProcedureText.startsWith('جلسة ضمن باكج ليزر') ||
              bookedLaserProcedureText.startsWith('استكمال باكج')
            // مناطق الباكج تُعبَّأ لاحقاً من procedureOptionIds — لا تفسّر نص الموعد كمناطق رئيسية
            if (isPackageMode) return validPrev
            if (!bookedLaserProcedureText) return validPrev

            const byName = new Map<string, string>()
            for (const g of procData.groups || []) {
              for (const item of g.items || []) {
                byName.set(String(item.name || '').trim().toLowerCase(), String(item.id))
              }
            }
            const fullRaw = normalizeLaserBookingText(bookedLaserProcedureText)

            // 1) Try exact full-string match first (important when offer names themselves include "+")
            const exactFullId = byName.get(fullRaw)
            if (exactFullId) return [exactFullId]

            if (isFullBodyLaserBookingText(bookedLaserProcedureText)) {
              const fullBodyId = byName.get(normalizeLaserBookingText(FULL_BODY_BOOKING_LABEL))
              if (fullBodyId) return [fullBodyId]
            }

            // 2) Fallback: split by common separators used in booking summaries
            const parsedNames = bookedLaserProcedureText
              .split(/\s*(?:\+|،|,|\/|\\|\||-)\s*/g)
              .map((x) => normalizeLaserBookingText(x))
              .filter(Boolean)
            const matchedIds = parsedNames
              .map((name) => byName.get(name))
              .filter((id): id is string => Boolean(id))

            return matchedIds.length > 0 ? [...new Set(matchedIds)] : validPrev
          })
        }
      } catch {
        if (!cancelled) {
          setLaserCatalog([])
          setLaserProcedureGroups([])
          setSelectedLaserItemIds([])
          setLaserPricePerPulseSyp(0)
          setLaserCoverPriceSyp(0)
          setLaserProcedureErr('تعذر تحميل مناطق وعروض الليزر')
        }
      } finally {
        if (!cancelled) setLaserProcedureLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [tab, role, bookedLaserProcedureText, bookedLaserSlotPkgMode])

  useEffect(() => {
    if (tab !== 'dermatology' || !bookedDermProcedureText) return
    setDermProcedureDescription(bookedDermProcedureText)
  }, [tab, bookedDermProcedureText])

  useEffect(() => {
    if (tab !== 'laser' || !id || !role || !canAccessTab(role, 'laser')) return
    let cancelled = false
    ;(async () => {
      try {
        const data = await api<{ sessions: { treatmentNumber: number }[] }>(
          `/api/laser/sessions?patientId=${encodeURIComponent(id)}`,
        )
        if (cancelled) return
        const nums = data.sessions.map((s) => s.treatmentNumber)
        const max = nums.length ? Math.max(...nums) : 0
        setNextTreatmentHint(max ? `آخر: ${max} — التالي عند الحفظ` : 'يُنشأ تلقائياً عند الحفظ')
      } catch {
        if (!cancelled) setNextTreatmentHint('—')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [tab, id, role])

  useEffect(() => {
    if (!id || !role) return
    const needSessions =
      tab === 'sessions' ||
      tab === 'dermatology' ||
      tab === 'laser' ||
      tab === 'dental' ||
      tab === 'skin_care'
    if (needSessions) void refreshClinicalSessionLists()
  }, [tab, id, role, refreshClinicalSessionLists])

  useEffect(() => {
    if (tab !== 'sessions' || !role || (role !== 'reception' && role !== 'super_admin')) return
    let cancelled = false
    ;(async () => {
      try {
        const data = await api<{ providers: { id: string; name: string }[] }>(
          `/api/clinical/provider-options?department=${encodeURIComponent(recvDept)}`,
        )
        if (cancelled) return
        setRecvProviders(data.providers)
        setRecvProviderId((prev) => {
          if (prev && data.providers.some((p) => p.id === prev)) return prev
          return data.providers[0]?.id ?? ''
        })
      } catch {
        if (!cancelled) {
          setRecvProviders([])
          setRecvProviderId('')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [tab, role, recvDept])

  useEffect(() => {
    if (tab !== 'dermatology' || !id || !role || !canAccessTab(role, 'dermatology')) return
    let cancelled = false
    setDermSessionsLoading(true)
    setDermErr('')
    ;(async () => {
      try {
          const itemsRes = await api<{ items: DermatologyMaterialOption[] }>(
            '/api/inventory/items?activeOnly=1&inStockOnly=1&departments=dermatology_private',
          )
        if (cancelled) return
        setDermMaterialsCatalog(itemsRes.items)
      } catch {
        if (!cancelled) setDermErr('تعذر تحميل مواد الجلدية أو الجلسات')
      } finally {
        if (!cancelled) setDermSessionsLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id, role, tab])

  useEffect(() => {
    if (!id || tab !== 'account') return
    if (role !== 'super_admin' && role !== 'reception') return
    let cancelled = false
    setPortalAccountLoading(true)
    setPortalAccountErr('')
    ;(async () => {
      try {
        const data = await api<{ account: PortalAccountDto }>(
          `/api/patients/${encodeURIComponent(id)}/portal-account`,
        )
        if (!cancelled) setPortalAccount(data.account)
      } catch {
        if (!cancelled) {
          setPortalAccount(null)
          setPortalAccountErr('تعذر تحميل بيانات الحساب')
        }
      } finally {
        if (!cancelled) setPortalAccountLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id, tab, role])

  const refreshFinancialLedger = useCallback(async () => {
    if (!id) return
    try {
      const data = await api<{
        summary: { outstandingDebtSyp: number; prepaidCreditSyp: number; prepaidCreditDentalSyp?: number }
        entries: FinancialEntry[]
      }>(`/api/patients/${encodeURIComponent(id)}/financial-ledger`)
      setFinancialEntries(data.entries || [])
      setPatient((prev) =>
        prev
          ? {
              ...prev,
              outstandingDebtSyp: Number(data.summary?.outstandingDebtSyp) || 0,
              prepaidCreditSyp: Number(data.summary?.prepaidCreditSyp) || 0,
              prepaidCreditDentalSyp: Number(data.summary?.prepaidCreditDentalSyp) || 0,
            }
          : prev,
      )
      setFinancialErr('')
    } catch {
      setFinancialEntries([])
      setFinancialErr('تعذر تحميل السجل المالي')
    }
  }, [id])

  useEffect(() => {
    if (!id || tab !== 'financial') return
    if (role !== 'super_admin' && role !== 'reception') return
    let cancelled = false
    setFinancialLoading(true)
    ;(async () => {
      try {
        const data = await api<{
          summary: { outstandingDebtSyp: number; prepaidCreditSyp: number; prepaidCreditDentalSyp?: number }
          entries: FinancialEntry[]
        }>(`/api/patients/${encodeURIComponent(id)}/financial-ledger`)
        if (cancelled) return
        setFinancialEntries(data.entries || [])
        setPatient((prev) =>
          prev
            ? {
                ...prev,
                outstandingDebtSyp: Number(data.summary?.outstandingDebtSyp) || 0,
                prepaidCreditSyp: Number(data.summary?.prepaidCreditSyp) || 0,
                prepaidCreditDentalSyp: Number(data.summary?.prepaidCreditDentalSyp) || 0,
              }
            : prev,
        )
        setFinancialErr('')
      } catch {
        if (!cancelled) {
          setFinancialEntries([])
          setFinancialErr('تعذر تحميل السجل المالي')
        }
      } finally {
        if (!cancelled) setFinancialLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id, tab, role])

  const visibleTabs = useMemo(() => {
    const allTabs: { key: Tab; label: string }[] = [
      { key: 'overview', label: 'نظرة عامة' },
      { key: 'account', label: 'الحساب' },
      { key: 'packages', label: 'باكج' },
      { key: 'debt_settlement', label: 'تسديد ذمم' },
      { key: 'financial', label: 'مالية' },
      { key: 'sessions', label: 'جلسات / تحصيل' },
      { key: 'laser', label: 'الليزر' },
      { key: 'dermatology', label: 'الجلدية' },
      { key: 'dental', label: 'الأسنان' },
      { key: 'skin_care', label: 'البشرة' },
    ]
    if (!role) {
      return allTabs.filter((t) => t.key === 'overview')
    }
    /** أطباء فرع الأسنان: تبويب الأسنان فقط */
    if (role === 'dental_branch') {
      return [{ key: 'dental' as Tab, label: 'الأسنان' }]
    }
    /** مساعدو الأسنان: نظرة عامة + الأسنان */
    if (role === 'dental_assistant') {
      return [
        { key: 'overview' as Tab, label: 'نظرة عامة' },
        { key: 'dental' as Tab, label: 'الأسنان' },
      ]
    }
    const showAccount = role === 'super_admin' || role === 'reception'
    const showSessionsTab = role === 'super_admin' || role === 'reception'
    return allTabs.filter(
      (t) =>
        t.key === 'overview' ||
        (t.key === 'account' && showAccount) ||
        (t.key === 'packages' && showAccount) ||
        (t.key === 'debt_settlement' && showAccount) ||
        (t.key === 'sessions' && showSessionsTab) ||
        (t.key === 'financial' && showAccount) ||
        (t.key === 'laser' && canAccessTab(role, 'laser')) ||
        (t.key === 'dermatology' && canAccessTab(role, 'dermatology')) ||
        (t.key === 'dental' && canAccessTab(role, 'dental')) ||
        (t.key === 'skin_care' && canAccessSkinCareTab(role)),
    )
  }, [role])

  useEffect(() => {
    const allowed = visibleTabs.some((t) => t.key === tab)
    if (!allowed) setTab(role === 'dental_branch' ? 'dental' : 'overview')
  }, [tab, visibleTabs, role])

  const patientPackages: PatientPackage[] = useMemo(() => {
    if (!patient) return []
    const rows = Array.isArray(patient.sessionPackages) ? patient.sessionPackages : []
    return rows
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .map((x) => ({
        id: String(x.id),
        department: x.department === 'solarium' ? 'solarium' : 'laser',
        title: String(x.title || ''),
        sessionsCount: Number(x.sessionsCount) || 0,
        packageTotalSyp: Number(x.packageTotalSyp) || 0,
        listPriceSyp: Number(x.listPriceSyp) || 0,
        discountAmountSyp: Number(x.discountAmountSyp) || 0,
        discountPercent: Number(x.discountPercent) || 0,
        paidAmountSyp: Number(x.paidAmountSyp) || 0,
        settlementDeltaSyp: Number(x.settlementDeltaSyp) || 0,
        notes: String(x.notes || ''),
        createdAt: x.createdAt ?? null,
        laserPackageTemplateId: x.laserPackageTemplateId ? String(x.laserPackageTemplateId) : undefined,
        laserPackageTemplateIds: Array.isArray(x.laserPackageTemplateIds)
          ? x.laserPackageTemplateIds.map(String).filter(Boolean)
          : x.laserPackageTemplateId
            ? [String(x.laserPackageTemplateId)]
            : undefined,
        procedureOptionIds: Array.isArray(x.procedureOptionIds) ? x.procedureOptionIds.map(String) : undefined,
        areaCount: typeof x.areaCount === 'number' ? x.areaCount : undefined,
        suspended: (x as { suspended?: boolean }).suspended === true,
        activeAreaDeductionCount: Number(x.activeAreaDeductionCount) || 0,
        sessions: Array.isArray(x.sessions)
          ? x.sessions.map((s) => ({
              id: String(s.id),
              label: String(s.label || ''),
              completedByReception: s.completedByReception === true,
              completedAt: s.completedAt ?? null,
              completedByUserId: s.completedByUserId ?? null,
              linkedLaserSessionId: s.linkedLaserSessionId ?? null,
              linkedBillingItemId: s.linkedBillingItemId ?? null,
              areasAdjustedOnly: (s as { areasAdjustedOnly?: boolean }).areasAdjustedOnly === true,
              receptionNote: String((s as { receptionNote?: string }).receptionNote || ''),
              packagePartialAreasAcknowledgedByReception: Math.max(
                0,
                Math.trunc(
                  Number((s as { packagePartialAreasAcknowledgedByReception?: number }).packagePartialAreasAcknowledgedByReception) ||
                    0,
                ),
              ),
            }))
          : [],
      }))
  }, [patient])
  /** رصيد كل منطقة في باكجات الليزر + الخدمات خارج الباكج */
  const laserLedger = useLaserPackageLedger(id, patient?.sessionPackages)

  useEffect(() => {
    if (!id || laserTplPickIds.length === 0) return
    let alive = true
    api<{ areas: { key: string; label: string }[] }>(
      `/api/patients/${encodeURIComponent(id)}/packages/laser-area-preview`,
      { method: 'POST', body: JSON.stringify({ laserPackageTemplateIds: laserTplPickIds }) },
    )
      .then((d) => {
        if (!alive) return
        setLaserSaleAreas(d.areas || [])
        setLaserSaleAreaCounts({})
      })
      .catch(() => {
        if (alive) setLaserSaleAreas([])
      })
    return () => {
      alive = false
    }
  }, [id, laserTplPickIds])

  const activeLaserPackage = useMemo(() => {
    const wantedId = bookedLaserPkgId
    const laserPkgs = patientPackages.filter((pkg) => pkg.department === 'laser' && !pkg.suspended)
    const ordered = wantedId
      ? [...laserPkgs.filter((p) => p.id === wantedId), ...laserPkgs.filter((p) => p.id !== wantedId)]
      : laserPkgs
    for (const pkg of ordered) {
      const expected = Math.max(
        1,
        typeof pkg.areaCount === 'number' && pkg.areaCount > 0
          ? pkg.areaCount
          : pkg.procedureOptionIds?.length || 1,
      )
      const unlinked = pkg.sessions.find((s) => !s.completedByReception && !s.linkedLaserSessionId)
      if (unlinked) return pkg
      const leftover = pkg.sessions.some((s) => {
        if (!s.linkedLaserSessionId || !clinicalHistory) return false
        const ls = clinicalHistory.laserSessions.find((x) => x.id === s.linkedLaserSessionId)
        const remaining = ls?.packageAreaBreakdown?.remainingAreas || []
        return remaining.length > 0
      })
      if (leftover) return pkg
      const partialOpen = pkg.sessions.some((s) => {
        if (s.completedByReception || !s.linkedLaserSessionId || !clinicalHistory) return false
        const ls = clinicalHistory.laserSessions.find((x) => x.id === s.linkedLaserSessionId)
        if (!ls?.isPackageSession || ls.billingItemStatus !== 'pending_payment') return false
        const n = ls.packageNonAddonLineCount ?? 0
        return n < expected
      })
      if (partialOpen) return pkg
    }
    return wantedId ? laserPkgs.find((p) => p.id === wantedId) : undefined
  }, [patientPackages, clinicalHistory, bookedLaserPkgId])

  /** جلسة ضمن باكج — فقط عند وضع حجز باكج صريح (أو نص حجز باكج)، وليس لمجرد وجود باكج فعّال */
  const sessionInPackageMode = useMemo(() => {
    if (bookedLaserIsFullBody) return false
    if (bookedLaserSlotPkgMode === 'outside_package') return false
    if (!activeLaserPackage) return false
    const explicitModes = new Set([
      'use_package',
      'use_package_with_addon',
      'continue_package',
      'continue_package_with_addon',
    ])
    if (explicitModes.has(bookedLaserSlotPkgMode)) return true
    const proc = bookedLaserProcedureText
    if (proc.startsWith('جلسة ضمن باكج ليزر') || proc.startsWith('استكمال باكج')) return true
    return false
  }, [bookedLaserIsFullBody, bookedLaserSlotPkgMode, activeLaserPackage, bookedLaserProcedureText])

  useEffect(() => {
    if (laserPackageSkipLineAutosyncOnceRef.current) {
      laserPackageSkipLineAutosyncOnceRef.current = false
      return
    }
    setLaserLineItems((prev) => {
      const mappedPrev = new Map<string, LaserSessionLineInput>(
        prev
          .filter((row) => row.procedureOptionId)
          .map((row) => [
            `${row.procedureOptionId}|${row.isAddon ? 1 : 0}|${row.optionInstance || 1}` as string,
            row,
          ]),
      )
      const nextMappedRows = combinedLaserSaveItems.flatMap((item) => {
        const pickedAsAddon = selectedLaserAddonItemIds.includes(item.id)
        const pickedAsMain = selectedLaserItemIds.includes(item.id)
        const parsedNames = item.kind === 'offer' ? splitLaserOfferAreaLabels(item.name) : []
        const neededRowsFromOffer =
          item.kind === 'offer' && isFullBodyLaserBookingText(item.name)
            ? FULL_BODY_SESSION_AREA_COUNT
            : Math.max(1, Math.trunc(Number(item.areaCount) || 1))
        const neededRows =
          item.kind === 'offer' ? Math.max(neededRowsFromOffer, parsedNames.length || 1) : 1
        const buildRows = (isAddon: boolean) =>
          Array.from({ length: neededRows }, (_, idx) => {
            const optionInstance = idx + 1
            const key = `${item.id}|${isAddon ? 1 : 0}|${optionInstance}`
            const parsedLabel = parsedNames[idx] || ''
            const fallbackLabel = neededRows > 1 ? `${item.name} (${optionInstance})` : item.name
            return createLaserLineRow({
              ...(mappedPrev.get(key) || {}),
              procedureOptionId: item.id,
              optionInstance,
              areaLabel: parsedLabel || fallbackLabel,
              isAddon,
            })
          })
        return [
          ...(pickedAsMain || !pickedAsAddon ? buildRows(false) : []),
          ...(sessionInPackageMode && pickedAsAddon ? buildRows(true) : []),
        ]
      })
      return nextMappedRows
    })
  }, [
    combinedLaserSaveItems,
    selectedLaserAddonItemIds,
    selectedLaserItemIds,
    sessionInPackageMode,
  ])

  const partialPackageLaserSession = useMemo(() => {
    if (bookedLaserIsFullBody) return null
    if (!activeLaserPackage || !clinicalHistory) return null
    const sess = activeLaserPackage.sessions.find(
      (s) => !s.completedByReception && s.linkedLaserSessionId,
    )
    if (!sess?.linkedLaserSessionId) return null
    const ls = clinicalHistory.laserSessions.find((x) => x.id === sess.linkedLaserSessionId)
    if (!ls?.packageAreaBreakdown?.isPartial) return null
    return ls
  }, [bookedLaserIsFullBody, activeLaserPackage, clinicalHistory])

  useEffect(() => {
    if (bookedLaserIsFullBody) return
    if (tab !== 'laser' || !activeLaserPackage || !clinicalHistory || laserProcedureLoading || !id) return
    const expected = Math.max(
      1,
      typeof activeLaserPackage.areaCount === 'number' && activeLaserPackage.areaCount > 0
        ? activeLaserPackage.areaCount
        : activeLaserPackage.procedureOptionIds?.length || 1,
    )
    const sess = activeLaserPackage.sessions.find((s) => {
      if (s.completedByReception || !s.linkedLaserSessionId) return false
      const row = clinicalHistory.laserSessions.find((x) => x.id === s.linkedLaserSessionId)
      if (!row?.lineItems?.length) return false
      if (!row.isPackageSession || row.billingItemStatus !== 'pending_payment') return false
      return (row.packageNonAddonLineCount ?? 0) < expected
    })
    if (!sess?.linkedLaserSessionId) return
    const ls = clinicalHistory.laserSessions.find((x) => x.id === sess.linkedLaserSessionId)
    if (!ls?.lineItems?.length) return
    const mergeKey = `${id}|${ls.id}|${String(ls.lineItems.length)}|${String(ls.updatedAt || ls.createdAt || '')}`
    if (laserPartialPrefillKeyRef.current === mergeKey) return
    laserPartialPrefillKeyRef.current = mergeKey
    laserPackageSkipLineAutosyncOnceRef.current = true
    const mains = ls.lineItems.filter((r) => !r.isAddon)
    const addons = ls.lineItems.filter((r) => r.isAddon)
    setSelectedLaserItemIds([...new Set(mains.map((m) => m.procedureOptionId).filter(Boolean))])
    setSelectedLaserAddonItemIds([...new Set(addons.map((m) => m.procedureOptionId).filter(Boolean))])
    setLaserLineItems(
      ls.lineItems.map((li) =>
        createLaserLineRow({
          procedureOptionId: String(li.procedureOptionId || ''),
          areaLabel: String(li.areaLabel || ''),
          pw: String(li.pw || ''),
          pulse: String(li.pulse || ''),
          shotCount: String(li.shotCount || ''),
          chargeByPulseCount: Boolean(li.chargeByPulseCount),
          isAddon: Boolean(li.isAddon),
        }),
      ),
    )
    setLaserNotes(String(ls.notes || ''))
  }, [tab, id, bookedLaserIsFullBody, activeLaserPackage, clinicalHistory, laserProcedureLoading])

  useEffect(() => {
    if (tab !== 'laser' || !bookedLaserIsFullBody || laserProcedureLoading) return
    const fullBodyId = laserProcedureGroups
      .flatMap((g) => g.items)
      .find((item) => isFullBodyLaserBookingText(item.name))?.id
    if (!fullBodyId) return
    setSelectedLaserItemIds([fullBodyId])
    setSelectedLaserAddonItemIds([])
  }, [tab, bookedLaserIsFullBody, laserProcedureLoading, laserProcedureGroups])

  const laserLineItemsWithPricing = useMemo(
    () => {
      const distributedAreaPriceByIndex = new Map<number, number>()
      const nonPulseGrouped = new Map<string, number[]>()

      laserLineItems.forEach((row, idx) => {
        if (!row.procedureOptionId || row.chargeByPulseCount) return
        const k = `${row.procedureOptionId}|${row.isAddon ? 1 : 0}`
        if (!nonPulseGrouped.has(k)) nonPulseGrouped.set(k, [])
        nonPulseGrouped.get(k)?.push(idx)
      })

      for (const [, indexes] of nonPulseGrouped.entries()) {
        if (!indexes.length) continue
        const sample = laserLineItems[indexes[0]]
        if (!sample?.procedureOptionId) continue
        const linked = laserItemById.get(sample.procedureOptionId)
        const fullAreaPrice = linked ? resolveLaserItemPriceByPatientGender(linked, pricingGender) : 0
        const count = indexes.length
        const base = Math.floor(fullAreaPrice / count)
        const remainder = fullAreaPrice - base * count
        indexes.forEach((idx, pos) => {
          distributedAreaPriceByIndex.set(idx, base + (pos < remainder ? 1 : 0))
        })
      }

      return laserLineItems.map((row, idx) => {
        const linked = row.procedureOptionId ? laserItemById.get(row.procedureOptionId) : undefined
        const areaPrice = linked ? resolveLaserItemPriceByPatientGender(linked, pricingGender) : 0
        const shots = parseLaserShotsForPricing(row.shotCount)
        const ppuSyp = Math.max(0, Math.round(Number(laserPricePerPulseSyp) || 0))
        const pulseCost = row.chargeByPulseCount && shots > 0 && ppuSyp > 0 ? ppuSyp * shots : 0
        const distributedAreaPrice = distributedAreaPriceByIndex.get(idx)
        const lineCostSyp = row.chargeByPulseCount ? pulseCost : distributedAreaPrice ?? areaPrice
        return { ...row, lineCostSyp, shots }
      })
    },
    [laserLineItems, laserItemById, pricingGender, laserPricePerPulseSyp],
  )

  const selectedLaserTotalSyp = useMemo(
    () => laserLineItemsWithPricing.reduce((sum, row) => sum + (Number(row.lineCostSyp) || 0), 0),
    [laserLineItemsWithPricing],
  )

  const laserAddonLinesTotalSyp = useMemo(
    () =>
      laserLineItemsWithPricing
        .filter((row) => row.isAddon)
        .reduce((sum, row) => sum + (Number(row.lineCostSyp) || 0), 0),
    [laserLineItemsWithPricing],
  )

  const laserInvoicePreviewSyp = useMemo(() => {
    const extra = laserCoverSelected ? laserCoverPriceSyp : 0
    if (sessionInPackageMode) return laserAddonLinesTotalSyp + extra
    return selectedLaserTotalSyp + extra
  }, [
    sessionInPackageMode,
    laserAddonLinesTotalSyp,
    selectedLaserTotalSyp,
    laserCoverSelected,
    laserCoverPriceSyp,
  ])

  useEffect(() => {
    laserPkgPrefillBlockedKeyRef.current = ''
    laserPartialPrefillKeyRef.current = ''
  }, [id, bookedLaserSlotId])

  useEffect(() => {
    if (tab !== 'laser' || !id) return
    if (laserProcedureLoading) return
    if (!laserProcedureGroups.length) return
    if (bookedLaserIsFullBody) return
    if (bookedLaserSlotPkgMode === 'outside_package') return

    const wantsContinueOnly =
      bookedLaserSlotPkgMode === 'continue_package' ||
      bookedLaserSlotPkgMode === 'continue_package_with_addon' ||
      (!bookedLaserSlotPkgMode && bookedLaserProcedureText.startsWith('استكمال باكج'))
    const wantsFullPackage =
      bookedLaserSlotPkgMode === 'use_package' ||
      bookedLaserSlotPkgMode === 'use_package_with_addon' ||
      (!bookedLaserSlotPkgMode &&
        (bookedLaserProcedureText === 'جلسة ضمن باكج ليزر' ||
          bookedLaserProcedureText.startsWith('جلسة ضمن باكج ليزر')))

    if (!wantsContinueOnly && !wantsFullPackage) return

    const pkg = activeLaserPackage
    if (wantsFullPackage && pkg && clinicalHistory) {
      const exp = Math.max(
        1,
        typeof pkg.areaCount === 'number' && pkg.areaCount > 0
          ? pkg.areaCount
          : pkg.procedureOptionIds?.length || 1,
      )
      const partialOpen = pkg.sessions.some((s) => {
        if (s.completedByReception || !s.linkedLaserSessionId) return false
        const row = clinicalHistory.laserSessions.find((x) => x.id === s.linkedLaserSessionId)
        if (!row?.isPackageSession || row.billingItemStatus !== 'pending_payment') return false
        return (row.packageNonAddonLineCount ?? 0) < exp
      })
      if (partialOpen) return
    }

    let ids = (pkg?.procedureOptionIds || []).filter(Boolean)
    if (wantsContinueOnly && partialPackageLaserSession) {
      // يجب الإبقاء على المناطق المنجزة + إضافة المتبقية؛ إرسال المتبقية وحدها
      // كان يفشل الحفظ لأن الخادم يقارن بعدد أسطر الجلسة السابقة.
      const doneMainIds = (partialPackageLaserSession.lineItems || [])
        .filter((li) => !li.isAddon && li.procedureOptionId)
        .map((li) => String(li.procedureOptionId))
      const remainingFromBreakdown = (
        partialPackageLaserSession.packageAreaBreakdown?.remainingProcedureOptionIds || []
      )
        .map(String)
        .filter(Boolean)
      let remainingIds: string[] = []
      if (remainingFromBreakdown.length > 0) {
        remainingIds = remainingFromBreakdown.filter((oid) =>
          (pkg?.procedureOptionIds || []).map(String).includes(oid),
        )
      } else {
        const remainingLabels = partialPackageLaserSession.packageAreaBreakdown?.remainingAreas || []
        if (remainingLabels.length > 0) {
          remainingIds = (pkg?.procedureOptionIds || []).filter((oid) => {
            const item = laserItemById.get(oid)
            return item ? laserProcedureMatchesRemainingPackageAreas(item, remainingLabels) : false
          })
        } else {
          const doneIds = new Set(doneMainIds)
          remainingIds = (pkg?.procedureOptionIds || []).filter((oid) => !doneIds.has(String(oid)))
        }
      }
      ids = [...new Set([...doneMainIds, ...remainingIds].filter(Boolean))]
    }
    if (bookedLaserPkgIds.length > 1) {
      for (const pid of bookedLaserPkgIds) {
        const extra = patientPackages.find((p) => p.id === pid && p.department === 'laser' && !p.suspended)
        for (const oid of extra?.procedureOptionIds || []) {
          const s = String(oid || '').trim()
          if (s) ids.push(s)
        }
      }
      ids = [...new Set(ids.filter(Boolean))]
    }
    if (!ids.length) return
    if (!ids.every((oid) => laserItemById.has(oid))) return

    const blockKey = `${id}|${bookedLaserSlotId || ''}`
    if (bookedLaserSlotId && laserPkgPrefillBlockedKeyRef.current === blockKey) return

    if (
      bookedLaserSlotPkgMode !== 'continue_package_with_addon' &&
      bookedLaserSlotPkgMode !== 'use_package_with_addon' &&
      bookedLaserAddonIdsFromQuery.length === 0
    ) {
      setSelectedLaserAddonItemIds([])
    }
    // فرض مناطق الباكج كمواضع رئيسية (منجزة + متبقية) — لا تُستبدل بالمتبقية فقط
    setSelectedLaserItemIds([...ids])
  }, [
    tab,
    id,
    laserProcedureLoading,
    laserProcedureGroups,
    bookedLaserIsFullBody,
    bookedLaserSlotPkgMode,
    bookedLaserProcedureText,
    bookedLaserSlotId,
    bookedLaserAddonIdsFromQuery,
    activeLaserPackage?.id,
    (activeLaserPackage?.procedureOptionIds || []).join(','),
    bookedLaserPkgIds.join(','),
    patientPackages,
    clinicalHistory,
    partialPackageLaserSession?.id,
    partialPackageLaserSession?.packageAreaBreakdown?.remainingAreas?.join(','),
    (partialPackageLaserSession?.packageAreaBreakdown?.remainingProcedureOptionIds || []).join(','),
    laserItemById,
  ])

  useEffect(() => {
    if (tab !== 'laser' || bookedLaserIsFullBody) return
    const withAddonMode =
      bookedLaserSlotPkgMode === 'continue_package_with_addon' ||
      bookedLaserSlotPkgMode === 'use_package_with_addon' ||
      bookedLaserAddonIdsFromQuery.length > 0 ||
      Boolean(
        parseBookedLaserAddonSegment(
          bookedLaserProcedureText,
          bookedLaserSlotPkgMode ||
            (bookedLaserProcedureText.includes(' + ') ? 'use_package_with_addon' : ''),
        ),
      )
    if (!withAddonMode) return
    if (laserProcedureLoading || !laserProcedureGroups.length) return

    const packageIds = [
      ...new Set(
        [
          ...(activeLaserPackage?.procedureOptionIds || []),
          ...bookedLaserPkgIds.flatMap(
            (pid) => patientPackages.find((p) => p.id === pid)?.procedureOptionIds || [],
          ),
        ].map((id) => String(id || '').trim()).filter(Boolean),
      ),
    ]
    let matchedIds: string[] = []

    if (bookedLaserAddonIdsFromQuery.length > 0) {
      matchedIds = bookedLaserAddonIdsFromQuery.filter((id) => laserItemById.has(id))
    }

    if (matchedIds.length === 0) {
      const addonSegment = parseBookedLaserAddonSegment(
        bookedLaserProcedureText,
        bookedLaserSlotPkgMode || 'use_package_with_addon',
      )
      if (addonSegment) {
        const byName = new Map<string, string>()
        for (const g of laserProcedureGroups) {
          for (const item of g.items || []) {
            byName.set(String(item.name || '').trim().toLowerCase(), String(item.id))
          }
        }
        matchedIds = addonSegment
          .split(/\s*(?:\+|،|,|\/|\\|\||-)\s*/g)
          .map((x) => normalizeLaserBookingText(x))
          .filter(Boolean)
          .map((name) => byName.get(name))
          .filter((id): id is string => typeof id === 'string')
      }
    }

    if (matchedIds.length > 0) {
      const unique = [...new Set(matchedIds)]
      setSelectedLaserAddonItemIds(unique)
      setSelectedLaserItemIds((prev) =>
        prev.filter((id) => !unique.includes(id) || packageIds.includes(String(id))),
      )
    }
  }, [
    tab,
    bookedLaserIsFullBody,
    bookedLaserSlotPkgMode,
    bookedLaserProcedureText,
    bookedLaserAddonIdsFromQuery,
    laserProcedureLoading,
    laserProcedureGroups,
    activeLaserPackage?.id,
    (activeLaserPackage?.procedureOptionIds || []).join(','),
    bookedLaserPkgIds.join(','),
    patientPackages,
  ])

  useEffect(() => {
    if (tab !== 'laser' || !bookedLaserSlotId) return
    if (bookedLaserAddonIdsFromQuery.length > 0) return
    let cancelled = false
    ;(async () => {
      try {
        const data = await api<{
          slots: Array<{ id: string; laserAddonProcedureOptionIds?: string[] }>
        }>('/api/schedule/booked')
        if (cancelled) return
        const slot = (data.slots || []).find((s) => String(s.id) === bookedLaserSlotId)
        const ids = (slot?.laserAddonProcedureOptionIds || []).map(String).filter(Boolean)
        if (ids.length > 0) {
          const packageIds = (activeLaserPackage?.procedureOptionIds || []).map(String)
          const addonIds = ids.filter((id) => laserItemById.has(id))
          if (addonIds.length > 0) {
            setSelectedLaserAddonItemIds((prev) => [...new Set([...prev, ...addonIds])])
            setSelectedLaserItemIds((prev) =>
              prev.filter((id) => !addonIds.includes(id) || packageIds.includes(String(id))),
            )
          }
        }
      } catch {
        /* اختياري */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [tab, bookedLaserSlotId, bookedLaserAddonIdsFromQuery.length, activeLaserPackage?.procedureOptionIds, laserItemById])

  useEffect(() => {
    if (sessionInPackageMode) return
    if (
      bookedLaserSlotPkgMode === 'continue_package_with_addon' ||
      bookedLaserSlotPkgMode === 'use_package_with_addon' ||
      bookedLaserAddonIdsFromQuery.length > 0
    ) {
      return
    }
    setSelectedLaserAddonItemIds([])
  }, [sessionInPackageMode, bookedLaserSlotPkgMode, bookedLaserAddonIdsFromQuery.length])

  function addDermMaterialRow() {
    setDermSelectedMaterials((prev) => [...prev, { inventoryItemId: '', quantity: '1' }])
  }

  function removeDermMaterialRow(idx: number) {
    setDermSelectedMaterials((prev) => prev.filter((_, i) => i !== idx))
  }

  function updateDermMaterialRow(
    idx: number,
    field: 'inventoryItemId' | 'quantity',
    value: string,
  ) {
    setDermSelectedMaterials((prev) => prev.map((line, i) => (i === idx ? { ...line, [field]: value } : line)))
  }

  /** يطابق استهلاك المستودع: unitCost بالليرة أولاً، وإلا unitCostUsd بالدولار */
  const dermMaterialsCostBreakdown = useMemo(() => {
    let syp = 0
    let usd = 0
    for (const line of dermSelectedMaterials) {
      const qty = Math.max(0, Number.parseFloat(String(line.quantity || '')) || 0)
      if (!line.inventoryItemId || qty <= 0) continue
      const item = dermMaterialsCatalog.find((x) => x.id === line.inventoryItemId)
      if (!item) continue
      const ucSyp = Math.max(0, Math.round(Number(item.unitCost) || 0))
      const ucUsd = Number(item.unitCostUsd) || 0
      if (ucSyp > 0) syp += qty * ucSyp
      else if (ucUsd > 0) usd += qty * ucUsd
    }
    return { syp: Math.round(syp), usd: Math.round(usd * 10000) / 10000 }
  }, [dermSelectedMaterials, dermMaterialsCatalog])

  if (loadErr || (!patient && !loadErr)) {
    if (!patient && !loadErr) {
      return (
        <div className="empty-state">
          جاري التحميل…
        </div>
      )
    }
    return (
      <div className="empty-state">
        {loadErr || 'المريض غير موجود'}
        <div>
          <Link to="/patients" className="btn btn-primary" style={{ display: 'inline-block', marginTop: '1rem' }}>
            العودة للبحث
          </Link>
        </div>
      </div>
    )
  }

  if (!patient || !role) return null

  const renderMoneySyp = (sypValue: number) => {
    const n = Math.round(Number(sypValue) || 0)
    return (
      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{n.toLocaleString('ar-SY')} ل.س</span>
    )
  }

  const financialNonMatchingEntries = financialEntries.filter((x) => {
    if (x.settlementType === 'debt' || x.settlementType === 'credit') return true
    return Math.abs(Number(x.settlementDeltaSyp) || 0) > 0.0001
  })
  let remainingDebt = Number(patient.outstandingDebtSyp) || 0
  let remainingCredit = Number(patient.prepaidCreditSyp) || 0
  const financialOpenEntries = financialNonMatchingEntries
    .map((entry) => {
      const delta = Number(entry.settlementDeltaSyp) || 0
      if (delta < 0) {
        if (!(remainingDebt > 0)) return null
        const unresolved = Math.min(Math.abs(delta), remainingDebt)
        remainingDebt -= unresolved
        return {
          ...entry,
          settlementType: 'debt',
          settlementDeltaSyp: -Math.round(unresolved * 100) / 100,
        }
      }
      if (delta > 0) {
        if (!(remainingCredit > 0)) return null
        const unresolved = Math.min(delta, remainingCredit)
        remainingCredit -= unresolved
        return {
          ...entry,
          settlementType: 'credit',
          settlementDeltaSyp: Math.round(unresolved * 100) / 100,
        }
      }
      return null
    })
    .filter((x): x is FinancialEntry => x != null)

  if (remainingDebt > 0.0001) {
    financialOpenEntries.push({
      id: 'synthetic-debt',
      billingItemId: '',
      businessDate: clinicBusinessDate || '',
      procedureLabel: 'ذمة متبقية على المريض',
      amountDueSyp: remainingDebt,
      appliedAmountSyp: 0,
      receivedAmountSyp: 0,
      settlementDeltaSyp: -Math.round(remainingDebt * 100) / 100,
      settlementType: 'debt',
      method: 'manual',
      receivedAt: null,
      receivedByName: '',
    })
  }
  if (remainingCredit > 0.0001) {
    financialOpenEntries.push({
      id: 'synthetic-credit',
      billingItemId: '',
      businessDate: clinicBusinessDate || '',
      procedureLabel: 'رصيد إضافي متبقٍ للمريض',
      amountDueSyp: 0,
      appliedAmountSyp: 0,
      receivedAmountSyp: remainingCredit,
      settlementDeltaSyp: Math.round(remainingCredit * 100) / 100,
      settlementType: 'credit',
      method: 'manual',
      receivedAt: null,
      receivedByName: '',
    })
  }

  const debtNowSyp = Math.round(Number(patient.outstandingDebtSyp) || 0)
  const debtNowUsd = Number(patient.outstandingDebtUsd) || 0
  const debtNowUsdRounded = Math.round(debtNowUsd * 1e6) / 1e6
  const debtNowSypEquiv =
    debtNowSyp +
    (usdSypRate != null && usdSypRate > 0 && debtNowUsdRounded > 0
      ? Math.round(debtNowUsdRounded * usdSypRate)
      : 0)
  const hasOpenDebt = debtNowSyp > 0 || debtNowUsdRounded > 0
  const debtNow = debtNowSypEquiv > 0 ? debtNowSypEquiv : debtNowSyp
  const settlePreviewSyp = Math.max(0, Math.round(parseFloat(financialSettleSyp) || 0))
  const settleEnteredSyp = settlePreviewSyp
  const settleWillCoverSyp = Math.min(debtNow, settleEnteredSyp)
  const settleWillRemainDebtSyp = Math.max(0, debtNow - settleEnteredSyp)
  const settleWillAddCreditSyp = Math.max(0, settleEnteredSyp - debtNow)

  function formatOpenDebtLabel() {
    const parts: string[] = []
    if (debtNowSyp > 0) parts.push(`${debtNowSyp.toLocaleString('ar-SY')} ل.س`)
    if (debtNowUsdRounded > 0) {
      parts.push(
        `${debtNowUsdRounded.toLocaleString('en-US', { maximumFractionDigits: 6 })} USD`,
      )
    }
    return parts.length ? parts.join(' + ') : '0 ل.س'
  }

  async function confirmDebtSettlement(payment: BillingPaymentRequestBody) {
    if (!id) return
    setDebtPayErr('')
    setDebtPayOk('')
    setDebtPayBusy(true)
    try {
      const result = await api<{
        settlement: {
          enteredSyp: number
          appliedToDebtSyp: number
          debtAfter: number
          extraToCreditSyp: number
        }
        summary: { outstandingDebtSyp: number; outstandingDebtUsd?: number; prepaidCreditSyp: number }
      }>(`/api/patients/${encodeURIComponent(id)}/financial-settlement`, {
        method: 'POST',
        body: JSON.stringify(payment),
      })
      setPatient((prev) =>
        prev
          ? {
              ...prev,
              outstandingDebtSyp: Number(result.summary?.outstandingDebtSyp) || 0,
              outstandingDebtUsd: Number(result.summary?.outstandingDebtUsd) || 0,
              prepaidCreditSyp: Number(result.summary?.prepaidCreditSyp) || 0,
            }
          : prev,
      )
      const applied = Math.round(Number(result.settlement?.appliedToDebtSyp) || 0)
      const afterSyp = Math.round(Number(result.summary?.outstandingDebtSyp) || 0)
      const afterUsd = Number(result.summary?.outstandingDebtUsd) || 0
      const extra = Math.round(Number(result.settlement?.extraToCreditSyp) || 0)
      const entered = Math.round(Number(result.settlement?.enteredSyp) || 0)
      const afterParts = [
        afterSyp > 0 ? `${afterSyp.toLocaleString('ar-SY')} ل.س` : null,
        afterUsd > 0
          ? `${afterUsd.toLocaleString('en-US', { maximumFractionDigits: 6 })} USD`
          : null,
      ].filter(Boolean)
      const afterLabel = afterParts.length ? afterParts.join(' + ') : '0'
      setDebtPayOk(
        extra > 0
          ? `تم استلام ما يعادل ${entered.toLocaleString('ar-SY')} ل.س وخصم ${applied.toLocaleString('ar-SY')} ل.س من الذمة. المتبقي: ${afterLabel} — وأُضيف ${extra.toLocaleString('ar-SY')} ل.س للرصيد الإضافي.`
          : `تم استلام ما يعادل ${entered.toLocaleString('ar-SY')} ل.س وخصم ${applied.toLocaleString('ar-SY')} ل.س من الذمة. المتبقي: ${afterLabel}.`,
      )
      setDebtPayModalOpen(false)
    } catch (e) {
      setDebtPayErr(e instanceof ApiError ? e.message : 'تعذر تسجيل التسديد')
    } finally {
      setDebtPayBusy(false)
    }
  }

  async function postPatientPackage(body: Record<string, unknown>) {
    if (!id) throw new Error('معرّف المريض غير متوفر')
    const data = await api<{
      package: PatientPackage
      summary: { outstandingDebtSyp: number; prepaidCreditSyp: number }
    }>(`/api/patients/${encodeURIComponent(id)}/packages`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    setPatient((prev) =>
      prev
        ? {
            ...prev,
            outstandingDebtSyp: Number(data.summary?.outstandingDebtSyp) || 0,
            prepaidCreditSyp: Number(data.summary?.prepaidCreditSyp) || 0,
            departments:
              body.department === 'solarium'
                ? Array.from(new Set([...(prev.departments || []), 'solarium' as const]))
                : prev.departments,
            sessionPackages: [...(Array.isArray(prev.sessionPackages) ? prev.sessionPackages : []), data.package],
          }
        : prev,
    )
    return data
  }

  async function confirmPackagePayment(payment: BillingPaymentRequestBody) {
    if (!pkgPayModal) return
    setPkgPayModalBusy(true)
    setPkgPayModalErr('')
    try {
      const body: Record<string, unknown> = { ...pkgPayModal.body }
      body.paidAmountSyp = netCollectedSypFromPayment(payment, usdSypRate)
      Object.assign(body, payment)
      await postPatientPackage(body)
      pkgPayModal.onSuccess()
      setPkgPayModal(null)
      setPkgPayModalErr('')
    } catch (e) {
      setPkgPayModalErr(e instanceof ApiError ? e.message : 'تعذر حفظ الباكج')
    } finally {
      setPkgPayModalBusy(false)
    }
  }

  function openPackagePaymentModal(opts: {
    kind: 'laser' | 'solarium'
    totalSyp: number
    subtitle: string
    body: Record<string, unknown>
    onSuccess: () => void
  }) {
    setPkgPayModalErr('')
    setPkgPayModal({
      kind: opts.kind,
      listDueSyp: opts.totalSyp,
      subtitle: opts.subtitle,
      body: opts.body,
      onSuccess: opts.onSuccess,
    })
  }

  return (
    <>
      <div style={{ marginBottom: '1rem' }}>
        <Link to="/patients" style={{ fontSize: '0.9rem' }}>
          ← المرضى
        </Link>
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '1rem',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1 className="page-title" style={{ marginBottom: '0.15rem' }}>
            {patient.name}
          </h1>
          <p className="page-desc" style={{ margin: 0 }}>
            {role === 'dental_branch'
              ? 'ملف المريض — تبويب الأسنان'
              : role === 'dental_assistant'
                ? 'ملف المريض — نظرة عامة والأسنان'
                : 'ملف المريض — تبويبات حسب الصلاحية'}
          </p>
        </div>
        {role !== 'dental_branch' ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={pdfExporting}
            onClick={() => void exportPatientPdf()}
          >
            {pdfExporting ? 'جاري التجهيز…' : 'تصدير الملف PDF'}
          </button>
        ) : null}
      </div>

      <div className="tabs patient-record-tabs" role="tablist">
        {visibleTabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            data-tab-key={t.key}
            className={`tab${tab === t.key ? ' active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && id && (role === 'super_admin' || role === 'reception') && (
        <div className="card" style={{ marginBottom: '1rem' }}>
          <h3 style={{ marginTop: 0 }}>الحساب المالي</h3>
          {/* نفس خدمة ملخص قائمة المرضى — الأرقام متطابقة؛ يُعاد التحميل عند كل فتح للتبويب */}
          <PatientFinancialAccountPanel patientId={id} />
        </div>
      )}

      {tab === 'overview' && (
        <div className="card">
          {canEditPatientProfile ? (
            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '0.5rem',
                flexWrap: 'wrap',
                marginBottom: '0.85rem',
              }}
            >
              {!overviewEdit ? (
                <button type="button" className="btn btn-secondary" onClick={startOverviewEdit}>
                  تعديل البيانات
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={overviewSaving}
                    onClick={cancelOverviewEdit}
                  >
                    إلغاء
                  </button>
                  <button type="button" className="btn btn-primary" disabled={overviewSaving} onClick={() => void saveOverview()}>
                    {overviewSaving ? 'جاري الحفظ…' : 'حفظ'}
                  </button>
                </>
              )}
            </div>
          ) : null}
          {overviewSaveErr ? (
            <p style={{ color: 'var(--danger)', margin: '0 0 0.75rem', fontSize: '0.9rem' }}>{overviewSaveErr}</p>
          ) : null}
          {canEditPatientProfile && overviewEdit ? (
            <>
              <div style={{ display: 'grid', gap: '0.75rem', marginBottom: '1.25rem' }}>
                <div>
                  <label className="form-label" htmlFor="ov-file-number">
                    رقم الإضبارة
                  </label>
                  <input
                    id="ov-file-number"
                    className="input"
                    value={overviewDraft.fileNumber}
                    onChange={(e) => setOverviewDraft((d) => ({ ...d, fileNumber: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="form-label" htmlFor="ov-name">
                    الاسم الكامل
                  </label>
                  <input
                    id="ov-name"
                    className="input"
                    value={overviewDraft.name}
                    onChange={(e) => setOverviewDraft((d) => ({ ...d, name: e.target.value }))}
                  />
                </div>
                <div className="grid-2">
                  <div>
                    <label className="form-label" htmlFor="ov-dob">
                      تاريخ الميلاد
                    </label>
                    <input
                      id="ov-dob"
                      type="date"
                      className="input"
                      value={overviewDraft.dob}
                      onChange={(e) => setOverviewDraft((d) => ({ ...d, dob: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="form-label" htmlFor="ov-marital">
                      الحالة الاجتماعية
                    </label>
                    <input
                      id="ov-marital"
                      className="input"
                      value={overviewDraft.marital}
                      onChange={(e) => setOverviewDraft((d) => ({ ...d, marital: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="form-label" htmlFor="ov-occupation">
                      المهنة
                    </label>
                    <input
                      id="ov-occupation"
                      className="input"
                      value={overviewDraft.occupation}
                      onChange={(e) => setOverviewDraft((d) => ({ ...d, occupation: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="form-label" htmlFor="ov-phone">
                      الهاتف
                    </label>
                    <input
                      id="ov-phone"
                      className="input"
                      dir="ltr"
                      style={{ textAlign: 'right' }}
                      value={overviewDraft.phone}
                      onChange={(e) => setOverviewDraft((d) => ({ ...d, phone: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="form-label" htmlFor="ov-gender">
                      الجنس
                    </label>
                    <select
                      id="ov-gender"
                      className="input"
                      value={overviewDraft.gender}
                      onChange={(e) =>
                        setOverviewDraft((d) => ({
                          ...d,
                          gender: e.target.value as '' | 'male' | 'female',
                        }))
                      }
                    >
                      <option value="">{GENDER_LABELS['']}</option>
                      <option value="male">{GENDER_LABELS.male}</option>
                      <option value="female">{GENDER_LABELS.female}</option>
                    </select>
                  </div>
                </div>
              </div>
              <h3 className="card-title" style={{ fontSize: '0.95rem' }}>
                التاريخ الطبي العام
              </h3>
              <div className="grid-2">
                <div className="fieldset">
                  <legend>سوابق مرضية</legend>
                  <textarea
                    className="textarea"
                    rows={4}
                    value={overviewDraft.medicalHistory}
                    onChange={(e) => setOverviewDraft((d) => ({ ...d, medicalHistory: e.target.value }))}
                  />
                </div>
                <div className="fieldset">
                  <legend>سوابق جراحية</legend>
                  <textarea
                    className="textarea"
                    rows={4}
                    value={overviewDraft.surgicalHistory}
                    onChange={(e) => setOverviewDraft((d) => ({ ...d, surgicalHistory: e.target.value }))}
                  />
                </div>
                <div className="fieldset" style={{ gridColumn: '1 / -1' }}>
                  <legend>تحسس</legend>
                  <textarea
                    className="textarea"
                    rows={3}
                    value={overviewDraft.allergies}
                    onChange={(e) => setOverviewDraft((d) => ({ ...d, allergies: e.target.value }))}
                  />
                </div>
                <div className="fieldset" style={{ gridColumn: '1 / -1' }}>
                  <legend>سوابق دوائية</legend>
                  <textarea
                    className="textarea"
                    rows={3}
                    value={overviewDraft.drugHistory}
                    onChange={(e) => setOverviewDraft((d) => ({ ...d, drugHistory: e.target.value }))}
                  />
                </div>
                <div className="fieldset">
                  <legend>هل يوجد معالجات سابقة؟</legend>
                  <select
                    className="input"
                    value={overviewDraft.previousTreatments}
                    onChange={(e) =>
                      setOverviewDraft((d) => ({
                        ...d,
                        previousTreatments: e.target.value as '' | 'yes' | 'no',
                      }))
                    }
                  >
                    <option value="">{YES_NO_LABELS['']}</option>
                    <option value="yes">{YES_NO_LABELS.yes}</option>
                    <option value="no">{YES_NO_LABELS.no}</option>
                  </select>
                </div>
                <div className="fieldset">
                  <legend>علاجات جلدية قريبة</legend>
                  <select
                    className="input"
                    value={overviewDraft.recentDermTreatments}
                    onChange={(e) =>
                      setOverviewDraft((d) => ({
                        ...d,
                        recentDermTreatments: e.target.value as '' | 'yes' | 'no',
                      }))
                    }
                  >
                    <option value="">{YES_NO_LABELS['']}</option>
                    <option value="yes">{YES_NO_LABELS.yes}</option>
                    <option value="no">{YES_NO_LABELS.no}</option>
                  </select>
                </div>
                <div className="fieldset">
                  <legend>قصة علاج بالريتان</legend>
                  <select
                    className="input"
                    value={overviewDraft.isotretinoinHistory}
                    onChange={(e) =>
                      setOverviewDraft((d) => ({
                        ...d,
                        isotretinoinHistory: e.target.value as '' | 'yes' | 'no',
                      }))
                    }
                  >
                    <option value="">{YES_NO_LABELS['']}</option>
                    <option value="yes">{YES_NO_LABELS.yes}</option>
                    <option value="no">{YES_NO_LABELS.no}</option>
                  </select>
                </div>
                {showFemaleMarriedOverview ? (
                  <>
                    <div className="fieldset">
                      <legend>الحمل</legend>
                      <select
                        className="input"
                        value={overviewDraft.pregnancyStatus}
                        onChange={(e) =>
                          setOverviewDraft((d) => ({
                            ...d,
                            pregnancyStatus: e.target.value as '' | 'pregnant' | 'not_pregnant' | 'planning_pregnancy',
                          }))
                        }
                      >
                        <option value="">{PREGNANCY_LABELS['']}</option>
                        <option value="pregnant">{PREGNANCY_LABELS.pregnant}</option>
                        <option value="not_pregnant">{PREGNANCY_LABELS.not_pregnant}</option>
                        <option value="planning_pregnancy">{PREGNANCY_LABELS.planning_pregnancy}</option>
                      </select>
                    </div>
                    <div className="fieldset">
                      <legend>الإرضاع</legend>
                      <select
                        className="input"
                        value={overviewDraft.lactationStatus}
                        onChange={(e) =>
                          setOverviewDraft((d) => ({
                            ...d,
                            lactationStatus: e.target.value as '' | 'lactating' | 'not_lactating',
                          }))
                        }
                      >
                        <option value="">{LACTATION_LABELS['']}</option>
                        <option value="lactating">{LACTATION_LABELS.lactating}</option>
                        <option value="not_lactating">{LACTATION_LABELS.not_lactating}</option>
                      </select>
                    </div>
                  </>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <div style={{ display: 'grid', gap: '0.75rem', marginBottom: '1.25rem' }}>
                <div>
                  <span className="form-label">رقم الإضبارة</span>
                  <div style={{ fontWeight: 600 }}>{patient.fileNumber || '—'}</div>
                </div>
                <div>
                  <span className="form-label">الاسم الكامل</span>
                  <div style={{ fontWeight: 600 }}>{patient.name}</div>
                </div>
                <div className="grid-2">
                  <div>
                    <span className="form-label">تاريخ الميلاد</span>
                    <div>{patient.dob?.trim() ? patient.dob : '—'}</div>
                  </div>
                  <div>
                    <span className="form-label">الحالة الاجتماعية</span>
                    <div>{patient.marital?.trim() ? patient.marital : '—'}</div>
                  </div>
                  <div>
                    <span className="form-label">المهنة</span>
                    <div>{patient.occupation?.trim() ? patient.occupation : '—'}</div>
                  </div>
                  <div>
                    <span className="form-label">الهاتف</span>
                    <div dir="ltr" style={{ textAlign: 'right' }}>
                      {patient.phone?.trim() ? patient.phone : '—'}
                    </div>
                  </div>
                  <div>
                    <span className="form-label">الجنس</span>
                    <div>
                      {GENDER_LABELS[
                        patient.gender === 'male' || patient.gender === 'female' ? patient.gender : ''
                      ]}
                    </div>
                  </div>
                </div>
              </div>
              <h3 className="card-title" style={{ fontSize: '0.95rem' }}>
                التاريخ الطبي العام
              </h3>
              <div className="grid-2">
                <div className="fieldset">
                  <legend>سوابق مرضية</legend>
                  <p style={{ margin: 0, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                    {patient.medicalHistory?.trim() ? patient.medicalHistory : '—'}
                  </p>
                </div>
                <div className="fieldset">
                  <legend>سوابق جراحية</legend>
                  <p style={{ margin: 0, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                    {patient.surgicalHistory?.trim() ? patient.surgicalHistory : '—'}
                  </p>
                </div>
                <div className="fieldset" style={{ gridColumn: '1 / -1' }}>
                  <legend>تحسس</legend>
                  <p style={{ margin: 0, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                    {patient.allergies?.trim() ? patient.allergies : '—'}
                  </p>
                </div>
                <div className="fieldset" style={{ gridColumn: '1 / -1' }}>
                  <legend>سوابق دوائية</legend>
                  <p style={{ margin: 0, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                    {patient.drugHistory?.trim() ? patient.drugHistory : '—'}
                  </p>
                </div>
                <div className="fieldset">
                  <legend>هل يوجد معالجات سابقة؟</legend>
                  <p style={{ margin: 0, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                    {YES_NO_LABELS[
                      patient.previousTreatments === 'yes' || patient.previousTreatments === 'no'
                        ? patient.previousTreatments
                        : ''
                    ]}
                  </p>
                </div>
                <div className="fieldset">
                  <legend>علاجات جلدية قريبة</legend>
                  <p style={{ margin: 0, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                    {YES_NO_LABELS[
                      patient.recentDermTreatments === 'yes' || patient.recentDermTreatments === 'no'
                        ? patient.recentDermTreatments
                        : ''
                    ]}
                  </p>
                </div>
                <div className="fieldset">
                  <legend>قصة علاج بالريتان</legend>
                  <p style={{ margin: 0, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                    {YES_NO_LABELS[
                      patient.isotretinoinHistory === 'yes' || patient.isotretinoinHistory === 'no'
                        ? patient.isotretinoinHistory
                        : ''
                    ]}
                  </p>
                </div>
                {showFemaleMarriedOverview ? (
                  <>
                    <div className="fieldset">
                      <legend>الحمل</legend>
                      <p style={{ margin: 0, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                        {PREGNANCY_LABELS[
                          patient.pregnancyStatus === 'pregnant' ||
                          patient.pregnancyStatus === 'not_pregnant' ||
                          patient.pregnancyStatus === 'planning_pregnancy'
                            ? patient.pregnancyStatus
                            : ''
                        ]}
                      </p>
                    </div>
                    <div className="fieldset">
                      <legend>الإرضاع</legend>
                      <p style={{ margin: 0, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                        {LACTATION_LABELS[
                          patient.lactationStatus === 'lactating' || patient.lactationStatus === 'not_lactating'
                            ? patient.lactationStatus
                            : ''
                        ]}
                      </p>
                    </div>
                  </>
                ) : null}
              </div>
            </>
          )}

          {id ? <PatientDiscountOverview patientId={id} refreshKey={patient?.sessionPackages?.length} /> : null}

          <h3 className="card-title" style={{ fontSize: '0.95rem', marginTop: '1.5rem' }}>
            سجل الجلسات والمعاينات والمواعيد
          </h3>
          <p className="page-desc" style={{ margin: '0 0 0.75rem', fontSize: '0.85rem' }}>
            {clinicalHistoryIntro(role)}
          </p>
          {clinicalHistoryLoading ? (
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>جاري تحميل السجل…</p>
          ) : clinicalHistoryErr ? (
            <p style={{ color: 'var(--danger)', margin: 0 }}>{clinicalHistoryErr}</p>
          ) : clinicalHistory ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              {showOverviewAppointments(role) ? (
                <div>
                  <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                    المواعيد المحجوزة
                    {role === 'dermatology' ||
                    role === 'dermatology_manager' ||
                    role === 'dermatology_assistant_manager' ? (
                      <span style={{ fontWeight: 400, fontSize: '0.8rem', marginRight: '0.35rem' }}>
                        (المسجّلة باسمك كمقدّم)
                      </span>
                    ) : null}
                  </h4>
                  {clinicalHistory.appointments.length === 0 ? (
                    <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                      لا مواعيد في النطاق المعروض.
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>التاريخ</th>
                            <th>المقدّم</th>
                            <th>نوع الإجراء</th>
                            <th>الوقت</th>
                          </tr>
                        </thead>
                        <tbody>
                          {clinicalHistory.appointments.map((a) => (
                            <tr key={a.id}>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>{a.businessDate}</td>
                              <td>{a.providerName}</td>
                              <td>{a.procedureType || '—'}</td>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                                {a.time}
                                {a.endTime ? ` — ${a.endTime}` : ''}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : null}

              {showOverviewLaser(role) ? (
                <div>
                  <h4 style={{ margin: '0 0 0.35rem', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                    جلسات الليزر
                  </h4>
                  {sessionDeleteErr ? (
                    <p style={{ color: 'var(--danger)', margin: '0 0 0.5rem' }}>{sessionDeleteErr}</p>
                  ) : null}
                  <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0 0 0.5rem' }}>
                    اضغط على صف لعرض كل بيانات الجلسة.
                  </p>
                  {clinicalHistory.laserSessions.length === 0 ? (
                    <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                      لا جلسات ليزر مسجّلة.
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>رقم المعالجة</th>
                            <th>التاريخ والوقت</th>
                            <th>النوع / الغرفة</th>
                            <th>الحالة</th>
                            <th>المعالج</th>
                            <th>المناطق</th>
                            <th>التحصيل</th>
                            <th>ملاحظات</th>
                            {role === 'super_admin' ? <th>إجراء</th> : null}
                          </tr>
                        </thead>
                        <tbody>
                          {clinicalHistory.laserSessions.map((s) => (
                            <tr
                              key={s.id}
                              style={{ cursor: 'pointer' }}
                              title="عرض التفاصيل الكاملة"
                              onClick={() => void openLaserSessionDetail(s)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault()
                                  void openLaserSessionDetail(s)
                                }
                              }}
                              tabIndex={0}
                              role="button"
                            >
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>{s.treatmentNumber}</td>
                              <td style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                                {formatClinicDate(s.createdAt)}
                              </td>
                              <td>
                                {s.laserType} — غرفة {s.room}
                              </td>
                              <td>{laserStatusAr[s.status] ?? s.status}</td>
                              <td>{s.operatorName}</td>
                              <td style={{ fontSize: '0.85rem', maxWidth: 280, verticalAlign: 'top' }}>
                                {s.packageAreaBreakdown ? (
                                  <PackageSessionAreasBreakdownView
                                    breakdown={s.packageAreaBreakdown}
                                    compact
                                  />
                                ) : s.lineItems?.some((li) => !li.isAddon && (li.areaLabel || li.procedureOptionId)) ? (
                                  <span>
                                    {formatPackageAreaList(
                                      s.lineItems
                                        .filter((li) => !li.isAddon)
                                        .map((li) => li.areaLabel.trim())
                                        .filter(Boolean),
                                    )}
                                  </span>
                                ) : (
                                  resolveLaserAreasDisplay(
                                    s.areaIds || [],
                                    s.manualAreaLabels,
                                    laserCatalog,
                                  )
                                )}
                              </td>
                              <td style={{ fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                                {formatLaserCollectedSyp(s.collectedAmountSyp ?? null)}
                              </td>
                              <td style={{ fontSize: '0.85rem' }}>{s.notes?.trim() || '—'}</td>
                              {role === 'super_admin' ? (
                                <td>
                                  {sessionDeleteButton(
                                    s.id,
                                    `ليزر ${s.treatmentNumber}`,
                                  )}
                                </td>
                              ) : null}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : null}

              {showOverviewDerm(role) ? (
                <div>
                  <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                    معاينات وإجراءات الجلدية
                    {role === 'dermatology' ||
                    role === 'dermatology_manager' ||
                    role === 'dermatology_assistant_manager' ? (
                      <span style={{ fontWeight: 400, fontSize: '0.8rem', marginRight: '0.35rem' }}>
                        (المسجّلة باسمك كمقدّم)
                      </span>
                    ) : null}
                  </h4>
                  {clinicalHistory.dermatologyVisits.length === 0 ? (
                    <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                      لا معاينات جلدية في النطاق المعروض.
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>يوم العمل</th>
                            <th>نوع الجلسة</th>
                            <th>المنطقة / المعالجة</th>
                            <th>المقدّم</th>
                            <th>الكلفة (ل.س)</th>
                            <th>الحسم</th>
                            <th>ملاحظات</th>
                            {role === 'super_admin' ? <th>إجراء</th> : null}
                          </tr>
                        </thead>
                        <tbody>
                          {clinicalHistory.dermatologyVisits.map((v) => (
                            <tr key={v.id}>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>{v.businessDate}</td>
                              <td>{v.sessionType || '—'}</td>
                              <td>{v.areaTreatment || '—'}</td>
                              <td>{v.providerName}</td>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>{v.costSyp}</td>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>{v.discountPercent}%</td>
                              <td style={{ fontSize: '0.85rem' }}>{v.notes?.trim() || '—'}</td>
                              {role === 'super_admin' ? (
                                <td>
                                  {sessionDeleteButton(v.id, v.areaTreatment || v.sessionType || 'جلدية')}
                                </td>
                              ) : null}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : null}

              {showOverviewDentalSummary(role) ? (
                <div>
                  <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                    خطة الأسنان (ملخص)
                  </h4>
                  {!clinicalHistory.dentalPlan ? (
                    <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                      لا خطة أسنان مسجّلة لهذا المريض.
                    </p>
                  ) : (
                    <div
                      style={{
                        padding: '0.75rem 1rem',
                        border: '1px solid var(--border)',
                        borderRadius: '8px',
                        fontSize: '0.9rem',
                      }}
                    >
                      <p style={{ margin: '0 0 0.5rem' }}>
                        الحالة:{' '}
                        <strong>
                          {clinicalHistory.dentalPlan.status === 'approved' ? 'معتمدة' : 'مسودّة'}
                        </strong>
                        {clinicalHistory.dentalPlan.approvedAt
                          ? ` — ${formatClinicDate(clinicalHistory.dentalPlan.approvedAt)}`
                          : null}
                      </p>
                      {clinicalHistory.dentalPlan.notes?.trim() ? (
                        <p style={{ margin: '0 0 0.5rem', whiteSpace: 'pre-wrap' }}>
                          {clinicalHistory.dentalPlan.notes.trim()}
                        </p>
                      ) : null}
                      {clinicalHistory.dentalPlan.items?.length ? (
                        <ul style={{ margin: 0, paddingRight: '1.25rem' }}>
                          {clinicalHistory.dentalPlan.items.map((it, idx) => (
                            <li key={idx}>
                              {it.label || it.note || `سن ${it.tooth ?? '—'}`}
                            </li>
                          ))}
                        </ul>
                      ) : !clinicalHistory.dentalPlan.notes?.trim() ? (
                        <p style={{ margin: 0, color: 'var(--text-muted)' }}>لا بنود في الخطة.</p>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {tab === 'account' && (role === 'super_admin' || role === 'reception') && (
        <div className="card">
          <h2 className="card-title">حساب بوابة المريض</h2>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: '-0.35rem', lineHeight: 1.55 }}>
            يستخدم المريض اسم المستخدم وكلمة المرور للدخول إلى{' '}
            <strong dir="ltr" style={{ fontSize: '0.85rem' }}>
              /login
            </strong>
            — لا تُشارك البيانات إلا مع المريض مباشرة. كلمة المرور لا تُخزَّن نصاً ولا يمكن استرجاعها؛ يمكن
            إنشاء كلمة جديدة عند الحاجة.
          </p>
          {portalAccountLoading ? (
            <p style={{ color: 'var(--text-muted)' }}>جاري التحميل…</p>
          ) : portalAccountErr ? (
            <p style={{ color: 'var(--danger)' }}>{portalAccountErr}</p>
          ) : portalAccount ? (
            <div style={{ display: 'grid', gap: '1rem', marginTop: '0.75rem' }}>
              <div
                style={{
                  display: 'grid',
                  gap: '0.5rem',
                  gridTemplateColumns: 'minmax(6rem, auto) 1fr',
                  fontSize: '0.9rem',
                  alignItems: 'start',
                }}
              >
                <span className="form-label" style={{ margin: 0 }}>
                  اسم المستخدم
                </span>
                <span dir="ltr" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {portalAccount.hasPortal ? portalAccount.username : '—'}
                </span>
                <span className="form-label" style={{ margin: 0 }}>
                  حالة الحساب
                </span>
                <span>
                  {portalAccount.hasPortal
                    ? portalAccount.portalEnabled
                      ? 'مفعّل'
                      : 'موقوف'
                    : 'غير مُنشأ'}
                </span>
                <span className="form-label" style={{ margin: 0 }}>
                  آخر دخول
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {portalAccount.lastLoginAt ? formatClinicDate(portalAccount.lastLoginAt) : '—'}
                </span>
                <span className="form-label" style={{ margin: 0 }}>
                  ملاحظة أمنية
                </span>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.88rem' }}>
                  {portalAccount.mustChangePassword
                    ? 'يُطلب من المريض تغيير كلمة المرور عند أول دخول بعد آخر إصدار.'
                    : 'لا يوجد إلزام بتغيير كلمة المرور حالياً.'}
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                {!portalAccount.hasPortal ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={portalActionBusy}
                    onClick={() => {
                      if (!id) return
                      setPortalActionBusy(true)
                      ;(async () => {
                        try {
                          const data = await api<{
                            account: PortalAccountDto
                            portalCredentials: { username: string; password: string }
                          }>(`/api/patients/${encodeURIComponent(id)}/portal/provision`, { method: 'POST' })
                          setPortalAccount(data.account)
                          setPortalRevealCreds({
                            username: data.portalCredentials.username,
                            password: data.portalCredentials.password,
                          })
                        } catch (e) {
                          window.alert(e instanceof ApiError ? e.message : 'تعذر الإنشاء')
                        } finally {
                          setPortalActionBusy(false)
                        }
                      })()
                    }}
                  >
                    {portalActionBusy ? 'جاري الإنشاء…' : 'إنشاء حساب بوابة'}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={portalActionBusy}
                      onClick={() => {
                        if (!id || !portalAccount.username) return
                        void navigator.clipboard.writeText(portalAccount.username)
                      }}
                    >
                      نسخ اسم المستخدم
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={portalActionBusy}
                      onClick={() => {
                        if (!id) return
                        setPortalActionBusy(true)
                        ;(async () => {
                          try {
                            const data = await api<{
                              username: string
                              password: string
                              account: PortalAccountDto
                            }>(`/api/patients/${encodeURIComponent(id)}/portal/regenerate-password`, {
                              method: 'POST',
                            })
                            setPortalAccount(data.account)
                            setPortalRevealCreds({ username: data.username, password: data.password })
                          } catch (e) {
                            window.alert(e instanceof ApiError ? e.message : 'تعذر التجديد')
                          } finally {
                            setPortalActionBusy(false)
                          }
                        })()
                      }}
                    >
                      {portalActionBusy ? 'جاري التجديد…' : 'إصدار كلمة مرور جديدة'}
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {tab === 'packages' && (role === 'super_admin' || role === 'reception') && (
        <div className="card">
          <h2 className="card-title">باكج جلسات الليزر</h2>
          <p style={{ marginTop: '-0.25rem', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
            يُسجَّل باكج الليزر من <strong>قوالب الباكج</strong> المعرفة في النظام. يمكن اختيار{' '}
            <strong>أكثر من قالب معاً</strong>؛ يُجمع النظام تلقائياً أسعار القوالب ومناطقها في باكج واحد. يحدد
            الاستقبال عدد الجلسات وإجمالي السعر، ثم تُفتح <strong>نافذة التحصيل</strong> (ليرة/دولار، كاش/بنك، ترجيع،
            ذمة، رصيد إضافي) عند الضغط على «حفظ الباكج وتحصيل».
          </p>
          <div style={{ marginTop: '0.75rem' }}>
            <span className="form-label" style={{ display: 'block' }}>
              قوالب الباكج (اختر واحداً أو أكثر)
            </span>
            {laserPkgTplLoading ? (
              <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', margin: '0.35rem 0 0' }}>جاري تحميل القوالب…</p>
            ) : !laserPkgTplLoading && laserPkgTemplates.length === 0 ? (
              <p style={{ fontSize: '0.82rem', color: 'var(--amber)', margin: '0.35rem 0 0' }}>
                لا توجد قوالب باكج ليزر في النظام. أضف قالباً من صفحة الغرف والتخصيص أولاً.
              </p>
            ) : (
              <div
                style={{
                  marginTop: '0.35rem',
                  maxWidth: 560,
                  maxHeight: 220,
                  overflowY: 'auto',
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  padding: '0.5rem 0.65rem',
                  display: 'grid',
                  gap: '0.35rem',
                }}
              >
                {laserPkgTemplates.map((t) => {
                  const checked = laserTplPickIds.includes(t.id)
                  return (
                    <label
                      key={t.id}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '0.45rem',
                        cursor: packageBusy || pkgPayModalBusy ? 'default' : 'pointer',
                        opacity: packageBusy || pkgPayModalBusy ? 0.65 : 1,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={packageBusy || pkgPayModalBusy}
                        onChange={() => {
                          setLaserTplPickIds((prev) => {
                            const next = checked ? prev.filter((x) => x !== t.id) : [...prev, t.id]
                            applyLaserTemplateSelection(next)
                            return next
                          })
                        }}
                      />
                      <span style={{ fontSize: '0.88rem', lineHeight: 1.45 }}>
                        <strong>{t.name}</strong>
                        <span style={{ color: 'var(--text-muted)' }}>
                          {' '}
                          — {Number(t.listPriceSyp || 0).toLocaleString('ar-SY')} ل.س — {t.areaCount} منطقة
                        </span>
                      </span>
                    </label>
                  )
                })}
              </div>
            )}
            {selectedLaserTemplates.length > 0 ? (
              <p style={{ fontSize: '0.84rem', color: 'var(--text-muted)', margin: '0.45rem 0 0' }}>
                المختار: <strong>{selectedLaserTemplates.length}</strong> باكج — إجمالي القوالب:{' '}
                <strong>{laserTplCombinedListPrice.toLocaleString('ar-SY')} ل.س</strong> — مجموع المناطق:{' '}
                <strong>{laserTplCombinedAreaCount}</strong>
              </p>
            ) : null}
          </div>
          <div className="grid-2" style={{ marginTop: '0.75rem' }}>
            <div>
              <label className="form-label">اسم الباكج (من القالب)</label>
              <input
                className="input"
                value={packageTitle}
                disabled={packageBusy || pkgPayModalBusy || laserTplPickIds.length > 0}
                onChange={(e) => setPackageTitle(e.target.value)}
                placeholder={laserTplPickIds.length > 0 ? 'يُملأ من القوالب المختارة' : 'اختر قالباً واحداً على الأقل'}
              />
            </div>
            <div>
              <label className="form-label">عدد الجلسات</label>
              <input
                className="input"
                inputMode="numeric"
                disabled={packageBusy || pkgPayModalBusy}
                value={packageSessionsCount}
                onChange={(e) => setPackageSessionsCount(e.target.value)}
                placeholder="6"
              />
            </div>
            <div>
              <label className="form-label">إجمالي سعر الباكج (ل.س)</label>
              <input
                className="input"
                inputMode="decimal"
                disabled={packageBusy || pkgPayModalBusy}
                value={packageTotalSyp}
                onChange={(e) => setPackageTotalSyp(e.target.value)}
                placeholder="0"
              />
            </div>
          </div>
          {laserTplPickIds.length > 0 && laserSaleAreas.length > 0 ? (
            <div style={{ marginTop: '0.75rem' }}>
              <label className="form-label">عدد الجلسات لكل منطقة</label>
              <p style={{ margin: '0 0 0.4rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                لكل منطقة رصيد مستقل. اتركه فارغاً ليأخذ «عدد الجلسات» أعلاه ({packageSessionsCount || '—'}).
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                {laserSaleAreas.map((a) => (
                  <label key={a.key} style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.86rem' }}>
                    {a.label}
                    <input
                      className="input"
                      style={{ width: 70 }}
                      inputMode="numeric"
                      disabled={packageBusy || pkgPayModalBusy}
                      placeholder={packageSessionsCount || ''}
                      value={laserSaleAreaCounts[a.key] ?? ''}
                      onChange={(e) => setLaserSaleAreaCounts((prev) => ({ ...prev, [a.key]: e.target.value }))}
                    />
                  </label>
                ))}
              </div>
            </div>
          ) : null}
          <div style={{ marginTop: '0.75rem' }}>
            <label className="form-label">ملاحظات</label>
            <textarea
              className="textarea"
              rows={2}
              disabled={packageBusy || pkgPayModalBusy}
              value={packageNotes}
              onChange={(e) => setPackageNotes(e.target.value)}
              placeholder="ملاحظات إضافية على الباكج..."
            />
          </div>
          {packageErr ? <p style={{ color: 'var(--danger)', marginTop: '0.65rem' }}>{packageErr}</p> : null}
          {packageOk ? <p style={{ color: 'var(--success)', marginTop: '0.65rem' }}>{packageOk}</p> : null}
          <button
            type="button"
            className="btn btn-primary"
            style={{ marginTop: '0.9rem' }}
            disabled={
              packageBusy || pkgPayModalBusy || laserTplPickIds.length === 0 || laserPkgTemplates.length === 0
            }
            onClick={async () => {
              if (!id) return
              setPackageErr('')
              setPackageOk('')
              if (laserTplPickIds.length === 0) {
                setPackageErr('اختر قالب باكج ليزر واحداً على الأقل من القائمة.')
                return
              }
              const sessionsCount = Math.max(1, parseInt(packageSessionsCount || '0', 10) || 0)
              if (!sessionsCount) {
                setPackageErr('حدد عدد جلسات صالح.')
                return
              }
              const totalSyp = Math.max(0, Math.round(parseFloat(packageTotalSyp) || 0))
              if (!Number.isFinite(totalSyp) || totalSyp < 0) {
                setPackageErr('أدخل إجمالي سعر الباكج بالليرة.')
                return
              }
              const areaSessionCounts: Record<string, number> = {}
              for (const a of laserSaleAreas) {
                const raw = (laserSaleAreaCounts[a.key] || '').trim()
                if (!raw) continue
                const n = Number(raw)
                if (!Number.isInteger(n) || n < 1 || n > 200) {
                  setPackageErr(`عدد جلسات منطقة «${a.label}» يجب أن يكون بين 1 و 200.`)
                  return
                }
                areaSessionCounts[a.key] = n
              }
              const areaSummary = laserSaleAreas
                .map((a) => `${a.label} ${areaSessionCounts[a.key] ?? sessionsCount}`)
                .join('، ')
              const body: Record<string, unknown> = {
                areaSessionCounts,
                department: 'laser',
                title: packageTitle.trim() || undefined,
                sessionsCount,
                packageTotalSyp: totalSyp,
                notes: packageNotes.trim(),
                laserPackageTemplateIds: laserTplPickIds,
              }
              const resetLaserPackageForm = () => {
                setPackageOk('تم حفظ الباكج بنجاح.')
                setPackageTitle('')
                setPackageSessionsCount('6')
                setPackageTotalSyp('')
                setPackageNotes('')
                setLaserTplPickIds([])
                setLaserSaleAreas([])
                setLaserSaleAreaCounts({})
              }
              openPackagePaymentModal({
                kind: 'laser',
                totalSyp,
                subtitle: `${patient?.name || 'مريض'} — باكج ليزر (${areaSummary || `${sessionsCount} جلسة`})`,
                body,
                onSuccess: resetLaserPackageForm,
              })
            }}
          >
            {packageBusy ? 'جاري الحفظ…' : 'حفظ الباكج وتحصيل'}
          </button>

          <h2 className="card-title" style={{ marginTop: '1.75rem' }}>
            باكج سولاريوم
          </h2>
          <p style={{ marginTop: '-0.25rem', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
            أدخل عدد الجلسات وإجمالي سعر الباكج، ثم اضغط «حفظ الباكج وتحصيل» لفتح نافذة التحصيل (ليرة/دولار، كاش/بنك،
            ترجيع، ذمة، رصيد إضافي) — يُسجَّل المبلغ المحصَّل في الجرد مباشرةً بنفس منطق التحصيل في النظام.
          </p>
          <div className="grid-2" style={{ marginTop: '0.75rem' }}>
            <div>
              <label className="form-label">عدد جلسات الباكج</label>
              <input
                className="input"
                inputMode="numeric"
                disabled={packageBusy || pkgPayModalBusy}
                value={solariumPkgSessions}
                onChange={(e) => setSolariumPkgSessions(e.target.value)}
                placeholder="10"
              />
            </div>
            <div>
              <label className="form-label">إجمالي سعر الباكج (ل.س)</label>
              <input
                className="input"
                inputMode="decimal"
                disabled={packageBusy || pkgPayModalBusy}
                value={solariumPkgTotal}
                onChange={(e) => setSolariumPkgTotal(e.target.value)}
                placeholder="0"
              />
            </div>
          </div>
          <div style={{ marginTop: '0.75rem' }}>
            <label className="form-label">ملاحظات (اختياري)</label>
            <textarea
              className="textarea"
              rows={2}
              disabled={packageBusy || pkgPayModalBusy}
              value={solariumPkgNotes}
              onChange={(e) => setSolariumPkgNotes(e.target.value)}
              placeholder="ملاحظات على الباكج…"
            />
          </div>
          {solariumPkgErr ? <p style={{ color: 'var(--danger)', marginTop: '0.65rem' }}>{solariumPkgErr}</p> : null}
          {solariumPkgOk ? <p style={{ color: 'var(--success)', marginTop: '0.65rem' }}>{solariumPkgOk}</p> : null}
          <button
            type="button"
            className="btn btn-primary"
            style={{ marginTop: '0.9rem' }}
            disabled={packageBusy || pkgPayModalBusy}
            onClick={async () => {
              if (!id) return
              setSolariumPkgErr('')
              setSolariumPkgOk('')
              const sessionsCount = Math.max(1, parseInt(solariumPkgSessions || '0', 10) || 0)
              if (!sessionsCount || sessionsCount > 200) {
                setSolariumPkgErr('حدد عدد جلسات بين 1 و 200.')
                return
              }
              const totalSyp = Math.max(0, Math.round(parseFloat(solariumPkgTotal) || 0))
              if (!Number.isFinite(totalSyp) || totalSyp < 0) {
                setSolariumPkgErr('أدخل إجمالي سعر الباكج بالليرة.')
                return
              }
              const body: Record<string, unknown> = {
                department: 'solarium',
                sessionsCount,
                packageTotalSyp: totalSyp,
                notes: solariumPkgNotes.trim(),
              }
              const resetSolariumPackageForm = () => {
                setSolariumPkgOk('تم حفظ باكج السولاريوم بنجاح.')
                setSolariumPkgSessions('10')
                setSolariumPkgTotal('')
                setSolariumPkgNotes('')
              }
              openPackagePaymentModal({
                kind: 'solarium',
                totalSyp,
                subtitle: `${patient?.name || 'مريض'} — باكج سولاريوم (${sessionsCount} جلسة)`,
                body,
                onSuccess: resetSolariumPackageForm,
              })
            }}
          >
            {pkgPayModalBusy ? 'جاري الحفظ…' : 'حفظ الباكج وتحصيل'}
          </button>

          <h3 className="card-title" style={{ marginTop: '1.35rem', fontSize: '0.95rem' }}>
            الباكجات المسجلة
          </h3>
          {patientPackages.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>لا توجد باكجات مسجلة لهذا المريض.</p>
          ) : (
            <div style={{ display: 'grid', gap: '0.8rem' }}>
              {patientPackages.map((pkg) => {
                const pkgUsed = patientPackageHasUsedSession(pkg)
                const canDeletePkg =
                  !pkgUsed &&
                  (role === 'super_admin' || (role === 'reception' && pkg.department === 'solarium'))
                const canPausePkg = pkg.department === 'laser' || pkg.department === 'solarium'
                return (
                <div key={pkg.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '0.8rem' }}>
                  {pkg.department === 'solarium' && (() => {
                    const remainingSessions = pkg.sessions.filter((s) => !s.completedByReception).length
                    return (
                      <p style={{ margin: '0 0 0.45rem', fontSize: '0.86rem', color: 'var(--text-muted)' }}>
                        الجلسات المتبقية: <strong style={{ color: 'var(--text)' }}>{remainingSessions}</strong> من{' '}
                        <strong style={{ color: 'var(--text)' }}>{pkg.sessionsCount || pkg.sessions.length}</strong>
                      </p>
                    )
                  })()}
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <strong>
                        {pkg.title ||
                          (pkg.department === 'solarium'
                            ? `باكج سولاريوم (${pkg.sessionsCount} جلسة)`
                            : `باكج ليزر (${pkg.sessionsCount} جلسة)`)}
                      </strong>
                      <span
                        className="chip"
                        style={{
                          fontSize: '0.72rem',
                          background:
                            pkg.department === 'solarium' ? 'rgba(245, 158, 11, 0.18)' : 'var(--surface-2)',
                        }}
                      >
                        {pkg.department === 'solarium' ? 'سولاريوم' : 'ليزر'}
                      </span>
                    </div>
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>
                      {pkg.createdAt ? formatClinicDate(pkg.createdAt) : '—'}
                    </span>
                  </div>
                  {canPausePkg ? (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '0.45rem',
                        alignItems: 'center',
                        marginBottom: '0.35rem',
                      }}
                    >
                      {pkg.suspended ? (
                        <span
                          className="chip"
                          style={{ fontSize: '0.72rem', background: 'var(--warning-dim)', color: 'var(--amber)' }}
                        >
                          موقوف مؤقتاً
                        </span>
                      ) : null}
                      {pkg.department === 'laser' && pkg.areaCount ? (
                        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          مناطق ضمن الباكج: <strong>{pkg.areaCount}</strong>
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: '0.78rem' }}
                        disabled={packageBusy || pkgPayModalBusy}
                        onClick={async () => {
                          if (!id) return
                          setPackageErr('')
                          setPackageOk('')
                          setSolariumPkgErr('')
                          setSolariumPkgOk('')
                          setPackageBusy(true)
                          try {
                            const data = await api<{ package: PatientPackage }>(
                              `/api/patients/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkg.id)}`,
                              {
                                method: 'PATCH',
                                body: JSON.stringify({ suspended: !pkg.suspended }),
                              },
                            )
                            setPatient((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    sessionPackages: (prev.sessionPackages || []).map((x) =>
                                      String(x.id) === String(pkg.id) ? data.package : x,
                                    ),
                                  }
                                : prev,
                            )
                            const msg = pkg.suspended ? 'تم تفعيل الباكج.' : 'تم إيقاف الباكج مؤقتاً.'
                            if (pkg.department === 'solarium') setSolariumPkgOk(msg)
                            else setPackageOk(msg)
                          } catch (e) {
                            const msg = e instanceof ApiError ? e.message : 'تعذر تحديث الباكج'
                            if (pkg.department === 'solarium') setSolariumPkgErr(msg)
                            else setPackageErr(msg)
                          } finally {
                            setPackageBusy(false)
                          }
                        }}
                      >
                        {pkg.suspended ? 'تفعيل الباكج' : 'إيقاف مؤقت'}
                      </button>
                    </div>
                  ) : null}
                  {canDeletePkg ? (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ fontSize: '0.78rem', marginBottom: '0.35rem', color: 'var(--danger)' }}
                      disabled={packageBusy || pkgPayModalBusy}
                      onClick={async () => {
                        if (!id) return
                        const label =
                          pkg.title ||
                          (pkg.department === 'solarium'
                            ? `باكج سولاريوم (${pkg.sessionsCount} جلسة)`
                            : `باكج ليزر (${pkg.sessionsCount} جلسة)`)
                        if (
                          !window.confirm(
                            `حذف «${label}» من ملف المريض؟\n\nيُسمح فقط لأن لم تُستهلك أي جلسة. سيُعاد تعديل الذمة/الرصيد الإضافي الناتج عن هذا الباكج. سجلات التحصيل المالية السابقة تبقى في النظام.`,
                          )
                        ) {
                          return
                        }
                        setPackageErr('')
                        setPackageOk('')
                        setPackageBusy(true)
                        try {
                          const data = await api<{
                            ok: boolean
                            summary: { outstandingDebtSyp: number; prepaidCreditSyp: number }
                          }>(
                            `/api/patients/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkg.id)}`,
                            { method: 'DELETE' },
                          )
                          setPatient((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  outstandingDebtSyp: Number(data.summary?.outstandingDebtSyp) || 0,
                                  prepaidCreditSyp: Number(data.summary?.prepaidCreditSyp) || 0,
                                  sessionPackages: (prev.sessionPackages || []).filter(
                                    (x) => String(x.id) !== String(pkg.id),
                                  ),
                                }
                              : prev,
                          )
                          setPackageOk('تم حذف الباكج وتحديث رصيد المريض.')
                        } catch (e) {
                          setPackageErr(e instanceof ApiError ? e.message : 'تعذر حذف الباكج')
                        } finally {
                          setPackageBusy(false)
                        }
                      }}
                    >
                      حذف الباكج
                    </button>
                  ) : pkgUsed &&
                    (role === 'super_admin' || (role === 'reception' && pkg.department === 'solarium')) ? (
                    <p style={{ margin: '0 0 0.35rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      لا يمكن حذف الباكج بعد استهلاك جلسة. يمكن إيقافه مؤقتاً.
                    </p>
                  ) : null}
                  {(pkg.discountAmountSyp ?? 0) > 0 && (pkg.listPriceSyp ?? 0) > pkg.packageTotalSyp ? (
                    <p style={{ margin: '0.45rem 0 0', fontSize: '0.86rem' }}>
                      السعر الأصلي: <strong>{renderMoneySyp(pkg.listPriceSyp ?? 0)}</strong> — الخصم:{' '}
                      <strong style={{ color: 'var(--danger)' }}>
                        {displayPercent(pkg.discountPercent ?? 0).toLocaleString('ar-SY')}% (−
                        {renderMoneySyp(pkg.discountAmountSyp ?? 0)})
                      </strong>
                    </p>
                  ) : null}
                  <p style={{ margin: '0.45rem 0', fontSize: '0.88rem' }}>
                    {(pkg.discountAmountSyp ?? 0) > 0 ? 'السعر بعد الخصم' : 'إجمالي الباكج'}:{' '}
                    <strong>{renderMoneySyp(pkg.packageTotalSyp)}</strong> — المدفوع:{' '}
                    <strong>{renderMoneySyp(pkg.paidAmountSyp)}</strong>
                  </p>
                  <p style={{ margin: '0 0 0.45rem', fontSize: '0.86rem', color: 'var(--text-muted)' }}>
                    حالة التسوية:{' '}
                    {pkg.settlementDeltaSyp < 0
                      ? `ذمة ${Math.abs(pkg.settlementDeltaSyp).toLocaleString('ar-SY')} ل.س`
                      : pkg.settlementDeltaSyp > 0
                        ? `رصيد إضافي ${pkg.settlementDeltaSyp.toLocaleString('ar-SY')} ل.س`
                        : 'متوازن'}
                    {pkg.department === 'solarium' && pkg.paidAmountSyp > 0 ? (
                      <> — المدفوع عند الإنشاء يظهر في الجرد المالي ضمن السولاريوم.</>
                    ) : null}
                  </p>
                  {pkg.department === 'laser' && id ? (
                    <LaserPackageAreaLedgerCard
                      patientId={id}
                      role={role}
                      ledger={laserLedger.data?.packages.find((l) => l.packageId === pkg.id)}
                      onChanged={(next) => laserLedger.setData(next)}
                    />
                  ) : null}
                  {laserLedger.err && pkg.department === 'laser' ? (
                    <p style={{ color: 'var(--danger)', fontSize: '0.84rem' }}>{laserLedger.err}</p>
                  ) : null}
                  {pkg.department === 'solarium' ? (
                  <div style={{ display: 'grid', gap: '0.4rem' }}>
                    {pkg.sessions.map((s) => (
                      <label
                        key={s.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.5rem',
                          border: '1px solid var(--border)',
                          borderRadius: 8,
                          padding: '0.45rem 0.55rem',
                          fontSize: '0.88rem',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={s.completedByReception}
                          disabled={
                            s.completedByReception || packageBusy || pkgPayModalBusy || pkg.suspended === true
                          }
                          onChange={async (e) => {
                            if (!id) return
                            const nextCompleted = e.target.checked
                            if (!nextCompleted) return
                            setPackageErr('')
                            setPackageOk('')
                            setPackageBusy(true)
                            try {
                              const data = await api<{ package: PatientPackage }>(
                                `/api/patients/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkg.id)}/sessions/${encodeURIComponent(s.id)}`,
                                {
                                  method: 'PATCH',
                                  body: JSON.stringify({ completed: true }),
                                },
                              )
                              setPatient((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      sessionPackages: (prev.sessionPackages || []).map((x) =>
                                        x.id === pkg.id ? data.package : x,
                                      ),
                                    }
                                  : prev,
                              )
                              setPackageOk(
                                pkg.department === 'solarium'
                                  ? 'تم تسجيل استهلاك جلسة السولاريوم.'
                                  : 'تم تثبيت إتمام جلسة الباكج.',
                              )
                            } catch (err) {
                              setPackageErr(err instanceof ApiError ? err.message : 'تعذر تحديث جلسة الباكج')
                            } finally {
                              setPackageBusy(false)
                            }
                          }}
                        />
                        <span>
                          {s.label}
                          {pkg.department === 'solarium' ? (
                            <span style={{ color: 'var(--text-muted)' }}>
                              {' '}
                              — {s.completedByReception ? 'تم استهلاك الجلسة' : 'لم تُستهلك بعد — انقر لتسجيل الزيارة'}
                            </span>
                          ) : s.linkedLaserSessionId ? (
                            <>
                              <span style={{ color: 'var(--text-muted)' }}> — مرتبطة بجلسة ليزر</span>
                              {(() => {
                                const ls = clinicalHistory?.laserSessions.find(
                                  (x) => x.id === s.linkedLaserSessionId,
                                )
                                if (!ls?.packageAreaBreakdown) return null
                                return (
                                  <span
                                    style={{
                                      display: 'block',
                                      marginTop: '0.35rem',
                                      paddingRight: '0.15rem',
                                    }}
                                  >
                                    <PackageSessionAreasBreakdownView
                                      breakdown={ls.packageAreaBreakdown}
                                      compact
                                    />
                                  </span>
                                )
                              })()}
                            </>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}> — بانتظار تسجيل الجلسة</span>
                          )}
                        </span>
                      </label>
                    ))}
                  </div>
                  ) : null}
                  {pkg.notes ? (
                    <p style={{ margin: '0.55rem 0 0', color: 'var(--text-muted)', fontSize: '0.83rem' }}>
                      {pkg.notes}
                    </p>
                  ) : null}
                </div>
                )
              })}
              <LaserAddonServicesList services={laserLedger.data?.addonServices || []} />
            </div>
          )}
        </div>
      )}

      {tab === 'debt_settlement' && (role === 'super_admin' || role === 'reception') && (
        <div className="card">
          <h2 className="card-title">تسديد ذمم</h2>
          <p style={{ marginTop: '-0.25rem', color: 'var(--text-muted)', fontSize: '0.88rem', lineHeight: 1.55 }}>
            تسجيل مبلغ دفعّه المريض ليُخصم من إجمالي الذمة المفتوحة على ملفه. يُوزَّع المبلغ على الأقسام (ليزر، جلدية، …) حسب
            الجلسات التي سبّبت الذمة، ويُضاف إلى مالية القسم المعني في التقارير.
          </p>
          <div
            style={{
              marginTop: '0.75rem',
              padding: '0.65rem 0.75rem',
              borderRadius: 10,
              border: '1px solid var(--border)',
              background: 'var(--surface-solid)',
            }}
          >
            <span className="form-label">إجمالي الذمة الحالية</span>
            <div style={{ marginTop: '0.2rem', fontWeight: 700, fontSize: '1.15rem' }}>
              {formatOpenDebtLabel()}
            </div>
            {debtNowUsdRounded > 0 ? (
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                الذمة بالدولار تبقى مسجّلة بالدولار؛ عند التسديد بالليرة يُستخدم سعر صرف يوم التسديد.
              </p>
            ) : null}
          </div>
          {!clinicDayActive ? (
            <p style={{ color: 'var(--warning)', marginTop: '0.85rem', fontSize: '0.88rem' }}>
              يوم العمل غير مفعّل — لا يمكن تسجيل تسديد الذمة حتى يفعّل المدير اليوم.
            </p>
          ) : !hasOpenDebt ? (
            <p style={{ color: 'var(--success)', marginTop: '0.85rem', marginBottom: 0 }}>
              لا توجد ذمة مفتوحة على هذا المريض حالياً.
            </p>
          ) : (
            <>
              <p style={{ marginTop: '0.85rem', fontSize: '0.88rem', color: 'var(--text-muted)', lineHeight: 1.55 }}>
                استخدم نافذة التحصيل الموحّدة لتسديد الذمة بالليرة، بالدولار، أو بالعملتين معاً (كاش أو بنك)، بنفس
                طريقة تحصيل الجلسات والباكجات. يُقارن المبلغ بالصافي المحاسبي بالليرة حسب سعر صرف يوم العمل.
              </p>
              {debtPayErr ? <p style={{ color: 'var(--danger)', marginTop: '0.75rem' }}>{debtPayErr}</p> : null}
              {debtPayOk ? <p style={{ color: 'var(--success)', marginTop: '0.75rem' }}>{debtPayOk}</p> : null}
              <button
                type="button"
                className="btn btn-primary"
                style={{ marginTop: '1rem' }}
                disabled={debtPayBusy}
                onClick={() => {
                  setDebtPayErr('')
                  setDebtPayOk('')
                  setDebtPayModalOpen(true)
                }}
              >
                تسديد الذمة…
              </button>
            </>
          )}
        </div>
      )}

      {tab === 'financial' && (role === 'super_admin' || role === 'reception') && (
        <div className="card">
          <h2 className="card-title">السجل المالي للمريض</h2>
          <div
            className="grid-2"
            style={{ marginBottom: '0.75rem', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}
          >
            <div>
              <span className="form-label">إجمالي الذمم</span>
              <div style={{ marginTop: '0.15rem', fontWeight: 700 }}>
                {formatOpenDebtLabel()}
              </div>
            </div>
            <div>
              <span className="form-label">الرصيد الإضافي</span>
              <div style={{ marginTop: '0.15rem', fontWeight: 700 }}>
                {renderMoneySyp(Number(patient.prepaidCreditSyp) || 0)}
              </div>
            </div>
            <div>
              <span className="form-label">رصيد إضافي للأسنان</span>
              <div style={{ marginTop: '0.15rem', fontWeight: 700 }}>
                {renderMoneySyp(Number(patient.prepaidCreditDentalSyp) || 0)}
              </div>
            </div>
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.86rem', marginTop: '-0.15rem' }}>
            اضغط على أي سطر لإضافة دفعة وتسوية الذمة تلقائياً.
          </p>
          {financialErr ? <p style={{ color: 'var(--danger)', marginTop: 0 }}>{financialErr}</p> : null}
          {financialLoading ? (
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>جاري التحميل…</p>
          ) : financialOpenEntries.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>لا توجد جلسات غير مطابقة حالياً.</p>
          ) : (
            <div className="table-wrap" style={{ marginTop: '0.5rem' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>التاريخ</th>
                    <th>الإجراء</th>
                    <th>سعر الجلسة</th>
                    <th>المستلم</th>
                    <th>الفرق</th>
                    <th>التصنيف</th>
                  </tr>
                </thead>
                <tbody>
                  {financialOpenEntries.map((x) => (
                    <tr
                      key={x.id}
                      role="button"
                      tabIndex={0}
                      style={{ cursor: 'pointer' }}
                      onClick={() => {
                        setFinancialSettleErr('')
                        setFinancialSettleSyp('')
                        setFinancialSettleOpen(true)
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return
                        e.preventDefault()
                        setFinancialSettleErr('')
                        setFinancialSettleSyp('')
                        setFinancialSettleOpen(true)
                      }}
                    >
                      <td>{x.businessDate || '—'}</td>
                      <td>{x.procedureLabel || '—'}</td>
                      <td>{renderMoneySyp(Number(x.amountDueSyp) || 0)}</td>
                      <td>{renderMoneySyp(Number(x.receivedAmountSyp) || 0)}</td>
                      <td>{renderMoneySyp(Number(x.settlementDeltaSyp) || 0)}</td>
                      <td>
                        {x.settlementType === 'debt'
                          ? 'ذمة'
                          : x.settlementType === 'credit'
                            ? 'رصيد إضافي'
                            : 'غير مطابق'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {financialSettleOpen && (role === 'super_admin' || role === 'reception') && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => {
            if (financialSettleBusy) return
            setFinancialSettleOpen(false)
          }}
        >
          <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <h3 className="card-title" style={{ marginTop: 0 }}>
              إضافة دفعة إلى حساب المريض
            </h3>
            <p style={{ color: 'var(--text-muted)', marginTop: '-0.2rem', fontSize: '0.87rem' }}>
              يتم مقارنة المبلغ المُدخل مع إجمالي الذمة الحالية ومعالجته تلقائياً (جزئي/مطابق/فائض).
            </p>

            <PaymentChannelFields
              channel={financialSettleChannel}
              bankName={financialSettleBankName}
              onChannelChange={setFinancialSettleChannel}
              onBankNameChange={setFinancialSettleBankName}
              disabled={financialSettleBusy}
              namePrefix="fin-settle"
              banks={paymentBanks}
              banksLoading={paymentBanksLoading}
            />
            <div style={{ marginTop: '0.5rem' }}>
              <label className="form-label">المبلغ المدخل (ل.س)</label>
              <input
                className="input"
                inputMode="decimal"
                value={financialSettleSyp}
                onChange={(e) => setFinancialSettleSyp(e.target.value)}
                placeholder="0"
                disabled={financialSettleBusy}
                style={{ marginTop: '0.25rem' }}
              />
            </div>

            <div style={{ marginTop: '0.5rem', display: 'grid', gap: '0.35rem', fontSize: '0.87rem' }}>
              <div>
                الذمة الحالية: <strong>{renderMoneySyp(debtNow)}</strong>
              </div>
              <div>
                سيُغطّى من الذمة: <strong>{renderMoneySyp(settleWillCoverSyp)}</strong>
              </div>
              <div>
                الذمة المتبقية بعد العملية: <strong>{renderMoneySyp(settleWillRemainDebtSyp)}</strong>
              </div>
              <div>
                الرصيد الإضافي الناتج: <strong>{renderMoneySyp(settleWillAddCreditSyp)}</strong>
              </div>
            </div>

            {financialSettleErr ? (
              <p style={{ color: 'var(--danger)', marginTop: '0.6rem' }}>{financialSettleErr}</p>
            ) : null}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.85rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={financialSettleBusy}
                onClick={() => setFinancialSettleOpen(false)}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={financialSettleBusy}
                onClick={async () => {
                  if (!id) return
                  setFinancialSettleErr('')
                  const syp = Math.max(0, Math.round(parseFloat(financialSettleSyp) || 0))
                  if (!(syp > 0)) {
                    setFinancialSettleErr('أدخل مبلغاً بالليرة.')
                    return
                  }
                  const chErr = validatePaymentChannelBeforeSubmit(financialSettleChannel, financialSettleBankName)
                  if (chErr) {
                    setFinancialSettleErr(chErr)
                    return
                  }
                  setFinancialSettleBusy(true)
                  try {
                    const result = await api<{
                      summary: { outstandingDebtSyp: number; prepaidCreditSyp: number }
                    }>(`/api/patients/${encodeURIComponent(id)}/financial-settlement`, {
                      method: 'POST',
                      body: JSON.stringify({
                        amountSyp: syp,
                        paymentChannel: financialSettleChannel,
                        bankName: financialSettleChannel === 'bank' ? financialSettleBankName.trim() : undefined,
                      }),
                    })
                    setPatient((prev) =>
                      prev
                        ? {
                            ...prev,
                            outstandingDebtSyp: Number(result.summary?.outstandingDebtSyp) || 0,
                            prepaidCreditSyp: Number(result.summary?.prepaidCreditSyp) || 0,
                          }
                        : prev,
                    )
                    await refreshFinancialLedger()
                    setFinancialSettleOpen(false)
                    setFinancialSettleSyp('')
                    setFinancialSettleChannel('cash')
                    setFinancialSettleBankName('')
                  } catch (e) {
                    setFinancialSettleErr(e instanceof ApiError ? e.message : 'تعذر تنفيذ التسوية')
                  } finally {
                    setFinancialSettleBusy(false)
                  }
                }}
              >
                {financialSettleBusy ? 'جاري المعالجة…' : 'تأكيد التسوية'}
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'sessions' &&
        (role === 'super_admin' || role === 'reception' ? (
          <div className="card">
            <h2 className="card-title">جلسات وتحصيل (استقبال)</h2>
            <p style={{ marginTop: '-0.25rem', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
              أنشئ بند تحصيل للمريض بأي قسم مع تحديد المقدّم. يمكن لاحقاً إكمال الوصف الطبي والمواد من الاستقبال أو من
              المقدّم نفسه. مبلغ التحصيل لا يتغيّر عند إضافة المواد.
            </p>
            <div className="grid-2" style={{ marginTop: '0.75rem' }}>
              <div>
                <label className="form-label">القسم</label>
                <select
                  className="input"
                  value={recvDept}
                  onChange={(e) =>
                    setRecvDept(e.target.value as 'laser' | 'dermatology' | 'dental')
                  }
                >
                  <option value="laser">ليزر</option>
                  <option value="dermatology">جلدية</option>
                  <option value="dental">أسنان</option>
                </select>
              </div>
              <div>
                <label className="form-label">المقدّم (أخصائي القسم)</label>
                <select
                  className="input"
                  value={recvProviderId}
                  onChange={(e) => setRecvProviderId(e.target.value)}
                  disabled={!recvProviders.length}
                >
                  {recvProviders.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label">المستحق (ل.س)</label>
                <input
                  className="input"
                  inputMode="decimal"
                  value={recvFeeSyp}
                  onChange={(e) => setRecvFeeSyp(e.target.value)}
                  placeholder="0"
                />
              </div>
            </div>
            <p style={{ marginTop: '0.45rem', color: 'var(--text-muted)', fontSize: '0.82rem' }}>
              أدخل المبلغ بالليرة السورية.
            </p>
            {recvErr ? <p style={{ color: 'var(--danger)', marginTop: '0.65rem' }}>{recvErr}</p> : null}
            {recvOk ? <p style={{ color: 'var(--success)', marginTop: '0.65rem' }}>{recvOk}</p> : null}
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: '0.85rem' }}
              disabled={recvSaving || !recvProviderId}
              onClick={async () => {
                if (!id) return
                setRecvErr('')
                setRecvOk('')
                const feeSyp = Math.max(0, Math.round(parseFloat(recvFeeSyp) || 0))
                if (!Number.isFinite(feeSyp) || feeSyp < 0) {
                  setRecvErr('أدخل مبلغ التحصيل بالليرة.')
                  return
                }
                setRecvSaving(true)
                try {
                  await api('/api/clinical/sessions/reception', {
                    method: 'POST',
                    body: JSON.stringify({
                      patientId: id,
                      department: recvDept,
                      providerUserId: recvProviderId,
                      sessionFeeSyp: feeSyp,
                      businessDate: clinicBusinessDate ?? undefined,
                    }),
                  })
                  setRecvOk(
                    feeSyp > 0
                      ? 'تم إنشاء الجلسة وبند التحصيل.'
                      : 'تم إنشاء الجلسة بسعر صفر — بدون بند تحصيل.',
                  )
                  setRecvFeeSyp('')
                  await refreshClinicalSessionLists()
                } catch (e) {
                  setRecvErr(e instanceof ApiError ? e.message : 'تعذر الإنشاء')
                } finally {
                  setRecvSaving(false)
                }
              }}
            >
              {recvSaving ? 'جاري الحفظ…' : 'إنشاء بند التحصيل'}
            </button>
            <h3 className="card-title" style={{ marginTop: '1.5rem', fontSize: '0.95rem' }}>
              كل الجلسات السريرية لهذا المريض
            </h3>
            {sessionDeleteErr ? (
              <p style={{ color: 'var(--danger)', margin: '0.35rem 0 0' }}>{sessionDeleteErr}</p>
            ) : null}
            {recvAllSessions.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>لا توجد جلسات مسجّلة.</p>
            ) : (
              <div className="table-wrap" style={{ marginTop: '0.5rem' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>التاريخ</th>
                      <th>القسم</th>
                      <th>الوصف</th>
                      <th>المقدّم</th>
                      <th>المستحق</th>
                      <th>التحصيل</th>
                      <th>إجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recvAllSessions.map((s) => (
                      <tr key={s.id}>
                        <td>{s.businessDate}</td>
                        <td>{clinicalDeptLabelAr(s.department)}</td>
                        <td>{s.procedureDescription || '—'}</td>
                        <td>{s.providerName}</td>
                        <td>{Number(s.amountDueSyp || 0).toLocaleString('ar-SY')} ل.س</td>
                        <td>{s.isPackagePrepaid ? 'مدفوعة مسبقاً (باكج)' : s.billingStatus === 'paid' ? 'مدفوع' : s.billingStatus === 'cancelled' ? 'محذوف من التحصيل' : 'معلّق'}</td>
                        <td>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ fontSize: '0.8rem' }}
                              onClick={() => void openSessionEdit(s)}
                            >
                              تكميل
                            </button>
                            {sessionDeleteButton(s.id, s.procedureDescription || clinicalDeptLabelAr(s.department))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null)}

      {tab === 'laser' &&
        (canAccessTab(role, 'laser') ? (
          <div className="laser-session-workspace">
            <header className="laser-session-workspace__head">
              <h2 className="page-title" style={{ marginBottom: '0.35rem' }}>
                سجل جلسة ليزر
              </h2>
              <p className="page-desc" style={{ margin: 0 }}>
                جلسة وفوترة ومناطق لـ <strong>{patient.name}</strong>
                {clinicBusinessDate ? (
                  <>
                    {' '}
                    — يوم العمل: <span dir="ltr">{clinicBusinessDate}</span>
                  </>
                ) : null}
              </p>
              {sessionInPackageMode && activeLaserPackage ? (
                <p style={{ margin: '0.45rem 0 0', color: 'var(--success)', fontSize: '0.86rem' }}>
                  هذه الجلسة تُسجّل ضمن الباكج: <strong>{activeLaserPackage.title || 'باكج ليزر'}</strong> — سعر الجلسة الأساسية
                  مدفوع مسبقاً. يمكنك إضافة مناطق أو عروض <strong>خارج الباكج</strong> من نافذة الاختيار؛ يُعرض سعر
                  الإضافات فقط ويُحصّلها الاستقبال عند «إنقاص جلسة و دفع».
                </p>
              ) : null}
              {sessionInPackageMode &&
              (bookedLaserSlotPkgMode === 'use_package_with_addon' ||
                bookedLaserSlotPkgMode === 'continue_package_with_addon') &&
              selectedLaserAddonItems.length > 0 ? (
                <div
                  style={{
                    marginTop: '0.55rem',
                    padding: '0.55rem 0.65rem',
                    borderRadius: 10,
                    border: '1px solid var(--amber)',
                    background: 'var(--warning-dim)',
                  }}
                >
                  <p style={{ margin: '0 0 0.35rem', fontSize: '0.86rem', fontWeight: 700, color: 'var(--amber)' }}>
                    مناطق محجوزة من خارج الباكج (تُحسب بسعر النظام)
                  </p>
                  <ul style={{ margin: 0, paddingInlineStart: '1.15rem', fontSize: '0.86rem', lineHeight: 1.55 }}>
                    {selectedLaserAddonItems.map((item) => (
                      <li key={item.id}>
                        {item.name} —{' '}
                        {resolveLaserItemPriceByPatientGender(item, pricingGender).toLocaleString('ar-SY')} ل.س
                      </li>
                    ))}
                  </ul>
                  <p style={{ margin: '0.4rem 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                    كل منطقة تظهر كسطر إضافي في جدول الجلسة مع تنويه «خارج الباكج».
                  </p>
                </div>
              ) : null}
              {partialPackageLaserSession?.packageAreaBreakdown ? (
                <div
                  style={{
                    marginTop: '0.55rem',
                    padding: '0.55rem 0.65rem',
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-solid)',
                  }}
                >
                  <p style={{ margin: '0 0 0.35rem', fontSize: '0.86rem', fontWeight: 600 }}>
                    جلسة باكج قيد الإكمال (معالجة رقم {partialPackageLaserSession.treatmentNumber})
                  </p>
                  <PackageSessionAreasBreakdownView
                    breakdown={partialPackageLaserSession.packageAreaBreakdown}
                    compact
                  />
                </div>
              ) : null}
            </header>

            <div className="laser-session-workspace__grid">
              <section className="card laser-panel laser-panel--wide" style={{ gridColumn: '1 / -1' }}>
                <h3 className="card-title" style={{ marginTop: 0 }}>
                  إدخال بيانات جلسة الليزر
                </h3>
                <p style={{ marginTop: '-0.25rem', color: 'var(--text-muted)', fontSize: '0.86rem' }}>
                  رقم المعالجة: {nextTreatmentHint} — المعالج: {user?.name ?? '—'}
                </p>
                <div className="table-wrap" style={{ marginTop: '0.6rem' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>نوع الليزر</th>
                        <th>المناطق</th>
                        <th>P.W</th>
                        <th>Pulse</th>
                        <th>الضربات</th>
                        <th>محاسبة على الضربات</th>
                        <th>سعر السطر</th>
                        <th>حذف</th>
                      </tr>
                    </thead>
                    <tbody>
                      {laserLineItemsWithPricing.map((row) => (
                        <tr
                          key={row.rowId}
                          style={
                            sessionInPackageMode && row.isAddon
                              ? { background: 'color-mix(in srgb, var(--warning-dim) 70%, transparent)' }
                              : undefined
                          }
                        >
                        <td>
                          <select
                            className="select"
                            value={laserType}
                            onChange={(e) => setLaserType(e.target.value as (typeof laserTypes)[number])}
                            style={{ maxWidth: 220 }}
                          >
                            {laserTypes.map((lt) => (
                              <option key={lt} value={lt}>
                                {lt}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <span style={{ fontWeight: 600 }}>{row.areaLabel || '—'}</span>
                          {sessionInPackageMode && row.isAddon ? (
                            <div style={{ marginTop: '0.25rem', fontSize: '0.78rem', color: 'var(--amber)', lineHeight: 1.35 }}>
                              خارج الباكج — تُحسب بسعر النظام
                            </div>
                          ) : sessionInPackageMode && !row.isAddon ? (
                            <div style={{ marginTop: '0.25rem', fontSize: '0.78rem', color: 'var(--success)', lineHeight: 1.35 }}>
                              ضمن الباكج (مدفوع مسبقاً)
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <input
                            className="input"
                            type="text"
                            inputMode="text"
                            placeholder="مثال: 11/7"
                            value={row.pw}
                            onChange={(e) =>
                              setLaserLineItems((prev) =>
                                prev.map((x) => (x.rowId === row.rowId ? { ...x, pw: e.target.value } : x)),
                              )
                            }
                            style={{ maxWidth: 130 }}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="text"
                            inputMode="text"
                            placeholder="مثال: 13/8"
                            value={row.pulse}
                            onChange={(e) =>
                              setLaserLineItems((prev) =>
                                prev.map((x) => (x.rowId === row.rowId ? { ...x, pulse: e.target.value } : x)),
                              )
                            }
                            style={{ maxWidth: 130 }}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="number"
                            inputMode="numeric"
                            placeholder="0"
                            value={row.shotCount}
                            onChange={(e) =>
                              setLaserLineItems((prev) =>
                                prev.map((x) => (x.rowId === row.rowId ? { ...x, shotCount: e.target.value } : x)),
                              )
                            }
                            style={{ maxWidth: 120 }}
                          />
                        </td>
                        <td>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                            <input
                              type="checkbox"
                              checked={row.chargeByPulseCount}
                              onChange={(e) =>
                                setLaserLineItems((prev) =>
                                  prev.map((x) =>
                                    x.rowId === row.rowId ? { ...x, chargeByPulseCount: e.target.checked } : x,
                                  ),
                                )
                              }
                            />
                            نعم
                          </label>
                        </td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                          {sessionInPackageMode && !row.isAddon ? (
                            <span style={{ color: 'var(--text-muted)' }}>0 ل.س</span>
                          ) : (
                            <>{(Number(row.lineCostSyp) || 0).toLocaleString('ar-SY')} ل.س</>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => {
                              setLaserLineItems((prev) => prev.filter((x) => x.rowId !== row.rowId))
                              if (row.procedureOptionId) {
                                setSelectedLaserItemIds((prev) => prev.filter((id) => id !== row.procedureOptionId))
                                setSelectedLaserAddonItemIds((prev) =>
                                  prev.filter((id) => id !== row.procedureOptionId),
                                )
                              }
                            }}
                          >
                            حذف
                          </button>
                        </td>
                      </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div style={{ marginTop: '0.6rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setLaserAreaModalOpen(true)}>
                    اختيار المناطق / العروض
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setLaserAreaModalOpen(true)}
                  >
                    + إضافة سطر
                  </button>
                </div>
                <div style={{ marginTop: '0.45rem', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                  {combinedLaserSaveItems.length > 0
                    ? `مناطق مختارة: ${combinedLaserSaveItems.map((x) => x.name).join(' + ')}`
                    : 'لم يتم اختيار مناطق بعد'}
                </div>
                <div style={{ marginTop: '0.75rem' }}>
                  <textarea
                    className="textarea"
                    placeholder="ملاحظات عامة للجلسة..."
                    value={laserNotes}
                    onChange={(e) => setLaserNotes(e.target.value)}
                  />
                </div>
                <div
                  style={{
                    marginTop: '0.65rem',
                    padding: '0.55rem 0.65rem',
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-solid)',
                  }}
                >
                  <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-muted)', lineHeight: 1.55 }}>
                    لكل سطر يمكنك تفعيل <strong>محاسبة على الضربات</strong>. عند التفعيل يصبح سعر السطر = عدد الضربات ×
                    سعر الضربة المسجّل في النظام ({' '}
                    <strong>{laserPricePerPulseSyp.toLocaleString('ar-SY')} ل.س</strong> ).
                  </p>
                </div>
                <div
                  style={{
                    marginTop: '0.65rem',
                    padding: '0.55rem 0.65rem',
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-solid)',
                  }}
                >
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '0.5rem',
                      cursor: laserCoverPriceSyp > 0 ? 'pointer' : 'not-allowed',
                      margin: 0,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={laserCoverSelected}
                      disabled={!(laserCoverPriceSyp > 0)}
                      onChange={(e) => setLaserCoverSelected(e.target.checked)}
                      style={{ marginTop: '0.15rem' }}
                    />
                    <span style={{ fontSize: '0.88rem', lineHeight: 1.45 }}>
                      <strong>كفر ليزر</strong>
                      {laserCoverPriceSyp > 0 ? (
                        <>
                          {' '}
                          — يُضاف <strong>{laserCoverPriceSyp.toLocaleString('ar-SY')} ل.س</strong> إلى بند الفوترة عند
                          التفعيل.
                        </>
                      ) : (
                        <>
                          {' '}
                          — يحدد المدير سعره من «الغرف وتعيين أخصائيي الليزر» ضمن أسعار الليزر.
                        </>
                      )}
                    </span>
                  </label>
                </div>
                {sessionInPackageMode ? (
                  <div style={{ marginTop: '0.8rem', fontSize: '0.9rem' }}>
                    <p style={{ margin: '0 0 0.35rem', color: 'var(--success)' }}>
                      <strong>جلسة ضمن باكج مدفوع مسبقاً</strong> — لا يُحسب سعر المناطق ضمن الباكج على هذه الجلسة.
                    </p>
                    <p style={{ margin: '0 0 0.35rem', fontVariantNumeric: 'tabular-nums' }}>
                      <strong>إضافات خارج الباكج (من أسطر الجلسة):</strong>{' '}
                      {laserAddonLinesTotalSyp > 0 ? (
                        <>{laserAddonLinesTotalSyp.toLocaleString('ar-SY')} ل.س</>
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>لا توجد إضافات خارج الباكج</span>
                      )}
                    </p>
                    {laserCoverSelected && laserCoverPriceSyp > 0 ? (
                      <p style={{ margin: '0 0 0.35rem', fontVariantNumeric: 'tabular-nums' }}>
                        <strong>كفر ليزر:</strong> {laserCoverPriceSyp.toLocaleString('ar-SY')} ل.س
                      </p>
                    ) : null}
                    <p style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}>
                      <strong>المستحق على الفاتورة (تقريبي):</strong>{' '}
                      {laserInvoicePreviewSyp.toLocaleString('ar-SY')} ل.س
                    </p>
                  </div>
                ) : (
                  <div style={{ marginTop: '0.8rem', fontSize: '0.9rem' }}>
                    <p style={{ margin: '0 0 0.35rem', fontVariantNumeric: 'tabular-nums' }}>
                      <strong>سعر الجلسة:</strong>{' '}
                      <span>
                        {selectedLaserTotalSyp > 0 ? selectedLaserTotalSyp.toLocaleString('ar-SY') : '0'} ل.س
                      </span>
                    </p>
                    {laserCoverSelected && laserCoverPriceSyp > 0 ? (
                      <p style={{ margin: '0 0 0.35rem', fontVariantNumeric: 'tabular-nums' }}>
                        <strong>كفر ليزر:</strong> {laserCoverPriceSyp.toLocaleString('ar-SY')} ل.س
                      </p>
                    ) : null}
                    <p style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}>
                      <strong>المستحق على الفاتورة (تقريبي، قبل أي حسم مستقبلي من الخادم):</strong>{' '}
                      {laserInvoicePreviewSyp.toLocaleString('ar-SY')} ل.س
                    </p>
                  </div>
                )}
                {laserProcedureErr ? (
                  <p style={{ color: 'var(--danger)', marginTop: '0.55rem', marginBottom: 0 }}>{laserProcedureErr}</p>
                ) : null}
            {laserSessionErr ? (
              <p style={{ color: 'var(--danger)', fontSize: '0.9rem', marginTop: '0.75rem', marginBottom: 0 }}>
                {laserSessionErr}
              </p>
            ) : null}
            {laserSessionOk ? (
              <p style={{ color: 'var(--success)', fontSize: '0.9rem', marginTop: '0.75rem', marginBottom: 0 }}>
                {laserSessionOk}
              </p>
            ) : null}
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: '1.25rem', width: '100%', maxWidth: 420 }}
              disabled={savingLaser}
              onClick={async () => {
                if (!id) return
                setLaserSessionErr('')
                setLaserSessionOk('')
                if (laserProcedureLoading) {
                  setLaserSessionErr('انتظر تحميل المناطق أولاً.')
                  return
                }
                if (laserLineItemsWithPricing.length === 0) {
                  setLaserSessionErr('أضف سطر منطقة/عرض واحد على الأقل.')
                  return
                }
                const emptyNamedRow = laserLineItemsWithPricing.find(
                  (row) => !(row.areaLabel || '').trim(),
                )
                if (emptyNamedRow) {
                  setLaserSessionErr('يوجد سطر بدون اسم منطقة/عرض. أكمل الاسم أو احذف السطر.')
                  return
                }
                if (laserCoverSelected && !(laserCoverPriceSyp > 0)) {
                  setLaserSessionErr('تعذر تفعيل كفر ليزر قبل أن يحدد المدير سعره في إعدادات الليزر.')
                  return
                }
                if (!sessionInPackageMode) {
                  const pulseRows = laserLineItemsWithPricing.filter((row) => row.chargeByPulseCount)
                  if (pulseRows.length > 0) {
                    const ppuSyp = Math.max(0, Math.round(Number(laserPricePerPulseSyp) || 0))
                    if (!(ppuSyp > 0)) {
                      setLaserSessionErr(
                        'سعر الضربة غير محدد — يضبطه المدير في «الغرف وتعيين أخصائيي الليزر» ضمن أسعار المناطق (بالليرة).',
                      )
                      return
                    }
                    const invalidPulseRow = pulseRows.find((row) => !(parseLaserShotsForPricing(row.shotCount) > 0))
                    if (invalidPulseRow) {
                      setLaserSessionErr(
                        `عند «محاسبة على الضربات» أدخل عدد ضربات أكبر من صفر للسطر: ${invalidPulseRow.areaLabel}.`,
                      )
                      return
                    }
                  }
                  // المبلغ 0 مسموح (جلسة مجانية / تحصيل لاحق كذمة)
                  if (selectedLaserTotalSyp < 0) {
                    setLaserSessionErr('المبلغ غير صالح.')
                    return
                  }
                }
                setSavingLaser(true)
                try {
                  const created = await api<{
                    billingItem: { amountDueSyp: number; isPackagePrepaid?: boolean } | null
                    addonBillingItem?: { amountDueSyp: number } | null
                    packageVisitIncomplete?: boolean
                  }>('/api/laser/sessions', {
                    method: 'POST',
                    body: JSON.stringify({
                      patientId: id,
                      scheduleSlotId: bookedLaserSlotId || undefined,
                      laserBookingPackageId: bookedLaserPkgIds[0] || bookedLaserPkgId || undefined,
                      laserBookingPackageIds: bookedLaserPkgIds,
                      room,
                      laserType,
                      pw: laserLineItemsWithPricing.map((x) => x.pw).filter(Boolean).join(' | '),
                      pulse: laserLineItemsWithPricing.map((x) => x.pulse).filter(Boolean).join(' | '),
                      shotCount: laserLineItemsWithPricing.map((x) => x.shotCount).filter(Boolean).join(' | '),
                      notes: laserNotes,
                      areaIds: [],
                      procedureOptionIds: selectedLaserItemIds,
                      forceOutsidePackage: bookedLaserIsFullBody || undefined,
                      addonProcedureOptionIds: sessionInPackageMode ? selectedLaserAddonItemIds : undefined,
                      laserLineItems: laserLineItemsWithPricing.map((row) => ({
                        procedureOptionId: row.procedureOptionId || undefined,
                        areaLabel: row.areaLabel,
                        pw: row.pw,
                        pulse: row.pulse,
                        shotCount: row.shotCount,
                        chargeByPulseCount: row.chargeByPulseCount,
                        isAddon: row.isAddon,
                      })),
                      manualAreaLabels: combinedLaserSaveItems.map((x) => x.name),
                      addonManualLabels: sessionInPackageMode ? selectedLaserAddonItems.map((x) => x.name) : undefined,
                      additionalCostSyp: sessionInPackageMode ? laserAddonTotalSyp : undefined,
                      status: sessionInPackageMode ? 'completed_pending_collection' : 'in_progress',
                      costSyp: selectedLaserTotalSyp,
                      chargeByPulseCount:
                        !sessionInPackageMode && laserLineItemsWithPricing.some((x) => x.chargeByPulseCount),
                      discountPercent: 0,
                      businessDate: clinicBusinessDate ?? undefined,
                      includeLaserCover: laserCoverSelected,
                    }),
                  })
                  const due = Number(created.billingItem?.amountDueSyp || 0)
                  const dueFmt = due.toLocaleString('ar-SY')
                  /** جلسة باكج: الإضافات في بند مستقل يُحصَّل فوراً من صفحة التحصيل */
                  const addonDue = Number(created.addonBillingItem?.amountDueSyp || 0)
                  const addonNote =
                    addonDue > 0.0001
                      ? ` مبلغ الإضافات خارج الباكج (${addonDue.toLocaleString('ar-SY')} ل.س) أُرسل كبند مستقل إلى صفحة التحصيل ويُحصَّل الآن.`
                      : ''
                  const incompleteVisit =
                    created.packageVisitIncomplete === true && created.billingItem?.isPackagePrepaid === true

                  if (incompleteVisit) {
                    setLaserSessionOk(
                      due > 0.0001
                        ? `تم حفظ المناطق مع إضافات خارج الباكج. المستحق للتحصيل: ${dueFmt} ل.س — في التحصيل استخدم «إنقاص جلسة و دفع»، ويظهر «إنقاص منطقة» لكل منطقة من الباكج حتى اكتمال العدد ثم «إنقاص جلسة».`
                        : `تم حفظ المناطق ضمن الباكج. عدد المناطق المدخلة أقل من عدد مناطق جلسة الباكج — في التحصيل استخدم «إنقاص منطقة» لكل منطقة أُنجِزت، ثم يُكمِل الأخصائي المناطق المتبقية في الملف حتى يظهر «إنقاص جلسة».${addonNote}`,
                    )
                    try {
                      const ch = await api<ClinicalHistorySnapshot>(
                        `/api/patients/${encodeURIComponent(id)}/clinical-history`,
                      )
                      setClinicalHistory(ch)
                    } catch {
                      /* ignore */
                    }
                    laserPartialPrefillKeyRef.current = ''
                  } else {
                    setLaserSessionOk(
                      created.billingItem?.isPackagePrepaid
                        ? due > 0.0001
                          ? `تم حفظ الجلسة ضمن الباكج مع إضافات خارج الباكج. المستحق للتحصيل: ${dueFmt} ل.س — في التحصيل استخدم «إنقاص جلسة و دفع».`
                          : `تم حفظ الجلسة ضمن الباكج كجلسة مدفوعة مسبقاً. في التحصيل استخدم «إنقاص جلسة».${addonNote}`
                        : due > 0.0001
                          ? `تم حفظ الجلسة وبند الفوترة. المستحق للتحصيل: ${dueFmt} ل.س (صفحة التحصيل للاستقبال).`
                          : 'تم حفظ الجلسة بسعر صفر — بدون بند تحصيل.',
                    )
                    setLaserNotes('')
                    setLaserCoverSelected(false)
                    setSelectedLaserItemIds([])
                    setSelectedLaserAddonItemIds([])
                    setLaserLineItems([])
                    if (id && bookedLaserSlotId) {
                      laserPkgPrefillBlockedKeyRef.current = `${id}|${bookedLaserSlotId}`
                    }
                  }
                  const data = await api<{ sessions: { treatmentNumber: number }[] }>(
                    `/api/laser/sessions?patientId=${encodeURIComponent(id)}`,
                  )
                  const nums = data.sessions.map((s) => s.treatmentNumber)
                  const max = nums.length ? Math.max(...nums) : 0
                  setNextTreatmentHint(max ? `آخر محفوظ: ${max}` : '—')
                } catch (e) {
                  if (e instanceof ApiError) {
                    if (e.status === 423) {
                      setLaserSessionErr(
                        e.message || 'يوم العمل غير مفعّل — اطلب من المدير تفعيل اليوم قبل حفظ الجلسة.',
                      )
                    } else {
                      setLaserSessionErr(e.message || 'تعذر حفظ الجلسة')
                    }
                  } else {
                    setLaserSessionErr('تعذر حفظ الجلسة')
                  }
                } finally {
                  setSavingLaser(false)
                }
              }}
            >
              {savingLaser ? 'جاري الحفظ…' : sessionInPackageMode ? 'حفظ الجلسة (ضمن الباكج)' : 'حفظ الجلسة والفوترة'}
            </button>
              </section>

              {laserAreaModalOpen ? (
                <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={() => setLaserAreaModalOpen(false)}>
                  <div className="modal" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
                    <h3 style={{ marginTop: 0 }}>اختيار مناطق / عروض الليزر</h3>
                    {laserProcedureLoading ? (
                      <p style={{ color: 'var(--text-muted)' }}>جاري تحميل المناطق…</p>
                    ) : (
                      <div style={{ display: 'grid', gap: '0.75rem' }}>
                        <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-muted)' }}>
                          {sessionInPackageMode
                            ? 'المناطق هنا تُسجّل ضمن الباكج. لإضافة مناطق مدفوعة منفصلة استخدم قسم «خارج الباكج» أدناه.'
                            : 'اختر المناطق أو العروض المطلوبة.'}
                        </p>
                        {laserProcedureGroups.map((g) => (
                          <div key={g.id}>
                            <p style={{ margin: '0 0 0.4rem', color: 'var(--text-muted)', fontSize: '0.86rem' }}>{g.title}</p>
                            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                              {g.items.map((item) => {
                                const selected = selectedLaserItemIds.includes(item.id)
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    className={`btn ${selected ? 'btn-primary' : 'btn-secondary'}`}
                                    style={{
                                      fontSize: '0.82rem',
                                      padding: '0.38rem 0.58rem',
                                      borderRadius: 999,
                                      borderColor: selected ? 'var(--cyan)' : 'var(--border)',
                                    }}
                                    onClick={() => toggleLaserMainArea(item.id)}
                                  >
                                    {item.name}
                                    {sessionInPackageMode ? null : (
                                      <span style={{ opacity: 0.85 }}>
                                        {' '}
                                        —{' '}
                                        {resolveLaserItemPriceByPatientGender(item, pricingGender).toLocaleString('en-US')}{' '}
                                        ل.س
                                      </span>
                                    )}
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        ))}
                        {sessionInPackageMode ? (
                          <>
                            <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: '0.25rem 0' }} />
                            <p style={{ margin: 0, fontSize: '0.88rem', fontWeight: 700, color: 'var(--amber)' }}>
                              خارج الباكج — تُحسب على المريض
                            </p>
                            <p style={{ margin: '0.25rem 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                              تظهر كل المناطق، بما فيها المعمولة ضمن جلسة الباكج. ما يُختار هنا يُحسب على المريض ويُحصّل في الاستقبال.
                            </p>
                            {laserProcedureGroups.map((g) => (
                              <div key={`addon-${g.id}`}>
                                <p style={{ margin: '0 0 0.4rem', color: 'var(--text-muted)', fontSize: '0.86rem' }}>{g.title}</p>
                                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                                  {g.items.map((item) => {
                                    const selected = selectedLaserAddonItemIds.includes(item.id)
                                    return (
                                      <button
                                        key={`addon-${item.id}`}
                                        type="button"
                                        className={`btn ${selected ? 'btn-primary' : 'btn-secondary'}`}
                                        style={{
                                          fontSize: '0.82rem',
                                          padding: '0.38rem 0.58rem',
                                          borderRadius: 999,
                                          borderColor: selected ? 'var(--cyan)' : 'var(--border)',
                                        }}
                                        onClick={() => toggleLaserAddonArea(item.id)}
                                      >
                                        {item.name} —{' '}
                                        {resolveLaserItemPriceByPatientGender(item, pricingGender).toLocaleString('en-US')}{' '}
                                        ل.س
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                            ))}
                          </>
                        ) : null}
                      </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
                      <button type="button" className="btn btn-primary" onClick={() => setLaserAreaModalOpen(false)}>
                        تم
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
              <section className="card laser-panel laser-panel--wide" style={{ gridColumn: '1 / -1' }}>
                <h3 className="card-title" style={{ fontSize: '0.95rem' }}>
                  بنود التحصيل السريرية (ليزر)
                </h3>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: 0 }}>
                  جلسات أنشأها الاستقبال أو سجّلت كإجراء ليزر — أكمل الوصف والمواد عند الحاجة.
                </p>
                {laserClinSessions.length === 0 ? (
                  <p style={{ color: 'var(--text-muted)', margin: 0, fontSize: '0.88rem' }}>لا توجد بنود.</p>
                ) : (
                  <div className="table-wrap" style={{ marginTop: '0.5rem' }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>التاريخ</th>
                          <th>الوصف</th>
                          <th>المستحق</th>
                          <th>التحصيل</th>
                          <th>إجراء</th>
                        </tr>
                      </thead>
                      <tbody>
                        {laserClinSessions.flatMap((s) => {
                          const hasDetail =
                            Boolean(String(s.notes || '').trim()) || (s.materials?.length ?? 0) > 0
                          const rows = [
                            <tr key={s.id}>
                              <td>{s.businessDate}</td>
                              <td>{s.procedureDescription || '—'}</td>
                              <td>{Number(s.amountDueSyp || 0).toLocaleString('ar-SY')} ل.س</td>
                              <td>
                                {s.isPackagePrepaid
                                  ? 'مدفوعة مسبقاً (باكج)'
                                  : s.billingStatus === 'paid'
                                    ? 'مدفوع'
                                    : s.billingStatus === 'cancelled'
                                      ? 'محذوف من التحصيل'
                                      : 'معلّق'}
                              </td>
                              <td>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                                  <button
                                    type="button"
                                    className="btn btn-ghost"
                                    style={{ fontSize: '0.78rem' }}
                                    onClick={() => setClinicalSessionDetail(s)}
                                  >
                                    تفاصيل
                                  </button>
                                  {canEditClinicalSessionRow({ id: user?.id, role }, s) ? (
                                    <button
                                      type="button"
                                      className="btn btn-secondary"
                                      style={{ fontSize: '0.78rem' }}
                                      onClick={() => void openSessionEdit(s)}
                                    >
                                      تكميل
                                    </button>
                                  ) : null}
                                  {sessionDeleteButton(s.id, s.procedureDescription || 'ليزر')}
                                </div>
                              </td>
                            </tr>,
                          ]
                          if (hasDetail) {
                            rows.push(
                              <tr key={`${s.id}-detail`}>
                                <td colSpan={5} style={{ background: 'var(--surface-2)', padding: '0.65rem 0.75rem' }}>
                                  <ClinicalSessionDetailExtras session={s} showMaterials={false} />
                                </td>
                              </tr>,
                            )
                          }
                          return rows
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          </div>
        ) : (
          <div className="no-access">
            <strong>لا تملك صلاحية عرض تفاصيل الليزر</strong>
            <p style={{ margin: '0.5rem 0 0', fontSize: '0.9rem' }}>
              تفاصيل الجلسات والضربات متاحة لفريق الليزر والمدير فقط.
            </p>
          </div>
        ))}

      {tab === 'dermatology' &&
        (canAccessTab(role, 'dermatology') ? (
          <div className="card">
            <h2 className="card-title">جلسة جلدية مع مواد مستودع</h2>
            <p style={{ marginTop: '-0.25rem', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
              أدخل وصف الإجراء، ثم اختر المواد من مستودع الجلدية وأدخل الكمية حسب الوحدة المحددة للمادة.
            </p>
            <div>
              <label className="form-label">وصف الإجراء / الجلسة</label>
              <input
                className="input"
                value={dermProcedureDescription}
                onChange={(e) => setDermProcedureDescription(e.target.value)}
                placeholder="مثال: حقن تجميلي للوجه"
              />
            </div>
            <div style={{ marginTop: '0.65rem' }}>
              <label className="form-label">ملاحظات الأخصائي (اختياري)</label>
              <textarea
                className="textarea"
                rows={3}
                value={dermSessionNotes}
                onChange={(e) => setDermSessionNotes(e.target.value)}
                placeholder="تنبيهات أو ملاحظات تظهر مع تفاصيل الجلسة في الملف…"
              />
            </div>
            <h3 className="card-title" style={{ marginTop: '1rem', fontSize: '0.95rem' }}>
              مواد مستودع الجلدية
            </h3>
            {dermMaterialsCatalog.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', margin: 0, fontSize: '0.88rem' }}>
                لا توجد مواد فعّالة/متاحة حالياً في مستودع الجلدية.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: '0.65rem' }}>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>اسم المادة</th>
                        <th>الكمية</th>
                        <th>إجراء</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dermSelectedMaterials.length === 0 ? (
                        <tr>
                          <td colSpan={3} style={{ color: 'var(--text-muted)' }}>
                            لا توجد مواد مضافة بعد.
                          </td>
                        </tr>
                      ) : (
                        dermSelectedMaterials.map((line, idx) => {
                          const selectedItem = dermMaterialsCatalog.find((x) => x.id === line.inventoryItemId)
                          return (
                            <tr key={`derm-mat-${idx}`}>
                              <td>
                                <select
                                  className="input"
                                  value={line.inventoryItemId}
                                  onChange={(e) => updateDermMaterialRow(idx, 'inventoryItemId', e.target.value)}
                                >
                                  <option value="">— اختر المادة —</option>
                                  {dermMaterialsCatalog.map((item) => (
                                    <option key={item.id} value={item.id}>
                                      {item.name} ({item.quantity} {item.unit})
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td>
                                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                                  <input
                                    className="input"
                                    inputMode="decimal"
                                    value={line.quantity}
                                    onChange={(e) => updateDermMaterialRow(idx, 'quantity', e.target.value)}
                                    placeholder="0"
                                  />
                                  <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap', fontSize: '0.85rem' }}>
                                    {selectedItem?.unit || 'وحدة'}
                                  </span>
                                </div>
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="btn btn-ghost"
                                  style={{ fontSize: '0.8rem' }}
                                  onClick={() => removeDermMaterialRow(idx)}
                                >
                                  حذف
                                </button>
                              </td>
                            </tr>
                          )
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <div>
                  <button type="button" className="btn btn-secondary" onClick={addDermMaterialRow}>
                    إضافة مادة
                  </button>
                </div>
              </div>
            )}
            <div style={{ marginTop: '0.75rem', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
              سعر مواد هذه الجلسة:{' '}
              <strong style={{ color: 'var(--text)' }}>
                {dermMaterialsCostBreakdown.syp > 0 ? (
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {dermMaterialsCostBreakdown.syp.toLocaleString('ar-SY')} ل.س
                  </span>
                ) : null}
                {dermMaterialsCostBreakdown.syp > 0 && dermMaterialsCostBreakdown.usd > 0 ? ' + ' : null}
                {dermMaterialsCostBreakdown.usd > 0 ? (
                  <span dir="ltr" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {dermMaterialsCostBreakdown.usd.toLocaleString('en-US', {
                      minimumFractionDigits: 0,
                      maximumFractionDigits: 4,
                    })}{' '}
                    USD
                  </span>
                ) : null}
                {dermMaterialsCostBreakdown.syp <= 0 && dermMaterialsCostBreakdown.usd <= 0 ? (
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>0</span>
                ) : null}
              </strong>
            </div>
            <div style={{ marginTop: '0.75rem' }}>
              <label className="form-label">عملة سعر الجلسة</label>
              <select
                className="select"
                value={dermFeeCurrency}
                onChange={(e) => setDermFeeCurrency(e.target.value === 'USD' ? 'USD' : 'SYP')}
              >
                <option value="SYP">ليرة سورية (SYP)</option>
                <option value="USD">دولار أمريكي (USD)</option>
              </select>
            </div>
            <div style={{ marginTop: '0.75rem' }}>
              <label className="form-label">
                سعر الجلسة ({dermFeeCurrency === 'USD' ? 'USD' : 'ل.س'})
              </label>
              {dermFeeCurrency === 'USD' ? (
                <input
                  className="input"
                  inputMode="decimal"
                  dir="ltr"
                  value={dermSessionFeeUsd}
                  onChange={(e) => setDermSessionFeeUsd(e.target.value)}
                  placeholder="مثال: 25"
                />
              ) : (
                <input
                  className="input"
                  inputMode="decimal"
                  value={dermSessionFeeSyp}
                  onChange={(e) => setDermSessionFeeSyp(e.target.value)}
                  placeholder="مثال: 250000"
                />
              )}
            </div>
            <div style={{ marginTop: '0.75rem' }}>
              <label className="form-label">
                {dermFeeCurrency === 'SYP' && dermDiscountMode === 'amount'
                  ? 'مبلغ الخصم ل.س (اختياري)'
                  : 'نسبة الخصم % (اختياري)'}
              </label>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {dermFeeCurrency === 'SYP' ? (
                  <select
                    className="select"
                    style={{ maxWidth: 170 }}
                    value={dermDiscountMode}
                    onChange={(e) => {
                      setDermDiscountMode(e.target.value === 'amount' ? 'amount' : 'percent')
                      setDermDiscountPercent('')
                    }}
                  >
                    <option value="percent">نسبة مئوية %</option>
                    <option value="amount">مبلغ ثابت (ل.س)</option>
                  </select>
                ) : null}
                <input
                  className="input"
                  inputMode="decimal"
                  style={{ flex: 1, minWidth: 140 }}
                  value={dermDiscountPercent}
                  onChange={(e) => setDermDiscountPercent(e.target.value)}
                  placeholder={dermFeeCurrency === 'SYP' && dermDiscountMode === 'amount' ? 'مثال: 30000' : 'مثال: 10'}
                />
              </div>
              {(() => {
                if (dermFeeCurrency !== 'SYP' || !dermDiscountPercent.trim()) return null
                const pv = computeDiscountPreview({
                  baseSyp: Math.max(0, Math.round(parseFloat(normalizeDecimalDigits(dermSessionFeeSyp)) || 0)),
                  mode: dermDiscountMode,
                  value: dermDiscountPercent,
                  minPriceAfterSyp: 0,
                })
                if (pv.error) return <p style={{ margin: '0.35rem 0 0', fontSize: '0.84rem', color: 'var(--danger)' }}>{pv.error}</p>
                if (!pv.valid) return null
                return (
                  <p style={{ margin: '0.35rem 0 0', fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                    الخصم: {displayPercent(pv.percent).toLocaleString('ar-SY')}% = −{pv.amountSyp.toLocaleString('ar-SY')} ل.س —
                    السعر بعد الخصم: <strong>{pv.priceAfterSyp.toLocaleString('ar-SY')} ل.س</strong>
                  </p>
                )
              })()}
            </div>
            {dermErr ? <p style={{ color: 'var(--danger)', marginTop: '0.65rem' }}>{dermErr}</p> : null}
            {dermOk ? <p style={{ color: 'var(--success)', marginTop: '0.65rem' }}>{dermOk}</p> : null}
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: '0.9rem' }}
              disabled={dermSaving}
              onClick={async () => {
                if (!id) return
                setDermErr('')
                setDermOk('')
                const payloadMaterials = dermSelectedMaterials
                  .map((line) => ({
                    inventoryItemId: line.inventoryItemId,
                    quantity: Math.max(0, parseFloat(line.quantity) || 0),
                  }))
                  .filter((x) => Boolean(x.inventoryItemId))
                  .filter((x) => x.quantity > 0)
                if (!dermProcedureDescription.trim()) {
                  setDermErr('أدخل وصف الإجراء أولاً.')
                  return
                }
                const feeSyp = Math.max(0, Math.round(parseFloat(dermSessionFeeSyp) || 0))
                const feeUsd = Math.max(0, Number.parseFloat(dermSessionFeeUsd) || 0)
                if (dermFeeCurrency === 'USD') {
                  if (!(feeUsd >= 0) || !Number.isFinite(feeUsd)) {
                    setDermErr('أدخل سعر الجلسة بالدولار (رقم صفر أو أكبر).')
                    return
                  }
                } else if (!(feeSyp >= 0) || !Number.isFinite(feeSyp)) {
                  setDermErr('أدخل سعر الجلسة بالليرة (رقم صفر أو أكبر).')
                  return
                }
                const dermAmountMode = dermFeeCurrency === 'SYP' && dermDiscountMode === 'amount'
                let discountPercent = 0
                let discountAmountSyp: number | undefined
                if (dermAmountMode) {
                  const pv = computeDiscountPreview({
                    baseSyp: feeSyp,
                    mode: 'amount',
                    value: dermDiscountPercent,
                    minPriceAfterSyp: 0,
                  })
                  if (pv.error) {
                    setDermErr(pv.error)
                    return
                  }
                  if (pv.valid) discountAmountSyp = pv.amountSyp
                } else {
                  discountPercent = Math.max(
                    0,
                    Math.min(100, Number.parseFloat(normalizeDecimalDigits(dermDiscountPercent)) || 0),
                  )
                }
                const dermScheduleSlotId = /^[a-fA-F0-9]{24}$/.test(bookedDermSlotId) ? bookedDermSlotId : undefined
                setDermSaving(true)
                try {
                  const created = await api<{
                    billingItem: { amountDueSyp: number; id: string } | null
                  }>('/api/clinical/sessions', {
                    method: 'POST',
                    body: JSON.stringify({
                      department: 'dermatology',
                      patientId: id,
                      feeCurrency: dermFeeCurrency,
                      sessionFeeSyp: dermFeeCurrency === 'SYP' ? feeSyp : undefined,
                      sessionFeeUsd: dermFeeCurrency === 'USD' ? feeUsd : undefined,
                      discountPercent,
                      ...(discountAmountSyp ? { discountAmountSyp } : {}),
                      procedureDescription: dermProcedureDescription.trim(),
                      notes: dermSessionNotes.trim(),
                      materials: payloadMaterials,
                      businessDate: clinicBusinessDate ?? undefined,
                      ...(dermScheduleSlotId ? { scheduleSlotId: dermScheduleSlotId } : {}),
                    }),
                  })
                  const sessionsData = await api<{ sessions: DermatologySessionRow[] }>(
                    `/api/clinical/sessions/patient/${encodeURIComponent(id)}`,
                  )
                  setDermSessions(sessionsData.sessions.filter((s) => s.department === 'dermatology'))
                  const itemsData = await api<{ items: DermatologyMaterialOption[] }>(
                    '/api/inventory/items?activeOnly=1&inStockOnly=1&departments=dermatology_private',
                  )
                  setDermMaterialsCatalog(itemsData.items)
                  setDermProcedureDescription('')
                  setDermSessionNotes('')
                  setDermFeeCurrency('SYP')
                  setDermSessionFeeSyp('')
                  setDermSessionFeeUsd('')
                  setDermDiscountPercent('')
                  setDermSelectedMaterials([])
                  const dueSyp = Number(created.billingItem?.amountDueSyp || 0)
                  setDermOk(
                    created.billingItem
                      ? payloadMaterials.length > 0
                        ? `تم حفظ الجلسة وخصم المواد وإنشاء بند تحصيل بقيمة ${dueSyp.toLocaleString('ar-SY')} ل.س. يظهر في صفحة التحصيل للاستقبال.`
                        : `تم حفظ الجلسة وإنشاء بند تحصيل بقيمة ${dueSyp.toLocaleString('ar-SY')} ل.س. يظهر في صفحة التحصيل للاستقبال.`
                      : payloadMaterials.length > 0
                        ? 'تم حفظ الجلسة وخصم المواد بسعر صفر — بدون بند تحصيل.'
                        : 'تم حفظ الجلسة بسعر صفر — بدون بند تحصيل.',
                  )
                } catch (e) {
                  setDermErr(e instanceof ApiError ? e.message : 'تعذر حفظ جلسة الجلدية')
                } finally {
                  setDermSaving(false)
                }
              }}
            >
              {dermSaving ? 'جاري الحفظ…' : 'تأكيد الجلسة وإنشاء الفاتورة'}
            </button>
            <h3 className="card-title" style={{ marginTop: '1.25rem', fontSize: '0.95rem' }}>
              آخر جلسات الجلدية لهذا المريض
            </h3>
            {dermSessionsLoading ? (
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>جاري تحميل السجل…</p>
            ) : dermSessions.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>لا توجد جلسات جلدية مسجلة حتى الآن.</p>
            ) : (
              <div style={{ marginTop: '0.5rem', display: 'grid', gap: '0.75rem' }}>
                {dermSessions.map((s) => (
                  <div
                    key={s.id}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 10,
                      padding: '0.75rem 0.85rem',
                      background: 'var(--surface-solid)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '0.65rem 1.25rem',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                      }}
                    >
                      <div style={{ flex: '1 1 200px' }}>
                        <p style={{ margin: 0, fontWeight: 700 }}>{s.procedureDescription || '—'}</p>
                        <p style={{ margin: '0.35rem 0 0', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                          {s.businessDate} · {s.providerName}
                        </p>
                      </div>
                      <div style={{ textAlign: 'left' as const, fontSize: '0.88rem' }}>
                        <div>
                          الإجمالي:{' '}
                          <strong>{Number(s.amountDueSyp || 0).toLocaleString('ar-SY')} ل.س</strong>
                        </div>
                        <div style={{ marginTop: '0.2rem', color: 'var(--text-muted)' }}>
                          {s.isPackagePrepaid
                            ? 'مدفوعة مسبقاً (باكج)'
                            : s.billingStatus === 'paid'
                              ? 'مدفوع'
                              : s.billingStatus === 'cancelled'
                                ? 'محذوف من التحصيل'
                                : 'بانتظار التحصيل'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                        {canEditClinicalSessionRow({ id: user?.id, role }, s) ? (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ fontSize: '0.8rem' }}
                            onClick={() => void openSessionEdit(s)}
                          >
                            تكميل
                          </button>
                        ) : null}
                        {sessionDeleteButton(s.id, s.procedureDescription || 'جلدية')}
                      </div>
                    </div>
                    <ClinicalSessionDetailExtras session={s} />
                    <div style={{ marginTop: '0.65rem', display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: '0.8rem' }}
                        onClick={() => setClinicalSessionDetail(s)}
                      >
                        تفاصيل الجلسة
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="no-access">
            <strong>لا تملك صلاحية قسم الجلدية</strong>
            <p style={{ margin: '0.5rem 0 0', fontSize: '0.9rem' }}>
              تفاصيل الإجراءات والفيلر تظهر لأطباء الجلدية والمدير فقط.
            </p>
          </div>
        ))}

      {tab === 'dental' &&
        (canAccessTab(role, 'dental') ? (
          <>
            <div className="card" style={{ marginBottom: '1rem' }}>
              {id ? (
                <DentalTreatmentPlan
                  patientId={id}
                  canEdit={
                    role === 'super_admin' || role === 'dental_branch' || role === 'dental_assistant'
                  }
                  canApprove={role === 'super_admin'}
                />
              ) : null}
            </div>
            {id ? (
              <DentalExtraCredit
                patientId={id}
                canEdit={
                  role === 'super_admin' || role === 'dental_branch' || role === 'dental_assistant'
                }
                prepaidCreditSyp={Number(patient?.prepaidCreditDentalSyp) || 0}
                onCreditChange={(prepaidCreditDentalSyp) =>
                  setPatient((prev) => (prev ? { ...prev, prepaidCreditDentalSyp } : prev))
                }
              />
            ) : null}
            {id ? (
              <DentalGeneralProcedures
                patientId={id}
                canEdit={
                  role === 'super_admin' || role === 'dental_branch' || role === 'dental_assistant'
                }
              />
            ) : null}
            {id ? (
              <DentalOrthodontics
                patientId={id}
                canEdit={
                  role === 'super_admin' || role === 'dental_branch' || role === 'dental_assistant'
                }
                onFinanceChanged={
                  role === 'super_admin'
                    ? async () => {
                        await refreshClinicalSessionLists()
                        const patientRes = await api<{ patient: Patient }>(
                          `/api/patients/${encodeURIComponent(id)}`,
                        )
                        setPatient(patientRes.patient)
                      }
                    : undefined
                }
              />
            ) : null}
            <div className="card">
              <h2 className="card-title">مخطط الأسنان</h2>
              <p style={{ marginTop: '-0.35rem', marginBottom: '1rem', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
                مخطط FDI تفاعلي — يُحفظ تلقائياً على ملف المريض.
              </p>
              {id ? (
                <DentalOdontogram
                  patientId={id}
                  canEdit={
                    role === 'super_admin' || role === 'dental_branch' || role === 'dental_assistant'
                  }
                />
              ) : null}
            </div>
          </>
        ) : (
          <div className="no-access">
            <strong>لا تملك صلاحية ملف الأسنان</strong>
          </div>
        ))}

      {tab === 'skin_care' &&
        (canAccessSkinCareTab(role) ? (
          <div className="card">
            <h2 className="card-title">البشرة</h2>
            <p style={{ marginTop: '-0.25rem', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
              يُنشأ بند التحصيل تلقائياً عند حجز موعد البشرة حسب نوع الإجراء — يمكن تكميل الوصف والمواد من المستودع دون
              تغيير المبلغ.
            </p>
            {id && (role === 'super_admin' || role === 'reception') ? (
              <PatientSkinStats patientId={id} reloadKey={solSessions.length} />
            ) : null}
            {solSessions.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>لا توجد جلسات بشرة مسجّلة.</p>
            ) : (
              <div className="table-wrap" style={{ marginTop: '0.75rem' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>التاريخ</th>
                      <th>القسم</th>
                      <th>الوصف</th>
                      <th>المقدّم</th>
                      <th>المستحق</th>
                      <th>التحصيل</th>
                      <th>إجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {solSessions.flatMap((s) => {
                      const hasDetail =
                        Boolean(String(s.notes || '').trim()) || (s.materials?.length ?? 0) > 0
                      const rows = [
                        <tr key={s.id}>
                          <td>{s.businessDate}</td>
                          <td>{clinicalDeptLabelAr(s.department)}</td>
                          <td>{s.procedureDescription || '—'}</td>
                          <td>{s.providerName}</td>
                          <td>{Number(s.amountDueSyp || 0).toLocaleString('ar-SY')} ل.س</td>
                          <td>
                            {s.isPackagePrepaid
                              ? 'مدفوعة مسبقاً (باكج)'
                              : s.billingStatus === 'paid'
                                ? 'مدفوع'
                                : s.billingStatus === 'cancelled'
                                  ? 'محذوف من التحصيل'
                                  : 'معلّق'}
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                              <button
                                type="button"
                                className="btn btn-ghost"
                                style={{ fontSize: '0.78rem' }}
                                onClick={() => setClinicalSessionDetail(s)}
                              >
                                تفاصيل
                              </button>
                              {canEditClinicalSessionRow({ id: user?.id, role }, s) ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary"
                                  style={{ fontSize: '0.78rem' }}
                                  onClick={() => void openSessionEdit(s)}
                                >
                                  تكميل
                                </button>
                              ) : null}
                              {sessionDeleteButton(s.id, s.procedureDescription || clinicalDeptLabelAr(s.department))}
                            </div>
                          </td>
                        </tr>,
                      ]
                      if (hasDetail) {
                        rows.push(
                          <tr key={`${s.id}-detail`}>
                            <td colSpan={7} style={{ background: 'var(--surface-2)', padding: '0.65rem 0.75rem' }}>
                              <ClinicalSessionDetailExtras session={s} />
                            </td>
                          </tr>,
                        )
                      }
                      return rows
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <div className="no-access">
            <strong>لا تملك صلاحية عرض جلسات البشرة</strong>
          </div>
        ))}

      {clinicalSessionDetail ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setClinicalSessionDetail(null)}
        >
          <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>تفاصيل الجلسة</h3>
            <p style={{ margin: '0 0 0.5rem', fontSize: '0.88rem', color: 'var(--text-muted)' }}>
              {clinicalDeptLabelAr(clinicalSessionDetail.department)} — {clinicalSessionDetail.businessDate} —{' '}
              {clinicalSessionDetail.providerName}
            </p>
            <p style={{ margin: '0 0 0.75rem', fontWeight: 700 }}>{clinicalSessionDetail.procedureDescription || '—'}</p>
            <div style={{ fontSize: '0.88rem', display: 'grid', gap: '0.35rem' }}>
              <div>
                المستحق:{' '}
                <strong>{Number(clinicalSessionDetail.amountDueSyp || 0).toLocaleString('ar-SY')} ل.س</strong>
              </div>
              <div style={{ color: 'var(--text-muted)' }}>
                التحصيل:{' '}
                {clinicalSessionDetail.isPackagePrepaid
                  ? 'مدفوعة مسبقاً (باكج)'
                  : clinicalSessionDetail.billingStatus === 'paid'
                    ? 'مدفوع'
                    : clinicalSessionDetail.billingStatus === 'cancelled'
                      ? 'محذوف من التحصيل'
                      : 'معلّق'}
              </div>
            </div>
            <ClinicalSessionDetailExtras session={clinicalSessionDetail} />
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', marginTop: '1rem' }}>
              {canEditClinicalSessionRow({ id: user?.id, role }, clinicalSessionDetail) ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    const row = clinicalSessionDetail
                    setClinicalSessionDetail(null)
                    void openSessionEdit(row)
                  }}
                >
                  تكميل الجلسة
                </button>
              ) : null}
              <button type="button" className="btn btn-primary" onClick={() => setClinicalSessionDetail(null)}>
                إغلاق
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {sessionEditOpen && sessionEditId ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => {
            setSessionEditOpen(false)
            setSessionEditErr('')
          }}
        >
          <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>تكميل الجلسة</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.88rem', marginTop: 0 }}>
              القسم: <strong>{clinicalDeptLabelAr(sessionEditDept)}</strong> — لا يتغيّر مبلغ التحصيل عند إضافة المواد.
            </p>
            <div style={{ marginTop: '0.75rem' }}>
              <label className="form-label">وصف الإجراء / الجلسة</label>
              <input
                className="input"
                value={sessionEditProc}
                onChange={(e) => setSessionEditProc(e.target.value)}
              />
            </div>
            <div style={{ marginTop: '0.65rem' }}>
              <label className="form-label">ملاحظات الأخصائي</label>
              <textarea
                className="textarea"
                rows={3}
                value={sessionEditNotes}
                onChange={(e) => setSessionEditNotes(e.target.value)}
                placeholder="تظهر في تفاصيل الجلسة لجميع من يطلع على الملف"
              />
            </div>
            {sessionEditDept === 'dermatology' && sessionEditExistingMaterials.length > 0 ? (
              <div style={{ marginTop: '0.85rem' }}>
                <DermatologySessionMaterialsDetail materials={sessionEditExistingMaterials} />
              </div>
            ) : null}
            <h4 style={{ margin: '1rem 0 0.35rem', fontSize: '0.95rem' }}>إضافة مواد (خصم مخزون)</h4>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: 0 }}>
              حدّد المواد الجديدة فقط؛ تُضاف إلى السجل دون تعديل المبلغ على المريض.
            </p>
            <div style={{ display: 'grid', gap: '0.5rem', marginTop: '0.5rem', maxHeight: 220, overflowY: 'auto' }}>
              {sessionEditCatalog.map((item) => {
                const selected = sessionEditSelected.find((x) => x.inventoryItemId === item.id)
                return (
                  <div
                    key={item.id}
                    style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '0.5rem' }}
                  >
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(selected)}
                        onChange={(e) => toggleSessionEditMaterial(item.id, e.target.checked)}
                      />
                      <span>
                        <strong>{item.name}</strong>{' '}
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                          ({item.quantity} {item.unit})
                        </span>
                      </span>
                    </label>
                    {selected ? (
                      <div style={{ marginTop: '0.35rem' }}>
                        <label className="form-label">الكمية</label>
                        <input
                          className="input"
                          inputMode="decimal"
                          value={selected.quantity}
                          onChange={(e) => updateSessionEditMaterialLine(item.id, e.target.value)}
                        />
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
            {sessionEditErr ? (
              <p style={{ color: 'var(--danger)', fontSize: '0.88rem', marginTop: '0.65rem' }}>{sessionEditErr}</p>
            ) : null}
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', marginTop: '1.1rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={sessionEditSaving}
                onClick={() => {
                  setSessionEditOpen(false)
                  setSessionEditErr('')
                }}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={sessionEditSaving}
                onClick={async () => {
                  if (!sessionEditId) return
                  setSessionEditErr('')
                  setSessionEditSaving(true)
                  try {
                    const appendMaterials = sessionEditSelected
                      .map((line) => ({
                        inventoryItemId: line.inventoryItemId,
                        quantity: Math.max(0, parseFloat(line.quantity) || 0),
                      }))
                      .filter((x) => x.quantity > 0)
                    await api<{ session: DermatologySessionRow }>(
                      `/api/clinical/sessions/${encodeURIComponent(sessionEditId)}`,
                      {
                        method: 'PATCH',
                        body: JSON.stringify({
                          procedureDescription: sessionEditProc.trim(),
                          notes: sessionEditNotes.trim(),
                          appendMaterials,
                        }),
                      },
                    )
                    setSessionEditOpen(false)
                    await refreshClinicalSessionLists()
                  } catch (e) {
                    setSessionEditErr(e instanceof ApiError ? e.message : 'تعذر الحفظ')
                  } finally {
                    setSessionEditSaving(false)
                  }
                }}
              >
                {sessionEditSaving ? 'جاري الحفظ…' : 'حفظ'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {portalRevealCreds ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setPortalRevealCreds(null)}
        >
          <div className="modal" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>بيانات الدخول (مرة واحدة)</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.88rem' }}>
              انسخ الآن. احفظها في مكان آمن أو سلّمها للمريض شخصياً.
            </p>
            <div style={{ marginTop: '0.75rem' }}>
              <span className="form-label">اسم المستخدم</span>
              <div dir="ltr" style={{ padding: '0.45rem 0.65rem', background: 'var(--surface)', borderRadius: 8 }}>
                {portalRevealCreds.username}
              </div>
            </div>
            <div style={{ marginTop: '0.65rem' }}>
              <span className="form-label">كلمة المرور</span>
              <div
                dir="ltr"
                style={{
                  padding: '0.45rem 0.65rem',
                  background: 'var(--surface)',
                  borderRadius: 8,
                  fontFamily: 'monospace',
                }}
              >
                {portalRevealCreds.password}
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', marginTop: '1.1rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  void navigator.clipboard.writeText(
                    `اسم المستخدم: ${portalRevealCreds.username}\nكلمة المرور: ${portalRevealCreds.password}`,
                  )
                }}
              >
                نسخ الكل
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setPortalRevealCreds(null)}>
                تم
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {laserSessionDetail ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="laser-detail-title"
          onClick={() => {
            setLaserDetailActionErr('')
            setLaserSessionDetail(null)
          }}
        >
          <div
            className="modal"
            style={{ maxWidth: 520, maxHeight: '90vh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="laser-detail-title" style={{ marginTop: 0 }}>
              تفاصيل جلسة الليزر — معالجة رقم {laserSessionDetail.treatmentNumber}
            </h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginTop: 0 }}>
              معرّف السجل: {laserSessionDetail.id}
            </p>
            <div
              style={{
                display: 'grid',
                gap: '0.65rem 1rem',
                gridTemplateColumns: 'minmax(7rem, auto) 1fr',
                fontSize: '0.9rem',
                alignItems: 'start',
              }}
            >
              <span className="form-label" style={{ margin: 0 }}>
                تاريخ الإنشاء
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                {formatClinicDate(laserSessionDetail.createdAt)}
              </span>
              <span className="form-label" style={{ margin: 0 }}>
                آخر تحديث
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                {laserSessionDetail.updatedAt
                  ? formatClinicDate(laserSessionDetail.updatedAt)
                  : '—'}
              </span>
              <span className="form-label" style={{ margin: 0 }}>
                الحالة
              </span>
              <span>{laserStatusAr[laserSessionDetail.status] ?? laserSessionDetail.status}</span>
              <span className="form-label" style={{ margin: 0 }}>
                نوع الليزر
              </span>
              <span>{laserSessionDetail.laserType}</span>
              <span className="form-label" style={{ margin: 0 }}>
                الغرفة
              </span>
              <span>{laserSessionDetail.room}</span>
              <span className="form-label" style={{ margin: 0 }}>
                المعالج
              </span>
              <span>{laserSessionDetail.operatorName}</span>
              <span className="form-label" style={{ margin: 0 }}>
                تصنيف الجلسة
              </span>
              <span>{laserSessionDetail.sessionTypeLabel?.trim() || '—'}</span>
              <span className="form-label" style={{ margin: 0 }}>
                P.W
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{laserSessionDetail.pw || '—'}</span>
              <span className="form-label" style={{ margin: 0 }}>
                Pulse
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{laserSessionDetail.pulse || '—'}</span>
              <span className="form-label" style={{ margin: 0 }}>
                عدد الضربات
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{laserSessionDetail.shotCount || '—'}</span>
              <span className="form-label" style={{ margin: 0 }}>
                محاسبة الضربات
              </span>
              <span>{laserSessionDetail.chargeByPulseCount ? 'نعم (سعر × عدد الضربات)' : 'لا'}</span>
              <span className="form-label" style={{ margin: 0 }}>
                الكلفة (ل.س)
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                {Number(laserSessionDetail.costSyp).toLocaleString('ar-SY', { maximumFractionDigits: 2 })}
              </span>
              <span className="form-label" style={{ margin: 0 }}>
                نسبة الحسم
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{laserSessionDetail.discountPercent}%</span>
              <span className="form-label" style={{ margin: 0 }}>
                الفوترة
              </span>
              <span style={{ fontSize: '0.88rem' }}>
                {laserSessionDetail.billingItemId
                  ? 'مسجّل بند تحصيل — يُؤكَّد في صفحة «التحصيل» ثم يُرحَّل للمحاسبة.'
                  : 'سجل قديم (بدون مسار التحصيل الحالي).'}
              </span>
              <span className="form-label" style={{ margin: 0 }}>
                التحصيل
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                {formatLaserCollectedSyp(laserSessionDetail.collectedAmountSyp ?? null)}
              </span>
              {laserSessionDetail.packageAreaBreakdown ? (
                <>
                  <span className="form-label" style={{ margin: 0, alignSelf: 'start' }}>
                    مناطق الباكج
                  </span>
                  <div style={{ lineHeight: 1.5, wordBreak: 'break-word' }}>
                    <PackageSessionAreasBreakdownView breakdown={laserSessionDetail.packageAreaBreakdown} />
                    {laserSessionDetail.lineItems?.some((li) => li.isAddon) ? (
                      <p style={{ margin: '0.5rem 0 0', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                        إضافات خارج الباكج:{' '}
                        {formatPackageAreaList(
                          laserSessionDetail.lineItems
                            .filter((li) => li.isAddon)
                            .map((li) => li.areaLabel.trim())
                            .filter(Boolean),
                        )}
                      </p>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <span className="form-label" style={{ margin: 0, alignSelf: 'start' }}>
                    المناطق المعالجة
                  </span>
                  <span style={{ lineHeight: 1.5, wordBreak: 'break-word' }}>
                    {resolveLaserAreasDisplay(
                      laserSessionDetail.areaIds || [],
                      laserSessionDetail.manualAreaLabels,
                      laserCatalog,
                    )}
                  </span>
                </>
              )}
              <span className="form-label" style={{ margin: 0, alignSelf: 'start' }}>
                ملاحظات
              </span>
              <span style={{ whiteSpace: 'pre-wrap', lineHeight: 1.45 }}>
                {laserSessionDetail.notes?.trim() || '—'}
              </span>
            </div>
            {laserDetailActionErr ? (
              <p style={{ color: 'var(--danger)', fontSize: '0.85rem', margin: '0.75rem 0 0' }}>
                {laserDetailActionErr}
              </p>
            ) : null}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '0.5rem',
                justifyContent: 'flex-end',
                marginTop: '1.25rem',
              }}
            >
              {(role === 'super_admin' || role === 'laser') &&
              (laserSessionDetail.status === 'scheduled' ||
                laserSessionDetail.status === 'in_progress') ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={laserSessionCompleting}
                  onClick={() => void completeLaserSessionClinically()}
                >
                  {laserSessionCompleting ? 'جاري الحفظ…' : 'إتمام الجلسة (انتهاء العلاج)'}
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setLaserDetailActionErr('')
                  setLaserSessionDetail(null)
                }}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <BillingPaymentModal
        open={pkgPayModal != null}
        onClose={() => {
          if (pkgPayModalBusy) return
          setPkgPayModal(null)
          setPkgPayModalErr('')
        }}
        onConfirm={(payment) => confirmPackagePayment(payment)}
        busy={pkgPayModalBusy}
        externalError={pkgPayModalErr}
        title={
          pkgPayModal?.kind === 'solarium' ? 'تحصيل باكج سولاريوم' : 'تحصيل باكج ليزر'
        }
        subtitle={pkgPayModal?.subtitle}
        listDueSyp={pkgPayModal?.listDueSyp ?? 0}
        usdSypRate={usdSypRate}
        clinicBusinessDate={clinicBusinessDate || undefined}
        itemBusinessDate={clinicBusinessDate || undefined}
        confirmLabel="حفظ الباكج وتحصيل"
        bankOptions={paymentBanks}
      />

      <BillingPaymentModal
        open={debtPayModalOpen}
        onClose={() => {
          if (debtPayBusy) return
          setDebtPayModalOpen(false)
          setDebtPayErr('')
        }}
        onConfirm={(payment) => void confirmDebtSettlement(payment)}
        busy={debtPayBusy}
        externalError={debtPayErr}
        title="تسديد ذمة المريض"
        subtitle={`الذمة الحالية: ${formatOpenDebtLabel()} — يمكن التحصيل بالليرة أو الدولار أو كليهما (الذمة الأصلية تبقى بليرتها/دولارها).`}
        listDueSyp={debtNow}
        usdSypRate={usdSypRate}
        clinicBusinessDate={clinicBusinessDate || undefined}
        itemBusinessDate={clinicBusinessDate || undefined}
        confirmLabel="تأكيد تسديد الذمة"
        bankOptions={paymentBanks}
        allowZeroAmount={false}
      />
    </>
  )
}
