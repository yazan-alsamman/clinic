import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError } from '../api/client'
import { useAuth } from '../context/AuthContext'
import { fmtSyp } from '../utils/accountFormat'
import { SkinStatTile, type SkinTotals } from '../components/PatientSkinStats'

type Period = 'today' | 'last7' | 'last30' | 'this_month' | 'last_month' | 'custom'

const PERIODS: { key: Period; label: string }[] = [
  { key: 'today', label: 'اليوم' },
  { key: 'last7', label: 'آخر 7 أيام' },
  { key: 'last30', label: 'آخر 30 يوماً' },
  { key: 'this_month', label: 'هذا الشهر' },
  { key: 'last_month', label: 'الشهر السابق' },
  { key: 'custom', label: 'فترة مخصصة' },
]

interface SkinPatientRow {
  patientId: string
  patientName: string
  fileNumber: string
  sessions: number
  totalSyp: number
  paidSyp: number
  remainingSyp: number
  lastSessionDate: string
}

interface SkinDashboard {
  period: Period
  from: string
  to: string
  totals: SkinTotals
  patients: SkinPatientRow[]
  services: { service: string; sessions: number; patientCount: number; totalSyp: number; paidSyp: number }[]
}

type SortKey = 'remainingSyp' | 'sessions' | 'totalSyp' | 'paidSyp' | 'patientName'

