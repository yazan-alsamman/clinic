export type ToothStatus = 'present' | 'missing' | 'implant'
export type ImplantColor = 'teal' | 'red'
export type SurfaceView = 'buccal' | 'occlusal'
export type SurfaceRegion = 'M' | 'D' | 'O' | 'B' | 'L' | 'I'

export type SurfaceOrigin = 'preexisting' | 'clinic'
export type ChartViewLayer = 'baseline' | 'clinic' | 'all'
export type ChartPaintMode = 'baseline' | 'clinic'

export type SurfaceMarkShape = 'fill' | 'outline' | 'cross' | 'stripe' | 'dot'
export type ChartMarkCategory = 'baseline' | 'clinic' | 'both'

export type DentalSurfaceMark = {
  view: SurfaceView
  region: SurfaceRegion
  label: string
  /** preexisting = عند القدوم، clinic = عمل العيادة */
  origin: SurfaceOrigin
  markOptionId?: string
  color?: string
  shape?: SurfaceMarkShape | ''
}

export type DentalChartMarkOption = {
  id: string
  name: string
  color: string
  shape: SurfaceMarkShape
  category: ChartMarkCategory
  active: boolean
  sortOrder: number
}

export type DentalPayment = {
  id: string
  amountSyp: number
  amountUsd: number
  currency: 'syp' | 'usd'
  usdSypRateUsed: number
  paidAt: string
  note: string
  /** الإجراءات العامة (قاعدة الجلسات): الجلسة التي حُصّلت فيها الدفعة */
  sessionId?: string | null
}

/** مستهلك ضمن جلسة إجراء عام */
export type GeneralSessionConsumable = {
  id: string
  name: string
  quantity: number
  amountSyp: number
  amountUsd: number
  costUsdSypRate: number
  costSyp: number
  effectiveDate: string
  addedAfterClose: boolean
  addedAt: string | null
  addedByName: string
  correctionReason: string
  removed: boolean
  removedAt: string | null
  removedByName: string
  removedReason: string
  removedAfterClose: boolean
}

export type GeneralSessionAdjustment = {
  id: string
  action: 'consumable_added' | 'consumable_removed' | string
  consumableName: string
  amountSyp: number
  businessDate: string
  reason: string
  at: string | null
  byName: string
  previousConsumablesSyp: number
  newConsumablesSyp: number
  previousNetSyp: number
  newNetSyp: number
  previousCommissionSyp: number
  newCommissionSyp: number
  commissionDeltaSyp: number
}

export type GeneralTreatmentSession = {
  id: string
  sessionDate: string
  note: string
  autoCreated: boolean
  closed: boolean
  closedAt: string | null
  closedByName: string
  closedAutomatically: boolean
  createdByName: string
  payments: { id: string; amountSyp: number; amountUsd: number; currency: string; paidAt: string; note: string }[]
  consumables: GeneralSessionConsumable[]
  adjustments: GeneralSessionAdjustment[]
  collectedSyp: number
  consumablesSyp: number
  netSyp: number
  commissionSyp: number
}

/** حساب الإجراء العام جلسةً جلسة (من الخادم) */
export type GeneralTreatmentSessionsView = {
  rule: string
  /** نسبة طبيب الإجراء من الإعدادات */
  sharePercent?: number
  sessions: GeneralTreatmentSession[]
  unassignedPayments: { id: string; amountSyp: number; paidAt: string; note: string }[]
  totals: {
    priceSyp: number
    collectedSyp: number
    remainingSyp: number
    consumablesSyp: number
    netSyp: number
    sessionsCommissionSyp: number
    unassignedCommissionSyp: number
    commissionSyp: number
  }
}

export type DentalToothTreatment = {
  id?: string
  procedureDescription: string
  totalCostSyp: number
  totalCostUsd: number
  costUsdSypRate: number
  doctorName: string
  providerUserId: string | null
  providerKey?: string
  businessDate: string
  payments: DentalPayment[]
  billingItemId?: string | null
  clinicalSessionId?: string | null
  billingStatus?: 'pending_payment' | 'paid' | 'cancelled' | null
  /** تخدير عام — تكلفة تُعامل مالياً مثل المخبر */
  generalAnesthesia?: boolean
  generalAnesthesiaAmountSyp?: number
  generalAnesthesiaAmountUsd?: number
  generalAnesthesiaUsdSypRate?: number
  /** '' = قاعدة قديمة، 'cash_sessions_v1' = (المحصّل في الجلسة − مستهلكاتها) × نسبة الطبيب */
  commissionRule?: string
  /** للعرض فقط — يديره الخادم */
  sessionsView?: GeneralTreatmentSessionsView | null
}

export type DentalLabWork = {
  id?: string
  /** معرّف المخبر من قائمة المخابر */
  labId?: string | null
  labName: string
  procedureDescription: string
  amountSyp: number
  amountUsd: number
  /** سعر الصرف لجزء الدولار (ل.س لكل 1 USD) */
  usdSypRate: number
  businessDate: string
  doctorName?: string
  providerUserId?: string | null
  providerKey?: string
  /** ربط اختياري بإجراء عام */
  linkedGeneralTreatmentId?: string | null
}

/** طبيب خاص بدون حساب مستخدم (د. الياس) */
export const DENTAL_ELIAS_VIRTUAL_ID = '__elias__'
export const DENTAL_ELIAS_DISPLAY_NAME = 'د. الياس'

export type DentalToothState = {
  fdi: number
  status: ToothStatus
  /** preexisting = جاء هكذا، clinic = خلع/زراعة في العيادة */
  statusOrigin: SurfaceOrigin
  /** إشارة الخلع تبقى مع الزراعة ومع أي علامة أخرى حتى يحذفها الطبيب */
  extractionMark?: boolean
  extractionOrigin?: SurfaceOrigin
  implantColor: ImplantColor | null
  surfaces: DentalSurfaceMark[]
  note: string
  treatments: DentalToothTreatment[]
  labWorks: DentalLabWork[]
}

