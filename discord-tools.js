/* VentroHosting Discord tools: timestamp generator and embed builder. Plain JavaScript, no libraries, no cookies, no storage.
   Everything runs in the visitor's browser. The only network request is the optional "send to webhook" of the embed builder:
   it goes straight from the browser to discord.com / discordapp.com (host check in webhookUrl()), never through our server.
   The pure functions at the top are exported for the Node test (website-v2/tools/test-discord-tools.mjs). */
(function (root) {
  'use strict';

  /* ---------- Timestamp ---------- */

  var FORMATS = [
    { code: 't', name: 'Kurze Uhrzeit' },
    { code: 'T', name: 'Lange Uhrzeit' },
    { code: 'd', name: 'Kurzes Datum' },
    { code: 'D', name: 'Langes Datum' },
    { code: 'f', name: 'Datum und Uhrzeit' },
    { code: 'F', name: 'Wochentag, Datum und Uhrzeit' },
    { code: 'R', name: 'Relative Zeit' }
  ];

  var dtfCache = {};
  function dtf(tz) {
    if (!dtfCache[tz]) {
      dtfCache[tz] = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
      });
    }
    return dtfCache[tz];
  }

  /* offset of a time zone from UTC at the instant ms, in milliseconds (positive east of Greenwich) */
  function tzOffsetMs(ms, tz) {
    var parts = dtf(tz).formatToParts(new Date(ms)), v = {};
    for (var i = 0; i < parts.length; i++) { if (parts[i].type !== 'literal') { v[parts[i].type] = parseInt(parts[i].value, 10); } }
    var asUtc = Date.UTC(v.year, v.month - 1, v.day, v.hour % 24, v.minute, v.second);
    return asUtc - Math.floor(ms / 1000) * 1000;
  }

  /* wall-clock time in a zone -> Unix seconds. state: 'ok', 'gap' (time skipped by the switch to summer time: the offset before
     the switch is used, like Python's zoneinfo), 'ambiguous' (time occurs twice at the switch back: the first one is used) */
  function wallToUnix(y, mo, d, h, mi, s, tz) {
    var guess = Date.UTC(y, mo - 1, d, h, mi, s || 0);
    var before = tzOffsetMs(guess - 86400000, tz), after = tzOffsetMs(guess + 86400000, tz);
    if (before === after) { return { unix: Math.floor((guess - before) / 1000), state: 'ok' }; }
    var c1 = guess - before, c2 = guess - after;
    var v1 = tzOffsetMs(c1, tz) === before, v2 = tzOffsetMs(c2, tz) === after;
    if (v1 && v2 && c1 !== c2) { return { unix: Math.floor(Math.min(c1, c2) / 1000), state: 'ambiguous' }; }
    if (v1) { return { unix: Math.floor(c1 / 1000), state: 'ok' }; }
    if (v2) { return { unix: Math.floor(c2 / 1000), state: 'ok' }; }
    return { unix: Math.floor(c1 / 1000), state: 'gap' };
  }

  /* "2026-11-18T12:00" or "...T12:00:30" -> [y, mo, d, h, mi, s] or null (also rejects 2026-02-31) */
  function parseLocal(value) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || '').trim());
    if (!m) { return null; }
    var a = [+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0)];
    var chk = new Date(Date.UTC(a[0], a[1] - 1, a[2], a[3], a[4], a[5]));
    if (chk.getUTCFullYear() !== a[0] || chk.getUTCMonth() !== a[1] - 1 || chk.getUTCDate() !== a[2] || chk.getUTCHours() !== a[3] || chk.getUTCMinutes() !== a[4]) { return null; }
    return a;
  }

  function tag(unix, code) { return '<t:' + unix + ':' + code + '>'; }

  /* preview text like Discord shows it for a German user; tz = zone of the viewer (default: the browser's) */
  function preview(unix, code, nowMs, tz) {
    var ms = unix * 1000, loc = 'de-DE', z = tz ? { timeZone: tz } : {};
    function f(o) { return new Intl.DateTimeFormat(loc, Object.assign({}, z, o)).format(new Date(ms)); }
    var time = { hour: '2-digit', minute: '2-digit' };
    switch (code) {
      case 't': return f(time);
      case 'T': return f({ hour: '2-digit', minute: '2-digit', second: '2-digit' });
      case 'd': return f({ day: '2-digit', month: '2-digit', year: 'numeric' });
      case 'D': return f({ day: 'numeric', month: 'long', year: 'numeric' });
      case 'f': return f({ day: 'numeric', month: 'long', year: 'numeric' }) + ' ' + f(time);
      case 'F': return f({ weekday: 'long' }) + ', ' + f({ day: 'numeric', month: 'long', year: 'numeric' }) + ' ' + f(time);
      case 'R': return relative(unix, nowMs);
      default: return '';
    }
  }

  function relative(unix, nowMs) {
    var diff = unix - Math.floor(nowMs / 1000), abs = Math.abs(diff), rtf = new Intl.RelativeTimeFormat('de', { numeric: 'auto' });
    var sign = diff < 0 ? -1 : 1;
    if (abs < 60) { return rtf.format(sign * abs, 'second'); }
    if (abs < 3600) { return rtf.format(sign * Math.round(abs / 60), 'minute'); }
    if (abs < 86400) { return rtf.format(sign * Math.round(abs / 3600), 'hour'); }
    if (abs < 86400 * 30) { return rtf.format(sign * Math.round(abs / 86400), 'day'); }
    if (abs < 86400 * 365) { return rtf.format(sign * Math.round(abs / (86400 * 30.4375)), 'month'); }
    return rtf.format(sign * Math.round(abs / (86400 * 365.25)), 'year');
  }

  /* ---------- Embed ---------- */

  /* limits from the Discord documentation (Channel resource > Embed limits, Webhook resource > Execute Webhook) */
  var LIMITS = { title: 256, description: 4096, fields: 25, fieldName: 256, fieldValue: 1024, footer: 2048, author: 256, total: 6000, content: 2000, username: 80 };

  function len(s) { return Array.from(String(s || '')).length; }
  function trimmed(s) { return String(s == null ? '' : s).trim(); }

  function isHttpUrl(s) {
    try { var u = new URL(s); return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname !== '' && !u.username && !u.password; } catch (e) { return false; }
  }

  function colorInt(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(trimmed(hex));
    return m ? parseInt(m[1], 16) : null;
  }

  /* state -> {embed, payload}; empty values are left out (Discord rejects empty strings) */
  function buildEmbed(st) {
    var e = {};
    if (trimmed(st.title)) { e.title = st.title; }
    if (trimmed(st.description)) { e.description = st.description; }
    if (trimmed(st.url)) { e.url = trimmed(st.url); }
    if (st.colorOn && colorInt(st.color) !== null) { e.color = colorInt(st.color); }
    if (trimmed(st.authorName)) {
      e.author = { name: st.authorName };
      if (trimmed(st.authorUrl)) { e.author.url = trimmed(st.authorUrl); }
      if (trimmed(st.authorIcon)) { e.author.icon_url = trimmed(st.authorIcon); }
    }
    if (trimmed(st.footerText)) {
      e.footer = { text: st.footerText };
      if (trimmed(st.footerIcon)) { e.footer.icon_url = trimmed(st.footerIcon); }
    }
    if (trimmed(st.image)) { e.image = { url: trimmed(st.image) }; }
    if (trimmed(st.thumbnail)) { e.thumbnail = { url: trimmed(st.thumbnail) }; }
    if (trimmed(st.timestamp)) { e.timestamp = trimmed(st.timestamp); }
    var fields = [];
    (st.fields || []).forEach(function (f) {
      if (trimmed(f.name) || trimmed(f.value)) { fields.push({ name: f.name || '', value: f.value || '', inline: !!f.inline }); }
    });
    if (fields.length) { e.fields = fields; }
    var payload = {};
    if (trimmed(st.content)) { payload.content = st.content; }
    if (trimmed(st.username)) { payload.username = trimmed(st.username); }
    payload.embeds = Object.keys(e).length ? [e] : [];
    return { embed: e, payload: payload };
  }

  /* total length as Discord counts it: title, description, footer text, author name, field names and values */
  function totalLength(e) {
    var n = len(e.title) + len(e.description) + len(e.footer && e.footer.text) + len(e.author && e.author.name);
    (e.fields || []).forEach(function (f) { n += len(f.name) + len(f.value); });
    return n;
  }

  function validate(st) {
    var b = buildEmbed(st), e = b.embed, errors = [], p = b.payload;
    function over(label, s, max) { if (len(s) > max) { errors.push(label + ' ist zu lang (' + len(s) + ' von ' + max + ' Zeichen).'); } }
    over('Der Titel', e.title, LIMITS.title);
    over('Die Beschreibung', e.description, LIMITS.description);
    over('Der Autorname', e.author && e.author.name, LIMITS.author);
    over('Der Fußzeilentext', e.footer && e.footer.text, LIMITS.footer);
    over('Der Nachrichtentext', p.content, LIMITS.content);
    over('Der Webhook-Name', p.username, LIMITS.username);
    if ((e.fields || []).length > LIMITS.fields) { errors.push('Es sind höchstens ' + LIMITS.fields + ' Felder erlaubt (aktuell ' + e.fields.length + ').'); }
    (e.fields || []).forEach(function (f, i) {
      var n = i + 1;
      if (!trimmed(f.name)) { errors.push('Feld ' + n + ': Der Name fehlt.'); }
      if (!trimmed(f.value)) { errors.push('Feld ' + n + ': Der Wert fehlt.'); }
      over('Feld ' + n + ': Der Name', f.name, LIMITS.fieldName);
      over('Feld ' + n + ': Der Wert', f.value, LIMITS.fieldValue);
    });
    var total = totalLength(e);
    if (total > LIMITS.total) { errors.push('Die Gesamtlänge ist zu groß (' + total + ' von ' + LIMITS.total + ' Zeichen).'); }
    [['Die Titel-Adresse', e.url], ['Die Autor-Adresse', e.author && e.author.url], ['Das Autor-Symbol', e.author && e.author.icon_url],
      ['Das Fußzeilen-Symbol', e.footer && e.footer.icon_url], ['Das Bild', e.image && e.image.url], ['Das Vorschaubild', e.thumbnail && e.thumbnail.url]].forEach(function (u) {
      if (u[1] && !isHttpUrl(u[1])) { errors.push(u[0] + ' muss eine Adresse mit https:// sein.'); }
    });
    if (e.footer === undefined && trimmed(st.footerIcon)) { errors.push('Das Fußzeilen-Symbol braucht einen Fußzeilentext.'); }
    if (e.author === undefined && (trimmed(st.authorUrl) || trimmed(st.authorIcon))) { errors.push('Autor-Adresse und -Symbol brauchen einen Autornamen.'); }
    if (trimmed(st.timestamp) && isNaN(Date.parse(st.timestamp))) { errors.push('Der Zeitstempel ist ungültig.'); }
    if (!trimmed(p.content) && !p.embeds.length) { errors.push('Es gibt noch nichts zu senden: Fülle mindestens ein Feld aus.'); }
    return { errors: errors, total: total, embed: e, payload: p };
  }

  /* only the real Discord hosts; the check works on the parsed URL, so discord.com.evil.example or discord.com@evil.example fail */
  var WEBHOOK_HOSTS = ['discord.com', 'ptb.discord.com', 'canary.discord.com', 'discordapp.com', 'ptb.discordapp.com', 'canary.discordapp.com'];
  function webhookUrl(input) {
    var s = trimmed(input), u;
    if (!s) { return { ok: false, reason: 'Bitte füge die Webhook-URL ein.' }; }
    try { u = new URL(s); } catch (e) { return { ok: false, reason: 'Das ist keine gültige Adresse.' }; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || WEBHOOK_HOSTS.indexOf(u.hostname) < 0) {
      return { ok: false, reason: 'Erlaubt sind nur Webhook-Adressen von discord.com oder discordapp.com (https).' };
    }
    if (!/^\/api(\/v\d+)?\/webhooks\/\d{15,25}\/[A-Za-z0-9._-]{20,}\/?$/.test(u.pathname)) {
      return { ok: false, reason: 'Die Adresse sieht nicht wie eine Webhook-URL aus (…/api/webhooks/ID/TOKEN).' };
    }
    return { ok: true, url: u.origin + u.pathname.replace(/\/$/, '') };
  }

  var api = {
    FORMATS: FORMATS, LIMITS: LIMITS, tzOffsetMs: tzOffsetMs, wallToUnix: wallToUnix, parseLocal: parseLocal, tag: tag, preview: preview, relative: relative,
    colorInt: colorInt, buildEmbed: buildEmbed, totalLength: totalLength, validate: validate, webhookUrl: webhookUrl, isHttpUrl: isHttpUrl, len: len
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof document === 'undefined') { return; }

  /* ---------- Browser part ---------- */

  function el(name, cls, text) {
    var n = document.createElement(name);
    if (cls) { n.className = cls; }
    if (text != null) { n.textContent = text; }
    return n;
  }

  function copyText(text, done) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
      return;
    }
    var t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    t.remove(); done(ok);
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function localInputValue(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  function initTimestamp(rootEl) {
    var input = rootEl.querySelector('#ts-dt'), zone = rootEl.querySelector('#ts-zone'), unixOut = rootEl.querySelector('#ts-unix');
    var msg = rootEl.querySelector('#ts-msg'), status = rootEl.querySelector('#ts-status'), nowBtn = rootEl.querySelector('#ts-now');
    if (!input || !zone) { return; }
    var browserTz = 'UTC';
    try { browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { browserTz = 'UTC'; }
    var zones = [];
    try { zones = Intl.supportedValuesOf('timeZone').slice(); } catch (e) { zones = []; }
    if (!zones.length) { zones = ['Europe/Berlin', 'Europe/Vienna', 'Europe/Zurich', 'Europe/London', 'Europe/Paris', 'Europe/Moscow', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'America/Sao_Paulo', 'Asia/Tokyo', 'Asia/Kolkata', 'Australia/Sydney']; }
    [browserTz, 'UTC'].forEach(function (z) { if (zones.indexOf(z) < 0) { zones.push(z); } });
    zones.forEach(function (z) { var o = el('option', '', z.replace(/_/g, ' ')); o.value = z; zone.appendChild(o); });
    zone.value = browserTz;
    var rows = {};
    FORMATS.forEach(function (f) {
      var r = rootEl.querySelector('[data-ts-row="' + f.code + '"]');
      if (r) { rows[f.code] = { code: r.querySelector('[data-ts-code]'), prev: r.querySelector('[data-ts-prev]'), btn: r.querySelector('[data-ts-copy]') }; }
    });
    var unix = null;

    function setNow() { var d = new Date(); d.setSeconds(0, 0); input.value = localInputValue(d); update(); }

    function update() {
      var p = parseLocal(input.value);
      msg.textContent = '';
      if (!p) {
        unix = null; unixOut.textContent = '–';
        Object.keys(rows).forEach(function (k) { rows[k].code.textContent = '–'; rows[k].prev.textContent = 'Bitte Datum und Uhrzeit eingeben.'; rows[k].btn.disabled = true; });
        return;
      }
      var r;
      try { r = wallToUnix(p[0], p[1], p[2], p[3], p[4], p[5], zone.value); } catch (e) { msg.textContent = 'Diese Zeitzone kann der Browser nicht verwenden.'; return; }
      unix = r.unix;
      if (r.state === 'gap') { msg.textContent = 'Diese Uhrzeit gibt es in der gewählten Zeitzone nicht, weil die Uhr beim Wechsel zur Sommerzeit vorgestellt wird. Verwendet wird die Zeit vor dem Wechsel.'; }
      if (r.state === 'ambiguous') { msg.textContent = 'Diese Uhrzeit gibt es in der gewählten Zeitzone zweimal, weil die Uhr beim Wechsel zur Winterzeit zurückgestellt wird. Verwendet wird das erste Mal (Sommerzeit).'; }
      unixOut.textContent = String(unix);
      refreshPreview();
      FORMATS.forEach(function (f) { rows[f.code].code.textContent = tag(unix, f.code); rows[f.code].btn.disabled = false; rows[f.code].btn.setAttribute('aria-label', 'Kopieren: ' + tag(unix, f.code)); });
    }

    function refreshPreview() {
      if (unix === null) { return; }
      var now = Date.now();
      FORMATS.forEach(function (f) { rows[f.code].prev.textContent = preview(unix, f.code, now); });
    }

    function say(t) { status.textContent = t; clearTimeout(say.t); say.t = setTimeout(function () { status.textContent = ''; }, 2500); }
    FORMATS.forEach(function (f) {
      rows[f.code].btn.addEventListener('click', function () {
        if (unix === null) { return; }
        copyText(tag(unix, f.code), function (ok) { say(ok ? tag(unix, f.code) + ' kopiert' : 'Kopieren nicht möglich, bitte den Code markieren.'); });
      });
    });
    var unixBtn = rootEl.querySelector('#ts-unix-copy');
    if (unixBtn) { unixBtn.addEventListener('click', function () { if (unix !== null) { copyText(String(unix), function (ok) { say(ok ? 'Unix-Zeit ' + unix + ' kopiert' : 'Kopieren nicht möglich.'); }); } }); }
    input.addEventListener('input', update); input.addEventListener('change', update); zone.addEventListener('change', update);
    if (nowBtn) { nowBtn.addEventListener('click', setNow); }
    setInterval(refreshPreview, 15000);
    setNow();
  }

  /* inline Markdown subset of Discord (bold, italic, underline, strike, code, link), built with DOM nodes, never innerHTML */
  var MD = /(\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|_([^_\n]+)_|~~([^~\n]+)~~|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;
  function mdInto(parent, text) {
    String(text).split('\n').forEach(function (line, i) {
      if (i > 0) { parent.appendChild(document.createElement('br')); }
      var last = 0, m;
      MD.lastIndex = 0;
      while ((m = MD.exec(line)) !== null) {
        if (m.index > last) { parent.appendChild(document.createTextNode(line.slice(last, m.index))); }
        var n;
        if (m[2] !== undefined) { n = el('strong', '', m[2]); }
        else if (m[3] !== undefined) { n = el('u', '', m[3]); }
        else if (m[4] !== undefined) { n = el('em', '', m[4]); }
        else if (m[5] !== undefined) { n = el('em', '', m[5]); }
        else if (m[6] !== undefined) { n = el('s', '', m[6]); }
        else if (m[7] !== undefined) { n = el('code', 'dce-code', m[7]); }
        else { n = el('a', 'dce-link', m[8]); n.href = m[9]; n.target = '_blank'; n.rel = 'noopener noreferrer nofollow'; }
        parent.appendChild(n);
        last = m.index + m[0].length;
      }
      if (last < line.length) { parent.appendChild(document.createTextNode(line.slice(last))); }
    });
  }

  function img(url, cls, alt) {
    var i = el('img', cls); i.alt = alt || ''; i.referrerPolicy = 'no-referrer'; i.loading = 'lazy'; i.decoding = 'async';
    i.addEventListener('error', function () { i.style.display = 'none'; });
    i.src = url; return i;
  }

  function initEmbed(rootEl) {
    var $ = function (id) { return rootEl.querySelector('#' + id); };
    var fieldsBox = $('e-fields'), addBtn = $('e-add-field'), prev = $('e-prev'), json = $('e-json'), errBox = $('e-errors'), counter = $('e-total');
    var fieldNo = 0;
    if (!fieldsBox || !prev || !json) { return; }

    function addField(name, value, inline) {
      if (fieldsBox.children.length >= LIMITS.fields) { return; }
      fieldNo++;
      var id = 'e-f' + fieldNo, wrap = el('div', 'dc-field');
      wrap.setAttribute('role', 'group');
      var head = el('div', 'dc-field-h');
      var lab = el('span', 'vht-l', 'Feld');
      var rm = el('button', 'vhp-btn vhp-btn--ghost vht-btn', 'Entfernen'); rm.type = 'button';
      head.appendChild(lab); head.appendChild(rm);
      var n = document.createElement('input'); n.type = 'text'; n.id = id + 'n'; n.maxLength = 300; n.value = name || ''; n.setAttribute('autocomplete', 'off');
      var nl = el('label', 'dc-lab', 'Name'); nl.htmlFor = n.id;
      var v = document.createElement('textarea'); v.id = id + 'v'; v.rows = 2; v.value = value || ''; v.maxLength = 1300;
      var vl = el('label', 'dc-lab', 'Wert'); vl.htmlFor = v.id;
      var cl = el('label', 'vht-check'); var c = document.createElement('input'); c.type = 'checkbox'; c.id = id + 'i'; c.checked = !!inline;
      cl.appendChild(c); cl.appendChild(el('span', '', 'Nebeneinander anzeigen (inline)'));
      [head, nl, n, vl, v, cl].forEach(function (x) { wrap.appendChild(x); });
      fieldsBox.appendChild(wrap);
      rm.addEventListener('click', function () { wrap.remove(); renumber(); update(); addBtn.focus(); });
      renumber();
    }
    function renumber() {
      [].forEach.call(fieldsBox.children, function (w, i) {
        w.querySelector('.vht-l').textContent = 'Feld ' + (i + 1);
        w.setAttribute('aria-label', 'Feld ' + (i + 1));
        w.querySelector('button').setAttribute('aria-label', 'Feld ' + (i + 1) + ' entfernen');
      });
      addBtn.disabled = fieldsBox.children.length >= LIMITS.fields;
    }

    function val(id) { var n = $(id); return n ? n.value : ''; }
    function state() {
      var ts = val('e-ts'), iso = '';
      if (ts) { var d = new Date(ts); iso = isNaN(d) ? 'ungültig' : d.toISOString(); }
      var fields = [].map.call(fieldsBox.children, function (w) { return { name: w.querySelector('input[type=text]').value, value: w.querySelector('textarea').value, inline: w.querySelector('input[type=checkbox]').checked }; });
      return {
        content: val('e-content'), username: val('e-username'), title: val('e-title'), description: val('e-desc'), url: val('e-url'),
        colorOn: $('e-color-on').checked, color: val('e-color'), authorName: val('e-an'), authorUrl: val('e-au'), authorIcon: val('e-ai'),
        footerText: val('e-ft'), footerIcon: val('e-fi'), image: val('e-img'), thumbnail: val('e-thumb'), timestamp: iso, fields: fields
      };
    }

    function render(st, b) {
      var e = b.embed, p = b.payload;
      prev.textContent = '';
      var msgBox = el('div', 'dce-msg');
      var head = el('div', 'dce-msg-h');
      head.appendChild(el('span', 'dce-bot', trimmed(st.username) || 'Webhook'));
      head.appendChild(el('span', 'dce-tag', 'APP'));
      msgBox.appendChild(head);
      if (p.content) { var c = el('div', 'dce-content'); mdInto(c, p.content); msgBox.appendChild(c); }
      if (p.embeds.length) {
        var card = el('div', 'dce-card');
        card.style.borderLeftColor = e.color !== undefined ? '#' + ('000000' + e.color.toString(16)).slice(-6) : '#4e5058';
        var body = el('div', 'dce-card-b'), main = el('div', 'dce-card-m');
        if (e.author) {
          var au = el('div', 'dce-author');
          if (e.author.icon_url && isHttpUrl(e.author.icon_url)) { au.appendChild(img(e.author.icon_url, 'dce-icon')); }
          if (e.author.url && isHttpUrl(e.author.url)) { var al = el('a', 'dce-link', e.author.name); al.href = e.author.url; al.target = '_blank'; al.rel = 'noopener noreferrer nofollow'; au.appendChild(al); } else { au.appendChild(el('span', '', e.author.name)); }
          main.appendChild(au);
        }
        if (e.title) {
          var t = el('div', 'dce-title');
          if (e.url && isHttpUrl(e.url)) { var tl = el('a', 'dce-link', e.title); tl.href = e.url; tl.target = '_blank'; tl.rel = 'noopener noreferrer nofollow'; t.appendChild(tl); } else { t.textContent = e.title; }
          main.appendChild(t);
        }
        if (e.description) { var d = el('div', 'dce-desc'); mdInto(d, e.description); main.appendChild(d); }
        if (e.fields) {
          var grid = el('div', 'dce-fields');
          e.fields.forEach(function (f) {
            var cell = el('div', 'dce-f' + (f.inline ? ' dce-inline' : ''));
            cell.appendChild(el('div', 'dce-fn', f.name));
            var fv = el('div', 'dce-fv'); mdInto(fv, f.value); cell.appendChild(fv);
            grid.appendChild(cell);
          });
          main.appendChild(grid);
        }
        if (e.image && isHttpUrl(e.image.url)) { main.appendChild(img(e.image.url, 'dce-image')); }
        if (e.footer || e.timestamp) {
          var fo = el('div', 'dce-footer');
          if (e.footer && e.footer.icon_url && isHttpUrl(e.footer.icon_url)) { fo.appendChild(img(e.footer.icon_url, 'dce-ficon')); }
          var txt = [];
          if (e.footer) { txt.push(e.footer.text); }
          if (e.timestamp) { txt.push(new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(e.timestamp))); }
          fo.appendChild(el('span', '', txt.join(' • ')));
          main.appendChild(fo);
        }
        body.appendChild(main);
        if (e.thumbnail && isHttpUrl(e.thumbnail.url)) { body.appendChild(img(e.thumbnail.url, 'dce-thumb')); }
        card.appendChild(body);
        msgBox.appendChild(card);
      } else if (!p.content) {
        msgBox.appendChild(el('div', 'dce-empty', 'Die Vorschau erscheint, sobald du etwas einträgst.'));
      }
      prev.appendChild(msgBox);
    }

    function update() {
      var st = state(), v = validate(st), b = { embed: v.embed, payload: v.payload };
      render(st, b);
      json.value = JSON.stringify(v.payload, null, 2);
      counter.textContent = v.total + ' von ' + LIMITS.total + ' Zeichen gesamt · ' + (v.embed.fields ? v.embed.fields.length : 0) + ' von ' + LIMITS.fields + ' Feldern';
      counter.classList.toggle('dce-bad', v.total > LIMITS.total);
      errBox.textContent = '';
      v.errors.forEach(function (m) { errBox.appendChild(el('li', '', m)); });
      errBox.hidden = v.errors.length === 0;
      rootEl._valid = v.errors.length === 0;
      rootEl._payload = v.payload;
      ['e-title:title', 'e-desc:description', 'e-ft:footer', 'e-an:author', 'e-content:content', 'e-username:username'].forEach(function (pair) {
        var a = pair.split(':'), out = rootEl.querySelector('[data-count="' + a[0] + '"]');
        if (out) { out.textContent = len(val(a[0])) + ' / ' + LIMITS[a[1]]; out.classList.toggle('dce-bad', len(val(a[0])) > LIMITS[a[1]]); }
      });
    }

    rootEl.addEventListener('input', update);
    rootEl.addEventListener('change', update);
    addBtn.addEventListener('click', function () {
      addField('', '', false); update();
      var last = fieldsBox.lastElementChild; if (last) { last.querySelector('input[type=text]').focus(); }
    });
    var tsNow = $('e-ts-now'), tsClear = $('e-ts-clear');
    if (tsNow) { tsNow.addEventListener('click', function () { var d = new Date(); d.setSeconds(0, 0); $('e-ts').value = localInputValue(d); update(); }); }
    if (tsClear) { tsClear.addEventListener('click', function () { $('e-ts').value = ''; update(); }); }

    var status = $('e-status');
    function say(t, bad) { status.textContent = t; status.classList.toggle('dce-bad', !!bad); }
    var copyBtn = $('e-copy');
    copyBtn.addEventListener('click', function () { copyText(json.value, function (ok) { say(ok ? 'JSON kopiert.' : 'Kopieren nicht möglich, bitte den Text markieren.', !ok); }); });

    var send = $('e-send'), hook = $('e-hook');
    send.addEventListener('click', function () {
      update();
      var w = webhookUrl(hook.value);
      if (!w.ok) { say(w.reason, true); hook.focus(); return; }
      if (!rootEl._valid) { say('Bitte erst die Hinweise oben beheben.', true); return; }
      send.disabled = true; say('Wird gesendet …');
      var done = function (t, bad) { send.disabled = false; say(t, bad); };
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctl ? setTimeout(function () { ctl.abort(); }, 15000) : null;
      fetch(w.url, { method: 'POST', mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rootEl._payload), signal: ctl ? ctl.signal : undefined })
        .then(function (r) {
          clearTimeout(timer);
          if (r.ok) { done('Gesendet. Die Nachricht ist im Kanal des Webhooks angekommen.'); return; }
          return r.json().catch(function () { return {}; }).then(function (j) {
            if (r.status === 429) { done('Discord bremst gerade (zu viele Anfragen). Bitte in ' + Math.ceil(j.retry_after || 5) + ' Sekunden erneut versuchen.', true); }
            else if (r.status === 404 || r.status === 401) { done('Discord kennt diesen Webhook nicht (mehr). Prüfe die URL oder lege einen neuen Webhook an.', true); }
            else if (r.status === 400) { done('Discord lehnt die Nachricht ab' + (j.message ? ': ' + j.message : '') + '.', true); }
            else { done('Discord antwortet mit Fehler ' + r.status + '.', true); }
          });
        })
        .catch(function () { clearTimeout(timer); done('Keine Verbindung zu Discord möglich (offline, Zeitüberschreitung oder vom Browser blockiert).', true); });
    });

    addField('Feld 1', 'Wert', true);
    update();
  }

  function init() {
    var ts = document.querySelector('[data-vh-dc-timestamp]');
    if (ts) { initTimestamp(ts); }
    var em = document.querySelector('[data-vh-dc-embed]');
    if (em) { initEmbed(em); }
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
})(typeof window !== 'undefined' ? window : globalThis);
