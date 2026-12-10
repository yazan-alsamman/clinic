import mongoose from 'mongoose'
import { Patient } from '../models/Patient.js'
import { User } from '../models/User.js'
import {
  DENTAL_ELIAS_DISPLAY_NAME,
  DENTAL_ELIAS_PROVIDER_KEY,
  DENTAL_ELIAS_VIRTUAL_ID,
  isEliasProviderRef,
} from './dentalDoctorConstants.js'
import {
  dentalSharePercentFor,
  loadDoctorShareContext,
  namedDentalPercent,
} from './doctorShareSettings.js'
import {
  loadDentalSettlementPaidMaps,
  settlementPaidForDentalTreatment,
} from './dentalChartBilling.js'
import { generalTreatmentCommissionEntries, isCashSessionRule } from './generalProcedureSessions.js'
import { isOrthoSessionRule, orthoCaseCommissionEntries, orthoDoctorRatio } from './orthoSessions.js'

/**
 * نسبة عمولة الإجراءات العامة (قاعدة الجلسات) = نسبة الطبيب نفسه من إعدادات الحصص.
 * الإجراء العام لا يُقسّم على ثلاثة إطلاقاً (حتى لمريض لديه تقويم) — التقسيم الثلاثي لجلسات التقويم فقط.
 */
export function generalCashShareRatio({ sharePercent = 0 } = {}) {
  return Math.max(0, Math.min(100, Number(sharePercent) || 0)) / 100
}

/** نسبة طبيب إجراء عام من إعدادات الحصص (د. الياس على نسبته الخاصة) */
export function generalTreatmentSharePercent(tr, ctx) {
  const uid = tr?.providerUserId ? String(tr.providerUserId) : ''
  const name = String(tr?.doctorName || '').trim()
  const isElias = isEliasProviderRef({ providerUserId: uid || tr?.providerUserId, providerKey: tr?.providerKey, doctorName: name })
  return dentalSharePercentFor({ isElias, userId: uid, name }, ctx)
}

/**
 * حصة الطبيب = (أساس القاعدة القديمة × نسبته) + (صافي الإجراءات العامة المحصّل × نسبته)
 *            + (صافي جلسات التقويم × نسبة التقسيم الثلاثي) — كل جزء يُقرّب مرة واحدة.
 */
export function combinedShareSyp({
  accrualBaseSyp = 0,
  sharePercent = 0,
  cashBaseSyp = 0,
  cashRatio = 0,
  orthoBaseSyp = 0,
  orthoRatio = 0,
}) {
  const accrual = Math.round(((Number(accrualBaseSyp) || 0) * (Number(sharePercent) || 0)) / 100)
  const cash = Math.round((Number(cashBaseSyp) || 0) * (Number(cashRatio) || 0))
  const ortho = Math.round((Number(orthoBaseSyp) || 0) * (Number(orthoRatio) || 0))
  const v = accrual + cash + ortho
  return Object.is(v, -0) ? 0 : v
}

/** المخابر المرتبطة بإجراء عام بقاعدة الجلسات */
function cashRuleLinkedLab(lab, cashRuleIds) {
  const link = lab?.linkedGeneralTreatmentId ? String(lab.linkedGeneralTreatmentId) : ''
  return Boolean(link && cashRuleIds.has(link))
}

function cashRuleIdSet(chart) {
  const out = new Set()
  for (const tr of chart?.generalTreatments || []) {
    if (tr?._id && isCashSessionRule(tr)) out.add(String(tr._id))
  }
  return out
}

function roundMoney(n) {
  return Math.round(Number(n) || 0)
}

/** تكلفة المخبر المكافئة بالليرة = ل.س + دولار×سعر الصرف */
export function labEffectiveAmountSyp(lab) {
  const syp = roundMoney(lab?.amountSyp)
  const usd = Math.max(0, Number(lab?.amountUsd) || 0)
  const rate = Math.max(0, Number(lab?.usdSypRate) || 0)
  const fromUsd = usd > 0 && rate > 0 ? roundMoney(usd * rate) : 0
  return syp + fromUsd
}

