// Pruebas del motor: node tests/run.js
const fs = require('fs'), vm = require('vm'), zlib = require('zlib'), path = require('path');
const ctx = { console, module: undefined };
vm.createContext(ctx);
for (const f of ['data.js', 'monitor_data.js', 'content.js', 'engine.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'), ctx, { filename: f });
const E = (s) => vm.runInContext(s, ctx);
const META = E('ECG_META'), CATS = E('CATS'), GROUPS = E('GROUPS');
const { decodeRecord, twelveFrom, noisyLeads, applyFilters, options, grade, buildDeck, rng, notch, lowpass, LEADS } = E('({decodeRecord, twelveFrom, noisyLeads, applyFilters, options, grade, buildDeck, rng, notch, lowpass, LEADS})');
const BYTES = new Uint8Array(zlib.gunzipSync(Buffer.from(E('ECG_BLOB'), 'base64')));
let pass = 0, fail = 0;
const t = (name, ok, extra = '') => { if (ok) pass++; else { fail++; console.log('FALLA:', name, extra); } };
const rms = (a, i0 = 0, i1 = a.length) => { let s = 0; for (let i = i0; i < i1; i++) s += a[i] * a[i]; return Math.sqrt(s / (i1 - i0)); };
const N = E('ECG_N');
const rec = (i) => decodeRecord(BYTES, META[i].o, N);

// 1. Banco: decodifica entero, sin valores imposibles ni derivaciones planas
const all = META.map((m, i) => rec(i));
t('158 registros o más', META.length >= 150, META.length);
let bad = 0, flat = 0;
all.forEach((r, i) => { for (const a of r) { for (const v of a) if (!isFinite(v) || Math.abs(v) > 8) bad++; if (rms(a) < 0.02) flat++; } });
t('valores finitos y < 8 mV', bad === 0, bad);
t('ninguna derivación plana', flat === 0, flat);
// 2. Codificación idéntica a la referencia de Python (I, II y derivadas)
const ref = JSON.parse(fs.readFileSync(path.join(__dirname, 'ref.json')));
for (const [id, leads] of Object.entries(ref)) {
  const i = META.findIndex((m) => m.id === +id), r = all[i], L = twelveFrom(r[0], r[1], r.slice(2));
  let maxe = 0;
  for (const [ln, vals] of Object.entries(leads)) { const a = L[LEADS.indexOf(ln)]; vals.forEach((v, k) => { maxe = Math.max(maxe, Math.abs(a[k * 50] - v)); }); }
  t('registro ' + id + ' = referencia (error < 10 µV)', maxe < 0.01, maxe);
}
// 3. Contenido completo y coherente
const cats = new Set(META.map((m) => m.c));
for (const c of Object.keys(CATS)) {
  const C = CATS[c];
  t('contenido ' + c, C.name && C.claves.length >= 3 && C.trampa && C.sva && GROUPS[C.g], c);
  t('confusiones válidas ' + c, C.conf.every((x) => CATS[x] && x !== c), C.conf);
  t('al menos 5 ECG de ' + c, META.filter((m) => m.c === c).length >= 5, c);
}
t('todas las categorías del banco tienen contenido', [...cats].every((c) => CATS[c]));
t('hallazgos secundarios válidos', META.every((m) => m.sec.every((c) => CATS[c] && c !== m.c)));
// 4. Opciones: 5, sin repetir, con la correcta y sin hallazgos reales secundarios
let okOpts = true;
const r = rng(42);
META.forEach((m) => { for (let k = 0; k < 20; k++) { const o = options(m, null, r, 5); if (o.length !== 5 || new Set(o).size !== 5 || !o.includes(m.c) || o.some((x) => m.sec.includes(x))) okOpts = false; } });
t('opciones correctas en todos los ECG', okOpts);
const m0 = META.find((m) => m.sec.length);
t('nota: correcta, parcial, incorrecta', grade(m0, m0.c) === 'ok' && grade(m0, m0.sec[0]) === 'partial' && grade(m0, Object.keys(CATS).find((c) => c !== m0.c && !m0.sec.includes(c))) === 'bad');
// 5. Artefacto: reproducible y creciente por escena
const i0 = META.findIndex((m) => m.c === 'normal');
const a1 = noisyLeads(all[i0], 'ambulancia', 7).leads, a2 = noisyLeads(all[i0], 'ambulancia', 7).leads;
t('misma semilla, mismo artefacto', a1.every((L, k) => L.every((v, j) => v === a2[k][j])));
const clean = twelveFrom(all[i0][0], all[i0][1], all[i0].slice(2));
const lvl = {};
for (const L of ['limpio', 'leve', 'ambulancia', 'hostil']) {
  let s = 0; for (let seed = 1; seed <= 30; seed++) { const n = noisyLeads(all[i0], L, seed).leads; for (let k = 0; k < 12; k++) { const d = n[k].map((v, j) => v - clean[k][j]); s += rms(d); } }
  lvl[L] = s / 360;
}
t('artefacto limpio = 0', lvl.limpio === 0, lvl.limpio);
t('artefacto leve < ambulancia < hostil', lvl.leve < lvl.ambulancia && lvl.ambulancia < lvl.hostil, JSON.stringify(lvl));
t('artefacto hostil con amplitud realista (0,05–0,6 mV RMS)', lvl.hostil > 0.05 && lvl.hostil < 0.6, lvl.hostil);
// 6. Física de electrodos: temblor del brazo izquierdo se ve en I, III y aVL y respeta II
const zero = Array.from({ length: 8 }, () => new Float32Array(N));
const P = { level: 'test', resp: 0, wander: 0, emg: 0, emgDuty: 0, tremor: 0.1, tremorLimbs: ['LA'], mains: 0, pops: 0, vib: 0, leadOff: null };
const z = noisyLeads(zero, 'x', 3, P).leads, Lx = (n) => rms(z[LEADS.indexOf(n)]);
t('temblor en LA: visible en I, III, aVL', Lx('I') > 0.03 && Lx('III') > 0.03 && Lx('aVL') > 0.03, [Lx('I'), Lx('III'), Lx('aVL')]);
t('temblor en LA: II limpia', Lx('II') < 1e-6, Lx('II'));
const P2 = { ...P, tremor: 0, leadOff: 'V3' };
const z2 = noisyLeads(all[i0], 'x', 3, P2).leads;
t('V3 despegado: casi plano', rms(z2[LEADS.indexOf('V3')]) < 0.01);
// 7. Filtros: el notch elimina 50 Hz, el paso bajo de 40 Hz atenúa 100 Hz, todo estable
const fs250 = 250, sine = (f) => Float32Array.from({ length: 2500 }, (_, i) => Math.sin(2 * Math.PI * f * i / fs250));
t('notch 50 Hz atenúa > 20 dB', rms(notch(sine(50), 50, fs250, 8), 500) < 0.1 * rms(sine(50)));
t('notch respeta 10 Hz', rms(notch(sine(10), 50, fs250, 8), 500) > 0.9 * rms(sine(10)));
t('paso bajo 40 Hz atenúa 100 Hz', rms(lowpass(sine(100), 40, fs250), 500) < 0.2 * rms(sine(100)));
let finite = true;
for (const mode of ['diag', 'mon', 'emg']) for (const nt of [false, true]) applyFilters(a1, { mode, notch: nt }, fs250).forEach((L) => L.forEach((v) => { if (!isFinite(v)) finite = false; }));
t('filtros estables', finite);
// 8. Mazo: respeta la selección y evita dos seguidos de la misma categoría
const sel = new Set(Object.keys(CATS).filter((c) => CATS[c].g === 'isq'));
const deck = buildDeck(META, sel, {}, rng(9), 20);
t('mazo de 20', deck.length === 20);
t('mazo solo con la selección', deck.every((i) => sel.has(META[i].c)));
t('sin dos seguidos de la misma categoría', deck.every((i, k) => k === 0 || META[i].c !== META[deck[k - 1]].c));

