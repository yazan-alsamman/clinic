/**
 * قفل تسلسلي لكل مفتاح (مثلاً لكل مريض) داخل عملية الخادم الواحدة.
 * يمنع طلبين متزامنين لنفس المريض من قراءة نفس الحالة السابقة ثم إنشاء سجلات مكررة
 * (مثل: حفظ يدوي + حفظ تلقائي لنفس إجراء التاج في نفس اللحظة).
 * الخادم يعمل بعملية واحدة (pm2 fork, instances: 1) لذلك يكفي قفل داخل الذاكرة.
 */
const tails = new Map()

export async function withKeyedLock(key, fn) {
  const k = String(key || '')
  const prev = tails.get(k) || Promise.resolve()
  let release
  const current = new Promise((resolve) => {
    release = resolve
  })
  const tail = prev.then(() => current)
  tails.set(k, tail)
  try {
    await prev
    return await fn()
  } finally {
    release()
    if (tails.get(k) === tail) tails.delete(k)
  }
}