function inRange(ymd, from, to) {
  const d = String(ymd || '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  return d >= from && d <= to
}

export function providerNameMatchesAyham(name) {
  const raw = String(name || '').trim()
  const s = raw.toLowerCase()
  return /ايهم|أيهم|ayham|aiham/.test(raw) || s.includes('ayham')
}

export function providerNameMatchesIyad(name) {
  const raw = String(name || '').trim()
  const s = raw.toLowerCase()
  return /اياد|إياد|iyad|eyad|iad/.test(raw) || s.includes('iyad') || s.includes('eyad')
}

export function providerNameMatchesOmar(name) {
  const raw = String(name || '').trim()
  const s = raw.toLowerCase()
  return /عمر|omar|omer/.test(raw) || s.includes('omar')
}

const DENTAL_CHART_PATIENT_FILTER = {
  $or: [
    { 'dentalChart.teeth.0': { $exists: true } },
    { 'dentalChart.generalTreatments.0': { $exists: true } },
    { 'dentalChart.generalLabWorks.0': { $exists: true } },
    { 'dentalChart.orthodonticCases.0': { $exists: true } },
    { departments: 'dental' },
  ],
}

function treatmentHasAccountContent(tr) {
  const cost = treatmentCostSyp(tr)
  const paid = treatmentPaidSyp(tr)
  const desc = String(tr.procedureDescription || '').trim()
  const hasDoctor =
    Boolean(tr.providerUserId) ||
    Boolean(String(tr.providerKey || '').trim()) ||
    Boolean(String(tr.doctorName || '').trim())
  return {
    cost,
    paid,
    desc,
    include: cost > 0 || Boolean(desc) || hasDoctor || paid > 0,
  }
}

function generalProcedureLabel(desc) {
  const d = String(desc || '').trim()
  if (!d) return 'إجراء عام'
  if (/^إجراء عام/.test(d)) return d
  return `إجراء عام — ${d}`
}

function orthoInstallmentAsTreatment(orthoCase, inst) {
  const title = String(orthoCase?.title || 'تقويم').trim() || 'تقويم'
  const note = String(inst?.note || '').trim()
  return {
    _id: inst?._id,
    procedureDescription: note ? `تقويم — ${title} — ${note}` : `تقويم — ${title}`,
    totalCostSyp: roundMoney(inst?.amountSyp),
    totalCostUsd: Math.max(0, Number(inst?.amountUsd) || 0),
    costUsdSypRate: Math.max(0, Number(inst?.costUsdSypRate) || 0),
    doctorName: String(orthoCase?.doctorName || '').trim(),
    providerUserId: orthoCase?.providerUserId || null,
    providerKey: String(orthoCase?.providerKey || '').trim(),
    businessDate: String(inst?.businessDate || '').trim().slice(0, 10),
    payments: Array.isArray(inst?.payments) ? inst.payments : [],
    billingItemId: inst?.billingItemId || null,
    clinicalSessionId: inst?.clinicalSessionId || null,
  }
}

/** تكلفة مستلزم التقويم بالليرة = ل.س + دولار×سعر الصرف */
function orthoSupplyCostSyp(s) {
  const rate = Math.max(0, Number(s?.costUsdSypRate) || 0)
  const usdPart = Math.max(0, Number(s?.amountUsd) || 0)
  return (
    roundMoney(s?.amountSyp) + (usdPart > 0 && rate > 0 ? roundMoney(usdPart * rate) : 0)
  )
}

/** إجمالي خطة التقويم بالليرة (ل.س + دولار×سعر صرف الحالة) */
function orthoCasePlanCostSyp(orthoCase) {
  return treatmentCostSyp({
    totalCostSyp: orthoCase?.totalCostSyp,
    totalCostUsd: orthoCase?.totalCostUsd,
    costUsdSypRate: orthoCase?.costUsdSypRate,
  })
}

/** تاريخ احتساب خطة التقويم للطبيب: تاريخ بدء الحالة، وإلا أول قسط */
function orthoCasePlanBusinessDate(orthoCase) {
  const started = String(orthoCase?.startedAt || '').trim().slice(0, 10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(started)) return started
  for (const inst of orthoCase?.installments || []) {
    const bd = String(inst?.businessDate || '').trim().slice(0, 10)
    if (/^\d{4}-\d{2}-\d{2}$/.test(bd)) return bd
  }
  return ''
}

/** تاريخ المستلزم: تاريخه المُدخل، وإلا تاريخ بدء الحالة */
function orthoSupplyBusinessDate(orthoCase, s) {
  let bd = String(s?.businessDate || '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bd)) {
    bd = String(orthoCase?.startedAt || '').trim().slice(0, 10)
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(bd) ? bd : ''
}

function emptyDoctorBucket({ isElias, uid, name }) {
  return {
    userId: isElias ? null : uid || null,
    providerKey: isElias ? DENTAL_ELIAS_PROVIDER_KEY : '',
    name: isElias ? DENTAL_ELIAS_DISPLAY_NAME : name || '—',
    proceduresSyp: 0,
    /** مخابر / تخدير عام / مستلزمات مرتبطة بالطبيب — تُطرح قبل النسبة */
    labsSyp: 0,
    shareSyp: 0,
    noShare: isElias,
    /** إجراءات عامة بقاعدة الجلسات (المحصّل − المستهلكات) × نسبة الطبيب */
    cashRuleProceduresSyp: 0,
    cashRuleLabsSyp: 0,
    cashRuleCollectedSyp: 0,
    cashRuleConsumablesSyp: 0,
    /** جلسات التقويم (قاعدة الجلسات): المحصّل ومستلزمات الجلسات — تقسيم ثلاثي */
    orthoRuleCollectedSyp: 0,
    orthoRuleSuppliesSyp: 0,
  }
}

function ensureDoctorBucket(byDoctor, { isElias, uid, name }) {
  const key = isElias ? DENTAL_ELIAS_PROVIDER_KEY : uid || name || '—'
  const prev = byDoctor.get(key) || emptyDoctorBucket({ isElias, uid, name })
  prev.name = isElias ? DENTAL_ELIAS_DISPLAY_NAME : name || prev.name
  if (uid && !isElias) prev.userId = uid
  byDoctor.set(key, prev)
  return prev
}

/**
 * يجمع إيرادات مخطط الأسنان وحصص الأطباء والمخابر ضمن نطاق التاريخ.
 * نسبة الطبيب = (إجراءاته − مخابره/مواده) × نسبته.
 * د. الياس من إعداد النسبة الافتراضية الخاص به (قد تكون 0).
 */
export async function summarizeDentalChartFinance({ from, to }) {
  const patients = await Patient.find(DENTAL_CHART_PATIENT_FILTER)
    .select('dentalChart name')
    .lean()

  const ctx = await loadDoctorShareContext()
  const userById = new Map(
    ctx.users
      .filter((u) => u.role === 'dental_branch')
      .map((u) => [String(u._id), String(u.name || '').trim()]),
  )
  const dentalDefault = ctx.settings.departmentDefaults.dental

  let totalRevenueSyp = 0
  let labWorksTotalSyp = 0
  let eliasProceduresSyp = 0
  let eliasLabWorksSyp = 0
  let ayhamProceduresSyp = 0
  let ayhamLabsSyp = 0
  let iyadProceduresSyp = 0
  let iyadLabsSyp = 0
  let omarProceduresSyp = 0
  let omarLabsSyp = 0
  let otherProceduresSyp = 0
  let otherLabsSyp = 0
  let generalConsumablesTotalSyp = 0
  const byDoctor = new Map()
  /** مجاميع قاعدة الجلسات لكل مجموعة طبيب مسمّاة (لا تدخل أساس القاعدة القديمة) */
  const cashNamed = Object.fromEntries(
    ['elias', 'ayham', 'iyad', 'omar', 'other'].map((k) => [
      k,
      { proceduresSyp: 0, labsSyp: 0, collectedSyp: 0, consumablesSyp: 0, orthoCollectedSyp: 0, orthoSuppliesSyp: 0 },
    ]),
  )
  function namedGroup(isElias, matchName) {
    if (isElias) return 'elias'
    if (providerNameMatchesAyham(matchName)) return 'ayham'
    if (providerNameMatchesIyad(matchName)) return 'iyad'
    if (providerNameMatchesOmar(matchName)) return 'omar'
    return 'other'
  }

  function bumpNamedProcedures(amt, isElias, matchName) {
    if (!(amt > 0)) return
    if (isElias) eliasProceduresSyp += amt
    else if (providerNameMatchesAyham(matchName)) ayhamProceduresSyp += amt
    else if (providerNameMatchesIyad(matchName)) iyadProceduresSyp += amt
    else if (providerNameMatchesOmar(matchName)) omarProceduresSyp += amt
    else otherProceduresSyp += amt
  }

  function bumpNamedLabs(amt, isElias, matchName) {
    if (!(amt > 0)) return
    if (isElias) eliasLabWorksSyp += amt
    else if (providerNameMatchesAyham(matchName)) ayhamLabsSyp += amt
    else if (providerNameMatchesIyad(matchName)) iyadLabsSyp += amt
    else if (providerNameMatchesOmar(matchName)) omarLabsSyp += amt
    else otherLabsSyp += amt
  }

  function addDoctorProcedure({ isElias, uid, name, matchName, cost }) {
    if (!(cost > 0)) return
    const bucket = ensureDoctorBucket(byDoctor, { isElias, uid, name })
    bucket.proceduresSyp += cost
    bumpNamedProcedures(cost, isElias, matchName)
  }

  function addDoctorLab({ isElias, uid, name, matchName, amt }) {
    if (!(amt > 0)) return
    labWorksTotalSyp += amt
    const bucket = ensureDoctorBucket(byDoctor, { isElias, uid, name })
    bucket.labsSyp += amt
    bumpNamedLabs(amt, isElias, matchName || name)
  }

  for (const p of patients) {
    for (const tooth of p.dentalChart?.teeth || []) {
      const toothTreatmentsInRange = []

      for (const tr of tooth.treatments || []) {
        const rate = Math.max(0, Number(tr.costUsdSypRate) || 0)
        const usdPart = Math.max(0, Number(tr.totalCostUsd) || 0)
        const cost =
          roundMoney(tr.totalCostSyp) + (usdPart > 0 && rate > 0 ? roundMoney(usdPart * rate) : 0)
        if (
          !(cost > 0) &&
          !String(tr.procedureDescription || '').trim() &&
          !String(tr.doctorName || '').trim() &&
          !tr.providerUserId &&
          !tr.providerKey
        ) {
          continue
        }
        let bd = String(tr.businessDate || '').trim().slice(0, 10)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(bd)) {
          const firstPay = (tr.payments || []).find((x) =>
            /^\d{4}-\d{2}-\d{2}$/.test(String(x.paidAt || '').slice(0, 10)),
          )
          bd = firstPay ? String(firstPay.paidAt).slice(0, 10) : ''
        }
        if (bd && !inRange(bd, from, to)) continue
        if (!bd) continue

        const uid = tr.providerUserId ? String(tr.providerUserId) : ''
        const name = String(tr.doctorName || userById.get(uid) || '').trim()
        const matchName = name || userById.get(uid) || ''
        const isElias = isEliasProviderRef({
          providerUserId: uid || tr.providerUserId,
          providerKey: tr.providerKey,
          doctorName: matchName,
        })

        if (cost > 0) totalRevenueSyp += cost
        addDoctorProcedure({ isElias, uid, name, matchName, cost })
        toothTreatmentsInRange.push({ cost, isElias, name: matchName, uid })

        const gaAmt = generalAnesthesiaCostSyp(tr)
        if (gaAmt > 0) {
          addDoctorLab({ isElias, uid, name, matchName, amt: gaAmt })
        }
      }

      for (const lab of tooth.labWorks || []) {
        const amt = labEffectiveAmountSyp(lab)
        if (!(amt > 0)) continue
        let bd = String(lab.businessDate || '').trim().slice(0, 10)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(bd)) continue
        if (!inRange(bd, from, to)) continue

        const labUid = lab.providerUserId ? String(lab.providerUserId) : ''
        const labName = String(lab.doctorName || userById.get(labUid) || '').trim()
        let labIsElias = isEliasProviderRef({
          providerUserId: labUid || lab.providerUserId,
          providerKey: lab.providerKey,
          doctorName: labName,
        })
        let matchName = labName || userById.get(labUid) || ''
        let uid = labUid

        /** إن لم يُربط المخبر بطبيب: يُنسب لد. الياس إذا كانت إجراءات هذا السن في النطاق له فقط */
        if (!labIsElias && !labUid && !String(lab.providerKey || '').trim() && !labName) {
          const withCost = toothTreatmentsInRange.filter((t) => t.cost > 0)
          if (withCost.length > 0 && withCost.every((t) => t.isElias)) {
            labIsElias = true
            matchName = DENTAL_ELIAS_DISPLAY_NAME
          } else if (withCost.length === 1) {
            labIsElias = withCost[0].isElias
            matchName = withCost[0].name
            uid = withCost[0].uid || ''
          }
        }

        addDoctorLab({
          isElias: labIsElias,
          uid,
          name: labIsElias ? DENTAL_ELIAS_DISPLAY_NAME : labName || matchName,
          matchName,
          amt,
        })
      }
    }

    for (const tr of p.dentalChart?.generalTreatments || []) {
      const rate = Math.max(0, Number(tr.costUsdSypRate) || 0)
      const usdPart = Math.max(0, Number(tr.totalCostUsd) || 0)
      const cost =
        roundMoney(tr.totalCostSyp) + (usdPart > 0 && rate > 0 ? roundMoney(usdPart * rate) : 0)
      const gaAmtEarly = generalAnesthesiaCostSyp(tr)
      if (
        !(cost > 0) &&
        !(gaAmtEarly > 0) &&
        !String(tr.procedureDescription || '').trim() &&
        !String(tr.doctorName || '').trim() &&
        !tr.providerUserId &&
        !tr.providerKey
      ) {
        continue
      }
      let bd = String(tr.businessDate || '').trim().slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bd)) {
        const firstPay = (tr.payments || []).find((x) =>
          /^\d{4}-\d{2}-\d{2}$/.test(String(x.paidAt || '').slice(0, 10)),
        )
        bd = firstPay ? String(firstPay.paidAt).slice(0, 10) : ''
      }
      if (bd && !inRange(bd, from, to)) continue
      if (!bd) continue

      const uid = tr.providerUserId ? String(tr.providerUserId) : ''
      const name = String(tr.doctorName || userById.get(uid) || '').trim()
      const matchName = name || userById.get(uid) || ''
      const isElias = isEliasProviderRef({
        providerUserId: uid || tr.providerUserId,
        providerKey: tr.providerKey,
        doctorName: matchName,
      })

      if (cost > 0) totalRevenueSyp += cost
      addDoctorProcedure({ isElias, uid, name, matchName, cost })

      const cashRule = isCashSessionRule(tr)
      const group = namedGroup(isElias, matchName)
      if (cashRule && cost > 0) {
        ensureDoctorBucket(byDoctor, { isElias, uid, name }).cashRuleProceduresSyp += cost
        cashNamed[group].proceduresSyp += cost
      }

      const gaAmt = generalAnesthesiaCostSyp(tr)
      if (gaAmt > 0) {
        addDoctorLab({ isElias, uid, name, matchName, amt: gaAmt })
        if (cashRule) {
          ensureDoctorBucket(byDoctor, { isElias, uid, name }).cashRuleLabsSyp += gaAmt
          cashNamed[group].labsSyp += gaAmt
        }
      }
    }

    /** قاعدة الجلسات: المحصّل والمستهلكات بتاريخها الفعلي (مستقلة عن تاريخ الإجراء) */
    for (const tr of p.dentalChart?.generalTreatments || []) {
      if (!isCashSessionRule(tr)) continue
      let collected = 0
      let consumables = 0
      for (const e of generalTreatmentCommissionEntries(tr)) {
        if (!inRange(e.date, from, to)) continue
        if (e.kind === 'payment') collected += e.amountSyp
        else consumables -= e.amountSyp
      }
      if (!collected && !consumables) continue
      const uid = tr.providerUserId ? String(tr.providerUserId) : ''
      const name = String(tr.doctorName || userById.get(uid) || '').trim()
      const matchName = name || userById.get(uid) || ''
      const isElias = isEliasProviderRef({
        providerUserId: uid || tr.providerUserId,
        providerKey: tr.providerKey,
        doctorName: matchName,
      })
      const bucket = ensureDoctorBucket(byDoctor, { isElias, uid, name })
      bucket.cashRuleCollectedSyp += collected
      bucket.cashRuleConsumablesSyp += consumables
      const group = namedGroup(isElias, matchName)
      cashNamed[group].collectedSyp += collected
      cashNamed[group].consumablesSyp += consumables
      generalConsumablesTotalSyp += consumables
    }

    const cashRuleIds = cashRuleIdSet(p.dentalChart)
    for (const lab of p.dentalChart?.generalLabWorks || []) {
      const amt = labEffectiveAmountSyp(lab)
      if (!(amt > 0)) continue
      let bd = String(lab.businessDate || '').trim().slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bd)) continue
      if (!inRange(bd, from, to)) continue

      const labUid = lab.providerUserId ? String(lab.providerUserId) : ''
      const labName = String(lab.doctorName || userById.get(labUid) || '').trim()
      const labIsElias = isEliasProviderRef({
        providerUserId: labUid || lab.providerUserId,
        providerKey: lab.providerKey,
        doctorName: labName,
      })
      const matchName = labName || userById.get(labUid) || ''
      addDoctorLab({
        isElias: labIsElias,
        uid: labUid,
        name: labIsElias ? DENTAL_ELIAS_DISPLAY_NAME : labName || matchName,
        matchName,
        amt,
      })
      if (cashRuleLinkedLab(lab, cashRuleIds)) {
        ensureDoctorBucket(byDoctor, {
          isElias: labIsElias,
          uid: labUid,
          name: labIsElias ? DENTAL_ELIAS_DISPLAY_NAME : labName || matchName,
        }).cashRuleLabsSyp += amt
        cashNamed[namedGroup(labIsElias, matchName)].labsSyp += amt
      }
    }

    /**
     * التقويم: إجمالي الخطة يُحتسب للطبيب كاملاً بتاريخ بدء الحالة (حتى لو لم يسدّد المريض شيئاً)،
     * والمستلزمات تُطرح من أساس حصته بتاريخها مثل المخبر.
     * حالة بلا إجمالي خطة: يُحتسب كل قسط بتاريخه بكامل قيمته.
     */
    for (const orthoCase of p.dentalChart?.orthodonticCases || []) {
      const meta = resolveDoctorMeta(orthoCase, userById)
      const uid = meta.userId || ''
      const name = meta.isElias ? DENTAL_ELIAS_DISPLAY_NAME : meta.name === '—' ? '' : meta.name
      const matchName = name || userById.get(uid) || ''
      if (isOrthoSessionRule(orthoCase)) {
        /**
         * جلسات التقويم: الإيراد = المحصّل فعلياً بتاريخ تحصيله (لا إجمالي الخطة)،
         * ومستلزمات كل جلسة تُطرح بتاريخ جلستها، والصافي بالتقسيم الثلاثي.
         */
        const group = namedGroup(meta.isElias, matchName)
        for (const e of orthoCaseCommissionEntries(orthoCase)) {
          if (!inRange(e.date, from, to)) continue
          if (e.kind === 'payment') {
            totalRevenueSyp += e.amountSyp
            addDoctorProcedure({ isElias: meta.isElias, uid, name, matchName, cost: e.amountSyp })
            ensureDoctorBucket(byDoctor, { isElias: meta.isElias, uid, name }).orthoRuleCollectedSyp += e.amountSyp
            cashNamed[group].orthoCollectedSyp += e.amountSyp
          } else {
            const amt = -e.amountSyp
            addDoctorLab({ isElias: meta.isElias, uid, name, matchName, amt })
            ensureDoctorBucket(byDoctor, { isElias: meta.isElias, uid, name }).orthoRuleSuppliesSyp += amt
            cashNamed[group].orthoSuppliesSyp += amt
          }
        }
        continue
      }
      const planCost = orthoCasePlanCostSyp(orthoCase)
      if (planCost > 0) {
        const bd = orthoCasePlanBusinessDate(orthoCase)
        if (bd && inRange(bd, from, to)) {
          totalRevenueSyp += planCost
          addDoctorProcedure({ isElias: meta.isElias, uid, name, matchName, cost: planCost })
        }
      } else {
        for (const inst of orthoCase.installments || []) {
          const tr = orthoInstallmentAsTreatment(orthoCase, inst)
          const cost = treatmentCostSyp(tr)
          if (!(cost > 0)) continue
          const bd = treatmentBusinessDate(tr)
          if (!bd || !inRange(bd, from, to)) continue
          totalRevenueSyp += cost
          addDoctorProcedure({ isElias: meta.isElias, uid, name, matchName, cost })
        }
      }
      for (const sup of orthoCase.supplies || []) {
        const amt = orthoSupplyCostSyp(sup)
        if (!(amt > 0)) continue
        const bd = orthoSupplyBusinessDate(orthoCase, sup)
        if (!bd || !inRange(bd, from, to)) continue
        addDoctorLab({ isElias: meta.isElias, uid, name, matchName, amt })
      }
    }
  }

  const eliasPct = dentalSharePercentFor({ isElias: true }, ctx)
  const doctorRows = [...byDoctor.values()]
    .map((r) => {
      const isElias = r.providerKey === DENTAL_ELIAS_PROVIDER_KEY
      const sharePercent = dentalSharePercentFor(
        { isElias, userId: r.userId, name: r.name },
        ctx,
      )
      const proceduresSyp = roundMoney(r.proceduresSyp)
      const labsSyp = roundMoney(r.labsSyp || 0)
      const orthoCollected = roundMoney(r.orthoRuleCollectedSyp)
      const orthoSupplies = roundMoney(r.orthoRuleSuppliesSyp)
      /** قد يكون سالباً: تكاليف الفترة (مخابر/مستلزمات) أكبر من إجراءاتها تُخصم من حساب الطبيب ولا تضيع */
      const accrualBaseSyp =
        proceduresSyp -
        roundMoney(r.cashRuleProceduresSyp) -
        orthoCollected -
        (labsSyp - roundMoney(r.cashRuleLabsSyp) - orthoSupplies)
      const cashBaseSyp =
        roundMoney(r.cashRuleCollectedSyp) - roundMoney(r.cashRuleConsumablesSyp) - roundMoney(r.cashRuleLabsSyp)
      const cashRatio = generalCashShareRatio({ sharePercent })
      const orthoBaseSyp = orthoCollected - orthoSupplies
      const orthoRatio = orthoDoctorRatio({ isElias, eliasPercent: eliasPct })
      const shareSyp = combinedShareSyp({ accrualBaseSyp, sharePercent, cashBaseSyp, cashRatio, orthoBaseSyp, orthoRatio })
      const hasOrthoRule = orthoCollected !== 0 || orthoSupplies !== 0
      const noShare = sharePercent <= 0 && !(hasOrthoRule && orthoRatio > 0)
      return {
        ...r,
        proceduresSyp,
        labsSyp,
        shareBaseSyp: accrualBaseSyp + cashBaseSyp + orthoBaseSyp,
        accrualShareBaseSyp: accrualBaseSyp,
        generalCashBaseSyp: cashBaseSyp,
        generalCashSharePercent: Math.round(cashRatio * 1e6) / 1e4,
        cashRuleCollectedSyp: roundMoney(r.cashRuleCollectedSyp),
        cashRuleConsumablesSyp: roundMoney(r.cashRuleConsumablesSyp),
        orthoRuleCollectedSyp: orthoCollected,
        orthoRuleSuppliesSyp: orthoSupplies,
        orthoSessionBaseSyp: orthoBaseSyp,
        orthoSharePercent: Math.round(orthoRatio * 1e6) / 1e4,
        sharePercent,
        shareSyp,
        noShare,
      }
    })
    .sort((a, b) => b.proceduresSyp - a.proceduresSyp)

  const ayhamSharePercent = namedDentalPercent(providerNameMatchesAyham, ctx)
  const iyadSharePercent = namedDentalPercent(providerNameMatchesIyad, ctx)
  const omarSharePercent = namedDentalPercent(providerNameMatchesOmar, ctx)
  const eliasSharePercent = dentalSharePercentFor({ isElias: true }, ctx)

  /** أساس القاعدة القديمة يستثني الإجراءات العامة بقاعدة الجلسات وجلسات التقويم (لكل منها أساسه المحصّل) */
  const accrualBase = (proc, labs, g) =>
    proc -
    roundMoney(cashNamed[g].proceduresSyp) -
    roundMoney(cashNamed[g].orthoCollectedSyp) -
    (labs - roundMoney(cashNamed[g].labsSyp) - roundMoney(cashNamed[g].orthoSuppliesSyp))
  const cashBase = (g) =>
    roundMoney(cashNamed[g].collectedSyp) -
    roundMoney(cashNamed[g].consumablesSyp) -
    roundMoney(cashNamed[g].labsSyp)
  const orthoBase = (g) => roundMoney(cashNamed[g].orthoCollectedSyp) - roundMoney(cashNamed[g].orthoSuppliesSyp)
  const thirdRatio = orthoDoctorRatio({ isElias: false })
  const eliasOrthoRatio = orthoDoctorRatio({ isElias: true, eliasPercent: eliasSharePercent })

  const ayhamAccrualBaseSyp = accrualBase(ayhamProceduresSyp, ayhamLabsSyp, 'ayham')
  const iyadAccrualBaseSyp = accrualBase(iyadProceduresSyp, iyadLabsSyp, 'iyad')
  const omarAccrualBaseSyp = accrualBase(omarProceduresSyp, omarLabsSyp, 'omar')
  const eliasAccrualBaseSyp = accrualBase(eliasProceduresSyp, eliasLabWorksSyp, 'elias')

  const ayhamShareBaseSyp = ayhamAccrualBaseSyp + cashBase('ayham') + orthoBase('ayham')
  const iyadShareBaseSyp = iyadAccrualBaseSyp + cashBase('iyad') + orthoBase('iyad')
  const omarShareBaseSyp = omarAccrualBaseSyp + cashBase('omar') + orthoBase('omar')
  const eliasShareBaseSyp = eliasAccrualBaseSyp + cashBase('elias') + orthoBase('elias')

  const ayhamShareSyp = combinedShareSyp({
    accrualBaseSyp: ayhamAccrualBaseSyp,
    sharePercent: ayhamSharePercent,
    cashBaseSyp: cashBase('ayham'),
    cashRatio: generalCashShareRatio({ sharePercent: ayhamSharePercent }),
    orthoBaseSyp: orthoBase('ayham'),
    orthoRatio: thirdRatio,
  })
  const iyadShareSyp = combinedShareSyp({
    accrualBaseSyp: iyadAccrualBaseSyp,
    sharePercent: iyadSharePercent,
    cashBaseSyp: cashBase('iyad'),
    cashRatio: generalCashShareRatio({ sharePercent: iyadSharePercent }),
    orthoBaseSyp: orthoBase('iyad'),
    orthoRatio: thirdRatio,
  })
  const omarShareSyp = combinedShareSyp({
    accrualBaseSyp: omarAccrualBaseSyp,
    sharePercent: omarSharePercent,
    cashBaseSyp: cashBase('omar'),
    cashRatio: generalCashShareRatio({ sharePercent: omarSharePercent }),
    orthoBaseSyp: orthoBase('omar'),
    orthoRatio: thirdRatio,
  })
  const eliasShareSyp = combinedShareSyp({
    accrualBaseSyp: eliasAccrualBaseSyp,
    sharePercent: eliasSharePercent,
    cashBaseSyp: cashBase('elias'),
    cashRatio: generalCashShareRatio({ sharePercent: eliasSharePercent }),
    orthoBaseSyp: orthoBase('elias'),
    orthoRatio: eliasOrthoRatio,
  })
  const doctorSharesTotalSyp = roundMoney(doctorRows.reduce((s, r) => s + r.shareSyp, 0))
  const otherShareSyp = roundMoney(
    doctorSharesTotalSyp - ayhamShareSyp - iyadShareSyp - omarShareSyp - eliasShareSyp,
  )

  totalRevenueSyp = roundMoney(totalRevenueSyp)
  labWorksTotalSyp = roundMoney(labWorksTotalSyp)
  eliasProceduresSyp = roundMoney(eliasProceduresSyp)
  eliasLabWorksSyp = roundMoney(eliasLabWorksSyp)
  generalConsumablesTotalSyp = roundMoney(generalConsumablesTotalSyp)
  const eliasNetToClinicSyp = roundMoney(
    eliasProceduresSyp - eliasShareSyp - eliasLabWorksSyp - roundMoney(cashNamed.elias.consumablesSyp),
  )
  const clinicRemainderAfterSharesSyp = roundMoney(totalRevenueSyp - doctorSharesTotalSyp)
  const netProfitBeforeExpensesSyp = roundMoney(
    clinicRemainderAfterSharesSyp - labWorksTotalSyp - generalConsumablesTotalSyp,
  )

  return {
    sharePercent: dentalDefault,
    ayhamSharePercent,
    iyadSharePercent,
    omarSharePercent,
    eliasSharePercent,
    totalRevenueSyp,
    labWorksTotalSyp,
    /** مستهلكات جلسات الإجراءات العامة ضمن النطاق (تكلفة على القسم، تُطرح قبل عمولة الطبيب) */
    generalConsumablesTotalSyp,
    /** نسبة التقسيم الثلاثي لجلسات التقويم (الإجراءات العامة على نسبة كل طبيب) */
    orthoSessionSharePercent: Math.round(thirdRatio * 1e6) / 1e4,
    eliasProceduresSyp,
    eliasLabWorksSyp,
    eliasShareBaseSyp: roundMoney(eliasShareBaseSyp),
    eliasShareSyp,
    eliasNetToClinicSyp,
    ayhamProceduresSyp: roundMoney(ayhamProceduresSyp),
    ayhamLabsSyp: roundMoney(ayhamLabsSyp),
    ayhamShareBaseSyp: roundMoney(ayhamShareBaseSyp),
    iyadProceduresSyp: roundMoney(iyadProceduresSyp),
    iyadLabsSyp: roundMoney(iyadLabsSyp),
    iyadShareBaseSyp: roundMoney(iyadShareBaseSyp),
    omarProceduresSyp: roundMoney(omarProceduresSyp),
    omarLabsSyp: roundMoney(omarLabsSyp),
    omarShareBaseSyp: roundMoney(omarShareBaseSyp),
    otherProceduresSyp: roundMoney(otherProceduresSyp),
    otherLabsSyp: roundMoney(otherLabsSyp),
    ayhamShareSyp,
    iyadShareSyp,
    omarShareSyp,
    otherShareSyp,
    doctorSharesTotalSyp,
    clinicRemainderAfterSharesSyp,
    netProfitBeforeExpensesSyp,
    doctors: doctorRows,
  }
}