// 9. Monitor: banco, contenido, conducta, artefacto de RCP y nota
const MM = E('MON_META'), MC = E('MON_CATS'), CK = E('CONDUCTA_OK'), CONDUCTAS = E('CONDUCTAS');
const { monitorStrip, gradeMon } = E('({monitorStrip, gradeMon})');
const MB = new Uint8Array(zlib.gunzipSync(Buffer.from(E('MON_BLOB'), 'base64')));
const mon = MM.map((m) => decodeRecord(MB, m.o, N, 1)[0]);
t('tiras de monitor decodificadas', mon.length === MM.length && mon.every((a) => a.length === N && a.every((v) => isFinite(v) && Math.abs(v) < 8)));
for (const c of Object.keys(MC)) {
  const n = MM.filter((m) => m.c === c).length;
  t('monitor: al menos 4 tiras de ' + c, n >= 4, n);
  t('monitor: contenido de ' + c, MC[c].name && MC[c].claves.length >= 3 && MC[c].trampa && MC[c].sva);
}
t('monitor: cada contexto tiene conducta válida', MM.every((m) => m.ctx.length && m.ctx.every((x) => CONDUCTAS[CK[m.c][x]])));
t('monitor: FV y flutter ventricular son desfibrilables en parada', CK.fv.parada === 'descarga' && CK.flv.parada === 'descarga' && CK.tv.parada === 'descarga');
t('monitor: asistolia y AESP sin descarga, con adrenalina', CK.asis.parada === 'rcp_adr' && CK.sinusal.parada === 'rcp_adr');
t('monitor: TV con pulso inestable → cardioversión sincronizada', CK.tv.inestable === 'cardioversion');
t('monitor: asistolia casi plana (< 0,5 mV pico a pico)', MM.filter((m) => m.c === 'asis').every((m) => m.p2p < 0.5));
const iF = MM.findIndex((m) => m.c === 'fv');
const s1 = monitorStrip(mon[iF], 'ambulancia', 'parada', 11), s2 = monitorStrip(mon[iF], 'ambulancia', 'parada', 11);
t('monitor: artefacto reproducible', s1.x.every((v, j) => v === s2.x[j]));
t('monitor: limpio no modifica la señal', monitorStrip(mon[iF], 'limpio', 'parada', 3).x.every((v, j) => v === mon[iF][j]));
let cprOk = true;
for (let seed = 1; seed <= 20; seed++) {
  const z = monitorStrip(new Float32Array(N), 'leve', 'parada', seed), stop = Math.floor(z.P.cpr * 250);
  if (!(z.P.cpr >= 2 && z.P.cpr <= 4) || rms(z.x, 0, stop) < 0.2 || rms(z.x, stop + 250, N) > 0.15) cprOk = false;
}
t('monitor: compresiones solo hasta la pausa de análisis', cprOk);
t('monitor: sin compresiones si hay pulso', monitorStrip(new Float32Array(N), 'hostil', 'pulso', 4).P.cpr === 0);
const cu = MM.find((m) => m.db === 'cudb');
t('monitor: en cudb vale FV o flutter ventricular', gradeMon(cu, 'flv', 'descarga', 'parada').g === 'ok' && gradeMon(cu, 'fv', 'descarga', 'parada').g === 'ok');
const tvm = MM.find((m) => m.c === 'tv');
t('monitor: nota parcial si falla la conducta', gradeMon(tvm, 'tv', 'descarga', 'inestable').g === 'partial' && gradeMon(tvm, 'asis', 'observar', 'inestable').g === 'bad');

