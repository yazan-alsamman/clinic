import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/client'
import { fmtSyp, skinStatusLabel } from '../utils/accountFormat'

export interface SkinSessionRow {
  id: string
  patientId: string
  sessionDate: string
  service: string
  notes: string
  status: string
  listPriceSyp: number
  discountPercent: number
  valueSyp: number
  paidSyp: number
  remainingSyp: number
  payments: { kind: string; date: string; amountSyp: number }[]
}

export interface SkinTotals {
  sessionCount: number
  patientCount: number
  totalServiceValueSyp: number
  totalCollectedSyp: number
  totalOutstandingSyp: number
  cashCollectedInPeriodSyp: number
  freeSessionCount: number
  averageSessionValueSyp: number
}

interface PatientSkinHistory {
  sessions: SkinSessionRow[]
  totals: SkinTotals
  services: { service: string; sessions: number; totalSyp: number; paidSyp: number }[]
  paymentHistory: { kind: string; date: string; amountSyp: number; sessionDate: string; service: string }[]
}


export function SkinStatTile({ label, value, tone }: { label: string; value: string; tone?: 'danger' | 'success' }) {
  return (
    <div className="card" style={{ padding: '0.7rem 1rem', flex: '1 1 9.5rem', margin: 0 }}>
      <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{label}</div>
      <div
        style={{
          fontSize: '1.15rem',
          fontWeight: 700,
          color: tone === 'danger' ? 'var(--danger)' : tone === 'success' ? 'var(--success)' : undefined,
        }}
      >
        {value}
      </div>
    </div>
  )
}

/** إحصائيات البشرة لمريض واحد: عدد الجلسات، قيمة كل جلسة ومدفوعها ومتبقيها، والإجماليات وسجل الدفعات */
export function PatientSkinStats({ patientId, reloadKey = 0 }: { patientId: string; reloadKey?: number }) {
  const [data, setData] = useState<PatientSkinHistory | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const d = await api<PatientSkinHistory>(`/api/skin/patients/${encodeURIComponent(patientId)}/history`)
        if (!cancelled) {
          setData(d)
          setErr('')
        }
      } catch (e) {
        if (!cancelled) setErr(e instanceof ApiError ? e.message : 'تعذر تحميل إحصائيات البشرة')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [patientId, reloadKey])

  if (err) return <p style={{ color: 'var(--danger)' }}>{err}</p>
  if (!data) return <p style={{ color: 'var(--text-muted)' }}>جاري تحميل إحصائيات البشرة…</p>
  const t = data.totals

  return (
    <div style={{ marginBottom: '1.25rem' }}>
      <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.85rem' }}>
        <SkinStatTile label="عدد جلسات البشرة" value={String(t.sessionCount)} />
        <SkinStatTile label="إجمالي المستحق" value={fmtSyp(t.totalServiceValueSyp)} />
        <SkinStatTile label="إجمالي المدفوع" value={fmtSyp(t.totalCollectedSyp)} tone="success" />
        <SkinStatTile
          label="المتبقي"
          value={fmtSyp(t.totalOutstandingSyp)}
          tone={t.totalOutstandingSyp > 0 ? 'danger' : 'success'}
        />
      </div>
      {data.sessions.length > 0 ? (
        <div className="table-wrap" style={{ marginBottom: '0.85rem' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>تاريخ الجلسة</th>
                <th>الخدمة</th>
                <th>التكلفة</th>
                <th>المدفوع</th>
                <th>المتبقي</th>
                <th>الحالة</th>
                <th>الدفعات</th>
              </tr>
            </thead>
            <tbody>
              {data.sessions.map((r, i) => (
                <tr key={r.id}>
                  <td>{data.sessions.length - i}</td>
                  <td>{r.sessionDate}</td>
                  <td>{r.service}</td>
                  <td>
                    {fmtSyp(r.valueSyp)}
                    {r.discountPercent > 0 ? (
                      <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}> (خصم {r.discountPercent}%)</span>
                    ) : null}
                  </td>
                  <td>{fmtSyp(r.paidSyp)}</td>
                  <td style={{ color: r.remainingSyp > 0 ? 'var(--danger)' : undefined }}>{fmtSyp(r.remainingSyp)}</td>
                  <td>{skinStatusLabel(r)}</td>
                  <td style={{ fontSize: '0.8rem' }}>
                    {r.payments.length
                      ? r.payments
                          .map((p) => `${p.date}: ${fmtSyp(p.amountSyp)}${p.kind === 'debt_settlement' ? ' (تسديد ذمة)' : ''}`)
                          .join(' · ')
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {data.services.length > 1 ? (
        <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
          الخدمات: {data.services.map((s) => `${s.service} (${s.sessions})`).join('، ')}
        </p>
      ) : null}
    </div>
  )
}
