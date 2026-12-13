import { Router } from 'express'
import mongoose from 'mongoose'
import { DentalMasterPlan } from '../models/DentalMasterPlan.js'
import {
  DentalChartMarkOption,
  DENTAL_CHART_MARK_CATEGORIES,
  DENTAL_CHART_MARK_SHAPES,
} from '../models/DentalChartMarkOption.js'
import { Patient } from '../models/Patient.js'
import { User } from '../models/User.js'
import { authMiddleware, requireActiveDay, requireRoles } from '../middleware/auth.js'
import { loadBusinessDay } from '../middleware/loadBusinessDay.js'
import { writeAudit } from '../utils/audit.js'
import { patientToDto } from '../utils/dto.js'
import {
  DENTAL_ELIAS_DISPLAY_NAME,
  DENTAL_ELIAS_PROVIDER_KEY,
  DENTAL_ELIAS_VIRTUAL_ID,
  resolveDentalProviderFields,
} from '../services/dentalDoctorConstants.js'
import {
  generalTreatmentSharePercent,
  listDentalClinicSessions,
  listDentalPatientsAccounts,
} from '../services/dentalFinanceShares.js'
import { loadDoctorShareContext } from '../services/doctorShareSettings.js'
import {
  ORTHO_SESSION_RULE,
  buildOrthoCaseSessionsView,
  isOrthoSessionRule,
  orthoDoctorRatio,
} from '../services/orthoSessions.js'
import { deleteDentalTreatmentFully } from '../services/deleteDentalTreatment.js'
import {
  deleteOrthodonticCaseFully,
  deleteOrthodonticInstallmentFully,
} from '../services/deleteOrthodontic.js'
import {
  dentalLabToAdminDto,
  labPaymentEffectiveSyp,
  listActiveDentalLabs,
  listDentalLabAccounts,
} from '../services/dentalLabs.js'
import { DentalLab } from '../models/DentalLab.js'
import { BillingItem } from '../models/BillingItem.js'
import { ClinicalSession } from '../models/ClinicalSession.js'
import { isValidYmd, todayBusinessDate } from '../utils/date.js'
import {
  GENERAL_PROCEDURE_COMMISSION_RULE,
  addConsumable,
  buildGeneralProceduresReport,
  buildGeneralTreatmentSessionsView,
  closeSession,
  isCashSessionRule,
  openSession,
  removeConsumable,
} from '../services/generalProcedureSessions.js'
import { round6 } from '../utils/money.js'
import { withKeyedLock } from '../utils/keyedMutex.js'

export const dentalRouter = Router()
dentalRouter.use(authMiddleware, loadBusinessDay)

const DENTAL_READ = ['super_admin', 'dental_branch', 'dental_assistant', 'reception']
const DENTAL_CHART_WRITE = ['super_admin', 'dental_branch', 'dental_assistant']
const DENTAL_LAB_ROLES = ['super_admin', 'dental_branch', 'dental_assistant']
const FDI_VALID = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27, 28, 31, 32, 33, 34, 35, 36, 37, 38, 41, 42, 43, 44, 45,
  46, 47, 48,
])
const SURFACE_VIEWS = new Set(['buccal', 'occlusal'])
const SURFACE_REGIONS = new Set(['M', 'D', 'O', 'B', 'L', 'I'])
const SURFACE_SHAPES = new Set(['fill', 'outline', 'cross', 'stripe', 'dot'])

const DEFAULT_CHART_MARKS = [
  { name: 'حشوة سابقة', color: '#c4b5a0', shape: 'fill', category: 'baseline', sortOrder: 0 },
  { name: 'حشوة عيادة', color: '#0d9488', shape: 'fill', category: 'clinic', sortOrder: 1 },
]

function normalizeHexColor(raw, fallback = '#0d9488') {
  const s = String(raw || '').trim()
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase()
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const r = s[1]
    const g = s[2]
    const b = s[3]
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return fallback
}

function chartMarkOptionToDto(row) {
  const o = row?.toObject ? row.toObject() : row
  return {
    id: String(o._id),
    name: String(o.name || '').trim(),
    color: normalizeHexColor(o.color),
    shape: SURFACE_SHAPES.has(String(o.shape || '')) ? String(o.shape) : 'fill',
    category: DENTAL_CHART_MARK_CATEGORIES.includes(String(o.category || ''))
      ? String(o.category)
      : 'both',
    active: o.active !== false,
    sortOrder: Number(o.sortOrder) || 0,
  }
}

async function ensureDefaultChartMarks() {
  for (const p of DEFAULT_CHART_MARKS) {
    await DentalChartMarkOption.updateOne(
      { name: p.name },
      {
        $setOnInsert: {
          name: p.name,
          color: p.color,
          shape: p.shape,
          category: p.category,
          active: true,
          sortOrder: p.sortOrder,
        },
      },
      { upsert: true },
    )
  }
}

function surfaceMarkToDto(s) {
  const shapeRaw = String(s?.shape || '').trim()
  const colorRaw = String(s?.color || '').trim()
  return {
    view: s.view === 'occlusal' ? 'occlusal' : 'buccal',
    region: String(s.region || 'O').toUpperCase(),
    label: String(s.label || 'حشوة كومبوزيت').trim().slice(0, 120),
    origin: s.origin === 'clinic' ? 'clinic' : 'preexisting',
    markOptionId: String(s.markOptionId || '').trim().slice(0, 40),
    color: colorRaw ? normalizeHexColor(colorRaw, '') : '',
    shape: SURFACE_SHAPES.has(shapeRaw) ? shapeRaw : '',
  }
}