// 10. Fase 2: bloqueos y taquicardias de Chapman/Ningbo y SPH
const F2 = META.filter((m) => m.src);
t('fase 2: al menos 60 ECG nuevos', F2.length >= 60, F2.length);
const LAB = { mobitz1: /Mobitz I\b/, bav2alto: /Mobitz II|avanzado|segundo grado|2:1/, bav3: /BAV completo/, trnav: /TRNAV/, trav: /TRAV/, tv: /taquicardia ventricular/, union: /unión/, paro: /paro sinusal|sinoauricular/ };
t('fase 2: la etiqueta de la fuente respalda la categoría', F2.every((m) => !LAB[m.c] || m.rep.some((r) => LAB[m.c].test(r))), F2.filter((m) => LAB[m.c] && !m.rep.some((r) => LAB[m.c].test(r))).map((m) => m.id));
t('fase 2: ningún bloqueo AV etiquetado también como FA o flutter', F2.filter((m) => ['mobitz1', 'bav2alto', 'bav3', 'union'].includes(m.c)).every((m) => !m.rep.some((r) => /fibrilación|flutter/.test(r))));
const HR = { tv: (h) => h >= 110, trnav: (h) => h >= 110, trav: (h) => h >= 110, bav3: (h) => h < 60, union: (h) => h >= 35 && h <= 150 };
t('fase 2: frecuencia coherente con el diagnóstico', F2.every((m) => !HR[m.c] || HR[m.c](m.hr)), F2.filter((m) => HR[m.c] && !HR[m.c](m.hr)).map((m) => m.id + ':' + m.hr));
t('fase 2: TRNAV y TRAV aceptan «TSV» como hallazgo parcial', F2.filter((m) => m.c === 'trnav' || m.c === 'trav').every((m) => m.sec.includes('tsv')));
t('fase 2: RIVA en monitor ampliado (≥ 8 tiras)', MM.filter((m) => m.c === 'riva').length >= 8);

// 11. Fase 3: oclusiones reales de STAFF III
vm.runInContext(fs.readFileSync(path.join(__dirname, '../occ_data.js'), 'utf8'), ctx, { filename: 'occ_data.js' });
const OM = E('OCC_META'), OC = E('OCC_CATS');
const OB = new Uint8Array(zlib.gunzipSync(Buffer.from(E('OCC_BLOB'), 'base64')));
let occOk = true;
OM.forEach((p) => p.wins.forEach((w) => { const r = decodeRecord(OB, w.o, N); if (r.some((a) => a.some((v) => !isFinite(v) || Math.abs(v) > 8))) occOk = false; }));
t('oclusión: ventanas decodificadas y plausibles', occOk);
t('oclusión: al menos 70 pacientes', OM.length >= 70, OM.length);
for (const a of ['da', 'cd', 'cx']) t('oclusión: al menos 10 pacientes con ' + a, OM.filter((p) => p.art === a).length >= 10);
t('oclusión: primero basal y después tiempos crecientes', OM.every((p) => p.wins[0].t < 0 && p.wins.slice(1).every((w, i, arr) => w.t > 0 && (i === 0 || w.t > arr[i - 1].t))));
t('oclusión: contenido completo', Object.values(OC).every((c) => c.name && c.opt && c.claves.length >= 3 && c.trampa && c.sva));
const meanD = (a, li) => { const ps = OM.filter((p) => p.art === a); return ps.reduce((s, p) => s + p.wins[p.wins.length - 1].st[li] - p.wins[0].st[li], 0) / ps.length; };
const Li = (l) => LEADS.indexOf(l);
t('oclusión DA: sube el ST en V2–V3', meanD('da', Li('V2')) > 0.1 && meanD('da', Li('V3')) > 0.1);
t('oclusión CD: sube en III y baja en aVL', meanD('cd', Li('III')) > 0.05 && meanD('cd', Li('aVL')) < -0.05);
t('oclusión Cx: baja en V1–V3 (posterior)', meanD('cx', Li('V2')) < -0.05);

// 12. Fase 4: Brugada, QT por fármacos, FA preexcitada e inversión de electrodos
const applyXf = E('applyXf');
const inv = META.map((m, i) => [m, i]).filter(([m]) => m.xf === 'brazos');
t('fase 4: al menos 5 inversiones de brazos', inv.length >= 5);
let xfOk = true;
for (const [m, i] of inv) {
  const src = META.findIndex((x) => x.c === 'normal' && x.o === m.o);
  const a = twelveFrom(...(() => { const r = rec(src); return [r[0], r[1], r.slice(2)]; })());
  const rb = applyXf(rec(i), 'brazos'), b = twelveFrom(rb[0], rb[1], rb.slice(2));
  const eq = (x, y, s = 1) => x.every((v, j) => Math.abs(v - s * y[j]) < 1e-5);
  // RA↔LA: I → −I, II ↔ III, aVR ↔ aVL, aVF y precordiales iguales
  if (src < 0 || !eq(b[0], a[0], -1) || !eq(b[1], a[2]) || !eq(b[2], a[1]) || !eq(b[3], a[4]) || !eq(b[4], a[3]) || !eq(b[5], a[5]) || !eq(b[6], a[6]) || !eq(b[11], a[11])) xfOk = false;
}
t('fase 4: la inversión de brazos es la transformación exacta (I→−I, II↔III, aVR↔aVL)', xfOk);
const BR = META.filter((m) => m.c === 'brugada');
t('fase 4: al menos 8 Brugada tipo 1 confirmados', BR.length >= 8 && BR.every((m) => m.src === 'huca' && m.rep.some((r) => /Brugada tipo 1/.test(r))));
const QD = META.filter((m) => m.src === 'rdvq');
t('fase 4: QT por fármacos con QTc ≥ 500 ms', QD.length >= 5 && QD.every((m) => m.c === 'qt_largo' && m.qtc >= 500));
const FP = META.filter((m) => m.c === 'fa_preex');
t('fase 4: FA preexcitada acepta FA y WPW como parciales', FP.length >= 5 && FP.every((m) => m.sec.includes('fa') && m.sec.includes('wpw')));