export type DentalChartDto = {
  teeth: DentalToothState[]
  /** إجراءات عامة غير مرتبطة بسن (تنظيف، تبييض، …) */
  generalTreatments?: DentalToothTreatment[]
  /** مخابر مرتبطة بالإجراءات العامة */
  generalLabWorks?: DentalLabWork[]
  /** حالات التقويم — تسديد على دفعات */
  orthodonticCases?: DentalOrthodonticCase[]
  updatedAt: string | null
  updatedBy: string | null
}

export type DentalOrthoInstallment = {
  id?: string
  amountSyp: number
  amountUsd: number
  costUsdSypRate: number
  businessDate: string
  note: string
  payments: DentalPayment[]
  billingItemId?: string | null
  clinicalSessionId?: string | null
  billingStatus?: 'pending_payment' | 'paid' | 'cancelled' | null
}

export type DentalOrthoSupply = {
  id?: string
  name: string
  /** الكمية — المبلغ هو تكلفة السطر كاملة */
  quantity?: number
  amountSyp: number
  amountUsd: number
  costUsdSypRate: number
  businessDate: string
  /** جلسة التقويم (القسط) التي استُهلك فيها المستلزم */
  installmentId?: string | null
}

export type OrthoSessionSupplyView = {
  id: string
  name: string
  quantity: number
  costSyp: number
  unitCostSyp: number
  businessDate: string
  installmentId: string | null
}

export type OrthoSessionView = {
  id: string
  index: number
  sessionDate: string
  note: string
  dueSyp: number
  billingItemId: string | null
  payments: { id: string; amountSyp: number; amountUsd: number; currency: 'syp' | 'usd'; paidAt: string; note: string }[]
  collectedSyp: number
  unpaidSyp: number
  supplies: OrthoSessionSupplyView[]
  suppliesSyp: number
  netSyp: number
  triSplitSyp: number[]
  doctorShareSyp: number
  clinicShareSyp: number
  cumulativeCollectedSyp: number
  remainingAfterSyp: number | null
}

/** السجل المالي لجلسات حالة تقويم (من الخادم — للعرض فقط) */
export type OrthoCaseSessionsView = {
  rule: 'ortho_sessions_v1' | 'legacy'
  doctorSharePercent: number
  sessions: OrthoSessionView[]
  unlinkedSupplies: OrthoSessionSupplyView[]
  totals: {
    planSyp: number
    totalValueSyp: number
    billedSyp: number
    collectedSyp: number
    remainingSyp: number
    unbilledPlanSyp: number
    suppliesSyp: number
    unlinkedSuppliesSyp: number
    netSyp: number
    triSplitSyp: number[]
    doctorShareSyp: number
    clinicShareSyp: number
    sessionCount: number
  }
}

export type DentalOrthodonticCase = {
  id?: string
  title: string
  doctorName: string
  providerUserId: string | null
  providerKey?: string
  totalCostSyp: number
  totalCostUsd: number
  costUsdSypRate: number
  notes: string
  startedAt: string
  active: boolean
  installments: DentalOrthoInstallment[]
  supplies: DentalOrthoSupply[]
  /** 'ortho_sessions_v1' = كل جلسة مستقلة: (المدفوع − مستلزماتها) بالتقسيم الثلاثي؛ فارغ = القاعدة القديمة */
  commissionRule?: string
  sessionsView?: OrthoCaseSessionsView | null
}

export type ChartTool =
  | 'select'
  | 'healthy'
  | 'missing'
  | 'implant_teal'
  | 'implant_red'
  | 'clear_surface'
  | `mark:${string}`

export function isMarkTool(tool: ChartTool): tool is `mark:${string}` {
  return tool.startsWith('mark:')
}

export function markToolId(optionId: string): ChartTool {
  return `mark:${optionId}`
}

export function markOptionIdFromTool(tool: ChartTool): string | null {
  if (!isMarkTool(tool)) return null
  return tool.slice(5) || null
}

export const FDI_ALL = [
  18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28, 48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35,
  36, 37, 38,
] as const

export const UPPER_ROW = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28] as const
export const LOWER_ROW = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38] as const

export function toothKind(fdi: number): 'incisor' | 'canine' | 'premolar' | 'molar' {
  const pos = fdi % 10
  if (pos === 1 || pos === 2) return 'incisor'
  if (pos === 3) return 'canine'
  if (pos === 4 || pos === 5) return 'premolar'
  return 'molar'
}

export function isUpperFdi(fdi: number) {
  const q = Math.floor(fdi / 10)
  return q === 1 || q === 2
}

/** أسماء عربية حسب FDI */
export function arabicToothName(fdi: number): string {
  const names: Record<number, string> = {
    11: 'ثنية علوية يمنى',
    12: 'رباعية علوية يمنى',
    13: 'ناب علوي أيمن',
    14: 'ضاحك أول علوي أيمن',
    15: 'ضاحك ثانٍ علوي أيمن',
    16: 'طاحن أول علوي أيمن',
    17: 'طاحن ثانٍ علوي أيمن',
    18: 'طاحن ثالث علوي أيمن',
    21: 'ثنية علوية يسرى',
    22: 'رباعية علوية يسرى',
    23: 'ناب علوي أيسر',
    24: 'ضاحك أول علوي أيسر',
    25: 'ضاحك ثانٍ علوي أيسر',
    26: 'طاحن أول علوي أيسر',
    27: 'طاحن ثانٍ علوي أيسر',
    28: 'طاحن ثالث علوي أيسر',
    31: 'ثنية سفلية يسرى',
    32: 'رباعية سفلية يسرى',
    33: 'ناب سفلي أيسر',
    34: 'ضاحك أول سفلي أيسر',
    35: 'ضاحك ثانٍ سفلي أيسر',
    36: 'طاحن أول سفلي أيسر',
    37: 'طاحن ثانٍ سفلي أيسر',
    38: 'طاحن ثالث سفلي أيسر',
    41: 'ثنية سفلية يمنى',
    42: 'رباعية سفلية يمنى',
    43: 'ناب سفلي أيمن',
    44: 'ضاحك أول سفلي أيمن',
    45: 'ضاحك ثانٍ سفلي أيمن',
    46: 'طاحن أول سفلي أيمن',
    47: 'طاحن ثانٍ سفلي أيمن',
    48: 'طاحن ثالث سفلي أيمن',
  }
  return names[fdi] || `سن ${fdi}`
}

