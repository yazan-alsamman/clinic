/**
 * تقارير وإحصائيات قسم البشرة.
 *
 * لكل جلسة بشرة (ClinicalSession بقسم skin):
 *   قيمة الخدمة = قيمة بند التحصيل بعد الخصم (جلسة بلا بند = مجانية، بند ملغى = لا قيمة)
 *   المدفوع     = ما طُبّق من تحصيل الاستقبال (نقد + رصيد إضافي) + تسديدات الذمم المخصصة لها
 *   المتبقي     = القيمة − المدفوع
 *
 * الفصل بين المستحق والمحصّل (طلب د. الياس):
 *   - Total Service Value  = مجموع قيم جلسات الفترة
 *   - Total Collected      = ما سُدّد من تلك الجلسات (حتى الآن)
 *   - Total Outstanding    = الفرق
 *   - إضافة: «المقبوض نقداً خلال الفترة» = كل ما استُلم لقسم البشرة بتاريخ داخل الفترة
 *     (يشمل تسديد ذمم جلسات قديمة) — رقم الكاش، لا يُخلط بقيمة الخدمات.
 */
import mongoose from 'mongoose'
import { BillingItem } from '../models/BillingItem.js'
import { BillingPayment } from '../models/BillingPayment.js'
import { ClinicalSession } from '../models/ClinicalSession.js'
import { Patient } from '../models/Patient.js'
import { PatientDebtSettlement } from '../models/PatientDebtSettlement.js'
import { billingItemValueSyp, paymentAppliedSyp } from './patientFinancialSummary.js'

const YMD = /^\d{4}-\d{2}-\d{2}$/

function roundMoney(n) {
  const v = Math.round(Number(n) || 0)
  return Object.is(v, -0) ? 0 : v
}

function ymdLocal(d) {
  if (!d) return ''
  const x = d instanceof Date ? d : new Date(d)
  if (Number.isNaN(x.getTime())) return ''
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(y, m - 1, d + n)
  return ymdLocal(dt)
}

/**
 * نطاق الفترة: today | last7 | last30 | this_month | last_month | custom(from,to)
 * التواريخ بصيغة YYYY-MM-DD (يوم العمل المحلي).
 */
export function resolveSkinPeriod({ period = 'this_month', from = '', to = '', today = ymdLocal(new Date()) } = {}) {
  const p = String(period || 'this_month')
  if (p === 'today') return { period: p, from: today, to: today }
  if (p === 'last7') return { period: p, from: addDays(today, -6), to: today }
  if (p === 'last30') return { period: p, from: addDays(today, -29), to: today }
  if (p === 'last_month') {
    const [y, m] = today.split('-').map(Number)
    const first = ymdLocal(new Date(y, m - 2, 1))
    const last = ymdLocal(new Date(y, m - 1, 0))
    return { period: p, from: first, to: last }
  }
  if (p === 'custom') {
    let f = String(from || '').slice(0, 10)
    let t = String(to || '').slice(0, 10)
    if (!YMD.test(f) || !YMD.test(t)) {
      const err = new Error('حدد تاريخ البداية والنهاية للفترة المخصصة')
      err.status = 400
      throw err
    }
    if (f > t) [f, t] = [t, f]
    return { period: p, from: f, to: t }
  }
  const [y, m] = today.split('-').map(Number)
  return { period: 'this_month', from: ymdLocal(new Date(y, m - 1, 1)), to: today }
}

/**
 * يبني صفوف الجلسات (دالة صرفة).
 * @param {{ sessions:any[], items:any[], payments:any[], settlements:any[] }} data
 */
