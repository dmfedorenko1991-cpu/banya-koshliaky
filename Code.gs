/**
 * Приймає заявки із сайту бані та показує сайту зайнятий час.
 * Графік живе в Google Календарі: будь-яка подія в ньому закриває час на сайті,
 * а видалена подія знову його відкриває.
 *
 * Project Settings > Script properties:
 *   CALENDAR_ID   календар бронювань (порожньо: основний календар)
 *   EMAIL         куди надсилати заявки (порожньо: власник скрипта)
 *   TG_TOKEN, TG_CHAT   Telegram-бот і чат для сповіщень (необов'язково)
 * Project Settings > Time zone: Europe/Kyiv
 * Deploy > New deployment > Web app: Execute as Me, Who has access: Anyone
 */
var TZ = 'Europe/Kyiv', OPEN = 10, CLOSE = 22, GAP = 1, DAYS = 93, MAX_PER_DAY = 20; // OPEN, CLOSE, GAP як на сайті
var MIN = { 'Баня': 1, 'Чан': 3, 'Баня і чан': 3 };

function prop(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function calendar() { var id = prop('CALENDAR_ID'); return id ? CalendarApp.getCalendarById(id) : CalendarApp.getDefaultCalendar(); }
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function at(day, hour) { // 20270115, 18 -> момент за київським часом
  var s = String(day);
  return Utilities.parseDate(s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6) + ' ' + ('0' + hour).slice(-2) + ':00', TZ, 'yyyy-MM-dd HH:mm');
}

/** Лише зайняті години, без імен і телефонів: {"20270115":[[16,20]]} */
function doGet() {
  var now = new Date(), busy = {};
  calendar().getEvents(now, new Date(now.getTime() + DAYS * 864e5)).forEach(function (ev) {
    var a = ev.getStartTime().getTime(), b = ev.getEndTime().getTime();
    for (var t = a; t < b; t += 36e5) {
      var d = new Date(t), k = Utilities.formatDate(d, TZ, 'yyyyMMdd'), h = Number(Utilities.formatDate(d, TZ, 'H'));
      (busy[k] = busy[k] || []).push([h, h + 1]);
    }
    if (b > a) { // неповна остання година теж зайнята
      var e = new Date(b - 1), ke = Utilities.formatDate(e, TZ, 'yyyyMMdd'), he = Number(Utilities.formatDate(e, TZ, 'H'));
      (busy[ke] = busy[ke] || []).push([he, he + 1]);
    }
  });
  return json({ ok: true, busy: busy });
}

function doPost(e) {
  var q;
  try { q = JSON.parse(e.postData.contents); } catch (x) { return json({ ok: false, error: 'bad' }); }
  if (!q || q.site) return json({ ok: false, error: 'bad' }); // приховане поле заповнюють лише спам-боти
  var day = Number(q.day), h = Number(q.start), n = Number(q.hours), g = Number(q.guests);
  var name = String(q.name || '').trim().slice(0, 60), phone = String(q.phone || '').trim().slice(0, 25);
  var whole = [day, h, n, g].every(function (v) { return v % 1 === 0; });
  if (!whole || !/^20\d{6}$/.test(String(day)) || !MIN.hasOwnProperty(q.service) || n < MIN[q.service] || n > 6 ||
      h < OPEN || h + n > CLOSE || g < 1 || g > 20 || !name || phone.replace(/\D/g, '').length < 9) return json({ ok: false, error: 'bad' });
  var from = at(day, h), to = at(day, h + n), now = new Date();
  if (Utilities.formatDate(from, TZ, 'yyyyMMdd') !== String(day) || day <= Number(Utilities.formatDate(now, TZ, 'yyyyMMdd')) ||
      from.getTime() > now.getTime() + DAYS * 864e5) return json({ ok: false, error: 'bad' });

  var lock = LockService.getScriptLock(), cal = calendar(), text;
  if (!lock.tryLock(10000)) return json({ ok: false, error: 'retry' });
  try { // під замком: двоє гостей не займуть той самий час
    if (cal.getEvents(new Date(from.getTime() - GAP * 36e5), new Date(to.getTime() + GAP * 36e5)).length) return json({ ok: false, error: 'busy' });
    var cache = CacheService.getScriptCache(), key = 'n' + Utilities.formatDate(now, TZ, 'yyyyMMdd'), count = Number(cache.get(key) || 0);
    if (count >= MAX_PER_DAY) return json({ ok: false, error: 'limit' });
    text = q.service + '\n' + Utilities.formatDate(from, TZ, 'dd.MM.yyyy') + ', ' + h + ':00–' + (h + n) + ':00' +
      '\nГостей: ' + g + '\n' + name + ', ' + phone + '\nЦіна на сайті: ' + Number(q.price) + ' грн';
    cal.createEvent('ЗАЯВКА: ' + q.service + ', ' + name, from, to, { description: text + '\n\nПідтвердили гостю: приберіть слово ЗАЯВКА. Відмовили: видаліть подію.' });
    cache.put(key, String(count + 1), 21600);
  } finally { lock.releaseLock(); }
  notify('Нова заявка\n' + text + '\n\nЧас уже закрито в календарі. Зв\'яжіться з гостем, а якщо відмовляєте, видаліть подію.');
  return json({ ok: true });
}

function notify(text) { // збій сповіщення не скасовує заявку: вона вже в календарі
  try { MailApp.sendEmail(prop('EMAIL') || Session.getEffectiveUser().getEmail(), 'Нова заявка в баню', text); } catch (x) { console.error(x); }
  if (!prop('TG_TOKEN') || !prop('TG_CHAT')) return;
  try {
    UrlFetchApp.fetch('https://api.telegram.org/bot' + prop('TG_TOKEN') + '/sendMessage', { method: 'post', payload: { chat_id: prop('TG_CHAT'), text: text } });
  } catch (x) { console.error(x); }
}
