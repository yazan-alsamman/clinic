import { Router } from 'express'
import mongoose from 'mongoose'
import bcrypt from 'bcryptjs'
import { Patient } from '../models/Patient.js'
import { BillingItem } from '../models/BillingItem.js'
import { BillingPayment } from '../models/BillingPayment.js'
import { LaserSession } from '../models/LaserSession.js'
import { ClinicalSession } from '../models/ClinicalSession.js'
import { LaserPackageTemplate } from '../models/LaserPackageTemplate.js'
import { ScheduleSlot } from '../models/ScheduleSlot.js'
import { authMiddleware, requireActiveDay } from '../middleware/auth.js'
import { loadBusinessDay } from '../middleware/loadBusinessDay.js'
import { patientToDto } from '../utils/dto.js'
import { writeAudit } from '../utils/audit.js'
import { todayBusinessDate } from '../utils/date.js'
import { completeBillingItemPayment } from '../services/billingPaymentCompletion.js'
import { getClinicalBundleForPatientId } from '../services/patientClinicalBundle.js'
import { getLaserBookingContextForPatient, demoteAddonOnlyLinkedPackageSession } from '../services/laserPackageBooking.js'
import { buildPackageAreaBreakdown } from '../services/laserPackageAreaBreakdown.js'
import { applyAreaSessionCounts, derivePackageAreaDefinitions, packageHasAreaDeductions } from '../services/packageAreaLedger.js'
import {
  AreaDeductionError,
  applyLaserAreaDeductions,
  buildPatientLaserPackageLedger,
  buildVisitDeductionPreview,
  reverseLaserAreaDeduction,
} from '../services/laserAreaDeductions.js'
import { LaserProcedureOption } from '../models/LaserProcedureOption.js'
import { provisionPortalCredentials, randomPasswordPlain } from '../utils/patientPortalCredentials.js'
import { buildAdminOpenFinancialLines, buildLedgerEntriesFromBilling } from '../services/openFinancialBalanceLines.js'
import { buildDepartmentAllocationsForSettlement } from '../services/patientDebtSettlementAllocation.js'
import { applyDentalDebtAllocationsToChart } from '../services/dentalChartBilling.js'
import { accountBrief, loadPatientAccounts } from '../services/patientFinancialSummary.js'
import { PatientDebtSettlement } from '../models/PatientDebtSettlement.js'
import { resolvePaymentChannelFromBody } from '../services/paymentChannelSettings.js'
import {
  paymentRecordReceivedFields,
  resolveBillingPaymentReceipt,
  fetchUsdSypRateForBusinessDate,
} from '../services/billingPaymentReceipt.js'
import { round6 } from '../utils/money.js'
import { DiscountInputError, percentFromAmount, resolveDiscountEntry } from '../services/discountMath.js'
import {
  discountOverviewDepartmentsForRole,
  loadPatientDiscountOverview,
  recordDiscount,
} from '../services/discountRecords.js'

function dtoOptsForRole(role) {
  return role === 'dental_branch' ? { hidePhone: true } : {}
}

const CLINICAL_ROLES = [
  'super_admin',
  'reception',
  'laser',
  'dermatology',
  'dermatology_manager',
  'dermatology_assistant_manager',
  'dental_branch',
  'dental_assistant',
]

const FIN_BALANCE_FILTER_DEPTS = ['laser', 'dermatology', 'dental']

/** إنشاء ملف مريض جديد — استقبال، مدير النظام، مدير قسم الجلدية، مساعدين أسنان */
const PATIENT_CREATE_ROLES = ['super_admin', 'reception', 'dermatology_manager', 'dental_assistant']

function parseFinancialBalanceDept(raw) {
  const v = String(raw || '').trim()
  return FIN_BALANCE_FILTER_DEPTS.includes(v) ? v : null
}

function canReadPatients(role) {
  return CLINICAL_ROLES.includes(role)
}

function canListPatients(role) {
  return role !== 'laser' && canReadPatients(role)
}

function normalizePaperLaserEntries(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .map((x) => ({
      therapist: String(x?.therapist || '').trim().slice(0, 120),
      sessionDate: String(x?.sessionDate || '').trim().slice(0, 20),
      area: String(x?.area || '').trim().slice(0, 300),
      laserType: String(x?.laserType || '').trim().slice(0, 80),
      pw: String(x?.pw || '').trim().slice(0, 80),
      pulse: String(x?.pulse || '').trim().slice(0, 80),
      shots: String(x?.shots || '').trim().slice(0, 80),
      notes: String(x?.notes || '').trim().slice(0, 500),
    }))
    .filter((r) => r.therapist || r.sessionDate || r.area || r.laserType || r.pw || r.pulse || r.shots || r.notes)
    .slice(0, 300)
}

/** مبلغ ليرة صحيح موجب */
function parsePositiveSypInteger(raw) {
  const n = Math.round(Number(raw))
  if (!Number.isFinite(n) || n <= 0) return null
  return n
}

function parseNonNegativeSypInteger(raw) {
  const n = Math.round(Number(raw))
  if (!Number.isFinite(n) || n < 0) return null
  return n
}

function normalizeYesNo(raw) {
  const v = String(raw || '').trim()
  return v === 'yes' || v === 'no' ? v : ''
}

function normalizePregnancyStatus(raw) {
  const v = String(raw || '').trim()
  return ['pregnant', 'not_pregnant', 'planning_pregnancy', ''].includes(v) ? v : ''
}

function normalizeLactationStatus(raw) {
  const v = String(raw || '').trim()
  return ['lactating', 'not_lactating', ''].includes(v) ? v : ''
}

function normalizeGender(raw) {
  const v = String(raw || '').trim()
  return v === 'male' || v === 'female' ? v : ''
}

function normalizeString(raw, maxLen = 4000) {
  return String(raw ?? '')
    .trim()
    .slice(0, maxLen)
}

function normalizePatientProfilePayload(body) {
  const gender = normalizeGender(body.gender)
  const marital = normalizeString(body.marital, 120)
  const isFemaleMarried =
    gender === 'female' && (marital === 'متزوجة' || marital === 'متزوج')
  const payload = {
    name: normalizeString(body.name, 220) || 'مريض جديد',
    dob: normalizeString(body.dob, 40),
    marital,
    occupation: normalizeString(body.occupation, 220),
    medicalHistory: normalizeString(body.medicalHistory, 4000),
    surgicalHistory: normalizeString(body.surgicalHistory, 4000),
    allergies: normalizeString(body.allergies, 4000),
    drugHistory: normalizeString(body.drugHistory, 4000),
    phone: normalizeString(body.phone, 80),
    gender,
    previousTreatments: normalizeYesNo(body.previousTreatments),
    recentDermTreatments: normalizeYesNo(body.recentDermTreatments),
    isotretinoinHistory: normalizeYesNo(body.isotretinoinHistory),
    pregnancyStatus: '',
    lactationStatus: '',
  }
  if (isFemaleMarried) {
    payload.pregnancyStatus = normalizePregnancyStatus(body.pregnancyStatus)
    payload.lactationStatus = normalizeLactationStatus(body.lactationStatus)
  }
  return payload
}

async function nextSequentialFileNumber() {
  const top = await Patient.aggregate([
    { $match: { fileNumber: { $regex: '^[0-9]+$' } } },
    { $addFields: { fileNumberNum: { $toLong: '$fileNumber' } } },
    { $sort: { fileNumberNum: -1 } },
    { $limit: 1 },
    { $project: { fileNumberNum: 1 } },
  ])
  const maxNum = Number(top?.[0]?.fileNumberNum || 0)
  return String(maxNum + 1)
}

function canManagePackages(role) {
  return role === 'super_admin' || role === 'reception'
}

/** هل طلب الباكج يتضمن تحصيلاً نقدياً فعلياً (مبلغ مستلم > 0)؟ */
function hasPackagePaymentCollection(body) {
  const payCurrency = String(body?.payCurrency || 'SYP').trim().toUpperCase()
  if (payCurrency === 'USD') {
    const usd = Number(body?.amountUsd)
    return Number.isFinite(usd) && usd > 0
  }
  if (payCurrency === 'MIXED') {
    const syp = Number(body?.amountSyp)
    const usd = Number(body?.amountUsd)
    return (Number.isFinite(syp) && syp > 0) || (Number.isFinite(usd) && usd > 0)
  }
  const syp = Number(body?.amountSyp)
  return Number.isFinite(syp) && syp > 0
}

/** جلسة باكج مُستهلكة أو مربوطة بعلاج/تحصيل */
function packageSessionWasUsed(sess) {
  if (!sess) return false
  if (sess.completedByReception === true) return true
  if (sess.linkedLaserSessionId) return true
  if (sess.linkedBillingItemId) return true
  if (sess.areasAdjustedOnly === true) return true
  if (Math.max(0, Math.trunc(Number(sess.packagePartialAreasAcknowledgedByReception) || 0)) > 0) return true
  return false
}

function packageHasAnyUsedSession(pkg) {
  if (packageHasAreaDeductions(pkg)) return true
  return (Array.isArray(pkg?.sessions) ? pkg.sessions : []).some(packageSessionWasUsed)
}

/** تسمية جلسات الباكج (ليزر / سولاريوم) للعرض في الملف */
function packageSessionLabelAr(zeroBasedIndex) {
  const n = zeroBasedIndex + 1
  const ord = [
    '',
    'الأولى',
    'الثانية',
    'الثالثة',
    'الرابعة',
    'الخامسة',
    'السادسة',
    'السابعة',
    'الثامنة',
    'التاسعة',
    'العاشرة',
  ]
  if (n >= 1 && n <= 10) return `الجلسة ${ord[n]}`
  return `الجلسة ${n.toLocaleString('ar-SY')}`
}

/** مناطق باكج ليزر من خيارات المناطق (العرض متعدد المناطق = مناطق مستقلة) */
async function laserAreaDefinitionsForOptions(procedureOptionIds, sessionsCount) {
  const ids = (procedureOptionIds || []).filter((x) => mongoose.isValidObjectId(x))
  const rows = ids.length ? await LaserProcedureOption.find({ _id: { $in: ids } }).select('name kind').lean() : []
  return derivePackageAreaDefinitions(
    { procedureOptionIds, sessionsCount },
    new Map(rows.map((r) => [String(r._id), { name: String(r.name || '').trim(), kind: String(r.kind || 'area') }])),
  )
}

/** دمج قالب أو أكثر لباكج ليزر واحد (مناطق + أسعار قائمة) */
async function resolveLaserPackageTemplatesFromBody(body) {
  const rawIds = Array.isArray(body?.laserPackageTemplateIds)
    ? body.laserPackageTemplateIds
    : body?.laserPackageTemplateId
      ? [body.laserPackageTemplateId]
      : []
  const tplIds = [
    ...new Set(
      rawIds
        .map((x) => String(x || '').trim())
        .filter((id) => mongoose.isValidObjectId(id)),
    ),
  ]
  if (!tplIds.length) {
    const err = new Error('يجب اختيار قالب باكج ليزر واحد على الأقل من القائمة المعرفة في النظام')
    err.status = 400
    throw err
  }
  const tplRows = await LaserPackageTemplate.find({ _id: { $in: tplIds } }).lean()
  const byId = new Map(tplRows.map((t) => [String(t._id), t]))
  if (byId.size !== tplIds.length) {
    const err = new Error('أحد قوالب الباكج غير موجود')
    err.status = 400
    throw err
  }
  const ordered = tplIds.map((id) => byId.get(id)).filter(Boolean)
  const inactive = ordered.find((t) => t.active === false)
  if (inactive) {
    const err = new Error(`قالب الباكج موقوف: ${String(inactive.name || '').trim() || '—'}`)
    err.status = 400
    throw err
  }

  const procedureOptionIdsSnap = []
  const seenOption = new Set()
  let areaCountSnap = 0
  let listPriceSum = 0
  const names = []
  for (const tpl of ordered) {
    const nm = String(tpl.name || '').trim()
    if (nm) names.push(nm)
    listPriceSum += Math.max(0, Math.round(Number(tpl.listPriceSyp) || 0))
    const tplAreas = Math.max(
      1,
      Math.trunc(Number(tpl.areaCount) || 0),
      Array.isArray(tpl.procedureOptionIds) ? tpl.procedureOptionIds.length : 0,
    )
    areaCountSnap += tplAreas
    for (const oid of Array.isArray(tpl.procedureOptionIds) ? tpl.procedureOptionIds : []) {
      const s = String(oid || '').trim()
      if (s && !seenOption.has(s)) {
        seenOption.add(s)
        procedureOptionIdsSnap.push(s)
      }
    }
  }
  areaCountSnap = Math.max(areaCountSnap, procedureOptionIdsSnap.length, 1)

  return {
    laserPackageTemplateIds: tplIds,
    laserPackageTemplateId: tplIds[0],
    procedureOptionIdsSnap,
    areaCountSnap,
    defaultTitle: names.join(' + '),
    listPriceSum,
  }
}