/** تقارير وإحصائيات قسم البشرة حسب الفترة */
export function SkinAnalyticsPage() {
  const { user } = useAuth()
  const allowed = user?.role === 'super_admin'
  const [period, setPeriod] = useState<Period>('this_month')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [data, setData] = useState<SkinDashboard | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('remainingSyp')

  const load = useCallback(async () => {
    if (!allowed) return
    if (period === 'custom' && (!customFrom || !customTo)) return
    setLoading(true)
    setErr('')
    try {
      const qs = new URLSearchParams({ period })
      if (period === 'custom') {
        qs.set('from', customFrom)
        qs.set('to', customTo)
      }
      setData(await api<SkinDashboard>(`/api/skin/analytics?${qs.toString()}`))
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'تعذر تحميل تقرير البشرة')
    } finally {
      setLoading(false)
    }
  }, [allowed, period, customFrom, customTo])

  useEffect(() => {
    void load()
  }, [load])

  const patients = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = (data?.patients || []).filter(
      (p) => !q || p.patientName.toLowerCase().includes(q) || p.fileNumber.toLowerCase().includes(q),
    )
    return [...list].sort((a, b) =>
      sortKey === 'patientName' ? a.patientName.localeCompare(b.patientName, 'ar') : b[sortKey] - a[sortKey],
    )
  }, [data, search, sortKey])

  if (!allowed) {
    return (
      <>
        <h1 className="page-title">تقارير البشرة</h1>
        <p className="page-desc">هذه الصفحة لمدير النظام فقط.</p>
      </>
    )
  }

  const t = data?.totals
  const sortTh = (key: SortKey, label: string) => (
    <th style={{ cursor: 'pointer', whiteSpace: 'nowrap' }} onClick={() => setSortKey(key)}>
      {label}
      {sortKey === key ? ' ▾' : ''}
    </th>
  )

  return (
    <>
      <h1 className="page-title">تقارير قسم البشرة</h1>
      <p className="page-desc">
        قيمة الخدمات المقدّمة والمبالغ المحصّلة فعلياً والمتبقي على المرضى — كلٌّ على حدة — لجلسات البشرة ضمن الفترة.
      </p>

      <div className="card" style={{ marginBottom: '1rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
        {PERIODS.map((p) => (
          <button
            key={p.key}
            type="button"
            className={period === p.key ? 'btn btn-primary' : 'btn btn-secondary'}
            onClick={() => setPeriod(p.key)}
          >
            {p.label}
          </button>
        ))}
        {period === 'custom' ? (
          <span style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <label>
              من{' '}
              <input type="date" className="input" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
            </label>
            <label>
              إلى <input type="date" className="input" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
            </label>
          </span>
        ) : null}
        {data ? (
          <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginInlineStart: 'auto' }}>
            {data.from} ← {data.to}
            {loading ? ' · جاري التحديث…' : ''}
          </span>
        ) : null}
      </div>

      {err ? <p style={{ color: 'var(--danger)' }}>{err}</p> : null}
      {period === 'custom' && (!customFrom || !customTo) ? (
        <p style={{ color: 'var(--text-muted)' }}>اختر تاريخ البداية والنهاية.</p>
      ) : null}
      {!data && loading ? <p style={{ color: 'var(--text-muted)' }}>جاري التحميل…</p> : null}

      {t ? (
        <>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
            <SkinStatTile label="عدد الجلسات" value={String(t.sessionCount)} />
            <SkinStatTile label="عدد المرضى" value={String(t.patientCount)} />
            <SkinStatTile label="إجمالي قيمة الخدمات" value={fmtSyp(t.totalServiceValueSyp)} />
            <SkinStatTile label="المحصّل فعلياً" value={fmtSyp(t.totalCollectedSyp)} tone="success" />
            <SkinStatTile
              label="المتبقي على المرضى"
              value={fmtSyp(t.totalOutstandingSyp)}
              tone={t.totalOutstandingSyp > 0 ? 'danger' : 'success'}
            />
            <SkinStatTile label="متوسط قيمة الجلسة" value={fmtSyp(t.averageSessionValueSyp)} />
          </div>
          <p style={{ marginTop: 0, fontSize: '0.84rem', color: 'var(--text-muted)' }}>
            المقبوض نقداً لقسم البشرة بتواريخ داخل الفترة (يشمل تسديد ذمم جلسات سابقة): {fmtSyp(t.cashCollectedInPeriodSyp)}
            {t.freeSessionCount > 0 ? ` · جلسات بدون رسم: ${t.freeSessionCount}` : ''}
          </p>

          <div style={{ display: 'grid', gap: '1rem', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 28rem), 1fr))' }}>
            <div className="card" style={{ margin: 0 }}>
              <h3 style={{ marginTop: 0 }}>الخدمات الأكثر استخداماً</h3>
              {data!.services.length === 0 ? (
                <p style={{ color: 'var(--text-muted)' }}>لا جلسات في هذه الفترة.</p>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>الخدمة</th>
                        <th>الجلسات</th>
                        <th>المرضى</th>
                        <th>القيمة</th>
                        <th>المحصّل</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data!.services.map((s) => (
                        <tr key={s.service}>
                          <td>{s.service}</td>
                          <td>{s.sessions}</td>
                          <td>{s.patientCount}</td>
                          <td>{fmtSyp(s.totalSyp)}</td>
                          <td>{fmtSyp(s.paidSyp)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="card" style={{ marginTop: '1rem' }}>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
              <h3 style={{ margin: 0 }}>مرضى قسم البشرة</h3>
              <input
                className="input"
                style={{ maxWidth: '16rem' }}
                placeholder="بحث بالاسم أو رقم الإضبارة"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {patients.length === 0 ? (
              <p style={{ color: 'var(--text-muted)' }}>لا مرضى.</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {sortTh('patientName', 'المريض')}
                      {sortTh('sessions', 'الجلسات')}
                      {sortTh('totalSyp', 'إجمالي المبلغ')}
                      {sortTh('paidSyp', 'المدفوع')}
                      {sortTh('remainingSyp', 'المتبقي')}
                      <th>آخر جلسة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {patients.map((p) => (
                      <tr key={p.patientId}>
                        <td>
                          <Link to={`/patients/${p.patientId}?tab=skin_care`}>{p.patientName}</Link>
                          {p.fileNumber ? (
                            <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}> · {p.fileNumber}</span>
                          ) : null}
                        </td>
                        <td>{p.sessions}</td>
                        <td>{fmtSyp(p.totalSyp)}</td>
                        <td>{fmtSyp(p.paidSyp)}</td>
                        <td style={{ color: p.remainingSyp > 0 ? 'var(--danger)' : undefined }}>{fmtSyp(p.remainingSyp)}</td>
                        <td>{p.lastSessionDate || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </>
  )
}
