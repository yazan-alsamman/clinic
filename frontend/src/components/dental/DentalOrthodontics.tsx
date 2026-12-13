import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../../api/client'
import { useAuth } from '../../context/AuthContext'
import { useClinic } from '../../context/ClinicContext'
import {
  emptyOrthodonticCase,
  emptyOrthoInstallment,
  emptyOrthoSupply,
  formatEnteredAmount,
  formatInstallmentRemaining,
  installmentPaidNative,
  installmentPaidTotal,
  installmentRemaining,
  normalizeOrthodonticCase,
  normalizeOrthoInstallment,
  normalizeOrthoSupply,
  orthoSupplyHasData,
  orthodonticCaseHasData,
  type DentalChartDto,
  type DentalOrthodonticCase,
  type DentalOrthoInstallment,
  type DentalOrthoSupply,
  type OrthoCaseSessionsView,
} from './dentalChartTypes'

const ORTHO_SESSION_RULE = 'ortho_sessions_v1'

function fmtSyp(n: number | null | undefined) {
  return `${Math.round(Number(n) || 0).toLocaleString('ar-SY')} ل.س`
}

type SessionSupplyDraft = { name: string; quantity: number; costSyp: number }
import type { DentalProviderOption } from './ToothTreatmentModal'

type Props = {
  patientId: string
  canEdit: boolean
  /** بعد حذف مدير النظام لحالة أو دفعة محصّلة، لتحديث الجلسات والرصيد في الملف */
  onFinanceChanged?: () => void | Promise<void>
}

