/**
 * جلسات التقويم — سجل مالي مستقل لكل جلسة (طلب د. الياس).
 *
 * القاعدة (commissionRule = 'ortho_sessions_v1' على حالة التقويم):
 *   - إجمالي خطة العلاج (مثلاً 700$) قيمة مستحقة فقط — لا تُسجَّل إيراداً ولا تدخل الكاش قبل تحصيلها.
 *   - كل جلسة (قسط) لها دفعتها المحصّلة فعلياً ومستلزماتها المستهلكة فيها.
 *   - صافي الجلسة = المحصّل في الجلسة − مستلزمات تلك الجلسة فقط.
 *   - الصافي يُوزَّع بالتقسيم الثلاثي: 33.33٪ حصة طبيب التقويم والثلثان الباقيان للعيادة.
 *   - الكاش = الدفعة كاملة (300$) — خصم المستلزمات يغيّر أساس الحصص فقط، لا المبلغ المستلم.
 *   - مستلزمات جلسة لا تؤثر على جلسة أخرى.
 *
 * الحالات القديمة (بلا commissionRule) تبقى على قاعدتها السابقة (إجمالي الخطة بتاريخ البدء × نسبة الطبيب)
 * ولا يُعاد احتسابها إلا بتحويل صريح من مدير النظام (scripts/migrateOrthoSessions.js).
 *
 * دوال صرفة بلا قاعدة بيانات حتى تُختبر مباشرة.
 */

export const ORTHO_SESSION_RULE = 'ortho_sessions_v1'
/** التقسيم الثلاثي لمعالجات التقويم: 33.33٪ × 3 */
export const ORTHO_TRI_SPLIT_PARTS = 3

const YMD = /^\d{4}-\d{2}-\d{2}$/

function roundMoney(n) {
  const v = Math.round(Number(n) || 0)
  return Object.is(v, -0) ? 0 : v
}

function ymd(raw) {
  const s = String(raw || '').trim().slice(0, 10)
  return YMD.test(s) ? s : ''
}

function idOf(x) {
  if (x == null) return ''
  if (typeof x === 'string') return x
  if (x._id != null) return String(x._id)
  return String(x)
}

export function isOrthoSessionRule(orthoCase) {
  return String(orthoCase?.commissionRule || '') === ORTHO_SESSION_RULE
}

/** نسبة حصة طبيب التقويم: ثلث بالضبط. د. الياس على نسبته الخاصة (افتراضياً 0) كما في بقية الأسنان */
export function orthoDoctorRatio({ isElias = false, eliasPercent = 0 } = {}) {
  if (isElias) return Math.max(0, Math.min(100, Number(eliasPercent) || 0)) / 100
  return 1 / ORTHO_TRI_SPLIT_PARTS
}

/** تقسيم الصافي إلى ثلاثة أجزاء متساوية مجموعها = الصافي تماماً (فرق التقريب على الجزء الأخير) */
export function triSplit(netSyp) {
  const net = roundMoney(netSyp)
  const part = roundMoney(net / ORTHO_TRI_SPLIT_PARTS)
  return [part, part, roundMoney(net - part * 2)]
}

/** تكلفة مستلزم بالليرة = ل.س + دولار × سعر الصرف المحفوظ معه */
export function orthoSupplyCostSyp(s) {
  const rate = Math.max(0, Number(s?.costUsdSypRate) || 0)
  const usd = Math.max(0, Number(s?.amountUsd) || 0)
  return roundMoney(s?.amountSyp) + (usd > 0 && rate > 0 ? roundMoney(usd * rate) : 0)
}

/** قيمة القسط/الجلسة المطلوبة بالليرة */
export function orthoInstallmentDueSyp(inst) {
  const rate = Math.max(0, Number(inst?.costUsdSypRate) || 0)
  const usd = Math.max(0, Number(inst?.amountUsd) || 0)
  return roundMoney(inst?.amountSyp) + (usd > 0 && rate > 0 ? roundMoney(usd * rate) : 0)
}

/** إجمالي خطة العلاج بالليرة */
export function orthoPlanSyp(orthoCase) {
  const rate = Math.max(0, Number(orthoCase?.costUsdSypRate) || 0)
  const usd = Math.max(0, Number(orthoCase?.totalCostUsd) || 0)
  return roundMoney(orthoCase?.totalCostSyp) + (usd > 0 && rate > 0 ? roundMoney(usd * rate) : 0)
}

function sortedInstallments(orthoCase) {
  const list = (orthoCase?.installments || []).map((inst, idx) => ({ inst, idx }))
  list.sort((a, b) => {
    const da = ymd(a.inst?.businessDate)
    const db = ymd(b.inst?.businessDate)
    if (da !== db) return da < db ? -1 : 1
    return a.idx - b.idx
  })
  return list.map((x) => x.inst)
}