function todayIsoDateLocal() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function roundUsd(n: number) {
  return Math.round(Number(n) * 1e6) / 1e6
}

export function formatUsdAmount(n: number) {
  const v = Number(n) || 0
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(v)
}

/** عرض المبلغ بعملة الإدخال: دولار فقط أو ليرة فقط أو الاثنان إن وُجدا دون تحويل. */
export function formatEnteredAmount(syp: number, usd: number): string {
  const hasUsd = (Number(usd) || 0) > 0
  const hasSyp = Math.round(Number(syp) || 0) > 0
  if (hasUsd && !hasSyp) return `${formatUsdAmount(usd)} USD`
  if (hasSyp && !hasUsd) {
    return `${Math.round(Number(syp) || 0).toLocaleString('ar-SY')} ل.س`
  }
  if (hasUsd && hasSyp) {
    return `${Math.round(Number(syp) || 0).toLocaleString('ar-SY')} ل.س + ${formatUsdAmount(usd)} USD`
  }
  return '—'
}

/** التكلفة الكلية المكافئة بالليرة = ل.س + دولار×سعر الصرف */
export function treatmentEffectiveTotalSyp(t: DentalToothTreatment, fallbackRate?: number | null): number {
  const syp = Math.max(0, Math.round(Number(t.totalCostSyp) || 0))
  const usd = Math.max(0, Number(t.totalCostUsd) || 0)
  const rate =
    Number(t.costUsdSypRate) > 0 ? Number(t.costUsdSypRate) : Math.max(0, Number(fallbackRate) || 0)
  const fromUsd = usd > 0 && rate > 0 ? Math.round(usd * rate) : 0
  return syp + fromUsd
}

/**
 * معرّف مؤقت ثابت لإجراء جديد (يُرسل للخادم كمفتاح عميل clientKey).
 * إعادة إرسال نفس الإجراء قبل وصول _id من الخادم تُطابق به ولا تُنشئ إجراءً مكرراً.
 */
export function newClientKey(prefix = 't'): string {
  const c = (globalThis as { crypto?: Crypto }).crypto
  const rand =
    c && typeof c.randomUUID === 'function'
      ? c.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
  return `${prefix}-${rand}`
}

/** معرّف بصيغة ObjectId يولّده المتصفح لسجل جديد (جلسة تقويم…) ليُربط به ما يُضاف معه في نفس الحفظ */
export function newObjectIdHex(): string {
  const ts = Math.floor(Date.now() / 1000).toString(16).padStart(8, '0')
  let rest = ''
  const c = (globalThis as { crypto?: Crypto }).crypto
  if (c && typeof c.getRandomValues === 'function') {
    const bytes = new Uint8Array(8)
    c.getRandomValues(bytes)
    rest = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  } else {
    for (let i = 0; i < 16; i++) rest += Math.floor(Math.random() * 16).toString(16)
  }
  return ts + rest
}

export function emptyTreatment(): DentalToothTreatment {
  return {
    id: newClientKey('t'),
    procedureDescription: '',
    totalCostSyp: 0,
    totalCostUsd: 0,
    costUsdSypRate: 0,
    doctorName: '',
    providerUserId: null,
    providerKey: '',
    businessDate: todayIsoDateLocal(),
    payments: [],
    generalAnesthesia: false,
    generalAnesthesiaAmountSyp: 0,
    generalAnesthesiaAmountUsd: 0,
    generalAnesthesiaUsdSypRate: 0,
  }
}