/** فشل تحصيل شراء الباكج: احذف الجلسة والبند المعلّقين حتى لا يبقى بند يتيم في قائمة التحصيل */
async function discardUnpaidPackagePurchase(clinicalSessionId) {
  if (!clinicalSessionId) return
  try {
    const biRows = await BillingItem.find({ clinicalSessionId }).select('_id status').lean()
    if (biRows.some((row) => row.status === 'paid')) return
    for (const row of biRows) {
      await BillingPayment.deleteMany({ billingItemId: row._id })
    }
    await BillingItem.deleteMany({ clinicalSessionId })
    await ClinicalSession.findByIdAndDelete(clinicalSessionId)
  } catch (cleanErr) {
    console.error('package purchase rollback after payment failure:', cleanErr)
  }
}

/**
 * خصم بيع الباكج.
 * يُحسب الخصم على السعر المُدخل للباكج، ويُخفَّض السعر المعتمد للباكج نفسه (packageTotalSyp)، ثم تُحسب الذمة/الرصيد
 * على السعر بعد الخصم. الخصم لا يُمرَّر لتحصيل بند الشراء (البند = المبلغ المقبوض فعلاً)، لذا لا يُخصم مرتين
 * ولا يتحوّل فرق الخصم إلى ذمة على المريض.
 *
 * إن كان السعر المُدخل أقل من مجموع أسعار القوالب، يُسجَّل الفرق كخصم مستقل (تخفيض سعر عن سعر القالب).
 */
export function resolvePackageSaleDiscount(body, enteredTotalSyp, { templateListPriceSyp = 0 } = {}) {
  const entered = Math.max(0, Math.round(Number(enteredTotalSyp) || 0))
  const templateList = Math.max(0, Math.round(Number(templateListPriceSyp) || 0))
  const priceEntry =
    templateList > entered && entered > 0
      ? {
          entryMode: 'amount',
          discountPercent: percentFromAmount(templateList, templateList - entered),
          discountAmountSyp: templateList - entered,
          priceBeforeSyp: templateList,
          priceAfterSyp: entered,
        }
      : null
  const saleEntry =
    entered > 0
      ? resolveDiscountEntry({
          baseSyp: entered,
          percent: body?.discountPercent,
          amountSyp: body?.discountAmountSyp,
        })
      : null
  const listPriceSyp = priceEntry ? templateList : entered
  const packageTotalSyp = saleEntry ? saleEntry.priceAfterSyp : entered
  const totalDiscount = Math.max(0, listPriceSyp - packageTotalSyp)
  return {
    packageTotalSyp,
    listPriceSyp,
    priceEntry,
    saleEntry,
    packageFields: {
      listPriceSyp,
      discountAmountSyp: totalDiscount,
      discountPercent: Math.min(100, percentFromAmount(listPriceSyp, totalDiscount)),
    },
  }
}

/** جسم التحصيل لبند شراء الباكج دون حقول الخصم (الخصم طُبّق على سعر الباكج) */
export function packagePaymentBodyWithoutDiscount(body) {
  const out = { ...(body || {}) }
  out.discountPercent = 0
  delete out.discountAmountSyp
  return out
}

async function recordPackageSaleDiscounts({ patient, packageId, department, title, saleDiscount, user }) {
  const common = {
    patientId: patient._id,
    department,
    targetType: 'patient_package',
    packageId: String(packageId),
    serviceLabel: title,
    listPriceSyp: saleDiscount.listPriceSyp,
    user,
  }
  if (saleDiscount.priceEntry) {
    await recordDiscount({ ...common, entry: saleDiscount.priceEntry, basis: 'list', source: 'package_price' })
  }
  if (saleDiscount.saleEntry) {
    await recordDiscount({
      ...common,
      entry: saleDiscount.saleEntry,
      basis: saleDiscount.priceEntry ? 'remaining' : 'list',
      source: 'package_sale',
    })
  }
}

function serializePackage(pkg) {
  return {
    id: String(pkg?._id || ''),
    department: String(pkg?.department || 'laser'),
    title: String(pkg?.title || ''),
    sessionsCount: Number(pkg?.sessionsCount) || 0,
    packageTotalSyp: Number(pkg?.packageTotalSyp) || 0,
    listPriceSyp: Number(pkg?.listPriceSyp) || 0,
    discountAmountSyp: Number(pkg?.discountAmountSyp) || 0,
    discountPercent: Number(pkg?.discountPercent) || 0,
    paidAmountSyp: Number(pkg?.paidAmountSyp) || 0,
    settlementDeltaSyp: Number(pkg?.settlementDeltaSyp) || 0,
    notes: String(pkg?.notes || ''),
    createdAt: pkg?.createdAt ? new Date(pkg.createdAt).toISOString() : null,
    sessions: Array.isArray(pkg?.sessions)
      ? pkg.sessions.map((s) => ({
          id: String(s?._id || ''),
          label: String(s?.label || ''),
          completedByReception: s?.completedByReception === true,
          completedAt: s?.completedAt ? new Date(s.completedAt).toISOString() : null,
          completedByUserId: s?.completedByUserId ? String(s.completedByUserId) : null,
          linkedLaserSessionId: s?.linkedLaserSessionId ? String(s.linkedLaserSessionId) : null,
          linkedBillingItemId: s?.linkedBillingItemId ? String(s.linkedBillingItemId) : null,
          packagePartialAreasAcknowledgedByReception: Math.max(
            0,
            Math.trunc(Number(s?.packagePartialAreasAcknowledgedByReception) || 0),
          ),
          areasAdjustedOnly: s?.areasAdjustedOnly === true,
          receptionNote: String(s?.receptionNote || ''),
        }))
      : [],
    laserPackageTemplateId: String(pkg?.laserPackageTemplateId || ''),
    laserPackageTemplateIds: Array.isArray(pkg?.laserPackageTemplateIds)
      ? pkg.laserPackageTemplateIds.map(String).filter(Boolean)
      : pkg?.laserPackageTemplateId
        ? [String(pkg.laserPackageTemplateId)]
        : [],
    procedureOptionIds: Array.isArray(pkg?.procedureOptionIds) ? pkg.procedureOptionIds.map(String) : [],
    areaCount: Number(pkg?.areaCount) || 0,
    suspended: pkg?.suspended === true,
    /** ليزر: عدد إنقاصات المناطق الفعّالة (التفصيل في /laser-package-ledger) */
    activeAreaDeductionCount: (Array.isArray(pkg?.areaDeductions) ? pkg.areaDeductions : []).filter((d) => !d?.reversedAt)
      .length,
  }
}

function sendAreaDeductionError(res, e) {
  if (e instanceof AreaDeductionError) {
    res.status(e.status || 400).json({ error: e.message })
    return true
  }
  return false
}

export const patientsRouter = Router()

/** جلسات باكج فُحصت ولا تحتاج إصلاحاً (مفتاح: جلسة الباكج:زيارة الليزر → وقت انتهاء الصلاحية) */
const packageHealNegativeMemo = new Map()

/** من يرى الحساب المالي للمريض (نفس صلاحية الدفتر المالي) */
const FINANCIAL_SUMMARY_ROLES = ['super_admin', 'reception']

/**
 * حقول قائمة المرضى — بدون مخطط الأسنان والأرشيف الورقي (كانا يُحمّلان كاملين لكل نتيجة بحث). الباكجات تبقى: صفحة الحجز تستخدمها.
 */
const PATIENT_LIST_SELECT = '-dentalChart -paperLaserEntries'

async function listAccountsFor(role, list) {
  if (!FINANCIAL_SUMMARY_ROLES.includes(role) || !list?.length) return null
  try {
    return await loadPatientAccounts(list.map((p) => p._id))
  } catch (e) {
    console.error('loadPatientAccounts:', e)
    return null
  }
}

function withAccountBrief(dto, accounts) {
  if (!accounts) return dto
  const acc = accounts.get(String(dto.id || dto._id || ''))
  return acc ? { ...dto, account: accountBrief(acc) } : dto
}

patientsRouter.use(authMiddleware, loadBusinessDay)