function normalizeYmd(raw, fallback = '') {
  const s = String(raw || '').trim().slice(0, 10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  return fallback
}

function treatmentEffectiveTotalSyp(totalCostSyp, totalCostUsd, costUsdSypRate) {
  const syp = Math.max(0, Math.round(Number(totalCostSyp) || 0))
  const usd = Math.max(0, Number(totalCostUsd) || 0)
  const rate = Math.max(0, Number(costUsdSypRate) || 0)
  const fromUsd = usd > 0 && rate > 0 ? Math.round(usd * rate) : 0
  return syp + fromUsd
}

function normalizeTreatment(raw) {
  const t = raw && typeof raw === 'object' ? raw : {}
  const totalCostSyp = Math.max(0, Math.round(Number(t.totalCostSyp) || 0))
  const totalCostUsd = Math.max(0, round6(Number(t.totalCostUsd) || 0))
  let costUsdSypRate = Math.max(0, Number(t.costUsdSypRate) || 0)
  if (totalCostUsd > 0 && !(costUsdSypRate > 0)) {
    costUsdSypRate = Math.max(0, Number(t._fallbackUsdSypRate) || 0)
  }
  if (!(totalCostUsd > 0)) costUsdSypRate = 0
  const effectiveTotal = treatmentEffectiveTotalSyp(totalCostSyp, totalCostUsd, costUsdSypRate)

  const payments = []
  let paidSum = 0
  if (Array.isArray(t.payments)) {
    for (const p of t.payments) {
      const currency = String(p?.currency || '').toLowerCase() === 'usd' ? 'usd' : 'syp'
      let amountUsd = Math.max(0, round6(Number(p?.amountUsd) || 0))
      let rateUsed = Math.max(0, Number(p?.usdSypRateUsed) || 0)
      let amountSyp = Math.max(0, Math.round(Number(p?.amountSyp) || 0))

      if (currency === 'usd') {
        if (!(amountUsd > 0) && amountSyp > 0 && rateUsed > 0) {
          amountUsd = round6(amountSyp / rateUsed)
        }
        if (!(rateUsed > 0)) rateUsed = costUsdSypRate || Math.max(0, Number(t._fallbackUsdSypRate) || 0)
        if (amountUsd > 0 && rateUsed > 0) {
          amountSyp = Math.round(amountUsd * rateUsed)
        }
      } else {
        amountUsd = 0
        rateUsed = 0
      }

      if (!(amountSyp > 0) && !(amountUsd > 0)) continue
      if (paidSum + amountSyp > effectiveTotal && effectiveTotal > 0) {
        amountSyp = Math.max(0, effectiveTotal - paidSum)
        if (!(amountSyp > 0)) break
        if (currency === 'usd' && rateUsed > 0) amountUsd = round6(amountSyp / rateUsed)
      }
      payments.push({
        amountSyp,
        amountUsd: currency === 'usd' ? amountUsd : 0,
        currency,
        usdSypRateUsed: currency === 'usd' ? rateUsed : 0,
        paidAt: String(p?.paidAt || '').trim().slice(0, 32),
        note: String(p?.note || '').trim().slice(0, 300),
      })
      paidSum += amountSyp
      if (payments.length >= 80) break
    }
  }
  let businessDate = normalizeYmd(t.businessDate)
  if (!businessDate) {
    const firstPay = payments.find((p) => /^\d{4}-\d{2}-\d{2}$/.test(String(p.paidAt || '').slice(0, 10)))
    businessDate = firstPay ? String(firstPay.paidAt).slice(0, 10) : todayBusinessDate()
  }
  const providerRaw = t.providerUserId != null ? String(t.providerUserId).trim() : ''
  const resolved = resolveDentalProviderFields({
    providerUserId: providerRaw,
    providerKey: t.providerKey,
    doctorName: t.doctorName,
  })
  let providerUserId = null
  if (!resolved.isElias && mongoose.Types.ObjectId.isValid(providerRaw)) {
    providerUserId = providerRaw
  }
  const out = {
    procedureDescription: String(t.procedureDescription || '').trim().slice(0, 2000),
    totalCostSyp,
    totalCostUsd,
    costUsdSypRate,
    doctorName: resolved.isElias
      ? DENTAL_ELIAS_DISPLAY_NAME
      : String(resolved.doctorName || t.doctorName || '').trim().slice(0, 160),
    providerUserId,
    providerKey: resolved.isElias ? DENTAL_ELIAS_PROVIDER_KEY : String(resolved.providerKey || '').trim().slice(0, 40),
    businessDate,
    payments,
  }
  const gaEnabled = t.generalAnesthesia === true || t.generalAnesthesia === 'true' || t.generalAnesthesia === 1
  let gaSyp = Math.max(0, Math.round(Number(t.generalAnesthesiaAmountSyp) || 0))
  let gaUsd = Math.max(0, round6(Number(t.generalAnesthesiaAmountUsd) || 0))
  let gaRate = Math.max(0, Number(t.generalAnesthesiaUsdSypRate) || 0)
  if (gaUsd > 0 && !(gaRate > 0)) {
    gaRate = Math.max(0, Number(t._fallbackUsdSypRate) || costUsdSypRate || 0)
  }
  if (!(gaUsd > 0)) gaRate = 0
  if (!gaEnabled) {
    gaSyp = 0
    gaUsd = 0
    gaRate = 0
  }
  out.generalAnesthesia = Boolean(gaEnabled)
  out.generalAnesthesiaAmountSyp = gaEnabled ? gaSyp : 0
  out.generalAnesthesiaAmountUsd = gaEnabled ? gaUsd : 0
  out.generalAnesthesiaUsdSypRate = gaEnabled ? gaRate : 0
  if (t._id) out._id = t._id
  else if (t.id && mongoose.Types.ObjectId.isValid(String(t.id))) out._id = t.id
  /** مفتاح العميل الثابت لإجراء لم يحصل بعد على _id (مثل t-…) — يمنع إنشاء نسخة ثانية عند إعادة الإرسال */
  const clientKeyRaw = String(t.clientKey || (!out._id && t.id ? t.id : '') || '').trim()
  if (clientKeyRaw) out.clientKey = clientKeyRaw.slice(0, 80)
  const billingRaw = t.billingItemId != null ? String(t.billingItemId).trim() : ''
  if (billingRaw && mongoose.Types.ObjectId.isValid(billingRaw)) out.billingItemId = billingRaw
  const csRaw = t.clinicalSessionId != null ? String(t.clinicalSessionId).trim() : ''
  if (csRaw && mongoose.Types.ObjectId.isValid(csRaw)) out.clinicalSessionId = csRaw
  return out
}

function treatmentHasContent(n) {
  return (
    Boolean(String(n.procedureDescription || '').trim()) ||
    Number(n.totalCostSyp) > 0 ||
    Number(n.totalCostUsd) > 0 ||
    Boolean(String(n.doctorName || '').trim()) ||
    Boolean(n.providerUserId) ||
    Boolean(String(n.providerKey || '').trim()) ||
    (Array.isArray(n.payments) && n.payments.length > 0)
  )
}

function normalizeTreatmentsList(row, fallbackUsdSypRate = 0) {
  const list = []
  const injectRate = (item) =>
    item && typeof item === 'object' ? { ...item, _fallbackUsdSypRate: fallbackUsdSypRate } : item
  if (Array.isArray(row?.treatments) && row.treatments.length > 0) {
    for (const item of row.treatments) {
      const n = normalizeTreatment(injectRate(item))
      if (treatmentHasContent(n) || list.length === 0) list.push(n)
      if (list.length >= 40) break
    }
  } else if (row?.treatment) {
    const n = normalizeTreatment(injectRate(row.treatment))
    if (treatmentHasContent(n)) list.push(n)
  }
  return list
}

function treatmentToDto(t, billingMap, ctx = null) {
  const n = normalizeTreatment(t)
  const rawPays = Array.isArray(t?.payments) ? t.payments : []
  const isElias = String(n.providerKey || '') === DENTAL_ELIAS_PROVIDER_KEY
  const billingItemId = t?.billingItemId ? String(t.billingItemId) : n.billingItemId ? String(n.billingItemId) : ''
  const billingMeta = billingItemId && billingMap ? billingMap.get(billingItemId) : null
  return {
    id: t?._id ? String(t._id) : undefined,
    procedureDescription: n.procedureDescription,
    totalCostSyp: n.totalCostSyp,
    totalCostUsd: n.totalCostUsd,
    costUsdSypRate: n.costUsdSypRate,
    doctorName: n.doctorName,
    providerUserId: isElias ? DENTAL_ELIAS_VIRTUAL_ID : n.providerUserId ? String(n.providerUserId) : null,
    providerKey: n.providerKey || '',
    businessDate: n.businessDate || '',
    billingItemId: billingItemId || null,
    clinicalSessionId: t?.clinicalSessionId
      ? String(t.clinicalSessionId)
      : n.clinicalSessionId
        ? String(n.clinicalSessionId)
        : null,
    billingStatus: billingMeta?.status || (billingItemId ? 'pending_payment' : null),
    payments: (n.payments || []).map((p, idx) => ({
      id: rawPays[idx]?._id ? String(rawPays[idx]._id) : `p-${idx}`,
      amountSyp: Math.round(Number(p.amountSyp) || 0),
      amountUsd: round6(Number(p.amountUsd) || 0),
      currency: p.currency === 'usd' ? 'usd' : 'syp',
      usdSypRateUsed: Math.max(0, Number(p.usdSypRateUsed) || 0),
      paidAt: String(p.paidAt || ''),
      note: String(p.note || ''),
      sessionId: rawPays[idx]?.sessionId ? String(rawPays[idx].sessionId) : null,
    })),
    commissionRule: isCashSessionRule(t) ? GENERAL_PROCEDURE_COMMISSION_RULE : '',
    sessionsView: isCashSessionRule(t)
      ? buildGeneralTreatmentSessionsView(t, { sharePercent: ctx ? generalTreatmentSharePercent(t, ctx) : 0 })
      : null,
    generalAnesthesia: Boolean(n.generalAnesthesia),
    generalAnesthesiaAmountSyp: Math.max(0, Math.round(Number(n.generalAnesthesiaAmountSyp) || 0)),
    generalAnesthesiaAmountUsd: Math.max(0, round6(Number(n.generalAnesthesiaAmountUsd) || 0)),
    generalAnesthesiaUsdSypRate: Math.max(0, Number(n.generalAnesthesiaUsdSypRate) || 0),
  }
}

function normalizeLabWorks(raw, fallbackUsdSypRate = 0) {
  if (!Array.isArray(raw)) return []
  const out = []
  const today = todayBusinessDate()
  for (const row of raw) {
    const labName = String(row?.labName || '').trim().slice(0, 200)
    const labIdRaw = row?.labId != null ? String(row.labId).trim() : ''
    const labId = mongoose.Types.ObjectId.isValid(labIdRaw) ? labIdRaw : null
    const procedureDescription = String(row?.procedureDescription || '').trim().slice(0, 1000)
    const amountSyp = Math.max(0, Math.round(Number(row?.amountSyp) || 0))
    const amountUsd = Math.max(0, round6(Number(row?.amountUsd) || 0))
    let usdSypRate = Math.max(0, Number(row?.usdSypRate) || 0)
    if (amountUsd > 0 && !(usdSypRate > 0)) {
      usdSypRate = Math.max(0, Number(fallbackUsdSypRate) || 0)
    }
    if (!(amountUsd > 0)) usdSypRate = 0
    if (!labName && !labId && !procedureDescription && !(amountSyp > 0) && !(amountUsd > 0)) continue
    const businessDate = normalizeYmd(row?.businessDate, today)
    const providerRaw = row?.providerUserId != null ? String(row.providerUserId).trim() : ''
    const resolved = resolveDentalProviderFields({
      providerUserId: providerRaw,
      providerKey: row?.providerKey,
      doctorName: row?.doctorName,
    })
    let providerUserId = null
    if (!resolved.isElias && mongoose.Types.ObjectId.isValid(providerRaw)) {
      providerUserId = providerRaw
    }
    const item = {
      labId,
      labName,
      procedureDescription,
      amountSyp,
      amountUsd,
      usdSypRate,
      businessDate,
      doctorName: resolved.isElias
        ? DENTAL_ELIAS_DISPLAY_NAME
        : String(resolved.doctorName || row?.doctorName || '').trim().slice(0, 160),
      providerUserId,
      providerKey: resolved.isElias
        ? DENTAL_ELIAS_PROVIDER_KEY
        : String(resolved.providerKey || '').trim().slice(0, 40),
    }
    if (row?._id) item._id = row._id
    else if (row?.id && mongoose.Types.ObjectId.isValid(String(row.id))) item._id = row.id
    const linkedRaw =
      row?.linkedGeneralTreatmentId != null ? String(row.linkedGeneralTreatmentId).trim() : ''
    if (linkedRaw && mongoose.Types.ObjectId.isValid(linkedRaw)) {
      item.linkedGeneralTreatmentId = linkedRaw
    }
    out.push(item)
    if (out.length >= 80) break
  }
  return out
}

function labWorkToDto(row) {
  const n = normalizeLabWorks([row])[0] || {
    labId: null,
    labName: '',
    procedureDescription: '',
    amountSyp: 0,
    amountUsd: 0,
    usdSypRate: 0,
    businessDate: '',
    doctorName: '',
    providerUserId: null,
    providerKey: '',
    linkedGeneralTreatmentId: null,
  }
  const isElias = String(n.providerKey || '') === DENTAL_ELIAS_PROVIDER_KEY
  const labId =
    n.labId ||
    (row?.labId && mongoose.Types.ObjectId.isValid(String(row.labId)) ? String(row.labId) : null)
  const linked =
    n.linkedGeneralTreatmentId ||
    (row?.linkedGeneralTreatmentId &&
    mongoose.Types.ObjectId.isValid(String(row.linkedGeneralTreatmentId))
      ? String(row.linkedGeneralTreatmentId)
      : null)
  return {
    id: row?._id ? String(row._id) : undefined,
    labId: labId ? String(labId) : null,
    labName: n.labName,
    procedureDescription: n.procedureDescription,
    amountSyp: n.amountSyp,
    amountUsd: round6(Number(n.amountUsd) || 0),
    usdSypRate: Math.max(0, Number(n.usdSypRate) || 0),
    businessDate: n.businessDate || '',
    doctorName: n.doctorName || '',
    providerUserId: isElias ? DENTAL_ELIAS_VIRTUAL_ID : n.providerUserId ? String(n.providerUserId) : null,
    providerKey: n.providerKey || '',
    linkedGeneralTreatmentId: linked || null,
  }
}

function emptyDentalChartDto() {
  return {
    teeth: [],
    generalTreatments: [],
    generalLabWorks: [],
    orthodonticCases: [],
    updatedAt: null,
    updatedBy: null,
  }
}

function normalizeOrthoInstallment(row, fallbackUsdSypRate = 0) {
  const amountSyp = Math.max(0, Math.round(Number(row?.amountSyp) || 0))
  const amountUsd = Math.max(0, round6(Number(row?.amountUsd) || 0))
  let costUsdSypRate = Math.max(0, Number(row?.costUsdSypRate) || 0)
  if (amountUsd > 0 && !(costUsdSypRate > 0)) {
    costUsdSypRate = Math.max(0, Number(fallbackUsdSypRate) || 0)
  }
  if (!(amountUsd > 0)) costUsdSypRate = 0
  const businessDate = normalizeYmd(row?.businessDate, todayBusinessDate())
  const note = String(row?.note || '').trim().slice(0, 300)
  if (!(amountSyp > 0) && !(amountUsd > 0) && !note && !row?.billingItemId) return null
  const payments = Array.isArray(row?.payments)
    ? row.payments.map((p) => ({
        amountSyp: Math.max(0, Math.round(Number(p.amountSyp) || 0)),
        amountUsd: Math.max(0, round6(Number(p.amountUsd) || 0)),
        currency: p.currency === 'usd' ? 'usd' : 'syp',
        usdSypRateUsed: Math.max(0, Number(p.usdSypRateUsed) || 0),
        paidAt: String(p.paidAt || '').trim().slice(0, 10),
        note: String(p.note || '').trim().slice(0, 300),
        ...(p._id ? { _id: p._id } : {}),
      }))
    : []
  const item = {
    amountSyp,
    amountUsd,
    costUsdSypRate,
    businessDate,
    note,
    payments,
  }
  if (row?._id) item._id = row._id
  if (row?.id && mongoose.Types.ObjectId.isValid(String(row.id))) item._id = row.id
  const billingRaw = row?.billingItemId != null ? String(row.billingItemId).trim() : ''
  if (billingRaw && mongoose.Types.ObjectId.isValid(billingRaw)) item.billingItemId = billingRaw
  const csRaw = row?.clinicalSessionId != null ? String(row.clinicalSessionId).trim() : ''
  if (csRaw && mongoose.Types.ObjectId.isValid(csRaw)) item.clinicalSessionId = csRaw
  return item
}

function normalizeOrthoSupply(row, fallbackUsdSypRate = 0) {
  const name = String(row?.name || '').trim().slice(0, 200)
  const amountSyp = Math.max(0, Math.round(Number(row?.amountSyp) || 0))
  const amountUsd = Math.max(0, round6(Number(row?.amountUsd) || 0))
  let costUsdSypRate = Math.max(0, Number(row?.costUsdSypRate) || 0)
  if (amountUsd > 0 && !(costUsdSypRate > 0)) {
    costUsdSypRate = Math.max(0, Number(fallbackUsdSypRate) || 0)
  }
  if (!(amountUsd > 0)) costUsdSypRate = 0
  if (!name && !(amountSyp > 0) && !(amountUsd > 0)) return null
  const businessDate = normalizeYmd(row?.businessDate, todayBusinessDate())
  const quantity = Math.max(0, Math.round((Number(row?.quantity) || 0) * 1000) / 1000) || 1
  const installmentRaw = row?.installmentId != null ? String(row.installmentId).trim() : ''
  const item = {
    name: name || 'مستلزم',
    quantity,
    amountSyp,
    amountUsd,
    costUsdSypRate,
    businessDate,
    installmentId: mongoose.Types.ObjectId.isValid(installmentRaw) ? installmentRaw : null,
  }
  if (row?._id) item._id = row._id
  if (row?.id && mongoose.Types.ObjectId.isValid(String(row.id))) item._id = row.id
  return item
}

function orthoSupplyAuditRow(orthoCase, sup) {
  return {
    caseId: orthoCase?._id ? String(orthoCase._id) : '',
    caseTitle: String(orthoCase?.title || 'تقويم'),
    doctorName: String(orthoCase?.doctorName || ''),
    supplyId: sup?._id ? String(sup._id) : '',
    name: String(sup?.name || ''),
    amountSyp: Math.max(0, Math.round(Number(sup?.amountSyp) || 0)),
    amountUsd: Math.max(0, Number(sup?.amountUsd) || 0),
    businessDate: String(sup?.businessDate || ''),
  }
}

/** فرق مستلزمات التقويم قبل/بعد الحفظ — لسجل التدقيق */
function diffOrthoSupplies(prevCases, nextCases) {
  const index = (cases) => {
    const m = new Map()
    for (const c of cases || []) {
      for (const sup of c?.supplies || []) {
        const row = orthoSupplyAuditRow(c, sup)
        const key = row.supplyId || `${row.caseId}|${row.name}|${row.amountSyp}|${row.amountUsd}|${row.businessDate}`
        m.set(key, row)
      }
    }
    return m
  }
  const before = index(prevCases)
  const after = index(nextCases)
  const suppliesAdded = [...after.entries()].filter(([k]) => !before.has(k)).map(([, v]) => v)
  const suppliesRemoved = [...before.entries()].filter(([k]) => !after.has(k)).map(([, v]) => v)
  const out = {}
  if (suppliesAdded.length) out.orthoSuppliesAdded = suppliesAdded
  if (suppliesRemoved.length) out.orthoSuppliesRemoved = suppliesRemoved
  return out
}

export function normalizeOrthodonticCases(raw, fallbackUsdSypRate = 0) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const row of raw) {
    const resolved = resolveDentalProviderFields({
      providerUserId: row?.providerUserId,
      providerKey: row?.providerKey,
      doctorName: row?.doctorName,
    })
    const providerRaw = row?.providerUserId != null ? String(row.providerUserId).trim() : ''
    let providerUserId = null
    if (!resolved.isElias && mongoose.Types.ObjectId.isValid(providerRaw)) {
      providerUserId = providerRaw
    }
    const totalCostSyp = Math.max(0, Math.round(Number(row?.totalCostSyp) || 0))
    const totalCostUsd = Math.max(0, round6(Number(row?.totalCostUsd) || 0))
    let costUsdSypRate = Math.max(0, Number(row?.costUsdSypRate) || 0)
    if (totalCostUsd > 0 && !(costUsdSypRate > 0)) {
      costUsdSypRate = Math.max(0, Number(fallbackUsdSypRate) || 0)
    }
    if (!(totalCostUsd > 0)) costUsdSypRate = 0
    const installments = []
    for (const inst of row?.installments || []) {
      const n = normalizeOrthoInstallment(inst, fallbackUsdSypRate)
      if (n) installments.push(n)
      if (installments.length >= 80) break
    }
    const supplies = []
    const instIds = new Set(installments.filter((x) => x._id).map((x) => String(x._id)))
    for (const s of row?.supplies || []) {
      const n = normalizeOrthoSupply(s, fallbackUsdSypRate)
      if (n) {
        /** مستلزم مربوط بجلسة غير موجودة في هذه الحالة → يبقى بلا ربط بدل ربط خاطئ */
        if (n.installmentId && !instIds.has(String(n.installmentId))) n.installmentId = null
        /** تاريخ مستلزم الجلسة = تاريخ الجلسة نفسها */
        if (n.installmentId) {
          const inst = installments.find((x) => String(x._id) === String(n.installmentId))
          if (inst?.businessDate) n.businessDate = inst.businessDate
        }
        supplies.push(n)
      }
      if (supplies.length >= 200) break
    }
    const title = String(row?.title || 'تقويم').trim().slice(0, 200) || 'تقويم'
    const notes = String(row?.notes || '').trim().slice(0, 2000)
    const startedAt = normalizeYmd(row?.startedAt, todayBusinessDate())
    const hasDoctor =
      resolved.isElias ||
      Boolean(providerUserId) ||
      Boolean(String(resolved.doctorName || '').trim())
    if (
      !hasDoctor &&
      installments.length === 0 &&
      supplies.length === 0 &&
      !(totalCostSyp > 0) &&
      !(totalCostUsd > 0) &&
      !notes
    ) {
      continue
    }
    const item = {
      title,
      doctorName: resolved.isElias
        ? DENTAL_ELIAS_DISPLAY_NAME
        : String(resolved.doctorName || row?.doctorName || '').trim().slice(0, 160),
      providerUserId,
      providerKey: resolved.isElias
        ? DENTAL_ELIAS_PROVIDER_KEY
        : String(resolved.providerKey || '').trim().slice(0, 40),
      totalCostSyp,
      totalCostUsd,
      costUsdSypRate,
      notes,
      startedAt,
      active: row?.active === false ? false : true,
      installments,
      supplies,
    }
    if (row?._id) item._id = row._id
    if (row?.id && mongoose.Types.ObjectId.isValid(String(row.id))) item._id = row.id
    out.push(item)
    if (out.length >= 20) break
  }
  return out
}