export function isValidProviderObjectId(raw) {
  const s = String(raw || '').trim()
  return mongoose.Types.ObjectId.isValid(s) && s !== DENTAL_ELIAS_VIRTUAL_ID
}

function treatmentBusinessDate(tr) {
  let bd = String(tr.businessDate || '').trim().slice(0, 10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(bd)) return bd
  const firstPay = (tr.payments || []).find((x) =>
    /^\d{4}-\d{2}-\d{2}$/.test(String(x.paidAt || '').slice(0, 10)),
  )
  return firstPay ? String(firstPay.paidAt).slice(0, 10) : ''
}

function treatmentCostSyp(tr) {
  const rate = Math.max(0, Number(tr.costUsdSypRate) || 0)
  const usdPart = Math.max(0, Number(tr.totalCostUsd) || 0)
  return roundMoney(tr.totalCostSyp) + (usdPart > 0 && rate > 0 ? roundMoney(usdPart * rate) : 0)
}

/** تكلفة التخدير العام — تُحسب مالياً مثل المخبر */
function generalAnesthesiaCostSyp(tr) {
  if (!tr?.generalAnesthesia) return 0
  const rate = Math.max(0, Number(tr.generalAnesthesiaUsdSypRate) || 0)
  const usdPart = Math.max(0, Number(tr.generalAnesthesiaAmountUsd) || 0)
  return (
    roundMoney(tr.generalAnesthesiaAmountSyp) +
    (usdPart > 0 && rate > 0 ? roundMoney(usdPart * rate) : 0)
  )
}