patientsRouter.get('/', async (req, res) => {
  try {
    if (!canListPatients(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const q = String(req.query.q || '').trim()
    let query = {}
    if (q) {
      const safe = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      query = { $or: [{ name: new RegExp(safe, 'i') }, { fileNumber: new RegExp(safe, 'i') }] }
    }
    /** مع استعلام بحث `q` يُطبَّق الترقيم دائماً (افتراضي ١٠ لكل صفحة) لتجنّب إرجاع مئات المطابقين دفعة واحدة */
    const wantPagination =
      req.query.page != null || req.query.pageSize != null || q.length > 0
    if (!wantPagination) {
      const list = await Patient.find(query).sort({ updatedAt: -1 }).limit(200).select(PATIENT_LIST_SELECT).lean()
      const accounts = await listAccountsFor(req.user.role, list)
      res.json({ patients: list.map((p) => withAccountBrief(patientToDto(p, dtoOptsForRole(req.user.role)), accounts)) })
      return
    }
    const page = Math.max(1, parseInt(String(req.query.page), 10) || 1)
    const pageSize = Math.min(50, Math.max(1, parseInt(String(req.query.pageSize), 10) || 10))
    const skip = (page - 1) * pageSize
    const [total, list] = await Promise.all([
      Patient.countDocuments(query),
      Patient.find(query).sort({ updatedAt: -1 }).skip(skip).limit(pageSize).select(PATIENT_LIST_SELECT).lean(),
    ])
    const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize)
    const accounts = await listAccountsFor(req.user.role, list)
    res.json({
      patients: list.map((p) => withAccountBrief(patientToDto(p, dtoOptsForRole(req.user.role)), accounts)),
      total,
      page,
      pageSize,
      totalPages,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** ذمم ورصيد إضافي — لوحة المدير: أسطر مفتوحة حسب بند التحصيل/القسم (يجب أن يسبق مسار /:id) */
patientsRouter.get('/financial-balances', async (req, res) => {
  try {
    if (req.user.role !== 'super_admin') {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const debtDept = parseFinancialBalanceDept(req.query.debtDepartment)
    const creditDept = parseFinancialBalanceDept(req.query.creditDepartment)
    const select =
      'fileNumber name outstandingDebtSyp outstandingDebtUsd prepaidCreditSyp prepaidCreditDentalSyp sessionPackages'
    const [debtPatients, creditPatients] = await Promise.all([
      Patient.find({
        $or: [{ outstandingDebtSyp: { $gt: 0 } }, { outstandingDebtUsd: { $gt: 0 } }],
      })
        .select(select)
        .sort({ outstandingDebtSyp: -1, outstandingDebtUsd: -1, name: 1 })
        .limit(5000)
        .lean(),
      Patient.find({
        $or: [{ prepaidCreditSyp: { $gt: 0 } }, { prepaidCreditDentalSyp: { $gt: 0 } }],
      })
        .select(select)
        .sort({ prepaidCreditSyp: -1, prepaidCreditDentalSyp: -1, name: 1 })
        .limit(5000)
        .lean(),
    ])
    const [debtLinesRaw, creditLinesRaw] = await Promise.all([
      buildAdminOpenFinancialLines(debtPatients, 'debt'),
      buildAdminOpenFinancialLines(creditPatients, 'credit'),
    ])
    const debtLines = debtLinesRaw.filter((row) => {
      if (!debtDept) return true
      return row.department === debtDept
    })
    const creditLines = creditLinesRaw.filter((row) => {
      if (!creditDept) return true
      return row.department === creditDept
    })
    res.json({
      debtLines,
      creditLines,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/**
 * الحساب المالي الكامل للمريض: إجمالي الحساب، المدفوع، المتبقي، تفصيل البنود وسجل الدفعات.
 * نفس الخدمة التي تغذي ملخص قائمة المرضى — الأرقام متطابقة دائماً.
 */
patientsRouter.get('/:id/financial-summary', async (req, res) => {
  try {
    if (!FINANCIAL_SUMMARY_ROLES.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const accounts = await loadPatientAccounts([req.params.id], { withDetails: true })
    const acc = accounts.get(String(req.params.id))
    if (!acc) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    res.json({ account: acc })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** الرقم التالي لإضبارة جديدة — أكبر قيمة رقمية محضة بين أرقام الإضبارات الحالية + ١ */
patientsRouter.get('/next-file-number', async (req, res) => {
  try {
    if (!['super_admin', 'reception', 'dental_assistant'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const nextFileNumber = await nextSequentialFileNumber()
    res.json({ nextFileNumber })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** سياق حجز ليزر للاستقبال — باكج فعّال، جلسة جزئية، مناطق متبقية */
patientsRouter.get('/:id/laser-booking-context', async (req, res) => {
  try {
    if (!['super_admin', 'reception'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const p = await Patient.findById(req.params.id).select('sessionPackages').lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const ctx = await getLaserBookingContextForPatient(p)
    res.json(ctx)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** جلسات ليزر + معاينات جلدية + مواعيد محجوزة لهذا المريض */
patientsRouter.get('/:id/clinical-history', async (req, res) => {
  try {
    if (!canReadPatients(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const p = await Patient.findById(req.params.id).lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const pid = p._id
    const role = req.user.role
    const myName = String(req.user.name || '').trim()
    const fullAccess = role === 'super_admin' || role === 'reception'

    const needLaser = fullAccess || role === 'laser'
    const needDerm =
      fullAccess ||
      role === 'dermatology' ||
      role === 'dermatology_manager' ||
      role === 'dermatology_assistant_manager'
    const needAppts =
      fullAccess ||
      role === 'dermatology' ||
      role === 'dermatology_manager' ||
      role === 'dermatology_assistant_manager' ||
      role === 'dental_branch' ||
      role === 'dental_assistant'
    const needDentalPlan = fullAccess || role === 'dental_branch' || role === 'dental_assistant'

    const bundle = await getClinicalBundleForPatientId(pid)

    let laserSessions = bundle.laserSessions
    if (!needLaser) laserSessions = []

    let dermatologyVisits = bundle.dermatologyVisits
    if (!needDerm) dermatologyVisits = []
    else if (role === 'dermatology' && myName) {
      dermatologyVisits = dermatologyVisits.filter(
        (v) => String(v.providerName || '').trim() === myName,
      )
    }

    let appointments = bundle.appointments
    if (!needAppts) appointments = []
    else if (
      (role === 'dermatology' || role === 'dental_branch') &&
      myName
    ) {
      appointments = appointments.filter((o) => String(o.providerName || '').trim() === myName)
    }

    let dentalPlan = bundle.dentalPlan
    if (!needDentalPlan) dentalPlan = null

    /** أطباء فرع الأسنان: الملف مقصور على تبويب الأسنان — لا ملخص مواعيد/خطة في الـ API */
    if (role === 'dental_branch') {
      appointments = []
      dentalPlan = null
    }

    res.json({
      laserSessions,
      dermatologyVisits,
      appointments,
      dentalPlan,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/**
 * الأسعار والخصومات لكل خدمة/جلسة/باكج — لعرضها في نظرة المريض العامة.
 * قراءة فقط: لا يُنشئ أي حركة مالية. السعر النهائي من السجل المالي المعتمد.
 * كل دور يرى أقسامه فقط (نفس منطق سجل الجلسات).
 */
patientsRouter.get('/:id/discount-overview', async (req, res) => {
  try {
    if (!canReadPatients(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const p = await Patient.findById(req.params.id).select('_id sessionPackages').lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const departments = discountOverviewDepartmentsForRole(req.user.role)
    /** طبيب الجلدية يرى إجراءاته فقط (كما في سجل الجلسات) */
    const onlyProviderUserId = req.user.role === 'dermatology' ? req.user._id : null
    const overview = await loadPatientDiscountOverview(p, { departments, onlyProviderUserId })
    res.json({
      ...overview,
      departments: departments ? [...departments] : null,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

function portalAccountPayload(p) {
  return {
    hasPortal: !!(p.portalUsername && p.portalPasswordHash),
    username: p.portalUsername || '',
    portalEnabled: p.portalEnabled !== false,
    mustChangePassword: p.portalMustChangePassword === true,
    lastLoginAt: p.portalLastLoginAt ? p.portalLastLoginAt.toISOString() : null,
  }
}

patientsRouter.get('/:id/portal-account', async (req, res) => {
  try {
    if (!['super_admin', 'reception'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const p = await Patient.findById(req.params.id)
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    res.json({ account: portalAccountPayload(p) })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.post('/:id/portal/provision', requireActiveDay, async (req, res) => {
  try {
    if (!['super_admin', 'reception'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const p = await Patient.findById(req.params.id)
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    if (p.portalUsername && p.portalPasswordHash) {
      res.status(400).json({ error: 'يوجد حساب بوابة مُفعّل مسبقاً لهذا الملف' })
      return
    }
    const { username, plainPassword } = await provisionPortalCredentials(p)
    await writeAudit({
      user: req.user,
      action: 'تفعيل حساب بوابة مريض',
      entityType: 'Patient',
      entityId: p._id,
      details: { portalUsername: username },
    })
    res.status(201).json({
      account: portalAccountPayload(p),
      portalCredentials: { username, password: plainPassword },
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.post('/:id/portal/regenerate-password', requireActiveDay, async (req, res) => {
  try {
    if (!['super_admin', 'reception'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const p = await Patient.findById(req.params.id)
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    if (!p.portalUsername || !p.portalPasswordHash) {
      res.status(400).json({ error: 'لا يوجد حساب بوابة — أنشئ الحساب أولاً' })
      return
    }
    const plain = randomPasswordPlain()
    const nextHash = await bcrypt.hash(plain, 10)
    p.portalPasswordHash = nextHash
    p.portalMustChangePassword = true
    await Patient.updateOne(
      { _id: p._id },
      {
        $set: {
          portalPasswordHash: nextHash,
          portalMustChangePassword: true,
        },
      },
    )
    await writeAudit({
      user: req.user,
      action: 'إعادة إنشاء كلمة مرور بوابة مريض',
      entityType: 'Patient',
      entityId: p._id,
    })
    res.json({
      username: p.portalUsername,
      password: plain,
      account: portalAccountPayload(p),
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.get('/:id/financial-ledger', async (req, res) => {
  try {
    if (!['super_admin', 'reception'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const p = await Patient.findById(req.params.id).lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }

    const items = await BillingItem.find({ patientId: p._id })
      .select('_id amountDueSyp effectiveAmountDueSyp businessDate procedureLabel department currency')
      .lean()
    const itemIds = items.map((x) => x._id)
    if (itemIds.length === 0) {
      res.json({
        summary: {
          outstandingDebtSyp: Number(p.outstandingDebtSyp) || 0,
          prepaidCreditSyp: Number(p.prepaidCreditSyp) || 0,
          prepaidCreditDentalSyp: Number(p.prepaidCreditDentalSyp) || 0,
        },
        entries: [],
      })
      return
    }

    const payments = await BillingPayment.find({ billingItemId: { $in: itemIds } })
      .sort({ receivedAt: -1, createdAt: -1 })
      .populate('receivedBy', 'name')
      .lean()

    const entries = buildLedgerEntriesFromBilling(items, payments).map((entry, i) => {
      const pay = payments[i]
      return {
        ...entry,
        method: pay.method,
        paymentChannel: pay.paymentChannel === 'bank' ? 'bank' : 'cash',
        bankName: pay.bankName ? String(pay.bankName) : undefined,
        receivedAt: pay.receivedAt ? new Date(pay.receivedAt).toISOString() : null,
        receivedByName: String(pay.receivedBy?.name || '').trim(),
      }
    })

    res.json({
      summary: {
        outstandingDebtSyp: Number(p.outstandingDebtSyp) || 0,
        prepaidCreditSyp: Number(p.prepaidCreditSyp) || 0,
        prepaidCreditDentalSyp: Number(p.prepaidCreditDentalSyp) || 0,
      },
      entries,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** تفاصيل الجلسة المرتبطة ببند تحصيل — للمدير (صفحة الذمم المالية) */
patientsRouter.get('/:id/financial-billing-detail/:billingItemId', async (req, res) => {
  try {
    if (req.user.role !== 'super_admin') {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const pid = req.params.id
    const bid = req.params.billingItemId
    if (!mongoose.isValidObjectId(pid) || !mongoose.isValidObjectId(bid)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const bi = await BillingItem.findOne({
      _id: new mongoose.Types.ObjectId(bid),
      patientId: new mongoose.Types.ObjectId(pid),
    }).lean()
    if (!bi) {
      res.status(404).json({ error: 'البند غير موجود' })
      return
    }
    const cs = bi.clinicalSessionId
      ? await ClinicalSession.findById(bi.clinicalSessionId).populate('providerUserId', 'name').lean()
      : null
    let laser = null
    if (cs?.laserSessionId) {
      laser = await LaserSession.findById(cs.laserSessionId).populate('operatorUserId', 'name').lean()
    }
    if (!laser) {
      laser = await LaserSession.findOne({ billingItemId: bi._id }).populate('operatorUserId', 'name').lean()
    }
    res.json({
      billingItem: {
        id: String(bi._id),
        department: bi.department,
        procedureLabel: String(bi.procedureLabel || ''),
        amountDueSyp: Number(bi.amountDueSyp) || 0,
        businessDate: String(bi.businessDate || ''),
        status: bi.status,
        paidAt: bi.paidAt ? new Date(bi.paidAt).toISOString() : null,
      },
      clinicalSession: cs
        ? {
            id: String(cs._id),
            procedureDescription: String(cs.procedureDescription || ''),
            sessionFeeSyp: Number(cs.sessionFeeSyp) || 0,
            businessDate: String(cs.businessDate || ''),
            notes: String(cs.notes || ''),
            materialCostSypTotal: Number(cs.materialCostSypTotal) || 0,
            materialChargeSypTotal: Number(cs.materialChargeSypTotal) || 0,
            materials: Array.isArray(cs.materials) ? cs.materials : [],
            providerName: String(cs.providerUserId?.name || '').trim(),
            isPackageSession: cs.isPackageSession === true,
          }
        : null,
      laserSession: laser
        ? {
            id: String(laser._id),
            laserType: laser.laserType,
            pw: String(laser.pw || ''),
            pulse: String(laser.pulse || ''),
            shotCount: String(laser.shotCount || ''),
            chargeByPulseCount: laser.chargeByPulseCount === true,
            notes: String(laser.notes || ''),
            areaIds: Array.isArray(laser.areaIds) ? laser.areaIds : [],
            manualAreaLabels: Array.isArray(laser.manualAreaLabels) ? laser.manualAreaLabels : [],
            room: String(laser.room || ''),
            sessionTypeLabel: String(laser.sessionTypeLabel || ''),
            discountPercent: Number(laser.discountPercent) || 0,
            costSyp: Number(laser.costSyp) || 0,
            status: laser.status,
            operatorName: String(laser.operatorUserId?.name || '').trim(),
            treatmentNumber: laser.treatmentNumber,
            laserCoverApplied: laser.laserCoverApplied === true,
            laserCoverSyp: Math.max(0, Math.round(Number(laser.laserCoverSyp) || 0)),
          }
        : null,
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** تفاصيل باكج جلسات (ليزر) — للمدير (صفحة الذمم المالية) */
patientsRouter.get('/:id/financial-package-detail/:packageId', async (req, res) => {
  try {
    if (req.user.role !== 'super_admin') {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const pid = req.params.id
    const packageId = req.params.packageId
    if (!mongoose.isValidObjectId(pid) || !mongoose.isValidObjectId(packageId)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const p = await Patient.findById(pid).select('sessionPackages').lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const rows = Array.isArray(p.sessionPackages) ? p.sessionPackages : []
    const pkg = rows.find((x) => String(x?._id) === String(packageId))
    if (!pkg) {
      res.status(404).json({ error: 'الباكج غير موجود' })
      return
    }
    res.json({ package: serializePackage(pkg) })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.post('/:id/financial-settlement', requireActiveDay, async (req, res) => {
  try {
    if (!['super_admin', 'reception'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const p = await Patient.findById(req.params.id).lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }

    const businessDate = todayBusinessDate()
    let receipt
    try {
      receipt = await resolveBillingPaymentReceipt(req.body ?? {}, businessDate)
    } catch (receiptErr) {
      const code = receiptErr?.code
      if (
        code === 'NO_RATE' ||
        code === 'INVALID_USD' ||
        code === 'INVALID_AMOUNT' ||
        code === 'INVALID_REFUND'
      ) {
        res.status(400).json({ error: String(receiptErr?.message || receiptErr) })
        return
      }
      throw receiptErr
    }

    const enteredSyp = Math.round(Number(receipt.netReceivedSyp) || 0)
    if (!(enteredSyp > 0)) {
      res.status(400).json({ error: 'أدخل مبلغاً صالحاً أكبر من الصفر (ليرة و/أو دولار حسب اختيار العملة)' })
      return
    }

    let paymentChannel = 'cash'
    let bankName = ''
    try {
      ;({ paymentChannel, bankName } = await resolvePaymentChannelFromBody(req.body ?? {}))
    } catch (chErr) {
      res.status(400).json({ error: String(chErr?.message || chErr) })
      return
    }

    const debtBeforeSyp = Math.round(Number(p.outstandingDebtSyp) || 0)
    const debtBeforeUsd = round6(Number(p.outstandingDebtUsd) || 0)
    const creditBefore = Math.round(Number(p.prepaidCreditSyp) || 0)
    let usdRate = Number(receipt.usdSypRateUsed) || 0
    if (debtBeforeUsd > 1e-9 && !(usdRate > 0)) {
      usdRate = (await fetchUsdSypRateForBusinessDate(businessDate)) || 0
      if (!(usdRate > 0)) {
        res.status(400).json({
          error: 'لتسديد ذمة مسجّلة بالدولار يلزم سعر صرف ليوم العمل.',
        })
        return
      }
    }

    const {
      allocations: departmentAllocations,
      appliedSypDebt,
      appliedUsdDebt,
    } = await buildDepartmentAllocationsForSettlement(p._id, enteredSyp, usdRate)

    const appliedToDebtSypBucket = Math.min(debtBeforeSyp, Math.round(Number(appliedSypDebt) || 0))
    const appliedToDebtUsd = round6(Math.min(debtBeforeUsd, Number(appliedUsdDebt) || 0))
    const appliedUsdAsSyp = usdRate > 0 ? Math.round(appliedToDebtUsd * usdRate) : 0
    const appliedToDebtSypTotal = appliedToDebtSypBucket + appliedUsdAsSyp
    const extraToCreditSyp = Math.max(0, enteredSyp - appliedToDebtSypTotal)
    const debtAfterSyp = Math.max(0, debtBeforeSyp - appliedToDebtSypBucket)
    const debtAfterUsd = round6(Math.max(0, debtBeforeUsd - appliedToDebtUsd))
    const creditAfter = creditBefore + extraToCreditSyp
    const receivedFields = paymentRecordReceivedFields(receipt)

    await Patient.updateOne(
      { _id: p._id },
      {
        $set: {
          outstandingDebtSyp: debtAfterSyp,
          outstandingDebtUsd: debtAfterUsd,
          prepaidCreditSyp: creditAfter,
        },
      },
    )

    const receivedAt = new Date()
    const debtSettlement = await PatientDebtSettlement.create({
      patientId: p._id,
      businessDate,
      enteredSyp,
      appliedToDebtSyp: appliedToDebtSypTotal,
      appliedToDebtUsd,
      extraToCreditSyp,
      debtBefore: debtBeforeSyp,
      debtAfter: debtAfterSyp,
      debtBeforeUsd,
      debtAfterUsd,
      paymentChannel,
      bankName,
      payCurrency: receivedFields.payCurrency,
      receivedAmountUsd: receivedFields.receivedAmountUsd,
      receivedAmountSypCash:
        receivedFields.payCurrency === 'MIXED'
          ? Math.round(Number(receipt.receivedAmountSyp) || 0)
          : receivedFields.payCurrency === 'SYP'
            ? Math.round(Number(receipt.receivedAmountSyp) || 0)
            : 0,
      patientRefundSyp: receivedFields.patientRefundSyp,
      patientRefundUsd: receivedFields.patientRefundUsd,
      usdSypRateUsed: Math.round(usdRate || Number(receipt.usdSypRateUsed) || 0),
      receivedBy: req.user._id,
      receivedAt,
      departmentAllocations,
    })

    try {
      await applyDentalDebtAllocationsToChart(p._id, departmentAllocations, {
        paidAt: businessDate,
        note: 'تسديد ذمة',
        usdSypRateUsed: usdRate,
      })
    } catch (dentalDebtErr) {
      console.error('applyDentalDebtAllocationsToChart:', dentalDebtErr)
    }

    const totalDebtBeforeSypEquiv =
      debtBeforeSyp + (usdRate > 0 ? Math.round(debtBeforeUsd * usdRate) : 0)
    const outcome =
      totalDebtBeforeSypEquiv <= 0
        ? 'credit_only'
        : enteredSyp < totalDebtBeforeSypEquiv
          ? 'partial'
          : enteredSyp === totalDebtBeforeSypEquiv
            ? 'exact'
            : 'overpay'

    await writeAudit({
      user: req.user,
      action: 'تسوية مالية يدوية لمريض',
      entityType: 'Patient',
      entityId: p._id,
      details: {
        enteredSyp,
        debtBeforeSyp,
        debtAfterSyp,
        debtBeforeUsd,
        debtAfterUsd,
        creditBefore,
        creditAfter,
        appliedToDebtSyp: appliedToDebtSypTotal,
        appliedToDebtUsd,
        extraToCreditSyp,
        outcome,
        payCurrency: receivedFields.payCurrency,
        receivedAmountUsd: receivedFields.receivedAmountUsd,
        departmentAllocations,
      },
    })

    res.status(201).json({
      settlement: {
        id: String(debtSettlement._id),
        enteredSyp,
        debtBefore: debtBeforeSyp,
        debtAfter: debtAfterSyp,
        debtBeforeUsd,
        debtAfterUsd,
        creditBefore,
        creditAfter,
        appliedToDebtSyp: appliedToDebtSypTotal,
        appliedToDebtUsd,
        extraToCreditSyp,
        outcome,
        businessDate,
        payCurrency: receivedFields.payCurrency,
        receivedAmountUsd: round6(Number(receivedFields.receivedAmountUsd) || 0),
        departmentAllocations: departmentAllocations.map((a) => ({
          department: a.department,
          amountSyp: a.amountSyp,
          amountUsd: a.amountUsd || 0,
          currency: a.currency || 'SYP',
          procedureLabel: a.procedureLabel || '',
        })),
      },
      summary: {
        outstandingDebtSyp: debtAfterSyp,
        outstandingDebtUsd: debtAfterUsd,
        prepaidCreditSyp: creditAfter,
      },
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/**
 * تصفية الحقل المخزّن على المريض فقط: outstandingDebtSyp أو prepaidCreditSyp (لا يعدّل بنود الفوترة).
 * للمدير فقط — يُستخدم لتصحيح أرشفة الذمم/الرصيد الظاهر في صفحة الذمم.
 */
patientsRouter.post('/:id/financial-clear-balance', async (req, res) => {
  try {
    if (req.user.role !== 'super_admin') {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const patientId = String(req.params.id || '').trim()
    if (!mongoose.isValidObjectId(patientId)) {
      res.status(400).json({ error: 'معرّف المريض غير صالح' })
      return
    }
    const kind = String(req.body?.kind || '').trim()
    if (kind !== 'debt' && kind !== 'credit' && kind !== 'dental_credit') {
      res.status(400).json({ error: 'حدد النوع: debt أو credit أو dental_credit' })
      return
    }
    const p = await Patient.findById(patientId).lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const debtBefore = Math.round(Number(p.outstandingDebtSyp) || 0)
    const debtBeforeUsd = round6(Number(p.outstandingDebtUsd) || 0)
    const creditBefore = Math.round(Number(p.prepaidCreditSyp) || 0)
    const dentalCreditBefore = Math.round(Number(p.prepaidCreditDentalSyp) || 0)

    let debtAfter = debtBefore
    let debtAfterUsd = debtBeforeUsd
    let creditAfter = creditBefore
    let dentalCreditAfter = dentalCreditBefore
    if (kind === 'debt') {
      debtAfter = 0
      debtAfterUsd = 0
    } else if (kind === 'credit') {
      creditAfter = 0
    } else {
      dentalCreditAfter = 0
    }

    await Patient.updateOne(
      { _id: p._id },
      {
        $set: {
          outstandingDebtSyp: debtAfter,
          outstandingDebtUsd: debtAfterUsd,
          prepaidCreditSyp: creditAfter,
          prepaidCreditDentalSyp: dentalCreditAfter,
        },
      },
    )

    await writeAudit({
      user: req.user,
      action:
        kind === 'debt'
          ? 'تصفية ذمة مخزّنة لمريض (مدير)'
          : kind === 'dental_credit'
            ? 'تصفية رصيد أسنان إضافي مخزّن لمريض (مدير)'
            : 'تصفية رصيد إضافي مخزّن لمريض (مدير)',
      entityType: 'Patient',
      entityId: p._id,
      details: {
        kind,
        debtBefore,
        debtAfter,
        debtBeforeUsd,
        debtAfterUsd,
        creditBefore,
        creditAfter,
        dentalCreditBefore,
        dentalCreditAfter,
        fileNumber: String(p.fileNumber || ''),
        name: String(p.name || ''),
      },
    })

    res.json({
      summary: {
        outstandingDebtSyp: debtAfter,
        outstandingDebtUsd: debtAfterUsd,
        prepaidCreditSyp: creditAfter,
        prepaidCreditDentalSyp: dentalCreditAfter,
      },
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.get('/:id/packages', async (req, res) => {
  try {
    if (!canReadPatients(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const p = await Patient.findById(req.params.id).select('sessionPackages').lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const rows = Array.isArray(p.sessionPackages) ? p.sessionPackages.map(serializePackage) : []
    res.json({ packages: rows })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** مناطق الباكج قبل البيع — لتحديد عدد جلسات مختلف لكل منطقة */
patientsRouter.post('/:id/packages/laser-area-preview', async (req, res) => {
  try {
    if (!canManagePackages(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const sessionsCount = Math.max(1, Math.min(200, Number.parseInt(String(req.body?.sessionsCount || '1'), 10) || 1))
    const { procedureOptionIdsSnap } = await resolveLaserPackageTemplatesFromBody(req.body)
    const areas = await laserAreaDefinitionsForOptions(procedureOptionIdsSnap, sessionsCount)
    res.json({ areas })
  } catch (e) {
    if (e?.status) {
      res.status(e.status).json({ error: String(e.message || e) })
      return
    }
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.post('/:id/packages', requireActiveDay, async (req, res) => {
  try {
    if (!canManagePackages(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const p = await Patient.findById(req.params.id).lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const department = String(req.body?.department || 'laser').trim() || 'laser'
    const sessionsCount = Math.max(1, Math.min(200, Number.parseInt(String(req.body?.sessionsCount || '0'), 10) || 0))
    if (!sessionsCount) {
      res.status(400).json({ error: 'عدد الجلسات غير صالح' })
      return
    }

    if (department === 'solarium') {
      let packageTotalSyp = parseNonNegativeSypInteger(req.body?.packageTotalSyp)
      let paidAmountSyp = parseNonNegativeSypInteger(
        req.body?.paidAmountSyp ?? req.body?.collectedAmountSyp ?? req.body?.amountSyp,
      )
      if (packageTotalSyp == null) {
        const legacyCollected = parseNonNegativeSypInteger(
          req.body?.collectedAmountSyp ?? req.body?.paidAmountSyp ?? req.body?.amountSyp,
        )
        if (legacyCollected != null) {
          packageTotalSyp = legacyCollected
          if (paidAmountSyp == null) paidAmountSyp = legacyCollected
        }
      }
      if (packageTotalSyp == null) {
        res.status(400).json({ error: 'أدخل إجمالي سعر الباكج بالليرة' })
        return
      }
      if (paidAmountSyp == null) {
        res.status(400).json({ error: 'مبلغ المدفوع غير صالح' })
        return
      }

      let saleDiscount
      try {
        saleDiscount = resolvePackageSaleDiscount(req.body, packageTotalSyp)
      } catch (discErr) {
        if (discErr instanceof DiscountInputError) {
          res.status(400).json({ error: discErr.message })
          return
        }
        throw discErr
      }
      packageTotalSyp = saleDiscount.packageTotalSyp

      const debtBefore = Math.round(Number(p.outstandingDebtSyp) || 0)
      const creditBefore = Math.round(Number(p.prepaidCreditSyp) || 0)
      const settlementDeltaSyp = paidAmountSyp - packageTotalSyp
      const debtAfter = debtBefore + Math.max(0, packageTotalSyp - paidAmountSyp)
      const creditAfter = creditBefore + Math.max(0, paidAmountSyp - packageTotalSyp)

      const title =
        String(req.body?.title || '').trim().slice(0, 160) || `باكج سولاريوم (${sessionsCount} جلسة)`
      const notes = String(req.body?.notes || '').trim().slice(0, 1200)
      const businessDate = String(req.body?.businessDate || '').trim() || req.businessDate || todayBusinessDate()
      const patientName = String(p.name || '').trim()
      const packageId = new mongoose.Types.ObjectId()
      const sessions = Array.from({ length: sessionsCount }, (_, idx) => ({
        _id: new mongoose.Types.ObjectId(),
        label: packageSessionLabelAr(idx),
        completedByReception: false,
        completedAt: null,
        completedByUserId: null,
        linkedLaserSessionId: null,
        linkedBillingItemId: null,
      }))
      const packageDoc = {
        _id: packageId,
        department: 'solarium',
        title,
        sessionsCount,
        packageTotalSyp,
        ...saleDiscount.packageFields,
        paidAmountSyp,
        settlementDeltaSyp,
        notes,
        createdByUserId: req.user._id,
        sessions,
        createdAt: new Date(),
        updatedAt: new Date(),
      }

      let cs = null
      let bi = null
      let billingPaid = false
      let payResult = null
      try {
        if (paidAmountSyp > 0 && hasPackagePaymentCollection(req.body)) {
          const procedureDescription = `سولاريوم — باكج مسبق الدفع (${sessionsCount} جلسة)${patientName ? ` — ${patientName}` : ''}`
          cs = await ClinicalSession.create({
            patientId: p._id,
            providerUserId: req.user._id,
            department: 'solarium',
            procedureDescription,
            sessionFeeSyp: paidAmountSyp,
            businessDate,
            notes: notes ? notes.slice(0, 500) : '',
            materials: [],
            materialCostSypTotal: 0,
            materialChargeSypTotal: 0,
            createdByReceptionUserId: req.user._id,
          })

          bi = await BillingItem.create({
            clinicalSessionId: cs._id,
            patientId: p._id,
            providerUserId: req.user._id,
            department: 'solarium',
            procedureLabel: procedureDescription,
            listAmountDueSyp: paidAmountSyp,
            discountPercent: 0,
            effectiveAmountDueSyp: paidAmountSyp,
            amountDueSyp: paidAmountSyp,
            currency: 'SYP',
            businessDate,
            status: 'pending_payment',
            packagePurchaseId: String(packageId),
          })
          cs.billingItemId = bi._id
          await cs.save()

          try {
            payResult = await completeBillingItemPayment(bi, packagePaymentBodyWithoutDiscount(req.body), req.user, {
              skipPatientDebtUpdate: true,
            })
          } catch (payErr) {
            await discardUnpaidPackagePurchase(cs?._id)
            res.status(400).json({ error: String(payErr?.message || payErr) })
            return
          }
          billingPaid = true
        }

        await Patient.updateOne(
          { _id: p._id },
          {
            $push: { sessionPackages: packageDoc },
            $set: {
              outstandingDebtSyp: debtAfter,
              prepaidCreditSyp: creditAfter,
            },
            $addToSet: { departments: 'solarium' },
          },
        )

        await recordPackageSaleDiscounts({
          patient: p,
          packageId,
          department: 'solarium',
          title,
          saleDiscount,
          user: req.user,
        })

        const freshDebtCredit = await Patient.findById(p._id).select('outstandingDebtSyp prepaidCreditSyp').lean()

        await writeAudit({
          user: req.user,
          action: paidAmountSyp > 0 ? 'إنشاء باكج سولاريوم وتحصيل' : 'إنشاء باكج سولاريوم',
          entityType: 'Patient',
          entityId: p._id,
          details: {
            packageId: String(packageId),
            department: 'solarium',
            sessionsCount,
            packageTotalSyp,
            paidAmountSyp,
            settlementDeltaSyp,
            clinicalSessionId: cs?._id ? String(cs._id) : undefined,
            billingItemId: bi?._id ? String(bi._id) : undefined,
            paymentId: payResult?.paymentId,
          },
        })

        res.status(201).json({
          package: serializePackage(packageDoc),
          summary: {
            outstandingDebtSyp: Math.round(Number(freshDebtCredit?.outstandingDebtSyp) || 0),
            prepaidCreditSyp: Math.round(Number(freshDebtCredit?.prepaidCreditSyp) || 0),
          },
        })
      } catch (inner) {
        if (cs?._id && !billingPaid) {
          try {
            const biRows = await BillingItem.find({ clinicalSessionId: cs._id }).select('_id').lean()
            for (const row of biRows) {
              await BillingPayment.deleteMany({ billingItemId: row._id })
            }
            await BillingItem.deleteMany({ clinicalSessionId: cs._id })
            await ClinicalSession.findByIdAndDelete(cs._id)
          } catch (cleanErr) {
            console.error('solarium package rollback:', cleanErr)
          }
        } else if (cs?._id && billingPaid) {
          console.error('Solarium package: cash collected but patient package save failed', inner)
          try {
            await writeAudit({
              user: req.user,
              action: 'تحذير: تحصيل باكج سولاريوم دون حفظ الباكج في ملف المريض',
              entityType: 'Patient',
              entityId: p._id,
              details: { clinicalSessionId: String(cs._id), error: String(inner?.message || inner) },
            })
          } catch (auditErr) {
            console.error(auditErr)
          }
        }
        console.error(inner)
        const msg = String(inner?.message || inner)
        const clientMsg =
          msg.includes('البند') ||
          msg.includes('دفعة') ||
          msg.includes('ملف حساب') ||
          msg.includes('لا يوجد مبلغ') ||
          msg.includes('ParseError') ||
          msg.includes('تعبير')
        if (clientMsg) {
          res.status(400).json({ error: msg })
          return
        }
        res.status(500).json({ error: msg.trim() ? msg : 'تعذر إنشاء باكج السولاريوم أو التحصيل' })
      }
      return
    }

    if (department !== 'laser') {
      res.status(400).json({ error: 'نوع الباكج غير مدعوم' })
      return
    }

    const enteredTotalSyp = parseNonNegativeSypInteger(req.body?.packageTotalSyp)
    if (enteredTotalSyp == null) {
      res.status(400).json({ error: 'أدخل إجمالي سعر الباكج بالليرة' })
      return
    }
    const paidAmountSyp = parseNonNegativeSypInteger(req.body?.paidAmountSyp)
    if (paidAmountSyp == null) {
      res.status(400).json({ error: 'مبلغ المدفوع غير صالح' })
      return
    }

    const packageId = new mongoose.Types.ObjectId()
    let laserTplResolved
    try {
      laserTplResolved = await resolveLaserPackageTemplatesFromBody(req.body)
    } catch (tplErr) {
      res.status(tplErr.status || 400).json({ error: String(tplErr.message || tplErr) })
      return
    }
    const {
      laserPackageTemplateIds,
      laserPackageTemplateId,
      procedureOptionIdsSnap,
      areaCountSnap,
      defaultTitle,
      listPriceSum,
    } = laserTplResolved

    /** مناطق الباكج برصيد مستقل لكل منطقة — عدد الجلسات قابل للتحديد لكل منطقة (areaSessionCounts) */
    let areaSessions
    try {
      areaSessions = applyAreaSessionCounts(
        await laserAreaDefinitionsForOptions(procedureOptionIdsSnap, sessionsCount),
        sessionsCount,
        req.body?.areaSessionCounts,
      )
    } catch (areaErr) {
      if (sendAreaDeductionError(res, areaErr)) return
      throw areaErr
    }
    /** عدد جلسات الباكج = أكبر رصيد منطقة (للعرض والتوافق) */
    const laserSessionsCount = Math.max(sessionsCount, ...areaSessions.map((a) => a.sessionsTotal))

    let saleDiscount
    try {
      saleDiscount = resolvePackageSaleDiscount(req.body, enteredTotalSyp, { templateListPriceSyp: listPriceSum })
    } catch (discErr) {
      if (discErr instanceof DiscountInputError) {
        res.status(400).json({ error: discErr.message })
        return
      }
      throw discErr
    }
    const packageTotalSyp = saleDiscount.packageTotalSyp

    const debtBefore = Math.round(Number(p.outstandingDebtSyp) || 0)
    const creditBefore = Math.round(Number(p.prepaidCreditSyp) || 0)
    const settlementDeltaSyp = paidAmountSyp - packageTotalSyp
    const debtAfter = debtBefore + Math.max(0, packageTotalSyp - paidAmountSyp)
    const creditAfter = creditBefore + Math.max(0, paidAmountSyp - packageTotalSyp)
    let title = String(req.body?.title || '').trim().slice(0, 160)
    if (!title) title = String(defaultTitle || '').trim().slice(0, 160)
    if (!title) title = `باكج ليزر (${laserSessionsCount} جلسة)`
    const notes = String(req.body?.notes || '').trim().slice(0, 1200)
    const sessions = Array.from({ length: laserSessionsCount }, (_, idx) => ({
      _id: new mongoose.Types.ObjectId(),
      label: packageSessionLabelAr(idx),
      completedByReception: false,
      completedAt: null,
      completedByUserId: null,
      linkedLaserSessionId: null,
      linkedBillingItemId: null,
      areasAdjustedOnly: false,
      receptionNote: '',
    }))
    const packageDoc = {
      _id: packageId,
      department: 'laser',
      areaSessions,
      areaDeductions: [],
      laserPackageTemplateId,
      laserPackageTemplateIds,
      procedureOptionIds: procedureOptionIdsSnap,
      areaCount: areaCountSnap,
      suspended: false,
      title,
      sessionsCount: laserSessionsCount,
      packageTotalSyp,
      ...saleDiscount.packageFields,
      paidAmountSyp,
      settlementDeltaSyp,
      notes,
      createdByUserId: req.user._id,
      sessions,
      createdAt: new Date(),
      updatedAt: new Date(),
    }

    const businessDate = String(req.body?.businessDate || '').trim() || req.businessDate || todayBusinessDate()
    let purchaseCs = null
    let purchaseBi = null
    let billingPaid = false
    try {
      if (paidAmountSyp > 0 && hasPackagePaymentCollection(req.body)) {
        const patientName = String(p.name || '').trim()
        const procedureDescription = `ليزر — باكج مسبق الدفع (${laserSessionsCount} جلسة)${title ? ` — ${title}` : ''}${
          patientName ? ` — ${patientName}` : ''
        }`
        purchaseCs = await ClinicalSession.create({
          patientId: p._id,
          providerUserId: req.user._id,
          department: 'laser',
          procedureDescription: procedureDescription.slice(0, 500),
          sessionFeeSyp: paidAmountSyp,
          businessDate,
          notes: notes ? notes.slice(0, 500) : '',
          materials: [],
          materialCostSypTotal: 0,
          materialChargeSypTotal: 0,
          createdByReceptionUserId: req.user._id,
        })
        purchaseBi = await BillingItem.create({
          clinicalSessionId: purchaseCs._id,
          patientId: p._id,
          providerUserId: req.user._id,
          department: 'laser',
          procedureLabel: procedureDescription.slice(0, 200),
          listAmountDueSyp: paidAmountSyp,
          discountPercent: 0,
          effectiveAmountDueSyp: paidAmountSyp,
          amountDueSyp: paidAmountSyp,
          currency: 'SYP',
          businessDate,
          status: 'pending_payment',
          packagePurchaseId: String(packageId),
        })
        purchaseCs.billingItemId = purchaseBi._id
        await purchaseCs.save()
        try {
          await completeBillingItemPayment(purchaseBi, packagePaymentBodyWithoutDiscount(req.body), req.user, {
            skipPatientDebtUpdate: true,
          })
        } catch (payErr) {
          await discardUnpaidPackagePurchase(purchaseCs?._id)
          res.status(400).json({ error: String(payErr?.message || payErr) })
          return
        }
        billingPaid = true
      }

      await Patient.updateOne(
        { _id: p._id },
        {
          $push: { sessionPackages: packageDoc },
          $set: {
            outstandingDebtSyp: debtAfter,
            prepaidCreditSyp: creditAfter,
          },
          $addToSet: { departments: 'laser' },
        },
      )

      await recordPackageSaleDiscounts({
        patient: p,
        packageId,
        department: 'laser',
        title,
        saleDiscount,
        user: req.user,
      })

      const fresh = await Patient.findById(p._id).select('outstandingDebtSyp prepaidCreditSyp').lean()

      await writeAudit({
        user: req.user,
        action: 'إنشاء باكج جلسات لمريض',
        entityType: 'Patient',
        entityId: p._id,
        details: {
          packageId: String(packageId),
          department: 'laser',
          sessionsCount: laserSessionsCount,
          packageTotalSyp,
          paidAmountSyp,
          settlementDeltaSyp,
          laserPackageTemplateId: laserPackageTemplateId || undefined,
          laserPackageTemplateIds: laserPackageTemplateIds.length ? laserPackageTemplateIds : undefined,
          purchaseClinicalSessionId: purchaseCs?._id ? String(purchaseCs._id) : undefined,
          purchaseBillingItemId: purchaseBi?._id ? String(purchaseBi._id) : undefined,
        },
      })

      res.status(201).json({
        package: serializePackage(packageDoc),
        summary: {
          outstandingDebtSyp: Math.round(Number(fresh?.outstandingDebtSyp) || 0),
          prepaidCreditSyp: Math.round(Number(fresh?.prepaidCreditSyp) || 0),
        },
      })
    } catch (inner) {
      if (purchaseCs?._id && !billingPaid) {
        try {
          const biRows = await BillingItem.find({ clinicalSessionId: purchaseCs._id }).select('_id').lean()
          for (const row of biRows) {
            await BillingPayment.deleteMany({ billingItemId: row._id })
          }
          await BillingItem.deleteMany({ clinicalSessionId: purchaseCs._id })
          await ClinicalSession.findByIdAndDelete(purchaseCs._id)
        } catch (cleanErr) {
          console.error('laser package purchase rollback:', cleanErr)
        }
      } else if (purchaseCs?._id && billingPaid) {
        console.error('Laser package: cash collected but patient package save failed', inner)
      }
      console.error(inner)
      const msg = String(inner?.message || inner)
      const clientMsg =
        msg.includes('البند') ||
        msg.includes('دفعة') ||
        msg.includes('ملف حساب') ||
        msg.includes('لا يوجد مبلغ') ||
        msg.includes('ParseError') ||
        msg.includes('تعبير')
      if (clientMsg) {
        res.status(400).json({ error: msg })
        return
      }
      res.status(500).json({ error: msg.trim() ? msg : 'تعذر إنشاء باكج الليزر' })
    }
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.patch('/:id/packages/:packageId', requireActiveDay, async (req, res) => {
  try {
    if (!canManagePackages(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const patientId = String(req.params.id || '').trim()
    const packageId = String(req.params.packageId || '').trim()
    if (!mongoose.isValidObjectId(patientId) || !mongoose.isValidObjectId(packageId)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const p = await Patient.findById(patientId)
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const rows = Array.isArray(p.sessionPackages) ? p.sessionPackages : []
    const pkgIndex = rows.findIndex((x) => String(x?._id) === packageId)
    if (pkgIndex < 0) {
      res.status(404).json({ error: 'الباكج غير موجود' })
      return
    }
    const dept = String(rows[pkgIndex]?.department || '')
    if (dept !== 'laser' && dept !== 'solarium') {
      res.status(400).json({ error: 'إيقاف الباكج يخص باكج الليزر أو السولاريوم' })
      return
    }
    const suspended = req.body?.suspended === true
    await Patient.updateOne(
      { _id: p._id },
      { $set: { [`sessionPackages.${pkgIndex}.suspended`]: suspended } },
    )
    const fresh = await Patient.findById(p._id).lean()
    const pkg = Array.isArray(fresh?.sessionPackages)
      ? fresh.sessionPackages.find((x) => String(x?._id) === packageId)
      : null
    const deptLabel = dept === 'solarium' ? 'سولاريوم' : 'ليزر'
    await writeAudit({
      user: req.user,
      action: suspended ? `إيقاف باكج ${deptLabel} لمريض` : `تفعيل باكج ${deptLabel} لمريض`,
      entityType: 'Patient',
      entityId: p._id,
      details: { packageId, suspended },
    })
    res.json({ package: pkg ? serializePackage(pkg) : null })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** حذف باكج لم يُستهلك منه أي جلسة. السولاريوم: مدير النظام أو الاستقبال. الليزر: مدير النظام فقط */
patientsRouter.delete('/:id/packages/:packageId', async (req, res) => {
  try {
    const patientId = String(req.params.id || '').trim()
    const packageId = String(req.params.packageId || '').trim()
    if (!mongoose.isValidObjectId(patientId) || !mongoose.isValidObjectId(packageId)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const p = await Patient.findById(patientId)
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const rows = Array.isArray(p.sessionPackages) ? p.sessionPackages : []
    const pkg = rows.find((x) => String(x?._id) === packageId)
    if (!pkg) {
      res.status(404).json({ error: 'الباكج غير موجود' })
      return
    }
    const isSolarium = String(pkg.department || '') === 'solarium'
    const canDelete =
      req.user.role === 'super_admin' || (req.user.role === 'reception' && isSolarium)
    if (!canDelete) {
      res.status(403).json({ error: 'حذف هذا الباكج متاح لمدير النظام فقط' })
      return
    }
    const hasLinkedLaserVisit =
      String(pkg.department || 'laser') === 'laser' &&
      Boolean(await LaserSession.exists({ patientId: p._id, patientPackageId: String(pkg._id) }))
    if (packageHasAnyUsedSession(pkg) || hasLinkedLaserVisit) {
      res.status(400).json({
        error:
          'لا يمكن حذف الباكج: وُجدت جلسة مُستهلكة أو مرتبطة بجلسة علاجية. أوقف الباكج مؤقتاً إن لزم.',
      })
      return
    }

    const packageTotalSyp = Math.max(0, Math.round(Number(pkg.packageTotalSyp) || 0))
    const paidAmountSyp = Math.max(0, Math.round(Number(pkg.paidAmountSyp) || 0))
    const debtNow = Math.round(Number(p.outstandingDebtSyp) || 0)
    const creditNow = Math.round(Number(p.prepaidCreditSyp) || 0)
    const newDebt = Math.max(0, debtNow - Math.max(0, packageTotalSyp - paidAmountSyp))
    const newCredit = Math.max(0, creditNow - Math.max(0, paidAmountSyp - packageTotalSyp))

    await Patient.updateOne(
      { _id: p._id },
      {
        $pull: { sessionPackages: { _id: pkg._id } },
        $set: {
          outstandingDebtSyp: newDebt,
          prepaidCreditSyp: newCredit,
        },
      },
    )

    const fresh = await Patient.findById(p._id).select('outstandingDebtSyp prepaidCreditSyp').lean()

    await writeAudit({
      user: req.user,
      action: 'حذف باكج جلسات لمريض',
      entityType: 'Patient',
      entityId: p._id,
      details: {
        packageId,
        department: String(pkg.department || ''),
        title: String(pkg.title || ''),
        packageTotalSyp,
        paidAmountSyp,
        debtAfter: Math.round(Number(fresh?.outstandingDebtSyp) || 0),
        creditAfter: Math.round(Number(fresh?.prepaidCreditSyp) || 0),
      },
    })

    res.json({
      ok: true,
      summary: {
        outstandingDebtSyp: Math.round(Number(fresh?.outstandingDebtSyp) || 0),
        prepaidCreditSyp: Math.round(Number(fresh?.prepaidCreditSyp) || 0),
      },
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** رصيد كل منطقة في باكجات الليزر + سجل الزيارات + الخدمات خارج الباكج */
patientsRouter.get('/:id/laser-package-ledger', async (req, res) => {
  try {
    if (!canReadPatients(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    res.json(await buildPatientLaserPackageLedger(req.params.id))
  } catch (e) {
    if (sendAreaDeductionError(res, e)) return
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** معاينة: أي مناطق ستُنقص لهذه الزيارة (قبل التأكيد) */
patientsRouter.get('/:id/laser-visits/:laserSessionId/area-deduction-preview', async (req, res) => {
  try {
    if (!canManagePackages(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.laserSessionId)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    res.json(await buildVisitDeductionPreview(req.params.id, req.params.laserSessionId))
  } catch (e) {
    if (sendAreaDeductionError(res, e)) return
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** إنقاص جلسة واحدة من كل منطقة باكج مختارة عولجت في زيارة الليزر */
patientsRouter.post('/:id/laser-visits/:laserSessionId/deduct-areas', requireActiveDay, async (req, res) => {
  try {
    if (!canManagePackages(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.laserSessionId)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const result = await applyLaserAreaDeductions({
      patientId: req.params.id,
      laserSessionId: req.params.laserSessionId,
      selections: req.body?.selections,
      requestId: req.body?.requestId,
      user: req.user,
    })
    if (!result.duplicateRequest) {
      await writeAudit({
        user: req.user,
        action: 'إنقاص جلسات مناطق باكج ليزر (زيارة)',
        entityType: 'Patient',
        entityId: req.params.id,
        details: { laserSessionId: req.params.laserSessionId, deducted: result.deducted },
      })
    }
    res.json({ ...result, ledger: await buildPatientLaserPackageLedger(req.params.id) })
  } catch (e) {
    if (sendAreaDeductionError(res, e)) return
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** إنقاص يدوي لمناطق باكج (بدون زيارة مسجّلة) — يتطلب سبباً ومعرّف طلب */
patientsRouter.post('/:id/packages/:packageId/area-deductions', requireActiveDay, async (req, res) => {
  try {
    if (!canManagePackages(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.packageId)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const result = await applyLaserAreaDeductions({
      patientId: req.params.id,
      laserSessionId: null,
      selections: [{ packageId: req.params.packageId, areaKeys: req.body?.areaKeys }],
      requestId: req.body?.requestId,
      note: req.body?.note,
      user: req.user,
    })
    if (!result.duplicateRequest) {
      await writeAudit({
        user: req.user,
        action: 'إنقاص يدوي لجلسات مناطق باكج ليزر',
        entityType: 'Patient',
        entityId: req.params.id,
        details: { packageId: req.params.packageId, deducted: result.deducted, note: String(req.body?.note || '') },
      })
    }
    res.json({ ...result, ledger: await buildPatientLaserPackageLedger(req.params.id) })
  } catch (e) {
    if (sendAreaDeductionError(res, e)) return
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

/** تصحيح إنقاص منطقة (مدير النظام) — يبقى في السجل مع السبب */
patientsRouter.post('/:id/packages/:packageId/area-deductions/:deductionId/reverse', async (req, res) => {
  try {
    if (req.user.role !== 'super_admin') {
      res.status(403).json({ error: 'تصحيح الإنقاص لمدير النظام فقط' })
      return
    }
    const { id, packageId, deductionId } = req.params
    if (![id, packageId, deductionId].every((x) => mongoose.isValidObjectId(x))) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    await reverseLaserAreaDeduction({ patientId: id, packageId, deductionId, reason: req.body?.reason, user: req.user })
    await writeAudit({
      user: req.user,
      action: 'تصحيح إنقاص منطقة باكج ليزر',
      entityType: 'Patient',
      entityId: id,
      details: { packageId, deductionId, reason: String(req.body?.reason || '') },
    })
    res.json({ ok: true, ledger: await buildPatientLaserPackageLedger(id) })
  } catch (e) {
    if (sendAreaDeductionError(res, e)) return
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.patch('/:id/packages/:packageId/sessions/:sessionId', requireActiveDay, async (req, res) => {
  try {
    if (!canManagePackages(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const patientId = String(req.params.id || '').trim()
    const packageId = String(req.params.packageId || '').trim()
    const sessionId = String(req.params.sessionId || '').trim()
    if (!mongoose.isValidObjectId(patientId) || !mongoose.isValidObjectId(packageId) || !mongoose.isValidObjectId(sessionId)) {
      res.status(400).json({ error: 'معرّف غير صالح' })
      return
    }
    const p = await Patient.findById(patientId)
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const packageRows = Array.isArray(p.sessionPackages) ? p.sessionPackages : []
    const pkgIndex = packageRows.findIndex((x) => String(x?._id) === packageId)
    const pkg = pkgIndex >= 0 ? packageRows[pkgIndex] : null
    if (!pkg) {
      res.status(404).json({ error: 'الباكج غير موجود' })
      return
    }
    const packageSessions = Array.isArray(pkg.sessions) ? pkg.sessions : []
    const sessIndex = packageSessions.findIndex((x) => String(x?._id) === sessionId)
    const sess = sessIndex >= 0 ? packageSessions[sessIndex] : null
    if (!sess) {
      res.status(404).json({ error: 'جلسة الباكج غير موجودة' })
      return
    }

    /**
     * باكج الليزر: لم يعد إنقاص «جلسة» كاملة أو «منطقة» بعدّاد عام مسموحاً —
     * كل منطقة لها رصيدها، والإنقاص للمناطق المعالجة فقط عبر area-deductions.
     */
    if (String(pkg.department || 'laser') === 'laser') {
      res.status(400).json({
        error:
          'إنقاص باكج الليزر أصبح لكل منطقة على حدة: من التحصيل «إنقاص جلسات المناطق» لزيارة الليزر، أو من ملف المريض «إنقاص يدوي للمناطق».',
      })
      return
    }

    if (req.body?.acknowledgePartialPackageArea === true) {
      if (sess.completedByReception === true) {
        res.status(400).json({ error: 'جلسة الباكج مُثبَّتة مسبقاً.' })
        return
      }
      if (!sess.linkedLaserSessionId || !mongoose.isValidObjectId(sess.linkedLaserSessionId)) {
        res.status(400).json({ error: 'لا توجد جلسة ليزر مرتبطة بهذا البند.' })
        return
      }
      const ls = await LaserSession.findById(sess.linkedLaserSessionId).lean()
      if (!ls) {
        res.status(400).json({ error: 'جلسة الليزر المرتبطة غير موجودة.' })
        return
      }
      const optionIds = new Set((pkg.procedureOptionIds || []).map((id) => String(id)))
      for (const li of ls.lineItems || []) {
        if (li?.procedureOptionId) optionIds.add(String(li.procedureOptionId))
      }
      const optionRows =
        optionIds.size > 0
          ? await LaserProcedureOption.find({ _id: { $in: [...optionIds] } })
              .select('name kind')
              .lean()
          : []
      const optionMetaById = new Map(
        optionRows.map((r) => [
          String(r._id),
          { name: String(r.name || '').trim(), kind: String(r.kind || 'area').trim() },
        ]),
      )
      const breakdown = buildPackageAreaBreakdown(ls, pkg, optionMetaById)
      const nonAddonCount = (Array.isArray(ls.lineItems) ? ls.lineItems : []).filter((r) => !r.isAddon).length
      let recorded = breakdown
        ? Math.max(0, Math.trunc(Number(breakdown.matchedPackageAreaCount) || 0))
        : nonAddonCount
      let expected = breakdown
        ? Math.max(
            1,
            Math.trunc(Number(breakdown.expectedAreaCount) || 0),
            Math.trunc(Number(pkg.areaCount) || 0),
          )
        : Math.max(1, Math.trunc(Number(pkg.areaCount) || 0))
      const remaining = Array.isArray(breakdown?.remainingAreas) ? breakdown.remainingAreas : []
      if (remaining.length > 0 && recorded >= expected) {
        expected = recorded + remaining.length
      }
      const currentAck = Math.max(0, Math.trunc(Number(sess.packagePartialAreasAcknowledgedByReception) || 0))
      if (!(recorded < expected)) {
        res.status(400).json({
          error: 'عند إكمال كل مناطق الباكج لهذه الزيارة استخدم «إنقاص جلسة» من التحصيل.',
        })
        return
      }
      if (currentAck >= recorded) {
        res.status(400).json({
          error:
            remaining.length > 0
              ? `تم إنقاص كل المناطق المسجّلة حالياً. المتبقي على الأخصائي: ${remaining.join('، ')}.`
              : 'تم إنقاص كل المناطق المسجّلة حالياً. يُكمِل الأخصائي المناطق المتبقية في ملف المريض ثم يُعاد الحفظ.',
        })
        return
      }
      await Patient.updateOne(
        { _id: p._id },
        {
          $set: {
            [`sessionPackages.${pkgIndex}.sessions.${sessIndex}.packagePartialAreasAcknowledgedByReception`]:
              currentAck + 1,
            [`sessionPackages.${pkgIndex}.sessions.${sessIndex}.areasAdjustedOnly`]: true,
          },
        },
      )
      await writeAudit({
        user: req.user,
        action: 'إنقاص منطقة من جلسة باكج ليزر (استقبال)',
        entityType: 'Patient',
        entityId: p._id,
        details: { packageId: String(pkg._id), sessionId: String(sess._id), nextAck: currentAck + 1 },
      })
      const freshPartial = await Patient.findById(p._id).select('sessionPackages').lean()
      const freshPkgPartial = (Array.isArray(freshPartial?.sessionPackages) ? freshPartial.sessionPackages : []).find(
        (x) => String(x?._id) === String(pkg._id),
      )
      res.json({
        package: freshPkgPartial ? serializePackage(freshPkgPartial) : serializePackage(pkg),
      })
      return
    }

    const completed = req.body?.completed !== false
    if (completed && pkg.suspended === true) {
      res.status(400).json({ error: 'الباكج موقوف مؤقتاً. فعّله قبل تسجيل استهلاك جلسة.' })
      return
    }
    if (sess.completedByReception === true && !completed) {
      res.status(400).json({ error: 'لا يمكن إلغاء إتمام جلسة باكج بعد تثبيتها' })
      return
    }

    if (completed && sess.linkedLaserSessionId && mongoose.isValidObjectId(sess.linkedLaserSessionId)) {
      const lsForComplete = await LaserSession.findById(sess.linkedLaserSessionId).select('lineItems').lean()
      const recordedForComplete = (Array.isArray(lsForComplete?.lineItems) ? lsForComplete.lineItems : []).filter(
        (r) => !r.isAddon,
      ).length
      if (recordedForComplete === 0) {
        res.status(400).json({
          error:
            'لا يمكن إنقاص جلسة الباكج: جلسة الليزر المرتبطة لا تتضمن أي منطقة من الباكج (مناطق خارج الباكج فقط). حصّل المبلغ كجلسة عادية دون إنقاص باكج.',
        })
        return
      }
      const optionIds = new Set((pkg.procedureOptionIds || []).map((id) => String(id)))
      for (const li of lsForComplete?.lineItems || []) {
        if (li?.procedureOptionId) optionIds.add(String(li.procedureOptionId))
      }
      const optionRows =
        optionIds.size > 0
          ? await LaserProcedureOption.find({ _id: { $in: [...optionIds] } })
              .select('name kind')
              .lean()
          : []
      const optionMetaById = new Map(
        optionRows.map((r) => [
          String(r._id),
          { name: String(r.name || '').trim(), kind: String(r.kind || 'area').trim() },
        ]),
      )
      const breakdown = buildPackageAreaBreakdown(lsForComplete, pkg, optionMetaById)
      if (Number(breakdown?.matchedPackageAreaCount || 0) === 0) {
        res.status(400).json({
          error:
            'لا يمكن إنقاص جلسة الباكج: المناطق المسجّلة ليست من مناطق الباكج. حصّل المبلغ كجلسة عادية دون إنقاص باكج.',
        })
        return
      }
      if (breakdown?.hasUnusedPackageAreas) {
        res.status(400).json({
          error: `لا يمكن إنقاص جلسة الباكج وما زالت مناطق غير منجزة: ${(breakdown.remainingAreas || []).join('، ')}`,
        })
        return
      }
    }

    /** لا يُغلق بند باكج عليه مبلغ إضافات غير محصّل — يُحصّل أولاً ثم تُنقص الجلسة */
    if (completed && sess.linkedBillingItemId && mongoose.isValidObjectId(sess.linkedBillingItemId)) {
      const linkedBi = await BillingItem.findById(sess.linkedBillingItemId)
        .select('status isPackagePrepaid amountDueSyp effectiveAmountDueSyp')
        .lean()
      const linkedDueSyp = Math.max(
        0,
        Math.round(Number(linkedBi?.effectiveAmountDueSyp || linkedBi?.amountDueSyp) || 0),
      )
      if (linkedBi && linkedBi.status === 'pending_payment' && linkedDueSyp > 0) {
        res.status(400).json({
          error: `على هذه الجلسة مبلغ إضافات غير محصّل (${linkedDueSyp.toLocaleString('en-US')} ل.س). حصّله من صفحة التحصيل عبر «إنقاص جلسة و دفع».`,
        })
        return
      }
    }

    const completedAt = completed ? new Date() : null
    await Patient.updateOne(
      { _id: p._id },
      {
        $set: {
          [`sessionPackages.${pkgIndex}.sessions.${sessIndex}.completedByReception`]: completed,
          [`sessionPackages.${pkgIndex}.sessions.${sessIndex}.completedAt`]: completedAt,
          [`sessionPackages.${pkgIndex}.sessions.${sessIndex}.completedByUserId`]: completed ? req.user._id : null,
        },
      },
    )

    if (completed && sess.linkedBillingItemId && mongoose.isValidObjectId(sess.linkedBillingItemId)) {
      const bi = await BillingItem.findById(sess.linkedBillingItemId).lean()
      if (bi && bi.isPackagePrepaid && bi.status === 'pending_payment') {
        await BillingItem.updateOne(
          { _id: bi._id },
          {
            $set: {
              status: 'paid',
              paidAt: new Date(),
            },
          },
        )
      }
    }
    if (completed && sess.linkedLaserSessionId && mongoose.isValidObjectId(sess.linkedLaserSessionId)) {
      await LaserSession.updateOne({ _id: sess.linkedLaserSessionId }, { $set: { status: 'completed' } })
    }

    await writeAudit({
      user: req.user,
      action: 'تثبيت إتمام جلسة من باكج مريض',
      entityType: 'Patient',
      entityId: p._id,
      details: {
        packageId: String(pkg._id),
        sessionId: String(sess._id),
        completed,
      },
    })

    const fresh = await Patient.findById(p._id).select('sessionPackages').lean()
    const freshPkg = (Array.isArray(fresh?.sessionPackages) ? fresh.sessionPackages : []).find(
      (x) => String(x?._id) === String(pkg._id),
    )
    res.json({
      package: freshPkg ? serializePackage(freshPkg) : serializePackage(pkg),
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.get('/:id', async (req, res) => {
  try {
    if (!canReadPatients(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    let p = await Patient.findById(req.params.id)
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const pkgs = Array.isArray(p.sessionPackages) ? p.sessionPackages : []
    /**
     * إصلاح قديم لجلسات باكج مربوطة بزيارة إضافات فقط. كان يُنفّذ ~3 استعلامات متتابعة لكل جلسة باكج
     * مربوطة عند كل فتح لملف المريض (سبب بطء فتح الملف). الآن: بالتوازي، ونتيجة «لا يلزم إصلاح» تُحفظ 10 دقائق.
     */
    const checks = []
    for (const pkg of pkgs) {
      if (String(pkg?.department || '') !== 'laser') continue
      for (const sess of pkg.sessions || []) {
        if (!sess?.linkedLaserSessionId) continue
        const memoKey = `${String(sess._id)}:${String(sess.linkedLaserSessionId)}`
        const until = packageHealNegativeMemo.get(memoKey) || 0
        if (until > Date.now()) continue
        checks.push(
          demoteAddonOnlyLinkedPackageSession({
            patientId: p._id,
            packageId: pkg._id,
            packageSessionId: sess._id,
            laserSessionId: sess.linkedLaserSessionId,
            billingItemId: sess.linkedBillingItemId,
          }).then((ok) => {
            if (!ok) packageHealNegativeMemo.set(memoKey, Date.now() + 10 * 60_000)
            return ok
          }),
        )
      }
    }
    if (packageHealNegativeMemo.size > 20_000) packageHealNegativeMemo.clear()
    const healed = (await Promise.all(checks)).some(Boolean)
    if (healed) {
      p = await Patient.findById(req.params.id)
      if (!p) {
        res.status(404).json({ error: 'المريض غير موجود' })
        return
      }
    }
    res.json({ patient: patientToDto(p, dtoOptsForRole(req.user.role)) })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.delete('/:id', async (req, res) => {
  try {
    if (req.user.role !== 'super_admin') {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).json({ error: 'معرّف المريض غير صالح' })
      return
    }
    const p = await Patient.findById(req.params.id).select('_id name fileNumber').lean()
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }

    const [appointmentsCount, clinicalSessionsCount, laserSessionsCount, billingItemsCount, billingPaymentsCount] =
      await Promise.all([
        ScheduleSlot.countDocuments({ patientId: p._id }),
        ClinicalSession.countDocuments({ patientId: p._id }),
        LaserSession.countDocuments({ patientId: p._id }),
        BillingItem.countDocuments({ patientId: p._id }),
        BillingPayment.countDocuments({ patientId: p._id }),
      ])

    const linkedTotal =
      appointmentsCount + clinicalSessionsCount + laserSessionsCount + billingItemsCount + billingPaymentsCount
    if (linkedTotal > 0) {
      res.status(400).json({
        error:
          'لا يمكن حذف هذا المريض لأنه مرتبط بسجلات (مواعيد/جلسات/فواتير). احذف فقط المرضى بدون أي سجلات مرتبطة.',
      })
      return
    }

    await Patient.deleteOne({ _id: p._id })
    await writeAudit({
      user: req.user,
      action: 'حذف ملف مريض',
      entityType: 'Patient',
      entityId: p._id,
      details: { name: String(p.name || ''), fileNumber: String(p.fileNumber || '') },
    })
    res.json({ ok: true })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.post('/', requireActiveDay, async (req, res) => {
  try {
    if (!PATIENT_CREATE_ROLES.includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية لإنشاء مريض جديد' })
      return
    }
    const body = req.body ?? {}
    const requestedFileNumber = String(body.fileNumber || '').trim()
    const shouldAutoAssignFileNumber =
      !requestedFileNumber || /^tmp[-_]/i.test(requestedFileNumber)
    const normalized = normalizePatientProfilePayload(body)
    const paperLaserEntries = normalizePaperLaserEntries(body.paperLaserEntries)
    let p = null
    const attempts = shouldAutoAssignFileNumber ? 6 : 1
    let currentFileNumber = requestedFileNumber
    for (let i = 0; i < attempts; i += 1) {
      if (shouldAutoAssignFileNumber) {
        currentFileNumber = await nextSequentialFileNumber()
      }
      if (!currentFileNumber) {
        res.status(400).json({ error: 'رقم الإضبارة مطلوب' })
        return
      }
      try {
        let departments = Array.isArray(body.departments) ? body.departments : []
        if (req.user.role === 'dermatology_manager' && !departments.includes('dermatology')) {
          departments = [...departments, 'dermatology']
        }
        p = await Patient.create({
          fileNumber: currentFileNumber,
          ...normalized,
          departments,
          paperLaserEntries,
          lastVisit: new Date(),
        })
        break
      } catch (createErr) {
        if (createErr?.code === 11000 && shouldAutoAssignFileNumber) continue
        throw createErr
      }
    }
    if (!p) {
      res.status(409).json({ error: 'تعذر توليد رقم إضبارة تلقائي حالياً — أعد المحاولة' })
      return
    }
    let portalCredentials = null
    try {
      portalCredentials = await provisionPortalCredentials(p)
    } catch (pe) {
      console.error('provisionPortalCredentials:', pe)
      await Patient.findByIdAndDelete(p._id)
      res.status(500).json({ error: 'تعذر إنشاء بيانات دخول البوابة — أعد المحاولة' })
      return
    }
    await writeAudit({
      user: req.user,
      action:
        req.user.role === 'dermatology_manager'
          ? 'إنشاء مريض جديد (مدير جلدية) وحساب بوابة'
          : 'إنشاء مريض وحساب بوابة',
      entityType: 'Patient',
      entityId: p._id,
      details: { portalUsername: portalCredentials.username },
    })
    res.status(201).json({
      patient: patientToDto(p),
      portalCredentials: {
        username: portalCredentials.username,
        password: portalCredentials.plainPassword,
      },
    })
  } catch (e) {
    if (e?.code === 11000) {
      res.status(400).json({ error: 'رقم الإضبارة مستخدم مسبقاً' })
      return
    }
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})

patientsRouter.patch('/:id', requireActiveDay, async (req, res) => {
  try {
    const p = await Patient.findById(req.params.id)
    if (!p) {
      res.status(404).json({ error: 'المريض غير موجود' })
      return
    }
    const body = req.body ?? {}

    if (!['super_admin', 'reception'].includes(req.user.role)) {
      res.status(403).json({ error: 'لا صلاحية' })
      return
    }
    const fields = [
      'name',
      'fileNumber',
      'dob',
      'marital',
      'occupation',
      'medicalHistory',
      'surgicalHistory',
      'allergies',
      'drugHistory',
      'pregnancyStatus',
      'lactationStatus',
      'previousTreatments',
      'recentDermTreatments',
      'isotretinoinHistory',
      'departments',
      'phone',
      'gender',
      'paperLaserEntries',
    ]
    const profileNormalized = normalizePatientProfilePayload({
      ...p.toObject(),
      ...body,
      gender: body.gender === undefined ? p.gender : body.gender,
      marital: body.marital === undefined ? p.marital : body.marital,
    })
    for (const f of fields) {
      if (body[f] === undefined) continue
      if (f === 'fileNumber') {
        const next = String(body.fileNumber || '').trim()
        if (!next) continue
        p.fileNumber = next
        continue
      }
      if (f === 'paperLaserEntries') {
        p.paperLaserEntries = normalizePaperLaserEntries(body.paperLaserEntries)
        continue
      }
      if (
        [
          'name',
          'dob',
          'marital',
          'occupation',
          'medicalHistory',
          'surgicalHistory',
          'allergies',
          'drugHistory',
          'pregnancyStatus',
          'lactationStatus',
          'previousTreatments',
          'recentDermTreatments',
          'isotretinoinHistory',
          'phone',
          'gender',
        ].includes(f)
      ) {
        p[f] = profileNormalized[f]
        continue
      }
      p[f] = body[f]
    }
    if (body.touchLastVisit) p.lastVisit = new Date()
    await p.save()
    await writeAudit({
      user: req.user,
      action: 'تعديل ملف مريض',
      entityType: 'Patient',
      entityId: p._id,
    })
    res.json({ patient: patientToDto(p) })
  } catch (e) {
    if (e?.code === 11000) {
      res.status(400).json({ error: 'رقم الإضبارة مستخدم مسبقاً' })
      return
    }
    console.error(e)
    res.status(500).json({ error: 'خطأ في الخادم' })
  }
})