export function normalizeTreatment(
  raw: Partial<DentalToothTreatment> | null | undefined,
  fallbackRate?: number | null,
): DentalToothTreatment {
  const totalCostSyp = Math.max(0, Math.round(Number(raw?.totalCostSyp) || 0))
  const totalCostUsd = Math.max(0, roundUsd(Number(raw?.totalCostUsd) || 0))
  let costUsdSypRate = Math.max(0, Number(raw?.costUsdSypRate) || 0)
  if (totalCostUsd > 0 && !(costUsdSypRate > 0)) {
    costUsdSypRate = Math.max(0, Number(fallbackRate) || 0)
  }
  if (!(totalCostUsd > 0)) costUsdSypRate = 0
  const effectiveTotal = treatmentEffectiveTotalSyp(
    { totalCostSyp, totalCostUsd, costUsdSypRate } as DentalToothTreatment,
    fallbackRate,
  )

  const payments: DentalPayment[] = []
  let paid = 0
  for (const p of raw?.payments || []) {
    const currency: 'syp' | 'usd' = String(p.currency || '').toLowerCase() === 'usd' ? 'usd' : 'syp'
    let amountUsd = Math.max(0, roundUsd(Number(p.amountUsd) || 0))
    let rateUsed = Math.max(0, Number(p.usdSypRateUsed) || 0)
    let amount = Math.max(0, Math.round(Number(p.amountSyp) || 0))
    if (currency === 'usd') {
      if (!(rateUsed > 0)) rateUsed = costUsdSypRate || Math.max(0, Number(fallbackRate) || 0)
      if (amountUsd > 0 && rateUsed > 0) amount = Math.round(amountUsd * rateUsed)
    } else {
      amountUsd = 0
      rateUsed = 0
    }
    if (!(amount > 0) && !(amountUsd > 0)) continue
    if (effectiveTotal > 0 && paid + amount > effectiveTotal) {
      amount = Math.max(0, effectiveTotal - paid)
      if (!(amount > 0)) break
      if (currency === 'usd' && rateUsed > 0) amountUsd = roundUsd(amount / rateUsed)
    }
    payments.push({
      id: String(p.id || `p-${payments.length}`),
      amountSyp: amount,
      amountUsd: currency === 'usd' ? amountUsd : 0,
      currency,
      usdSypRateUsed: currency === 'usd' ? rateUsed : 0,
      paidAt: String(p.paidAt || ''),
      note: String(p.note || ''),
      sessionId: p.sessionId ? String(p.sessionId) : null,
    })
    paid += amount
  }
  let businessDate = String(raw?.businessDate || '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    const firstPay = payments.find((p) => /^\d{4}-\d{2}-\d{2}$/.test(String(p.paidAt || '').slice(0, 10)))
    businessDate = firstPay ? String(firstPay.paidAt).slice(0, 10) : todayIsoDateLocal()
  }
  const providerRaw = raw?.providerUserId != null ? String(raw.providerUserId).trim() : ''
  const providerKey = String(raw?.providerKey || '').trim()
  const isElias =
    providerRaw === DENTAL_ELIAS_VIRTUAL_ID ||
    providerKey === 'elias' ||
    /الياس|إلياس|elias|elyas/i.test(String(raw?.doctorName || ''))
  const generalAnesthesia = Boolean(raw?.generalAnesthesia)
  let generalAnesthesiaAmountSyp = Math.max(0, Math.round(Number(raw?.generalAnesthesiaAmountSyp) || 0))
  let generalAnesthesiaAmountUsd = Math.max(0, roundUsd(Number(raw?.generalAnesthesiaAmountUsd) || 0))
  let generalAnesthesiaUsdSypRate = Math.max(0, Number(raw?.generalAnesthesiaUsdSypRate) || 0)
  if (generalAnesthesiaAmountUsd > 0 && !(generalAnesthesiaUsdSypRate > 0)) {
    generalAnesthesiaUsdSypRate = Math.max(0, Number(fallbackRate) || costUsdSypRate || 0)
  }
  if (!(generalAnesthesiaAmountUsd > 0)) generalAnesthesiaUsdSypRate = 0
  if (!generalAnesthesia) {
    generalAnesthesiaAmountSyp = 0
    generalAnesthesiaAmountUsd = 0
    generalAnesthesiaUsdSypRate = 0
  }
  return {
    id: raw?.id ? String(raw.id) : undefined,
    /** لا نستخدم trim هنا — يُستدعى عند كل حرف أثناء الكتابة ويمنع المسافات بين الكلمات */
    procedureDescription: String(raw?.procedureDescription || ''),
    totalCostSyp,
    totalCostUsd,
    costUsdSypRate,
    doctorName: isElias ? DENTAL_ELIAS_DISPLAY_NAME : String(raw?.doctorName || '').trim(),
    providerUserId: isElias ? DENTAL_ELIAS_VIRTUAL_ID : providerRaw || null,
    providerKey: isElias ? 'elias' : providerKey,
    businessDate,
    payments,
    billingItemId: raw?.billingItemId ? String(raw.billingItemId) : null,
    clinicalSessionId: raw?.clinicalSessionId ? String(raw.clinicalSessionId) : null,
    billingStatus: raw?.billingStatus || null,
    generalAnesthesia,
    generalAnesthesiaAmountSyp,
    generalAnesthesiaAmountUsd,
    generalAnesthesiaUsdSypRate,
    commissionRule: raw?.commissionRule ? String(raw.commissionRule) : '',
    sessionsView: raw?.sessionsView ?? null,
  }
}

export function generalAnesthesiaEffectiveSyp(
  t: DentalToothTreatment,
  fallbackRate?: number | null,
): number {
  if (!t.generalAnesthesia) return 0
  const syp = Math.max(0, Math.round(Number(t.generalAnesthesiaAmountSyp) || 0))
  const usd = Math.max(0, Number(t.generalAnesthesiaAmountUsd) || 0)
  const rate =
    Number(t.generalAnesthesiaUsdSypRate) > 0
      ? Number(t.generalAnesthesiaUsdSypRate)
      : Math.max(0, Number(fallbackRate) || 0)
  const fromUsd = usd > 0 && rate > 0 ? Math.round(usd * rate) : 0
  return syp + fromUsd
}

export function treatmentHasData(t: DentalToothTreatment | undefined): boolean {
  if (!t) return false
  return (
    Boolean(t.procedureDescription.trim()) ||
    t.totalCostSyp > 0 ||
    t.totalCostUsd > 0 ||
    Boolean(t.doctorName.trim()) ||
    Boolean(t.providerUserId) ||
    Boolean(t.providerKey?.trim()) ||
    t.payments.length > 0
  )
}

export function normalizeTreatmentsList(
  treatments: DentalToothTreatment[] | undefined,
  legacy?: DentalToothTreatment | null,
): DentalToothTreatment[] {
  if (Array.isArray(treatments) && treatments.length > 0) {
    return treatments.map((t) => normalizeTreatment(t))
  }
  if (legacy && treatmentHasData(legacy)) return [normalizeTreatment(legacy)]
  return [emptyTreatment()]
}

export function treatmentsHaveData(list: DentalToothTreatment[] | undefined): boolean {
  return (list || []).some(treatmentHasData)
}

export function treatmentPaidTotal(t: DentalToothTreatment): number {
  return Math.round(t.payments.reduce((s, p) => s + (Number(p.amountSyp) || 0), 0))
}