function treatmentPaidSyp(tr) {
  return roundMoney((tr.payments || []).reduce((s, p) => s + roundMoney(p.amountSyp), 0))
}

function treatmentPaidAfterSettlements(tr, maps) {
  const cost = treatmentCostSyp(tr)
  const chartPaid = treatmentPaidSyp(tr)
  const mapped = settlementPaidForDentalTreatment(tr, maps)
  const alreadyOnChart = chartDebtSettlementPaidSyp(tr)
  const extra = Math.max(0, mapped - alreadyOnChart)
  return roundMoney(Math.min(cost, chartPaid + extra))
}

function chartDebtSettlementPaidSyp(tr) {
  return roundMoney(
    (tr.payments || []).reduce((s, p) => {
      return /تسديد ذمة/.test(String(p.note || '')) ? s + roundMoney(p.amountSyp) : s
    }, 0),
  )
}

function resolveDoctorMeta(tr, userById) {
  const uid = tr.providerUserId ? String(tr.providerUserId) : ''
  const name = String(tr.doctorName || userById.get(uid) || '').trim()
  const matchName = name || userById.get(uid) || ''
  const isElias = isEliasProviderRef({
    providerUserId: uid || tr.providerUserId,
    providerKey: tr.providerKey,
    doctorName: matchName,
  })
  const key = isElias ? DENTAL_ELIAS_PROVIDER_KEY : uid || name || '—'
  const displayName = isElias ? DENTAL_ELIAS_DISPLAY_NAME : name || '—'
  return {
    key,
    userId: isElias ? null : uid || null,
    providerKey: isElias ? DENTAL_ELIAS_PROVIDER_KEY : String(tr.providerKey || '').trim(),
    name: displayName,
    clinicLabel: `عيادة ${displayName}`,
    noShare: isElias,
    isElias,
  }
}

/**
 * قائمة تفصيلية بإجراءات/مخابر كل عيادة أسنان (لكل طبيب) ضمن نطاق تاريخ.
 * العيادات تُعرض دائماً من حسابات أطباء الأسنان + د. الياس حتى بلا إجراءات في النطاق.
 * clinicKey: معرف الطبيب أو 'elias' أو فارغ للكل.
 */
