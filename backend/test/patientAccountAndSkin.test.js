/**
 * 3) الحساب المالي الموحّد للمريض (قائمة المرضى + ملف المريض من نفس الخدمة)
 * 4) تقارير قسم البشرة والفلاتر الزمنية
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'

import { computePatientAccount } from '../src/services/patientFinancialSummary.js'
import { buildSkinSessionRows, resolveSkinPeriod, summarizeSkinRows } from '../src/services/skinAnalytics.js'

const oid = () => new mongoose.Types.ObjectId()

function item(extra) {
  return {
    _id: oid(),
    clinicalSessionId: oid(),
    department: 'skin',
    procedureLabel: 'خدمة',
    amountDueSyp: 100_000,
    effectiveAmountDueSyp: 100_000,
    businessDate: '2026-11-05',
    status: 'pending_payment',
    ...extra,
  }
}

describe('3) الحساب المالي للمريض', () => {
  test('تقويم 700 دُفع منه 300: الإجمالي 700، المدفوع 300، المتبقي 400', () => {
    const inst = item({ department: 'dental', amountDueSyp: 300_000, effectiveAmountDueSyp: 300_000, status: 'paid' })
    const acc = computePatientAccount({
      items: [inst],
      payments: [{ _id: oid(), billingItemId: inst._id, amountSyp: 300_000, receivedAt: new Date('2026-11-02T10:00:00') }],
      orthodonticCases: [{ _id: oid(), title: 'تقويم', totalCostSyp: 700_000, installments: [{ amountSyp: 300_000 }] }],
    })
    assert.equal(acc.totalSyp, 700_000)
    assert.equal(acc.paidSyp, 300_000)
    assert.equal(acc.remainingSyp, 400_000)
    assert.equal(acc.byDepartment.dental.remainingSyp, 400_000)
  })

  test('دفعة جزئية ثم تسديد ذمة: المتبقي يتحدث تلقائياً، والإجمالي = المدفوع + المتبقي', () => {
    const a = item({ status: 'paid' })
    const b = item({ status: 'pending_payment', businessDate: '2026-11-08' })
    const pays = [{ _id: oid(), billingItemId: a._id, amountSyp: 60_000, receivedAmountSyp: 60_000, settlementDeltaSyp: -40_000 }]
    const before = computePatientAccount({ items: [a, b], payments: pays })
    assert.deepEqual([before.totalSyp, before.paidSyp, before.remainingSyp], [200_000, 60_000, 140_000])
    const after = computePatientAccount({
      items: [a, b],
      payments: pays,
      settlements: [
        { _id: oid(), businessDate: '2026-11-10', appliedToDebtSyp: 40_000, departmentAllocations: [{ department: 'skin', amountSyp: 40_000, billingItemId: a._id }] },
      ],
    })
    assert.deepEqual([after.totalSyp, after.paidSyp, after.remainingSyp], [200_000, 100_000, 100_000])
    assert.equal(after.totalSyp, after.paidSyp + after.remainingSyp)
    assert.equal(after.paymentHistory.length, 2)
  })

  test('الملغى وشحن الرصيد وجلسات الباكج المدفوع لا تُحسب خدمات؛ الرصيد الإضافي المطبّق يُعد مدفوعاً', () => {
    const paid = item({ status: 'paid' })
    const acc = computePatientAccount({
      items: [
        paid,
        item({ status: 'cancelled' }),
        item({ isCreditTopUp: true, status: 'paid' }),
        item({ isPackagePrepaid: true, amountDueSyp: 0, effectiveAmountDueSyp: 0 }),
      ],
      payments: [{ _id: oid(), billingItemId: paid._id, amountSyp: 70_000, creditAppliedSyp: 30_000 }],
    })
    assert.equal(acc.totalSyp, 100_000)
    assert.equal(acc.paidSyp, 100_000)
    assert.equal(acc.remainingSyp, 0)
  })

  test('المبلغ غير المحصّل لا يُعد مدفوعاً (بند معلّق)', () => {
    const acc = computePatientAccount({ items: [item({})] })
    assert.deepEqual([acc.totalSyp, acc.paidSyp, acc.remainingSyp], [100_000, 0, 100_000])
  })

  test('تسديد ذمة بلا بند محدد يُوزَّع على أقدم بند مفتوح في القسم', () => {
    const old = item({ status: 'paid', businessDate: '2026-10-01' })
    const recent = item({ status: 'paid', businessDate: '2026-11-01' })
    const acc = computePatientAccount({
      items: [recent, old],
      payments: [
        { _id: oid(), billingItemId: old._id, amountSyp: 50_000 },
        { _id: oid(), billingItemId: recent._id, amountSyp: 50_000 },
      ],
      settlements: [{ _id: oid(), appliedToDebtSyp: 30_000, departmentAllocations: [{ department: 'skin', amountSyp: 30_000 }] }],
    })
    const oldLine = acc.lines.find((l) => l.id === String(old._id))
    assert.equal(oldLine.paidSyp, 80_000)
    assert.equal(acc.remainingSyp, 70_000)
  })
})

describe('4) تقارير قسم البشرة', () => {
  const P1 = oid()
  const P2 = oid()
  function session(patientId, date, service, extra = {}) {
    return { _id: oid(), patientId, businessDate: date, procedureDescription: service, ...extra }
  }

  function dataset() {
    const s1 = session(P1, '2026-11-03', 'VIP')
    const s2 = session(P1, '2026-11-10', 'عادي')
    const s3 = session(P2, '2026-11-12', 'VIP')
    const s4 = session(P2, '2026-11-13', 'كاربوكسي') // بلا بند = مجانية
    const i1 = item({ clinicalSessionId: s1._id, amountDueSyp: 200_000, effectiveAmountDueSyp: 200_000, status: 'paid' })
    const i2 = item({ clinicalSessionId: s2._id, status: 'paid' })
    const i3 = item({ clinicalSessionId: s3._id, amountDueSyp: 200_000, effectiveAmountDueSyp: 200_000 })
    s1.billingItemId = i1._id
    s2.billingItemId = i2._id
    s3.billingItemId = i3._id
    return {
      sessions: [s1, s2, s3, s4],
      items: [i1, i2, i3],
      payments: [
        { _id: oid(), billingItemId: i1._id, amountSyp: 200_000, receivedAt: new Date('2026-11-03T12:00:00') },
        { _id: oid(), billingItemId: i2._id, amountSyp: 40_000, receivedAt: new Date('2026-11-10T12:00:00') },
      ],
      settlements: [
        {
          _id: oid(),
          patientId: P1,
          businessDate: '2026-11-20',
          departmentAllocations: [{ department: 'skin', amountSyp: 25_000, billingItemId: i2._id }],
        },
      ],
    }
  }

  test('لكل جلسة: التاريخ، الخدمة، القيمة، المدفوع، المتبقي، ودفعاتها', () => {
    const rows = buildSkinSessionRows(dataset())
    const p1Second = rows.find((r) => r.patientId === String(P1) && r.sessionDate === '2026-11-10')
    assert.equal(p1Second.service, 'عادي')
    assert.equal(p1Second.valueSyp, 100_000)
    assert.equal(p1Second.paidSyp, 65_000)
    assert.equal(p1Second.remainingSyp, 35_000)
    assert.equal(p1Second.payments.length, 2)
    const free = rows.find((r) => r.service === 'كاربوكسي')
    assert.equal(free.status, 'free')
    assert.equal(free.valueSyp, 0)
  })

  test('إحصائيات القسم: قيمة الخدمات والمحصّل والمتبقي منفصلة، جدول المرضى، الخدمات الأكثر استخداماً', () => {
    const rows = buildSkinSessionRows(dataset())
    const sum = summarizeSkinRows(rows, {
      patientsById: new Map([
        [String(P1), { name: 'مريضة أ', fileNumber: '1' }],
        [String(P2), { name: 'مريضة ب', fileNumber: '2' }],
      ]),
    })
    assert.equal(sum.totals.sessionCount, 4)
    assert.equal(sum.totals.patientCount, 2)
    assert.equal(sum.totals.totalServiceValueSyp, 500_000)
    assert.equal(sum.totals.totalCollectedSyp, 265_000)
    assert.equal(sum.totals.totalOutstandingSyp, 235_000)
    assert.equal(sum.totals.totalServiceValueSyp, sum.totals.totalCollectedSyp + sum.totals.totalOutstandingSyp)
    const a = sum.patients.find((p) => p.patientId === String(P1))
    assert.deepEqual([a.sessions, a.totalSyp, a.paidSyp, a.remainingSyp], [2, 300_000, 265_000, 35_000])
    assert.equal(sum.services[0].service, 'VIP')
    assert.equal(sum.services[0].sessions, 2)
  })

  test('الفلاتر الزمنية', () => {
    const today = '2026-12-10'
    assert.deepEqual(resolveSkinPeriod({ period: 'today', today }), { period: 'today', from: today, to: today })
    assert.deepEqual(resolveSkinPeriod({ period: 'last7', today }), { period: 'last7', from: '2026-12-04', to: today })
    assert.deepEqual(resolveSkinPeriod({ period: 'last30', today }), { period: 'last30', from: '2026-11-11', to: today })
    assert.deepEqual(resolveSkinPeriod({ period: 'this_month', today }), { period: 'this_month', from: '2026-12-01', to: today })
    assert.deepEqual(resolveSkinPeriod({ period: 'last_month', today }), { period: 'last_month', from: '2026-11-01', to: '2026-11-30' })
    assert.deepEqual(resolveSkinPeriod({ period: 'last_month', today: '2027-01-15' }), {
      period: 'last_month',
      from: '2026-12-01',
      to: '2026-12-31',
    })
    assert.deepEqual(resolveSkinPeriod({ period: 'custom', from: '2026-11-30', to: '2026-11-01', today }), {
      period: 'custom',
      from: '2026-11-01',
      to: '2026-11-30',
    })
    assert.throws(() => resolveSkinPeriod({ period: 'custom', from: 'x', to: '', today }), (e) => e.status === 400)
  })
})