export function mergePreviousOrthoBillingLinks(prevList, nextList) {
  const prevById = new Map()
  for (const c of prevList || []) {
    if (c?._id) prevById.set(String(c._id), c)
  }
  for (const c of nextList || []) {
    const prevCase = c._id ? prevById.get(String(c._id)) : null
    /**
     * قاعدة الحساب يديرها الخادم فقط: حالة جديدة → جلسات التقويم (التقسيم الثلاثي على صافي كل جلسة)،
     * حالة موجودة تبقى على قاعدتها (لا يُعاد احتساب الحالات القديمة بصمت).
     */
    c.commissionRule = prevCase ? String(prevCase.commissionRule || '') : ORTHO_SESSION_RULE
    const prevInstById = new Map()
    for (const inst of prevCase?.installments || []) {
      if (inst?._id) prevInstById.set(String(inst._id), inst)
    }
    for (const inst of c.installments || []) {
      const prev = inst._id ? prevInstById.get(String(inst._id)) : null
      if (!prev) continue
      if (prev.billingItemId) inst.billingItemId = prev.billingItemId
      if (prev.clinicalSessionId) inst.clinicalSessionId = prev.clinicalSessionId
      if (Array.isArray(prev.payments) && prev.payments.length > 0) {
        const nextPaid = Array.isArray(inst.payments) ? inst.payments.length : 0
        if (!(nextPaid > 0)) inst.payments = prev.payments
      }
    }
  }
  return nextList
}

function orthoInstallmentToDto(inst, billingMap) {
  const billingItemId = inst?.billingItemId ? String(inst.billingItemId) : ''
  const billingMeta = billingItemId && billingMap ? billingMap.get(billingItemId) : null
  const rawPays = Array.isArray(inst?.payments) ? inst.payments : []
  return {
    id: inst?._id ? String(inst._id) : undefined,
    amountSyp: Math.max(0, Math.round(Number(inst?.amountSyp) || 0)),
    amountUsd: Math.max(0, round6(Number(inst?.amountUsd) || 0)),
    costUsdSypRate: Math.max(0, Number(inst?.costUsdSypRate) || 0),
    businessDate: String(inst?.businessDate || '').trim().slice(0, 10),
    note: String(inst?.note || '').trim(),
    billingItemId: billingItemId || null,
    clinicalSessionId: inst?.clinicalSessionId ? String(inst.clinicalSessionId) : null,
    billingStatus: billingMeta?.status || (billingItemId ? 'pending_payment' : null),
    payments: rawPays.map((p, idx) => ({
      id: p?._id ? String(p._id) : `p-${idx}`,
      amountSyp: Math.max(0, Math.round(Number(p.amountSyp) || 0)),
      amountUsd: Math.max(0, round6(Number(p.amountUsd) || 0)),
      currency: p.currency === 'usd' ? 'usd' : 'syp',
      usdSypRateUsed: Math.max(0, Number(p.usdSypRateUsed) || 0),
      paidAt: String(p.paidAt || '').trim().slice(0, 10),
      note: String(p.note || '').trim(),
    })),
  }
}