export async function listDentalClinicSessions({ from, to, clinicKey = '' }) {
  const patients = await Patient.find(DENTAL_CHART_PATIENT_FILTER)
    .select('dentalChart name fileNumber')
    .lean()

  const ctx = await loadDoctorShareContext()
  const users = ctx.users.filter((u) => u.role === 'dental_branch' && u.active !== false)
  const userById = new Map(users.map((u) => [String(u._id), String(u.name || '').trim()]))
  const settlementMaps = await loadDentalSettlementPaidMaps(patients.map((p) => p._id))
  const unassignedByPatient = new Map(settlementMaps.byPatientUnassigned)

  const filterKey = String(clinicKey || '').trim()
  const clinicsMap = new Map()
  const rows = []

  function ensureClinic(meta) {
    if (!meta.key || meta.key === '—') return null
    if (!clinicsMap.has(meta.key)) {
      clinicsMap.set(meta.key, {
        key: meta.key,
        userId: meta.userId,
        providerKey: meta.providerKey,
        name: meta.name,
        clinicLabel: meta.clinicLabel,
        noShare: meta.noShare,
        treatmentCount: 0,
        labCount: 0,
        proceduresSyp: 0,
        paidSyp: 0,
        remainingSyp: 0,
        labsSyp: 0,
        orthoSupplySyp: 0,
        shareSyp: 0,
        cashRuleProceduresSyp: 0,
        cashRuleLabsSyp: 0,
        cashRuleCollectedSyp: 0,
        cashRuleConsumablesSyp: 0,
        orthoRuleCollectedSyp: 0,
        orthoRuleSuppliesSyp: 0,
      })
    }
    return clinicsMap.get(meta.key)
  }

  /** عيادات ثابتة من الأطباء المسجّلين + د. الياس */
  ensureClinic({
    key: DENTAL_ELIAS_PROVIDER_KEY,
    userId: null,
    providerKey: DENTAL_ELIAS_PROVIDER_KEY,
    name: DENTAL_ELIAS_DISPLAY_NAME,
    clinicLabel: `عيادة ${DENTAL_ELIAS_DISPLAY_NAME}`,
    noShare: true,
    isElias: true,
  })
  for (const u of users) {
    const name = String(u.name || '').trim() || '—'
    const id = String(u._id)
    ensureClinic({
      key: id,
      userId: id,
      providerKey: '',
      name,
      clinicLabel: `عيادة ${name}`,
      noShare: false,
      isElias: false,
    })
  }

  for (const p of patients) {
    const patientId = String(p._id)
    const patientName = String(p.name || '').trim() || '—'
    const fileNumber = String(p.fileNumber || '').trim()
    let leftoverUnassigned = unassignedByPatient.get(patientId) || 0
    const consumeChartedUnassigned = (tr) => {
      if (!(leftoverUnassigned > 0)) return
      if (settlementPaidForDentalTreatment(tr, settlementMaps) > 0) return
      leftoverUnassigned = Math.max(0, leftoverUnassigned - chartDebtSettlementPaidSyp(tr))
    }
    for (const tooth of p.dentalChart?.teeth || []) {
      for (const tr of tooth.treatments || []) consumeChartedUnassigned(tr)
    }
    for (const tr of p.dentalChart?.generalTreatments || []) consumeChartedUnassigned(tr)
    for (const orthoCase of p.dentalChart?.orthodonticCases || []) {
      for (const inst of orthoCase.installments || []) {
        consumeChartedUnassigned(orthoInstallmentAsTreatment(orthoCase, inst))
      }
    }
    unassignedByPatient.set(patientId, leftoverUnassigned)

    for (const tooth of p.dentalChart?.teeth || []) {
      const fdi = Number(tooth.fdi) || 0
      const toothTreatmentsMeta = []

      for (const tr of tooth.treatments || []) {
        const cost = treatmentCostSyp(tr)
        const hasContent =
          cost > 0 ||
          Boolean(String(tr.procedureDescription || '').trim()) ||
          Boolean(String(tr.doctorName || '').trim()) ||
          Boolean(tr.providerUserId) ||
          Boolean(tr.providerKey) ||
          (Array.isArray(tr.payments) && tr.payments.length > 0)
        if (!hasContent) continue

        let bd = treatmentBusinessDate(tr)
        const undated = !bd
        /** بلا تاريخ: تُعرض دائماً حتى يراها المدير ويصحّح التاريخ */
        if (!undated && !inRange(bd, from, to)) continue
        if (undated) bd = 'بدون تاريخ'

        const paid = treatmentPaidAfterSettlements(tr, settlementMaps)
        let remaining = Math.max(0, cost - paid)
        const pid = String(p._id)
        let leftover = unassignedByPatient.get(pid) || 0
        if (leftover > 0 && remaining > 0) {
          const take = Math.min(remaining, leftover)
          remaining = Math.max(0, remaining - take)
          leftover = roundMoney(leftover - take)
          unassignedByPatient.set(pid, leftover)
        }
        const paidFinal = roundMoney(cost - remaining)
        const meta = resolveDoctorMeta(tr, userById)
        if (filterKey && meta.key !== filterKey && meta.userId !== filterKey) continue

        toothTreatmentsMeta.push({ cost, meta })
        const clinic = ensureClinic(meta)
        if (clinic) {
          clinic.treatmentCount += 1
          clinic.proceduresSyp += cost
          clinic.paidSyp += paidFinal
          clinic.remainingSyp += remaining
        }

        rows.push({
          kind: 'treatment',
          id: tr._id ? String(tr._id) : `t-${patientId}-${fdi}-${bd}-${rows.length}`,
          patientId,
          patientName,
          fileNumber,
          fdi,
          businessDate: bd,
          undated,
          clinicKey: meta.key,
          clinicLabel: meta.clinicLabel,
          doctorName: meta.name,
          providerUserId: meta.userId,
          noShare: meta.noShare,
          procedureDescription: String(tr.procedureDescription || '').trim(),
          totalCostSyp: cost,
          totalCostUsd: Math.max(0, Number(tr.totalCostUsd) || 0),
          paidSyp: paidFinal,
          remainingSyp: remaining,
          payments: (tr.payments || []).map((pay, idx) => ({
            id: pay._id ? String(pay._id) : `pay-${idx}`,
            amountSyp: roundMoney(pay.amountSyp),
            amountUsd: Number(pay.amountUsd) || 0,
            currency: pay.currency === 'usd' ? 'usd' : 'syp',
            paidAt: String(pay.paidAt || ''),
            note: String(pay.note || ''),
          })),
        })
      }

      for (const lab of tooth.labWorks || []) {
        const amt = labEffectiveAmountSyp(lab)
        if (!(amt > 0) && !String(lab.labName || '').trim() && !String(lab.procedureDescription || '').trim()) {
          continue
        }
        let bd = String(lab.businessDate || '').trim().slice(0, 10)
        const undated = !/^\d{4}-\d{2}-\d{2}$/.test(bd)
        if (!undated && !inRange(bd, from, to)) continue
        if (undated) bd = 'بدون تاريخ'

        let meta = resolveDoctorMeta(lab, userById)
        if ((!meta.userId && !meta.providerKey && (meta.name === '—' || !meta.name)) || meta.key === '—') {
          const withCost = toothTreatmentsMeta.filter((t) => t.cost > 0 || t.meta)
          if (withCost.length > 0 && withCost.every((t) => t.meta.isElias)) {
            meta = resolveDoctorMeta(
              { providerKey: DENTAL_ELIAS_PROVIDER_KEY, doctorName: DENTAL_ELIAS_DISPLAY_NAME },
              userById,
            )
          } else if (withCost.length === 1) {
            meta = withCost[0].meta
          }
        }
        if (filterKey && meta.key !== filterKey && meta.userId !== filterKey) continue

        const clinic = ensureClinic(meta)
        if (clinic) {
          clinic.labCount += 1
          clinic.labsSyp += amt
        }

        rows.push({
          kind: 'lab',
          id: lab._id ? String(lab._id) : `l-${patientId}-${fdi}-${bd}-${rows.length}`,
          patientId,
          patientName,
          fileNumber,
          fdi,
          businessDate: bd,
          undated,
          clinicKey: meta.key,
          clinicLabel: meta.clinicLabel,
          doctorName: meta.name,
          providerUserId: meta.userId,
          noShare: meta.noShare,
          labName: String(lab.labName || '').trim(),
          procedureDescription: String(lab.procedureDescription || '').trim(),
          amountSyp: amt,
          amountUsd: Math.max(0, Number(lab.amountUsd) || 0),
          amountSypOnly: roundMoney(lab.amountSyp),
        })
      }
    }

    for (const tr of p.dentalChart?.generalTreatments || []) {
      const cost = treatmentCostSyp(tr)
      const gaAmt = generalAnesthesiaCostSyp(tr)
      const hasContent =
        cost > 0 ||
        gaAmt > 0 ||
        Boolean(String(tr.procedureDescription || '').trim()) ||
        Boolean(String(tr.doctorName || '').trim()) ||
        Boolean(tr.providerUserId) ||
        Boolean(tr.providerKey) ||
        (Array.isArray(tr.payments) && tr.payments.length > 0)
      if (!hasContent) continue

      let bd = treatmentBusinessDate(tr)
      const undated = !bd
      if (!undated && !inRange(bd, from, to)) continue
      if (undated) bd = 'بدون تاريخ'

      const paid = treatmentPaidAfterSettlements(tr, settlementMaps)
      let remaining = Math.max(0, cost - paid)
      const leftover = unassignedByPatient.get(patientId) || 0
      if (leftover > 0 && remaining > 0) {
        const take = Math.min(remaining, leftover)
        remaining = Math.max(0, remaining - take)
        unassignedByPatient.set(patientId, roundMoney(leftover - take))
      }
      const paidFinal = roundMoney(cost - remaining)
      const meta = resolveDoctorMeta(tr, userById)
      if (filterKey && meta.key !== filterKey && meta.userId !== filterKey) continue

      const clinic = ensureClinic(meta)
      const cashRule = isCashSessionRule(tr)
      if (clinic) {
        clinic.treatmentCount += 1
        clinic.proceduresSyp += cost
        clinic.paidSyp += paidFinal
        clinic.remainingSyp += remaining
        if (cashRule) {
          clinic.cashRuleProceduresSyp += cost
          if (gaAmt > 0) clinic.cashRuleLabsSyp += gaAmt
        }
      }

      rows.push({
        kind: 'treatment',
        commissionRule: cashRule ? 'cash_sessions_v1' : '',
        id: tr._id ? String(tr._id) : `g-${patientId}-${bd}-${rows.length}`,
        patientId,
        patientName,
        fileNumber,
        fdi: 0,
        isGeneral: true,
        businessDate: bd,
        undated,
        clinicKey: meta.key,
        clinicLabel: meta.clinicLabel,
        doctorName: meta.name,
        providerUserId: meta.userId,
        noShare: meta.noShare,
        procedureDescription: generalProcedureLabel(tr.procedureDescription),
        totalCostSyp: cost,
        totalCostUsd: Math.max(0, Number(tr.totalCostUsd) || 0),
        paidSyp: paidFinal,
        remainingSyp: remaining,
        payments: (tr.payments || []).map((pay, idx) => ({
          id: pay._id ? String(pay._id) : `pay-${idx}`,
          amountSyp: roundMoney(pay.amountSyp),
          amountUsd: Number(pay.amountUsd) || 0,
          currency: pay.currency === 'usd' ? 'usd' : 'syp',
          paidAt: String(pay.paidAt || ''),
          note: String(pay.note || ''),
        })),
      })

      if (gaAmt > 0) {
        if (clinic) {
          clinic.labCount += 1
          clinic.labsSyp += gaAmt
        }
        rows.push({
          kind: 'lab',
          id: tr._id ? `ga-${String(tr._id)}` : `ga-${patientId}-${bd}-${rows.length}`,
          patientId,
          patientName,
          fileNumber,
          fdi: 0,
          isGeneral: true,
          isGeneralAnesthesia: true,
          businessDate: bd,
          undated,
          clinicKey: meta.key,
          clinicLabel: meta.clinicLabel,
          doctorName: meta.name,
          providerUserId: meta.userId,
          noShare: meta.noShare,
          labName: 'تخدير عام',
          procedureDescription: `تخدير عام — ${generalProcedureLabel(tr.procedureDescription)}`,
          amountSyp: gaAmt,
          amountUsd: Math.max(0, Number(tr.generalAnesthesiaAmountUsd) || 0),
          amountSypOnly: roundMoney(tr.generalAnesthesiaAmountSyp),
        })
      }
    }

    /** قاعدة الجلسات: تحصيل كل جلسة ومستهلكاتها (وتصحيحاتها) بتاريخها ضمن النطاق */
    for (const tr of p.dentalChart?.generalTreatments || []) {
      if (!isCashSessionRule(tr)) continue
      const meta = resolveDoctorMeta(tr, userById)
      if (filterKey && meta.key !== filterKey && meta.userId !== filterKey) continue
      const sessionsById = new Map((tr.sessions || []).map((s) => [String(s._id), s]))
      const desc = generalProcedureLabel(tr.procedureDescription)
      for (const e of generalTreatmentCommissionEntries(tr)) {
        if (!inRange(e.date, from, to)) continue
        const clinic = ensureClinic(meta)
        const session = e.sessionId ? sessionsById.get(String(e.sessionId)) : null
        const sessionDate = session ? String(session.sessionDate || '').slice(0, 10) : ''
        const base = {
          patientId,
          patientName,
          fileNumber,
          fdi: 0,
          isGeneral: true,
          businessDate: e.date,
          undated: false,
          clinicKey: meta.key,
          clinicLabel: meta.clinicLabel,
          doctorName: meta.name,
          providerUserId: meta.userId,
          noShare: meta.noShare,
          treatmentId: tr._id ? String(tr._id) : '',
          sessionId: e.sessionId || '',
          sessionDate,
        }
        if (e.kind === 'payment') {
          if (clinic) clinic.cashRuleCollectedSyp += e.amountSyp
          rows.push({
            ...base,
            kind: 'collection',
            id: `col-${String(tr._id)}-${rows.length}`,
            procedureDescription: `${desc} — تحصيل جلسة${sessionDate ? ` ${sessionDate}` : ''}`,
            amountSyp: e.amountSyp,
          })
        } else {
          const cost = -e.amountSyp
          if (clinic) clinic.cashRuleConsumablesSyp += cost
          const label =
            e.kind === 'consumable_reversal'
              ? 'عكس مستهلك (تصحيح جلسة مغلقة)'
              : e.kind === 'consumable_correction'
                ? 'مستهلك مضاف بعد الإغلاق (تصحيح)'
                : 'مستهلك جلسة'
          rows.push({
            ...base,
            kind: 'consumable',
            isCorrection: e.kind !== 'consumable',
            id: `con-${e.consumableId}-${e.kind}`,
            labName: e.name || 'مستهلك',
            procedureDescription: `${label} — ${desc}${sessionDate ? ` (جلسة ${sessionDate})` : ''}`,
            amountSyp: cost,
          })
        }
      }
    }

    const cashRuleIds = cashRuleIdSet(p.dentalChart)
    for (const lab of p.dentalChart?.generalLabWorks || []) {
      const amt = labEffectiveAmountSyp(lab)
      if (!(amt > 0) && !String(lab.labName || '').trim() && !String(lab.procedureDescription || '').trim()) {
        continue
      }
      let bd = String(lab.businessDate || '').trim().slice(0, 10)
      const undated = !/^\d{4}-\d{2}-\d{2}$/.test(bd)
      if (!undated && !inRange(bd, from, to)) continue
      if (undated) bd = 'بدون تاريخ'

      let meta = resolveDoctorMeta(lab, userById)
      if (filterKey && meta.key !== filterKey && meta.userId !== filterKey) continue

      const clinic = ensureClinic(meta)
      if (clinic) {
        clinic.labCount += 1
        clinic.labsSyp += amt
        if (cashRuleLinkedLab(lab, cashRuleIds)) clinic.cashRuleLabsSyp += amt
      }

      rows.push({
        kind: 'lab',
        id: lab._id ? String(lab._id) : `gl-${patientId}-${bd}-${rows.length}`,
        patientId,
        patientName,
        fileNumber,
        fdi: 0,
        isGeneral: true,
        businessDate: bd,
        undated,
        clinicKey: meta.key,
        clinicLabel: meta.clinicLabel,
        doctorName: meta.name,
        providerUserId: meta.userId,
        noShare: meta.noShare,
        labName: String(lab.labName || '').trim(),
        procedureDescription: String(lab.procedureDescription || '').trim() || 'مخبر — إجراء عام',
        amountSyp: amt,
        amountUsd: Math.max(0, Number(lab.amountUsd) || 0),
        amountSypOnly: roundMoney(lab.amountSyp),
      })
    }

    for (const orthoCase of p.dentalChart?.orthodonticCases || []) {
      const meta = resolveDoctorMeta(orthoCase, userById)
      if (isOrthoSessionRule(orthoCase)) {
        if (filterKey && meta.key !== filterKey && meta.userId !== filterKey) continue
        /** جلسات التقويم: تحصيل كل جلسة ومستلزماتها بتاريخها — التقسيم الثلاثي على الصافي */
        const title = String(orthoCase.title || 'تقويم').trim() || 'تقويم'
        const instById = new Map((orthoCase.installments || []).map((x) => [String(x._id), x]))
        for (const e of orthoCaseCommissionEntries(orthoCase)) {
          if (!inRange(e.date, from, to)) continue
          const clinic = ensureClinic(meta)
          const inst = e.installmentId ? instById.get(String(e.installmentId)) : null
          const sessionDate = inst ? String(inst.businessDate || '').slice(0, 10) : ''
          const base = {
            patientId,
            patientName,
            fileNumber,
            fdi: 0,
            isGeneral: true,
            isOrthodontic: true,
            isOrthoSessionRule: true,
            businessDate: e.date,
            undated: false,
            clinicKey: meta.key,
            clinicLabel: meta.clinicLabel,
            doctorName: meta.name,
            providerUserId: meta.userId,
            noShare: meta.noShare,
            orthoCaseId: orthoCase._id ? String(orthoCase._id) : '',
            sessionId: e.installmentId || '',
            sessionDate,
          }
          if (e.kind === 'payment') {
            if (clinic) {
              clinic.proceduresSyp += e.amountSyp
              clinic.paidSyp += e.amountSyp
              clinic.orthoRuleCollectedSyp += e.amountSyp
            }
            rows.push({
              ...base,
              kind: 'collection',
              id: `ortho-col-${String(orthoCase._id)}-${rows.length}`,
              procedureDescription: `تقويم — ${title} — تحصيل جلسة${sessionDate ? ` ${sessionDate}` : ''}`,
              amountSyp: e.amountSyp,
            })
          } else {
            const cost = -e.amountSyp
            if (clinic) {
              clinic.labCount += 1
              clinic.labsSyp += cost
              clinic.orthoSupplySyp = roundMoney((clinic.orthoSupplySyp || 0) + cost)
              clinic.orthoRuleSuppliesSyp += cost
            }
            rows.push({
              ...base,
              kind: 'lab',
              isOrthoSupply: true,
              id: `ortho-sup-${e.supplyId || rows.length}`,
              labName: e.name,
              procedureDescription: `مستلزم جلسة تقويم — ${e.name}${e.quantity !== 1 ? ` × ${e.quantity}` : ''}${sessionDate ? ` (جلسة ${sessionDate})` : ''}`,
              amountSyp: cost,
              amountUsd: 0,
              amountSypOnly: cost,
            })
          }
        }
        continue
      }
      /** إجمالي الخطة يدخل حصة الطبيب كاملاً بتاريخ بدء الحالة؛ الأقساط عندها للعرض والتحصيل فقط */
      const planCost = orthoCasePlanCostSyp(orthoCase)
      const planIsShareBase = planCost > 0

      if (planIsShareBase && !(filterKey && meta.key !== filterKey && meta.userId !== filterKey)) {
        let bd = orthoCasePlanBusinessDate(orthoCase)
        const undated = !bd
        if (undated || inRange(bd, from, to)) {
          if (undated) bd = 'بدون تاريخ'
          let planPaid = 0
          for (const inst of orthoCase.installments || []) {
            planPaid += treatmentPaidSyp(orthoInstallmentAsTreatment(orthoCase, inst))
          }
          planPaid = roundMoney(Math.min(planCost, planPaid))
          const clinic = ensureClinic(meta)
          if (clinic) {
            clinic.treatmentCount += 1
            clinic.proceduresSyp += planCost
            clinic.paidSyp += planPaid
            clinic.remainingSyp += Math.max(0, planCost - planPaid)
          }
          const title = String(orthoCase.title || 'تقويم').trim() || 'تقويم'
          rows.push({
            kind: 'treatment',
            id: orthoCase._id ? `ortho-plan-${String(orthoCase._id)}` : `ortho-plan-${patientId}-${rows.length}`,
            patientId,
            patientName,
            fileNumber,
            fdi: 0,
            isGeneral: true,
            isOrthodontic: true,
            isOrthoPlan: true,
            businessDate: bd,
            undated,
            clinicKey: meta.key,
            clinicLabel: meta.clinicLabel,
            doctorName: meta.name,
            providerUserId: meta.userId,
            noShare: meta.noShare,
            procedureDescription: `تقويم — ${title} (إجمالي الخطة)`,
            totalCostSyp: planCost,
            totalCostUsd: Math.max(0, Number(orthoCase.totalCostUsd) || 0),
            paidSyp: planPaid,
            remainingSyp: Math.max(0, planCost - planPaid),
            payments: [],
          })
        }
      }

      for (const inst of orthoCase.installments || []) {
        /** الأقساط محسوبة ضمن إجمالي الخطة أعلاه */
        if (planIsShareBase) continue
        const tr = orthoInstallmentAsTreatment(orthoCase, inst)
        const cost = treatmentCostSyp(tr)
        const hasContent =
          cost > 0 ||
          Boolean(String(tr.procedureDescription || '').trim()) ||
          Boolean(String(tr.doctorName || '').trim()) ||
          Boolean(tr.providerUserId) ||
          Boolean(tr.providerKey) ||
          (Array.isArray(tr.payments) && tr.payments.length > 0)
        if (!hasContent) continue

        let bd = treatmentBusinessDate(tr)
        const undated = !bd
        if (!undated && !inRange(bd, from, to)) continue
        if (undated) bd = 'بدون تاريخ'

        const paid = treatmentPaidAfterSettlements(tr, settlementMaps)
        let remaining = Math.max(0, cost - paid)
        const leftover = unassignedByPatient.get(patientId) || 0
        if (leftover > 0 && remaining > 0) {
          const take = Math.min(remaining, leftover)
          remaining = Math.max(0, remaining - take)
          unassignedByPatient.set(patientId, roundMoney(leftover - take))
        }
        const paidFinal = roundMoney(cost - remaining)
        if (filterKey && meta.key !== filterKey && meta.userId !== filterKey) continue

        const clinic = ensureClinic(meta)
        if (clinic) {
          clinic.treatmentCount += 1
          /** الحصة تُحتسب على قيمة القسط فور تسجيله، لا على المسدّد */
          clinic.proceduresSyp += cost
          clinic.paidSyp += paidFinal
          clinic.remainingSyp += remaining
        }

        rows.push({
          kind: 'treatment',
          id: tr._id ? String(tr._id) : `ortho-${patientId}-${bd}-${rows.length}`,
          patientId,
          patientName,
          fileNumber,
          fdi: 0,
          isGeneral: true,
          isOrthodontic: true,
          businessDate: bd,
          undated,
          clinicKey: meta.key,
          clinicLabel: meta.clinicLabel,
          doctorName: meta.name,
          providerUserId: meta.userId,
          noShare: meta.noShare,
          procedureDescription: tr.procedureDescription,
          totalCostSyp: cost,
          totalCostUsd: Math.max(0, Number(tr.totalCostUsd) || 0),
          paidSyp: paidFinal,
          remainingSyp: remaining,
          payments: (tr.payments || []).map((pay, idx) => ({
            id: pay._id ? String(pay._id) : `pay-${idx}`,
            amountSyp: roundMoney(pay.amountSyp),
            amountUsd: Number(pay.amountUsd) || 0,
            currency: pay.currency === 'usd' ? 'usd' : 'syp',
            paidAt: String(pay.paidAt || ''),
            note: String(pay.note || ''),
          })),
        })
      }

      for (const s of orthoCase.supplies || []) {
        const amt = orthoSupplyCostSyp(s)
        const name = String(s?.name || '').trim() || 'مستلزم'
        if (!(amt > 0) && !String(s?.name || '').trim()) continue
        let bd = orthoSupplyBusinessDate(orthoCase, s)
        const undated = !bd
        if (!undated && !inRange(bd, from, to)) continue
        if (undated) bd = 'بدون تاريخ'
        if (filterKey && meta.key !== filterKey && meta.userId !== filterKey) continue

        const clinic = ensureClinic(meta)
        if (clinic) {
          clinic.labCount += 1
          clinic.labsSyp += amt
          /** يُطرح المستلزم من أساس حصة الطبيب قبل النسبة مثل المخبر */
          clinic.orthoSupplySyp = roundMoney((clinic.orthoSupplySyp || 0) + amt)
        }

        rows.push({
          kind: 'lab',
          id: s._id ? String(s._id) : `ortho-sup-${patientId}-${bd}-${rows.length}`,
          patientId,
          patientName,
          fileNumber,
          fdi: 0,
          isGeneral: true,
          isOrthodontic: true,
          isOrthoSupply: true,
          businessDate: bd,
          undated,
          clinicKey: meta.key,
          clinicLabel: meta.clinicLabel,
          doctorName: meta.name,
          providerUserId: meta.userId,
          noShare: meta.noShare,
          labName: name,
          procedureDescription: `مستلزم تقويم — ${name}`,
          amountSyp: amt,
          amountUsd: Math.max(0, Number(s.amountUsd) || 0),
          amountSypOnly: roundMoney(s.amountSyp),
        })
      }
    }
  }

  const clinics = [...clinicsMap.values()]
    .map((c) => {
      const isElias = c.providerKey === DENTAL_ELIAS_PROVIDER_KEY || c.key === DENTAL_ELIAS_PROVIDER_KEY
      const sharePercent = dentalSharePercentFor(
        { isElias, userId: c.userId, name: c.name },
        ctx,
      )
      const proceduresSyp = roundMoney(c.proceduresSyp)
      const labsSyp = roundMoney(c.labsSyp)
      const orthoSupplySyp = roundMoney(c.orthoSupplySyp || 0)
      /** المخابر + التخدير العام + مستلزمات التقويم — كلها تُطرح قبل النسبة */
      const labsForShareSyp = labsSyp
      const cashRuleProceduresSyp = roundMoney(c.cashRuleProceduresSyp)
      const cashRuleLabsSyp = roundMoney(c.cashRuleLabsSyp)
      const cashRuleCollectedSyp = roundMoney(c.cashRuleCollectedSyp)
      const cashRuleConsumablesSyp = roundMoney(c.cashRuleConsumablesSyp)
      const orthoRuleCollectedSyp = roundMoney(c.orthoRuleCollectedSyp)
      const orthoRuleSuppliesSyp = roundMoney(c.orthoRuleSuppliesSyp)
      /** قد يكون سالباً حتى لا تضيع تكاليف الفترة عند الفلترة الشهرية */
      const accrualShareBaseSyp =
        proceduresSyp -
        cashRuleProceduresSyp -
        orthoRuleCollectedSyp -
        (labsForShareSyp - cashRuleLabsSyp - orthoRuleSuppliesSyp)
      /** الإجراءات العامة (قاعدة الجلسات): المحصّل − المستهلكات − مخابرها/تخديرها، × نسبة الطبيب */
      const generalCashBaseSyp = cashRuleCollectedSyp - cashRuleConsumablesSyp - cashRuleLabsSyp
      /** جلسات التقويم: المحصّل − مستلزمات الجلسات، بالتقسيم الثلاثي */
      const orthoSessionBaseSyp = orthoRuleCollectedSyp - orthoRuleSuppliesSyp
      const eliasPct = dentalSharePercentFor({ isElias: true }, ctx)
      const cashRatio = generalCashShareRatio({ sharePercent })
      const orthoRatio = orthoDoctorRatio({ isElias, eliasPercent: eliasPct })
      const shareSyp = combinedShareSyp({
        accrualBaseSyp: accrualShareBaseSyp,
        sharePercent,
        cashBaseSyp: generalCashBaseSyp,
        cashRatio,
        orthoBaseSyp: orthoSessionBaseSyp,
        orthoRatio,
      })
      const hasOrthoRule = orthoRuleCollectedSyp !== 0 || orthoRuleSuppliesSyp !== 0
      const noShare = sharePercent <= 0 && !(hasOrthoRule && orthoRatio > 0)
      return {
        ...c,
        proceduresSyp,
        paidSyp: roundMoney(c.paidSyp),
        remainingSyp: roundMoney(c.remainingSyp),
        labsSyp,
        labsForShareSyp: roundMoney(labsForShareSyp),
        shareBaseSyp: roundMoney(accrualShareBaseSyp + generalCashBaseSyp + orthoSessionBaseSyp),
        accrualShareBaseSyp: roundMoney(accrualShareBaseSyp),
        generalCashBaseSyp: roundMoney(generalCashBaseSyp),
        generalCashSharePercent: Math.round(cashRatio * 1e6) / 1e4,
        cashRuleProceduresSyp,
        cashRuleLabsSyp,
        cashRuleCollectedSyp,
        cashRuleConsumablesSyp,
        orthoRuleCollectedSyp,
        orthoRuleSuppliesSyp,
        orthoSessionBaseSyp: roundMoney(orthoSessionBaseSyp),
        orthoSharePercent: Math.round(orthoRatio * 1e6) / 1e4,
        orthoSupplySyp,
        sharePercent,
        shareSyp,
        noShare,
        netToClinicSyp: roundMoney(proceduresSyp - shareSyp - labsSyp - cashRuleConsumablesSyp),
      }
    })
    .filter((c) => !filterKey || c.key === filterKey || c.userId === filterKey)
    .sort((a, b) => b.proceduresSyp - a.proceduresSyp || a.name.localeCompare(b.name, 'ar'))

  rows.sort((a, b) => {
    if (a.undated !== b.undated) return a.undated ? -1 : 1
    if (a.businessDate !== b.businessDate) return a.businessDate < b.businessDate ? 1 : -1
    if (a.clinicLabel !== b.clinicLabel) return a.clinicLabel.localeCompare(b.clinicLabel, 'ar')
    return (a.patientName || '').localeCompare(b.patientName || '', 'ar')
  })

  return {
    from,
    to,
    sharePercent: ctx.settings.departmentDefaults.dental,
    filters: { clinicKey: filterKey || null },
    clinics,
    rows,
    totals: {
      treatmentCount: rows.filter((r) => r.kind === 'treatment').length,
      labCount: rows.filter((r) => r.kind === 'lab').length,
      proceduresSyp: roundMoney(clinics.reduce((s, c) => s + c.proceduresSyp, 0)),
      paidSyp: roundMoney(clinics.reduce((s, c) => s + c.paidSyp, 0)),
      remainingSyp: roundMoney(clinics.reduce((s, c) => s + c.remainingSyp, 0)),
      labsSyp: roundMoney(clinics.reduce((s, c) => s + c.labsSyp, 0)),
      collectionCount: rows.filter((r) => r.kind === 'collection').length,
      consumableCount: rows.filter((r) => r.kind === 'consumable').length,
      generalCollectedSyp: roundMoney(clinics.reduce((s, c) => s + c.cashRuleCollectedSyp, 0)),
      generalConsumablesSyp: roundMoney(clinics.reduce((s, c) => s + c.cashRuleConsumablesSyp, 0)),
    },
  }
}

