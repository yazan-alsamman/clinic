import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../api/client'
import type { PatientAccountBrief } from '../types'
import { deptLabel, fmtSyp } from '../utils/accountFormat'

/** الحساب المالي للمريض — يُعرض في قائمة المرضى (ملخص) وفي ملف المريض (تفصيل) من نفس خدمة الخادم */


/** ملخص بجانب اسم المريض في قائمة المرضى */
export function PatientAccountBadge({ account }: { account?: PatientAccountBrief | null }) {
  if (!account) return null
  const owes = account.remainingSyp > 0
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: '0.15rem',
        fontSize: '0.8rem',
        whiteSpace: 'nowrap',
        minWidth: '9.5rem',
      }}
      title={`إجمالي الحساب ${fmtSyp(account.totalSyp)} — المدفوع ${fmtSyp(account.paidSyp)} — المتبقي ${fmtSyp(account.remainingSyp)}`}
    >
      <span style={{ fontWeight: 700, color: owes ? 'var(--danger)' : 'var(--success, #16a34a)' }}>
        {owes ? `متبقٍ: ${fmtSyp(account.remainingSyp)}` : 'لا متبقٍ'}
      </span>
      <span style={{ color: 'var(--text-muted)' }}>
        الإجمالي {fmtSyp(account.totalSyp)} · المدفوع {fmtSyp(account.paidSyp)}
      </span>
    </div>
  )
}

export interface PatientAccountLine {
  kind: 'billing_item' | 'ortho_plan_unbilled'
  id: string
  department: string
  label: string
  serviceDate: string
  status: string
  valueSyp: number
  paidSyp: number
  remainingSyp: number
}

export interface PatientPaymentEntry {
  kind: 'billing_payment' | 'debt_settlement'
  id: string
  date: string
  at: string | null
  department: string
  label: string
  appliedSyp: number
  receivedSyp: number
  creditAppliedSyp: number
  payCurrency: string
  receivedAmountUsd: number
  paymentChannel: 'cash' | 'bank'
}

export interface PatientAccount {
  totalSyp: number
  paidSyp: number
  remainingSyp: number
  byDepartment: Record<string, { totalSyp: number; paidSyp: number; remainingSyp: number; count: number }>
  lines: PatientAccountLine[]
  paymentHistory: PatientPaymentEntry[]
  outstandingDebtSyp: number
  outstandingDebtUsd: number
  prepaidCreditSyp: number
  prepaidCreditDentalSyp: number
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'danger' | 'success' }) {
  return (
    <div className="card" style={{ padding: '0.75rem 1rem', flex: '1 1 10rem', margin: 0 }}>
      <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{label}</div>
      <div
        style={{
          fontSize: '1.2rem',
          fontWeight: 700,
          color: tone === 'danger' ? 'var(--danger)' : tone === 'success' ? 'var(--success, #16a34a)' : undefined,
        }}
      >
        {value}
      </div>
    </div>
  )
}

function statusLabel(l: PatientAccountLine) {
  if (l.kind === 'ortho_plan_unbilled') return 'جلسات قادمة'
  if (l.remainingSyp <= 0) return 'مسدّد'
  if (l.paidSyp > 0) return 'مدفوع جزئياً'
  return l.status === 'pending_payment' ? 'بانتظار التحصيل' : 'غير مسدّد'
}

/**
 * التفصيل الكامل في ملف المريض: إجمالي الحساب / المدفوع / المتبقي، التوزيع حسب القسم،
 * بنود الخدمات وسجل الدفعات بتواريخها. `reloadKey` يتغير بعد كل دفعة لتحديث الأرقام.
 */
