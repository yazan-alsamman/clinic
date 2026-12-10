import mongoose from 'mongoose'

const materialLineSchema = new mongoose.Schema(
  {
    inventoryItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryItem', required: true },
    sku: { type: String, default: '' },
    name: { type: String, default: '' },
    unit: { type: String, default: '' },
    quantity: { type: Number, required: true, min: 0 },
    unitCostSyp: { type: Number, default: 0 },
    lineCostSyp: { type: Number, default: 0 },
    chargedUnitPriceSyp: { type: Number, default: 0 },
    lineChargeSyp: { type: Number, default: 0 },
  },
  { _id: false },
)

/** جلسة/إجراء سريري — الرسوم يدوية؛ لا يُعتبر مدفوعاً حتى يؤكد الاستقبال */
const clinicalSessionSchema = new mongoose.Schema(
  {
    patientId: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
    providerUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    department: { type: String, enum: ['laser', 'dermatology', 'dental', 'solarium', 'skin'], required: true, index: true },
    procedureDescription: { type: String, default: '', trim: true },
    sessionFeeSyp: { type: Number, required: true, min: 0 },
    /** سعر الجلسة الأصلي بالدولار (جلدية) */
    sessionFeeUsd: { type: Number, min: 0, default: 0 },
    feeCurrency: { type: String, enum: ['SYP', 'USD', ''], default: '' },
    businessDate: { type: String, required: true, index: true },
    notes: { type: String, default: '' },
    materials: { type: [materialLineSchema], default: [] },
    materialCostSypTotal: { type: Number, default: 0 },
    materialChargeSypTotal: { type: Number, default: 0 },
    billingItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'BillingItem', default: null },
    /** مَن أنشأ الجلسة من الاستقبال (بدون تفاصيل طبية بعد) */
    createdByReceptionUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: undefined,
    },
    /** ربط بجلسة ليزر عند التسجيل من ملف المريض — بدون default: null حتى لا يُخزَّن null مع فهرس unique+sparse (كان يمنع إنشاء أكثر من جلسة غير ليزر) */
    laserSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LaserSession',
      sparse: true,
      unique: true,
      index: true,
    },
    /** ربط بموعد بشرة — جلسة تحصيل واحدة لكل موعد */
    scheduleSlotId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ScheduleSlot',
      sparse: true,
      unique: true,
      index: true,
      default: undefined,
    },
    /** ربط بإجراء مخطط أسنان (معرف فرعي داخل patient.dentalChart) */
    dentalToothFdi: { type: Number, min: 11, max: 48, default: undefined },
    /** معرف إجراء المخطط أو قسط التقويم (مثل ortho:<ObjectId>) */
    dentalTreatmentId: { type: String, default: '', trim: true, maxlength: 64 },
    isPackageSession: { type: Boolean, default: false },
    /** بند إضافات (خارج الباكج + كفر) لجلسة ليزر ضمن باكج — يُحصَّل مستقلاً عن بند الباكج */
    packageAddonForLaserSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LaserSession',
      default: undefined,
      index: true,
    },
    /** شحن رصيد إضافي (ليس إجراء سريري) */
    isCreditTopUp: { type: Boolean, default: false },
    patientPackageId: { type: String, default: '' },
    patientPackageSessionId: { type: String, default: '' },
  },
  { timestamps: true },
)

clinicalSessionSchema.index({ billingItemId: 1 })
/** تقارير الأقسام حسب الفترة (البشرة…) وسجل جلسات المريض */
clinicalSessionSchema.index({ department: 1, businessDate: 1 })
clinicalSessionSchema.index({ patientId: 1, department: 1, businessDate: -1 })

export const ClinicalSession = mongoose.model('ClinicalSession', clinicalSessionSchema)