/**
 * لوحة المدير: كل مرضى الأسنان مع الحساب الكامل والإجراءات والطبيب لكل إجراء.
 */
export async function listDentalPatientsAccounts({ q = '' } = {}) {
  const patients = await Patient.find(DENTAL_CHART_PATIENT_FILTER)
    .select('name fileNumber phone dentalChart departments')
    .lean()

  const users = await User.find({ role: 'dental_branch' }).select('name').lean()
  const userById = new Map(users.map((u) => [String(u._id), String(u.name || '').trim()]))
  const needle = String(q || '').trim().toLowerCase()
  const settlementMaps = await loadDentalSettlementPaidMaps(patients.map((p) => p._id))
  const unassignedByPatient = new Map(settlementMaps.byPatientUnassigned)

  const rows = []
  for (const p of patients) {
    const procedures = []
    const pid = String(p._id)
    let leftoverUnassigned = unassignedByPatient.get(pid) || 0
    const consumeChartedUnassigned = (tr) => {
      if (!(leftoverUnassigned > 0)) return
      if (settlementPaidForDentalTreatment(tr, settlementMaps) > 0) return
      leftoverUnassigned = Math.max(0, leftoverUnassigned - chartDebtSettlementPaidSyp(tr))
    }
    for (const tooth of p.dentalChart?.teeth || []) {
      for (const tr of tooth.treatments || []) consumeChartedUnassigned(tr)
    }
    for (const tr of p.dentalChart?.generalTreatments || []) consumeChartedUnassigned(tr)
    for (const orthoCase of p.dentalChart?.orthodonticCases || []) {
      for (const inst of orthoCase.installments || []) {
        consumeChartedUnassigned(orthoInstallmentAsTreatment(orthoCase, inst))
      }
    }
    unassignedByPatient.set(pid, leftoverUnassigned)

    const pushProcedure = (tr, { fdi, isGeneral }) => {
      const { cost, paid, desc, include } = treatmentHasAccountContent(tr)
      if (!include) return
      const meta = resolveDoctorMeta(tr, userById)
      const settlementPaid = settlementPaidForDentalTreatment(tr, settlementMaps)
      const extra = Math.max(0, settlementPaid - chartDebtSettlementPaidSyp(tr))
      let paidFinal = roundMoney(Math.min(cost, paid + extra))
      let remaining = Math.max(0, cost - paidFinal)
      let leftover = unassignedByPatient.get(pid) || 0
      if (leftover > 0 && remaining > 0) {
        const take = Math.min(remaining, leftover)
        paidFinal = roundMoney(paidFinal + take)
        remaining = Math.max(0, remaining - take)
        leftover = roundMoney(leftover - take)
        unassignedByPatient.set(pid, leftover)
      }
      const bd = treatmentBusinessDate(tr) || '—'
      const isOrtho = /^تقويم/.test(String(desc || '').trim())
      procedures.push({
        id: tr._id ? String(tr._id) : `${isGeneral ? 'g' : 't'}-${String(p._id)}-${fdi}-${procedures.length}`,
        fdi: isGeneral ? 0 : fdi,
        isGeneral: Boolean(isGeneral),
        businessDate: bd,
        procedureDescription: isGeneral
          ? isOrtho
            ? desc || 'تقويم'
            : generalProcedureLabel(desc)
          : desc || 'إجراء',
        doctorName: meta.name,
        providerUserId: meta.userId,
        noShare: meta.noShare,
        totalCostSyp: cost,
        totalCostUsd: Math.max(0, Number(tr.totalCostUsd) || 0),
        paidSyp: paidFinal,
        remainingSyp: remaining,
        billingStatus: tr.billingItemId
          ? paidFinal >= cost && cost > 0
            ? 'paid'
            : 'pending_payment'
          : paidFinal >= cost && cost > 0
            ? 'paid'
            : cost > 0
              ? 'unlinked'
              : null,
      })
    }

    for (const tooth of p.dentalChart?.teeth || []) {
      const fdi = Number(tooth.fdi) || 0
      for (const tr of tooth.treatments || []) {
        pushProcedure(tr, { fdi, isGeneral: false })
      }
    }
    for (const tr of p.dentalChart?.generalTreatments || []) {
      pushProcedure(tr, { fdi: 0, isGeneral: true })
    }
    for (const orthoCase of p.dentalChart?.orthodonticCases || []) {
      const planCost = orthoCasePlanCostSyp(orthoCase)
      if (isOrthoSessionRule(orthoCase) && planCost > 0) {
        /**
         * جلسات التقويم: الحساب على إجمالي خطة العلاج (مثلاً 700) − المدفوع فعلياً في كل الجلسات (300)
         * = المتبقي (400). الأقساط غير المسدّدة لا تُحسب مرتين لأن المتبقي من الخطة يشملها.
         */
        const title = String(orthoCase.title || 'تقويم').trim() || 'تقويم'
        pushProcedure(
          {
            _id: orthoCase._id,
            procedureDescription: `تقويم — ${title} (خطة العلاج)`,
            totalCostSyp: planCost,
            totalCostUsd: Math.max(0, Number(orthoCase.totalCostUsd) || 0),
            doctorName: orthoCase.doctorName,
            providerUserId: orthoCase.providerUserId,
            providerKey: orthoCase.providerKey,
            businessDate: orthoCasePlanBusinessDate(orthoCase),
            payments: (orthoCase.installments || []).flatMap((inst) => inst.payments || []),
          },
          { fdi: 0, isGeneral: true },
        )
        const last = procedures[procedures.length - 1]
        if (last) {
          last.isOrthoPlan = true
          last.billingStatus = last.remainingSyp > 0 ? 'pending_payment' : 'paid'
        }
        continue
      }
      for (const inst of orthoCase.installments || []) {
        const tr = orthoInstallmentAsTreatment(orthoCase, inst)
        pushProcedure(tr, { fdi: 0, isGeneral: true })
      }
    }

    if (procedures.length === 0 && !(Array.isArray(p.departments) && p.departments.includes('dental'))) {
      continue
    }

    const name = String(p.name || '').trim() || '—'
    const fileNumber = String(p.fileNumber || '').trim()
    if (needle) {
      const hay = `${name} ${fileNumber} ${p.phone || ''}`.toLowerCase()
      if (!hay.includes(needle)) continue
    }

    procedures.sort((a, b) => {
      if (a.businessDate !== b.businessDate) {
        if (a.businessDate === '—') return 1
        if (b.businessDate === '—') return -1
        return a.businessDate < b.businessDate ? 1 : -1
      }
      return a.fdi - b.fdi
    })

    const totalCostSyp = procedures.reduce((s, r) => s + r.totalCostSyp, 0)
    const paidSyp = procedures.reduce((s, r) => s + r.paidSyp, 0)
    const remainingSyp = procedures.reduce((s, r) => s + r.remainingSyp, 0)
    rows.push({
      patientId: String(p._id),
      patientName: name,
      fileNumber,
      phone: String(p.phone || '').trim(),
      procedureCount: procedures.length,
      totalCostSyp: roundMoney(totalCostSyp),
      paidSyp: roundMoney(paidSyp),
      remainingSyp: roundMoney(remainingSyp),
      procedures,
    })
  }

  rows.sort((a, b) => {
    if (b.remainingSyp !== a.remainingSyp) return b.remainingSyp - a.remainingSyp
    return a.patientName.localeCompare(b.patientName, 'ar')
  })

  return {
    patients: rows,
    totals: {
      patientCount: rows.length,
      procedureCount: rows.reduce((s, r) => s + r.procedureCount, 0),
      totalCostSyp: roundMoney(rows.reduce((s, r) => s + r.totalCostSyp, 0)),
      paidSyp: roundMoney(rows.reduce((s, r) => s + r.paidSyp, 0)),
      remainingSyp: roundMoney(rows.reduce((s, r) => s + r.remainingSyp, 0)),
    },
  }
}