function orthodonticCaseToDto(c, billingMap, ctx = null) {
  const isElias = String(c?.providerKey || '') === DENTAL_ELIAS_PROVIDER_KEY
  const sessionRule = isOrthoSessionRule(c)
  return {
    commissionRule: sessionRule ? ORTHO_SESSION_RULE : '',
    /** السجل المالي لكل جلسة (حالات قاعدة الجلسات) — ملخص للعرض فقط */
    sessionsView: sessionRule
      ? buildOrthoCaseSessionsView(c, {
          doctorRatio: orthoDoctorRatio({
            isElias,
            eliasPercent: ctx?.settings?.virtualProviders?.elias ?? 0,
          }),
        })
      : null,
    id: c?._id ? String(c._id) : undefined,
    title: String(c?.title || 'تقويم').trim() || 'تقويم',
    doctorName: String(c?.doctorName || '').trim(),
    providerUserId: isElias
      ? DENTAL_ELIAS_VIRTUAL_ID
      : c?.providerUserId
        ? String(c.providerUserId)
        : null,
    providerKey: String(c?.providerKey || ''),
    totalCostSyp: Math.max(0, Math.round(Number(c?.totalCostSyp) || 0)),
    totalCostUsd: Math.max(0, round6(Number(c?.totalCostUsd) || 0)),
    costUsdSypRate: Math.max(0, Number(c?.costUsdSypRate) || 0),
    notes: String(c?.notes || '').trim(),
    startedAt: String(c?.startedAt || '').trim().slice(0, 10),
    active: c?.active !== false,
    installments: (Array.isArray(c?.installments) ? c.installments : []).map((x) =>
      orthoInstallmentToDto(x, billingMap),
    ),
    supplies: (Array.isArray(c?.supplies) ? c.supplies : []).map((s) => ({
      id: s?._id ? String(s._id) : undefined,
      name: String(s?.name || '').trim() || 'مستلزم',
      quantity: Math.max(0, Number(s?.quantity) || 0) || 1,
      installmentId: s?.installmentId ? String(s.installmentId) : null,
      amountSyp: Math.max(0, Math.round(Number(s?.amountSyp) || 0)),
      amountUsd: Math.max(0, round6(Number(s?.amountUsd) || 0)),
      costUsdSypRate: Math.max(0, Number(s?.costUsdSypRate) || 0),
      businessDate: String(s?.businessDate || '').trim().slice(0, 10),
    })),
  }
}

function chartToDto(chart, billingMap, ctx = null) {
  if (!chart) return emptyDentalChartDto()
  return {
    teeth: (chart.teeth || []).map((t) => {
      let treatmentsRaw = Array.isArray(t.treatments) ? t.treatments : []
      if (!treatmentsRaw.length && t.treatment) treatmentsRaw = [t.treatment]
      const treatments = treatmentsRaw.map((x) => treatmentToDto(x, billingMap, ctx))
      const labWorks = (Array.isArray(t.labWorks) ? t.labWorks : []).map((x) => labWorkToDto(x))
      return {
        fdi: Number(t.fdi),
        status: t.status === 'missing' || t.status === 'implant' ? t.status : 'present',
        statusOrigin: t.statusOrigin === 'clinic' ? 'clinic' : 'preexisting',
        implantColor: t.implantColor === 'teal' || t.implantColor === 'red' ? t.implantColor : null,
        extractionMark: t.extractionMark === true || t.status === 'missing',
        extractionOrigin:
          t.extractionOrigin === 'clinic' || (t.status === 'missing' && t.statusOrigin === 'clinic')
            ? 'clinic'
            : 'preexisting',
        surfaces: (t.surfaces || []).map((s) => surfaceMarkToDto(s)),
        note: String(t.note || '').trim().slice(0, 500),
        treatments,
        labWorks,
        /** توافق واجهات قديمة */
        treatment: treatments[0] || treatmentToDto({}, billingMap),
      }
    }),
    generalTreatments: (Array.isArray(chart.generalTreatments) ? chart.generalTreatments : []).map((x) =>
      treatmentToDto(x, billingMap, ctx),
    ),
    generalLabWorks: (Array.isArray(chart.generalLabWorks) ? chart.generalLabWorks : []).map((x) =>
      labWorkToDto(x),
    ),
    orthodonticCases: (Array.isArray(chart.orthodonticCases) ? chart.orthodonticCases : []).map((x) =>
      orthodonticCaseToDto(x, billingMap, ctx),
    ),
    updatedAt: chart.updatedAt ? new Date(chart.updatedAt).toISOString() : null,
    updatedBy: chart.updatedBy ? String(chart.updatedBy) : null,
  }
}

async function chartToDtoEnriched(chart) {
  const ids = []
  for (const t of chart?.teeth || []) {
    for (const tr of t.treatments || []) {
      if (tr.billingItemId) ids.push(String(tr.billingItemId))
    }
    if (t.treatment?.billingItemId) ids.push(String(t.treatment.billingItemId))
  }
  for (const tr of chart?.generalTreatments || []) {
    if (tr.billingItemId) ids.push(String(tr.billingItemId))
  }
  for (const c of chart?.orthodonticCases || []) {
    for (const inst of c.installments || []) {
      if (inst.billingItemId) ids.push(String(inst.billingItemId))
    }
  }
  const { billingStatusByItemIds } = await import('../services/dentalChartBilling.js')
  const needsShares =
    (chart?.generalTreatments || []).some((tr) => isCashSessionRule(tr)) ||
    (chart?.orthodonticCases || []).some((c) => isOrthoSessionRule(c))
  const [billingMap, ctx] = await Promise.all([
    billingStatusByItemIds(ids),
    needsShares ? loadDoctorShareContext() : Promise.resolve(null),
  ])
  return chartToDto(chart, billingMap, ctx)
}

/**
 * إجراء جديد بلا _id لكن بمفتاح عميل سبق حفظه (طلب مكرر: حفظ تلقائي + يدوي، أو إعادة محاولة بعد انقطاع)
 * يأخذ _id الإجراء المحفوظ نفسه بدل أن يُنشأ إجراء ثانٍ وبند تحصيل ثانٍ.
 * إجراءان حقيقيان (تاجان مقصودان) لهما مفتاحان مختلفان فلا يُدمجان.
 */
export function reuseTreatmentIdsByClientKey(prevTreatments, nextTreatments) {
  const prevByKey = new Map()
  for (const tr of prevTreatments || []) {
    const key = String(tr?.clientKey || '').trim()
    if (key && tr?._id && !prevByKey.has(key)) prevByKey.set(key, tr)
  }
  const usedIds = new Set(
    (nextTreatments || []).filter((tr) => tr?._id).map((tr) => String(tr._id)),
  )
  for (const tr of nextTreatments || []) {
    if (!tr || tr._id) continue
    const key = String(tr.clientKey || '').trim()
    if (!key) continue
    const prev = prevByKey.get(key)
    if (!prev || usedIds.has(String(prev._id))) continue
    tr._id = prev._id
    usedIds.add(String(prev._id))
  }
  return nextTreatments
}

export function mergePreviousBillingLinks(prevTeeth, nextTeeth) {
  const prevById = new Map()
  for (const tooth of prevTeeth || []) {
    for (const tr of tooth.treatments || []) {
      if (tr._id) prevById.set(String(tr._id), tr)
    }
  }
  reuseTreatmentIdsByClientKey(
    (prevTeeth || []).flatMap((t) => t.treatments || []),
    (nextTeeth || []).flatMap((t) => t.treatments || []),
  )
  for (const tooth of nextTeeth || []) {
    for (const tr of tooth.treatments || []) {
      const id = tr._id ? String(tr._id) : ''
      const prev = id ? prevById.get(id) : null
      if (prev?.billingItemId) {
        tr.billingItemId = prev.billingItemId
        tr.clinicalSessionId = prev.clinicalSessionId || tr.clinicalSessionId
        if (Array.isArray(prev.payments) && prev.payments.length > 0) {
          tr.payments = prev.payments
        }
      }
      const effective = treatmentEffectiveTotalSyp(tr.totalCostSyp, tr.totalCostUsd, tr.costUsdSypRate)
      if (effective > 0 && !tr.billingItemId) {
        tr.payments = []
      }
    }
  }
  return nextTeeth
}

export function mergePreviousGeneralBillingLinks(prevList, nextList) {
  const prevById = new Map()
  for (const tr of prevList || []) {
    if (tr._id) prevById.set(String(tr._id), tr)
  }
  reuseTreatmentIdsByClientKey(prevList, nextList)
  for (const tr of nextList || []) {
    const id = tr._id ? String(tr._id) : ''
    const prev = id ? prevById.get(id) : null
    /**
     * الجلسات ومستهلكاتها وقاعدة العمولة يديرها الخادم فقط (لا تُقبل من حفظ المخطط الكامل).
     * إجراء عام جديد → قاعدة الجلسات (المحصّل − المستهلكات) × نسبة الطبيب؛ السجلات السابقة تبقى على قاعدتها.
     */
    if (prev) {
      tr.commissionRule = String(prev.commissionRule || '')
      tr.sessions = Array.isArray(prev.sessions) ? prev.sessions : []
    } else {
      tr.commissionRule = GENERAL_PROCEDURE_COMMISSION_RULE
      tr.sessions = []
    }
    if (prev?.billingItemId) {
      tr.billingItemId = prev.billingItemId
      tr.clinicalSessionId = prev.clinicalSessionId || tr.clinicalSessionId
      if (Array.isArray(prev.payments) && prev.payments.length > 0) {
        tr.payments = prev.payments
      }
    }
    const effective = treatmentEffectiveTotalSyp(tr.totalCostSyp, tr.totalCostUsd, tr.costUsdSypRate)
    if (effective > 0 && !tr.billingItemId) {
      tr.payments = []
    }
  }
  return nextList
}

function normalizeGeneralTreatments(raw, fallbackUsdSypRate = 0) {
  if (!Array.isArray(raw)) return []
  const list = []
  const injectRate = (item) =>
    item && typeof item === 'object' ? { ...item, _fallbackUsdSypRate: fallbackUsdSypRate } : item
  for (const item of raw) {
    const n = normalizeTreatment(injectRate(item))
    if (!treatmentHasContent(n)) continue
    list.push(n)
    if (list.length >= 80) break
  }
  return list
}