export function treatmentPaidTotalUsd(t: DentalToothTreatment): number {
  return roundUsd(t.payments.reduce((s, p) => s + (Number(p.amountUsd) || 0), 0))
}

export function treatmentRemaining(t: DentalToothTreatment, fallbackRate?: number | null): number {
  return Math.max(0, treatmentEffectiveTotalSyp(t, fallbackRate) - treatmentPaidTotal(t))
}

export function emptyLabWork(): DentalLabWork {
  return {
    id: `l-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    labId: null,
    labName: '',
    procedureDescription: '',
    amountSyp: 0,
    amountUsd: 0,
    usdSypRate: 0,
    businessDate: todayIsoDateLocal(),
    doctorName: '',
    providerUserId: null,
    providerKey: '',
  }
}

/** تكلفة المخبر المكافئة بالليرة = ل.س + دولار×سعر الصرف */
export function labEffectiveAmountSyp(lab: DentalLabWork, fallbackRate?: number | null): number {
  const syp = Math.max(0, Math.round(Number(lab.amountSyp) || 0))
  const usd = Math.max(0, Number(lab.amountUsd) || 0)
  const rate =
    Number(lab.usdSypRate) > 0 ? Number(lab.usdSypRate) : Math.max(0, Number(fallbackRate) || 0)
  const fromUsd = usd > 0 && rate > 0 ? Math.round(usd * rate) : 0
  return syp + fromUsd
}

export function normalizeLabWork(
  raw: Partial<DentalLabWork> | null | undefined,
  fallbackRate?: number | null,
): DentalLabWork {
  let businessDate = String(raw?.businessDate || '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) businessDate = todayIsoDateLocal()
  const providerRaw = raw?.providerUserId != null ? String(raw.providerUserId).trim() : ''
  const providerKey = String(raw?.providerKey || '').trim()
  const isElias =
    providerRaw === DENTAL_ELIAS_VIRTUAL_ID ||
    providerKey === 'elias' ||
    /الياس|إلياس|elias|elyas/i.test(String(raw?.doctorName || ''))
  const amountSyp = Math.max(0, Math.round(Number(raw?.amountSyp) || 0))
  const amountUsd = Math.max(0, roundUsd(Number(raw?.amountUsd) || 0))
  let usdSypRate = Math.max(0, Number(raw?.usdSypRate) || 0)
  if (amountUsd > 0 && !(usdSypRate > 0)) {
    usdSypRate = Math.max(0, Number(fallbackRate) || 0)
  }
  if (!(amountUsd > 0)) usdSypRate = 0
  return {
    id: raw?.id ? String(raw.id) : undefined,
    labId: raw?.labId ? String(raw.labId) : null,
    labName: String(raw?.labName || '').trim(),
    /** لا نستخدم trim هنا — يُستدعى عند كل حرف أثناء الكتابة ويمنع المسافات بين الكلمات */
    procedureDescription: String(raw?.procedureDescription || ''),
    amountSyp,
    amountUsd,
    usdSypRate,
    businessDate,
    doctorName: isElias ? DENTAL_ELIAS_DISPLAY_NAME : String(raw?.doctorName || '').trim(),
    providerUserId: isElias ? DENTAL_ELIAS_VIRTUAL_ID : providerRaw || null,
    providerKey: isElias ? 'elias' : providerKey,
    linkedGeneralTreatmentId: raw?.linkedGeneralTreatmentId
      ? String(raw.linkedGeneralTreatmentId)
      : null,
  }
}

export function labWorkHasData(row: DentalLabWork | undefined): boolean {
  if (!row) return false
  return (
    Boolean(row.labId) ||
    Boolean(row.labName.trim()) ||
    Boolean(row.procedureDescription.trim()) ||
    row.amountSyp > 0 ||
    row.amountUsd > 0
  )
}

export function installmentEffectiveTotalSyp(
  inst: DentalOrthoInstallment,
  fallbackRate?: number | null,
): number {
  const syp = Math.max(0, Math.round(Number(inst.amountSyp) || 0))
  const usd = Math.max(0, Number(inst.amountUsd) || 0)
  const rate =
    Number(inst.costUsdSypRate) > 0
      ? Number(inst.costUsdSypRate)
      : Math.max(0, Number(fallbackRate) || 0)
  const fromUsd = usd > 0 && rate > 0 ? Math.round(usd * rate) : 0
  return syp + fromUsd
}

export function emptyOrthoInstallment(): DentalOrthoInstallment {
  return {
    /** معرّف بصيغة الخادم حتى تُربط مستلزمات الجلسة بها في نفس الحفظ */
    id: newObjectIdHex(),
    amountSyp: 0,
    amountUsd: 0,
    costUsdSypRate: 0,
    businessDate: todayIsoDateLocal(),
    note: '',
    payments: [],
  }
}

export function normalizeOrthoInstallment(
  raw: Partial<DentalOrthoInstallment> | null | undefined,
  fallbackRate?: number | null,
): DentalOrthoInstallment {
  const amountSyp = Math.max(0, Math.round(Number(raw?.amountSyp) || 0))
  const amountUsd = Math.max(0, roundUsd(Number(raw?.amountUsd) || 0))
  let costUsdSypRate = Math.max(0, Number(raw?.costUsdSypRate) || 0)
  if (amountUsd > 0 && !(costUsdSypRate > 0)) {
    costUsdSypRate = Math.max(0, Number(fallbackRate) || 0)
  }
  if (!(amountUsd > 0)) costUsdSypRate = 0
  let businessDate = String(raw?.businessDate || '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) businessDate = todayIsoDateLocal()
  const payments: DentalPayment[] = []
  for (const p of raw?.payments || []) {
    const currency: 'syp' | 'usd' = String(p.currency || '').toLowerCase() === 'usd' ? 'usd' : 'syp'
    payments.push({
      id: String(p.id || `p-${payments.length}`),
      amountSyp: Math.max(0, Math.round(Number(p.amountSyp) || 0)),
      amountUsd: currency === 'usd' ? Math.max(0, roundUsd(Number(p.amountUsd) || 0)) : 0,
      currency,
      usdSypRateUsed: currency === 'usd' ? Math.max(0, Number(p.usdSypRateUsed) || 0) : 0,
      paidAt: String(p.paidAt || ''),
      note: String(p.note || ''),
    })
  }
  return {
    id: raw?.id ? String(raw.id) : undefined,
    amountSyp,
    amountUsd,
    costUsdSypRate,
    businessDate,
    note: String(raw?.note || ''),
    payments,
    billingItemId: raw?.billingItemId ? String(raw.billingItemId) : null,
    clinicalSessionId: raw?.clinicalSessionId ? String(raw.clinicalSessionId) : null,
    billingStatus: raw?.billingStatus || null,
  }
}

export function emptyOrthodonticCase(): DentalOrthodonticCase {
  return {
    id: `oc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: 'تقويم',
    doctorName: '',
    providerUserId: null,
    providerKey: '',
    totalCostSyp: 0,
    totalCostUsd: 0,
    costUsdSypRate: 0,
    notes: '',
    startedAt: todayIsoDateLocal(),
    active: true,
    installments: [],
    supplies: [],
  }
}