export function buildSkinSessionRows({ sessions = [], items = [], payments = [], settlements = [] }) {
  const itemByCs = new Map()
  const itemById = new Map()
  for (const bi of items) {
    if (bi.clinicalSessionId) itemByCs.set(String(bi.clinicalSessionId), bi)
    itemById.set(String(bi._id), bi)
  }
  const payByItem = new Map(payments.map((p) => [String(p.billingItemId), p]))
  const settledByItem = new Map()
  const settledByCs = new Map()
  const unassignedByPatient = new Map()
  const settlementPaysByItem = new Map()
  for (const ds of settlements) {
    for (const a of ds.departmentAllocations || []) {
      if (String(a.department || '') !== 'skin') continue
      const amt = roundMoney(a.amountSyp)
      if (!(amt > 0)) continue
      const bid = a.billingItemId ? String(a.billingItemId) : ''
      const csid = a.clinicalSessionId ? String(a.clinicalSessionId) : ''
      const pay = {
        kind: 'debt_settlement',
        date: String(ds.businessDate || ymdLocal(ds.receivedAt)).slice(0, 10),
        amountSyp: amt,
      }
      if (bid) {
        settledByItem.set(bid, (settledByItem.get(bid) || 0) + amt)
        if (!settlementPaysByItem.has(bid)) settlementPaysByItem.set(bid, [])
        settlementPaysByItem.get(bid).push(pay)
      } else if (csid) {
        settledByCs.set(csid, (settledByCs.get(csid) || 0) + amt)
        const bi = itemByCs.get(csid)
        if (bi) {
          const k = String(bi._id)
          if (!settlementPaysByItem.has(k)) settlementPaysByItem.set(k, [])
          settlementPaysByItem.get(k).push(pay)
        }
      } else {
        const pid = String(ds.patientId)
        if (!unassignedByPatient.has(pid)) unassignedByPatient.set(pid, [])
        unassignedByPatient.get(pid).push(pay)
      }
    }
  }

  const rows = sessions.map((cs) => {
    const csId = String(cs._id)
    const bi = (cs.billingItemId && itemById.get(String(cs.billingItemId))) || itemByCs.get(csId) || null
    const cancelled = bi?.status === 'cancelled'
    const prepaid = bi?.isPackagePrepaid === true
    const valueSyp = bi && !cancelled && !prepaid ? billingItemValueSyp(bi) : 0
    const pay = bi ? payByItem.get(String(bi._id)) : null
    const applied = bi && bi.status === 'paid' ? paymentAppliedSyp(pay) : 0
    const settled = bi ? (settledByItem.get(String(bi._id)) || 0) + (settledByCs.get(csId) || 0) : 0
    const paidSyp = Math.min(valueSyp, roundMoney(applied + settled))
    const paymentsList = []
    if (pay && applied > 0) {
      paymentsList.push({
        kind: 'billing_payment',
        date: ymdLocal(pay.receivedAt || pay.createdAt),
        amountSyp: applied,
        receivedSyp: roundMoney(pay.receivedAmountSyp ?? pay.amountSyp),
        paymentChannel: pay.paymentChannel === 'bank' ? 'bank' : 'cash',
      })
    }
    if (bi) paymentsList.push(...(settlementPaysByItem.get(String(bi._id)) || []))
    return {
      id: csId,
      patientId: String(cs.patientId),
      sessionDate: String(cs.businessDate || '').slice(0, 10),
      service: String(cs.procedureDescription || bi?.procedureLabel || '').trim() || 'خدمة بشرة',
      notes: String(cs.notes || ''),
      billingItemId: bi ? String(bi._id) : null,
      status: !bi ? 'free' : cancelled ? 'cancelled' : bi.status,
      listPriceSyp: bi ? roundMoney(bi.listAmountDueSyp || bi.amountDueSyp) : roundMoney(cs.sessionFeeSyp),
      discountPercent: bi ? Number(bi.discountPercent) || 0 : 0,
      valueSyp,
      paidSyp,
      remainingSyp: Math.max(0, valueSyp - paidSyp),
      payments: paymentsList,
    }
  })

  /** تسديد ذمة بشرة غير مخصص لجلسة: يُوزَّع على أقدم جلسات المريض المفتوحة */
  const byPatientSorted = new Map()
  for (const r of rows) {
    if (!byPatientSorted.has(r.patientId)) byPatientSorted.set(r.patientId, [])
    byPatientSorted.get(r.patientId).push(r)
  }
  for (const [pid, pays] of unassignedByPatient) {
    const list = (byPatientSorted.get(pid) || []).sort((a, b) => (a.sessionDate < b.sessionDate ? -1 : 1))
    for (const pay of pays) {
      let left = pay.amountSyp
      for (const r of list) {
        if (!(left > 0)) break
        const take = Math.min(left, r.remainingSyp)
        if (!(take > 0)) continue
        r.paidSyp += take
        r.remainingSyp -= take
        r.payments.push({ ...pay, amountSyp: take })
        left -= take
      }
    }
  }
  return rows
}

