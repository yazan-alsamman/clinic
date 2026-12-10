/**
 * الحساب المالي الموحّد للمريض — مصدر واحد لكل الشاشات (قائمة المرضى، ملف المريض، تقارير البشرة)
 * حتى تتطابق الأرقام في كل مكان.
 *
 *   إجمالي الحساب = قيمة الخدمات المسجّلة (بنود التحصيل غير الملغاة بعد الخصم)
 *                  + جزء خطط التقويم الذي لم يُرسل للتحصيل بعد (جلسات قادمة)
 *   المدفوع       = ما طُبّق فعلياً على البنود (نقد/بنك + رصيد إضافي) + تسديدات الذمم المخصصة لها
 *   المتبقي       = إجمالي الحساب − المدفوع   (لكل بند على حدة، فلا يُحتسب فائض بند على آخر)
 *
 * - بنود شحن الرصيد الإضافي ليست خدمات (تُستثنى).
 * - جلسات الباكج المدفوع مسبقاً لا تُحسب مرتين (ثمن الباكج محسوب في بند شرائه).
 * - المبالغ غير المحصّلة لا تُعد مدفوعة أبداً.
 */
import mongoose from 'mongoose'
import { BillingItem } from '../models/BillingItem.js'
import { BillingPayment } from '../models/BillingPayment.js'
import { PatientDebtSettlement } from '../models/PatientDebtSettlement.js'
import { Patient } from '../models/Patient.js'
import { orthoInstallmentDueSyp, orthoPlanSyp } from './orthoSessions.js'

function roundMoney(n) {
  const v = Math.round(Number(n) || 0)
  return Object.is(v, -0) ? 0 : v
}

const DEPARTMENTS = ['laser', 'dermatology', 'dental', 'skin', 'solarium']

/** قيمة البند المعتمدة للتحصيل (بعد الخصم) بالليرة */
export function billingItemValueSyp(bi) {
  const eff = Number(bi?.effectiveAmountDueSyp)
  if (Number.isFinite(eff) && eff > 0) return roundMoney(eff)
  return roundMoney(bi?.amountDueSyp)
}

/** ما طُبّق من دفعة الاستقبال على البند = النقد المطبّق + الرصيد الإضافي المخصوم */
export function paymentAppliedSyp(pay) {
  if (!pay) return 0
  return roundMoney(pay.amountSyp) + roundMoney(pay.creditAppliedSyp)
}

export function isServiceBillingItem(bi) {
  if (!bi) return false
  if (bi.status === 'cancelled') return false
  if (bi.isCreditTopUp === true) return false
  if (bi.isPackagePrepaid === true) return false
  return true
}