export function normalizeChartTeeth(rawTeeth, fallbackUsdSypRate = 0) {
  if (!Array.isArray(rawTeeth)) return []
  const byFdi = new Map()
  for (const row of rawTeeth) {
    const fdi = Math.round(Number(row?.fdi))
    if (!FDI_VALID.has(fdi)) continue
    let status = String(row?.status || 'present').trim()
    if (status !== 'missing' && status !== 'implant') status = 'present'
    const statusOrigin = row?.statusOrigin === 'clinic' ? 'clinic' : 'preexisting'
    let implantColor = null
    if (status === 'implant') {
      implantColor = row?.implantColor === 'red' ? 'red' : 'teal'
    }
    const extractionMark = row?.extractionMark === true || status === 'missing'
    const extractionOrigin =
      row?.extractionOrigin === 'clinic' || (status === 'missing' && statusOrigin === 'clinic')
        ? 'clinic'
        : 'preexisting'
    const surfaces = []
    /** كل العلامات السطحية تبقى، بما فيها على سن مخلوع أو مزروع */
    if (Array.isArray(row?.surfaces)) {
      for (const s of row.surfaces) {
        const view = String(s?.view || '').trim()
        const region = String(s?.region || '').trim().toUpperCase()
        if (!SURFACE_VIEWS.has(view) || !SURFACE_REGIONS.has(region)) continue
        surfaces.push({
          view,
          region,
          label: String(s?.label || 'حشوة كومبوزيت').trim().slice(0, 120) || 'حشوة كومبوزيت',
          origin: s?.origin === 'clinic' ? 'clinic' : 'preexisting',
          markOptionId: String(s?.markOptionId || '').trim().slice(0, 40),
          color: (() => {
            const c = String(s?.color || '').trim()
            return c ? normalizeHexColor(c, '') : ''
          })(),
          shape: SURFACE_SHAPES.has(String(s?.shape || '').trim()) ? String(s.shape).trim() : '',
        })
      }
    }
    const treatments = normalizeTreatmentsList(row, fallbackUsdSypRate)
    const labWorks = normalizeLabWorks(row?.labWorks, fallbackUsdSypRate)
    byFdi.set(fdi, {
      fdi,
      status,
      statusOrigin: status === 'present' ? 'preexisting' : statusOrigin,
      extractionMark,
      extractionOrigin: extractionMark ? extractionOrigin : 'preexisting',
      ...(status === 'implant' ? { implantColor } : {}),
      surfaces: surfaces.slice(0, 80),
      note: String(row?.note || '').trim().slice(0, 500),
      treatments,
      labWorks,
      treatment: undefined,
    })
  }
  return [...byFdi.values()].sort((a, b) => a.fdi - b.fdi)
}

function planSummary(items) {
  if (!items?.length) return ''
  return items
    .map((i) => i.label || i.note)
    .filter(Boolean)
    .join(' — ')
}