/** إحصائيات القسم من صفوف الجلسات (دالة صرفة) */
export function summarizeSkinRows(rows, { patientsById = new Map(), cashCollectedInPeriodSyp = 0 } = {}) {
  const valid = rows.filter((r) => r.status !== 'cancelled')
  const byPatient = new Map()
  const byService = new Map()
  for (const r of valid) {
    if (!byPatient.has(r.patientId)) {
      const p = patientsById.get(r.patientId)
      byPatient.set(r.patientId, {
        patientId: r.patientId,
        patientName: String(p?.name || '').trim() || '—',
        fileNumber: String(p?.fileNumber || '').trim(),
        sessions: 0,
        totalSyp: 0,
        paidSyp: 0,
        remainingSyp: 0,
        lastSessionDate: '',
      })
    }
    const pr = byPatient.get(r.patientId)
    pr.sessions += 1
    pr.totalSyp += r.valueSyp
    pr.paidSyp += r.paidSyp
    pr.remainingSyp += r.remainingSyp
    if (r.sessionDate > pr.lastSessionDate) pr.lastSessionDate = r.sessionDate
    if (!byService.has(r.service)) byService.set(r.service, { service: r.service, sessions: 0, totalSyp: 0, paidSyp: 0, patients: new Set() })
    const sv = byService.get(r.service)
    sv.sessions += 1
    sv.totalSyp += r.valueSyp
    sv.paidSyp += r.paidSyp
    sv.patients.add(r.patientId)
  }
  const patients = [...byPatient.values()].sort(
    (a, b) => b.remainingSyp - a.remainingSyp || b.sessions - a.sessions || a.patientName.localeCompare(b.patientName, 'ar'),
  )
  const services = [...byService.values()]
    .map((s) => ({ service: s.service, sessions: s.sessions, patientCount: s.patients.size, totalSyp: s.totalSyp, paidSyp: s.paidSyp }))
    .sort((a, b) => b.sessions - a.sessions || b.totalSyp - a.totalSyp)
  const totalServiceValueSyp = valid.reduce((a, r) => a + r.valueSyp, 0)
  const totalCollectedSyp = valid.reduce((a, r) => a + r.paidSyp, 0)
  return {
    totals: {
      sessionCount: valid.length,
      patientCount: patients.length,
      totalServiceValueSyp,
      totalCollectedSyp,
      totalOutstandingSyp: valid.reduce((a, r) => a + r.remainingSyp, 0),
      cashCollectedInPeriodSyp: roundMoney(cashCollectedInPeriodSyp),
      freeSessionCount: valid.filter((r) => r.status === 'free').length,
      averageSessionValueSyp: valid.length ? roundMoney(totalServiceValueSyp / valid.length) : 0,
    },
    patients,
    services,
  }
}

async function loadSkinFinanceFor(sessions) {
  const csIds = sessions.map((s) => s._id)
  const patientIds = [...new Set(sessions.map((s) => String(s.patientId)))]
  const [items, settlements] = await Promise.all([
    csIds.length
      ? BillingItem.find({ clinicalSessionId: { $in: csIds } })
          .select('_id clinicalSessionId patientId department procedureLabel listAmountDueSyp discountPercent effectiveAmountDueSyp amountDueSyp status isPackagePrepaid paymentId')
          .lean()
      : [],
    patientIds.length
      ? PatientDebtSettlement.find({ patientId: { $in: patientIds }, 'departmentAllocations.department': 'skin' })
          .select('_id patientId businessDate receivedAt departmentAllocations')
          .lean()
      : [],
  ])
  const payments = items.length
    ? await BillingPayment.find({ billingItemId: { $in: items.map((x) => x._id) } })
        .select('_id billingItemId amountSyp receivedAmountSyp creditAppliedSyp paymentChannel receivedAt createdAt')
        .lean()
    : []
  return { items, payments, settlements }
}