/** المستلزم مرتبط بجلسة موجودة في نفس الحالة؟ */
function supplyInstallmentId(orthoCase, s) {
  const sid = s?.installmentId ? String(s.installmentId) : ''
  if (!sid) return ''
  return (orthoCase?.installments || []).some((i) => idOf(i) === sid) ? sid : ''
}

/** تاريخ الأثر المالي للمستلزم: تاريخ جلسته، وإلا تاريخه المُدخل، وإلا تاريخ بدء الحالة */
export function orthoSupplyEffectiveDate(orthoCase, s) {
  const sid = supplyInstallmentId(orthoCase, s)
  if (sid) {
    const inst = (orthoCase.installments || []).find((i) => idOf(i) === sid)
    const d = ymd(inst?.businessDate)
    if (d) return d
  }
  return ymd(s?.businessDate) || ymd(orthoCase?.startedAt)
}

function paymentRow(p, idx) {
  return {
    id: p?._id ? String(p._id) : `p-${idx}`,
    amountSyp: roundMoney(p?.amountSyp),
    amountUsd: Math.max(0, Number(p?.amountUsd) || 0),
    currency: p?.currency === 'usd' ? 'usd' : 'syp',
    paidAt: ymd(p?.paidAt),
    note: String(p?.note || ''),
  }
}

function supplyRow(orthoCase, s) {
  const quantity = Math.max(0, Number(s?.quantity) || 0) || 1
  const costSyp = orthoSupplyCostSyp(s)
  return {
    id: idOf(s),
    name: String(s?.name || '').trim() || 'مستلزم',
    quantity,
    amountSyp: roundMoney(s?.amountSyp),
    amountUsd: Math.max(0, Number(s?.amountUsd) || 0),
    costUsdSypRate: Math.max(0, Number(s?.costUsdSypRate) || 0),
    costSyp,
    unitCostSyp: roundMoney(costSyp / quantity),
    businessDate: orthoSupplyEffectiveDate(orthoCase, s),
    installmentId: supplyInstallmentId(orthoCase, s) || null,
  }
}

/**
 * السجل المالي لكل جلسة تقويم: التاريخ، المطلوب، الدفعات، المستلزمات (كمية/تكلفة)، الصافي،
 * التقسيم الثلاثي، حصة الطبيب، والمتبقي على المريض بعد الجلسة. تجميع للعرض فقط.
 * @param {{ doctorRatio?: number }} opts نسبة حصة الطبيب (ثلث افتراضياً)
 */
