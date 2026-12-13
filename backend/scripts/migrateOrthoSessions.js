/**
 * ترحيل حالات التقويم القديمة إلى قاعدة الجلسات (ortho_sessions_v1).
 *
 * الحالات الجديدة تُنشأ تلقائياً على القاعدة الجديدة. الحالات القديمة تبقى على قاعدتها السابقة
 * (إجمالي الخطة × نسبة الطبيب بتاريخ البدء) حتى تُرحَّل صراحةً — لأن الترحيل يغيّر حصص الطبيب
 * في الأشهر السابقة (تصبح: كل دفعة محصّلة − مستلزمات جلستها، بالتقسيم الثلاثي، بتاريخ التحصيل).
 *
 * عرض فقط (لا يغيّر شيئاً) — الافتراضي:
 *   node scripts/migrateOrthoSessions.js
 *   node scripts/migrateOrthoSessions.js --patient=<patientId>
 *
 * التطبيق (بعد مراجعة القائمة والموافقة):
 *   node scripts/migrateOrthoSessions.js --apply --case=<caseId>     حالة واحدة
 *   node scripts/migrateOrthoSessions.js --apply --all               كل الحالات المعروضة
 *   --link-supplies-by-date  يربط كل مستلزم غير مرتبط بالجلسة الوحيدة التي تحمل نفس تاريخه
 *
 * لا يحذف أي بيانات: يضبط حقل commissionRule (واختيارياً installmentId للمستلزمات) فقط.
 * الدفعات وبنود التحصيل والصندوق لا تُلمس.
 */
import 'dotenv/config'
import mongoose from 'mongoose'
import { config } from '../src/config.js'
import { Patient } from '../src/models/Patient.js'
import { dentalSharePercentFor, loadDoctorShareContext } from '../src/services/doctorShareSettings.js'
import {
  ORTHO_SESSION_RULE,
  buildOrthoCaseSessionsView,
  orthoDoctorRatio,
  orthoPlanSyp,
  orthoSupplyCostSyp,
} from '../src/services/orthoSessions.js'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const all = args.includes('--all')
const linkByDate = args.includes('--link-supplies-by-date')
const argVal = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`))
  return a ? a.split('=')[1] : null
}
const patientId = argVal('patient')
const caseId = argVal('case')

const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US')
const ELIAS_RE = /الياس|إلياس|elias|elyas/i

function isEliasCase(c) {
  return String(c.providerKey || '') === 'elias' || ELIAS_RE.test(String(c.doctorName || ''))
}

/** المستلزمات غير المرتبطة التي يمكن ربطها بجلسة واحدة بنفس التاريخ */
function supplyLinksByDate(c) {
  const links = []
  for (const s of c.supplies || []) {
    if (s.installmentId) continue
    const d = String(s.businessDate || '').slice(0, 10)
    const same = (c.installments || []).filter((i) => String(i.businessDate || '').slice(0, 10) === d)
    if (same.length === 1) links.push({ supplyId: String(s._id), installmentId: String(same[0]._id) })
  }
  return links
}

async function main() {
  if (apply && !all && !caseId) {
    console.error('للتطبيق حدّد --case=<caseId> أو --all')
    process.exit(1)
  }
  await mongoose.connect(config.mongoUri)
  const ctx = await loadDoctorShareContext()
  const eliasPercent = dentalSharePercentFor({ isElias: true }, ctx)

  const q = { 'dentalChart.orthodonticCases.0': { $exists: true } }
  if (patientId) q._id = patientId
  const patients = await Patient.find(q).select('name fileNumber dentalChart.orthodonticCases').lean()

  let listed = 0
  let applied = 0
  for (const p of patients) {
    for (const c of p.dentalChart?.orthodonticCases || []) {
      if (String(c.commissionRule || '') === ORTHO_SESSION_RULE) continue
      if (caseId && String(c._id) !== caseId) continue
      listed += 1
      const isElias = isEliasCase(c)
      const pct = dentalSharePercentFor({ isElias, userId: c.providerUserId, name: c.doctorName }, ctx)
      const supplies = (c.supplies || []).reduce((a, s) => a + orthoSupplyCostSyp(s), 0)
      const plan = orthoPlanSyp(c)
      const view = buildOrthoCaseSessionsView(c, { doctorRatio: orthoDoctorRatio({ isElias, eliasPercent }) })
      const legacyShare = Math.round(((plan > 0 ? plan : view.totals.billedSyp) - supplies) * (pct / 100))
      const links = linkByDate ? supplyLinksByDate(c) : []
      console.log(
        `• ${p.name} (${p.fileNumber || '—'}) — حالة ${c._id} «${c.title || 'تقويم'}» — ${c.doctorName || '—'}\n` +
          `    الخطة ${fmt(plan)} · جلسات ${view.totals.sessionCount} · محصّل ${fmt(view.totals.collectedSyp)} · ` +
          `مستلزمات ${fmt(supplies)} (غير مرتبطة: ${view.unlinkedSupplies.length}${linkByDate ? `، تُربط بالتاريخ: ${links.length}` : ''})\n` +
          `    حصة الطبيب: القاعدة القديمة ${fmt(legacyShare)} (${pct}%) ← الجديدة ${fmt(view.totals.doctorShareSyp)} (${view.doctorSharePercent}%)`,
      )
      if (!apply) continue
      const set = { 'dentalChart.orthodonticCases.$[c].commissionRule': ORTHO_SESSION_RULE }
      const arrayFilters = [{ 'c._id': c._id }]
      links.forEach((l, i) => {
        set[`dentalChart.orthodonticCases.$[c].supplies.$[s${i}].installmentId`] = new mongoose.Types.ObjectId(l.installmentId)
        arrayFilters.push({ [`s${i}._id`]: new mongoose.Types.ObjectId(l.supplyId) })
      })
      await Patient.updateOne({ _id: p._id }, { $set: set }, { arrayFilters })
      applied += 1
    }
  }
  console.log(
    `\nحالات على القاعدة القديمة: ${listed}` +
      (apply ? ` — رُحّل منها: ${applied}` : ' — عرض فقط (أضف --apply مع --case=<id> أو --all للتطبيق)'),
  )
  await mongoose.disconnect()
}

main().catch(async (e) => {
  console.error(e)
  await mongoose.disconnect().catch(() => {})
  process.exit(1)
})