const SESSION_FIELDS = '_id patientId businessDate procedureDescription sessionFeeSyp billingItemId notes'

/** المقبوض فعلياً لقسم البشرة بتواريخ داخل الفترة (تحصيل الاستقبال + تسديد الذمم) */
async function skinCashCollectedInRange(from, to) {
  const [y1, m1, d1] = from.split('-').map(Number)
  const [y2, m2, d2] = to.split('-').map(Number)
  const start = new Date(y1, m1 - 1, d1)
  const end = new Date(y2, m2 - 1, d2 + 1)
  const pays = await BillingPayment.aggregate([
    { $match: { receivedAt: { $gte: start, $lt: end } } },
    { $lookup: { from: BillingItem.collection.name, localField: 'billingItemId', foreignField: '_id', as: 'bi' } },
    { $unwind: '$bi' },
    { $match: { 'bi.department': 'skin', 'bi.isCreditTopUp': { $ne: true } } },
    { $group: { _id: null, cash: { $sum: '$amountSyp' }, credit: { $sum: '$creditAppliedSyp' } } },
  ])
  const settled = await PatientDebtSettlement.aggregate([
    { $match: { businessDate: { $gte: from, $lte: to } } },
    { $unwind: '$departmentAllocations' },
    { $match: { 'departmentAllocations.department': 'skin' } },
    { $group: { _id: null, total: { $sum: '$departmentAllocations.amountSyp' } } },
  ])
  return roundMoney((pays[0]?.cash || 0) + (pays[0]?.credit || 0) + (settled[0]?.total || 0))
}

/** لوحة قسم البشرة لفترة */
export async function buildSkinDashboard({ from, to }) {
  const sessions = await ClinicalSession.find({ department: 'skin', businessDate: { $gte: from, $lte: to } })
    .select(SESSION_FIELDS)
    .lean()
  const [{ items, payments, settlements }, cashCollectedInPeriodSyp] = await Promise.all([
    loadSkinFinanceFor(sessions),
    skinCashCollectedInRange(from, to),
  ])
  const patientIds = [...new Set(sessions.map((s) => String(s.patientId)))]
  const patients = patientIds.length
    ? await Patient.find({ _id: { $in: patientIds } }).select('_id name fileNumber').lean()
    : []
  const rows = buildSkinSessionRows({ sessions, items, payments, settlements })
  const summary = summarizeSkinRows(rows, {
    patientsById: new Map(patients.map((p) => [String(p._id), p])),
    cashCollectedInPeriodSyp,
  })
  return { from, to, ...summary }
}

/** كل جلسات البشرة لمريض واحد (اختيارياً ضمن فترة) مع الإجماليات */
export async function buildPatientSkinHistory(patientId, { from = '', to = '' } = {}) {
  if (!mongoose.Types.ObjectId.isValid(String(patientId))) {
    const err = new Error('معرّف غير صالح')
    err.status = 400
    throw err
  }
  const q = { patientId, department: 'skin' }
  if (YMD.test(from) && YMD.test(to)) q.businessDate = { $gte: from, $lte: to }
  const sessions = await ClinicalSession.find(q).select(SESSION_FIELDS).sort({ businessDate: -1 }).lean()
  const { items, payments, settlements } = await loadSkinFinanceFor(sessions)
  const rows = buildSkinSessionRows({ sessions, items, payments, settlements }).sort((a, b) =>
    a.sessionDate < b.sessionDate ? 1 : a.sessionDate > b.sessionDate ? -1 : 0,
  )
  const summary = summarizeSkinRows(rows)
  const paymentHistory = rows
    .flatMap((r) => r.payments.map((p) => ({ ...p, sessionId: r.id, sessionDate: r.sessionDate, service: r.service })))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  return { patientId: String(patientId), sessions: rows, totals: summary.totals, services: summary.services, paymentHistory }
}