function todayIsoDate() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function DentalOrthodontics({ patientId, canEdit, onFinanceChanged }: Props) {
  const { user } = useAuth()
  const canForceDelete = user?.role === 'super_admin'
  const { usdSypRate } = useClinic()
  const rate = usdSypRate != null && usdSypRate > 0 ? usdSypRate : null

  const [cases, setCases] = useState<DentalOrthodonticCase[]>([])
  const [providers, setProviders] = useState<DentalProviderOption[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const [okMsg, setOkMsg] = useState('')

  const [title, setTitle] = useState('تقويم')
  const [providerId, setProviderId] = useState('')
  const [totalCostSyp, setTotalCostSyp] = useState(0)
  const [totalCostUsd, setTotalCostUsd] = useState(0)
  const [startedAt, setStartedAt] = useState(todayIsoDate)
  const [notes, setNotes] = useState('')
  const [draftSupplies, setDraftSupplies] = useState<DentalOrthoSupply[]>([])
  const [supplyName, setSupplyName] = useState('')
  const [supplyAmountSyp, setSupplyAmountSyp] = useState(0)
  const [supplyAmountUsd, setSupplyAmountUsd] = useState(0)
  const [supplyDate, setSupplyDate] = useState(todayIsoDate)

  const [installCaseIdx, setInstallCaseIdx] = useState<number | null>(null)
  const [instAmountSyp, setInstAmountSyp] = useState(0)
  const [instAmountUsd, setInstAmountUsd] = useState(0)
  const [instDate, setInstDate] = useState(todayIsoDate)
  const [instNote, setInstNote] = useState('')
  /** مستلزمات الجلسة الجديدة (تُربط بالجلسة نفسها وتُطرح من دفعتها قبل الحصص) */
  const [instSupplies, setInstSupplies] = useState<SessionSupplyDraft[]>([])
  const [instSupName, setInstSupName] = useState('')
  const [instSupQty, setInstSupQty] = useState(1)
  const [instSupCost, setInstSupCost] = useState(0)
  const [extraSupplyQty, setExtraSupplyQty] = useState(1)
  const [extraSupplyInstallmentId, setExtraSupplyInstallmentId] = useState('')

  /** إضافة مستلزم لحالة تقويم موجودة */
  const [supplyCaseIdx, setSupplyCaseIdx] = useState<number | null>(null)
  const [extraSupplyName, setExtraSupplyName] = useState('')
  const [extraSupplySyp, setExtraSupplySyp] = useState(0)
  const [extraSupplyUsd, setExtraSupplyUsd] = useState(0)
  const [extraSupplyDate, setExtraSupplyDate] = useState(todayIsoDate)

  const load = useCallback(async () => {
    setErr('')
    setLoading(true)
    try {
      const [chartRes, providersRes] = await Promise.all([
        api<{ chart: DentalChartDto }>(`/api/dental/chart/${encodeURIComponent(patientId)}`),
        api<{ providers: DentalProviderOption[] }>('/api/dental/providers').catch(() => ({
          providers: [] as DentalProviderOption[],
        })),
      ])
      setProviders(providersRes.providers || [])
      const list = (chartRes.chart?.orthodonticCases || []).map((c) =>
        normalizeOrthodonticCase(c, rate),
      )
      setCases(list.filter(orthodonticCaseHasData))
    } catch (e) {
      setCases([])
      setErr(e instanceof ApiError ? e.message : 'تعذر تحميل التقويم')
    } finally {
      setLoading(false)
    }
  }, [patientId, rate])

  useEffect(() => {
    void load()
  }, [load])

  function resetCaseForm() {
    setTitle('تقويم')
    setProviderId('')
    setTotalCostSyp(0)
    setTotalCostUsd(0)
    setStartedAt(todayIsoDate())
    setNotes('')
    setDraftSupplies([])
    setSupplyName('')
    setSupplyAmountSyp(0)
    setSupplyAmountUsd(0)
    setSupplyDate(todayIsoDate())
  }

  function resetInstallForm() {
    setInstAmountSyp(0)
    setInstAmountUsd(0)
    setInstDate(todayIsoDate())
    setInstNote('')
    setInstSupplies([])
    setInstSupName('')
    setInstSupQty(1)
    setInstSupCost(0)
  }

  function addInstSupplyDraft() {
    const name = instSupName.trim()
    if (!name) {
      setErr('أدخل اسم المستلزم')
      return
    }
    if (!(instSupCost > 0)) {
      setErr('أدخل تكلفة المستلزم')
      return
    }
    setInstSupplies((prev) => [...prev, { name, quantity: instSupQty > 0 ? instSupQty : 1, costSyp: instSupCost }])
    setInstSupName('')
    setInstSupQty(1)
    setInstSupCost(0)
    setErr('')
  }

  function resetExtraSupplyForm() {
    setExtraSupplyName('')
    setExtraSupplySyp(0)
    setExtraSupplyUsd(0)
    setExtraSupplyDate(todayIsoDate())
    setExtraSupplyQty(1)
    setExtraSupplyInstallmentId('')
  }

  async function addSupplyToCase() {
    if (supplyCaseIdx == null || !cases[supplyCaseIdx]) {
      setErr('اختر حالة تقويم لإضافة مستلزم')
      return
    }
    const name = extraSupplyName.trim()
    if (!name) {
      setErr('أدخل اسم المستلزم')
      return
    }
    if (!(extraSupplySyp > 0) && !(extraSupplyUsd > 0)) {
      setErr('أدخل سعر المستلزم بالليرة أو بالدولار')
      return
    }
    const supply = normalizeOrthoSupply(
      {
        ...emptyOrthoSupply(),
        name,
        quantity: extraSupplyQty > 0 ? extraSupplyQty : 1,
        amountSyp: extraSupplySyp,
        amountUsd: extraSupplyUsd,
        costUsdSypRate: extraSupplyUsd > 0 ? rate || 0 : 0,
        businessDate: extraSupplyDate || todayIsoDate(),
        installmentId: extraSupplyInstallmentId || null,
      },
      rate,
    )
    const next = cases.map((c, i) =>
      i === supplyCaseIdx ? { ...c, supplies: [...(c.supplies || []), supply] } : c,
    )
    const ok = await saveAll(next)
    if (ok) {
      resetExtraSupplyForm()
      setSupplyCaseIdx(null)
    }
  }

  function resetDraftSupplyFields() {
    setSupplyName('')
    setSupplyAmountSyp(0)
    setSupplyAmountUsd(0)
    setSupplyDate(todayIsoDate())
  }

  async function saveAll(next: DentalOrthodonticCase[]) {
    setSaving(true)
    setErr('')
    setOkMsg('')
    try {
      const payload = next
        .map((c) => normalizeOrthodonticCase(c, rate))
        .filter(orthodonticCaseHasData)
        .map((c) => ({
          ...c,
          /** السجل المالي محسوب في الخادم — لا يُرسل */
          sessionsView: undefined,
          title: String(c.title || 'تقويم').trim() || 'تقويم',
          notes: String(c.notes || '').trim(),
          installments: (c.installments || []).map((x) =>
            normalizeOrthoInstallment(
              {
                ...x,
                note: String(x.note || '').trim(),
              },
              rate,
            ),
          ),
          supplies: (c.supplies || [])
            .map((x) =>
              normalizeOrthoSupply(
                {
                  ...x,
                  name: String(x.name || '').trim(),
                },
                rate,
              ),
            )
            .filter(orthoSupplyHasData),
        }))
      const data = await api<{ chart: DentalChartDto }>(
        `/api/dental/chart/${encodeURIComponent(patientId)}`,
        {
          method: 'PUT',
          body: JSON.stringify({ orthodonticCases: payload }),
        },
      )
      const list = (data.chart?.orthodonticCases || []).map((c) =>
        normalizeOrthodonticCase(c, rate),
      )
      setCases(list.filter(orthodonticCaseHasData))
      setOkMsg('تم الحفظ')
      return true
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'تعذر حفظ التقويم')
      return false
    } finally {
      setSaving(false)
    }
  }

  function addDraftSupply() {
    const name = supplyName.trim()
    if (!name) {
      setErr('أدخل اسم المستلزم')
      return
    }
    if (!(supplyAmountSyp > 0) && !(supplyAmountUsd > 0)) {
      setErr('أدخل سعر المستلزم بالليرة أو بالدولار')
      return
    }
    const supply = normalizeOrthoSupply(
      {
        ...emptyOrthoSupply(),
        name,
        amountSyp: supplyAmountSyp,
        amountUsd: supplyAmountUsd,
        costUsdSypRate: supplyAmountUsd > 0 ? rate || 0 : 0,
        businessDate: supplyDate || startedAt || todayIsoDate(),
      },
      rate,
    )
    setDraftSupplies((prev) => [...prev, supply])
    resetDraftSupplyFields()
    setErr('')
  }

  function removeDraftSupply(idx: number) {
    setDraftSupplies((prev) => prev.filter((_, i) => i !== idx))
  }

  async function addCase() {
    const p = providers.find((x) => x.id === providerId)
    if (!p) {
      setErr('اختر طبيب الأسنان المسؤول عن التقويم')
      return
    }
    const supplies = draftSupplies
      .map((x) => normalizeOrthoSupply({ ...x, name: String(x.name || '').trim() }, rate))
      .filter(orthoSupplyHasData)
    const row = normalizeOrthodonticCase(
      {
        ...emptyOrthodonticCase(),
        title: title.trim() || 'تقويم',
        doctorName: p.name,
        providerUserId: p.id,
        providerKey: p.id === '__elias__' || p.noShare ? 'elias' : '',
        totalCostSyp,
        totalCostUsd,
        costUsdSypRate: totalCostUsd > 0 ? rate || 0 : 0,
        startedAt,
        notes: notes.trim(),
        installments: [],
        supplies,
      },
      rate,
    )
    const ok = await saveAll([...cases, row])
    if (ok) resetCaseForm()
  }

  async function addInstallment() {
    if (installCaseIdx == null || !cases[installCaseIdx]) {
      setErr('اختر حالة تقويم لإضافة قسط')
      return
    }
    if (!(instAmountSyp > 0) && !(instAmountUsd > 0)) {
      setErr('أدخل مبلغ القسط بالليرة أو بالدولار')
      return
    }
    const inst = normalizeOrthoInstallment(
      {
        ...emptyOrthoInstallment(),
        amountSyp: instAmountSyp,
        amountUsd: instAmountUsd,
        costUsdSypRate: instAmountUsd > 0 ? rate || 0 : 0,
        businessDate: instDate,
        note: instNote.trim(),
        payments: [],
      },
      rate,
    )
    const sessionSupplies = instSupplies.map((d) =>
      normalizeOrthoSupply(
        {
          ...emptyOrthoSupply(),
          name: d.name,
          quantity: d.quantity,
          amountSyp: d.costSyp,
          businessDate: instDate,
          installmentId: inst.id || null,
        },
        rate,
      ),
    )
    const next = cases.map((c, i) =>
      i === installCaseIdx
        ? {
            ...c,
            installments: [...(c.installments || []), inst],
            supplies: [...(c.supplies || []), ...sessionSupplies],
          }
        : c,
    )
    const ok = await saveAll(next)
    if (ok) {
      resetInstallForm()
      setInstallCaseIdx(null)
    }
  }

  function installmentIsCollected(inst: DentalOrthoInstallment | undefined) {
    return Boolean(inst && (inst.billingStatus === 'paid' || installmentPaidTotal(inst) > 0))
  }

  async function forceDeleteCase(caseId: string) {
    const data = await api<{ chart: DentalChartDto }>(
      `/api/dental/chart/${encodeURIComponent(patientId)}/orthodontics/${encodeURIComponent(caseId)}`,
      { method: 'DELETE' },
    )
    const list = (data.chart?.orthodonticCases || []).map((c) => normalizeOrthodonticCase(c, rate))
    setCases(list.filter(orthodonticCaseHasData))
    setOkMsg('تم حذف حالة التقويم مع أقساطها وسجلها المالي')
    await onFinanceChanged?.()
  }

  async function forceDeleteInstallment(caseId: string, installmentId: string) {
    const data = await api<{ chart: DentalChartDto }>(
      `/api/dental/chart/${encodeURIComponent(patientId)}/orthodontics/${encodeURIComponent(caseId)}/installments/${encodeURIComponent(installmentId)}`,
      { method: 'DELETE' },
    )
    const list = (data.chart?.orthodonticCases || []).map((c) => normalizeOrthodonticCase(c, rate))
    setCases(list.filter(orthodonticCaseHasData))
    setOkMsg('تم حذف الدفعة مع التحصيل والسجل المالي')
    await onFinanceChanged?.()
  }

  async function removeCase(idx: number) {
    if (!canEdit || saving) return
    const c = cases[idx]
    const hasPaid = (c?.installments || []).some((x) => installmentIsCollected(x))
    if (hasPaid && !canForceDelete) {
      setErr('لا يمكن حذف حالة تقويم فيها أقساط محصّلة')
      return
    }
    const confirmed = window.confirm(
      canForceDelete
        ? 'حذف حالة التقويم وكل أقساطها؟\n\nإذا كان هناك تحصيل، يُحذف بند التحصيل والفاتورة والسجل المالي، وتُعاد ذمة المريض ورصيده. لا يمكن التراجع.'
        : 'حذف حالة التقويم هذه وكل أقساطها غير المحصّلة؟',
    )
    if (!confirmed) return
    if (canForceDelete && c?.id) {
      setSaving(true)
      setErr('')
      setOkMsg('')
      try {
        await forceDeleteCase(c.id)
      } catch (e) {
        setErr(e instanceof ApiError ? e.message : 'تعذر حذف حالة التقويم')
      } finally {
        setSaving(false)
      }
      return
    }
    await saveAll(cases.filter((_, i) => i !== idx))
  }

  async function removeInstallment(caseIdx: number, instIdx: number) {
    if (!canEdit || saving) return
    const orthoCase = cases[caseIdx]
    const inst = orthoCase?.installments?.[instIdx]
    const collected = installmentIsCollected(inst)
    if (collected && !canForceDelete) {
      setErr('لا يمكن حذف قسط محصّل')
      return
    }
    const confirmed = window.confirm(
      canForceDelete && collected
        ? 'حذف هذه الدفعة المحصّلة؟\n\nيُحذف بند التحصيل والفاتورة والسجل المالي، وتُعاد ذمة المريض ورصيده. لا يمكن التراجع.'
        : 'حذف هذا القسط؟',
    )
    if (!confirmed) return
    if (canForceDelete && orthoCase?.id && inst?.id) {
      setSaving(true)
      setErr('')
      setOkMsg('')
      try {
        await forceDeleteInstallment(orthoCase.id, inst.id)
      } catch (e) {
        setErr(e instanceof ApiError ? e.message : 'تعذر حذف الدفعة')
      } finally {
        setSaving(false)
      }
      return
    }
    const next = cases.map((c, i) =>
      i === caseIdx
        ? { ...c, installments: (c.installments || []).filter((_, j) => j !== instIdx) }
        : c,
    )
    await saveAll(next)
  }

  async function removeSupply(caseIdx: number, supplyIdx: number) {
    if (!canEdit || saving) return
    if (!window.confirm('حذف هذا المستلزم؟')) return
    const next = cases.map((c, i) =>
      i === caseIdx
        ? { ...c, supplies: (c.supplies || []).filter((_, j) => j !== supplyIdx) }
        : c,
    )
    await saveAll(next)
  }

  function installmentStatusLabel(inst: DentalOrthoInstallment) {
    const paid = installmentPaidTotal(inst)
    const remaining = installmentRemaining(inst, rate)
    if (inst.billingStatus === 'paid' || (paid > 0 && remaining <= 0)) return 'محصّل'
    if (inst.billingStatus === 'cancelled') return 'محذوف من التحصيل'
    if (inst.billingStatus === 'pending_payment' || inst.billingItemId) return 'بانتظار التحصيل'
    return '—'
  }

  return (
    <div className="card" style={{ marginBottom: '1rem' }}>
      <h2 className="card-title">تقويم</h2>
      <p style={{ marginTop: '-0.35rem', marginBottom: '1rem', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
        إجمالي الخطة هو قيمة العلاج؛ كل جلسة تُسجَّل بدفعتها ومستلزماتها. ما يدخل الصندوق هو المبلغ المحصّل فعلاً،
        والمتبقي على المريض = إجمالي الخطة − المدفوع. لكل جلسة: الصافي = الدفعة − مستلزمات الجلسة، ويُقسم الصافي
        على ثلاثة (33.33% لكل طرف). الحالات المسجلة قبل هذا التحديث تبقى على قاعدتها السابقة حتى تُرحَّل.
        {canForceDelete
          ? ' مدير النظام يستطيع حذف الحالة أو أي دفعة حتى بعد التحصيل، ويُحذف معها السجل المالي.'
          : ''}
      </p>

      {err ? (
        <p style={{ color: 'var(--danger)', margin: '0 0 0.75rem', fontSize: '0.88rem' }}>{err}</p>
      ) : null}
      {okMsg ? (
        <p style={{ color: 'var(--success)', margin: '0 0 0.75rem', fontSize: '0.88rem' }}>{okMsg}</p>
      ) : null}

      {loading ? (
        <p style={{ color: 'var(--text-muted)', margin: 0 }}>جاري التحميل…</p>
      ) : (
        <>
          {cases.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', margin: '0 0 1rem' }}>لا توجد حالات تقويم بعد.</p>
          ) : (
            <div style={{ display: 'grid', gap: '1rem', marginBottom: '1rem' }}>
              {cases.map((c, caseIdx) => {
                const planLabel = formatEnteredAmount(c.totalCostSyp, c.totalCostUsd)
                const paidNative = (c.installments || []).reduce(
                  (acc, x) => {
                    const n = installmentPaidNative(x)
                    return { syp: acc.syp + n.syp, usd: acc.usd + n.usd }
                  },
                  { syp: 0, usd: 0 },
                )
                const paidLabel = formatEnteredAmount(paidNative.syp, paidNative.usd)
                const suppliesLabel = formatEnteredAmount(
                  (c.supplies || []).reduce((s, x) => s + Math.max(0, Math.round(x.amountSyp || 0)), 0),
                  (c.supplies || []).reduce((s, x) => s + Math.max(0, Number(x.amountUsd) || 0), 0),
                )
                return (
                  <div
                    key={c.id || `ortho-${caseIdx}`}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 12,
                      padding: '0.85rem',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '0.5rem 1rem',
                        justifyContent: 'space-between',
                        marginBottom: '0.65rem',
                      }}
                    >
                      <div>
                        <strong>{c.title || 'تقويم'}</strong>
                        <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                          الطبيب: {c.doctorName || '—'} · بدء: {c.startedAt || '—'}
                          {planLabel !== '—' ? ` · خطة ${planLabel}` : ''}
                          {paidLabel !== '—' ? ` · مسدّد ${paidLabel}` : ''}
                          {suppliesLabel !== '—' ? ` · مستلزمات ${suppliesLabel}` : ''}
                        </div>
                        {c.notes.trim() ? (
                          <div style={{ fontSize: '0.82rem', marginTop: 4 }}>{c.notes.trim()}</div>
                        ) : null}
                      </div>
                      {canEdit ? (
                        <button
                          type="button"
                          className={
                            canForceDelete &&
                            (c.installments || []).some((x) => installmentIsCollected(x))
                              ? 'btn btn-danger'
                              : 'btn btn-ghost'
                          }
                          style={{ fontSize: '0.78rem' }}
                          disabled={saving}
                          onClick={() => void removeCase(caseIdx)}
                        >
                          حذف الحالة
                        </button>
                      ) : null}
                    </div>

                    {c.commissionRule === ORTHO_SESSION_RULE && c.sessionsView ? (
                      <OrthoSessionsHistory view={c.sessionsView} />
                    ) : null}

                    {(c.supplies || []).length > 0 ? (
                      <div className="table-wrap" style={{ marginBottom: '0.75rem' }}>
                        <strong style={{ display: 'block', fontSize: '0.88rem', marginBottom: '0.35rem' }}>
                          المستلزمات
                        </strong>
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>التاريخ</th>
                              <th>المستلزم</th>
                              <th>الكمية</th>
                              <th>التكلفة</th>
                              <th>الجلسة</th>
                              {canEdit ? <th></th> : null}
                            </tr>
                          </thead>
                          <tbody>
                            {(c.supplies || []).map((s, supplyIdx) => {
                              return (
                                <tr key={s.id || `sup-${caseIdx}-${supplyIdx}`}>
                                  <td>{s.businessDate || '—'}</td>
                                  <td>{s.name.trim() || '—'}</td>
                                  <td>{s.quantity ?? 1}</td>
                                  <td>{formatEnteredAmount(s.amountSyp, s.amountUsd)}</td>
                                  <td>
                                    {(() => {
                                      const n = (c.installments || []).findIndex((x) => x.id && x.id === s.installmentId)
                                      return n >= 0 ? `جلسة ${n + 1}` : '—'
                                    })()}
                                  </td>
                                  {canEdit ? (
                                    <td>
                                      <button
                                        type="button"
                                        className="btn btn-ghost"
                                        style={{ fontSize: '0.78rem' }}
                                        disabled={saving}
                                        onClick={() => void removeSupply(caseIdx, supplyIdx)}
                                      >
                                        حذف
                                      </button>
                                    </td>
                                  ) : null}
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : null}

                    {(c.installments || []).length === 0 ? (
                      <p style={{ color: 'var(--text-muted)', margin: '0 0 0.5rem', fontSize: '0.85rem' }}>
                        لا أقساط بعد.
                      </p>
                    ) : (
                      <div className="table-wrap" style={{ marginBottom: '0.65rem' }}>
                        <strong style={{ display: 'block', fontSize: '0.88rem', marginBottom: '0.35rem' }}>
                          {c.commissionRule === ORTHO_SESSION_RULE ? 'الجلسات (للتحصيل)' : 'الأقساط'}
                        </strong>
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>التاريخ</th>
                              <th>ملاحظة</th>
                              <th>المبلغ</th>
                              <th>التحصيل</th>
                              {canEdit ? <th></th> : null}
                            </tr>
                          </thead>
                          <tbody>
                            {(c.installments || []).map((inst, instIdx) => {
                              const remainingLabel = formatInstallmentRemaining(inst, rate)
                              const statusLabel = installmentStatusLabel(inst)
                              return (
                                <tr key={inst.id || `inst-${caseIdx}-${instIdx}`}>
                                  <td>{inst.businessDate || '—'}</td>
                                  <td>{inst.note.trim() || '—'}</td>
                                  <td>
                                    {formatEnteredAmount(inst.amountSyp, inst.amountUsd)}
                                    {remainingLabel ? (
                                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                        {remainingLabel}
                                      </div>
                                    ) : null}
                                  </td>
                                  <td
                                    style={{
                                      color:
                                        statusLabel === 'محصّل'
                                          ? 'var(--success)'
                                          : statusLabel === 'بانتظار التحصيل'
                                            ? 'var(--warning)'
                                            : undefined,
                                    }}
                                  >
                                    {statusLabel}
                                  </td>
                                  {canEdit ? (
                                    <td>
                                      <button
                                        type="button"
                                        className={
                                          canForceDelete && installmentIsCollected(inst)
                                            ? 'btn btn-danger'
                                            : 'btn btn-ghost'
                                        }
                                        style={{ fontSize: '0.78rem' }}
                                        disabled={saving || (!canForceDelete && installmentIsCollected(inst))}
                                        onClick={() => void removeInstallment(caseIdx, instIdx)}
                                      >
                                        حذف
                                      </button>
                                    </td>
                                  ) : null}
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {canEdit ? (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ fontSize: '0.82rem' }}
                        disabled={saving}
                        onClick={() => {
                          setInstallCaseIdx(caseIdx)
                          setSupplyCaseIdx(null)
                          resetInstallForm()
                          setErr('')
                          setOkMsg('')
                        }}
                      >
                        {c.commissionRule === ORTHO_SESSION_RULE ? '+ جلسة جديدة (دفعة + مستلزمات)' : '+ إضافة قسط لهذه الحالة'}
                      </button>
                    ) : null}
                    {canEdit ? (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ fontSize: '0.82rem' }}
                        disabled={saving}
                        onClick={() => {
                          setSupplyCaseIdx(caseIdx)
                          setInstallCaseIdx(null)
                          resetExtraSupplyForm()
                          setErr('')
                          setOkMsg('')
                        }}
                      >
                        + إضافة مستلزم لهذه الحالة
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}

          {canEdit && supplyCaseIdx != null && cases[supplyCaseIdx] ? (
            <div
              style={{
                display: 'grid',
                gap: '0.65rem',
                padding: '0.85rem',
                borderRadius: 12,
                border: '1px solid var(--border)',
                marginBottom: '1rem',
                background: 'var(--surface-2)',
              }}
            >
              <strong style={{ fontSize: '0.92rem' }}>
                مستلزم جديد — {cases[supplyCaseIdx].title || 'تقويم'} ({cases[supplyCaseIdx].doctorName})
              </strong>
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                يُطرح من أساس حصة الطبيب قبل حساب النسبة. اربطه بالجلسة التي استُهلك فيها ليُطرح من دفعتها.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.55rem' }}>
                <div>
                  <label className="form-label">الجلسة</label>
                  <select
                    className="select"
                    value={extraSupplyInstallmentId}
                    onChange={(e) => setExtraSupplyInstallmentId(e.target.value)}
                    disabled={saving}
                  >
                    <option value="">— غير مرتبط بجلسة —</option>
                    {(cases[supplyCaseIdx].installments || []).map((x, n) =>
                      x.id ? (
                        <option key={x.id} value={x.id}>
                          جلسة {n + 1} — {x.businessDate}
                        </option>
                      ) : null,
                    )}
                  </select>
                </div>
                <div>
                  <label className="form-label">الكمية</label>
                  <input
                    className="input"
                    inputMode="decimal"
                    value={String(extraSupplyQty)}
                    onChange={(e) => setExtraSupplyQty(Math.max(0, Number(e.target.value.replace(/[^\d.]/g, '')) || 0))}
                    disabled={saving}
                  />
                </div>
              </div>
              <div>
                <label className="form-label">اسم المستلزم</label>
                <input
                  className="input"
                  value={extraSupplyName}
                  onChange={(e) => setExtraSupplyName(e.target.value)}
                  placeholder="مثال: أسلاك / حلقات"
                  disabled={saving}
                />
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                  gap: '0.55rem',
                }}
              >
                <div>
                  <label className="form-label">التكلفة الإجمالية (ل.س)</label>
                  <input
                    className="input"
                    inputMode="numeric"
                    value={String(extraSupplySyp)}
                    onChange={(e) =>
                      setExtraSupplySyp(
                        Math.max(0, Math.round(Number(e.target.value.replace(/[^\d]/g, '')) || 0)),
                      )
                    }
                    disabled={saving}
                  />
                </div>
                <div>
                  <label className="form-label">السعر (USD)</label>
                  <input
                    className="input"
                    inputMode="decimal"
                    value={String(extraSupplyUsd)}
                    onChange={(e) => {
                      const cleaned = e.target.value.replace(/[^\d.]/g, '')
                      setExtraSupplyUsd(Math.max(0, Number(cleaned) || 0))
                    }}
                    disabled={saving}
                  />
                </div>
                <div>
                  <label className="form-label">التاريخ</label>
                  <input
                    className="input"
                    type="date"
                    value={extraSupplyDate}
                    onChange={(e) => setExtraSupplyDate(e.target.value)}
                    disabled={saving}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={saving}
                  onClick={() => {
                    setSupplyCaseIdx(null)
                    resetExtraSupplyForm()
                  }}
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving}
                  onClick={() => void addSupplyToCase()}
                >
                  {saving ? 'جاري الحفظ…' : 'حفظ المستلزم'}
                </button>
              </div>
            </div>
          ) : null}

          {canEdit && installCaseIdx != null && cases[installCaseIdx] ? (
            <div
              style={{
                display: 'grid',
                gap: '0.65rem',
                padding: '0.85rem',
                borderRadius: 12,
                border: '1px solid var(--border)',
                marginBottom: '1rem',
                background: 'var(--surface-2)',
              }}
            >
              <strong style={{ fontSize: '0.92rem' }}>
                {cases[installCaseIdx].commissionRule === ORTHO_SESSION_RULE ? 'جلسة جديدة' : 'قسط جديد'} —{' '}
                {cases[installCaseIdx].title || 'تقويم'} ({cases[installCaseIdx].doctorName})
              </strong>
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                المبلغ = ما سيدفعه المريض في هذه الجلسة (يُرسل للتحصيل). ما يُحصَّل فعلاً هو ما يدخل الصندوق، ويُحدَّث
                المدفوع والمتبقي تلقائياً.
              </p>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                  gap: '0.55rem',
                }}
              >
                <div>
                  <label className="form-label">المبلغ (ل.س)</label>
                  <input
                    className="input"
                    inputMode="numeric"
                    value={String(instAmountSyp)}
                    onChange={(e) =>
                      setInstAmountSyp(
                        Math.max(0, Math.round(Number(e.target.value.replace(/[^\d]/g, '')) || 0)),
                      )
                    }
                    disabled={saving}
                  />
                </div>
                <div>
                  <label className="form-label">المبلغ (USD)</label>
                  <input
                    className="input"
                    inputMode="decimal"
                    value={String(instAmountUsd)}
                    onChange={(e) => {
                      const cleaned = e.target.value.replace(/[^\d.]/g, '')
                      setInstAmountUsd(Math.max(0, Number(cleaned) || 0))
                    }}
                    disabled={saving}
                  />
                </div>
                <div>
                  <label className="form-label">التاريخ</label>
                  <input
                    className="input"
                    type="date"
                    value={instDate}
                    onChange={(e) => setInstDate(e.target.value)}
                    disabled={saving}
                  />
                </div>
                <div>
                  <label className="form-label">ملاحظة</label>
                  <input
                    className="input"
                    value={instNote}
                    onChange={(e) => setInstNote(e.target.value)}
                    placeholder="قسط أول…"
                    disabled={saving}
                  />
                </div>
              </div>
              <div style={{ borderTop: '1px dashed var(--border)', paddingTop: '0.55rem' }}>
                <strong style={{ fontSize: '0.86rem' }}>مستلزمات هذه الجلسة</strong>
                {instSupplies.length > 0 ? (
                  <ul style={{ margin: '0.35rem 0', paddingInlineStart: '1.2rem', fontSize: '0.85rem' }}>
                    {instSupplies.map((d, n) => (
                      <li key={`${d.name}-${n}`}>
                        {d.name} × {d.quantity} — {fmtSyp(d.costSyp)}{' '}
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ fontSize: '0.75rem' }}
                          disabled={saving}
                          onClick={() => setInstSupplies((prev) => prev.filter((_, j) => j !== n))}
                        >
                          حذف
                        </button>
                      </li>
                    ))}
                    <li style={{ listStyle: 'none', color: 'var(--text-muted)' }}>
                      إجمالي المستلزمات: {fmtSyp(instSupplies.reduce((a, d) => a + d.costSyp, 0))}
                    </li>
                  </ul>
                ) : null}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.5rem', marginTop: '0.35rem' }}>
                  <input
                    className="input"
                    placeholder="اسم المستلزم"
                    value={instSupName}
                    onChange={(e) => setInstSupName(e.target.value)}
                    disabled={saving}
                  />
                  <input
                    className="input"
                    inputMode="decimal"
                    placeholder="الكمية"
                    value={String(instSupQty)}
                    onChange={(e) => setInstSupQty(Math.max(0, Number(e.target.value.replace(/[^\d.]/g, '')) || 0))}
                    disabled={saving}
                  />
                  <input
                    className="input"
                    inputMode="numeric"
                    placeholder="التكلفة الإجمالية (ل.س)"
                    value={instSupCost ? String(instSupCost) : ''}
                    onChange={(e) =>
                      setInstSupCost(Math.max(0, Math.round(Number(e.target.value.replace(/[^\d]/g, '')) || 0)))
                    }
                    disabled={saving}
                  />
                  <button type="button" className="btn btn-secondary" disabled={saving} onClick={addInstSupplyDraft}>
                    + مستلزم
                  </button>
                </div>
                {instAmountSyp > 0 ? (
                  <p style={{ margin: '0.45rem 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    إذا دُفع المبلغ كاملاً: الصافي = {fmtSyp(instAmountSyp)} −{' '}
                    {fmtSyp(instSupplies.reduce((a, d) => a + d.costSyp, 0))} ={' '}
                    {fmtSyp(instAmountSyp - instSupplies.reduce((a, d) => a + d.costSyp, 0))}
                  </p>
                ) : null}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={saving}
                  onClick={() => {
                    setInstallCaseIdx(null)
                    resetInstallForm()
                  }}
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving}
                  onClick={() => void addInstallment()}
                >
                  {saving
                    ? 'جاري الحفظ…'
                    : cases[installCaseIdx].commissionRule === ORTHO_SESSION_RULE
                      ? 'حفظ الجلسة وإرسال الدفعة للتحصيل'
                      : 'حفظ القسط للتحصيل'}
                </button>
              </div>
            </div>
          ) : null}

          {canEdit ? (
            <div
              style={{
                display: 'grid',
                gap: '0.65rem',
                padding: '0.85rem',
                borderRadius: 12,
                border: '1px solid var(--border)',
                background: 'var(--surface-2)',
              }}
            >
              <strong style={{ fontSize: '0.92rem' }}>حالة تقويم جديدة</strong>

              <div>
                <label className="form-label">العنوان</label>
                <input
                  className="input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="تقويم"
                  disabled={saving}
                />
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                  gap: '0.55rem',
                }}
              >
                <div>
                  <label className="form-label">الطبيب</label>
                  <select
                    className="select"
                    value={providerId}
                    onChange={(e) => setProviderId(e.target.value)}
                    disabled={saving}
                  >
                    <option value="">— اختر الطبيب —</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label">تاريخ البدء</label>
                  <input
                    className="input"
                    type="date"
                    value={startedAt}
                    onChange={(e) => setStartedAt(e.target.value)}
                    disabled={saving}
                  />
                </div>
                <div>
                  <label className="form-label">إجمالي الخطة (ل.س) — تُحسب عليه حصة الطبيب</label>
                  <input
                    className="input"
                    inputMode="numeric"
                    value={String(totalCostSyp)}
                    onChange={(e) =>
                      setTotalCostSyp(
                        Math.max(0, Math.round(Number(e.target.value.replace(/[^\d]/g, '')) || 0)),
                      )
                    }
                    disabled={saving}
                  />
                </div>
                <div>
                  <label className="form-label">إجمالي الخطة (USD)</label>
                  <input
                    className="input"
                    inputMode="decimal"
                    value={String(totalCostUsd)}
                    onChange={(e) => {
                      const cleaned = e.target.value.replace(/[^\d.]/g, '')
                      setTotalCostUsd(Math.max(0, Number(cleaned) || 0))
                    }}
                    disabled={saving}
                  />
                </div>
              </div>

              <div>
                <label className="form-label">ملاحظات</label>
                <textarea
                  className="input"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="ملاحظات اختيارية…"
                  disabled={saving}
                  style={{ resize: 'vertical', minHeight: '4.5rem', width: '100%' }}
                />
              </div>

              <div
                style={{
                  marginTop: '0.25rem',
                  padding: '0.75rem',
                  borderRadius: 10,
                  border: '1px dashed var(--border)',
                  display: 'grid',
                  gap: '0.55rem',
                }}
              >
                <strong style={{ fontSize: '0.9rem' }}>المستلزمات (اختياري)</strong>
                <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  تُحفظ مع الحالة وتُطرح من أساس حصة الطبيب قبل النسبة.
                </p>

                {draftSupplies.length > 0 ? (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>التاريخ</th>
                          <th>المستلزم</th>
                          <th>السعر</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {draftSupplies.map((s, idx) => {
                          return (
                            <tr key={s.id || `draft-sup-${idx}`}>
                              <td>{s.businessDate || '—'}</td>
                              <td>{s.name.trim() || '—'}</td>
                              <td>{formatEnteredAmount(s.amountSyp, s.amountUsd)}</td>
                              <td>
                                <button
                                  type="button"
                                  className="btn btn-ghost"
                                  style={{ fontSize: '0.78rem' }}
                                  disabled={saving}
                                  onClick={() => removeDraftSupply(idx)}
                                >
                                  حذف
                                </button>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                <div>
                  <label className="form-label">اسم المستلزم</label>
                  <input
                    className="input"
                    value={supplyName}
                    onChange={(e) => setSupplyName(e.target.value)}
                    placeholder="مثال: أسلاك / حلقات"
                    disabled={saving}
                  />
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                    gap: '0.55rem',
                  }}
                >
                  <div>
                    <label className="form-label">السعر (ل.س)</label>
                    <input
                      className="input"
                      inputMode="numeric"
                      value={String(supplyAmountSyp)}
                      onChange={(e) =>
                        setSupplyAmountSyp(
                          Math.max(0, Math.round(Number(e.target.value.replace(/[^\d]/g, '')) || 0)),
                        )
                      }
                      disabled={saving}
                    />
                  </div>
                  <div>
                    <label className="form-label">السعر (USD)</label>
                    <input
                      className="input"
                      inputMode="decimal"
                      value={String(supplyAmountUsd)}
                      onChange={(e) => {
                        const cleaned = e.target.value.replace(/[^\d.]/g, '')
                        setSupplyAmountUsd(Math.max(0, Number(cleaned) || 0))
                      }}
                      disabled={saving}
                    />
                  </div>
                  <div>
                    <label className="form-label">التاريخ</label>
                    <input
                      className="input"
                      type="date"
                      value={supplyDate}
                      onChange={(e) => setSupplyDate(e.target.value)}
                      disabled={saving}
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={saving}
                    onClick={() => addDraftSupply()}
                  >
                    + إضافة للمستلزمات
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving}
                  onClick={() => void addCase()}
                >
                  {saving ? 'جاري الحفظ…' : 'إضافة حالة تقويم'}
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}

/** السجل المالي لكل جلسة: الدفعة، المستلزمات، الصافي، التقسيم الثلاثي، حصة الطبيب، والمتبقي بعد الجلسة */
function OrthoSessionsHistory({ view }: { view: OrthoCaseSessionsView }) {
  const t = view.totals
  return (
    <div style={{ marginBottom: '0.85rem' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem 1.1rem', fontSize: '0.86rem', marginBottom: '0.5rem' }}>
        <span>
          إجمالي قيمة العلاج: <strong>{fmtSyp(t.totalValueSyp)}</strong>
        </span>
        <span>
          المدفوع: <strong style={{ color: 'var(--success)' }}>{fmtSyp(t.collectedSyp)}</strong>
        </span>
        <span>
          المتبقي: <strong style={{ color: t.remainingSyp > 0 ? 'var(--danger)' : undefined }}>{fmtSyp(t.remainingSyp)}</strong>
        </span>
        <span>المستلزمات: {fmtSyp(t.suppliesSyp)}</span>
        <span>الصافي: {fmtSyp(t.netSyp)}</span>
        <span>
          حصة الطبيب ({view.doctorSharePercent}%): {fmtSyp(t.doctorShareSyp)}
        </span>
      </div>
      {view.sessions.length > 0 ? (
        <div className="table-wrap">
          <strong style={{ display: 'block', fontSize: '0.88rem', marginBottom: '0.35rem' }}>السجل المالي للجلسات</strong>
          <table className="data-table" style={{ fontSize: '0.84rem' }}>
            <thead>
              <tr>
                <th>#</th>
                <th>التاريخ</th>
                <th>الدفعة المستلمة</th>
                <th>المستلزمات</th>
                <th>الصافي</th>
                <th>التقسيم (3 × 33.33%)</th>
                <th>حصة الطبيب</th>
                <th>المتبقي بعد الجلسة</th>
              </tr>
            </thead>
            <tbody>
              {view.sessions.map((r) => (
                <tr key={r.id}>
                  <td>{r.index}</td>
                  <td>
                    {r.sessionDate}
                    {r.note ? <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{r.note}</div> : null}
                  </td>
                  <td>
                    {fmtSyp(r.collectedSyp)}
                    {r.unpaidSyp > 0 ? (
                      <div style={{ fontSize: '0.75rem', color: 'var(--warning)' }}>
                        غير مسدّد من الجلسة: {fmtSyp(r.unpaidSyp)}
                      </div>
                    ) : null}
                    {r.payments.length > 1 ? (
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        {r.payments.map((p) => `${p.paidAt}: ${fmtSyp(p.amountSyp)}`).join(' · ')}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    {fmtSyp(r.suppliesSyp)}
                    {r.supplies.length ? (
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        {r.supplies.map((x) => `${x.name} × ${x.quantity}`).join('، ')}
                      </div>
                    ) : null}
                  </td>
                  <td>{fmtSyp(r.netSyp)}</td>
                  <td style={{ fontSize: '0.78rem' }}>{r.triSplitSyp.map((x) => fmtSyp(x)).join(' / ')}</td>
                  <td>{fmtSyp(r.doctorShareSyp)}</td>
                  <td>{r.remainingAfterSyp == null ? '—' : fmtSyp(r.remainingAfterSyp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {view.unlinkedSupplies.length > 0 ? (
        <p style={{ margin: '0.35rem 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          مستلزمات غير مرتبطة بجلسة ({fmtSyp(t.unlinkedSuppliesSyp)}) تُطرح بتاريخها من أساس الحصة.
        </p>
      ) : null}
    </div>
  )
}
