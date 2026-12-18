// ==UserScript==
// @name         EyeMed Prefill (Claim Scanner)
// @namespace    claim-scanner
// @version      1.8
// @description  Fills EyeMed's claims site from Claim Scanner. One F2 runs search -> provider -> location -> exam -> codes -> charges, then stops for you.
// @match        https://claims.eyemedvisioncare.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      127.0.0.1
// @updateURL    http://127.0.0.1:5000/eyemed-prefill.user.js
// @downloadURL  http://127.0.0.1:5000/eyemed-prefill.user.js
// ==/UserScript==

(function () {
  'use strict';
  const API = 'http://127.0.0.1:5000';
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const norm = t => String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  function api(method, path, body) {
    return new Promise((ok, bad) => GM_xmlhttpRequest({
      method, url: API + path, data: body ? JSON.stringify(body) : undefined,
      headers: { 'Content-Type': 'application/json' }, timeout: 8000,
      onload: r => { try { ok(JSON.parse(r.responseText)); } catch (e) { bad(new Error('Claim Scanner sent something odd')); } },
      onerror: () => bad(new Error("Can't reach Claim Scanner. Is it running?")),
      ontimeout: () => bad(new Error("Can't reach Claim Scanner. Is it running?")),
    }));
  }

  // ---- form helpers (plain server pages: set the value, fire change) ----
  function setVal(el, v) {
    if (!el) return false;
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  function pickOption(sel, test) {
    if (!sel) return false;
    const o = [...sel.options].find(o => o.value !== '' && test(o.text.trim()));
    return o ? setVal(sel, o.value) : false;
  }
  const press = name => { const b = $(`input[type=submit][name="${name}"]`); if (b) { setTimeout(() => b.click(), 250); return true; } return false; };

  // Member search opens on Name search: find the switch to Member ID search (link, tab, radio or button)
  const idTab = () => $$('a, button, input[type=submit], input[type=radio], input[type=button], [role=tab], li, label')
    .find(e => /^\s*(search\s*by\s*)?member\s*id\b/i.test(e.innerText || e.value || (e.labels && e.labels[0] && e.labels[0].innerText) || '')
               && !e.closest('table'));
  const digits = t => String(t || '').replace(/\D/g, '');

  // ---- anything unusual on the page? then the chain stops and tells you ----
  const visible = el => el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden' && (el.innerText || '').trim();
  function unusual() {
    const dlg = $$('[role=dialog], [role=alertdialog], .modal, .ui-dialog, .popup, .modal-dialog, dialog[open]').find(visible);
    if (dlg) return 'a popup: "' + dlg.innerText.trim().replace(/\s+/g, ' ').slice(0, 90) + '"';
    const err = $$('[class*=error], [class*=Error], [id*=error], [id*=Error], .validation-summary-errors, [class*=warning]').find(el =>
      visible(el) && /error|invalid|required|not eligible|already|duplicate|unable|denied|cannot|must/i.test(el.innerText));
    if (err) return 'a message: "' + err.innerText.trim().replace(/\s+/g, ' ').slice(0, 90) + '"';
    return '';
  }
  // the page's own alert()/confirm() boxes: let them show, but stop the chain
  try {
    const W = unsafeWindow, wrap = name => {
      const orig = W[name];
      const f = function (m) { GM_setValue('em_auto', null); GM_setValue('em_popup', String(m || '').slice(0, 120)); return orig.call(W, m); };
      W[name] = typeof exportFunction === 'function' ? exportFunction(f, W) : f;
    };
    wrap('alert'); wrap('confirm');
  } catch (e) {}

  // ---- which page are we on? ----
  function step() {
    if ($('#submitClaimButton')) return 'review';
    if ($('#patientAccNumber')) return 'charges';
    if ($('#selectedExamType')) return 'codes';
    if ($('input[name="selectedEligibilityServiceType"]')) return 'eligibility';
    if ($('#selectedLocIdx')) return 'location';
    if ($('#providerSelect')) return 'provider';
    if ($$('a[href*="getFacetsMemberDetails"]').length) return 'results';
    if ($('#memberId') && $('#dateOfService')) return 'search';
    if (idTab()) return 'namesearch';
    return 'other';
  }

  // ---- what each page does; returns a message, and whether to keep going ----
  function run(c, manual) {
    const s = step();
    const fix = GM_getValue('em_member', null);      // a member ID that worked after dropping a misread "1"
    if (fix && fix.id === c.id) c = Object.assign({}, c, { auth: fix.member });
    const tried = GM_getValue('em_search', null);
    if (s === 'search' && tried && tried.id === c.id && Date.now() - tried.t < 20000) {   // searched, nobody found
      GM_setValue('em_search', null); GM_setValue('em_last', null);
      if (/^1\d{6,}/.test(tried.member) && !tried.stripped) {
        const m = tried.member.slice(1);           // the "1" was probably the table border
        setVal($('#memberId'), m); setVal($('#dateOfService'), c.dos);
        GM_setValue('em_search', { id: c.id, member: m, t: Date.now(), stripped: true });
        GM_setValue('em_member', { id: c.id, member: m });
        press('_eventId_search'); return [`No member ${tried.member}. Trying ${m} (the leading 1 may be the table border)…`, true];
      }
      GM_setValue('em_member', null);
      return [`EyeMed found no member ${tried.member} on ${c.dos}. Check the ID on the paper, type it in, then press F2.`, false];
    }
    const odd = unusual();
    if (odd) return [`Stopped: EyeMed is showing ${odd}. Check it, then press F2 to continue.`, false];
    const last = GM_getValue('em_last', null);
    if (last && last.id === c.id && last.step === s && Date.now() - last.t < 20000 && s !== 'review')
      return [`Stopped: EyeMed came back to the same page (${s}). Look for a message on it, fix it, then press F2.`, false];
    GM_setValue('em_last', { id: c.id, step: s, t: Date.now() });
    if (s === 'search') {
      const typed = ($('#memberId').value || '').replace(/\D/g, '');
      const member = manual && typed && typed !== c.auth && typed.length >= 6 ? typed : c.auth;   // you typed one: use it
      setVal($('#memberId'), member); setVal($('#dateOfService'), c.dos);
      if (!member) return ['No member ID on this claim: type it in, then press F2 again.', false];
      if (member !== c.auth) GM_setValue('em_member', { id: c.id, member });   // you typed a different one: use it
      GM_setValue('em_search', { id: c.id, member, t: Date.now(), stripped: member !== c.auth });
      press('_eventId_search'); return ['Searching…', true];
    }
    if (s === 'namesearch') {
      const t = idTab(); t.click();
      setTimeout(() => { if (step() === 'search') { const [m, more] = run(c); say(m); if (!more) stop(); } }, 600);
      return ['Switching to Member ID search…', true];
    }
    if (s === 'results') {
      GM_setValue('em_search', null);
      let links = $$('a[href*="getFacetsMemberDetails"]');
      if (links.length > 1 && c.patient_dob) {       // same member ID for the family: the DOB tells who the patient is
        const want = digits(c.patient_dob), short = want.slice(0, 4) + want.slice(6);
        const byDob = links.filter(a => {
          const d = digits((a.closest('tr') || {}).innerText);
          return d.includes(want) || d.includes(short);
        });
        if (byDob.length) links = byDob;
      }
      if (links.length !== 1) return [`${links.length} members found${c.patient_dob ? ' with that DOB' : ' (no DOB from the scan)'}: click the right one, then press F2.`, false];
      setTimeout(() => links[0].click(), 250); return ['Opening the member…', true];
    }
    if (s === 'provider') {
      const sel = $('#providerSelect');
      if (!pickOption(sel, t => /NPI/i.test(t))) return ["Couldn't pick the provider: pick one, then F2.", false];
      press('_eventId_setProvider'); return ['Provider selected…', true];
    }
    if (s === 'location') {
      const sel = $('#selectedLocIdx'), want = norm(c.location);
      const opts = [...sel.options].filter(o => o.value !== '');
      api('POST', '/api/eyemed/locations', { locations: opts.map(o => o.text.trim()) }).catch(() => {});   // phone's office list
      const grams = t => { const g = new Map(); for (let i = 0; i < t.length - 1; i++) g.set(t.slice(i, i + 2), (g.get(t.slice(i, i + 2)) || 0) + 1); return g; };
      const sim = (a, b) => {                     // how alike two addresses are, 0..1, even with misread letters
        const A = grams(a), B = grams(b); let both = 0;
        for (const [k, n] of A) both += Math.min(n, B.get(k) || 0);
        return 2 * both / Math.max(1, a.length + b.length - 2);
      };
      let best = null, score = 0;
      for (const o of opts) { const v = sim(want, norm(o.text)); if (v > score) { best = o; score = v; } }
      if (!best || score < 0.35) return ["Couldn't match the location from the form: pick it, then F2.", false];
      setVal(sel, best.value); press('_eventId_checkEligibility'); return ['Checking eligibility…', true];
    }
    if (s === 'eligibility') {
      const box = $$('input[name="selectedEligibilityServiceType"]').find(cb => {
        const tr = cb.closest('tr');
        return tr && [...tr.cells].some(td => td.innerText.trim() === 'Exam');
      });
      if (!box) return ["Couldn't find the Exam row: tick it, then press Submit Claim.", false];
      if (![...box.closest('tr').cells].some(td => td.innerText.trim() === 'Yes')) return ['EyeMed says the exam is NOT eligible. Check this one by hand.', false];
      if (!box.checked) box.click();
      press('_eventId_submitClaim'); return ['Starting the claim…', true];
    }
    if (s === 'codes') {
      const miss = [];
      const code = ((c.cpt || [])[0] || {}).code || '92004';     // same exam for everyone, like VSP
      if (!pickOption($('#selectedExamType'), t => t.includes(`(${code})`))) miss.push('Exam');
      if (!pickOption($('#selectedRefractionCode'), t => /92015.*Basic/i.test(t))) miss.push('Refraction');
      const dx = c.hcodes || [];
      if (!dx.length || !pickOption($('#selectedDiagnosisCode'), t => t.startsWith(dx[0] + ' '))) miss.push('Primary Diagnosis');
      pickOption($('#diseaseReporting'), t => t === 'No');
      if (miss.length) return [`Couldn't fill: ${miss.join(', ')}. Fix them, then click Next Page.`, false];
      setTimeout(() => $('#nextPageButton').click(), 300); return ['Codes filled…', true];
    }
    if (s === 'charges') {
      const fee = code => ((c.cpt || []).find(l => l.code === code) || {}).fee;
      setVal($('#patientAccNumber'), c.auth);     // the office has no account numbers: member ID
      const miss = [];
      $$('input[name^="ucItems"][name$=".charges"]').forEach(inp => {
        const lab = (document.querySelector(`label[for="${inp.id}"]`) || inp.closest('tr') || {}).innerText || '';
        const v = /exam/i.test(lab) ? ((c.cpt || [])[0] || {}).fee
                : /refraction/i.test(lab) ? fee('92015') : '';
        if (v) setVal(inp, v); else miss.push(lab.trim().split('\n')[0] || 'a charge');
      });
      if (miss.length) return [`Couldn't fill: ${miss.join(', ')}. Fill it, then click Next Page.`, false];
      GM_setValue('em_review', c.id);             // next is the review page; after that, the confirmation
      setTimeout(() => $('#nextPageButton').click(), 300); return ['Charges filled…', true];
    }
    if (s === 'review') { GM_setValue('em_review', c.id); return ['Review it, then click Submit Claim yourself.', false]; }
    return ['Go to Member Search to start.', false];
  }

  // ---- panel ----
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    *{box-sizing:border-box}.card{width:300px;background:#fff;border:1px solid #c9d3dd;border-radius:6px;box-shadow:0 6px 24px rgba(16,42,67,.18);
      font:13px/1.4 "Segoe UI",Roboto,Arial,sans-serif;color:#1f2933;overflow:hidden}
    .hd{background:#00548f;color:#fff;padding:7px 12px;font-weight:600;display:flex}.hd span{margin-left:auto;font-weight:400;font-size:12px}
    .bd{padding:10px 12px 12px}dl{display:grid;grid-template-columns:78px 1fr;gap:2px 8px;margin:0 0 10px}dt{color:#5f6b7a}dd{margin:0;font-weight:600}
    dd.warn{color:#9a5b00}dd.warn::before{content:"⚠ "}dd.missing{color:#b3261e}dd.missing::before{content:"✗ "}
    .go{width:100%;height:36px;border:0;border-radius:4px;background:#00548f;color:#fff;font-size:14px;font-weight:600;font-family:inherit;cursor:pointer}
    .go:hover{background:#003f6b}.go.billedbig{background:#2e7d32}.go.billedbig:hover{background:#256b29}.go:disabled{background:#d5dce4;color:#5f6b7a}
    .links{display:flex;gap:14px;margin-top:8px;font-size:12px}.links button{background:none;border:0;padding:0;color:#00548f;cursor:pointer;font:inherit}
    .links .billed{color:#1e7b34;font-weight:600;margin-left:auto}.links .del{color:#b3261e}
    .badge{display:inline-block;font-size:12px;font-weight:600;padding:2px 9px;border-radius:999px;margin-bottom:8px}
    .badge.ok{background:#e6f4ea;color:#1e7b34}.badge.no{background:#f1f3f5;color:#5f6b7a}
    .msg{margin-top:8px;font-size:12px;color:#5f6b7a;min-height:16px}</style>
    <div class="card"><div class="hd">EyeMed claim<span id="q"></span></div><div class="bd" id="bd"></div></div>`;
  document.body.appendChild(host);
  const R = id => root.getElementById(id);
  const esc = t => String(t ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  let claim = null, left = null, msg = '', armDel = 0;
  const START = location.origin + '/claims/membersearch.emvc';   // a fresh member search
  const submitted = () => claim && GM_getValue('em_review', null) === claim.id && step() === 'other';   // past review
  const lvl = f => { const x = ((claim && claim.check) || []).find(k => k.field === f); return x ? x.level : ''; };
  function render() {
    R('q').textContent = left == null ? '' : `${left} EyeMed waiting`;
    const c = claim;
    const fixedTxt = c && (c.fixed || []).length ? ` · you fixed ${esc(c.fixed.join(', '))}` : '';
    R('bd').innerHTML = c ? `${c.confirmed ? `<div class="badge ok">✓ Confirmed on phone${fixedTxt}</div>`
                                         : '<div class="badge no">Not confirmed on the phone</div>'}<dl>
        <dt>Patient</dt><dd>${esc(c.name) || '?'}</dd>
        <dt>Member ID</dt><dd class="${lvl('auth')}">${esc(c.auth) || '?'}</dd>
        <dt>Service</dt><dd class="${lvl('dos')}">${esc(c.dos) || '?'}</dd>
        <dt>Dx</dt><dd class="${lvl('hcodes')}">${esc((c.hcodes || [])[0]) || '?'}</dd>
        <dt>Location</dt><dd class="${lvl('location')}">${esc(c.location) || '?'}</dd></dl>
        ${submitted() ? '<button class="go billedbig" id="go">Billed ✓ · next claim <small>(F2)</small></button>'
                      : '<button class="go" id="go">Fill this claim <small>(F2)</small></button>'}
        <div class="links"><button id="view">View scan</button><button id="skip">Skip</button><button id="del" class="del">${Date.now() < armDel ? 'Click again to delete' : 'Delete'}</button><button id="billed" class="billed">Billed ✓ · next</button></div>`
      : '<div class="msg">No EyeMed claims waiting. Scan some with the phone.</div>';
    if (c) {
      R('go').onclick = () => submitted() ? billed() : go();
      R('view').onclick = () => window.open(`${API}/scan/${c.id}`, '_blank');
      R('skip').onclick = async () => { await api('POST', `/api/skip/${c.id}`); stop(); claim = null; await next(); };
      R('del').onclick = async () => {              // wrong form / bad scan: throw it away, not billed (two clicks)
        if (Date.now() > armDel) { armDel = Date.now() + 3000; render(); setTimeout(render, 3100); return; }
        armDel = 0; await api('POST', `/api/delete/${c.id}`); stop(); claim = null; say('Scan deleted.'); await next();
      };
      R('billed').onclick = billed;
    }
    R('bd').insertAdjacentHTML('beforeend', `<div class="msg" id="msg">${esc(msg)}</div>`);
  }
  function say(m) { msg = m; const el = R('msg'); if (el) el.textContent = m; }
  const stop = () => GM_setValue('em_auto', null);

  async function billed() {                       // you submitted it: drop the scan, back to a fresh member search
    const c = claim; if (!c) return;
    await api('POST', `/api/done/${c.id}`, {});
    stop(); GM_setValue('em_review', null); GM_setValue('em_member', null); GM_setValue('em_search', null); claim = null;
    if (step() === 'search' || step() === 'namesearch') { say('Billed. Next one loaded.'); return next(); }
    location.href = START;
  }

  function go() {                                 // start (or continue) the chain
    if (!claim) return;
    GM_setValue('em_last', null); GM_setValue('em_popup', null);
    GM_setValue('em_auto', { id: claim.id, t: Date.now() });
    const [m, more] = run(claim, true); say(m);
    if (!more) stop();
  }

  async function next() {
    try {
      const j = await api('GET', '/api/next?plan=eyemed');
      left = j.left; if (!claim || (j.claim && j.claim.id === claim.id)) claim = j.claim;
    } catch (e) { say(e.message); }
    render();
  }

  document.addEventListener('keydown', e => { if (e.key === 'F2' && !e.repeat) { e.preventDefault(); submitted() ? billed() : go(); } }, true);

  (async () => {
    await next();
    const a = GM_getValue('em_auto', null);       // a page in the chain just loaded: keep going
    const pop = GM_getValue('em_popup', null);
    if (pop) { GM_setValue('em_popup', null); stop(); say(`Stopped: EyeMed showed a popup ("${pop}"). Check it, then press F2 to continue.`); }
    else if (submitted()) say('Claim submitted. Press Billed ✓ (or F2) for the next one.');
    else if (claim && a && a.id === claim.id && Date.now() - a.t < 300000 && step() !== 'other') {
      setTimeout(() => { GM_setValue('em_auto', { id: claim.id, t: Date.now() }); const [m, more] = run(claim); say(m); if (!more) stop(); }, 400);
    }
    setInterval(next, 6000);
  })();
})();