export function emptyOrthoSupply(): DentalOrthoSupply {
  return {
    id: `os-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: '',
    amountSyp: 0,
    amountUsd: 0,
    costUsdSypRate: 0,
    businessDate: todayIsoDateLocal(),
  }
}

export function normalizeOrthoSupply(
  raw: Partial<DentalOrthoSupply> | null | undefined,
  fallbackRate?: number | null,
): DentalOrthoSupply {
  const amountSyp = Math.max(0, Math.round(Number(raw?.amountSyp) || 0))
  const amountUsd = Math.max(0, roundUsd(Number(raw?.amountUsd) || 0))
  let costUsdSypRate = Math.max(0, Number(raw?.costUsdSypRate) || 0)
  if (amountUsd > 0 && !(costUsdSypRate > 0)) {
    costUsdSypRate = Math.max(0, Number(fallbackRate) || 0)
  }
  if (!(amountUsd > 0)) costUsdSypRate = 0
  let businessDate = String(raw?.businessDate || '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) businessDate = todayIsoDateLocal()
  const quantity = Math.max(0, Math.round((Number(raw?.quantity) || 0) * 1000) / 1000) || 1
  return {
    id: raw?.id ? String(raw.id) : undefined,
    name: String(raw?.name || ''),
    quantity,
    amountSyp,
    amountUsd,
    costUsdSypRate,
    businessDate,
    installmentId: raw?.installmentId ? String(raw.installmentId) : null,
  }
}

export function orthoSupplyEffectiveSyp(s: DentalOrthoSupply, fallbackRate?: number | null): number {
  const syp = Math.max(0, Math.round(Number(s.amountSyp) || 0))
  const usd = Math.max(0, Number(s.amountUsd) || 0)
  const rate =
    Number(s.costUsdSypRate) > 0 ? Number(s.costUsdSypRate) : Math.max(0, Number(fallbackRate) || 0)
  const fromUsd = usd > 0 && rate > 0 ? Math.round(usd * rate) : 0
  return syp + fromUsd
}

export function orthoSupplyHasData(s: DentalOrthoSupply | undefined): boolean {
  if (!s) return false
  return Boolean(s.name.trim()) || s.amountSyp > 0 || s.amountUsd > 0
}

export function normalizeOrthodonticCase(
  raw: Partial<DentalOrthodonticCase> | null | undefined,
  fallbackRate?: number | null,
): DentalOrthodonticCase {
  const totalCostSyp = Math.max(0, Math.round(Number(raw?.totalCostSyp) || 0))
  const totalCostUsd = Math.max(0, roundUsd(Number(raw?.totalCostUsd) || 0))
  let costUsdSypRate = Math.max(0, Number(raw?.costUsdSypRate) || 0)
  if (totalCostUsd > 0 && !(costUsdSypRate > 0)) {
    costUsdSypRate = Math.max(0, Number(fallbackRate) || 0)
  }
  if (!(totalCostUsd > 0)) costUsdSypRate = 0
  let startedAt = String(raw?.startedAt || '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startedAt)) startedAt = todayIsoDateLocal()
  const providerRaw = raw?.providerUserId != null ? String(raw.providerUserId).trim() : ''
  const providerKey = String(raw?.providerKey || '').trim()
  const isElias =
    providerRaw === DENTAL_ELIAS_VIRTUAL_ID ||
    providerKey === 'elias' ||
    /الياس|إلياس|elias|elyas/i.test(String(raw?.doctorName || ''))
  return {
    id: raw?.id ? String(raw.id) : undefined,
    title: String(raw?.title || 'تقويم').trim() || 'تقويم',
    doctorName: isElias ? DENTAL_ELIAS_DISPLAY_NAME : String(raw?.doctorName || '').trim(),
    providerUserId: isElias ? DENTAL_ELIAS_VIRTUAL_ID : providerRaw || null,
    providerKey: isElias ? 'elias' : providerKey,
    totalCostSyp,
    totalCostUsd,
    costUsdSypRate,
    notes: String(raw?.notes || ''),
    startedAt,
    active: raw?.active === false ? false : true,
    installments: (raw?.installments || []).map((x) => normalizeOrthoInstallment(x, fallbackRate)),
    supplies: (raw?.supplies || [])
      .map((x) => normalizeOrthoSupply(x, fallbackRate))
      .filter(orthoSupplyHasData),
    commissionRule: String(raw?.commissionRule || ''),
    sessionsView: raw?.sessionsView ?? null,
  }
}

export function orthodonticCaseHasData(c: DentalOrthodonticCase | undefined): boolean {
  if (!c) return false
  return (
    Boolean(c.doctorName.trim()) ||
    Boolean(c.providerUserId) ||
    Boolean(c.providerKey?.trim()) ||
    c.totalCostSyp > 0 ||
    c.totalCostUsd > 0 ||
    Boolean(c.notes.trim()) ||
    c.installments.length > 0 ||
    (c.supplies || []).length > 0
  )
}

export function installmentPaidTotal(inst: DentalOrthoInstallment): number {
  return Math.round(inst.payments.reduce((s, p) => s + (Number(p.amountSyp) || 0), 0))
}

export function installmentPaidNative(inst: DentalOrthoInstallment): { syp: number; usd: number } {
  let syp = 0
  let usd = 0
  for (const p of inst.payments || []) {
    if (String(p.currency || '').toLowerCase() === 'usd' && Number(p.amountUsd) > 0) {
      usd += Number(p.amountUsd) || 0
    } else {
      syp += Math.round(Number(p.amountSyp) || 0)
    }
  }
  return { syp: Math.round(syp), usd: roundUsd(usd) }
}

export function installmentRemaining(inst: DentalOrthoInstallment, fallbackRate?: number | null): number {
  return Math.max(0, installmentEffectiveTotalSyp(inst, fallbackRate) - installmentPaidTotal(inst))
}

export function formatInstallmentRemaining(inst: DentalOrthoInstallment, fallbackRate?: number | null): string {
  const usd = Math.max(0, Number(inst.amountUsd) || 0)
  const syp = Math.max(0, Math.round(Number(inst.amountSyp) || 0))
  if (usd > 0 && !(syp > 0)) {
    const paidUsd = installmentPaidNative(inst).usd
    const paidSyp = installmentPaidNative(inst).syp
    const rate =
      Number(inst.costUsdSypRate) > 0
        ? Number(inst.costUsdSypRate)
        : Math.max(0, Number(fallbackRate) || 0)
    const paidAsUsd =
      paidUsd > 0 ? paidUsd : rate > 0 && paidSyp > 0 ? roundUsd(paidSyp / rate) : 0
    const rem = Math.max(0, roundUsd(usd - paidAsUsd))
    if (!(rem > 0)) return ''
    return `متبقي ${formatUsdAmount(rem)} USD`
  }
  const remSyp = installmentRemaining(inst, fallbackRate)
  if (!(remSyp > 0)) return ''
  return `متبقي ${remSyp.toLocaleString('ar-SY')} ل.س`
}

export function normalizeLabWorksList(
  list: DentalLabWork[] | undefined,
  fallbackRate?: number | null,
): DentalLabWork[] {
  return (list || []).map((x) => normalizeLabWork(x, fallbackRate)).filter(labWorkHasData)
}

export function toothShowsExtraction(t: Pick<DentalToothState, 'status' | 'extractionMark'>): boolean {
  return t.extractionMark === true || t.status === 'missing'
}

export function toothExtractionOrigin(t: DentalToothState): SurfaceOrigin {
  if (t.extractionMark) return t.extractionOrigin === 'clinic' ? 'clinic' : 'preexisting'
  if (t.status === 'missing') return t.statusOrigin === 'clinic' ? 'clinic' : 'preexisting'
  return 'preexisting'
}

export function defaultTooth(fdi: number): DentalToothState {
  return {
    fdi,
    status: 'present',
    statusOrigin: 'preexisting',
    extractionMark: false,
    extractionOrigin: 'preexisting',
    implantColor: null,
    surfaces: [],
    note: '',
    treatments: [emptyTreatment()],
    labWorks: [],
  }
}

export function normalizeSurfaceMark(raw: Partial<DentalSurfaceMark> | null | undefined): DentalSurfaceMark {
  const view = raw?.view === 'occlusal' ? 'occlusal' : 'buccal'
  const region = String(raw?.region || 'O').toUpperCase() as SurfaceRegion
  const shapeRaw = String(raw?.shape || '').trim()
  const colorRaw = String(raw?.color || '').trim()
  const shapes: SurfaceMarkShape[] = ['fill', 'outline', 'cross', 'stripe', 'dot']
  return {
    view,
    region: (['M', 'D', 'O', 'B', 'L', 'I'].includes(region) ? region : 'O') as SurfaceRegion,
    label: String(raw?.label || 'حشوة كومبوزيت').trim() || 'حشوة كومبوزيت',
    origin: raw?.origin === 'clinic' ? 'clinic' : 'preexisting',
    markOptionId: String(raw?.markOptionId || '').trim() || undefined,
    color: /^#[0-9a-fA-F]{3,8}$/.test(colorRaw) ? colorRaw.toLowerCase() : undefined,
    shape: shapes.includes(shapeRaw as SurfaceMarkShape) ? (shapeRaw as SurfaceMarkShape) : undefined,
  }
}

export function teethMapFromChart(
  teeth: Array<DentalToothState & { treatment?: DentalToothTreatment }> | undefined,
): Map<number, DentalToothState> {
  const map = new Map<number, DentalToothState>()
  for (const fdi of FDI_ALL) map.set(fdi, defaultTooth(fdi))
  for (const t of teeth || []) {
    if (!map.has(t.fdi)) continue
    const status = t.status === 'missing' || t.status === 'implant' ? t.status : 'present'
    map.set(t.fdi, {
      fdi: t.fdi,
      status,
      statusOrigin: t.statusOrigin === 'clinic' ? 'clinic' : 'preexisting',
      extractionMark: t.extractionMark === true || status === 'missing',
      extractionOrigin:
        t.extractionOrigin === 'clinic' || (status === 'missing' && t.statusOrigin === 'clinic')
          ? 'clinic'
          : 'preexisting',
      implantColor: status === 'implant' ? (t.implantColor === 'red' ? 'red' : 'teal') : null,
      surfaces: Array.isArray(t.surfaces) ? t.surfaces.map((s) => normalizeSurfaceMark(s)) : [],
      note: String(t.note || ''),
      treatments: normalizeTreatmentsList(t.treatments, t.treatment),
      labWorks: Array.isArray(t.labWorks) ? t.labWorks.map((x) => normalizeLabWork(x)) : [],
    })
  }
  return map
}

export function chartTeethPayload(map: Map<number, DentalToothState>): DentalToothState[] {
  return [...map.values()]
    .filter(
      (t) =>
        t.status !== 'present' ||
        t.extractionMark === true ||
        t.surfaces.length > 0 ||
        Boolean(t.note.trim()) ||
        treatmentsHaveData(t.treatments) ||
        normalizeLabWorksList(t.labWorks).length > 0,
    )
    .map((t) => ({
      fdi: t.fdi,
      status: t.status,
      statusOrigin: t.status === 'present' ? 'preexisting' : t.statusOrigin || 'preexisting',
      extractionMark: t.extractionMark === true || t.status === 'missing',
      extractionOrigin: toothExtractionOrigin(t),
      implantColor: t.status === 'implant' ? t.implantColor : null,
      surfaces: t.surfaces.map((s) => normalizeSurfaceMark(s)),
      note: t.note,
      treatments: (t.treatments || [])
        .map((x) =>
          normalizeTreatment({
            ...x,
            procedureDescription: String(x.procedureDescription || '').trim(),
          }),
        )
        .filter(treatmentHasData),
      labWorks: normalizeLabWorksList(t.labWorks).map((x) =>
        normalizeLabWork({
          ...x,
          procedureDescription: String(x.procedureDescription || '').trim(),
        }),
      ),
    }))
    .sort((a, b) => a.fdi - b.fdi)
}

/** عرض السن حسب طبقة العرض (حالة الدخول / عمل العيادة / الكل) */
export function toothForViewLayer(tooth: DentalToothState, layer: ChartViewLayer): DentalToothState {
  if (layer === 'all') return tooth

  if (layer === 'baseline') {
    const extractionClinic = toothExtractionOrigin(tooth) === 'clinic' && toothShowsExtraction(tooth)
    const keepExtraction = toothShowsExtraction(tooth) && !extractionClinic
    const keepImplant = tooth.status === 'implant' && tooth.statusOrigin !== 'clinic'
    const status: ToothStatus = keepImplant ? 'implant' : keepExtraction ? 'missing' : 'present'
    return {
      ...tooth,
      status,
      statusOrigin: 'preexisting',
      extractionMark: keepExtraction && keepImplant,
      extractionOrigin: 'preexisting',
      implantColor: keepImplant ? tooth.implantColor : null,
      surfaces: tooth.surfaces.filter((s) => s.origin !== 'clinic'),
      /** أخفِ مؤشرات الإجراءات في طبقة الدخول */
      treatments: [],
      labWorks: [],
    }
  }

  // عمل العيادة: إجراءات العيادة + إبقاء علامات حالة الدخول ظاهرة للطبيب
  return {
    ...tooth,
    status: tooth.status,
    statusOrigin: tooth.status === 'present' ? 'preexisting' : tooth.statusOrigin || 'preexisting',
    implantColor: tooth.status === 'implant' ? tooth.implantColor : null,
    surfaces: tooth.surfaces,
    treatments: tooth.treatments,
    labWorks: tooth.labWorks,
  }
}

export function toothHasClinicWork(t: DentalToothState): boolean {
  return (
    treatmentsHaveData(t.treatments) ||
    normalizeLabWorksList(t.labWorks).length > 0 ||
    t.surfaces.some((s) => s.origin === 'clinic') ||
    (t.status !== 'present' && t.statusOrigin === 'clinic') ||
    (t.extractionMark === true && t.extractionOrigin === 'clinic')
  )
}

export function toothStatusLabel(t: DentalToothState): string {
  const originHint =
    t.status !== 'present'
      ? t.statusOrigin === 'clinic'
        ? ' (عمل العيادة)'
        : ' (عند القدوم)'
      : ''
  const extracted = toothShowsExtraction(t)
  const implanted = t.status === 'implant'
  if (extracted && implanted) {
    const implantLabel = t.implantColor === 'red' ? 'زراعة (حمراء)' : 'زراعة'
    return `خلع + ${implantLabel}`
  }
  if (extracted) return `سن مخلوع${toothExtractionOrigin(t) === 'clinic' ? ' (عمل العيادة)' : ' (عند القدوم)'}`
  if (implanted)
    return `${t.implantColor === 'red' ? 'زراعة (حمراء)' : 'زراعة'}${originHint}`
  const preexisting = t.surfaces.filter((s) => s.origin !== 'clinic')
  const clinicSurf = t.surfaces.filter((s) => s.origin === 'clinic')
  const parts: string[] = []
  if (preexisting.length) parts.push(`دخول: ${preexisting.map((s) => s.label).join(' · ')}`)
  if (clinicSurf.length) parts.push(`عيادة: ${clinicSurf.map((s) => s.label).join(' · ')}`)
  const active = (t.treatments || []).filter(treatmentHasData)
  if (active.length > 0) {
    if (active.length === 1) {
      const one = active[0]
      const rem = treatmentRemaining(one)
      if (one.totalCostSyp > 0 || one.totalCostUsd > 0) {
        parts.push(
          rem > 0
            ? `إجراء — متبقي ${rem.toLocaleString('ar-SY')} ل.س`
            : 'إجراء — مسدّد بالكامل',
        )
      } else {
        parts.push(one.procedureDescription.trim().slice(0, 40) || 'إجراء مسجّل')
      }
    } else {
      parts.push(`${active.length} إجراءات`)
    }
  }
  if (parts.length) return parts.join(' · ')
  if (t.note.trim()) return t.note.trim()
  return 'سليم'
}