export function buildOrthoCaseSessionsView(orthoCase, { doctorRatio = 1 / ORTHO_TRI_SPLIT_PARTS } = {}) {
  const planSyp = orthoPlanSyp(orthoCase)
  const supplies = (orthoCase?.supplies || []).map((s) => supplyRow(orthoCase, s))
  const suppliesBySession = new Map()
  const unlinkedSupplies = []
  for (const row of supplies) {
    if (row.installmentId) {
      if (!suppliesBySession.has(row.installmentId)) suppliesBySession.set(row.installmentId, [])
      suppliesBySession.get(row.installmentId).push(row)
    } else {
      unlinkedSupplies.push(row)
    }
  }

  let cumulativeCollected = 0
  const sessions = sortedInstallments(orthoCase).map((inst, i) => {
    const id = idOf(inst)
    const payments = (inst?.payments || []).map(paymentRow).filter((p) => p.amountSyp > 0 || p.amountUsd > 0)
    const collectedSyp = payments.reduce((a, p) => a + p.amountSyp, 0)
    const sessionSupplies = suppliesBySession.get(id) || []
    const suppliesSyp = sessionSupplies.reduce((a, s) => a + s.costSyp, 0)
    const netSyp = collectedSyp - suppliesSyp
    const doctorShareSyp = roundMoney(netSyp * doctorRatio)
    cumulativeCollected += collectedSyp
    const dueSyp = orthoInstallmentDueSyp(inst)
    return {
      id,
      index: i + 1,
      sessionDate: ymd(inst?.businessDate),
      note: String(inst?.note || ''),
      /** المبلغ المرسل للتحصيل في هذه الجلسة */
      dueSyp,
      dueUsd: Math.max(0, Number(inst?.amountUsd) || 0),
      billingItemId: inst?.billingItemId ? String(inst.billingItemId) : null,
      payments,
      /** ما دفعه المريض فعلياً في الجلسة = ما دخل الكاش */
      collectedSyp,
      /** الجزء غير المسدّد من مبلغ الجلسة (ذمة) */
      unpaidSyp: Math.max(0, dueSyp - collectedSyp),
      supplies: sessionSupplies,
      suppliesSyp,
      netSyp,
      triSplitSyp: triSplit(netSyp),
      doctorShareSyp,
      clinicShareSyp: roundMoney(netSyp - doctorShareSyp),
      cumulativeCollectedSyp: cumulativeCollected,
      /** المتبقي على المريض من خطة العلاج بعد هذه الجلسة */
      remainingAfterSyp: planSyp > 0 ? Math.max(0, planSyp - cumulativeCollected) : null,
    }
  })

  const collectedSyp = sessions.reduce((a, s) => a + s.collectedSyp, 0)
  const billedSyp = sessions.reduce((a, s) => a + s.dueSyp, 0)
  const linkedSuppliesSyp = sessions.reduce((a, s) => a + s.suppliesSyp, 0)
  const unlinkedSuppliesSyp = unlinkedSupplies.reduce((a, s) => a + s.costSyp, 0)
  const suppliesSyp = linkedSuppliesSyp + unlinkedSuppliesSyp
  const netSyp = collectedSyp - suppliesSyp
  const doctorShareSyp = roundMoney(netSyp * doctorRatio)
  const totalValueSyp = planSyp > 0 ? planSyp : billedSyp
  return {
    rule: isOrthoSessionRule(orthoCase) ? ORTHO_SESSION_RULE : 'legacy',
    doctorSharePercent: Math.round(doctorRatio * 1e6) / 1e4,
    sessions,
    unlinkedSupplies,
    totals: {
      planSyp,
      /** قيمة العلاج المعتمدة للحساب: إجمالي الخطة، أو مجموع الجلسات إن لم تُحدد خطة */
      totalValueSyp,
      billedSyp,
      collectedSyp,
      remainingSyp: Math.max(0, totalValueSyp - collectedSyp),
      /** جزء الخطة الذي لم يُرسل للتحصيل بعد (جلسات قادمة) */
      unbilledPlanSyp: planSyp > 0 ? Math.max(0, planSyp - billedSyp) : 0,
      suppliesSyp,
      unlinkedSuppliesSyp,
      netSyp,
      triSplitSyp: triSplit(netSyp),
      doctorShareSyp,
      clinicShareSyp: roundMoney(netSyp - doctorShareSyp),
      sessionCount: sessions.length,
    },
  }
}

/**
 * قيود الأثر المالي المؤرخة لحالة تقويم بقاعدة الجلسات:
 *   + كل دفعة محصّلة بتاريخ تحصيلها (هذا هو الإيراد النقدي — لا إجمالي الخطة)
 *   − كل مستلزم بتاريخ جلسته
 * مجموع القيود ضمن فترة × نسبة الطبيب = حصته في تلك الفترة.
 */
export function orthoCaseCommissionEntries(orthoCase) {
  if (!isOrthoSessionRule(orthoCase)) return []
  const entries = []
  for (const inst of orthoCase.installments || []) {
    const iid = idOf(inst)
    for (const p of inst.payments || []) {
      const amt = roundMoney(p?.amountSyp)
      const d = ymd(p?.paidAt) || ymd(inst?.businessDate)
      if (!(amt > 0) || !d) continue
      entries.push({ kind: 'payment', date: d, amountSyp: amt, installmentId: iid })
    }
  }
  for (const s of orthoCase.supplies || []) {
    const cost = orthoSupplyCostSyp(s)
    if (!(cost > 0)) continue
    const d = orthoSupplyEffectiveDate(orthoCase, s)
    if (!d) continue
    entries.push({
      kind: 'supply',
      date: d,
      amountSyp: -cost,
      installmentId: supplyInstallmentId(orthoCase, s) || '',
      supplyId: idOf(s),
      name: String(s?.name || '').trim() || 'مستلزم',
      quantity: Math.max(0, Number(s?.quantity) || 0) || 1,
    })
  }
  return entries
}

/** مجموع القيود ضمن نطاق تاريخ: { collectedSyp, suppliesSyp, netSyp } */
export function orthoCaseNetInRange(orthoCase, from, to) {
  let collectedSyp = 0
  let suppliesSyp = 0
  for (const e of orthoCaseCommissionEntries(orthoCase)) {
    if (e.date < from || e.date > to) continue
    if (e.kind === 'payment') collectedSyp += e.amountSyp
    else suppliesSyp -= e.amountSyp
  }
  return { collectedSyp, suppliesSyp, netSyp: collectedSyp - suppliesSyp }
}
