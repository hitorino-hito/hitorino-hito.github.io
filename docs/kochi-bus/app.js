import { Timetable, clock, span } from "./engine.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const link = (u) => (/^https?:\/\//.test(u || "") ? esc(u) : "");
const hira = (s) => s.normalize("NFKC").replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 96)).replace(/\s+/g, "").toLowerCase();
const HOLIDAYS = ["2027-01-01", "2027-01-11", "2027-02-11", "2027-02-23", "2027-03-21", "2027-03-22"];
const KINDS = [["すべて", null], ["病院・診療所", /病院|診療所|医療センター|クリニック/], ["温泉", /温泉/], ["道の駅・市場", /道の駅|市場|市営市場|海の駅/], ["岬・浜・海岸", /岬|浜|海岸|海水浴/], ["学校", /学校|高校|大学/], ["役場・支所", /役場|市役所|支所/]];
const STAYS = [[60, "1時間"], [120, "2時間"], [180, "3時間"], [300, "5時間"]];

let T, D, view = "trip", outPick = null, timer, map, layer;
const state = { from: -1, to: -1, date: "", stay: 120, kind: 0 };

/** 日本時間の今。端末の時間帯に関係なく同じになる */
function now() {
  const t = new Date(Date.now() + 9 * 36e5);
  return { date: t.toISOString().slice(0, 10), min: t.getUTCHours() * 60 + t.getUTCMinutes() };
}
const plus = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const jday = (iso) => { const d = new Date(iso + "T00:00:00Z"); return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${"日月火水木金土"[d.getUTCDay()]}）`; };

/* ---------- 停留所を選ぶ ---------- */
const score = [];
function search(q) {
  q = hira(q);
  if (!q) return [];
  const hit = [];
  D.places.forEach((p, i) => {
    const n = p._n, y = p._y;
    let s = n === q || y === q ? 0 : n.startsWith(q) || y.startsWith(q) ? 1 : n.includes(q) || y.includes(q) ? 2 : (p._m + n).includes(q) ? 3 : -1;
    if (s >= 0) hit.push([s * 1e6 - score[i], i]);
  });
  return hit.sort((a, b) => a[0] - b[0]).slice(0, 30).map((x) => x[1]);
}
const label = (i) => (D.places[i] ? D.places[i].n : "");

function combo(id, key) {
  const input = $(id), list = $(id + "-list");
  let items = [], at = -1;
  const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); at = -1; };
  const choose = (i) => { state[key] = i; input.value = label(i); close(); changed(); };
  const show = (ids, extra) => {
    items = ids; at = -1;
    list.innerHTML = ids.length ? ids.map((i, k) => `<li role="option" id="${id}-o${k}" aria-selected="false" data-i="${i}"><span>${esc(D.places[i].n)}</span><small>${esc(extra ? extra[k] : D.places[i].m)}</small></li>`).join("") : `<li>見つかりません。停留所の名前の一部を、ひらがなでも試せます。</li>`;
    list.hidden = false; input.setAttribute("aria-expanded", "true");
  };
  input.addEventListener("input", () => { state[key] = -1; input.value.trim() ? show(search(input.value)) : close(); });
  input.addEventListener("focus", () => input.select());
  input.addEventListener("keydown", (e) => {
    if (list.hidden || e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); at = (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      [...list.children].forEach((li, k) => { li.setAttribute("aria-selected", k === at); if (k === at) { li.scrollIntoView({ block: "nearest" }); input.setAttribute("aria-activedescendant", li.id); } });
    } else if (e.key === "Enter") { e.preventDefault(); if (items.length) choose(items[Math.max(at, 0)]); }
    else if (e.key === "Escape") close();
  });
  list.addEventListener("mousedown", (e) => { const li = e.target.closest("[data-i]"); if (li) { e.preventDefault(); choose(+li.dataset.i); } });
  input.addEventListener("blur", () => setTimeout(() => { close(); if (state[key] < 0 && input.value.trim() && items.length && hira(D.places[items[0]].n) === hira(input.value)) choose(items[0]); }, 150));
  return { show };
}

/* ---------- 画面の状態 ---------- */
const code = (i) => { const p = D.places[i]; const same = D.places.map((q, k) => [q, k]).filter(([q]) => q.n === p.n && q.m === p.m).map((x) => x[1]); return [p.n, p.m, ...(same.length > 1 ? [same.indexOf(i)] : [])].join("~"); };
const decode = (s) => { const [n, m, k] = (s || "").split("~"); return D.places.map((q, i) => [q, i]).filter(([q]) => q.n === n && (!m || q.m === m)).map((x) => x[1])[+k || 0] ?? -1; };

function save() {
  const p = new URLSearchParams();
  if (state.from >= 0) p.set("from", code(state.from));
  if (state.to >= 0) p.set("to", code(state.to));
  p.set("date", state.date);
  if (view === "map") p.set("view", "map");
  history.replaceState(null, "", "#" + p);
  if (state.from >= 0) try { localStorage.setItem("kaeri-from", code(state.from)); } catch { /* 保存できない設定のときは何もしない */ }
}

function changed() { outPick = null; save(); render(); }

function render() {
  const t = now();
  $("today").setAttribute("aria-pressed", state.date === t.date);
  $("tomorrow").setAttribute("aria-pressed", state.date === plus(t.date, 1));
  $("date").value = state.date;
  $("trip").hidden = view !== "trip"; $("to-field").hidden = view !== "trip"; $("map-view").hidden = view !== "map";
  document.querySelectorAll("nav button").forEach((b) => (b.dataset.view === view ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
  let m = "";
  if (!T.inRange(state.date)) m = `${jday(D.base)}から${jday(plus(D.base, D.days - 1))}までの日を選んでください。`;
  else if (state.from >= 0 && state.from === state.to && view === "trip") m = "乗る停留所と行き先が同じです。";
  $("msg").textContent = m;
  if (m) { $("trip").innerHTML = ""; return; }
  view === "map" ? renderMap() : renderTrip();
}

/* ---------- 行き先を決めて調べる ---------- */
const opOf = (leg) => D.ops[D.routes[D.patterns[D.trips[leg.trip][0]][0]][0]];
const lineOf = (leg) => {
  const p = D.patterns[D.trips[leg.trip][0]], r = D.routes[p[0]];
  return { name: r[1], code: p[1], head: p[2].replace(/[（(].*?[）)]$/, ""), type: r[2] };
};
const CHECK = ["まだ照合していません", "主な路線だけ照合済み", "公式の時刻表と照合済み（全路線）"];
const vehicle = (t) => (t === 0 ? "電車" : t === 4 ? "船" : t === 1501 ? "乗合タクシー" : "バス");
const stopName = (s) => D.places[D.stops[s][2]].n;

function legsHtml(j, a, b) {
  const h = [];
  if (j.walkIn) h.push(`<li class="walk">${esc(label(a))}から歩く（約${j.walkIn}分）</li>`);
  j.legs.forEach((l, i) => {
    const n = lineOf(l), o = opOf(l), s = D.stops[l.from], approx = D.patterns[D.trips[l.trip][0]][7];
    h.push(`<li><b>${clock(l.dep)}</b> ${esc(stopName(l.from))} <a class="noprint" href="https://maps.gsi.go.jp/#18/${s[0]}/${s[1]}/&base=pale&ls=pale&disp=1&vs=c1g1j0h0k0l0u0t0z0r0s0m0f1" target="_blank" rel="noopener">乗り場の地図</a>
      <span class="line">${esc(vehicle(n.type))}：${esc([n.code, n.name].filter(Boolean).join(" "))}${n.head ? `　${esc(n.head)}行き` : ""}<br>${esc(o.name)}${approx && +approx[l.k0] ? "　※この停留所の時刻は目安です" : ""}</span></li>`);
    const next = j.legs[i + 1];
    if (next) {
      const w = l.to === next.from ? 0 : (T.near[l.to].find((x) => x[0] === next.from) || [0, 0])[1];
      h.push(`<li class="walk"><b>${clock(l.arr)}</b> ${esc(stopName(l.to))}で降りる。${w ? `${stopName(l.to) === stopName(next.from) ? "別の乗り場" : esc(stopName(next.from))}まで歩く（約${w}分）。` : ""}乗り換えまで${span(next.dep - l.arr)}</li>`);
    }
  });
  const e = j.legs.at(-1);
  h.push(`<li class="goal"><b>${clock(e.arr)}</b> ${esc(stopName(e.to))}に着く</li>`);
  if (j.walkOut) h.push(`<li class="walk">${esc(label(b))}まで歩く（約${j.walkOut}分）</li>`);
  return `<ol class="legs">${h.join("")}</ol>`;
}

function bookingText(j) {
  const seen = new Set();
  return j.legs.map((l) => T.needsBooking(l) && T.bookingRule(l)).filter((r) => r && !seen.has(r.tel) && seen.add(r.tel)).map((r) => {
    const by = r.type === 2 ? `${r.day === 1 ? "前の日" : r.day + "日前"}の${esc(r.time)}まで` : r.min >= 60 ? `発車の${span(r.min)}前まで` : `発車の${r.min}分前まで`;
    return `${by}に予約が必要です。電話 <a href="tel:${esc(r.tel)}">${esc(r.tel)}</a>${/受付時間/.test(r.msg) ? `（${esc(r.msg.split("。")[0])}）` : ""}`;
  }).join("<br>") || "予約が必要です。運行する事業者に確かめてください。";
}

function renderTrip() {
  const el = $("trip");
  if (state.from < 0 || state.to < 0) {
    el.innerHTML = `<div class="card"><h2>帰りのバスは、何時までありますか</h2><p>乗る停留所と行き先を選ぶと、帰りの最後のバスの時刻と、行き先にいられる時間が出ます。</p></div>
    <div class="quick" aria-label="調べる例">${[["中村駅~四万十市", "足摺岬"], ["高知駅前", "桂浜"], ["窪川駅~四万十町", "松葉川温泉"]].map(([a, b]) => [decode(a), decode(b)]).filter(([a, b]) => a >= 0 && b >= 0).map(([a, b]) => `<button type="button" data-a="${a}" data-b="${b}">例：${esc(label(a))} から ${esc(label(b))} へ</button>`).join("")}</div>`;
    return;
  }
  const { from: a, to: b, date } = state, t = now(), today = date === t.date;
  const r = T.roundTrip(date, a, b, t);
  // 降りる停留所で予約が必要な便も、締め切りを過ぎたら、予約できる便として出さない
  const open = (j) => !j.legs.some((l) => T.needsBooking(l) && T.tooLate(date, l.dep, T.bookingRule(l), t)), shutOut = r.outBooking.find((j) => !open(j));
  r.outBooking = r.outBooking.filter(open); r.backBooking = r.backBooking.filter(open); r.lastBooking = r.backBooking.filter((j) => !r.last || j.leave > r.last.leave).at(-1) || null;
  // 予約の締め切りを過ぎたために使えなくなった、帰りの便
  const closed = date <= plus(t.date, 7) && T.options(date, b, a, true).filter((j) => j.booking && j.leave > Math.max(r.last ? r.last.leave : -1, r.lastBooking ? r.lastBooking.leave : -1)).at(-1);
  const A = esc(label(a)), B = esc(label(b)), h = [];

  // 行きの候補。今日なら、まだ乗れるもの
  const canGo = r.out.filter((j) => !today || j.leave >= t.min);
  let go = outPick != null ? r.out.find((j) => j.leave === outPick) : null;
  if (!go) go = canGo.find((j) => T.stay(j, r.last) != null) || canGo[0] || null;
  const stay = go ? T.stay(go, r.last) : null;
  // 予約なしでは帰れないが、予約すれば帰れるとき
  const need = (j) => T.stay(j, r.last) == null && T.stay(j, r.lastBooking) != null;
  const gone = today && r.last && r.last.leave < t.min;

  if (r.last) {
    const L = r.last, left = L.leave - t.min;
    h.push(`<div class="last${gone ? " over" : ""}"><h2>${B}から帰る、最後の${vehicle(lineOf(L.legs[0]).type)}<br>${jday(date)}</h2>
      <div class="time">${clock(L.dep)}</div>
      ${gone ? `<p class="left">今日の帰りの便は、もう出ました。</p>` : today ? `<p class="left">あと${span(left)}で出ます。</p>` : ""}
      ${L.walkIn ? `<p>${esc(stopName(L.legs[0].from))}から乗ります。${B}から歩いて約${L.walkIn}分です。</p>` : ""}
      <p>${L.rides > 1 ? `乗り換え${L.rides - 1}回で、` : ""}${A}に${clock(L.reach)}に着きます。${gone ? "" : "これより後に、予約なしで帰れる便はありません。"}</p>
      ${r.lastDirect && L.rides > 1 ? `<p>乗り換えなしで帰れる最後の便は ${clock(r.lastDirect.dep)} です。</p>` : ""}</div>`);
  } else {
    h.push(`<div class="last over"><h2>${jday(date)}　${A} から ${B}</h2><div class="word">${r.lastBooking ? "予約をしないと、<br>帰る便がありません。" : closed ? "予約の締め切りを過ぎていて、<br>帰る便がありません。" : r.out.length ? "行きの便はありますが、その日のうちに帰る便がありません。" : r.back.length ? "この日は、行きの便がありません。" : "この日は、行きも帰りも便がありません。"}</div></div>`);
  }
  if (r.last && !r.out.length) h.push(`<div class="note strong"><h2>この日は、行きの便がありません</h2><p>${A}から${B}へ、予約なしで行ける便は見つかりませんでした。</p></div>`);

  if (go) {
    h.push(`<div class="pair"><div><h3>${outPick != null ? "選んだ行きの便" : today ? "次の行きの便" : "最初の行きの便"}</h3><b>${clock(go.dep)}</b><span>${clock(go.reach)}に着く</span></div>
      <div class="${stay == null ? "bad" : ""}"><h3>着いてからいられる時間</h3><b>${need(go) ? "予約が必要" : stay == null ? "帰れません" : span(stay)}</b><span>${need(go) ? `予約した便なら ${span(T.stay(go, r.lastBooking))}` : !r.last ? (closed ? "予約の締め切りを過ぎています" : "この日は帰りの便がありません") : stay == null ? "着くころには、帰りの最後の便が出たあとです" : "最後の便に乗る場合"}</span></div></div>`);
  } else if (today && r.out.length && !gone) h.push(`<div class="note"><h2>今日の行きの便は、もう終わりました</h2><p>すでに${B}にいる方は、上の時刻までに停留所へ戻ってください。</p></div>`);

  const B2 = r.lastBooking, O2 = !r.out.length && r.outBooking[0], cut = h.length;
  if (B2 || O2) h.push(`<div class="note${r.last ? "" : " strong"}"><h2>予約すれば乗れる便</h2>
    ${O2 ? `<p>行き：<b>${clock(O2.dep)}</b> 発、${clock(O2.reach)} 着<br>${bookingText(O2)}</p>` : ""}
    ${B2 ? `<p>帰り：<b>${clock(B2.dep)}</b> 発、${clock(B2.reach)} 着${r.last ? "（上の最後の便より後）" : ""}<br>${bookingText(B2)}</p>` : ""}</div>`);
  if (closed) h.push(`<div class="note"><h2>予約の締め切りを過ぎた帰りの便</h2><p><b>${clock(closed.dep)}</b> 発、${clock(closed.reach)} 着<br>${bookingText(closed)}</p></div>`);
  if (shutOut && !r.out.length && !r.outBooking.length) h.push(`<div class="note"><h2>行きの便は、予約の締め切りを過ぎています</h2><p>${bookingText(shutOut)}</p></div>`);
  // 予約しないと帰れないときは、予約の案内を注意書きより先に出す
  h.splice(r.last ? cut : h.length, 0, alerts(r, go, date));

  if (!r.last || !r.out.length) { const n = nextDay(date, a, b); if (n) h.push(`<div class="card"><h2>次に、行って帰れる日</h2><p>${jday(n)}です。</p><button type="button" class="more" data-date="${n}">この日で調べる</button></div>`); }

  if (r.last && !gone) h.push(`<div class="acts"><button type="button" data-act="ics">30分前の知らせを予定に入れる</button><button type="button" data-act="share">家族に送る</button><button type="button" data-act="print">紙に印刷する</button></div>`);

  if (r.out.length) {
    const list = r.out.map((j) => {
      const s = T.stay(j, r.last), past = today && j.leave < t.min;
      return `<li${past ? ' class="gone"' : ""}><button type="button" data-out="${j.leave}" aria-pressed="${j === go}"><b>${clock(j.dep)}</b><span class="mid">${clock(j.reach)}着${j.rides > 1 ? `<br>乗り換え${j.rides - 1}回` : ""}</span><span class="end">${need(j) ? '<span class="stop">帰りは予約が必要</span>' : s == null ? '<span class="stop">帰れません</span>' : `<strong>${span(s)}</strong> いられる`}</span></button></li>`;
    });
    h.push(`<div class="card"><h2>行きの便を選ぶ</h2>${fold(list, r.out.indexOf(go), "out")}</div>`);
  }
  if (r.back.length) {
    const list = r.back.map((j, i) => {
      const n = r.back.length - 1 - i, past = today && j.leave < t.min;
      return `<li${past ? ' class="gone"' : ""}><div class="row"><b>${clock(j.dep)}</b><span class="mid">${clock(j.reach)}着${j.rides > 1 ? `<br>乗り換え${j.rides - 1}回` : ""}</span><span class="end">${n ? `このあと${n}本` : '<span class="stop">最後の便</span>'}</span></div></li>`;
    });
    h.push(`<div class="card"><h2>帰りの便</h2>${fold(list, r.back.length - 1, "back")}</div>`);
  }
  if (go) h.push(`<div class="card"><h2>行き方</h2>${legsHtml(go, a, b)}</div>`);
  const home = r.last || r.lastBooking;
  if (home) h.push(`<div class="card"><h2>帰り方（${r.last ? "最後の便" : "予約が必要な便"}）</h2>${legsHtml(home, b, a)}</div>`);

  const ops = [...new Set([...(go || O2 ? (go || O2).legs : []), ...(home ? home.legs : [])].map(opOf))];
  if (ops.length) h.push(`<div class="card"><h2>出かける前に、事業者の時刻表も確かめてください</h2><p>遅れ・運休・臨時の変更は、このアプリでは分かりません。</p>${ops.map((o) => `<p>${esc(o.name)}（${esc(o.feed)}）${o.tel ? `　電話 <a href="tel:${esc(o.tel)}">${esc(o.tel)}</a>` : ""}<br>${link(o.url) ? `<a href="${link(o.url)}" target="_blank" rel="noopener">公式の案内を開く</a>　` : ""}データの公開日 ${esc(o.updated)}<br><span class="check c${o.check[0]}">${CHECK[o.check[0]]}</span>${o.check[0] === 1 && o.check[2] !== "主な路線" ? `<br>比べた範囲：${esc(o.check[2])}` : ""}</p>`).join("")}</div>`);
  el.innerHTML = h.filter(Boolean).join("");
}

/** 長い一覧は、選ばれている便の近くだけを出す */
const opened = new Set();
function fold(list, at, id) {
  if (list.length <= 7 || opened.has(id)) return `<ul class="rows">${list.join("")}</ul>`;
  const s = Math.max(0, Math.min(at < 0 ? 0 : at - 1, list.length - 5));
  return `<ul class="rows">${list.slice(s, s + 5).join("")}</ul><button type="button" class="more" data-open="${id}">${list.length}本すべてを見る</button>`;
}

function alerts(r, go, date) {
  const h = [], i = T.dayIndex(date), md = date.slice(5);
  const used = [...new Set([...(go ? go.legs : []), ...(r.last || r.lastBooking ? (r.last || r.lastBooking).legs : [])].map(opOf))];
  const legs = [...(go ? go.legs : []), ...(r.last || r.lastBooking ? (r.last || r.lastBooking).legs : []), ...(!r.out.length && r.outBooking[0] ? r.outBooking[0].legs : [])];
  for (const c of D.cautions) {
    if (!c.days.includes(i) || !legs.some((l) => opOf(l) === D.ops[c.op] && (!c.route || lineOf(l).name === c.route) && (!c.at.length || c.at.some(([n, t]) => stopName(l.from) === n && clock(l.dep) === t || stopName(l.to) === n && clock(l.arr) === t)))) continue;
    const o = D.ops[c.op];
    h.push(`<div class="note strong"><h2>${esc(o.name)}の時刻に、公式の案内と合わない所があります</h2><p>${esc(c.when)}：${esc(c.text)}</p><p>${o.tel ? `電話 <a href="tel:${esc(o.tel)}">${esc(o.tel)}</a>　` : ""}<a href="${link(c.url)}" target="_blank" rel="noopener">公式の案内を開く</a></p></div>`);
  }
  const yearEnd = md >= "12-29" || md <= "01-03";
  if (yearEnd || HOLIDAYS.includes(date)) {
    const no = used.filter((o) => !o.special.includes(i));
    h.push(`<div class="note${yearEnd ? " strong" : ""}"><h2>${yearEnd ? "年末年始は、運休や時刻の変更が多い時期です" : "祝日です"}</h2><p>${yearEnd ? "必ず、下の事業者に確かめてから出かけてください。" : "祝日は、平日と違う時刻になることがあります。"}${no.length ? `${no.map((o) => esc(o.name)).join("、")}のデータには、この日の特別な指定がありません。ふだんの曜日どおりとして表示しています。` : ""}</p></div>`);
  }
  const serve = new Set();
  D.patterns.forEach((p) => { if (p[3].some((s) => D.stops[s][2] === state.from || D.stops[s][2] === state.to)) serve.add(D.routes[p[0]][0]); });
  const out = [...serve].map((k) => D.ops[k]).filter((o) => date > o.to || date < o.from);
  if (out.length) h.push(`<div class="note strong"><h2>この日の時刻表が、まだ公開されていない事業者があります</h2><p>${out.map((o) => `${esc(o.name)}（${esc(o.feed)}）`).join("、")}は、${jday(out[0].to)}までのデータしかありません。上の結果に入っていない便があるかもしれません。</p></div>`);
  return h.join("");
}

function nextDay(date, a, b) {
  for (let k = 1; k <= 7; k++) {
    const d = plus(date, k);
    if (!T.inRange(d)) return null;
    const net = T.network(d, false), x = T.pick(T.scan(net, "fwd", a, 0, 3), b), y = T.pick(T.scan(net, "rev", a, -5e8, 3), b);
    if (x && y && -y.t >= x.t) return d;
  }
  return null;
}

/* ---------- 知らせ・共有 ---------- */
function ics() {
  const r = T.roundTrip(state.date, state.from, state.to), L = r.last;
  // 日本時間のまま書き、TZID を付ける。24 時を過ぎる便は、日付が翌日になる
  const at = (m) => new Date(Date.parse(state.date + "T00:00:00Z") + m * 6e4).toISOString().replace(/[-:]|\.\d+|Z/g, "");
  const tx = (s) => s.replace(/([,;\\])/g, "\\$1");
  const body = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//hitori-kobo//kaeri-bus//JA", "BEGIN:VTIMEZONE", "TZID:Asia/Tokyo", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0900", "TZOFFSETTO:+0900", "TZNAME:JST", "END:STANDARD", "END:VTIMEZONE", "BEGIN:VEVENT", `UID:${state.date}-${state.from}-${state.to}-${L.dep}@kaeri-bus`, `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`,
    `DTSTART;TZID=Asia/Tokyo:${at(L.dep)}`, `DTEND;TZID=Asia/Tokyo:${at(L.reach)}`, `SUMMARY:${tx(`帰りの最後のバス ${clock(L.dep)} ${stopName(L.legs[0].from)}`)}`, `LOCATION:${tx(stopName(L.legs[0].from))}`,
    `DESCRIPTION:${tx(`${label(state.from)}に${clock(L.reach)}着。遅れや運休は事業者に確かめてください。`)}`, "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT30M", "DESCRIPTION:帰りの最後のバスまで30分です", "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const u = URL.createObjectURL(new Blob([body], { type: "text/calendar;charset=utf-8" })), x = document.createElement("a");
  x.href = u; x.download = "帰りの最後のバス.ics"; x.click(); setTimeout(() => URL.revokeObjectURL(u), 6e4);
}
async function share() {
  const L = T.roundTrip(state.date, state.from, state.to).last;
  const text = `${jday(state.date)} ${label(state.to)}からの帰りの最後のバスは ${clock(L.dep)}（${stopName(L.legs[0].from)} 発）。${label(state.from)}に${clock(L.reach)}着。時刻は公開データによるものです。お出かけの前に、バス会社の案内でも確かめてください。`;
  try {
    if (navigator.share) await navigator.share({ text, url: location.href });
    else { await navigator.clipboard.writeText(text + "\n" + location.href); $("msg").textContent = "送る文をコピーしました。メールなどに貼り付けてください。"; $("msg").scrollIntoView({ block: "center" }); }
  } catch { /* 共有をやめたとき */ }
}

/* ---------- 行ける所を探す ---------- */
const color = (s) => (s >= 300 ? "#0f5f5c" : s >= 180 ? "#3f8f6b" : s >= 120 ? "#c08a00" : "#c2571f");
const LEGEND = [[300, "5時間以上"], [180, "3時間以上"], [120, "2時間以上"], [60, "1時間以上"]];
const rough = (m) => (m >= 60 ? `約${Math.floor(m / 60)}時間${m % 60 >= 30 ? "半" : ""}` : `約${Math.floor(m / 10) * 10}分`);
function renderMap() {
  const msg = $("map-msg"), list = $("map-list");
  $("stays").innerHTML = STAYS.map(([v, n]) => `<button type="button" data-stay="${v}" aria-pressed="${v === state.stay}">${n}</button>`).join("");
  $("legend").innerHTML = "いられる時間：" + LEGEND.filter(([v]) => v >= state.stay || v === 60 && state.stay < 120).map(([v, n]) => `<span><i style="background:${color(v)}"></i>${n}</span>`).join("");
  $("kinds").innerHTML = KINDS.map(([n], k) => `<button type="button" data-kind="${k}" aria-pressed="${k === state.kind}">${n}</button>`).join("");
  if (state.from < 0) { msg.textContent = "乗る停留所を選んでください。"; list.innerHTML = $("map-hint").textContent = ""; $("map").style.display = $("legend").style.display = "none"; return; }
  $("map").style.display = $("legend").style.display = "";
  const t = now(), start = state.date === t.date ? t.min : 0, re = KINDS[state.kind][1];
  const home = D.places[state.from].p;
  const km = (p) => Math.hypot((p[0] - home[0]) * 111.3, (p[1] - home[1]) * 92.9);
  const all = T.reachable(state.date, state.from, start).filter((x) => !re || re.test(D.places[x.place].n));
  const ok = all.filter((x) => x.stay != null && x.stay >= state.stay).sort((x, y) => km(D.places[x.place].p) - km(D.places[y.place].p));
  msg.style.color = "var(--ink)";
  msg.textContent = `${jday(state.date)}に${label(state.from)}から${start ? "これから出て" : "出て"}、${span(state.stay)}以上いて、その日のうちに帰れる停留所は${ok.length}か所です。鉄道を使う行き方は入っていません。`;
  const few = state.kind > 0 || ok.length <= 40;
  $("map-hint").textContent = !ok.length ? "時間を短くするか、別の日を選んでみてください。" : few ? (ok.length > 40 ? "近い順に40か所を並べています。" : "近い順に並べています。") : "地図の丸を押すか、停留所の名前でしぼると、くわしく見られます。";
  list.innerHTML = (few ? ok : []).slice(0, 40).map((x) => `<li><button type="button" data-go="${x.place}"><span>${esc(D.places[x.place].n)}<small>${esc(D.places[x.place].m)}・直線で${Math.max(1, Math.round(km(D.places[x.place].p)))}km</small></span><span class="end">いられる時間 ${rough(x.stay)}<br>帰りの最後 ${clock(x.last)}ごろ</span></button></li>`).join("");
  if (!window.L) { $("map").style.display = "none"; return; }
  if (!map) {
    map = L.map("map", { preferCanvas: true });
    map.attributionControl.setPrefix('<a href="https://leafletjs.com/" target="_blank" rel="noopener">Leaflet</a>');
    L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", { maxZoom: 18, attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>' }).addTo(map);
    layer = L.layerGroup().addTo(map);
  }
  map.invalidateSize(); layer.clearLayers();
  for (const x of ok) {
    const p = D.places[x.place], box = document.createElement("div");
    box.innerHTML = `<b>${esc(p.n)}</b><br>いられる時間 ${rough(x.stay)}<br>帰りの最後 ${clock(x.last)}ごろ<br><a href="#" data-go="${x.place}">くわしく見る</a>`;
    box.querySelector("a").onclick = (e) => { e.preventDefault(); goTo(x.place); };
    L.circleMarker(p.p, { radius: 7, color: "#fff", weight: 1.5, fillColor: color(x.stay), fillOpacity: 0.95 }).bindPopup(box).addTo(layer);
  }
  L.circleMarker(home, { radius: 10, color: "#1d2b2a", weight: 4, fillColor: "#fff", fillOpacity: 1 }).bindTooltip(label(state.from), { permanent: true, direction: "top" }).addTo(layer);
  const pts = [home, ...ok.map((x) => D.places[x.place].p)];
  map.fitBounds(L.latLngBounds(pts).pad(0.08), { maxZoom: 13 });
}
function goTo(i) { state.to = i; $("to").value = label(i); view = "trip"; changed(); scrollTo({ top: 0 }); }

/* ---------- データの説明 ---------- */
function about() {
  $("about-body").innerHTML = `
  <h3>計算のしかた</h3><p>乗り換えは2回まで、乗り換えには歩く時間のほかに5分以上の余裕を見ています（事業者が待ち合わせを指定している乗り継ぎを除く）。300メートルまでの距離は歩くものとしています。乗り継ぎの便が待ってくれるとは限りません。予約が必要な便は、最後の便に数えず、分けて示しています。</p>
  <h3>入っていないもの</h3><p>JR と土佐くろしお鉄道の列車、タクシー、停留所の無い区域型の予約バスは入っていません。${D.excluded.map((x) => `${esc(x[0])}の${esc(x[1])}（${esc(x[2])}）`).join("、")}も除いています。遅れや当日の運休は分かりません。</p>
  <h3>公式の時刻表に合わせて直した所</h3>${D.fixes.map((x) => `<p>${x.date ? jday(x.date) + (x.since ? "から" : "") + "の" : ""}${esc(x.name)}：${esc(x.why)}。<a href="${link(x.url)}" target="_blank" rel="noopener">公式の時刻表</a></p>`).join("")}
  <h3>公式の時刻表と合わないまま、注意を出している所</h3>${D.cautions.map((c) => `<p>${esc(D.ops[c.op].name)}（${esc(c.when)}）：${esc(c.text)}<a href="${link(c.url)}" target="_blank" rel="noopener">公式の案内</a></p>`).join("")}
  <h3 id="checks">公式の時刻表との照合</h3><p>会社や市町村が案内している時刻表と、このアプリの時刻を比べた結果です。照合した日より後の変更は、反映されていないことがあります。</p>
  ${[2, 1, 0].map((k) => { const g = D.ops.filter((o) => o.check[0] === k); return `<p><span class="check c${k}">${CHECK[k]}</span>（${g.length}件）</p><ul class="checks">${g.map((o) => `<li>${esc(o.name)}（${esc(o.feed)}）${k ? `<br>照合した日 ${jday(o.check[1])}　比べた範囲：${esc(o.check[2])}` : ""}</li>`).join("")}</ul>`; }).join("")}
  <h3>時刻のデータ</h3><p><a href="https://gtfs-data.jp/" target="_blank" rel="noopener">GTFS データリポジトリ</a>で公開されている次の ${D.ops.length} 件（クリエイティブ・コモンズ 表示 4.0 国際）を加工して作りました。取り込んだ日：${esc(D.built)}</p>
  <table>${D.ops.map((o) => `<tr><td>${esc(o.name)}<br><a href="${link(o.page)}" target="_blank" rel="noopener">${esc(o.feed)}</a></td><td><a href="${link(o.licenseUrl)}" target="_blank" rel="noopener">${esc(o.license)}</a><br>${esc(o.from)} から ${esc(o.to)}${o.trips ? "" : "<br>この期間の運行日が入っていないため、表示されません"}</td></tr>`).join("")}</table>
  <h3>地図と市町村名</h3><p>地図は国土地理院の地理院タイルです。市町村名は「国土数値情報（行政区域データ）」（国土交通省、CC BY 4.0）を加工して付けました。地図の表示には Leaflet（BSD 2-Clause）を使っています。</p>
  <h3>記録するもの</h3><p>選んだ停留所は、この端末の中だけに残します。現在地は近くの停留所を探すときだけ使い、どこにも送りません。</p>`;
}

/* ---------- 始める ---------- */
async function start() {
  try { D = await (await fetch("data/kochi.json")).json(); }
  catch { $("msg").textContent = "時刻表を読み込めませんでした。電波のよい所で、もう一度開いてください。"; return; }
  T = new Timetable(D);
  D.places.forEach((p, i) => { p._n = hira(p.n); p._y = p.y ? hira(p.y) : p._n; p._m = hira(p.m); score[i] = 0; });
  const per = D.patterns.map(() => 0); D.trips.forEach((t) => per[t[0]]++);
  D.patterns.forEach((p, k) => new Set(p[3].map((s) => D.stops[s][2])).forEach((i) => { score[i] += per[k]; }));

  const F = combo("from", "from"); combo("to", "to");
  const q = new URLSearchParams(location.hash.slice(1)), t = now();
  let saved = ""; try { saved = localStorage.getItem("kaeri-from") || ""; } catch { /* 読めない設定のとき */ }
  state.from = decode(q.get("from") || saved); state.to = decode(q.get("to"));
  state.date = /^\d{4}-\d\d-\d\d$/.test(q.get("date") || "") ? q.get("date") : t.date;
  if (q.get("view") === "map") view = "map";
  $("from").value = label(state.from); $("to").value = label(state.to);
  $("date").min = D.base; $("date").max = plus(D.base, D.days - 1);

  $("form").addEventListener("submit", (e) => e.preventDefault());
  $("today").onclick = () => { state.date = now().date; changed(); };
  $("tomorrow").onclick = () => { state.date = plus(now().date, 1); changed(); };
  $("date").onchange = (e) => { if (e.target.value) { state.date = e.target.value; changed(); } };
  document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => { view = b.dataset.view; save(); render(); }));
  $("here").onclick = () => {
    if (!navigator.geolocation) { $("msg").textContent = "この端末では、現在地を使えません。停留所の名前で選んでください。"; return; }
    $("msg").textContent = "近くの停留所を探しています。";
    navigator.geolocation.getCurrentPosition((g) => {
      const c = [g.coords.latitude, g.coords.longitude], m = (p) => Math.hypot((p[0] - c[0]) * 111320, (p[1] - c[1]) * 92900);
      const near = D.places.map((p, i) => [m(p.p), i]).sort((x, y) => x[0] - y[0]).slice(0, 8);
      $("msg").textContent = near[0][0] > 5000 ? "近くに停留所がありません。高知県の外にいるときは、停留所の名前で選んでください。" : "";
      if (near[0][0] <= 5000) { $("from").focus(); F.show(near.map((x) => x[1]), near.map((x) => (x[0] < 1000 ? `約${Math.round(x[0] / 10) * 10}m` : `約${(x[0] / 1000).toFixed(1)}km`))); }
    }, () => { $("msg").textContent = "現在地が分かりませんでした。停留所の名前で選んでください。"; }, { timeout: 10000, maximumAge: 60000 });
  };
  $("trip").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const d = b.dataset;
    if (d.a) { state.from = +d.a; state.to = +d.b; $("from").value = label(state.from); $("to").value = label(state.to); changed(); }
    else if (d.out) { outPick = +d.out; render(); }
    else if (d.open) { opened.add(d.open); render(); }
    else if (d.date) { state.date = d.date; changed(); }
    else if (d.act === "ics") ics(); else if (d.act === "share") share(); else if (d.act === "print") print();
  });
  $("map-view").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.stay) { state.stay = +b.dataset.stay; render(); } else if (b.dataset.kind) { state.kind = +b.dataset.kind; render(); } else if (b.dataset.go) goTo(+b.dataset.go);
  });
  about(); render();
  clearInterval(timer);
  timer = setInterval(() => { if (view === "trip" && state.date === now().date && state.to >= 0 && !document.hidden) renderTrip(); }, 30000);
  if ("serviceWorker" in navigator && isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
}
start();