// 13. Fase 5: modo imagen (Wikimedia Commons)
vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/img_data.js'), 'utf8'), ctx, { filename: 'img_data.js' });
const IM = E('IMG_META'), IC = E('IMG_CATS'), imgOptions = E('imgOptions'), gradeImg = E('gradeImg');
const IQ = IM.filter((m) => m.q !== false);
t('fase 5: al menos 15 imágenes de práctica', IQ.length >= 15, IQ.length);
t('fase 5: ids únicos', new Set(IM.map((m) => m.id)).size === IM.length);
t('fase 5: cada imagen tiene categoría, archivo, nota y atribución completa', IM.every((m) => IC[m.c] && m.file && m.nota && m.autor && m.title && /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(m.page) && /^https?:\/\//.test(m.licurl)), IM.filter((m) => !IC[m.c] || !m.autor || !m.licurl).map((m) => m.id).join());
t('fase 5: solo licencias libres que permiten redistribuir (sin NC ni ND)', IM.every((m) => /^(CC BY(-SA)? \d\.\d|CC0|Dominio público)$/.test(m.lic)), IM.map((m) => m.lic).join());
const imgDir = path.join(__dirname, '../img');
t('fase 5: el archivo de cada imagen existe, ≤ 1600 px de ancho y < 600 kB', IM.every((m) => fs.existsSync(path.join(imgDir, m.file)) && m.w <= 1600 && fs.statSync(path.join(imgDir, m.file)).size < 600e3));
t('fase 5: no hay imágenes sueltas sin metadatos', fs.readdirSync(imgDir).every((f) => IM.some((m) => m.file === f)));
t('fase 5: los pares apuntan a imágenes de apoyo (fuera de la práctica) con etiqueta', IM.filter((m) => m.par).every((m) => { const p = IM.find((x) => x.id === m.par); return p && p.q === false && p.parLabel && p.c === m.c; }));
t('fase 5: los hallazgos secundarios existen', IM.every((m) => (m.sec || []).concat(m.acc || []).every((c) => IC[c] || CATS[c])));
t('fase 5: contenido docente completo y distractores válidos', Object.values(IC).every((c) => c.name && c.claves.length >= 3 && c.trampa && c.sva && c.conf.length >= 4 && c.conf.every((x) => IC[x] || CATS[x])));
t('fase 5: ninguna clave de imagen pisa una categoría de señal', Object.keys(IC).every((c) => !CATS[c]));
let ioOk = true;
const ir = rng(7);
for (const m of IQ) for (let k = 0; k < 20; k++) {
  const o = imgOptions(m, IC, ir);
  if (o.length !== 5 || !o.includes(m.c) || new Set(o).size !== 5 || o.some((c) => c !== m.c && ((m.sec || []).includes(c) || (m.acc || []).includes(c)))) ioOk = false;
}
t('fase 5: 5 opciones, con la correcta, sin repetir ni ofrecer hallazgos presentes', ioOk);
const tp = IM.find((m) => (m.sec || []).length);
t('fase 5: corrección (correcta = ok, hallazgo secundario = parcial, otra = mal)', gradeImg(tp, tp.c) === 'ok' && gradeImg(tp, tp.sec[0]) === 'partial' && gradeImg(tp, IC[tp.c].conf.find((c) => !(tp.sec || []).includes(c))) === 'bad');
const hp = IM.find((m) => (m.parcial || []).length);
t('fase 5: lectura parcial defendible (se ofrece y puntúa como parcial)', !hp || (gradeImg(hp, hp.parcial[0]) === 'partial' && imgOptions(hp, IC, rng(3)).includes(hp.parcial[0])));
t('licencias limpias (0.9.5): ninguna imagen de la ECG Library de Dean Jenkins, de StatPearls, de askdrwiki ni de LITFL, y fuera las 5 retiradas', IM.every((m) => !/Dean Jenkins|StatPearls|askdrwiki|litfl|lifeinthefastlane/i.test([m.autor, m.origen || '', m.page].join(' '))) && !IM.some((m) => ['hiperk_1', 'hipotermia_1', 'dewinter_1', 'sgarbossa_1', 'iam_post_1'].includes(m.id)));
t('fase 5: dosis con unidades seguras (mcg, unidades; nunca µg ni UI)', Object.values(IC).every((c) => !/µg|\bUI\b/.test(c.sva + c.trampa)));

// 14. Fase 6: periparada en el modo monitor
const M6 = MM, KO = E('CONDUCTA_OK'), KD = E('CONDUCTAS'), conductaOk = E('conductaOk'), gradeMon6 = E('gradeMon');
const P6 = ['tsv', 'fa', 'flutter', 'bradi', 'bav2', 'bav3'];
t('fase 6: al menos 5 tiras de cada ritmo periparada', P6.every((c) => M6.filter((m) => m.c === c).length >= 5), P6.map((c) => c + ' ' + M6.filter((m) => m.c === c).length).join());
t('fase 6: contenido completo de los ritmos nuevos', P6.every((c) => MC[c] && MC[c].name && MC[c].claves.length >= 3 && MC[c].trampa && MC[c].sva));
t('fase 6: cada situación de cada tira tiene una conducta definida y existente', M6.every((m) => m.ctx.every((x) => KD[conductaOk(m, x)])));
t('fase 6: inestable con taquicardia supraventricular = cardioversión sincronizada', ['tsv', 'fa', 'flutter'].every((c) => KO[c].inestable === 'cardioversion'));
t('fase 6: estable: TSV = vagales/adenosina; FA y flutter = control de FC', KO.tsv.pulso === 'adenosina' && KO.fa.pulso === 'control_fc' && KO.flutter.pulso === 'control_fc');
const BV = M6.filter((m) => m.c === 'bav2' || m.c === 'bav3');
t('fase 6: todos los BAV tienen anchura del QRS', BV.length >= 10 && BV.every((m) => m.qrs === 'ancho' || m.qrs === 'estrecho'));
t('fase 6: BAV con QRS ancho e inestable = marcapasos o perfusión, nunca atropina (ERC 2025)', BV.filter((m) => m.qrs === 'ancho').every((m) => conductaOk(m, 'inestable') === 'marcapasos' && !gradeMon6(m, m.c, 'atropina', 'inestable').kOk));
t('fase 6: BAV con QRS estrecho e inestable = atropina', BV.filter((m) => m.qrs === 'estrecho').every((m) => conductaOk(m, 'inestable') === 'atropina'));
t('fase 6: hay BAV de QRS ancho y de QRS estrecho', BV.some((m) => m.qrs === 'ancho') && BV.some((m) => m.qrs === 'estrecho'));
t('fase 6: BAV sin pulso = AESP (RCP y adrenalina)', BV.every((m) => !m.ctx.includes('parada') || conductaOk(m, 'parada') === 'rcp_adr'));
t('fase 6: las tiras periparada no se ofrecen en parada salvo los BAV', M6.filter((m) => ['tsv', 'fa', 'flutter', 'bradi'].includes(m.c)).every((m) => !m.ctx.includes('parada')));
t('fase 6: tiras de 10 s sin valores imposibles', (() => { const B6 = new Uint8Array(zlib.gunzipSync(Buffer.from(E('MON_BLOB'), 'base64'))); return M6.filter((m) => P6.includes(m.c)).every((m) => { const x = decodeRecord(B6, m.o, N, 1)[0]; return x.length === 2500 && x.every((v) => isFinite(v) && Math.abs(v) < 6); }); })());
t('fase 6: dosis periparada en mcg (nunca µg ni UI)', P6.every((c) => !/µg|\bUI\b/.test(MC[c].sva + MC[c].trampa)));

// 15. Fase 7: otras inversiones de los miembros (transformación exacta)
const lim = (xf) => META.map((m, i) => [m, i]).filter(([m]) => m.xf === xf);
const twelve = (r) => twelveFrom(r[0], r[1], r.slice(2));
const eqL = (x, y, s = 1) => x.every((v, j) => Math.abs(v - s * y[j]) < 1e-5);
let okMI = lim('mi_pi').length >= 5, okMD = lim('md_pi').length >= 5;
for (const [m, i] of lim('mi_pi')) {
  const a = twelve(rec(META.findIndex((x) => x.c === 'normal' && !x.xf && x.o === m.o))), b = twelve(applyXf(rec(i), 'mi_pi'));
  // LA↔LL: I↔II, III → −III, aVR igual, aVL↔aVF, precordiales iguales
  if (!(eqL(b[0], a[1]) && eqL(b[1], a[0]) && eqL(b[2], a[2], -1) && eqL(b[3], a[3]) && eqL(b[4], a[5]) && eqL(b[5], a[4]) && eqL(b[6], a[6]) && eqL(b[11], a[11]))) okMI = false;
}
for (const [m, i] of lim('md_pi')) {
  const a = twelve(rec(META.findIndex((x) => x.c === 'normal' && !x.xf && x.o === m.o))), b = twelve(applyXf(rec(i), 'md_pi'));
  // RA↔LL: I → −III, II → −II, III → −I, aVR↔aVF, aVL igual, precordiales iguales
  if (!(eqL(b[0], a[2], -1) && eqL(b[1], a[1], -1) && eqL(b[2], a[0], -1) && eqL(b[3], a[5]) && eqL(b[5], a[3]) && eqL(b[4], a[4]) && eqL(b[9], a[9]))) okMD = false;
}
t('fase 7: brazo izquierdo ↔ pierna izquierda es la transformación exacta (I↔II, III invertida, aVL↔aVF)', okMI);
t('fase 7: brazo derecho ↔ pierna izquierda es la transformación exacta (II invertida, aVR↔aVF, aVL igual)', okMD);
t('fase 7: LA↔LL solo sobre normales con eje ≥ 30° (la pista P en I > P en II debe existir)', lim('mi_pi').every(([m]) => (META.find((x) => x.c === 'normal' && !x.xf && x.o === m.o).ax || 0) >= 30));
t('fase 7: las inversiones se confunden entre sí en las opciones', ['inv_brazos', 'inv_mi_pi', 'inv_md_pi'].every((c) => CATS[c].conf.filter((x) => x.startsWith('inv_')).length >= 2));

// 16. Auditoría: la amplitud que muestra la ficha de cada tira coincide con la señal empaquetada
const MB16 = new Uint8Array(zlib.gunzipSync(Buffer.from(E('MON_BLOB'), 'base64')));
t('auditoría: amplitud de cada tira = señal empaquetada (± 0,02 mV)', MM.every((m) => { const x = Array.from(decodeRecord(MB16, m.o, N, 1)[0]).sort((a, b) => a - b); return Math.abs(x[Math.floor(0.99 * N)] - x[Math.floor(0.01 * N)] - m.p2p) <= 0.02; }));
t('auditoría: criterio de tronco/multivaso de la ESC 2023 (≥ 6 derivaciones)', /≥ 6 derivaciones/.test(CATS.scasest.trampa) && !/≥ 8 derivaciones/.test(CATS.scasest.trampa));
const TPL = fs.readFileSync(path.join(__dirname, '../src/template.html'), 'utf8');
t('nombre: ECG en Ruta en el título y la cabecera, y la clave de progreso antigua se conserva', /<title>ECG en Ruta/.test(TPL) && /<h1>ECG en Ruta/.test(TPL) && /const KEY = 'ecgdesnudo\.v1'/.test(fs.readFileSync(path.join(__dirname, '../src/ui.js'), 'utf8')));

// 17. Beta: reportes, copia del progreso y app instalable sin conexión
const { reportText, buildExport, parseImport } = E('({ reportText, buildExport, parseImport })');
const R1 = { t: '2026-11-14T10:00:00Z', modo: 'Monitor', ref: 'm:12', caso: 'Tira 12 · vfdb', etiqueta: 'Fibrilación ventricular', resp: 'Asistolia', extra: 'Situación: parada', motivo: 'El ritmo', nota: 'Me parece FV fina', env: 0 };
const RT = reportText([R1], '0.9 beta (abc)');
t('beta: el reporte lleva el identificador del caso, lo que dice la app, la respuesta, el motivo y la fecha', ['[m:12]', 'La app dice: Fibrilación ventricular', 'Mi respuesta: Asistolia', 'Motivo: El ritmo', 'Comentario: Me parece FV fina', 'Fecha: 14/11/2026', 'versión 0.9 beta'].every((x) => RT.includes(x)), RT);
t('beta: varios reportes se agrupan en un solo texto', reportText([R1, { ...R1, ref: 'e:1', resp: null, nota: '' }], 'x').startsWith('ECG en Ruta · 2 casos dudosos') && !reportText([{ ...R1, resp: null, nota: '' }], 'x').includes('Mi respuesta'));
const ST = { total: 5, stats: { fa: { n: 3, ok: 2, p: 0 }, m_fv: { n: 2, ok: 1, p: 1 } }, cf: { 'e:1': [2, 1, 0], 'm:12': [2, 1, 1] }, missed: [META[0].id], reports: [R1] };
const EX = JSON.stringify(buildExport(ST, '0.9 beta', 'abc', '2026-11-14T10:00:00Z'));
t('beta: la exportación no lleva ajustes ni nada personal, solo progreso y reportes', !/settings|aviso|nombre|email/.test(EX) && JSON.parse(EX).app === 'ECG en Ruta');
const IMP = parseImport(EX, new Set(META.map((m) => m.id)));
t('beta: exportar e importar devuelve el mismo progreso', !IMP.error && IMP.total === 5 && IMP.stats.fa.ok === 2 && IMP.casos["m:12"][2] === 1 && IMP.fallos[0] === META[0].id && IMP.reportes[0].nota === 'Me parece FV fina');
t('beta: un archivo ajeno o roto se rechaza', ['no es json', '{"app":"otra","stats":{}}', '{"app":"ECG en Ruta"}', 'null'].every((x) => parseImport(x, new Set()).error));
const BAD = parseImport(JSON.stringify({ app: 'ECG en Ruta', stats: { fa: { n: 2, ok: 5 }, fv: { n: -1, ok: 0 }, tv: { n: 3, ok: 1, p: 1 }, x: null }, casos: { a: [1, 2, 0], b: [3, 1, 1], c: 'x' }, fallos: ['inventado'], reportes: [{ ref: 'e:1', motivo: 'Otro', nota: 'z'.repeat(5000) }, { motivo: 'sin ref' }] }), new Set());
t('beta: al importar se descartan cifras imposibles, casos y fallos inexistentes', !BAD.error && Object.keys(BAD.stats).join() === 'tv' && Object.keys(BAD.casos).join() === 'b' && BAD.fallos.length === 0 && BAD.total === 3);
t('beta: los reportes importados se recortan y se validan', BAD.reportes.length === 1 && BAD.reportes[0].nota.length === 600);
const ROOT = path.join(__dirname, '..'), rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const MAN = JSON.parse(rd('manifest.webmanifest'));
const pngSize = (f) => { const b = fs.readFileSync(path.join(ROOT, f)); return b.readUInt32BE(16) + 'x' + b.readUInt32BE(20); };
t('pwa: manifiesto completo (nombre, inicio relativo, standalone, iconos 192, 512 y maskable)', MAN.name === 'ECG en Ruta' && MAN.start_url === './' && MAN.scope === './' && MAN.display === 'standalone' &&
  MAN.icons.every((i) => fs.existsSync(path.join(ROOT, i.src)) && pngSize(i.src) === i.sizes) && MAN.icons.some((i) => i.purpose === 'maskable') && MAN.icons.some((i) => i.sizes === '192x192'));
t('pwa: icono de iOS de 180 px', pngSize('icons/apple-touch-icon.png') === '180x180');
const SW = rd('sw.js'), IDX = rd('index.html');
const SWA = JSON.parse(SW.match(/const ASSETS = (\[.*\]);/)[1]), SWB = SW.match(/const BUILD = '(\w+)'/)[1];
const IMGM = E('IMG_META');
t('pwa: la caché sin conexión incluye la app, el banco de oclusiones, el manifiesto, los iconos y todas las imágenes', ['index.html', 'occ_data.js', 'manifest.webmanifest', ...MAN.icons.map((i) => i.src), 'icons/apple-touch-icon.png', ...IMGM.map((m) => 'img/' + m.file)].every((f) => SWA.includes(f)));
t('pwa: todo lo que se guarda existe y no sobra ninguna imagen', SWA.every((f) => fs.existsSync(path.join(ROOT, f))) && fs.readdirSync(path.join(ROOT, 'img')).every((f) => IMGM.some((m) => m.file === f)));
t('pwa: la caché pesa menos de 20 MB', SWA.reduce((a, f) => a + fs.statSync(path.join(ROOT, f)).size, 0) < 20e6);
t('pwa: la misma huella en la app y en la caché, y sin marcadores sin sustituir', /^[0-9a-f]{8}$/.test(SWB) && IDX.includes("BUILD = '" + SWB + "'") && !IDX.includes('__BUILD__') && !SW.includes('__'));
t('pwa: la página enlaza el manifiesto y el icono de iOS', /<link rel="manifest" href="manifest\.webmanifest">/.test(IDX) && /apple-touch-icon/.test(IDX) && /apple-mobile-web-app-capable/.test(IDX));
const UIJS = rd('src/ui.js');
t('pwa: no se registra dentro de un iframe ni sin https (el artefacto de Claude sigue funcionando igual)', /if \(embedded\(\) \|\| !\('serviceWorker' in navigator\)\) return;/.test(UIJS) && /location\.protocol === 'https:'/.test(UIJS));
t('pwa: no compite con el service worker de AI Studio (ai.studio, run.app) ni con otro ya registrado en la raíz, y solo avisa de versión nueva si es el suyo', /if \(hostedSW\(\)\) return clearOwnCaches\(\);/.test(UIJS) && /ai\\\.studio\|run\\\.app/.test(UIJS) && /some\(\(w\) => w && !ownSW\(w\.scriptURL\)\)\) return clearOwnCaches\(\)/.test(UIJS) && /if \(had && ctl\(\) && ownSW\(ctl\(\)\.scriptURL\)\) toast/.test(UIJS));
t('teclado: escribir en el reporte no pasa de caso ni responde', /\['SELECT', 'INPUT', 'TEXTAREA'\]\.includes\(e\.target\.tagName\)/.test(UIJS));
t('aviso: página de aviso docente y privacidad enlazada desde el pie y el inicio', /id="about-link"/.test(TPL) && /No es un producto sanitario/.test(UIJS) && /Sin cookies, sin analítica y sin publicidad\. Sin cuenta, tu progreso/.test(UIJS) && /Cuenta de beta tester \(opcional y solo por invitación\)/.test(UIJS));
t('beta: el botón de reporte está en los cuatro modos', ['12 derivaciones', 'Monitor', 'Oclusión coronaria', 'Imagen'].every((m) => UIJS.includes("reportBox({ modo: '" + m + "'")));
t('beta: aciertos por caso en los cuatro modos', ["caseRec('e:'", "caseRec('m:'", "caseRec('o:'", "caseRec('i:'"].every((x) => UIJS.includes(x)));
// Cuentas (0.9.2): núcleo común (tests/cuenta_core.js, sin red) y fusión de contadores entre dispositivos
{
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'cuenta_core.js')], { encoding: 'utf8' });
  const mc = (r.stdout || '').match(/(\d+) de (\d+) pruebas correctas/);
  t('cuentas: núcleo (sesión, Firestore con condición de versión, errores) ' + (mc ? mc[1] + '/' + mc[2] : ''), r.status === 0 && mc && mc[1] === mc[2], (r.stdout || '') + (r.stderr || ''));
  const CA = rd('src/cuenta_app.js'), seg = CA.slice(CA.indexOf('const accZero'), CA.indexOf('const ACC_ADAPTER'));
  const X = new Function('clone', seg + '; return { accZero, accAdd, accMerge, accIsZero };')((o) => JSON.parse(JSON.stringify(o)));
  const C = (n, ok, cf) => ({ stats: { fa: { n, ok, p: 0 } }, cf: cf || { 'e:1': [n, ok, 0] }, total: n }), ctx = { uid: 'u1' };
  const L = (snap, o) => Object.assign({ dev: 'A', snap, missed: { l: [], at: '' }, reports: [], repClear: '', resetReq: null, cache: null }, o || {});
  let m = X.accMerge(null, L(C(5, 4)), ctx);
  t('cuentas: al enlazar, lo de este dispositivo se suma a la cuenta', m.devices.A.total === 5 && m.devices.A.stats.fa.ok === 4);
  const sumDev = (mm) => Object.values(mm.devices).reduce((a, x) => X.accAdd(a, x), X.accZero());
  m = X.accMerge(m, L(C(3, 3, { 'e:1': [3, 3, 0] }), { dev: 'B' }), ctx);
  t('cuentas: dos dispositivos suman (8 respuestas, caso e:1 con 8 y 7 aciertos)', sumDev(m).total === 8 && JSON.stringify(sumDev(m).cf['e:1']) === '[8,7,0]');
  const cacheA = { uid: 'u1', mine: C(5, 4), others: C(3, 3, { 'e:1': [3, 3, 0] }), resetAt: '' };
  let m2 = X.accMerge(m, L(X.accAdd(C(8, 7), C(1, 0)), { cache: cacheA }), ctx);
  t('cuentas: con caché solo sube lo nuevo (1 respuesta más: 9, sin duplicar)', sumDev(m2).total === 9 && m2.devices.A.total === 6);
  m2 = X.accMerge(m2, L(X.accAdd(C(8, 7), C(1, 0)), { cache: { uid: 'u1', mine: m2.devices.A, others: m2.devices.B, resetAt: '' } }), ctx);
  t('cuentas: fusionar otra vez sin cambios no infla nada', sumDev(m2).total === 9);
  t('cuentas: la caché de otra cuenta no vale (se trata como dispositivo nuevo)', X.accMerge(null, L(C(2, 2), { cache: Object.assign({}, cacheA, { uid: 'otra' }) }), ctx).devices.A.total === 2);
  const wiped = Object.assign({}, m2, { devices: { B: X.accZero() }, resetAt: '2026-11-16T10:00:00Z' });
  t('cuentas: si otro dispositivo borró el progreso, lo de aquí antes de enterarse no vuelve', sumDev(X.accMerge(wiped, L(C(9, 7), { cache: cacheA }), ctx)).total === 0);
  m = X.accMerge(m2, L(C(0, 0, {}), { resetReq: '2026-11-16T11:00:00Z' }), ctx);
  t('cuentas: «Borrar progreso» con cuenta deja solo este dispositivo y a cero', Object.keys(m.devices).join() === 'A' && sumDev(m).total === 0 && m.resetAt === '2026-11-16T11:00:00Z');
  const rep = (tt, ref, env) => ({ t: tt, ref, modo: 'Práctica', caso: ref, etiqueta: 'x', motivo: 'y', env });
  m = X.accMerge({ v: 1, devices: {}, missed: { l: ['a'], at: '2026-11-16T09:00:00Z' }, reports: [rep('2026-11-01', 'r1', 1), rep('2026-11-02', 'r2', 0)], repClear: '', resetAt: '' },
    L(C(0, 0, {}), { missed: { l: ['b'], at: '2026-11-16T08:00:00Z' }, reports: [rep('2026-11-02', 'r2', 1), rep('2026-11-03', 'r3', 0)] }), ctx);
  t('cuentas: reportes unidos sin repetir (y «enviado» si lo está en alguno), del más nuevo al más viejo', m.reports.map((x) => x.ref).join() === 'r3,r2,r1' && m.reports[1].env === 1);
  t('cuentas: fallos para repasar, los más recientes', m.missed.l.join() === 'a');
  t('cuentas: «Vaciar la lista» de reportes no deja que vuelvan', X.accMerge(m, L(C(0, 0, {}), { reports: [], repClear: '2026-11-02T23:00:00Z' }), ctx).reports.map((x) => x.ref).join() === 'r3');
  const TPLc = rd('src/template.html');
  t('cuentas: botón en la cabecera, núcleo cargado, reglas en firebase/ y misma copia del núcleo que en SVA Trainer (versión 1)', /id="btn-acct"/.test(TPLc) && /\/\*CUENTA\*\//.test(TPLc) && /\/\*CUENTA_APP\*\//.test(UIJS) && fs.existsSync(path.join(ROOT, 'firebase', 'firestore.rules')) && /const VERSION = 1;/.test(rd('src/cuenta.js')));
  t('cuentas: save() avisa a la cuenta; «Borrar progreso», «Cargar una copia» y «Vaciar la lista» dejan su marca', /const save = \(\) => \{ accStamp\(\);[^\n]*accTouch\(\); \};/.test(UIJS) && (UIJS.match(/accReset\(\)/g) || []).length === 2 && /S\.repClear = new Date\(\)\.toISOString\(\)/.test(UIJS));
}
t('dominio propio (0.9.3): CNAME ecgenruta.es y la cuenta enlaza a svatrainer.es y ecgenruta.es', rd('CNAME').trim() === 'ecgenruta.es' && /url: 'https:\/\/svatrainer\.es\/'/.test(rd('src/cuenta.js')) && /url: 'https:\/\/ecgenruta\.es\/'/.test(rd('src/cuenta.js')) && !/github\.io/.test(rd('src/cuenta.js')));
{ // 0.9.4: derechos de autor. El pie es común a todas las pantallas (inicio y «Aviso y privacidad» incluidas) y va al final, sin tapar nada
  const TPLf = rd('src/template.html'), foot = (TPLf.match(/<footer>[\s\S]*?<\/footer>/) || [''])[0];
  t('copyright (0.9.4): el pie lleva el aviso de derechos y el de uso docente', foot.includes('© 2026 David Rodríguez Pérez. Todos los derechos reservados.') && foot.includes('Herramienta de formación. No destinada al uso asistencial.') && !/®|marca registrada|registrad|patentad/i.test(foot));
  t('copyright (0.9.4): LICENSE con todos los derechos reservados y README que lo enlaza al final', /^Copyright \(c\) 2026 David Rodríguez Pérez\. Todos los derechos reservados\.\n/.test(rd('LICENSE')) && /No se concede ninguna licencia/.test(rd('LICENSE')) && /© 2026 David Rodríguez Pérez\. Todos los derechos reservados\. Ver \[LICENSE\]\(LICENSE\)\.\s*$/.test(rd('README.md')));
}
console.log(`${pass} pruebas superadas, ${fail} fallidas`);
process.exit(fail ? 1 : 0);