export function PatientFinancialAccountPanel({ patientId, reloadKey = 0 }: { patientId: string; reloadKey?: number }) {
  const [account, setAccount] = useState<PatientAccount | null>(null)
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [showAllLines, setShowAllLines] = useState(false)

  const load = useCallback(async () => {
    setErr('')
    try {
      const data = await api<{ account: PatientAccount }>(`/api/patients/${patientId}/financial-summary`)
      setAccount(data.account)
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'تعذر تحميل الحساب المالي')
    } finally {
      setLoading(false)
    }
  }, [patientId])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  if (loading && !account) return <p style={{ color: 'var(--text-muted)' }}>جاري تحميل الحساب المالي…</p>
  if (err && !account) return <p style={{ color: 'var(--danger)' }}>{err}</p>
  if (!account) return null

  const depts = Object.entries(account.byDepartment).filter(([, v]) => v.count > 0)
  const lines = showAllLines ? account.lines : account.lines.slice(0, 15)

  return (
    <div>
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <Stat label="إجمالي الحساب" value={fmtSyp(account.totalSyp)} />
        <Stat label="إجمالي المدفوع" value={fmtSyp(account.paidSyp)} tone="success" />
        <Stat
          label="المتبقي"
          value={fmtSyp(account.remainingSyp)}
          tone={account.remainingSyp > 0 ? 'danger' : 'success'}
        />
        {account.prepaidCreditSyp + account.prepaidCreditDentalSyp > 0 ? (
          <Stat label="رصيد إضافي للمريض" value={fmtSyp(account.prepaidCreditSyp + account.prepaidCreditDentalSyp)} />
        ) : null}
      </div>
      {account.outstandingDebtUsd > 0 ? (
        <p style={{ marginTop: 0, color: 'var(--danger)', fontSize: '0.85rem' }}>
          ذمة بالدولار: {account.outstandingDebtUsd.toLocaleString('en-US')} $
        </p>
      ) : null}

      {depts.length > 1 ? (
        <div className="table-wrap" style={{ marginBottom: '1rem' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>القسم</th>
                <th>الإجمالي</th>
                <th>المدفوع</th>
                <th>المتبقي</th>
              </tr>
            </thead>
            <tbody>
              {depts.map(([d, v]) => (
                <tr key={d}>
                  <td>{deptLabel(d)}</td>
                  <td>{fmtSyp(v.totalSyp)}</td>
                  <td>{fmtSyp(v.paidSyp)}</td>
                  <td style={{ color: v.remainingSyp > 0 ? 'var(--danger)' : undefined }}>{fmtSyp(v.remainingSyp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <h4 style={{ margin: '0.5rem 0' }}>الخدمات المسجّلة</h4>
      {account.lines.length === 0 ? (
        <p style={{ color: 'var(--text-muted)' }}>لا خدمات مسجّلة.</p>
      ) : (
        <div className="table-wrap" style={{ marginBottom: '1rem' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>التاريخ</th>
                <th>القسم</th>
                <th>الخدمة</th>
                <th>القيمة</th>
                <th>المدفوع</th>
                <th>المتبقي</th>
                <th>الحالة</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.serviceDate || '—'}</td>
                  <td>{deptLabel(l.department)}</td>
                  <td>{l.label || '—'}</td>
                  <td>{fmtSyp(l.valueSyp)}</td>
                  <td>{fmtSyp(l.paidSyp)}</td>
                  <td style={{ color: l.remainingSyp > 0 ? 'var(--danger)' : undefined }}>{fmtSyp(l.remainingSyp)}</td>
                  <td>{statusLabel(l)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {account.lines.length > 15 ? (
            <button type="button" className="btn btn-secondary" style={{ marginTop: '0.5rem' }} onClick={() => setShowAllLines((v) => !v)}>
              {showAllLines ? 'عرض أقل' : `عرض الكل (${account.lines.length})`}
            </button>
          ) : null}
        </div>
      )}

      <h4 style={{ margin: '0.5rem 0' }}>سجل الدفعات</h4>
      {account.paymentHistory.length === 0 ? (
        <p style={{ color: 'var(--text-muted)' }}>لا دفعات مسجّلة.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>التاريخ</th>
                <th>النوع</th>
                <th>القسم</th>
                <th>البيان</th>
                <th>المطبّق على الحساب</th>
                <th>المستلم</th>
                <th>الطريقة</th>
              </tr>
            </thead>
            <tbody>
              {account.paymentHistory.map((p) => (
                <tr key={`${p.kind}-${p.id}`}>
                  <td>{p.at ? new Date(p.at).toLocaleString('ar-SY', { dateStyle: 'short', timeStyle: 'short' }) : p.date}</td>
                  <td>{p.kind === 'debt_settlement' ? 'تسديد ذمة' : 'تحصيل'}</td>
                  <td>{p.department.split('، ').map(deptLabel).join('، ')}</td>
                  <td>{p.label || '—'}</td>
                  <td>
                    {fmtSyp(p.appliedSyp)}
                    {p.creditAppliedSyp > 0 ? (
                      <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}> (منه رصيد {fmtSyp(p.creditAppliedSyp)})</span>
                    ) : null}
                  </td>
                  <td>
                    {p.payCurrency === 'USD' && p.receivedAmountUsd > 0
                      ? `${p.receivedAmountUsd.toLocaleString('en-US')} $`
                      : fmtSyp(p.receivedSyp)}
                  </td>
                  <td>{p.paymentChannel === 'bank' ? 'بنك' : 'نقدي'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
