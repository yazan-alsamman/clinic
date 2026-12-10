/**
 * متطلبات د. الياس (كانون الأول 2026):
 *  1) الإجراء العام على نسبة كل طبيب (لا ÷3)، حتى لمريض لديه تقويم.
 *  2) جلسات التقويم: سجل مالي لكل جلسة، مستلزمات الجلسة تُطرح قبل الحصص، التقسيم الثلاثي،
 *     الكاش = المحصّل فقط، والمتبقي = الخطة − المدفوع.
 *  5) تكرار التاج: إعادة إرسال نفس الإجراء لا تُنشئ سجلاً ثانياً، وتاجان حقيقيان يبقيان اثنين.
 * تشغيل: npm test — بلا قاعدة بيانات.
 */
import { test, describe, mock, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'

import { Patient } from '../src/models/Patient.js'
import { User } from '../src/models/User.js'
import { DoctorShareSettings } from '../src/models/DoctorShareSettings.js'
import { PatientDebtSettlement } from '../src/models/PatientDebtSettlement.js'
import {
  GENERAL_PROCEDURE_COMMISSION_RULE,
  openSession,
} from '../src/services/generalProcedureSessions.js'
import {
  ORTHO_SESSION_RULE,
  buildOrthoCaseSessionsView,
  orthoCaseNetInRange,
  triSplit,
} from '../src/services/orthoSessions.js'
import {
  listDentalClinicSessions,
  listDentalPatientsAccounts,
  summarizeDentalChartFinance,
} from '../src/services/dentalFinanceShares.js'
import {
  mergePreviousBillingLinks,
  mergePreviousGeneralBillingLinks,
  mergePreviousOrthoBillingLinks,
  normalizeChartTeeth,
  normalizeOrthodonticCases,
} from '../src/routes/dental.js'
import { aggregateReceptionPaidItems, composeReceptionInventoryPayload } from '../src/routes/billing.js'
import { withKeyedLock } from '../src/utils/keyedMutex.js'

mongoose.set('bufferCommands', false)

const oid = () => new mongoose.Types.ObjectId()
const DR_A = { _id: oid(), name: 'د. سامي', role: 'dental_branch', doctorSharePercent: 30, active: true }
const DR_B = { _id: oid(), name: 'د. رامي', role: 'dental_branch', doctorSharePercent: 40, active: true }
const ORTHO_DR = { _id: oid(), name: 'د. لينا', role: 'dental_branch', doctorSharePercent: 25, active: true }

function fakeQuery(data) {
  const q = {
    select: () => q,
    sort: () => q,
    populate: () => q,
    lean: () => Promise.resolve(data),
    then: (res, rej) => Promise.resolve(data).then(res, rej),
  }
  return q
}

function stub(patients, { users = [DR_A, DR_B, ORTHO_DR], eliasPercent = 0 } = {}) {
  mock.method(Patient, 'find', () => fakeQuery(patients))
  mock.method(User, 'find', () => fakeQuery(users))
  mock.method(DoctorShareSettings, 'findById', () =>
    Promise.resolve({
      _id: 'default',
      departmentDefaults: { laser: 0, dermatology: 50, dental: 40, skin: 0, solarium: 0 },
      virtualProviders: { elias: eliasPercent },
      seededClinicalDefaults: true,
    }),
  )
  mock.method(PatientDebtSettlement, 'find', () => fakeQuery([]))
}

afterEach(() => mock.restoreAll())

function generalTr(doctor, { cost, paid, consumables, date }) {
  const tr = {
    _id: oid(),
    procedureDescription: 'حشوة تجميلية',
    totalCostSyp: cost,
    doctorName: doctor.name,
    providerUserId: doctor._id,
    businessDate: date,
    payments: [],
    commissionRule: GENERAL_PROCEDURE_COMMISSION_RULE,
    sessions: [],
  }
  const s = openSession(tr, { sessionDate: date })
  s.consumables.push({ _id: oid(), name: 'مواد', quantity: 1, amountSyp: consumables, effectiveDate: date })
  tr.payments.push({ _id: oid(), amountSyp: paid, paidAt: date, sessionId: s._id })
  return tr
}

/** خطة 700,000 — الجلسة 1: دفع 300,000 ومستلزمات 50,000؛ الجلسة 2: دفع 200,000 ومستلزمات 20,000+10,000 */
function orthoCase({ rule = ORTHO_SESSION_RULE, doctor = ORTHO_DR } = {}) {
  const s1 = oid()
  const s2 = oid()
  return {
    _id: oid(),
    title: 'تقويم ثابت',
    doctorName: doctor.name,
    providerUserId: doctor._id,
    providerKey: '',
    totalCostSyp: 700_000,
    startedAt: '2026-11-02',
    commissionRule: rule,
    installments: [
      {
        _id: s1,
        amountSyp: 300_000,
        businessDate: '2026-11-02',
        payments: [{ _id: oid(), amountSyp: 300_000, paidAt: '2026-11-02', currency: 'syp' }],
      },
      {
        _id: s2,
        amountSyp: 200_000,
        businessDate: '2026-12-05',
        payments: [{ _id: oid(), amountSyp: 200_000, paidAt: '2026-12-05', currency: 'syp' }],
      },
    ],
    supplies: [
      { _id: oid(), name: 'براكيت', quantity: 10, amountSyp: 50_000, businessDate: '2026-11-02', installmentId: s1 },
      { _id: oid(), name: 'سلك', quantity: 1, amountSyp: 20_000, businessDate: '2026-12-05', installmentId: s2 },
      { _id: oid(), name: 'مطاط', quantity: 4, amountSyp: 10_000, businessDate: '2026-12-05', installmentId: s2 },
    ],
  }
}

const NOV = ['2026-11-01', '2026-11-30']
const DEC = ['2026-12-01', '2026-12-31']

describe('1) الإجراء العام على نسبة كل طبيب — لا تقسيم ثلاثي', () => {
  test('طبيبان بنسبتين مختلفتين: كل طبيب بنسبته على صافي جلسته', async () => {
    const patients = [
      {
        _id: oid(),
        name: 'مريض',
        dentalChart: {
          generalTreatments: [
            generalTr(DR_A, { cost: 600_000, paid: 600_000, consumables: 100_000, date: '2026-11-03' }),
            generalTr(DR_B, { cost: 400_000, paid: 400_000, consumables: 50_000, date: '2026-11-04' }),
          ],
        },
      },
    ]
    stub(patients)
    const sum = await summarizeDentalChartFinance({ from: NOV[0], to: NOV[1] })
    const a = sum.doctors.find((d) => String(d.userId) === String(DR_A._id))
    const b = sum.doctors.find((d) => String(d.userId) === String(DR_B._id))
    assert.equal(a.shareSyp, 150_000) // 500,000 × 30٪
    assert.equal(b.shareSyp, 140_000) // 350,000 × 40٪
    assert.notEqual(a.shareSyp, 166_667)
    assert.notEqual(b.shareSyp, 116_667)
  })

  test('مريض لديه حالة تقويم: إجراؤه العام يبقى على نسبة الطبيب، والتقويم وحده ثلاثي', async () => {
    const patients = [
      {
        _id: oid(),
        name: 'مريض تقويم',
        dentalChart: {
          generalTreatments: [
            generalTr(ORTHO_DR, { cost: 200_000, paid: 200_000, consumables: 20_000, date: '2026-11-10' }),
          ],
          orthodonticCases: [orthoCase()],
        },
      },
    ]
    stub(patients)
    const sum = await summarizeDentalChartFinance({ from: NOV[0], to: NOV[1] })
    const row = sum.doctors.find((d) => String(d.userId) === String(ORTHO_DR._id))
    // عام: 180,000 × 25٪ = 45,000 ؛ تقويم: (300,000 − 50,000) ÷ 3 = 83,333
    assert.equal(row.generalCashBaseSyp, 180_000)
    assert.equal(row.orthoSessionBaseSyp, 250_000)
    assert.equal(row.shareSyp, 45_000 + 83_333)
  })

  test('إجراء عام جديد يأخذ قاعدة الجلسات، والمحفوظ يبقى على قاعدته', () => {
    const prevId = oid()
    const merged = mergePreviousGeneralBillingLinks(
      [{ _id: prevId, commissionRule: '', payments: [] }],
      [{ _id: prevId, payments: [] }, { payments: [], clientKey: 't-new' }],
    )
    assert.equal(merged[0].commissionRule, '')
    assert.equal(merged[1].commissionRule, GENERAL_PROCEDURE_COMMISSION_RULE)
  })
})

describe('2) جلسات التقويم — سجل مالي مستقل لكل جلسة', () => {
  test('700 خطة، دفع 300، مستلزمات 50 → صافي 250، الكاش 300، المتبقي 400', () => {
    const c = orthoCase()
    c.installments = [c.installments[0]]
    c.supplies = [c.supplies[0]]
    const v = buildOrthoCaseSessionsView(c)
    const s = v.sessions[0]
    assert.equal(s.collectedSyp, 300_000) // يدخل الكاش كاملاً
    assert.equal(s.suppliesSyp, 50_000)
    assert.equal(s.netSyp, 250_000) // أساس الحصص بعد المستلزمات
    assert.deepEqual(s.triSplitSyp, [83_333, 83_333, 83_334])
    assert.equal(s.doctorShareSyp, 83_333)
    assert.equal(s.clinicShareSyp, 166_667)
    assert.equal(s.remainingAfterSyp, 400_000)
    assert.equal(v.totals.planSyp, 700_000)
    assert.equal(v.totals.collectedSyp, 300_000)
    assert.equal(v.totals.remainingSyp, 400_000)
    assert.equal(s.supplies[0].quantity, 10)
    assert.equal(s.supplies[0].unitCostSyp, 5_000)
  })

  test('جلستان بدفعات ومستلزمات مختلفة — كل جلسة مستقلة، والمتبقي يتحدث تلقائياً', () => {
    const v = buildOrthoCaseSessionsView(orthoCase())
    assert.deepEqual(
      v.sessions.map((s) => [s.sessionDate, s.collectedSyp, s.suppliesSyp, s.netSyp, s.doctorShareSyp, s.remainingAfterSyp]),
      [
        ['2026-11-02', 300_000, 50_000, 250_000, 83_333, 400_000],
        ['2026-12-05', 200_000, 30_000, 170_000, 56_667, 200_000],
      ],
    )
    assert.equal(v.totals.collectedSyp, 500_000)
    assert.equal(v.totals.remainingSyp, 200_000)
    // مستلزمات الجلسة 2 لا تمس الجلسة 1
    assert.equal(v.sessions[0].supplies.length, 1)
  })

  test('التقسيم الثلاثي: مجموع الأجزاء = الصافي دائماً', () => {
    for (const n of [0, 1, 2, 100, 250_000, 170_000, 999_999]) {
      const parts = triSplit(n)
      assert.equal(parts.length, 3)
      assert.equal(parts[0] + parts[1] + parts[2], n)
    }
  })

  test('التقارير الشهرية: الحصة ثلث صافي كل شهر، والإيراد = المحصّل لا إجمالي الخطة', async () => {
    const patients = [{ _id: oid(), name: 'مريض', dentalChart: { orthodonticCases: [orthoCase()] } }]
    stub(patients)
    const nov = await summarizeDentalChartFinance({ from: NOV[0], to: NOV[1] })
    mock.restoreAll()
    stub(patients)
    const dec = await summarizeDentalChartFinance({ from: DEC[0], to: DEC[1] })
    const n = nov.doctors.find((d) => String(d.userId) === String(ORTHO_DR._id))
    const d = dec.doctors.find((x) => String(x.userId) === String(ORTHO_DR._id))
    assert.equal(nov.totalRevenueSyp, 300_000) // لا 700,000
    assert.equal(n.shareSyp, 83_333) // (300,000 − 50,000) ÷ 3 — لا نسبة الطبيب 25٪
    assert.equal(d.shareSyp, 56_667) // (200,000 − 30,000) ÷ 3
    assert.equal(dec.totalRevenueSyp, 200_000)
    assert.equal(nov.labWorksTotalSyp, 50_000) // المستلزمات تكلفة على القسم
  })

  test('مجموع حصص الفترات = حصة الحالة كاملة (بلا تكرار)', () => {
    const c = orthoCase()
    const all = orthoCaseNetInRange(c, '2000-01-01', '2100-12-31')
    const months = [NOV, DEC].map(([f, t]) => orthoCaseNetInRange(c, f, t).netSyp)
    assert.equal(months[0] + months[1], all.netSyp)
    assert.equal(all.netSyp, buildOrthoCaseSessionsView(c).totals.netSyp)
  })

  test('تقرير عيادات الأسنان يعرض تحصيل ومستلزمات كل جلسة تقويم', async () => {
    const patients = [{ _id: oid(), name: 'مريض', fileNumber: '9', dentalChart: { orthodonticCases: [orthoCase()] } }]
    stub(patients)
    const nov = await listDentalClinicSessions({ from: NOV[0], to: NOV[1] })
    const clinic = nov.clinics.find((c) => c.key === String(ORTHO_DR._id))
    assert.equal(clinic.orthoRuleCollectedSyp, 300_000)
    assert.equal(clinic.orthoRuleSuppliesSyp, 50_000)
    assert.equal(clinic.shareSyp, 83_333)
    assert.equal(nov.rows.filter((r) => r.kind === 'collection' && r.isOrthodontic).length, 1)
    assert.equal(nov.rows.filter((r) => r.isOrthoSupply).length, 1)
  })

  test('حساب المريض: إجمالي الخطة − المدفوع = المتبقي', async () => {
    const patients = [{ _id: oid(), name: 'مريض', fileNumber: '9', dentalChart: { orthodonticCases: [orthoCase()] } }]
    stub(patients)
    const out = await listDentalPatientsAccounts({})
    const p = out.patients[0]
    assert.equal(p.totalCostSyp, 700_000)
    assert.equal(p.paidSyp, 500_000)
    assert.equal(p.remainingSyp, 200_000)
  })

  test('الحالة القديمة (بلا قاعدة) تبقى على حسابها السابق تماماً', async () => {
    const legacy = orthoCase({ rule: '' })
    const patients = [{ _id: oid(), name: 'مريض', dentalChart: { orthodonticCases: [legacy] } }]
    stub(patients)
    const nov = await summarizeDentalChartFinance({ from: NOV[0], to: NOV[1] })
    const row = nov.doctors.find((d) => String(d.userId) === String(ORTHO_DR._id))
    // القديم: الخطة كاملة بتاريخ البدء − مستلزمات تشرين الثاني، × نسبة الطبيب 25٪
    assert.equal(nov.totalRevenueSyp, 700_000)
    assert.equal(row.shareSyp, Math.round((700_000 - 50_000) * 0.25))
  })

  test('حالة جديدة تأخذ قاعدة الجلسات؛ القديمة لا تتحول بصمت؛ ربط المستلزم بجلسة من نفس الحالة فقط', () => {
    const oldCaseId = oid()
    const instId = oid().toString()
    const next = normalizeOrthodonticCases([
      { id: String(oldCaseId), title: 'قديمة', doctorName: 'د', providerUserId: String(ORTHO_DR._id), installments: [] },
      {
        title: 'جديدة',
        doctorName: 'د',
        providerUserId: String(ORTHO_DR._id),
        totalCostSyp: 700_000,
        installments: [{ id: instId, amountSyp: 300_000, businessDate: '2026-11-02' }],
        supplies: [
          { name: 'براكيت', quantity: 10, amountSyp: 50_000, installmentId: instId, businessDate: '2026-01-01' },
          { name: 'غريب', amountSyp: 5_000, installmentId: oid().toString() },
        ],
      },
    ])
    mergePreviousOrthoBillingLinks([{ _id: oldCaseId, commissionRule: '', installments: [] }], next)
    assert.equal(next[0].commissionRule, '')
    assert.equal(next[1].commissionRule, ORTHO_SESSION_RULE)
    assert.equal(String(next[1].supplies[0].installmentId), instId)
    assert.equal(next[1].supplies[0].businessDate, '2026-11-02') // تاريخ الجلسة
    assert.equal(next[1].supplies[0].quantity, 10)
    assert.equal(next[1].supplies[1].installmentId, null)
  })

  test('الكاش = المبلغ المحصّل فقط (300,000) لا إجمالي الخطة ولا الصافي بعد المستلزمات', () => {
    const items = [{ department: 'dental', paymentId: 'p1' }]
    const payById = new Map([['p1', { payCurrency: 'SYP', receivedAmountSyp: 300_000, paymentChannel: 'cash' }]])
    const rollup = aggregateReceptionPaidItems(items, payById)
    const payload = composeReceptionInventoryPayload(rollup, [], 0, {
      businessDate: '2026-11-02',
      dayActive: true,
      usdSypRate: null,
    })
    assert.equal(payload.summary.cash.totalSyp, 300_000)
  })
})

describe('5) تكرار التاج — حفظ مكرر لنفس الإجراء لا يُنشئ سجلاً ثانياً', () => {
  function crown(id) {
    return { id, procedureDescription: 'تاج', totalCostSyp: 500_000, doctorName: DR_A.name, providerUserId: String(DR_A._id) }
  }

  test('الطلب الثاني لنفس التاج (بنفس المفتاح المؤقت) يأخذ _id المحفوظ', () => {
    // الطلب الأول: يحفظه الخادم بـ _id جديد ويحتفظ بالمفتاح
    const first = normalizeChartTeeth([{ fdi: 16, treatments: [crown('t-abc')] }])
    assert.equal(first[0].treatments[0].clientKey, 't-abc')
    first[0].treatments[0]._id = oid()
    first[0].treatments[0].billingItemId = oid()
    const saved = JSON.parse(JSON.stringify(first))
    // الطلب الثاني (الحفظ التلقائي) يرسل نفس التاج بنفس المفتاح المؤقت
    const second = mergePreviousBillingLinks(saved, normalizeChartTeeth([{ fdi: 16, treatments: [crown('t-abc')] }]))
    assert.equal(second[0].treatments.length, 1)
    assert.equal(String(second[0].treatments[0]._id), String(saved[0].treatments[0]._id))
    assert.equal(String(second[0].treatments[0].billingItemId), String(saved[0].treatments[0].billingItemId))
  })

  test('تاجان حقيقيان على نفس السن يبقيان اثنين', () => {
    const saved = normalizeChartTeeth([{ fdi: 16, treatments: [crown('t-1')] }])
    saved[0].treatments[0]._id = oid()
    const prev = JSON.parse(JSON.stringify(saved))
    const next = mergePreviousBillingLinks(
      prev,
      normalizeChartTeeth([{ fdi: 16, treatments: [{ ...crown(String(prev[0].treatments[0]._id)) }, crown('t-2')] }]),
    )
    assert.equal(next[0].treatments.length, 2)
    assert.equal(String(next[0].treatments[0]._id), String(prev[0].treatments[0]._id))
    assert.equal(next[0].treatments[1]._id, undefined) // تاج جديد مستقل → سجل جديد
  })

  test('الطلبات المتزامنة لنفس المريض تُنفّذ بالتتابع', async () => {
    const order = []
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    await Promise.all([
      withKeyedLock('p1', async () => {
        order.push('a-start')
        await wait(20)
        order.push('a-end')
      }),
      withKeyedLock('p1', async () => {
        order.push('b-start')
        order.push('b-end')
      }),
    ])
    assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end'])
  })
})