function ymdOf(d) {
  if (!d) return ''
  if (typeof d === 'string') return d.slice(0, 10)
  const x = new Date(d)
  if (Number.isNaN(x.getTime())) return ''
  const y = x.getFullYear()
  const m = String(x.getMonth() + 1).padStart(2, '0')
  const day = String(x.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * حساب مريض واحد من بيانات محمّلة مسبقاً (دالة صرفة — قابلة للاختبار).
 * @param {{ items: any[], payments: any[], settlements: any[], orthodonticCases?: any[], sessionDateByClinicalSessionId?: Map<string,string> }} data
 */
export function computePatientAccount({
  items = [],
  payments = [],
  settlements = [],
  orthodonticCases = [],
  sessionDateByClinicalSessionId = new Map(),
} = {}) {
  const payByItem = new Map()
  for (const p of payments) payByItem.set(String(p.billingItemId), p)

  /** تسديدات الذمم المخصصة لكل بند (أو لجلسته) */
  const settledByItem = new Map()
  const settledByCs = new Map()
  const unassignedByDept = new Map()
  for (const ds of settlements) {
    for (const a of ds.departmentAllocations || []) {
      const amt = roundMoney(a.amountSyp)
      if (!(amt > 0)) continue
      const bid = a.billingItemId ? String(a.billingItemId) : ''
      const csid = a.clinicalSessionId ? String(a.clinicalSessionId) : ''
      if (bid) settledByItem.set(bid, (settledByItem.get(bid) || 0) + amt)
      else if (csid) settledByCs.set(csid, (settledByCs.get(csid) || 0) + amt)
      else {
        const dept = String(a.department || '')
        unassignedByDept.set(dept, (unassignedByDept.get(dept) || 0) + amt)
      }
    }
  }

  const lines = []
  for (const bi of items) {
    if (!isServiceBillingItem(bi)) continue
    const id = String(bi._id)
    const valueSyp = billingItemValueSyp(bi)
    const pay = payByItem.get(id) || null
    const applied = bi.status === 'paid' ? paymentAppliedSyp(pay) : 0
    const settled =
      (settledByItem.get(id) || 0) +
      (bi.clinicalSessionId ? settledByCs.get(String(bi.clinicalSessionId)) || 0 : 0)
    const paidSyp = Math.min(valueSyp, roundMoney(applied + settled))
    const csId = bi.clinicalSessionId ? String(bi.clinicalSessionId) : ''
    lines.push({
      kind: 'billing_item',
      id,
      department: String(bi.department || ''),
      label: String(bi.procedureLabel || '').trim(),
      /** تاريخ الخدمة: تاريخ الجلسة (تاريخ البند قد يصبح تاريخ الدفع بعد التحصيل) */
      serviceDate: sessionDateByClinicalSessionId.get(csId) || String(bi.businessDate || '').slice(0, 10),
      clinicalSessionId: csId || null,
      status: bi.status,
      valueSyp,
      paidSyp,
      remainingSyp: Math.max(0, valueSyp - paidSyp),
    })
  }

  /** تسديدات غير مخصصة لبند: تُوزَّع على أقدم البنود المفتوحة في نفس القسم */
  lines.sort((a, b) => (a.serviceDate < b.serviceDate ? -1 : a.serviceDate > b.serviceDate ? 1 : 0))
  for (const [dept, amtRaw] of unassignedByDept) {
    let left = amtRaw
    for (const l of lines) {
      if (!(left > 0)) break
      if (dept && l.department !== dept) continue
      const take = Math.min(left, l.remainingSyp)
      if (!(take > 0)) continue
      l.paidSyp += take
      l.remainingSyp -= take
      left -= take
    }
  }

  /** خطط التقويم: الجزء الذي لم يُرسل للتحصيل بعد هو مستحق على المريض (جلسات قادمة) */
  for (const c of orthodonticCases || []) {
    const plan = orthoPlanSyp(c)
    if (!(plan > 0)) continue
    const billed = (c.installments || []).reduce((a, inst) => a + orthoInstallmentDueSyp(inst), 0)
    const unbilled = Math.max(0, plan - billed)
    if (!(unbilled > 0)) continue
    const title = String(c.title || 'تقويم').trim() || 'تقويم'
    lines.push({
      kind: 'ortho_plan_unbilled',
      id: `ortho-plan-${String(c._id || '')}`,
      department: 'dental',
      label: `تقويم — ${title} (الجزء المتبقي من خطة العلاج)`,
      serviceDate: String(c.startedAt || '').slice(0, 10),
      clinicalSessionId: null,
      status: 'planned',
      valueSyp: unbilled,
      paidSyp: 0,
      remainingSyp: unbilled,
    })
  }

  const byDepartment = Object.fromEntries(
    DEPARTMENTS.map((d) => [d, { totalSyp: 0, paidSyp: 0, remainingSyp: 0, count: 0 }]),
  )
  const totals = { totalSyp: 0, paidSyp: 0, remainingSyp: 0 }
  for (const l of lines) {
    totals.totalSyp += l.valueSyp
    totals.paidSyp += l.paidSyp
    totals.remainingSyp += l.remainingSyp
    const b = byDepartment[l.department]
    if (b) {
      b.totalSyp += l.valueSyp
      b.paidSyp += l.paidSyp
      b.remainingSyp += l.remainingSyp
      b.count += 1
    }
  }

  /** سجل الدفعات: كل تحصيل استقبال + كل تسديد ذمة، بتاريخه */
  const itemById = new Map(items.map((x) => [String(x._id), x]))
  const paymentHistory = []
  for (const p of payments) {
    const bi = itemById.get(String(p.billingItemId))
    if (!bi || bi.isCreditTopUp === true) continue
    const amt = paymentAppliedSyp(p)
    const received = roundMoney(p.receivedAmountSyp ?? p.amountSyp)
    if (!(amt > 0) && !(received > 0)) continue
    paymentHistory.push({
      kind: 'billing_payment',
      id: String(p._id),
      date: ymdOf(p.receivedAt || p.createdAt),
      at: p.receivedAt ? new Date(p.receivedAt).toISOString() : null,
      department: String(bi.department || ''),
      label: String(bi.procedureLabel || '').trim(),
      appliedSyp: amt,
      receivedSyp: received,
      creditAppliedSyp: roundMoney(p.creditAppliedSyp),
      payCurrency: String(p.payCurrency || 'SYP'),
      receivedAmountUsd: Math.max(0, Number(p.receivedAmountUsd) || 0),
      paymentChannel: p.paymentChannel === 'bank' ? 'bank' : 'cash',
      billingItemId: String(bi._id),
    })
  }
  for (const ds of settlements) {
    const applied = roundMoney(ds.appliedToDebtSyp)
    if (!(applied > 0)) continue
    paymentHistory.push({
      kind: 'debt_settlement',
      id: String(ds._id),
      date: String(ds.businessDate || ymdOf(ds.receivedAt)).slice(0, 10),
      at: ds.receivedAt ? new Date(ds.receivedAt).toISOString() : null,
      department: (ds.departmentAllocations || []).map((a) => a.department).filter(Boolean).join('، '),
      label: 'تسديد ذمة',
      appliedSyp: applied,
      receivedSyp: roundMoney(ds.enteredSyp),
      creditAppliedSyp: 0,
      payCurrency: String(ds.payCurrency || 'SYP'),
      receivedAmountUsd: Math.max(0, Number(ds.receivedAmountUsd) || 0),
      paymentChannel: ds.paymentChannel === 'bank' ? 'bank' : 'cash',
      allocations: (ds.departmentAllocations || []).map((a) => ({
        department: String(a.department || ''),
        amountSyp: roundMoney(a.amountSyp),
        procedureLabel: String(a.procedureLabel || ''),
        billingItemId: a.billingItemId ? String(a.billingItemId) : null,
      })),
    })
  }
  paymentHistory.sort((a, b) => {
    const ka = a.at || a.date
    const kb = b.at || b.date
    return ka < kb ? 1 : ka > kb ? -1 : 0
  })

  return {
    totalSyp: roundMoney(totals.totalSyp),
    paidSyp: roundMoney(totals.paidSyp),
    remainingSyp: roundMoney(totals.remainingSyp),
    byDepartment,
    lines: lines.sort((a, b) => (a.serviceDate < b.serviceDate ? 1 : a.serviceDate > b.serviceDate ? -1 : 0)),
    paymentHistory,
  }
}

const ITEM_FIELDS =
  '_id patientId clinicalSessionId department procedureLabel listAmountDueSyp effectiveAmountDueSyp amountDueSyp currency businessDate status isCreditTopUp isPackagePrepaid packagePurchaseId paidAt'
const PAY_FIELDS =
  '_id billingItemId amountSyp receivedAmountSyp creditAppliedSyp settlementDeltaSyp payCurrency receivedAmountUsd paymentChannel receivedAt createdAt'
const SETTLEMENT_FIELDS =
  '_id patientId businessDate enteredSyp appliedToDebtSyp payCurrency receivedAmountUsd paymentChannel receivedAt departmentAllocations'

/**
 * تحميل الحساب المالي لعدة مرضى دفعة واحدة (4 استعلامات مهما كان عدد المرضى).
 * @returns {Promise<Map<string, ReturnType<typeof computePatientAccount> & { outstandingDebtSyp:number, outstandingDebtUsd:number, prepaidCreditSyp:number, prepaidCreditDentalSyp:number }>>}
 */
export async function loadPatientAccounts(patientIds, { withDetails = false } = {}) {
  const ids = [...new Set((patientIds || []).map((x) => String(x || '')).filter((x) => mongoose.Types.ObjectId.isValid(x)))]
  const out = new Map()
  if (!ids.length) return out
  const [items, settlements, patients] = await Promise.all([
    BillingItem.find({ patientId: { $in: ids }, status: { $ne: 'cancelled' } }).select(ITEM_FIELDS).lean(),
    PatientDebtSettlement.find({ patientId: { $in: ids } }).select(SETTLEMENT_FIELDS).lean(),
    Patient.find({ _id: { $in: ids } })
      .select(
        'outstandingDebtSyp outstandingDebtUsd prepaidCreditSyp prepaidCreditDentalSyp dentalChart.orthodonticCases.title dentalChart.orthodonticCases.startedAt dentalChart.orthodonticCases.totalCostSyp dentalChart.orthodonticCases.totalCostUsd dentalChart.orthodonticCases.costUsdSypRate dentalChart.orthodonticCases.installments.amountSyp dentalChart.orthodonticCases.installments.amountUsd dentalChart.orthodonticCases.installments.costUsdSypRate dentalChart.orthodonticCases._id',
      )
      .lean(),
  ])
  const itemIds = items.map((x) => x._id)
  const csIds = items.map((x) => x.clinicalSessionId).filter(Boolean)
  const [payments, sessions] = await Promise.all([
    itemIds.length ? BillingPayment.find({ billingItemId: { $in: itemIds } }).select(PAY_FIELDS).lean() : [],
    withDetails && csIds.length
      ? (await import('../models/ClinicalSession.js')).ClinicalSession.find({ _id: { $in: csIds } })
          .select('_id businessDate')
          .lean()
      : [],
  ])
  const sessionDateByClinicalSessionId = new Map(sessions.map((s) => [String(s._id), String(s.businessDate || '')]))

  const itemsByPatient = new Map()
  for (const it of items) {
    const k = String(it.patientId)
    if (!itemsByPatient.has(k)) itemsByPatient.set(k, [])
    itemsByPatient.get(k).push(it)
  }
  const itemPatient = new Map(items.map((it) => [String(it._id), String(it.patientId)]))
  const paysByPatient = new Map()
  for (const p of payments) {
    const k = itemPatient.get(String(p.billingItemId))
    if (!k) continue
    if (!paysByPatient.has(k)) paysByPatient.set(k, [])
    paysByPatient.get(k).push(p)
  }
  const settlementsByPatient = new Map()
  for (const s of settlements) {
    const k = String(s.patientId)
    if (!settlementsByPatient.has(k)) settlementsByPatient.set(k, [])
    settlementsByPatient.get(k).push(s)
  }
  const patientById = new Map(patients.map((p) => [String(p._id), p]))

  for (const id of ids) {
    const p = patientById.get(id)
    const acc = computePatientAccount({
      items: itemsByPatient.get(id) || [],
      payments: paysByPatient.get(id) || [],
      settlements: settlementsByPatient.get(id) || [],
      orthodonticCases: p?.dentalChart?.orthodonticCases || [],
      sessionDateByClinicalSessionId,
    })
    out.set(id, {
      ...acc,
      ...(withDetails ? {} : { lines: undefined, paymentHistory: undefined }),
      outstandingDebtSyp: roundMoney(p?.outstandingDebtSyp),
      outstandingDebtUsd: Math.max(0, Number(p?.outstandingDebtUsd) || 0),
      prepaidCreditSyp: roundMoney(p?.prepaidCreditSyp),
      prepaidCreditDentalSyp: roundMoney(p?.prepaidCreditDentalSyp),
    })
  }
  return out
}

/** ملخص مختصر للعرض بجانب اسم المريض */
export function accountBrief(acc) {
  if (!acc) return null
  return {
    totalSyp: acc.totalSyp,
    paidSyp: acc.paidSyp,
    remainingSyp: acc.remainingSyp,
    outstandingDebtUsd: acc.outstandingDebtUsd || 0,
    prepaidCreditSyp: (acc.prepaidCreditSyp || 0) + (acc.prepaidCreditDentalSyp || 0),
  }
}