/** علامات مخطط الأسنان القابلة للتخصيص من لوحة المدير */
dentalRouter.get('/chart-mark-options', async (req, res) => {
  try {
    if (!DENTAL_READ.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    await ensureDefaultChartMarks()
    const rows = await DentalChartMarkOption.find({ active: true }).sort({ sortOrder: 1, name: 1 }).lean()
    res.json({ options: rows.map(chartMarkOptionToDto) })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.get('/chart-mark-options/admin', requireRoles('super_admin'), async (_req, res) => {
  try {
    await ensureDefaultChartMarks()
    const rows = await DentalChartMarkOption.find({}).sort({ sortOrder: 1, name: 1 }).lean()
    res.json({ options: rows.map(chartMarkOptionToDto) })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.post('/chart-mark-options', requireRoles('super_admin'), async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 120)
    if (!name) {
      res.status(400).json({ error: 'اسم العلامة مطلوب' })
      return
    }
    const color = normalizeHexColor(req.body?.color)
    const shapeRaw = String(req.body?.shape || 'fill').trim()
    const shape = DENTAL_CHART_MARK_SHAPES.includes(shapeRaw) ? shapeRaw : 'fill'
    const categoryRaw = String(req.body?.category || 'both').trim()
    const category = DENTAL_CHART_MARK_CATEGORIES.includes(categoryRaw) ? categoryRaw : 'both'
    const sortOrder = Number.isFinite(Number(req.body?.sortOrder)) ? Number(req.body.sortOrder) : 999
    const row = await DentalChartMarkOption.create({
      name,
      color,
      shape,
      category,
      active: req.body?.active !== false,
      sortOrder,
    })
    await writeAudit({
      user: req.user,
      action: 'إضافة علامة لمخطط الأسنان',
      entityType: 'DentalChartMarkOption',
      entityId: row._id,
      details: { name, color, shape, category },
    })
    res.status(201).json({ option: chartMarkOptionToDto(row) })
  } catch (e) {
    if (e?.code === 11000) {
      res.status(400).json({ error: 'اسم العلامة موجود مسبقاً' })
      return
    }
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.patch('/chart-mark-options/:id', requireRoles('super_admin'), async (req, res) => {
  try {
    const row = await DentalChartMarkOption.findById(req.params.id)
    if (!row) {
      res.status(404).json({ error: 'العلامة غير موجودة' })
      return
    }
    if (req.body?.name != null) row.name = String(req.body.name).trim().slice(0, 120)
    if (req.body?.color != null) row.color = normalizeHexColor(req.body.color, row.color || '#0d9488')
    if (req.body?.shape != null) {
      const shapeRaw = String(req.body.shape).trim()
      if (DENTAL_CHART_MARK_SHAPES.includes(shapeRaw)) row.shape = shapeRaw
    }
    if (req.body?.category != null) {
      const categoryRaw = String(req.body.category).trim()
      if (DENTAL_CHART_MARK_CATEGORIES.includes(categoryRaw)) row.category = categoryRaw
    }
    if (req.body?.active != null) row.active = req.body.active !== false
    if (req.body?.sortOrder != null) row.sortOrder = Number(req.body.sortOrder) || 0
    if (!String(row.name || '').trim()) {
      res.status(400).json({ error: 'اسم العلامة مطلوب' })
      return
    }
    await row.save()
    await writeAudit({
      user: req.user,
      action: 'تعديل علامة مخطط الأسنان',
      entityType: 'DentalChartMarkOption',
      entityId: row._id,
      details: {
        name: row.name,
        color: row.color,
        shape: row.shape,
        category: row.category,
        active: row.active,
      },
    })
    res.json({ option: chartMarkOptionToDto(row) })
  } catch (e) {
    if (e?.code === 11000) {
      res.status(400).json({ error: 'اسم العلامة موجود مسبقاً' })
      return
    }
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** أطباء فرع الأسنان المرتبطون بحسابات المستخدمين (للمخطط والنظام المالي) */
dentalRouter.get('/providers', async (req, res) => {
  try {
    if (!DENTAL_READ.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const users = await User.find({ role: 'dental_branch', active: true })
      .select('name role active')
      .sort({ name: 1 })
      .lean()
    res.json({
      providers: [
        {
          id: DENTAL_ELIAS_VIRTUAL_ID,
          name: DENTAL_ELIAS_DISPLAY_NAME,
          role: 'clinic_owner',
          virtual: true,
          noShare: true,
        },
        ...users.map((u) => ({
          id: String(u._id),
          name: String(u.name || '').trim(),
          role: u.role,
          virtual: false,
          noShare: false,
        })),
      ],
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** لوحة المدير: جلسات/إجراءات كل عيادة أسنان (لكل طبيب) */
dentalRouter.get('/admin/clinics', requireRoles('super_admin'), async (req, res) => {
  try {
    const today = todayBusinessDate()
    let from = String(req.query.from || '').trim().slice(0, 10)
    let to = String(req.query.to || '').trim().slice(0, 10)
    if (!isValidYmd(from)) from = `${today.slice(0, 7)}-01`
    if (!isValidYmd(to)) to = today
    if (from > to) {
      const tmp = from
      from = to
      to = tmp
    }
    const clinicKey = String(req.query.clinicKey || req.query.provider || '').trim()
    const data = await listDentalClinicSessions({ from, to, clinicKey })
    res.json(data)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** لوحة المدير: مرضى الأسنان — الحساب الكامل والإجراءات والأطباء */
dentalRouter.get('/admin/patients', requireRoles('super_admin', 'dental_assistant'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim()
    const data = await listDentalPatientsAccounts({ q })
    res.json(data)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** مدير النظام: حذف إجراء أسنان مع تحصيله ومستنداته وعلامته على المخطط */
dentalRouter.delete(
  '/admin/patients/:patientId/treatments/:treatmentId',
  requireRoles('super_admin'),
  async (req, res) => {
    try {
      const patientId = String(req.params.patientId || '').trim()
      const treatmentId = String(req.params.treatmentId || '').trim()
      if (!mongoose.isValidObjectId(patientId) || !treatmentId) {
        res.status(400).json({ error: 'معرّف غير صالح' })
        return
      }
      const result = await deleteDentalTreatmentFully({ patientId, treatmentId })
      try {
        await writeAudit({
          user: req.user,
          action: 'حذف إجراء أسنان وسجلاته المالية',
          entityType: 'Patient',
          entityId: patientId,
          details: {
            treatmentId,
            ...result.snapshot,
            finance: result.finance,
            chartMarks: result.chartMarks,
          },
        })
      } catch (auditErr) {
        console.error('writeAudit (delete dental treatment):', auditErr)
      }
      res.json(result)
    } catch (e) {
      const status = Number(e?.status) || 500
      if (status >= 500) console.error(e)
      res.status(status).json({ error: String(e?.message || e) || 'تعذر حذف الإجراء' })
    }
  },
)

/** قائمة المخابر النشطة — لاختيار المخبر عند تسجيل إجراء على السن */
dentalRouter.get('/labs', requireRoles(...DENTAL_LAB_ROLES), async (_req, res) => {
  try {
    const labs = await listActiveDentalLabs()
    res.json({ labs })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** حسابات المخابر: الإجمالي / المسدّد / المتبقي + تفاصيل الأعمال والدفعات */
dentalRouter.get('/labs/accounts', requireRoles(...DENTAL_LAB_ROLES), async (_req, res) => {
  try {
    const data = await listDentalLabAccounts({ includeInactive: true })
    res.json(data)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.post('/labs', requireRoles(...DENTAL_LAB_ROLES), async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 200)
    if (!name) {
      res.status(400).json({ error: 'اسم المخبر مطلوب' })
      return
    }
    const notes = String(req.body?.notes || '').trim().slice(0, 1000)
    const sortOrder = Math.max(0, Math.trunc(Number(req.body?.sortOrder) || 0))
    const existing = await DentalLab.findOne({
      name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
    })
    if (existing) {
      res.status(409).json({ error: 'مخبر بهذا الاسم موجود مسبقاً' })
      return
    }
    const doc = await DentalLab.create({ name, notes, sortOrder, active: true, payments: [] })
    await writeAudit({
      user: req.user,
      action: 'dental_lab_create',
      entityType: 'DentalLab',
      entityId: String(doc._id),
      details: { name },
    })
    res.status(201).json({ lab: dentalLabToAdminDto(doc) })
  } catch (e) {
    if (e?.code === 11000) {
      res.status(409).json({ error: 'مخبر بهذا الاسم موجود مسبقاً' })
      return
    }
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.patch('/labs/:id', requireRoles(...DENTAL_LAB_ROLES), async (req, res) => {
  try {
    const id = String(req.params.id || '').trim()
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const doc = await DentalLab.findById(id)
    if (!doc) {
      res.status(404).json({ error: 'المخبر غير موجود' })
      return
    }
    if (req.body?.name != null) {
      const name = String(req.body.name || '').trim().slice(0, 200)
      if (!name) {
        res.status(400).json({ error: 'اسم المخبر مطلوب' })
        return
      }
      const clash = await DentalLab.findOne({
        _id: { $ne: doc._id },
        name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      })
      if (clash) {
        res.status(409).json({ error: 'مخبر بهذا الاسم موجود مسبقاً' })
        return
      }
      doc.name = name
    }
    if (req.body?.notes != null) doc.notes = String(req.body.notes || '').trim().slice(0, 1000)
    if (req.body?.active != null) doc.active = Boolean(req.body.active)
    if (req.body?.sortOrder != null) doc.sortOrder = Math.max(0, Math.trunc(Number(req.body.sortOrder) || 0))
    await doc.save()
    await writeAudit({
      user: req.user,
      action: 'dental_lab_update',
      entityType: 'DentalLab',
      entityId: id,
      details: { name: doc.name, active: doc.active },
    })
    res.json({ lab: dentalLabToAdminDto(doc) })
  } catch (e) {
    if (e?.code === 11000) {
      res.status(409).json({ error: 'مخبر بهذا الاسم موجود مسبقاً' })
      return
    }
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** تسجيل دفعة مسدّدة للمخبر */
dentalRouter.post('/labs/:id/payments', requireRoles(...DENTAL_LAB_ROLES), async (req, res) => {
  try {
    const id = String(req.params.id || '').trim()
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const doc = await DentalLab.findById(id)
    if (!doc) {
      res.status(404).json({ error: 'المخبر غير موجود' })
      return
    }
    const amountSyp = Math.max(0, Math.round(Number(req.body?.amountSyp) || 0))
    const amountUsd = Math.max(0, round6(Number(req.body?.amountUsd) || 0))
    let usdSypRate = Math.max(0, Number(req.body?.usdSypRate) || 0)
    if (amountUsd > 0 && !(usdSypRate > 0)) {
      usdSypRate = Math.max(0, Number(req.businessDay?.usdSypRate) || 0)
    }
    if (!(amountUsd > 0)) usdSypRate = 0
    if (!(amountSyp > 0) && !(amountUsd > 0)) {
      res.status(400).json({ error: 'أدخل مبلغاً بالليرة أو الدولار' })
      return
    }
    if (amountUsd > 0 && !(usdSypRate > 0)) {
      res.status(400).json({ error: 'سعر صرف الدولار غير متوفر — أدخل المبلغ بالليرة أو فعّل يوم العمل' })
      return
    }
    const businessDate = isValidYmd(String(req.body?.businessDate || '').trim())
      ? String(req.body.businessDate).trim()
      : todayBusinessDate()
    const note = String(req.body?.note || '').trim().slice(0, 500)
    doc.payments.push({
      amountSyp,
      amountUsd,
      usdSypRate,
      businessDate,
      note,
      createdBy: req.user?._id || null,
      createdByName: String(req.user?.name || '').trim().slice(0, 160),
    })
    await doc.save()
    const pay = doc.payments[doc.payments.length - 1]
    await writeAudit({
      user: req.user,
      action: 'dental_lab_payment',
      entityType: 'DentalLab',
      entityId: id,
      details: {
        paymentId: String(pay._id),
        amountSyp,
        amountUsd,
        effectiveSyp: labPaymentEffectiveSyp(pay),
      },
    })
    res.status(201).json({
      payment: {
        id: String(pay._id),
        amountSyp,
        amountUsd,
        usdSypRate,
        effectiveSyp: labPaymentEffectiveSyp(pay),
        businessDate,
        note,
        createdByName: String(pay.createdByName || ''),
        createdAt: pay.createdAt || null,
      },
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.delete(
  '/labs/:id/payments/:paymentId',
  requireRoles(...DENTAL_LAB_ROLES),
  async (req, res) => {
    try {
      const id = String(req.params.id || '').trim()
      const paymentId = String(req.params.paymentId || '').trim()
      if (!mongoose.Types.ObjectId.isValid(id) || !mongoose.Types.ObjectId.isValid(paymentId)) {
        res.status(400).json({ error: 'معرّف غير صالح' })
        return
      }
      const doc = await DentalLab.findById(id)
      if (!doc) {
        res.status(404).json({ error: 'المخبر غير موجود' })
        return
      }
      const before = doc.payments.length
      doc.payments = doc.payments.filter((p) => String(p._id) !== paymentId)
      if (doc.payments.length === before) {
        res.status(404).json({ error: 'الدفعة غير موجودة' })
        return
      }
      await doc.save()
      await writeAudit({
        user: req.user,
        action: 'dental_lab_payment_delete',
        entityType: 'DentalLab',
        entityId: id,
        details: { paymentId },
      })
      res.json({ ok: true })
    } catch (e) {
      console.error(e)
      res.status(500).json({ error: 'خطأ في الخادم' })
    }
  },
)

/** لوحة الأسنان: اقتراح للمدير + طابور الخطط المعتمدة لأطباء الفروع */
dentalRouter.get('/dashboard', async (req, res) => {
  try {
    if (!['super_admin', 'dental_branch', 'dental_assistant'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }

    const isAdmin = req.user.role === 'super_admin'
    let strategic = null

    if (isAdmin) {
      const [draftPlan] = await DentalMasterPlan.find({ status: 'draft' })
        .populate('patientId')
        .sort({ updatedAt: -1 })
        .limit(1)
        .lean()

      if (draftPlan?.patientId) {
        strategic = {
          patient: patientToDto(draftPlan.patientId),
          reason: 'draft_plan',
          hint: 'خطة مسودة — يمكن الاعتماد أو التعديل من ملف المريض',
        }
      } else {
        const withPlanIds = await DentalMasterPlan.distinct('patientId')
        const noPlan = await Patient.findOne({
          departments: 'dental',
          _id: { $nin: withPlanIds },
        })
          .sort({ updatedAt: -1 })
          .lean()

        if (noPlan) {
          strategic = {
            patient: patientToDto(noPlan),
            reason: 'no_plan',
            hint: 'لا توجد خطة مسجّلة — ابدأ المخطط الاستراتيجي من ملف المريض',
          }
        } else {
          const anyDental = await Patient.findOne({ departments: 'dental' })
            .sort({ lastVisit: -1 })
            .lean()
          if (anyDental) {
            strategic = {
              patient: patientToDto(anyDental),
              reason: 'first_dental',
              hint: 'مريض أسنان — افتح الملف لمراجعة الخطة أو الاعتماد',
            }
          }
        }
      }
    }

    const approvedPlans = await DentalMasterPlan.find({ status: 'approved' })
      .populate('patientId')
      .sort({ approvedAt: -1 })
      .limit(30)
      .lean()

    const approvedQueue = approvedPlans
      .filter((doc) => doc.patientId && doc.patientId.departments?.includes('dental'))
      .map((doc) => ({
        patient: patientToDto(doc.patientId, {
          hidePhone: req.user.role === 'dental_branch' || req.user.role === 'dental_assistant',
        }),
        planId: String(doc._id),
        approvedAt: doc.approvedAt,
        summary: planSummary(doc.items),
      }))

    res.json({
      businessDate: todayBusinessDate(),
      strategic,
      approvedQueue,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.get('/chart/:patientId', async (req, res) => {
  try {
    if (!DENTAL_READ.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const patient = await Patient.findById(req.params.patientId).select('dentalChart').lean()
    if (!patient) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    res.json({ chart: await chartToDtoEnriched(patient.dentalChart) })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

async function respondOrthoDelete(req, res, run) {
  try {
    const result = await run()
    const patient = await Patient.findById(req.params.patientId).select('dentalChart').lean()
    await writeAudit({
      user: req.user,
      action: result.mode === 'ortho_case' ? 'حذف حالة تقويم مع السجل المالي' : 'حذف دفعة تقويم مع السجل المالي',
      entityType: 'OrthodonticCase',
      entityId: result.snapshot?.caseId || req.params.caseId,
      details: {
        patientId: result.patientId,
        mode: result.mode,
        snapshot: result.snapshot,
        paymentsDeleted: result.finance?.finance?.paymentsDeleted || 0,
        itemsDeleted: result.finance?.finance?.itemsDeleted || 0,
      },
    })
    res.json({
      ok: true,
      mode: result.mode,
      chart: patient ? await chartToDtoEnriched(patient.dentalChart) : null,
    })
  } catch (e) {
    const status = Number(e?.status) || 500
    if (status >= 500) console.error(e)
    res.status(status).json({ error: status < 500 && e?.message ? e.message : 'خطأ في الخادم' })
  }
}

/** حذف دفعة/قسط تقويم بالكامل — مدير النظام فقط */
dentalRouter.delete(
  '/chart/:patientId/orthodontics/:caseId/installments/:installmentId',
  requireRoles('super_admin'),
  async (req, res) => {
    await respondOrthoDelete(req, res, () =>
      deleteOrthodonticInstallmentFully({
        patientId: req.params.patientId,
        caseId: req.params.caseId,
        installmentId: req.params.installmentId,
        actorUserId: req.user?._id,
      }),
    )
  },
)

/** حذف حالة تقويم وكل أقساطها وسجلها المالي — مدير النظام فقط */
dentalRouter.delete(
  '/chart/:patientId/orthodontics/:caseId',
  requireRoles('super_admin'),
  async (req, res) => {
    await respondOrthoDelete(req, res, () =>
      deleteOrthodonticCaseFully({
        patientId: req.params.patientId,
        caseId: req.params.caseId,
        actorUserId: req.user?._id,
      }),
    )
  },
)

dentalRouter.put('/chart/:patientId', requireActiveDay, async (req, res) => {
  if (!DENTAL_CHART_WRITE.includes(req.user.role)) {
    res.status(403).json({ error: 'لا صلاحية لتعديل مخطط الأسنان' })
    return
  }
  /** حفظان لنفس المريض لا يتداخلان: الثاني يرى ما حفظه الأول (لا تكرار إجراءات أو بنود تحصيل) */
  await withKeyedLock(`patient-chart:${req.params.patientId}`, () => saveDentalChart(req, res))
})

async function saveDentalChart(req, res) {
  try {
    const patient = await Patient.findById(req.params.patientId)
    if (!patient) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const fallbackRate = Math.max(0, Number(req.businessDay?.usdSypRate) || 0)
    const prevTeeth = patient.dentalChart?.teeth ? JSON.parse(JSON.stringify(patient.dentalChart.teeth)) : []
    const prevGeneral = patient.dentalChart?.generalTreatments
      ? JSON.parse(JSON.stringify(patient.dentalChart.generalTreatments))
      : []
    const prevGeneralLabs = patient.dentalChart?.generalLabWorks
      ? JSON.parse(JSON.stringify(patient.dentalChart.generalLabWorks))
      : []
    const prevOrtho = patient.dentalChart?.orthodonticCases
      ? JSON.parse(JSON.stringify(patient.dentalChart.orthodonticCases))
      : []

    const bodyHasTeeth = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'teeth')
    const bodyHasGeneral = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'generalTreatments')
    const bodyHasGeneralLabs = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'generalLabWorks')
    const bodyHasOrtho = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'orthodonticCases')

    let teeth = bodyHasTeeth ? normalizeChartTeeth(req.body?.teeth, fallbackRate) : prevTeeth
    if (bodyHasTeeth) teeth = mergePreviousBillingLinks(prevTeeth, teeth)

    let generalTreatments = bodyHasGeneral
      ? normalizeGeneralTreatments(req.body?.generalTreatments, fallbackRate)
      : prevGeneral
    if (bodyHasGeneral) {
      generalTreatments = mergePreviousGeneralBillingLinks(prevGeneral, generalTreatments)
    }

    const generalLabWorks = bodyHasGeneralLabs
      ? normalizeLabWorks(req.body?.generalLabWorks, fallbackRate)
      : prevGeneralLabs

    let orthodonticCases = bodyHasOrtho
      ? normalizeOrthodonticCases(req.body?.orthodonticCases, fallbackRate)
      : prevOrtho
    if (bodyHasOrtho) {
      orthodonticCases = mergePreviousOrthoBillingLinks(prevOrtho, orthodonticCases)
    }

    patient.dentalChart = {
      teeth,
      generalTreatments,
      generalLabWorks,
      orthodonticCases,
      updatedAt: new Date(),
      updatedBy: req.user._id,
    }
    if (!patient.departments.includes('dental')) {
      patient.departments = [...new Set([...patient.departments, 'dental'])]
    }
    await patient.save()

    const { syncDentalChartBilling } = await import('../services/dentalChartBilling.js')
    await syncDentalChartBilling(patient, {
      actorUserId: req.user._id,
      businessDateFallback: req.businessDate || todayBusinessDate(),
    })
    await patient.save()

    await writeAudit({
      user: req.user,
      action: 'تحديث مخطط الأسنان',
      entityType: 'Patient',
      entityId: patient._id,
      details: {
        toothCount: teeth.length,
        generalTreatmentCount: generalTreatments.length,
        generalLabWorkCount: generalLabWorks.length,
        orthodonticCaseCount: orthodonticCases.length,
        ...(bodyHasOrtho ? diffOrthoSupplies(prevOrtho, patient.dentalChart.orthodonticCases) : {}),
      },
    })
    res.json({ chart: await chartToDtoEnriched(patient.dentalChart) })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: e?.message ? String(e.message).slice(0, 200) : 'خطأ في الخادم' })
  }
}

/* ───────── جلسات الإجراءات العامة ومستهلكاتها ───────── */

async function loadGeneralTreatmentForWrite(req, res) {
  if (!DENTAL_CHART_WRITE.includes(req.user.role)) {
    res.status(403).json({ error: 'لا صلاحية لتعديل مخطط الأسنان' })
    return null
  }
  const patient = await Patient.findById(req.params.patientId)
  if (!patient) {
    res.status(404).json({ error: 'المريض غير موجود' })
    return null
  }
  const tid = String(req.params.treatmentId || '')
  const tr = (patient.dentalChart?.generalTreatments || []).find((x) => String(x._id) === tid)
  if (!tr) {
    res.status(404).json({ error: 'الإجراء العام غير موجود' })
    return null
  }
  if (!isCashSessionRule(tr)) {
    res.status(400).json({
      error: 'هذا الإجراء مسجّل قبل اعتماد قاعدة الجلسات — لا يُعاد احتسابه ولا تُضاف له جلسات',
    })
    return null
  }
  return { patient, tr }
}

function sessionAuditSnapshot(tr, sessionId, sharePercent = 0) {
  const view = buildGeneralTreatmentSessionsView(tr, { sharePercent })
  const s = view.sessions.find((x) => x.id === String(sessionId))
  return s
    ? {
        sessionId: s.id,
        sessionDate: s.sessionDate,
        closed: s.closed,
        collectedSyp: s.collectedSyp,
        consumablesSyp: s.consumablesSyp,
        netSyp: s.netSyp,
        commissionSyp: s.commissionSyp,
      }
    : null
}

async function respondGeneralSessionWrite(req, res, run) {
  await withKeyedLock(`patient-chart:${req.params.patientId}`, () => runGeneralSessionWrite(req, res, run))
}

async function runGeneralSessionWrite(req, res, run) {
  try {
    const loaded = await loadGeneralTreatmentForWrite(req, res)
    if (!loaded) return
    const { patient, tr } = loaded
    /** نسبة طبيب الإجراء من إعدادات الحصص (لا ثلث) — تُستخدم في العرض ولقطات التدقيق */
    const ctx = await loadDoctorShareContext()
    const sharePercent = generalTreatmentSharePercent(tr, ctx)
    const result = run({ patient, tr, sharePercent })
    patient.markModified('dentalChart')
    await patient.save()
    await writeAudit({
      user: req.user,
      action: result.auditAction,
      entityType: 'DentalGeneralTreatment',
      entityId: String(tr._id),
      details: { patientId: String(patient._id), ...result.auditDetails },
    })
    res.json({
      ok: true,
      treatmentId: String(tr._id),
      sessionsView: buildGeneralTreatmentSessionsView(tr, { sharePercent }),
      chart: await chartToDtoEnriched(patient.dentalChart),
    })
  } catch (e) {
    const status = Number(e?.status) || 500
    if (status >= 500) console.error(e)
    res.status(status).json({ error: status < 500 && e?.message ? e.message : 'خطأ في الخادم' })
  }
}

/** سجل الإجراءات العامة للمريض وتقريره النهائي (جلسات، تحصيل، مستهلكات، عمولات) */
dentalRouter.get('/chart/:patientId/general-report', async (req, res) => {
  try {
    if (!DENTAL_READ.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const patient = await Patient.findById(req.params.patientId).select('dentalChart name fileNumber').lean()
    if (!patient) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const ctx = await loadDoctorShareContext()
    res.json({
      patientId: String(patient._id),
      patientName: patient.name || '',
      fileNumber: patient.fileNumber || '',
      ...buildGeneralProceduresReport(patient.dentalChart, {
        sharePercentFor: (tr) => generalTreatmentSharePercent(tr, ctx),
      }),
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** فتح جلسة جديدة لإجراء عام (تُغلق الجلسة المفتوحة السابقة تلقائياً) */
dentalRouter.post(
  '/chart/:patientId/general/:treatmentId/sessions',
  requireActiveDay,
  async (req, res) => {
    await respondGeneralSessionWrite(req, res, ({ tr }) => {
      const sessionDate = normalizeYmd(req.body?.sessionDate, req.businessDate || todayBusinessDate())
      const s = openSession(tr, { sessionDate, actor: req.user, note: req.body?.note })
      return {
        auditAction: 'فتح جلسة إجراء عام',
        auditDetails: { sessionId: String(s._id), sessionDate },
      }
    })
  },
)

/** إغلاق جلسة — بعدها لا تُعدّل مستهلكاتها إلا بتصحيح من مدير النظام */
dentalRouter.post(
  '/chart/:patientId/general/:treatmentId/sessions/:sessionId/close',
  requireActiveDay,
  async (req, res) => {
    await respondGeneralSessionWrite(req, res, ({ tr, sharePercent }) => {
      closeSession(tr, req.params.sessionId, { actor: req.user })
      return {
        auditAction: 'إغلاق جلسة إجراء عام',
        auditDetails: { session: sessionAuditSnapshot(tr, req.params.sessionId, sharePercent) },
      }
    })
  },
)

/** إضافة مستهلك إلى جلسة محددة (أو تصحيح جلسة مغلقة — مدير النظام مع سبب) */
dentalRouter.post(
  '/chart/:patientId/general/:treatmentId/sessions/:sessionId/consumables',
  requireActiveDay,
  async (req, res) => {
    await respondGeneralSessionWrite(req, res, ({ tr, sharePercent }) => {
      const before = sessionAuditSnapshot(tr, req.params.sessionId, sharePercent)
      const row = addConsumable(tr, req.params.sessionId, req.body || {}, {
        actor: req.user,
        businessDate: req.businessDate || todayBusinessDate(),
        canCorrectClosed: req.user.role === 'super_admin',
        reason: req.body?.reason,
        sharePercent,
        fallbackRate: Math.max(0, Number(req.businessDay?.usdSypRate) || 0),
      })
      const after = sessionAuditSnapshot(tr, req.params.sessionId, sharePercent)
      return {
        auditAction: row.addedAfterClose
          ? 'تصحيح مستهلكات جلسة مغلقة — إضافة'
          : 'إضافة مستهلك لجلسة إجراء عام',
        auditDetails: {
          consumable: {
            id: String(row._id),
            name: row.name,
            amountSyp: row.amountSyp,
            amountUsd: row.amountUsd,
            costUsdSypRate: row.costUsdSypRate,
            effectiveDate: row.effectiveDate,
          },
          reason: row.correctionReason || '',
          before,
          after,
        },
      }
    })
  },
)

/** إزالة مستهلك (حذف منطقي يبقى في السجل) */
dentalRouter.post(
  '/chart/:patientId/general/:treatmentId/sessions/:sessionId/consumables/:consumableId/remove',
  requireActiveDay,
  async (req, res) => {
    await respondGeneralSessionWrite(req, res, ({ tr, sharePercent }) => {
      const before = sessionAuditSnapshot(tr, req.params.sessionId, sharePercent)
      const row = removeConsumable(tr, req.params.sessionId, req.params.consumableId, {
        actor: req.user,
        businessDate: req.businessDate || todayBusinessDate(),
        canCorrectClosed: req.user.role === 'super_admin',
        reason: req.body?.reason,
        sharePercent,
      })
      const after = sessionAuditSnapshot(tr, req.params.sessionId, sharePercent)
      return {
        auditAction: row.removedAfterClose
          ? 'تصحيح مستهلكات جلسة مغلقة — حذف'
          : 'حذف مستهلك من جلسة إجراء عام',
        auditDetails: {
          consumable: { id: String(row._id), name: row.name, amountSyp: row.amountSyp, amountUsd: row.amountUsd },
          reason: row.removedReason || '',
          before,
          after,
        },
      }
    })
  },
)

dentalRouter.get('/plans/:patientId', async (req, res) => {
  try {
    if (!DENTAL_READ.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const plan = await DentalMasterPlan.findOne({ patientId: req.params.patientId })
    if (!plan) {
      res.json({ plan: null })
      return
    }
    res.json({
      plan: {
        id: String(plan._id),
        patientId: String(plan.patientId),
        status: plan.status,
        notes: String(plan.notes || ''),
        items: plan.items,
        approvedAt: plan.approvedAt,
      },
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.put('/plans/:patientId', requireActiveDay, async (req, res) => {
  try {
    if (!['super_admin', 'dental_branch', 'dental_assistant'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const patient = await Patient.findById(req.params.patientId)
    if (!patient) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const body = req.body ?? {}
    const notes =
      body.notes != null ? String(body.notes).trim().slice(0, 20000) : undefined
    const items = Array.isArray(body.items)
      ? body.items
          .map((it) => ({
            label: String(it?.label || '').trim().slice(0, 500),
            note: String(it?.note || '').trim().slice(0, 2000),
            tooth: Number.isFinite(Number(it?.tooth)) ? Math.round(Number(it.tooth)) : undefined,
          }))
          .filter((it) => it.label || it.note || it.tooth)
          .slice(0, 80)
      : undefined
    let plan = await DentalMasterPlan.findOne({ patientId: patient._id })
    if (!plan) {
      plan = await DentalMasterPlan.create({
        patientId: patient._id,
        status: 'draft',
        notes: notes ?? '',
        items: items ?? [],
        createdBy: req.user._id,
      })
    } else {
      if (plan.status === 'approved' && req.user.role !== 'super_admin') {
        res.status(400).json({ error: 'الخطة معتمدة — تعديل المدير فقط' })
        return
      }
      if (notes !== undefined) plan.notes = notes
      if (items !== undefined) plan.items = items
      await plan.save()
    }
    if (!patient.departments.includes('dental')) {
      patient.departments = [...new Set([...patient.departments, 'dental'])]
      await patient.save()
    }
    await writeAudit({
      user: req.user,
      action: 'تحديث خطة علاج أسنان',
      entityType: 'DentalMasterPlan',
      entityId: plan._id,
    })
    res.json({
      plan: {
        id: String(plan._id),
        status: plan.status,
        notes: String(plan.notes || ''),
        items: plan.items,
        approvedAt: plan.approvedAt,
      },
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.post(
  '/plans/:patientId/approve',
  requireActiveDay,
  requireRoles('super_admin'),
  async (req, res) => {
    try {
      let plan = await DentalMasterPlan.findOne({ patientId: req.params.patientId })
      if (!plan) {
        plan = await DentalMasterPlan.create({
          patientId: req.params.patientId,
          status: 'draft',
          notes: String(req.body?.notes || '').trim().slice(0, 20000),
          items: req.body?.items ?? [],
          createdBy: req.user._id,
        })
      }
      plan.status = 'approved'
      plan.approvedBy = req.user._id
      plan.approvedAt = new Date()
      if (req.body?.notes != null) plan.notes = String(req.body.notes).trim().slice(0, 20000)
      if (req.body?.items) plan.items = req.body.items
      await plan.save()
      await writeAudit({
        user: req.user,
        action: 'اعتماد الخطة العلاجية الرئيسية',
        entityType: 'DentalMasterPlan',
        entityId: plan._id,
      })
      res.json({
        plan: {
          id: String(plan._id),
          status: plan.status,
          notes: String(plan.notes || ''),
          items: plan.items,
          approvedAt: plan.approvedAt,
        },
      })
    } catch (e) {
      console.error(e)
      res.status(500).json({ error: 'خطأ في الخادم' })
    }
  },
)

function creditTopUpDto(bi) {
  return {
    id: String(bi._id),
    clinicalSessionId: bi.clinicalSessionId ? String(bi.clinicalSessionId) : null,
    procedureLabel: String(bi.procedureLabel || 'رصيد إضافي'),
    amountDueSyp: Math.round(Number(bi.amountDueSyp) || 0),
    amountDueUsd: round6(Number(bi.amountDueUsd) || 0),
    currency: String(bi.currency || 'SYP'),
    status: bi.status,
    businessDate: String(bi.businessDate || ''),
    createdAt: bi.createdAt || null,
  }
}

dentalRouter.get('/credit-topup/:patientId', async (req, res) => {
  try {
    if (!DENTAL_READ.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const patient = await Patient.findById(req.params.patientId)
    if (!patient) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const items = await BillingItem.find({
      patientId: patient._id,
      department: 'dental',
      isCreditTopUp: true,
      status: { $in: ['pending_payment', 'paid'] },
    })
      .sort({ createdAt: -1 })
      .limit(40)
      .lean()
    res.json({
      prepaidCreditSyp: Math.round(Number(patient.prepaidCreditDentalSyp) || 0),
      prepaidCreditDentalSyp: Math.round(Number(patient.prepaidCreditDentalSyp) || 0),
      items: items.map(creditTopUpDto),
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

dentalRouter.post('/credit-topup/:patientId', requireActiveDay, async (req, res) => {
  try {
    if (!DENTAL_CHART_WRITE.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية لإضافة رصيد إضافي' })
      return
    }
    const patient = await Patient.findById(req.params.patientId)
    if (!patient) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const amountSyp = Math.max(0, Math.round(Number(req.body?.amountSyp) || 0))
    const amountUsd = Math.max(0, round6(Number(req.body?.amountUsd) || 0))
    if (!(amountSyp > 0) && !(amountUsd > 0)) {
      res.status(400).json({ error: 'أدخل مبلغ الرصيد بالليرة أو بالدولار' })
      return
    }
    const rate = Math.max(0, Number(req.businessDay?.usdSypRate) || 0)
    if (amountUsd > 0 && !(rate > 0)) {
      res.status(400).json({ error: 'سعر صرف الدولار غير متوفر — أدخل المبلغ بالليرة أو فعّل يوم العمل' })
      return
    }
    const fromUsd = amountUsd > 0 && rate > 0 ? Math.round(amountUsd * rate) : 0
    const currency = amountUsd > 0 && !(amountSyp > 0) ? 'USD' : 'SYP'
    const amountDueSyp = amountSyp + fromUsd
    const amountDueUsd = amountUsd > 0 ? amountUsd : 0
    const businessDate = isValidYmd(String(req.body?.businessDate || '').trim())
      ? String(req.body.businessDate).trim()
      : todayBusinessDate()
    const parts = []
    if (amountSyp > 0) parts.push(`${amountSyp.toLocaleString('en-US')} ل.س`)
    if (amountUsd > 0) parts.push(`${amountUsd} USD`)
    const procedureLabel = `رصيد إضافي — ${parts.join(' + ')}`.slice(0, 200)

    let cs = null
    let bi = null
    try {
      cs = await ClinicalSession.create({
        patientId: patient._id,
        providerUserId: req.user._id,
        department: 'dental',
        procedureDescription: procedureLabel,
        sessionFeeSyp: amountDueSyp,
        ...(currency === 'USD'
          ? { sessionFeeUsd: amountDueUsd, feeCurrency: 'USD' }
          : { feeCurrency: 'SYP' }),
        businessDate,
        notes: '',
        materials: [],
        materialCostSypTotal: 0,
        materialChargeSypTotal: 0,
        isCreditTopUp: true,
      })
      bi = await BillingItem.create({
        clinicalSessionId: cs._id,
        patientId: patient._id,
        providerUserId: req.user._id,
        department: 'dental',
        procedureLabel,
        listAmountDueSyp: amountDueSyp,
        discountPercent: 0,
        effectiveAmountDueSyp: amountDueSyp,
        amountDueSyp,
        listAmountDueUsd: amountDueUsd,
        effectiveAmountDueUsd: amountDueUsd,
        amountDueUsd,
        currency,
        businessDate,
        status: 'pending_payment',
        isCreditTopUp: true,
      })
      cs.billingItemId = bi._id
      await cs.save()
    } catch (inner) {
      if (bi?._id) await BillingItem.deleteOne({ _id: bi._id })
      if (cs?._id) await ClinicalSession.deleteOne({ _id: cs._id })
      throw inner
    }

    if (!patient.departments.includes('dental')) {
      patient.departments = [...new Set([...patient.departments, 'dental'])]
      await patient.save()
    }

    await writeAudit({
      user: req.user,
      action: 'أسنان: إنشاء بند رصيد إضافي للتحصيل',
      entityType: 'BillingItem',
      entityId: bi._id,
      details: { patientId: String(patient._id), amountDueSyp, amountDueUsd, currency },
    })

    res.status(201).json({
      prepaidCreditSyp: Math.round(Number(patient.prepaidCreditDentalSyp) || 0),
      prepaidCreditDentalSyp: Math.round(Number(patient.prepaidCreditDentalSyp) || 0),
      item: creditTopUpDto(bi),
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'تعذر إنشاء بند الرصيد الإضافي' })
  }
})

dentalRouter.delete('/credit-topup/:id', requireActiveDay, async (req, res) => {
  try {
    if (!DENTAL_CHART_WRITE.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية لحذف الرصيد الإضافي' })
      return
    }
    const id = String(req.params.id || '').trim()
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const bi = await BillingItem.findById(id)
    if (!bi || bi.isCreditTopUp !== true) {
      res.status(404).json({ error: 'بند الرصيد غير موجود' })
      return
    }
    if (bi.status === 'paid') {
      res.status(400).json({ error: 'لا يمكن حذف رصيد محصّل' })
      return
    }
    bi.status = 'cancelled'
    await bi.save()
    if (bi.clinicalSessionId) {
      await ClinicalSession.deleteOne({ _id: bi.clinicalSessionId })
    }
    await writeAudit({
      user: req.user,
      action: 'أسنان: إلغاء بند رصيد إضافي',
      entityType: 'BillingItem',
      entityId: bi._id,
    })
    res.json({ ok: true })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'تعذر إلغاء بند الرصيد' })
  }
})
