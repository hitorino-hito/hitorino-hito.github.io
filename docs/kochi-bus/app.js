import { Timetable, clock, span } from "./engine.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
/** リンク先の呼び名。時刻表が載っているページと、案内だけのページを書き分ける */
const page = (u) => D.pages[u] || "公式の案内ページ";
const link = (u) => (/^https?:\/\//.test(u || "") ? esc(u) : "");
const hira = (s) => s.normalize("NFKC").replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 96)).replace(/\s+/g, "").toLowerCase();
const HOLIDAYS = ["2027-01-01", "2027-01-11", "2027-02-11", "2027-02-23", "2027-03-21", "2027-03-22"];
const KINDS = [["すべて", null], ["病院・診療所", /病院|診療所|医療センター|クリニック/], ["温泉", /温泉/], ["道の駅・市場", /道の駅|市場|市営市場|海の駅/], ["岬・浜・海岸", /岬|浜|海岸|海水浴/], ["学校", /学校|高校|大学/], ["役場・支所", /役場|市役所|支所/]];
const STAYS = [[60, "1時間以上"], [120, "2時間以上"], [180, "3時間以上"], [300, "5時間以上"]];
const FEW = 24; // 時刻表がこの行数を超えたら、選んだ便と最終便の近くだけを出す
/** 「|」の所でだけ改行する（文節の改行に対応していないブラウザーのため） */
const ph = (s) => s.replaceAll("|", "<wbr>");
/** 停留所の名称。片仮名から漢字に変わる所と「・」の後で改行してよいことにする */
const nm = (s) => esc(s).replace(/([ぁ-んァ-ヶー])(?=[一-龠])|(・)|([一-龠])(?=[ァ-ヶー]{4})/g, "$1$2$3<wbr>");
const SIGHTS = /温泉|道の駅|海の駅|市場|岬|桂浜|海水浴|海岸|動物|水族|美術館|博物館|文学館|記念館|高知城|城跡|展望|灯台|洞/;
/** 候補の中で先に出す停留所。観光地と駅は、名称に同じ文字がある停留所より多く調べられるため */
const NOTED = new RegExp(SIGHTS.source + "|駅$|駅前$");
const SORTS = ["観光地・温泉・市場を優先", "近い順", "滞在可能時間の長い順"];
const NEAREST = 30; // 行き先の一覧に、はじめに出す数

/** 使う状況。go＝これから出かける、back＝外出先から帰る、空＝まだ選んでいない */
let mode = "";
/** 欄の名前。どちらの状況でも state.from は帰り着く所、state.to は帰りの便に乗る所なので、状況を切り替えても帰りの向きは変わらない */
const NAMES = { go: { from: "出発地", to: "行き先" }, back: { from: "帰り着く停留所", to: "乗車する停留所" } };
let T, D, view = "trip", outPick = null, backPick = null, timer, map, layer, shown = "", more = false, located = "", restored = false;
const state = { from: -1, to: -1, date: "", stay: 120, kind: 0, sort: 0 };

/** 日本時間の今。端末の時間帯に関係なく同じになる */
function now() {
  const t = new Date(Date.now() + 9 * 36e5);
  return { date: t.toISOString().slice(0, 10), min: t.getUTCHours() * 60 + t.getUTCMinutes() };
}
const plus = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const youbi = (d) => "日月火水木金土"[d.getUTCDay()];
const md = (iso) => `${+iso.slice(5, 7)}月${+iso.slice(8)}日`;
/** 今年でない日付には、年も書く */
const jday = (iso) => { const d = new Date(iso + "T00:00:00Z"); return `${iso.slice(0, 4) === now().date.slice(0, 4) ? "" : iso.slice(0, 4) + "年"}${md(iso)}（${youbi(d)}）`; };
const ymd = (iso) => { const [y, m, d] = iso.split("-"); return `${y}年${+m}月${+d}日`; };

/* ---------- 停留所を選ぶ ---------- */
const score = [];
function search(q, n = 30) {
  q = hira(q);
  if (!q) return [];
  const hit = [];
  D.places.forEach((p, i) => {
    const n = p._n, y = p._y;
    let s = n === q ? 0 : n.startsWith(q) || y.startsWith(q) ? 1 : n.includes(q) || y.includes(q) ? 2 : (p._m + n).includes(q) ? 3 : -1;
    if (s >= 0) hit.push([s * 1e6 - (NOTED.test(p.n) ? 5e5 : y === q ? 2.5e5 : 0) - score[i], i]);
  });
  return hit.sort((a, b) => a[0] - b[0]).slice(0, n).map((x) => x[1]);
}
const label = (i) => (D.places[i] ? D.places[i].n : "");
/** 同じ市町村に同じ名称の停留所が 2 か所以上あるとき、見分けるために添える路線名（公開データで、そこに停車する便がいちばん多い路線） */
function lineName(i) {
  const n = new Map(); D.patterns.forEach((p, k) => { if (p[3].some((s) => D.stops[s][2] === i)) n.set(D.routes[p[0]][1], (n.get(D.routes[p[0]][1]) || 0) + per[k]); });
  const x = [...n].sort((a, b) => b[1] - a[1]); return x.length ? x[0][0] + (x.length > 1 ? "など" : "") : "";
}
/** 公開データに市町村名の無い停留所に、市町村名の代わりに添える事業者名と路線名 */
function runner(i) {
  const q = D.patterns.find((p) => p[3].some((s) => D.stops[s][2] === i)), o = q ? D.ops[D.routes[q[0]][0]].name : "", n = lineName(i);
  return n.startsWith(o) ? n : `${o} ${n}`;
}
let per = [], alike = new Map(); // per：停車の並びごとの便の数、alike：同じ名称の停留所の番号
function prepare() {
  D.places.forEach((p, i) => { p._n = hira(p.n); p._y = p.y ? hira(p.y) : p._n; p._m = hira(p.m); score[i] = 0; });
  per = D.patterns.map(() => 0); D.trips.forEach((t) => per[t[0]]++);
  D.patterns.forEach((p, k) => new Set(p[3].map((s) => D.stops[s][2])).forEach((i) => { score[i] += per[k]; }));
  alike = new Map(); D.places.forEach((p, i) => alike.set(p._n, [...(alike.get(p._n) || []), i]));
  D.places.forEach((p, i) => { p._x = p.m ? (alike.get(p._n).some((k) => k !== i && D.places[k].m === p.m) ? lineName(i) : "") : runner(i); });
}
/** 候補と一覧に出す市町村名。同じ市町村に同じ名称があるときは、路線名を添える */
const town = (i) => [D.places[i].m, D.places[i]._x].filter(Boolean).join("、");
/** 結果の見出しと共有の文に出す名称。どの停留所にも、市町村名を添える */
const full = (i) => label(i) + (D.places[i] ? `（${town(i)}）` : "");
/** 見出しのほかの文に出す名称。同じ名称の停留所がほかにもあるときだけ、市町村名を添える */
const brief = (i) => (D.places[i] && alike.get(D.places[i]._n).length > 1 ? full(i) : label(i));
/** 入力した文字と、名称かよみがなが同じ停留所が 1 か所だけのとき、その停留所。無いとき、2 か所以上あるとき、同じ文字で始まる停留所がほかの市町村にもあるときは -1 */
const only = (q) => {
  const k = hira(q), x = D.places.flatMap((p, i) => (p._n === k || p._y === k ? [i] : []));
  return x.length === 1 && !D.places.some((p) => p.m !== D.places[x[0]].m && (p._n.startsWith(k) || p._y.startsWith(k))) ? x[0] : -1;
};

let pressing = false;
addEventListener("pointerdown", () => { pressing = true; }, true);
for (const e of ["pointerup", "pointercancel"]) addEventListener(e, () => { pressing = false; }, true);

function combo(id, key) {
  const input = $(id), list = $(id + "-list");
  let items = [], at = -1, near = false;
  const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); at = -1; };
  const choose = (i) => { state[key] = i; if (key === "from") restored = false; input.value = label(i); located = near ? key : located === key ? "" : located; close(); changed(); };
  const show = (ids, extra) => {
    items = ids; at = -1; near = !!extra;
    list.innerHTML = ids.length ? ids.map((i, k) => `<li role="option" id="${id}-o${k}" aria-selected="false" data-i="${i}"><span>${esc(D.places[i].n)}</span><small>${esc(extra ? (D.places[i]._x ? `${extra[k]}、${D.places[i]._x}` : extra[k]) : town(i))}</small></li>`).join("") : `<li class="none">一致する停留所はありません。名称の一部（ひらがな可）を入力してください。</li>`;
    list.hidden = false; input.setAttribute("aria-expanded", "true");
  };
  // 文字を変えたら、前の停留所の結果を消す。欄が空になったときは、はじめの画面に戻す
  input.addEventListener("input", () => { state[key] = -1; if (key === "from") restored = false; if (located === key) located = ""; if (!input.value.trim()) { close(); changed(); return; } clear(); show(search(input.value)); });
  input.addEventListener("focus", () => input.select());
  input.addEventListener("keydown", (e) => {
    if (list.hidden || e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); if (!items.length) return;
      at = (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      [...list.children].forEach((li, k) => { li.setAttribute("aria-selected", k === at); if (k === at) { li.scrollIntoView({ block: "nearest" }); input.setAttribute("aria-activedescendant", li.id); } });
    } else if (e.key === "Enter") {
      // 候補を選んでいないときは、当てはまる停留所が 1 か所だけのときに限って決める
      e.preventDefault(); const k = at >= 0 ? items[at] : items.length === 1 ? items[0] : near ? -1 : only(input.value);
      if (k >= 0) choose(k); else if (items.length && !near) { close(); render(); }
    }
    else if (e.key === "Escape") close();
  });
  list.addEventListener("mousedown", (e) => { const li = e.target.closest("[data-i]"); if (li) { e.preventDefault(); choose(+li.dataset.i); } });
  input.addEventListener("blur", () => setTimeout(function end() {
    if (pressing) return void setTimeout(end, 50);
    if (document.activeElement === input) return;
    close();
    if (state[key] >= 0 || !input.value.trim()) return;
    only(input.value) >= 0 ? choose(only(input.value)) : render();
  }, 150));
  return { show };
}

/* ---------- 画面の状態 ---------- */
const code = (i) => { const p = D.places[i]; const same = D.places.map((q, k) => [q, k]).filter(([q]) => q.n === p.n && q.m === p.m).map((x) => x[1]); return [p.n, p.m, ...(same.length > 1 ? [same.indexOf(i)] : [])].join("~"); };
/** アドレスに書いた停留所。同じ名称が 2 か所以上あり、どれかを書いていないときは、決めない */
const decode = (s) => { const [n, m, k] = (s || "").split("~"), x = D.places.map((q, i) => [q, i]).filter(([q]) => q.n === n && (!m || q.m === m)).map((x) => x[1]); return x.length > 1 && !k ? -1 : x[+k || 0] ?? -1; };

function save() {
  const p = new URLSearchParams();
  if (state.from >= 0) p.set("from", code(state.from));
  if (state.to >= 0) p.set("to", code(state.to));
  p.set("date", state.date);
  if (view === "map") p.set("view", "map"); else if (mode) p.set("mode", mode);
  history.replaceState(null, "", "#" + p);
  if (state.from >= 0) try { localStorage.setItem("kaeri-from", code(state.from)); } catch { /* 保存できない設定のときは何もしない */ }
}

function changed() { outPick = backPick = null; kept.out = kept.back = null; more = false; opened.clear(); save(); render(); }

let fault = false; // 入力の誤りや、停留所の選び直しを示しているか
/** 欄に、停留所に決まっていない文字があるか */
const typing = () => ["from", "to"].some((k) => state[k] < 0 && $(k).value.trim() && !$(k + "-box").hidden);
/** 停留所の入力の途中で、前の結果を消す */
function clear() { made = null; draw(""); $("map-view").hidden = true; if (!fault) $("msg").textContent = ""; }
function render() {
  const t = now(), next = plus(t.date, 1);
  $("today").setAttribute("aria-pressed", state.date === t.date);
  $("tomorrow").setAttribute("aria-pressed", state.date === next);
  $("day").classList.toggle("on", state.date !== t.date && state.date !== next);
  $("date").value = state.date; for (const k of ["from", "to"]) $(k).classList.toggle("long", $(k).value.length > (innerWidth < 375 ? 8 : 9));
  $("date-text").textContent = $("day").classList.contains("on") ? jday(state.date) : "日付指定";
  document.body.dataset.view = view;
  const names = NAMES[view === "map" ? "go" : mode || "go"], wait = view === "trip" && !mode, back = view === "trip" && mode === "back";
  for (const k of ["from", "to"]) { document.querySelector(`label[for=${k}]`).textContent = names[k]; $(k + "-list").setAttribute("aria-label", names[k] + "の候補"); }
  // 外出先から帰るときは、乗車する停留所を左に置く
  const first = $(back ? "to-box" : "from-box"), second = $(back ? "from-box" : "to-box");
  if (first.nextElementSibling !== second) first.after(second);
  const tools = document.querySelector(".tools");
  if (first.previousElementSibling !== tools) tools.after(first, second);
  document.querySelector("[data-here=from]").hidden = back; document.querySelector("[data-here=to]").hidden = !back;
  $("modes").hidden = view !== "trip"; $("modes-head").hidden = !wait; document.querySelectorAll("#modes button").forEach((x) => x.setAttribute("aria-pressed", x.dataset.mode === mode));
  $("from-box").hidden = tools.hidden = wait;
  $("trip").hidden = view !== "trip"; $("to-box").hidden = view !== "trip" || wait; $("map-view").hidden = $("map-tools").hidden = view !== "map";
  document.querySelectorAll("nav button").forEach((b) => (b.dataset.view === view ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
  const open = (key, id) => state[key] < 0 && $(id).value.trim();
  let m = "", pick = null;
  const unset = (key, id, what) => {
    const q = hira($(id).value), same = alike.get(q) || [], hits = search($(id).value), top = search($(id).value, Infinity).filter((i) => D.places[i]._n.startsWith(q) || D.places[i]._y.startsWith(q));
    // 同じ名称の停留所と、同じ文字で始まる停留所のある市町村ごとの 1 か所は、必ず候補に入れる
    const must = [...hits.filter((i) => same.includes(i)), ...top.filter((i, k) => top.findIndex((x) => D.places[x].m === D.places[i].m) === k)];
    pick = { key, id, hits: [...new Set([...must, ...hits])].slice(0, Math.max(8, new Set(must).size)) };
    return pick.hits.length ? `${what}を、次の候補から選択してください。` : `${what}「${$(id).value.trim()}」に一致する停留所はありません。名称の一部（ひらがな可）を入力してください。`;
  };
  if (wait) m = "";
  else if (!T.inRange(state.date)) m = `${jday(D.base)}から${jday(plus(D.base, D.days - 1))}までの日付を指定してください。`;
  else if (open("from", "from")) m = unset("from", "from", names.from);
  else if (view === "trip" && open("to", "to")) m = unset("to", "to", names.to);
  else if (state.from >= 0 && state.from === state.to && view === "trip") m = `${back ? `${names.to}と${names.from}` : `${names.from}と${names.to}`}に、同じ停留所が指定されています。`;
  $("msg").textContent = m; fault = !!m;
  for (const id of ["from", "to"]) pick?.id === id ? $(id).setAttribute("aria-invalid", "true") : $(id).removeAttribute("aria-invalid");
  if (m) {
    draw(pick?.hits.length ? `<ul class="picks">${pick.hits.map((i) => `<li><button type="button" data-key="${pick.key}" data-pick="${i}"><b>${nm(label(i))}</b><span>${esc(town(i))}</span></button></li>`).join("")}</ul>` : "");
    made = null; $("trip").hidden = false; $("map-view").hidden = true; return;
  }
  view === "map" ? renderMap() : renderTrip();
}
/** 中身が変わったときだけ書き換える（30 秒ごとの更新で、押している所や選んでいる所を失わないため） */
function draw(html) { if (html !== shown) { shown = html; $("trip").innerHTML = html; } }

/* ---------- 帰りの便を調べる ---------- */
const opOf = (leg) => D.ops[D.routes[D.patterns[D.trips[leg.trip][0]][0]][0]];
const lineOf = (leg) => {
  const p = D.patterns[D.trips[leg.trip][0]], r = D.routes[p[0]];
  return { name: r[1], code: p[1], head: p[2].replace(/[（(].*?[）)]$/, ""), type: r[2] };
};
const CHECK = ["公式の時刻表と照合していません", "公式の時刻表と照合したのは、一部の便だけです", "公式の時刻表と、全路線を照合しました"];
/** 事業者の便全体について、照合の状態を書く。一致しない便が残っているときは、照合済みとだけは書かない */
const checkText = (o) => CHECK[o.check[0]] + (o.check[0] && D.cautions.some((c) => D.ops[c.op] === o && !isStop(c)) ? "（一致しない便があります）" : "");
/** 全体を照合しても残っている、一致しない便 */
const differ = (o) => { const x = o.check[0] ? D.cautions.filter((c) => D.ops[c.op] === o && !isStop(c)) : []; return x.length ? `<p>一致しない便</p><ul class="checks">${x.map((c) => `<li>${esc([c.route, c.when].filter(Boolean).join("："))}</li>`).join("")}</ul>` : ""; };
/** 検索結果の画面での書き方。表に出ている便の分は▲で示すので、ほかの便にもあることだけを知らせる */
const others = (o, r, date) => { const js = [...r.out, ...r.back, ...r.outBooking, ...r.backBooking, ...r.heldOut, ...r.heldBack]; return o.check[0] && D.cautions.some((c) => D.ops[c.op] === o && c.days.length && !isStop(c) && !js.some((j) => cautionsOf(j, date).includes(c))) ? `<p>検索結果に表示していない便の一部は、公式の時刻表と時刻が一致しません。<button type="button" class="link" data-act="checks"><u>一致しない便の一覧</u></button></p>` : ""; };
/** 便 j に当たる注意 */
const cautionsOf = (j, date) => (j ? cautioned({ last: j, out: [], outBooking: [] }, null, date) : []);
/** 乗る停留所の発車と、降りる停留所の到着の時刻が、公式の時刻表と一致することを確かめた便か。注意のある便と、年末年始・運行の指定が無い祝日は、照合済みとしない */
const verified = (j, date) => !isYearEnd(date) && !cautionsOf(j, date).length && j.legs.every((l) => {
  const o = opOf(l), k = D.checkedRuns?.[l.trip];
  return (!HOLIDAYS.includes(date) || o.special.includes(T.dayIndex(date))) && (o.check[0] === 2 || (k && k[0].includes(l.k0) && k[1].includes(l.k1)));
});
/** 照合していない便か。注意のある便は、注意の文で知らせる。年末年始の運行は照合していないため、通常の時刻を照合した事業者の便も含める */
const unproved = (j, date) => !verified(j, date) && !cautionsOf(j, date).length;
/** 照合していない相手。年末年始は、通常の時刻表ではなく、年末年始の案内 */
const source = (date) => (isYearEnd(date) ? "公式の年末年始の案内" : "公式の時刻表");
/** 乗る停留所の発車の時刻が公式の時刻表と一致しないとき、公式の時刻（分）。一致しているか、分からないときは null */
const realDep = (j, date) => { for (const c of cautionsOf(j, date)) { const l = j.legs[0], x = !isStop(c) && hits(c, l).includes("発車") && c.at.find(([n, m, v]) => /^\d+:\d+$/.test(v || "") && stopName(l.from) === n && clock(l.dep) === m); if (x) { const [h, m] = x[2].split(":").map(Number); return h * 60 + m; } } return null; };
/** 停留所を発車する時刻。公式の時刻が分かるときは、公式の時刻 */
const depOf = (j, date) => realDep(j, date) ?? j.dep;
/** この日の時刻表が未公開（またはデータの期間の外）の事業者。停留所 a・b を渡すと、そこを通るものと、時刻表がある最後の週の同じ曜日に a と b の間の便で使うものに絞る */
const missMemo = new Map();
function missing(date, a = -1, b = -1) {
  const key = [date, a, b].join(); if (missMemo.has(key)) return missMemo.get(key);
  let out = D.ops.filter((o) => date > o.to || date < o.from);
  if (out.length && a >= 0) {
    const x = new Set();
    D.patterns.forEach((p) => { if (p[3].some((s) => D.stops[s][2] === a || D.stops[s][2] === b)) x.add(D.ops[D.routes[p[0]][0]]); });
    for (const to of new Set(out.filter((o) => date > o.to).map((o) => o.to))) {
      let d = to; while (new Date(d + "T00:00:00Z").getUTCDay() !== new Date(date + "T00:00:00Z").getUTCDay()) d = plus(d, -1);
      if (T.inRange(d)) for (const k of [T.options(d, a, b, true), T.options(d, b, a, true)]) k.forEach((j) => j.legs.forEach((l) => x.add(opOf(l))));
    }
    out = out.filter((o) => x.has(o));
  }
  missMemo.set(key, out); return out;
}
const missNote = (out) => `<div class="note strong"><h2>${ph("この日の時刻表が|未公開の事業者が|あります")}</h2>${[...new Set(out.map((o) => o.to))].sort().map((to) => `<p>${out.filter((o) => o.to === to).map((o) => `${esc(o.name)}（${esc(o.feed)}）`).join("、")}のデータは、${jday(to)}までです。</p>`).join("")}<p>この日に運行する便の一部が、検索結果に含まれていない可能性があります。</p></div>`;
const mins = (v) => { const [h, m] = v.split(":").map(Number); return h * 60 + m; };
/** 便の全体が公式の時刻表と同じ分だけ（5 分以上）ずれている期間は、読み込んだ時刻表を公式の時刻に直す（データのファイルは変えない）。
 *  公式の表に時刻の無い途中の停留所は、同じ分だけずらした目安とする */
function amend(d) {
  const real = (v) => /^\d+:\d+$/.test(v || "");
  d.cautions = d.cautions.filter((c) => {
    const at = c.at.filter(([, , v]) => real(v)), k = at.length > 1 ? mins(at[0][2]) - mins(at[0][1]) : 0;
    if (Math.abs(k) < 5 || at.some(([, m, v]) => mins(v) - mins(m) !== k)) return true;
    const name = (x) => d.places[d.stops[x][2]].n, days = new Set(c.days); let done = 0;
    d.trips.slice().forEach((t, i) => {
      const q = d.patterns[t[0]], run = d.services[t[1]];
      if (d.routes[q[0]][0] !== c.op || name(q[3][0]) !== at[0][0] || clock(t[2]) !== at[0][1] || ![...days].some((n) => run[n] === "1")) return;
      const known = q[3].flatMap((x, n) => (at.some(([m]) => m === name(x)) ? [n] : [])), copy = [...q];
      copy[7] = q[3].map((_, n) => (known.includes(n) ? "0" : "1")).join("");
      const part = (keep) => d.services.push([...run].map((x, n) => (days.has(n) === keep ? x : "0")).join("")) - 1;
      d.trips[i] = [t[0], part(false), t[2], t[3]];
      const n = d.trips.push([d.patterns.push(copy) - 1, part(true), t[2] + k, t[3]]) - 1;
      d.checkedRuns[n] = [known, known]; (d.moved ||= {})[n] = `公式の時刻表の${at[0][2]}発に直しています（公開データでは${at[0][1]}発）`; done++;
    });
    if (!done) return true;
    d.fixes.push({ name: `${d.ops[c.op].name}（${d.ops[c.op].feed}）`, date: plus(d.base, c.days[0]), since: true, why: `公式の時刻表で、${at[0][0]}${at[0][1]}発の便が${at[0][2]}発に変わるため、${at[0][2]}発に直した。公式の時刻表に時刻の無い途中の停留所は、同じ分だけずらした目安`, url: c.url });
    return false;
  });
  return d;
}
/** 公式の時刻に直した便を使う行き方に添える文 */
const movedText = (j) => (j ? j.legs : []).filter((l) => D.moved?.[l.trip]).map((l) => `${opOf(l).feed}の時刻は、${D.moved[l.trip]}。`).join("");
/** 事業者がデータに「目安」と書いた時刻を含む便か */
const approxOf = (j) => j.legs.some((l) => { const x = D.patterns[D.trips[l.trip][0]][7]; return x && (+x[l.k0] || +x[l.k1]); });
/** 便の時刻のすぐ下に書く、照合の状態 */
const proof = (j, date, who, tel1) => {
  if (verified(j, date)) return `<p class="proof ok">${who}の時刻は、公式の時刻表と一致しています${approxOf(j) ? "（目安の時刻を含みます）" : ""}</p>`;
  if (!unproved(j, date)) return "";
  const o = j.legs.map(opOf).find((x) => x.tel);
  return `<p class="proof ka"><span class="chk c0">${ph(`${who}の時刻は、|${source(date)}と|照合していません`)}</span></p>${tel1 ? `<p class="ask">${ask(o || opOf(j.legs[0]), true)}</p>` : ""}`;
};
/** 問い合わせ先。電話が何のためのものかを書く */
const ask = (o, name) => (o.tel ? `<span class="ib">時刻の問い合わせ${name ? `（${short(o)}）` : ""}：</span>${tel(o.tel)}` : name ? `<span class="ib">時刻は、${short(o)}にご確認ください。</span>` : "");
const vehicle = (t) => (t === 0 ? "路面電車" : t === 4 ? "船" : t === 1501 ? "乗合タクシー" : "バス");
const stopName = (s) => D.places[D.stops[s][2]].n;
const short = (o) => esc(o.name.replace(/株式会社|有限会社/g, ""));
const tel = (n) => `<a class="nb" href="tel:${esc(n)}">${esc(n)}</a>`;
/** 大きく出す時刻。「翌」だけを小さくする */
const fig = (m) => clock(m).replace("翌", "<small>翌</small>");
const idOf = (j) => [sameOf(j), ...j.legs.map((l) => l.trip)].join("-"); // 同じ時刻でも、乗車する停留所か便が違えば別の行き方
/** 時刻・乗車する停留所・予約の要否が同じ行き方は、表では 1 つにまとめる */
const sameOf = (j) => `${j.leave}-${j.reach}-${j.rides}-${j.legs[0].from}-${j.booking ? 2 : 0}`;

function legsHtml(j, a, b) {
  const i0 = T.dayIndex(state.date), real = (l, way) => { for (const c of D.cautions) if (c.days.includes(i0) && hits(c, l).includes(way)) { const x = c.at.find(([n, t, v]) => v && stopName(way === "発車" ? l.from : l.to) === n && clock(way === "発車" ? l.dep : l.arr) === t); if (x) return `<span class="line diff">公式の時刻表では${x[2]}${way === "発車" ? "発" : "着"}</span>`; } return ""; };
  const h = [];
  if (j.walkIn) h.push(`<li class="walk">${esc(label(a))}から徒歩（約${j.walkIn}分）</li>`);
  j.legs.forEach((l, i) => {
    const n = lineOf(l), o = opOf(l), s = D.stops[l.from], approx = D.patterns[D.trips[l.trip][0]][7];
    h.push(`<li><b>${real(l, "発車") && OFF}${clock(l.dep)}</b><div><span class="flow"><span>${esc(stopName(l.from))} 発</span><a class="noprint nb" href="https://maps.gsi.go.jp/#18/${s[0]}/${s[1]}/&base=pale&ls=pale&disp=1&vs=c1g1j0h0k0l0u0t0z0r0s0m0f1" target="_blank" rel="noopener">停留所の地図</a></span>
      <span class="line"><span class="flow"><span>${esc(vehicle(n.type))}：${esc([n.code, n.name].filter(Boolean).join(" "))}</span>${n.head ? `<span>${esc(n.head)}行き</span>` : ""}</span>${esc(o.name)}${approx && +approx[l.k0] ? "<br>※この停留所の時刻は目安です" : ""}${D.moved?.[l.trip] ? `<br>※${D.moved[l.trip]}` : ""}</span>${real(l, "発車")}</div></li>`);
    const next = j.legs[i + 1];
    if (next) {
      const w = l.to === next.from ? 0 : (T.near[l.to].find((x) => x[0] === next.from) || [0, 0])[1];
      h.push(`<li><b>${real(l, "到着") && OFF}${clock(l.arr)}</b><div>${esc(stopName(l.to))} 着（乗り換え）<span class="line">${approx && +approx[l.k1] ? "※この停留所の時刻は目安です。" : ""}${w ? `${stopName(l.to) === stopName(next.from) ? "同じ名称の別の停留所" : esc(stopName(next.from))}まで徒歩（約${w}分）。` : ""}乗り換え時間 ${span(next.dep - l.arr)}</span>${real(l, "到着")}</div></li>`);
    }
  });
  const e = j.legs.at(-1);
  h.push(`<li><b>${real(e, "到着") && OFF}${clock(e.arr)}</b><div>${esc(stopName(e.to))} 着${+(D.patterns[D.trips[e.trip][0]][7] || "")[e.k1] ? `<span class="line">※この停留所の時刻は目安です</span>` : ""}${real(e, "到着")}</div></li>`);
  if (j.walkOut) h.push(`<li class="walk">${esc(label(b))}まで徒歩（約${j.walkOut}分）</li>`);
  return `<ol class="legs">${h.join("")}</ol>`;
}

/** 電話で伝えるときのための、停留所のよみがな。データに無いものは書かない */
const yomi = (...ids) => { const x = ids.filter((i) => D.places[i].y && hira(D.places[i].y) !== hira(D.places[i].n)); return x.length ? `<p class="sub">よみがな：${x.map((i, k) => `<span class="ib">${esc(label(i))}</span><span class="ib">（${esc(D.places[i].y)}）${k < x.length - 1 ? "、" : ""}</span>`).join("")}</p>` : ""; };
/** 予約の電話が休みの日か（データの受付時間の説明による） */
const phoneOff = (r, d) => (/1月1～3日|1\/1～1\/3/.test(r.msg) && d.slice(5) >= "01-01" && d.slice(5) <= "01-03") || (/日曜日/.test(r.msg) && new Date(d + "T00:00:00Z").getUTCDay() === 0) || (/祝日/.test(r.msg) && HOLIDAYS.includes(d));
/** 締め切りの日に電話が休みのとき、電話できる最後の日を書く */
function callBy(r, d) {
  if (!phoneOff(r, d)) return "";
  const t = now(), end = r.msg.match(/～(\d+):(\d+)/); let k = d;
  while (phoneOff(r, k)) k = plus(k, -1);
  return k > t.date || (k === t.date && (!end || t.min <= +end[1] * 60 + +end[2])) ? `締め切りの日は、電話の受付が休みです。${jday(k)}の受付時間内に、お電話ください。` : "締め切りまでの間、電話の受付は休みです。予約の方法は、運行する事業者にご確認ください。";
}
/** 予約が必要な便の時刻・締め切りの日時・予約の電話。list は [行き・帰り, 便] の並び */
function bookingHtml(list, date, done, tail = "") {
  const phones = new Map(), t = now(), asks = new Set(), rows = list.map(([way, j]) => {
    const due = new Set(), calls = new Set(), many = j.legs.length > 1, parts = [], split = new Set(j.legs.filter((l) => T.needsBooking(l)).map((l) => T.bookingRule(l)?.tel)).size > 1;
    for (const l of j.legs) {
      if (!T.needsBooking(l)) continue;
      const r = T.bookingRule(l), n = lineOf(l), o = opOf(l);
      if (many) parts.push(`<p>予約が必要な区間：<span class="ib"><b class="leg">${esc(stopName(l.from))} ${clock(l.dep)}発</b> → </span><span class="ib">${esc(stopName(l.to))} ${clock(l.arr)}着</span><span class="ib">（${esc(vehicle(n.type))}：${esc(o.feed)}）</span>${split && r?.tel ? `<br><span class="ib">この区間の予約の電話：${tel(r.tel)}</span>` : ""}</p>`);
      if (!r) { due.add("公開データに記載がありません"); asks.add(o); continue; }
      const at = l.dep - r.min;
      const day = r.type === 2 ? plus(date, -r.day) : at < 0 ? plus(date, -1) : date, call = !done && callBy(r, day); if (call) calls.add(call);
      due.add(r.type === 2 ? `${jday(plus(date, -r.day))}${esc(r.time)}` : `${jday(at < 0 ? plus(date, -1) : date)}${clock(at < 0 ? at + 1440 : at)}（${many ? `${esc(stopName(l.from))}の` : ""}発車の${span(r.min)}前）`);
      phones.set(r.tel, [[...new Set([...(phones.get(r.tel)?.[0] || []), way.replace("の最終便", "")])], /受付時間/.test(r.msg) ? r.msg.split("。")[0].replace(/^受付時間：/, "").replace(/、ただし(.+)を除く$/, "（$1は休み）").replace("1月1～3日", "1月1日～3日").replace("1/1～1/3", "1月1日～3日") : ""]);
    }
    const over = done && date === t.date && depOf(j, date) < t.min;
    return `<p class="flow"><span>${way}：<b>${clock(j.dep)}</b>発${over ? "（発車済み）" : ""}</span><span>${clock(j.reach)}着</span></p>${j === list.at(-1)[1] ? tail : ""}${j.walkIn ? `<p>${way.replace("の最終便", "")}の便に乗車する停留所は${esc(stopName(j.legs[0].from))}です（徒歩約${j.walkIn}分）。</p>` : ""}${parts.join("")}${due.size ? `<p class="due">予約の締め切り：<span class="ib">${[...due].join("、")}${done && !over ? "（受付終了）" : ""}</span></p>` : ""}${[...calls].map((x) => `<p class="due">${x}</p>`).join("")}`;
  });
  return `<div class="booking${done ? " done" : ""}">${rows.join("")}${[...phones].map(([n, [w, m]]) => `<p><span class="ib">${phones.size > 1 ? `${w.join("・")}の予約の電話` : "予約の電話"}：${tel(n)}</span>${m ? `<br>受付時間：${m.split(/(?=（)/).map((x) => `<span class="ib">${esc(x)}</span>`).join("")}` : ""}</p>`).join("")}${asks.size || !phones.size ? `<p>予約の方法と締め切りは、運行する事業者にご確認ください。</p>${[...asks].filter((o) => o.tel).map((o) => `<p>${short(o)}の電話：${tel(o.tel)}</p>`).join("")}` : ""}</div>`;
}

/** 公式の時刻表と一致しない時刻に付ける印 */
const OFF = `<span class="chk tri off" role="img" aria-label="公式の時刻表と一致しない時刻"></span>`;
const BOOK = "予約が必要";
/** 行きと帰りの便を、1 時間ごとに並べた表 */
function timetable(r, go, need, today, t, A, B, stop, path, back, backPath, told) {
  const L = r.last, K = r.lastBooking, stayOf = (j) => T.stay(j, L) ?? T.stay(j, K);
  const order = (x, y) => x.dep - y.dep || x.reach - y.reach;
  const source1 = source(state.date);
  const outs = [...r.out, ...r.outBooking, ...r.heldOut].sort(order), backs = [...r.back, ...r.backBooking, ...r.heldBack].sort(order), all = [...outs, ...backs];
  if (!all.length) return "";
  const hour = (j) => Math.floor(j.dep / 60), mm = (j) => `<b>${String(j.dep % 60).padStart(2, "0")}${mark(j, "発車")}</b>`, past = (j) => today && depOf(j, state.date) < t.min,
    ended = (j) => j.booking && !past(j) && r.shut(j), book = (j) => (ended(j) ? "受付終了" : BOOK),
    late = (j) => today && !past(j) && goBy(j, state.date) < t.min; // ended：予約の受付が終わった便、 late：発車の前だが、乗車する停留所まで歩くと間に合わない便
  // 公式の時刻表と一致しない時刻の下に、公式の時刻を書く
  const ends = (j) => cautionsOf(j, state.date).filter((c) => !isStop(c)).flatMap((c) => [["発車", j.legs[0], "from", "dep"], ["到着", j.legs.at(-1), "to", "arr"]].filter(([w, l]) => hits(c, l).includes(w)).map(([w, l, s, t]) => { const x = c.at.find(([n, m, v]) => v && stopName(l[s]) === n && clock(l[t]) === m); return { w, text: `<small class="diff">${x ? `公式${x[2]}${w === "発車" ? "発" : "着"}` : "要確認"}</small>` }; }));
  const off = (j) => ends(j).length > 0, mark = (j, w) => (ends(j).some((x) => x.w === w) ? OFF : "");
  // 照合していない便。すべての便がそうであるときは、1 つの文で知らせるので、便ごとの印は付けない
  const un = stop ? [] : all.filter((j) => unproved(j, state.date)), un1 = (j) => un.length < all.length && un.includes(j);
  const name = (h) => (h >= 24 ? "翌" + (h - 24) : h), board = (j, i) => { const n = stopName(j.legs[0].from); return n === D.places[i].n ? "" : `<small class="at">${nm(n)} <span class="nb">発</span></small>`; }, reach = (j) => `<span class="nb"><span class="t">${outs.includes(j) ? "" : mark(j, "到着")}${clock(j.reach)}</span><u>着</u>${outs.includes(j) ? mark(j, "到着") : ""}</span>${[...new Set(ends(j).map((x) => x.text))].join("")}${un1(j) ? `<small class="diff"><span class="chk c0"></span>未照合</small>` : ""}${j.rides > 1 ? `<small>乗り換え${j.rides - 1}回</small>` : ""}${board(j, outs.includes(j) ? state.from : state.to)}`;
  const lo = Math.min(...all.map(hour)), hi = Math.max(...all.map(hour)), rows = [];
  for (let h = lo; h <= hi; h++) rows.push({ h, o: outs.filter((j) => hour(j) === h), c: backs.filter((j) => hour(j) === h) });
  const lines = rows.reduce((n, x) => n + Math.max(x.o.length, x.c.length), 0), g = go ? hour(go) : hour((back ? backs : [...all].sort(order)).find((j) => !past(j)) || L || all[0]);
  const near = (x) => (x.h >= g && x.h <= g + 1) || (L && x.h === hour(L)) || (K && x.h === hour(K));
  const gone = (x) => [...x.o, ...x.c].length > 0 && [...x.o, ...x.c].every(past), alive = rows.some((x) => (x.o.length || x.c.length) && !gone(x));
  const show = opened.has("table") ? () => true : (x) => x.c.some((j) => idOf(j) === backPick) || (lines <= FEW || near(x)) && !(alive && gone(x) && x.h !== g);
  const LATE = "発車に<br>間に合わない<br>おそれ";
  const cellO = (j) => {
    const s = stayOf(j), p = past(j), low = j.rides > 1 || off(j) || j.booking ? ' class="low"' : "";
    return `<button type="button" class="run${p ? " past" : ""}${s == null ? " bad" : ""}${s != null && s < 10 ? " short" : ""}" data-out="${idOf(j)}" aria-pressed="${idOf(j) === outPick}">${mm(j)}<i>${reach(j)}${j.booking ? `<small class="need">${book(j)}</small>` : ""}</i><em>${p ? "発車済み" : late(j) ? `<small class="walk">${LATE}</small>` : s == null ? (r.heldBack.some((k) => k.leave >= j.reach) ? `<small class="walk">帰りの便は<br>受付終了</small>` : "帰りの便なし") : `${span(s)}${s < 5 ? `<small${low}>間に合わない<br>おそれ</small>` : need(j) && L && !j.booking ? `<small${low}>予約した場合</small>` : ""}`}</em></button>`;
  };
  // 外出先から帰る日が本日のとき、これから発車する最初の便に、文字で目印を付ける
  const next = back && today ? backs.find((j) => !past(j) && !late(j) && !ended(j)) : null;
  const cellC = (j) => `<button type="button" class="run${j === (L || K) ? " last-run" : j.booking ? " book" : ""}${past(j) ? " past" : ""}" data-back="${idOf(j)}" aria-pressed="${idOf(j) === backPick}">${mm(j)}<i>${reach(j)}${back && late(j) ? `<small class="diff">発車に間に合わないおそれ</small>` : ""}${j.booking && !back ? `<small class="need">${book(j)}</small>` : ""}</i><em>${[past(j) ? "発車<wbr>済み" : "", j === next ? "次の便" : "", j === (L || K) && !(j === L && past(j)) ? "最終" : ""].filter(Boolean).join("・<wbr>")}${j.booking && back ? `<span class="need">${book(j)}</span>` : ""}</em></button>`;
  const h = [], number = (js) => { const n = js.filter((j) => outs.includes(j)).length, m = js.length - n; return back ? `${m}本` : [n ? `行き${n}本` : "", m ? `帰り${m}本` : ""].filter(Boolean).join("、"); };
  for (let i = 0; i < rows.length; i++) {
    const x = rows[i], none = (y) => !y.o.length && !y.c.length;
    let e = i;
    if (!show(x)) {
      while (rows[e + 1] && (!show(rows[e + 1]) || (none(rows[e + 1]) && today && rows[e + 1].h * 60 + 59 < t.min))) e++;
      const part = rows.slice(i, e + 1), n = part.reduce((s, y) => s + y.o.length, 0), m = part.reduce((s, y) => s + y.c.length, 0);
      if (n + m) { h.push(`<tr class="fold"><td colspan="${back ? 2 : 3}"><button type="button" data-open="table"><u>${part.every((y) => gone(y) || (!y.o.length && !y.c.length)) ? "発車済み" : `${name(x.h)}時${e > i ? `から${name(rows[e].h)}時まで` : "台"}`}の便を表示</u>（${number(part.flatMap((y) => [...y.o, ...y.c]))}${part.some((y) => [...y.o, ...y.c].some(un1)) ? "。「未照合」の便を含む" : ""}${part.some((y) => [...y.o, ...y.c].some(off)) ? "。公式の時刻表と一致しない便を含む" : ""}）</button></td></tr>`); i = e; continue; }
      e = i;
    }
    if (none(x)) {
      while (rows[e + 1] && none(rows[e + 1])) e++;
      h.push(`<tr class="empty">${back ? "" : "<td></td>"}<th scope="row">${name(x.h)}${e > i ? `–${x.h >= 10 ? "<br>" : ""}${name(rows[e].h)}` : ""}</th><td></td></tr>`); i = e; continue;
    }
    h.push(`<tr>${back ? "" : `<td>${x.o.map(cellO).join("")}</td>`}<th scope="row">${name(x.h)}</th><td>${x.c.map(cellC).join("")}</td></tr>`);
    if (path && x.o.includes(go)) h.push(`<tr class="path"><td colspan="3"><h3>行きの便（${clock(go.dep)}発${go.booking ? `、${past(go) ? "発車済み" : book(go)}` : ""}）の乗車経路</h3>${stop ? "" : proof(go, state.date, "この便")}${path}<button type="button" class="link" data-close="out"><u>経路を閉じる</u></button></td></tr>`);
    const p = x.c.find((j) => idOf(j) === backPick);
    if (p) h.push(`<tr class="path back">${back ? "<th></th><td>" : `<td colspan="3">`}<h3>帰りの便（${clock(p.dep)}発${p.booking ? `、${past(p) ? "発車済み" : book(p)}` : ""}）の乗車経路</h3>${proof(p, state.date, "この便")}${backPath(p)}<button type="button" class="link" data-close="back"><u>経路を閉じる</u></button></td></tr>`);
  }
  const head = (way, x, cols) => `<th scope="col"><div>${way} <span class="ib">${x}&nbsp;発</span><small>${cols.map((c) => `<span>${c}</span>`).join("")}</small></div></th>`;
  return `<p class="hint noprint">便を選択すると、乗車経路を表示します。${!back && outs.length ? `<span class="ib">${((j) => `例：行きの「分」が${String(j.dep % 60).padStart(2, "0")}、「時」が${name(hour(j))}の便は、${clock(j.dep)}発です。`)(go || outs[0])}</span>` : ""}${!back && L && realDep(L, state.date) != null ? `<span class="ib">滞在可能時間は、このアプリの時刻（${clock(L.dep)}発）で計算しています。公式の時刻表では${clock(realDep(L, state.date))}発です。</span>` : ""}${(back ? backs : outs).some(late) ? `<span class="ib">「発車に間に合わないおそれ」は、乗車する停留所まで歩く時間が足りない便です。</span>` : ""}${all.some(ended) ? `<span class="ib">「受付終了」は、予約の受付が終了した便です。</span>` : ""}${!back && outs.some((j) => !past(j) && stayOf(j) != null && stayOf(j) < 5) ? `<span class="ib">滞在可能時間が5分未満の便は、帰りの最終便に間に合わないおそれがあります。</span>` : ""}${all.some(off) ? `<span class="ib"><span class="chk tri"></span>は、公式の時刻表と一致しない時刻です。</span>${all.some((j) => ends(j).some((x) => x.text.includes("公式"))) ? `<span class="ib">「公式」の後に、公式の時刻表の時刻を示しています。</span>` : ""}${all.some((j) => ends(j).some((x) => x.text.includes("要確認"))) ? `<span class="ib">「要確認」の時刻は、事業者にご確認ください。</span>` : ""}` : ""}</p>${un.length && !(told && un.length === all.length) ? `<p class="hint un">${un.length === all.length ? `<span class="chk c0">この表の時刻は、${source1}と照合していません</span>` : `<span class="chk c0">「未照合」の便（${number(un)}）の時刻は、${source1}と照合していません</span>`}</p>` : ""}<table class="tt${outs.some(off) ? " mark-out" : ""}${backs.some(off) ? " mark-back" : ""}${stop ? " data-only" : ""}${back ? " one" : ""}"><caption>1時間ごとの時刻表</caption><thead><tr>${back ? "" : head("行き", A, ["滞在可能時間", "到着", "分"])}<th scope="col">時</th>${head("帰り", B, ["分", "到着"])}</tr></thead><tbody>${h.join("")}</tbody></table>`;
}

/** 行きと帰り。予約の受付が終了した行きの便と、発車した行きの便は、予約できる便として出さない（イ1-2） */
/** 停留所へ歩き始める、いちばん遅い時刻（公式の発車時刻が分かるときは、公式の時刻による） */
const goBy = (j, date) => depOf(j, date) - (j.dep - j.leave);
/** 同じ便が、あとで近くの別の停留所にも停車するとき、その停留所から乗る行き方を返す。無ければ null */
const LOOP = 5;
function later(j, place, end, from) {
  if (j.leave0 <= j.leave) return null;
  const l = j.legs[0], [pi, , start, fi] = D.trips[l.trip], q = D.patterns[pi], times = D.profiles[fi], ex = T.exits(place), near = T.exits(end); // 降りる所へ歩ける停留所からは、乗る意味が無い
  for (let k = l.k0 + 1; k < l.k1; k++) {
    const w = near.has(q[3][k]) ? null : ex.get(q[3][k]), dep = start + times[2 * k + 1] + l.shift;
    if (w == null || dep - w !== j.leave0 || dep < from || q[4][k] === "1" || (q[4][k] === "2" && !j.booking)) continue;
    return { ...j, legs: [{ ...l, k0: k, from: q[3][k], dep }, ...j.legs.slice(1)], walkIn: w, dep, leave: dep - w, first: j };
  }
  return null;
}
/** 循環する便は、先に停車する停留所と、あとで停車する近くの停留所の両方を並べる。差が 5 分に満たないときは、先の停車が過ぎてから、あとの停留所に替える */
function loops(j, place, end, date, t) {
  const m = later(j, place, end, 0); if (!m) return [j];
  if (m.leave - j.leave >= LOOP) return [j, m];
  return date === t.date && depOf(j, date) < t.min && m.dep >= t.min ? [m] : [j];
}
/** 循環する便が、降りる停留所より先に（5 分以上早く）近くの停留所に停車し、そこから歩くほうが早く着くとき、その停留所で降りる行き方に直す */
function sooner(j, from, place) {
  const l = j.legs.at(-1), [pi, , start, fi] = D.trips[l.trip], q = D.patterns[pi], times = D.profiles[fi], ex = T.exits(place), near = T.exits(from);
  let best = null;
  for (let k = l.k0 + 1; k < l.k1; k++) {
    const w = near.has(q[3][k]) ? null : ex.get(q[3][k]), arr = start + times[2 * k] + l.shift;
    if (w == null || arr + w > j.reach - LOOP || q[5][k] === "1" || (q[5][k] === "2" && !j.booking)) continue;
    if (!best || arr + w < best.reach) best = { ...j, legs: [...j.legs.slice(0, -1), { ...l, k1: k, to: q[3][k], arr }], walkOut: w, arr, reach: arr + w };
  }
  return best || j;
}
/** 時刻表から求めた行き方を、画面に出す形に整える（一覧と、停留所を選んだ後の画面の両方で使う） */
function tidy(js, place, end, date, t) {
  // 近くの停留所どうしでは、降りる停留所から乗る便・乗る停留所で降りる便が見つかることがある。乗る意味が無いので除く
  const sense = (j) => D.stops[j.legs[0].from][2] !== end && D.stops[j.legs.at(-1).to][2] !== place;
  return js.filter(sense).flatMap((j) => loops(j, place, end, date, t)).map((j) => sooner(j, place, end)).sort((x, y) => x.leave - y.leave || x.reach - y.reach).filter((j, i, x) => x.findIndex((y) => sameOf(y) === sameOf(j)) === i);
}
function trip(date, a, b, t) {
  const r = T.roundTrip(date, a, b, t), today = date === t.date, move = (js, place, end) => tidy(js, place, end, date, t);
  // 予約の受付が終わったか、発車した便
  const shut = (j) => (today && depOf(j, date) < t.min) || j.legs.some((l) => T.needsBooking(l) && T.tooLate(date, l.dep, T.bookingRule(l), t));
  const out = move(r.out, a, b), back = move(r.back, b, a), last = back.at(-1) || null;
  const outBooking = move(r.outBooking, a, b).filter((j) => !shut(j) && !(today && goBy(j, date) < t.min)), backBooking = move(r.backBooking, b, a).filter((j) => !shut(j));
  // 便が無い日と区別して知らせるため、使えなくなった予約の便も調べる
  const booked = (x, y) => (date <= plus(t.date, 7) ? move(T.options(date, x, y, true).filter((j) => j.booking), x, y) : []), outAll = booked(a, b), backAll = booked(b, a);
  // 予約の受付が終わった便と、これから歩くと間に合わない予約の便も、発車するまでは表に残す（予約を済ませた人が、自分の便を確かめられるように）
  const alive = (j) => !(today && depOf(j, date) < t.min), limit = (j) => Math.min(...j.legs.filter((l) => T.needsBooking(l)).map((l) => { const q = T.bookingRule(l); if (!q) return Infinity; const [h, m] = (q.time || "24:00").split(":").map(Number); return q.type === 1 ? l.dep - q.min : h * 60 + m - q.day * 1440; }));
  const held = (js, shown, x, y) => {
    if (date < t.date) return [];
    // 便 j の受付が終わった後に案内した別の行き方も、受付が終わってから発車するまで残す。date の 0 時からの分で、受付が終わった時刻ごとに調べる。
    // 同じ便が、近くの別の停留所を少しあとに発車することがあるため、発車してから 15 分までの便も手がかりにする
    const list = js.filter((j) => !today || depOf(j, date) >= t.min - 15), seen = new Set(), has = (l, j) => l.some((k) => sameOf(k) === sameOf(j));
    for (let i = 0; i < list.length; i++) {
      const e = shut(list[i]) ? limit(list[i]) : Infinity; if (!Number.isFinite(e) || seen.has(e)) continue;
      seen.add(e); list.push(...move(T.options(date, x, y, true, { date, min: e + 1 }).filter((j) => j.booking), x, y).filter((j) => alive(j) && !has(list, j)));
    }
    return list.filter((j) => alive(j) && !has(shown, j));
  };
  return { ...r, out, back, last, lastDirect: back.filter((j) => j.rides === 1).at(-1) || null, outBooking, backBooking,
    lastBooking: backBooking.filter((j) => !last || j.leave > last.leave).at(-1) || null, shut, shutOut: outAll.filter(shut), shutBack: backAll.filter(shut),
    heldOut: held(outAll, [...out, ...outBooking], a, b), heldBack: held(backAll, [...back, ...backBooking], b, a) };
}
/** 行きの便の選び方と、日帰りできるか。予約が必要な便も含めて調べる */
function plan(r, date, t) {
  const today = date === t.date, L = r.last, B2 = r.lastBooking, stayOf = (j) => T.stay(j, L) ?? T.stay(j, B2), ok = (j) => stayOf(j) != null, soon = (j) => !today || depOf(j, date) >= t.min;
  const canGo = r.out.filter((j) => !today || goBy(j, date) >= t.min), left = [...canGo, ...r.outBooking];
  const best = canGo.find((j) => T.stay(j, L) != null) || canGo.find(ok) || r.outBooking.find((j) => T.stay(j, L) != null) || r.outBooking.find(ok) || left[0] || null;
  const day = left.some(ok), slow = r.heldOut.some((j) => !r.shut(j)); // slow：これから発車する予約の便はあるが、停留所まで歩くと間に合わない
  return { slow, canGo, left, best, stayOf, ok, day,
    noDay: !!(L || B2) && left.length > 0 && !day, // 残っている行きの便では、日帰りできない
    cut: (today && r.out.some((j) => !canGo.includes(j) && ok(j))) || r.shutOut.some(ok), // 発車した便や受付が終わった便なら、日帰りできた
    shut: day ? null : r.shutOut.find((j) => ok(j) && soon(j)) || r.shutOut.find(soon) || r.shutOut.at(-1) || null };
}
/** 日帰りできないことを書く文 */
const noDayText = (P, today, what = "帰りの最終便") => (today || P.cut ? `これから利用できる行きの便は、到着が${what}の発車より後になるため、この日は日帰りできません` : `行きの便の到着が、${what}の発車より後になるため、この日は日帰りできません`);
/** これから乗れる行きの便が無い理由 */
const goneText = (r, P, date, t) => (P.shut ? "行きの便は、予約の受付が終了したか、すでに発車しているため" : P.slow || r.out.some((j) => depOf(j, date) >= t.min) ? "これから歩いて間に合う行きの便がないため" : "行きの便は、すべて発車したため");
/** 共有とカレンダーの文に添える、時刻の確かさ（一致しない時刻・照合していない時刻） */
function state1(j, date, who = "帰りの最終便") {
  const c = cautionsOf(j, date).filter((x) => !isStop(x)), x = c.flatMap((k) => [["発車", j.legs[0], "from", "dep", "発"], ["到着", j.legs.at(-1), "to", "arr", "着"]].flatMap(([w, l, s, t, e]) => (hits(k, l).includes(w) ? k.at.filter(([n, m, v]) => v && stopName(l[s]) === n && clock(l[t]) === m).map(([n, , v]) => `${n}の${w}の時刻は、公式の時刻表では${v}${e}です。`) : [])));
  return movedText(j) + (c.length ? [...new Set(x)].join("") || `${who}の時刻の一部が、公式の時刻表と一致しません。` : unproved(j, date) ? `${who}の時刻は、${source(date)}と照合していません。${isYearEnd(date) ? "年末年始は、運休や時刻の変更が多い時期です。" : ""}` : "");
}

/** 選択した便。時刻が進んで検索結果から外れても、ほかの便に替えずに、その便のまま示す */
const kept = { out: null, back: null };
/** 画面に出している結果と、それを調べた時刻。共有とカレンダーの文は、画面と同じこの結果から作る */
let made = null;
function keep(key, pick, ...lists) {
  if (pick == null) return (kept[key] = null);
  // 受付が終わった後は、乗り換える停留所も、選択したときのまま示す
  const was = kept[key] && idOf(kept[key]) === pick ? kept[key] : null, held = lists.at(-1), at = was ? held.findIndex((x) => sameOf(x) === sameOf(was)) : -1;
  if (at >= 0) return (held[at] = was);
  const j = lists.flat().find((x) => idOf(x) === pick); if (j) kept[key] = j;
  return j || was;
}
/** 過ぎた日付の結果であることの知らせ */
const oldNote = (t) => `<div class="note strong"><h2>過ぎた日付の検索結果です</h2><p>本日は、${jday(t.date)}です。</p><button type="button" class="btn" data-date="${t.date}">本日の日付で検索</button></div>`;
function renderTrip() {
  const back = mode === "back";
  if (!mode || state.from < 0 || state.to < 0) {
    made = null; const t = now(), day = T.inRange(state.date) ? state.date : t.date;
    const ex = [["中村駅~四万十市", "足摺岬"], ["高知駅前", "桂浜"], ["安芸駅", "室戸岬"]].map(([a, b]) => [decode(a), decode(b)]).filter(([a, b]) => a >= 0 && b >= 0);
    const title = back ? "帰りの最終便の|時刻を|確認できます" : "帰りの最終便の|時刻と、|行き先での|滞在可能時間を|確認できます";
    const last = ([a, b]) => { const r = trip(day, a, b, t), L = r.last; return L ? `<small>${esc(stopName(L.legs[0].from))}発</small><b class="when">${clock(L.dep)}</b>${day === t.date && depOf(L, day) < t.min ? "<small>発車済み</small>" : ""}` : r.lastBooking ? "<small>予約が必要</small>" : "<small>便なし</small>"; };
    const same = ex.every(([a, b]) => { const L = trip(day, a, b, t).last; return L && verified(L, day); });
    draw(`<section class="intro two"><div><h2>${ph(title)}</h2><p>${!mode ? "路線バスのほか、路面電車・船・乗合タクシーの時刻も確認できます。" : back ? "乗車する停留所と、帰り着く停留所を指定してください。" : "出発地と行き先を指定してください。"}</p>${mode && restored && state.from >= 0 ? `<p>${NAMES[mode].from}${brief(state.from) === label(state.from) ? "" : `「${esc(brief(state.from))}」`}は、前回の検索で指定した停留所です。</p>` : ""}</div>
    <div class="ex"><h3><span>${mode ? "検索の例" : "これから出かけるときの例"}</span><span class="nb">帰りの最終便（${day === t.date ? "本日" : jday(day)}）</span></h3><ul>${ex.map((x) => `<li><button type="button" data-a="${x[0]}" data-b="${x[1]}"><u><b>${esc(label(x[back ? 1 : 0]))}</b> から <b>${esc(label(x[back ? 0 : 1]))}</b> まで</u><span class="nb">${last(x)}</span></button></li>`).join("")}</ul>${same ? `<p class="proof ok">例の時刻は、公式の時刻表と一致しています</p>` : ""}</div></section>`);
    return;
  }
  const { from: a, to: b, date } = state, t = now(), today = date === t.date;
  const all = trip(date, a, b, t), r = back ? { ...all, out: [], outBooking: [], shutOut: [], heldOut: [] } : { ...all }, L = r.last, P = plan(r, date, t), old = date < t.date;
  // 予約の締め切りを過ぎたために使えなくなった、帰りの便
  const closed = r.shutBack.filter((j) => j.leave > Math.max(L ? L.leave : -1, r.lastBooking ? r.lastBooking.leave : -1)).at(-1);
  const A = esc(brief(a)), B = esc(brief(b)), side = [], body = [];
  made = { r, P, t };

  // 行きの候補。今日なら、まだ乗れるもの
  const sel = back ? null : keep("out", outPick, r.out, r.outBooking, r.heldOut), selB = keep("back", backPick, r.back, r.backBooking, r.heldBack);
  if (sel && ![...r.out, ...r.outBooking, ...r.heldOut].includes(sel)) r.heldOut = [...r.heldOut, sel];
  if (selB && ![...r.back, ...r.backBooking, ...r.heldBack].includes(selB)) r.heldBack = [...r.heldBack, selB];
  if (!sel) outPick = null;
  let go = sel || P.best;
  const stay = go ? T.stay(go, L) : null;
  // 予約なしでは帰れないが、予約すれば帰れるとき
  const need = (j) => T.stay(j, L) == null && T.stay(j, r.lastBooking) != null;
  const official = L ? realDep(L, date) : null, gone = today && L && depOf(L, date) < t.min, early = gone && L.dep >= t.min; // early：このアプリの時刻では発車前だが、公式の時刻では発車した後
  // 歩いて別の停留所から乗る便が、最終便より後に発車することもあるため、いちばん遅い発車の時刻で書く
  const late1 = Math.max(...r.back.map((j) => j.dep), ...r.backBooking.map((j) => j.dep), 0), miss = missing(date, a, b), none = (m) => (miss.length ? `${clock(m)}より後の帰りの便は、時刻表が公開されている事業者にはありません` : `${clock(m)}より後に、帰りの便はありません`);
  // 今日なら、これから発車する予約制の便（受付中のものと、受付が終了したもの）があるか
  const coming = (j) => j && (!today || depOf(j, date) >= t.min), laterB = !!r.lastBooking, laterC = coming(closed), over = closed && !laterC;
  // 最終便が発車した後は、当日中に帰れない行きの便を、勧めるように示さない
  if (gone && outPick == null && go && !need(go)) go = null;
  // 案内する行きの便に、予約が必要なとき。Oall は、予約なしで乗れる行きの便が無い日
  const O2 = P.best && P.best.booking && (!gone || need(P.best)) ? P.best : null, Oall = O2 && !r.out.length ? O2 : null;
  const both = go && L && !gone && verified(go, date) && verified(L, date);
  const stop = suspended(r, go, date), way = `<span class="ib">${nm(full(b))} → ${nm(full(a))}</span>`, home = L || r.lastBooking, B2 = r.lastBooking;
  const every = [...r.out, ...r.outBooking, ...r.heldOut, ...r.back, ...r.backBooking, ...r.heldBack], allUn = !stop && every.length > 0 && every.every((j) => unproved(j, date)), told1 = allUn && !!(home || go);
  const who = (x) => (told1 && every.length > 1 ? `${[!back && (r.out.length || r.outBooking.length || r.heldOut.length) ? "行き" : "", home ? "帰り" : ""].filter(Boolean).join("・")}のすべての便` : x);
  // この日に日帰りできる便の組み合わせが無いか（予約が必要な便も含めて調べる）
  const noTrip = !back && (!gone || laterB) && P.noDay, noTripHtml = noTrip ? `<p class="after bad">${noDayText(P, today)}</p>` : "";
  const noGo = B2 && !P.left.length && !back ? `<p class="${P.shut || r.out.length ? "after bad" : ""}">${P.shut || r.out.length ? `${goneText(r, P, date, t)}、この日は日帰りできません` : P.slow ? "これから歩いて間に合う行きの便は、ありません。" : "この日は、行きの便がありません。"}</p>` : "";
  const all4 = stop && !opened.has("table"); // 運休と案内されている日は、公開データの時刻表と経路を、押すまで畳む
  if (!back && located === "from" && today) side.push(`<p class="hint noprint">現在地の${A}から帰る場合は、「外出先から帰る」を選択してください。</p>`);
  if (old) side.push(oldNote(t));
  const foot = D.stops.reduce((m, s, i) => (s[2] === a && T.exits(b).has(i) ? Math.min(m, T.exits(b).get(i)) : m), Infinity);
  if (foot < Infinity) side.push(`<p class="hint">${A}と${B}の間は、徒歩でも移動できます（約${foot}分）。</p>`);
  if (stop) side.push(stop);
  if (miss.length) side.push(missNote(miss));
  if (L && stop) {
    side.push(`<section class="last data-only"><h2 class="flow"><span class="ib">帰りの最終便（${vehicle(lineOf(L.legs[0]).type)}）</span>${way}<span class="nb">${jday(date)}</span></h2><p class="was flow"><span class="ib">公開データ上の時刻：<b class="time">${clock(L.dep)}</b>発</span><span class="ib"><span class="reach">${clock(L.reach)}</span>着</span></p></section>`);
  } else if (L) {
    const late0 = Math.max(...r.back.map((j) => j.dep)), V = vehicle(lineOf(L.legs[0]).type), off = cautionsOf(L, date).some((c) => partOf(c, L) === "到着");
    const extra = [L.walkIn ? `乗車する停留所は${esc(stopName(L.legs[0].from))}です（${B}から徒歩約${L.walkIn}分）。${today && goBy(L, date) < t.min ? "これから歩くと、発車に間に合わないおそれがあります。" : ""}` : "", L.first && !(today && depOf(L.first, date) < t.min) ? `同じ便は、${esc(stopName(L.first.legs[0].from))}を${clock(L.first.dep)}に発車します。その停留所でも乗車できます。` : "", L.rides > 1 ? `乗り換え${L.rides - 1}回の便です。` : "", r.lastDirect && L.rides > 1 ? `乗り換えのない最終便は、${clock(r.lastDirect.dep)}発です。` : "", movedText(L)].filter(Boolean);
    side.push(gone
      ? `<section class="last over"><h2 class="flow">${way}<span class="nb">${jday(date)}</span></h2><p class="word">${ph(laterB ? "これから発車する|帰りの便は、|事前の予約が|必要です" : laterC ? "予約の受付が|終了したため、|利用できる|帰りの便は|ありません" : early ? "公式の時刻表では、|本日の帰りの便は、|すべて|発車しました" : "本日の|帰りの便は、|すべて|発車しました")}</p>${laterB || laterC ? `<p>${early ? "公式の時刻表では、" : ""}予約なしで乗車できる本日の帰りの便は、すべて発車しました。</p>` : ""}${gone && laterB ? noTripHtml || noGo : ""}<p class="was flow"><span class="ib">${laterB || laterC ? "予約なしで乗車できる最終便" : "帰りの最終便"}：<b class="time">${clock(L.dep)}</b>発${early ? `（公式の時刻表では${clock(official)}発）` : "（発車済み）"}</span><span class="ib">${A} <span class="reach">${clock(L.reach)}</span>着</span></p>${proof(L, date, who("最終便"))}${home.legs.map(opOf).some((o) => o.tel) ? `<p>${ask(home.legs.map(opOf).find((o) => o.tel), true)}</p>` : ""}</section>`
      : `<section class="last"><h2 class="flow"><span class="ib">帰りの最終便（${V}）</span>${way}</h2><div class="time">${fig(L.dep)}<small>発</small></div>${official != null ? `<p class="real">${OFF}公式の時刻表では<b>${clock(official)}</b>発です</p>` : ""}
      <dl><div class="on"><dt>運行日</dt><dd>${jday(date)}</dd></div>${today ? `<div><dt>${official != null ? "公式の発車まで" : "発車まで"}</dt><dd class="left">${span(depOf(L, date) - t.min)}</dd></div>` : ""}<div><dt>到着</dt><dd class="reach">${off ? OFF : ""}${clock(L.reach)}</dd></div></dl>
      ${extra.length ? `<p>${extra.join("")}</p>` : ""}<p class="after">${laterB ? (B2.dep > late0 ? `${clock(late0)}より後の帰りの便は、事前の予約が必要です` : `このほかに、事前の予約が必要な帰りの便（${clock(B2.dep)}発）があります`) : laterC && closed.dep > late1 ? `予約の受付が終了したため、${clock(late1)}より後に利用できる帰りの便はありません` : none(late1)}</p>${noTripHtml}${proof(L, date, both ? `行きの便（${clock(go.dep)}発）と最終便` : who("最終便"), true)}</section>`);
  } else {
    side.push(`<section class="last over"><h2 class="flow">${way}<span class="nb">${jday(date)}</span></h2><p class="word">${(miss.length ? "<small>時刻表が公開されている事業者の便について</small>" : "") + ph(back && !B2 && !closed ? "この日は、|帰りの便が|ありません" : B2 ? (Oall ? "行き・帰りとも、|事前の予約が|必要です" : "帰りの便は、|事前の予約が|必要です") : over ? "本日の|帰りの便は、|すべて|発車しました" : closed ? "予約の受付が|終了したため、|利用できる|帰りの便は|ありません" : r.out.length ? "行きの便は|ありますが、|当日中の|帰りの便は|ありません" : O2 || P.shut || P.slow ? "当日中の|帰りの便は|ありません" : "この日は、|行き・帰りとも|便がありません")}</p>${noGo}${B2 ? bookingHtml([...(Oall ? [["行き", Oall]] : []), ["帰りの最終便", B2]], date, false, `<p class="after">${none(late1)}</p>`) + noTripHtml + (Oall && !told1 ? (verified(O2, date) && verified(B2, date) ? proof(B2, date, "行き・帰りの便") : proof(O2, date, "行きの便") + proof(B2, date, "帰りの最終便")) : proof(B2, date, who("帰りの最終便"))) : closed ? bookingHtml([["帰り", closed]], date, true) : ""}</section>`);
  }
  // 最終便（予約制の日は、その便）の時刻が公式の時刻表と一致しないときは、時刻のすぐ下で知らせる
  const homeNotes = gone ? [] : cautionsOf(home, date).filter((c) => !isStop(c));
  side.push(homeNotes.map((c) => caution(c, home, L ? "帰りの最終便" : "帰りの便")).join(""));
  const shown = !L && B2 && Oall; // 上で、行きの予約も案内した
  if (O2 && gone && !stop) side.push(`<div class="note strong"><h2>これから利用できる行きの便は、事前の予約が必要です</h2>${bookingHtml([["行き", O2]], date)}</div>`);
  if (!back && !gone && !stop) {
    if (O2 && !shown) side.push(`<div class="note${L ? " strong" : ""}"><h2>${Oall ? "行きの便は、事前の予約が必要です" : today && !P.canGo.length ? "これから利用できる行きの便は、事前の予約が必要です" : "日帰りできる行きの便は、事前の予約が必要です"}</h2>${bookingHtml([["行き", O2]], date)}</div>`);
    if (!P.left.length && P.shut && (L || !B2)) side.push(`<div class="note strong"><h2>これから利用できる行きの便はありません</h2><p>${r.out.length ? "予約なしで乗車できる行きの便は、すべて発車しました。" : ""}予約が必要な行きの便は、予約の受付が終了したか、すでに発車しています。</p>${bookingHtml([["行き", P.shut]], date, true)}</div>`);
    else if (noTrip && P.shut && P.ok(P.shut)) side.push(`<div class="note strong"><h2>${today && depOf(P.shut, date) < t.min ? "発車した、予約が必要な行きの便" : "予約の受付が終了した行きの便"}</h2>${bookingHtml([["行き", P.shut]], date, true)}</div>`);
    else if (L && !r.out.length && !P.left.length) side.push(`<div class="note strong"><h2>${P.slow ? "これから歩いて間に合う行きの便は、ありません" : "この日は、行きの便がありません"}</h2>${P.slow ? "" : `<p>${A}から${B}までの便は見つかりませんでした。</p>`}</div>`);
  }

  if (go && !all4 && (!gone || need(go) || outPick != null)) {
    const over1 = outPick != null && today && depOf(go, date) < t.min, ended = outPick != null && !over1 && go.booking && r.shut(go), slow = outPick != null && !over1 && today && goBy(go, date) < t.min, m = P.stayOf(go), cond = go.booking ? (need(go) ? "行き・帰りの便を|予約した場合" : "行きの便を|予約した場合") : need(go) ? `${clock(B2.dep)}発の便を|予約した場合` : "";
    const why = m == null ? [r.heldBack.some((j) => j.leave >= go.reach && r.shut(j)) ? "帰りの便の|予約の受付は|終了しました" : !L && !B2 ? (over ? "帰りの便は、すべて発車しました" : closed ? "予約の受付は終了しました" : "この日は帰りの便がありません") : "到着時には、|帰りの|最終便が|すでに|発車しています"]
      : [cond, stay != null && official != null ? (official - (L.dep - L.leave) >= go.reach ? `公式の${clock(official)}発では、|${span(official - (L.dep - L.leave) - go.reach)}` : `公式の${clock(official)}発には、|間に合いません`) : m < 5 ? "帰りの最終便に|間に合わない|おそれがあります" : ""];
    side.push(`<section class="pair${stop ? " data-only" : ""}"><div><h3>${stop ? "公開データ上の行きの便" : outPick != null ? "選択した行きの便" : today ? "次の行きの便" : "最初の行きの便"}</h3><b>${clock(go.dep)}</b><span>${clock(go.reach)}着</span></div>
      <div class="${over1 || ended || slow || m == null ? "bad" : cond ? "book" : ""}"><h3>${stop ? "公開データ上の滞在可能時間" : "行き先での滞在可能時間"}</h3>${over1 ? `<b>発車済み</b><span>${ph("この便には、|乗車できません")}</span>` : ended ? `<b>受付終了</b><span>${ph("この便の|予約の受付は|終了しました")}</span>${m == null ? "" : `<span>${ph(`予約済みの場合の|滞在可能時間：|${span(m)}`)}</span>`}` : `<b>${m == null ? "帰りの便なし" : span(m)}</b>${why.filter(Boolean).map((x) => `<span>${ph(x)}</span>`).join("")}${slow ? `<span>${ph("これから歩くと、|発車に間に合わない|おそれがあります")}</span>` : ""}`}</div></section>`);
    if (!stop && !(shown && outPick == null)) side.push(`<div class="proof-go">${!L && B2 && !go.booking ? "<p>行きの便は、予約なしで乗車できます。</p>" : ""}${both || (told1 && home) ? "" : proof(go, date, who("行きの便"))}</div>`);
  } else if (!go && today && r.out.length && !gone && !P.shut) side.push(`<div class="note"><h2>${r.out.some((j) => depOf(j, date) >= t.min) ? "これから歩いて間に合う行きの便は、ありません" : "本日の行きの便は、すべて発車しました"}</h2>${home ? `<p>すでに${B}にいる場合は、上記の時刻までに停留所へお戻りください。</p>` : ""}</div>`);

  // 運休と案内されている日は、時刻の通知と共有を出さない（運休であることが伝わらないため）
  if (old) { /* 過ぎた日付では、通知と共有を勧めない */ }
  else if (L && !gone && !stop) side.push(`<div class="acts">${(!back && ((!P.day && !(today && [...r.out, ...r.shutOut].some((j) => P.ok(j) && depOf(j, date) < t.min))) || (P.best && need(P.best)))) || (today && Math.min(L.dep, depOf(L, date)) - 30 <= t.min) ? "" : `<button type="button" class="btn" data-act="ics">${ph("最終便の30分前に|カレンダーで通知")}</button>`}<button type="button" class="btn" data-act="share">時刻を共有</button></div>`);
  else if (!L && B2) side.push(`<div class="acts"><button type="button" class="btn" data-act="share">予約の案内を共有</button></div>`);
  side.push(alerts(r, go, date, homeNotes));
  if (L && B2) side.push(`<div class="note"><h2>予約が必要な便${gone ? "" : B2.dep > L.dep ? `<span class="nb">（上記の最終便より後）</span>` : ""}</h2>${bookingHtml([["帰り", B2]], date)}${told1 ? "" : proof(B2, date, "この便")}</div>`);
  if (L && closed) side.push(`<div class="note strong"><h2>${over ? "発車した、予約が必要な帰りの便" : "予約の受付が終了した帰りの便"}</h2>${bookingHtml([["帰り", closed]], date, true)}</div>`);

  // まだ予約が間に合う便で帰れる・日帰りできるときは、別の日を勧めない
  const can = !stop && (back ? !!B2 : P.day);
  // 指定した日の後、日付 to の前までに、予約が必要な便を使えば帰れる・日帰りできる日があるか
  const booked = (to) => [1, 2, 3, 4, 5, 6, 7].map((k) => plus(date, k)).some((d) => d < to && T.inRange(d) && (() => { const x = trip(d, a, b, t); return back ? x.backBooking.length > 0 : plan(x, d, t).day; })());
  if (!can && (!L || (!r.out.length && !back) || gone || stop || noTrip)) {
    const n1 = nextDay(date, a, b, back), n = n1 || (stop ? nextDay(date, a, b, true) : null), end = [plus(date, 7), plus(D.base, D.days - 1)].sort()[0], more1 = !stop && booked(n || plus(end, 1)), free = !back && (r.outBooking.length || P.shut || B2 || closed || more1) ? "予約なしで" : "";
    if (n) side.push(`<div class="next"><p>${stop ? (back || !n1 ? "運休期間の後、最初に便がある日は、" : "運休期間の後、日帰りできる最初の日は、") : back ? `${B2 || more1 ? "予約なしで乗車できる" : ""}帰りの便がある次の日付は、` : `${free}日帰りできる次の日付は、`}<b class="nb">${jday(n)}</b>です${stop ? "（公開データによる）" : ""}。</p>${stop && !back && !n1 ? `<p>${md(n)}は、日帰りできません。</p>` : ""}<button type="button" class="btn${gone || stop ? " after-last" : ""}" data-date="${n}">${md(n)}で検索</button></div>`);
    else if (end > date) side.push(`<div class="next"><p>${[1, 2, 3, 4, 5, 6, 7].some((k) => plus(date, k) <= end && missing(plus(date, k), a, b).length) || miss.length ? "時刻表が公開されている便では、" : ""}${jday(end)}までの間に、${back ? "予約なしで乗車できる帰りの便がある日" : "予約なしで日帰りできる日"}はありません。${free || (back && (closed || more1)) ? "予約が必要な便は、別の日付を指定してご確認ください。" : "別の停留所、または別の日付を指定してください。"}</p></div>`);
  }

  const ride = gone && laterB ? B2 : home, extraOps = stop ? [] : every.filter((j) => unproved(j, date) && !isYearEnd(date)).flatMap((j) => j.legs).filter((l) => !opOf(l).check[0]);
  // 表に「未照合」の便を出している事業者も、照合の状態を書く（イ1-11）
  const ops = [...new Set([...(go || O2 ? (go || O2).legs : []), ...(home ? home.legs : []), ...(ride ? ride.legs : []), ...extraOps].map(opOf))];
  if (all4) body.push(`<section class="held"><h2>公開データ上の時刻表</h2><p>公開データに登録されている便を確認する場合に、表示してください。</p><button type="button" class="btn" data-open="table">時刻表と乗車経路を表示</button></section>`);
  else {
    if (stop) body.push(`<p class="data">公開データ上の時刻です。市の運休の案内と一致しません。</p>`);
    body.push(timetable(r, go, need, today, t, nm(label(a) === label(b) ? full(a) : label(a)), nm(label(a) === label(b) ? full(b) : label(b)), stop, go && outPick != null ? (go.booking ? bookingHtml([["行き", go]], date, r.shut(go)) : "") + legsHtml(go, a, b) : "", back, (j) => (j.booking ? bookingHtml([["帰り", j]], date, r.shut(j)) : "") + legsHtml(j, b, a), told1));
    if ((go && outPick == null) || home) body.push(`<section class="ways"><h2>乗車経路</h2>${yomi(...(back ? [b, a] : [a, b]))}${go && outPick == null ? `<div><h3>行きの便（${clock(go.dep)}発${go.booking ? `、<span class="ib">予約が必要</span>` : ""}）</h3>${legsHtml(go, a, b)}</div>` : ""}${ride ? `<div><h3>${ride === L || !L ? "帰りの最終便" : "これから発車する帰りの便"}（${clock(ride.dep)}発${ride === L ? (gone ? `、<span class="ib">発車済み</span>` : "") : `、<span class="ib">予約が必要</span>`}）</h3>${legsHtml(ride, b, a)}</div>` : ""}</section>`);
  }

  // 注意の文や、最終便の時刻の下に電話を書いた事業者は、同じ電話番号を重ねない
  const told = new Set(cautioned(r, go, date).map((c) => D.ops[c.op])), called = new Set(told);
  if (L && !stop && (gone || unproved(home, date))) called.add(home.legs.map(opOf).find((x) => x.tel));
  const confirm = ops.length ? `<section class="confirm"><h2>${stop ? "運行する事業者" : ph(`${back ? "ご乗車の前に" : "お出かけの前に"}、|事業者の|公式の時刻表を|ご確認ください`)}</h2><p class="ka">${ph(stop ? "遅延や臨時の変更は、|このアプリには|反映されません。" : "遅延・運休・臨時の変更は、|このアプリには|反映されません。")}</p>${ops.map((o) => `<div class="op"><p><b class="op-name">${esc(o.name)}</b>（${esc(o.feed)}）</p><p><span class="ib">この事業者の便全体：</span><span class="check chk c${o.check[0]}">${CHECK[o.check[0]]}${o.check[0] === 1 ? `<span class="ib">（${esc(o.check[2])}）</span>` : ""}</span></p>${others(o, all, date)}<p class="flow">${o.tel && !called.has(o) ? `<span class="nb">${ask(o)}</span>` : ""}${!told.has(o) && link(o.url) ? `<a class="nb" href="${link(o.url)}" target="_blank" rel="noopener">${page(o.url)}を開く</a>` : ""}</p><p class="sub">データの公開日：${ymd(o.updated)}</p></div>`).join("")}${!stop && !gone && home ? `<button type="button" class="btn noprint print" data-act="print">この画面を印刷</button>` : ""}</section>` : "";
  draw(`<div class="side">${side.filter(Boolean).join("")}</div><div class="body">${body.filter(Boolean).join("")}${all4 ? confirm : ""}</div>${all4 ? "" : confirm}`);
}

/** 「すべての便を表示」を押したかどうか */
const opened = new Set();

/** 注意 c が、便の 1 区間 l の発車・到着のどちらに当たるか。停留所を決めていない注意は、両方に当たる */
const hits = (c, l) => (opOf(l) !== D.ops[c.op] || (c.route && lineOf(l).name !== c.route) ? [] : !c.at.length ? ["発車", "到着"] : [c.at.some(([n, t]) => stopName(l.from) === n && clock(l.dep) === t) && "発車", c.at.some(([n, t]) => stopName(l.to) === n && clock(l.arr) === t) && "到着"].filter(Boolean));
/** 注意 c が、便 j の最初の発車だけ・最後の到着だけに当たるとき、そのどちらかを返す */
const partOf = (c, j) => { const h = j.legs.flatMap((l, i) => hits(c, l).map((x) => (x === "発車" ? (i ? "" : x) : i < j.legs.length - 1 ? "" : x))); return h.length === 1 ? h[0] : ""; };
/** この日に、画面に出ている便に当たる注意（公式の時刻表と一致しない箇所） */
function cautioned(r, go, date) {
  const i = T.dayIndex(date), home = r.last || r.lastBooking;
  const legs = [...(go ? go.legs : []), ...(home ? home.legs : []), ...(!r.out.length && r.outBooking[0] ? r.outBooking[0].legs : [])];
  return D.cautions.filter((c) => c.days.includes(i) && legs.some((l) => hits(c, l).length));
}
/** 年末年始か（12 月 29 日から 1 月 3 日） */
const isYearEnd = (date) => date.slice(5) >= "12-29" || date.slice(5) <= "01-03";
const isStop = (c) => /年末年始は運休/.test(c.text);
/** 一致しない時刻を、公式とこのアプリで並べて書く。公式の時刻が分からない注意は、注意の文をそのまま出す */
function facts(c, j) {
  const rows = (j ? j.legs : []).flatMap((l, k) => c.at.flatMap(([n, t, real]) => (!real || opOf(l) !== D.ops[c.op] || (c.route && lineOf(l).name !== c.route) ? [] : [
    ...(stopName(l.from) === n && clock(l.dep) === t ? [`${esc(n)}の発車：<span class="ib">公式の時刻表では${real}、</span><span class="ib">このアプリでは${t}</span>`] : []), ...(stopName(l.to) === n && clock(l.arr) === t ? [`${esc(n)}への到着：<span class="ib">公式の時刻表では${real}、</span><span class="ib">このアプリでは${t}</span>`] : [])])));
  if (!rows.length) return `<p>${isStop(c) ? "" : `${esc(c.when)}：`}${esc(c.text)}</p>`;
  const l = j.legs[0], o = opOf(l), k = D.checkedRuns?.[l.trip], first = !hits(c, l).includes("発車") && (o.check[0] === 2 || (k && k[0].includes(l.k0)));
  return `${rows.map((x) => `<p><b>${x}</b></p>`).join("")}${first ? `<p>${clock(l.dep)}の発車は、公式の時刻表と一致しています。</p>` : ""}<p>${esc(c.note)}</p>`;
}
const caution = (c, j, who) => {
  const o = D.ops[c.op], part = !isStop(c) && j ? partOf(c, j) : "";
  return `<div class="note strong${isStop(c) ? " stopday" : ""}"><h2>${isStop(c) ? ph(`${short(o)}の案内では、|この日は|運休です`) : ph(`${who}の${part ? `${part}の` : ""}時刻が、|公式の時刻表と|一致しません`)}</h2>${isStop(c) ? `<p>市の公開データには便が登録されています。お出かけの前に、必ず市にご確認ください。</p>` : facts(c, j)}<p class="flow">${o.tel ? `<span class="nb">${isStop(c) ? `問い合わせ：${tel(o.tel)}` : ask(o)}</span>` : ""}<a class="nb" href="${link(c.url)}" target="_blank" rel="noopener">${page(c.url)}を開く</a></p></div>`;
};
const suspended = (r, go, date) => cautioned(r, go, date).filter(isStop).map((c) => caution(c)).join("");

function alerts(r, go, date, shownNotes) {
  const all = cautioned(r, go, date), O2 = !r.out.length && r.outBooking[0], h = all.filter((c) => !isStop(c) && !shownNotes.includes(c)).map((c) => { const j = [go, O2].find((x) => x && x.legs.some((l) => hits(c, l).length)); return caution(c, j || r.last || r.lastBooking, j ? "行きの便" : "帰りの最終便"); }), i = T.dayIndex(date);
  const used = [...new Set([...(go ? go.legs : []), ...(r.last || r.lastBooking ? (r.last || r.lastBooking).legs : [])].map(opOf))];
  const yearEnd = isYearEnd(date);
  if (yearEnd || HOLIDAYS.includes(date)) {
    const no = used.filter((o) => !o.special.includes(i));
    // 運休の可能性を上で知らせた日は、同じ内容の知らせを重ねない
    if (!all.some(isStop) || no.length) h.push(`<div class="note${yearEnd ? " strong" : ""}"><h2>${yearEnd ? ph("年末年始は、|運休や|時刻の変更が|多い時期です") : "祝日です"}</h2><p>${yearEnd ? "お出かけの前に、必ず事業者にご確認ください。" : "祝日は、平日と異なる時刻で運行する場合があります。"}${no.length ? `${no.map(short).join("、")}のデータには、この日の特別な運行の指定がありません。通常の曜日の時刻を表示しています。` : ""}</p></div>`);
  }
  return h.join("");
}

/** 往復できる次の日。back のときは、帰りの便がある次の日 */
function nextDay(date, a, b, back) {
  for (let k = 1; k <= 7; k++) {
    const d = plus(date, k);
    if (!T.inRange(d)) return null;
    const net = T.network(d, false), x = T.pick(T.scan(net, "fwd", a, 0, 3), b), y = T.pick(T.scan(net, "rev", a, -5e8, 3), b);
    if (y && (back || (x && -y.t >= x.t)) && !suspended(T.roundTrip(d, a, b), null, d)) return d;
  }
  return null;
}

/* ---------- 通知・共有・印刷 ---------- */
const missText = () => (missing(state.date, state.from, state.to).length ? "この日の時刻表が未公開の事業者の便は、含まれていません。" : "");
/** 画面を今の時刻で作り直し、押したボタンが残っているかを返す。残っていないときは、内容が変わったことを知らせる */
function fresh(act) {
  if (!made) return false;
  renderTrip(); const x = $("trip").querySelector(`[data-act="${act}"]`);
  if (x && made) { x.focus({ preventScroll: true }); return true; }
  $("msg").textContent = "時刻が進んだため、検索結果を更新しました。更新後の内容をご確認ください。"; $("msg").scrollIntoView({ block: "center" });
  return false;
}
function ics() {
  if (!fresh("ics")) return;
  const { r } = made, L = r.last, dep = Math.min(L.dep, depOf(L, state.date)), wrong = realDep(L, state.date);
  // 日本時間のまま書き、TZID を付ける。24 時を過ぎる便は、日付が翌日になる
  const at = (m) => new Date(Date.parse(state.date + "T00:00:00Z") + m * 6e4).toISOString().replace(/[-:]|\.\d+|Z/g, "");
  const tx = (s) => s.replace(/([,;\\])/g, "\\$1");
  const body = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//hitori-kobo//kaeri-bus//JA", "BEGIN:VTIMEZONE", "TZID:Asia/Tokyo", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0900", "TZOFFSETTO:+0900", "TZNAME:JST", "END:STANDARD", "END:VTIMEZONE", "BEGIN:VEVENT", `UID:${state.date}-${state.from}-${state.to}-${L.dep}@kaeri-bus`, `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`,
    `DTSTART;TZID=Asia/Tokyo:${at(dep)}`, `DTEND;TZID=Asia/Tokyo:${at(L.reach)}`, `SUMMARY:${tx(`帰りの最終便 ${wrong != null ? `公式${clock(wrong)}（公開データ${clock(L.dep)}）` : clock(L.dep)} ${stopName(L.legs[0].from)} 発`)}`, `LOCATION:${tx(stopName(L.legs[0].from))}`,
    `DESCRIPTION:${tx(`${full(state.from)} ${clock(L.reach)} 着。${state1(L, state.date)}${missText()}遅延・運休は、事業者にご確認ください。（高知県 路線バス最終便案内。個人が公開データで作成）`)}`, "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT30M", "DESCRIPTION:帰りの最終便の発車30分前です", "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const u = URL.createObjectURL(new Blob([body], { type: "text/calendar;charset=utf-8" })), x = document.createElement("a");
  x.href = u; x.download = "帰りの最終便.ics"; x.click(); setTimeout(() => URL.revokeObjectURL(u), 6e4);
}
async function share() {
  if (!fresh("share")) return;
  const { r, P, t } = made, L = r.last, K = r.lastBooking, back = mode === "back", today = state.date === t.date, both = !back && !r.out.length && P.best?.booking;
  const few = !back && P.day && P.stayOf(P.best) < 5 ? "行き先での滞在可能時間が5分未満のため、帰りの最終便に間に合わないおそれがあります。" : "";
  const ask1 = P.best?.booking && !(both && !L) ? `${!r.out.length ? "" : today && !P.canGo.length ? "これから利用できる" : "日帰りできる"}行きの便は、事前の予約が必要です。` : "";
  const go = few + (back ? "" : P.noDay ? `${noDayText(P, today, L ? "この便" : "帰りの最終便")}。${ask1}` : P.best?.booking ? ask1 : P.left.length ? "" : r.out.length || P.shut ? `${goneText(r, P, state.date, t)}、これからの日帰りはできません。` : P.slow ? "これから歩いて間に合う行きの便は、ありません。" : "この日は、行きの便がありません。");
  // 予約なしの最終便では日帰りできず、帰りの便の予約が必要なとき
  const must = !back && L && K && P.best && P.ok(P.best) && T.stay(P.best, L) == null ? `${today || P.cut ? "これから利用できる行きの便は" : "行きの便は"}、到着が${clock(L.dep)}発の便の発車より後になります。この日に日帰りするには、${clock(K.dep)}発の帰りの便の予約が必要です。` : "";
  const note = $("trip").querySelector(".booking"), said = note ? [...note.querySelectorAll("p")].map((x) => x.innerText.trim().replace(/\s*\n\s*/g, "　")).join("／").replace(/。+$/, "") + "。" : "";
  const text = !L ? `【高知県 路線バス最終便案内】${jday(state.date)} ${both ? `${full(state.from)}と${full(state.to)}の間の便は、行き・帰りとも、事前の予約が必要です。` : `${full(state.to)}から${full(state.from)}までの帰りの便は、事前の予約が必要です。`}${said}${go}${K ? `${state1(K, state.date)}${missText()}` : ""}` : `【高知県 路線バス最終便案内】${jday(state.date)} ${full(state.to)}からの帰りの最終便は、${realDep(L, state.date) != null ? `公式の時刻表では${clock(realDep(L, state.date))}発、公開データでは` : ""}${clock(L.dep)}発（乗車する停留所：${stopName(L.legs[0].from)}）、${full(state.from)} ${clock(L.reach)}着です。${K ? `ほかに、事前の予約が必要な帰りの便（${clock(K.dep)}発）があります。` : ""}${must}${go}${state1(L, state.date)}${missText()}時刻は公開データに基づきます。お出かけの前に、事業者の公式の時刻表をご確認ください。`;
  if (!L && !K) return;
  try {
    if (navigator.share) await navigator.share({ text, url: location.href });
    else { await navigator.clipboard.writeText(text + "\n" + location.href); $("msg").textContent = "共有する文をコピーしました。メールなどに貼り付けてください。"; $("msg").scrollIntoView({ block: "center" }); }
  } catch { /* 共有をやめたとき */ }
}
function printAll() { const was = opened.has("table"); opened.add("table"); render(); print(); if (!was) { opened.delete("table"); render(); } }

/* ---------- 日帰りできる行き先を探す ---------- */
const LEGEND = [[300, "5時間以上", "s4"], [180, "3時間以上5時間未満", "s3"], [120, "2時間以上3時間未満", "s2"], [60, "1時間以上2時間未満", "s1"]];
const level = (s) => LEGEND.find(([v]) => s >= v)?.[2] || "s1";
const color = (s) => getComputedStyle(document.documentElement).getPropertyValue("--color-stay-" + level(s).slice(1)).trim();
const rough = (m) => (m >= 60 ? `約${Math.floor(m / 60)}時間${m % 60 >= 30 ? "30分" : ""}` : `約${Math.floor(m / 10) * 10}分`);
/** 一覧の最終便。数分ずれることがあるため、早い側の 10 分単位で書く */
const about10 = (m) => `${clock(m - (m % 10))}頃`;
/** 直線距離。1km 未満は m、10km 未満は小数第 1 位まで */
const far = (k) => (k < 0.95 ? `${Math.max(1, Math.round(k * 20)) * 50}m` : k < 9.95 ? `${k.toFixed(1)}km` : `${Math.round(k)}km`);
const dot = () => (map.getZoom() <= 9 ? 3 : map.getZoom() <= 11 ? 5 : 7);
let mapMin = 0; // 一覧を作った時刻
/** T.options と同じ行き方を、早い順（t から）か遅い順に 1 つずつ求める。一覧で、必要な分だけを調べるため */
function* rides(net, a, b, n, t) {
  for (let up = t != null, at = up ? t : 5e8; ; ) {
    let from = at;
    if (!up) { const p = T.pick(T.scan(net, "rev", b, -at, n, a), a); if (!p) return; from = -p.t; }
    const f = T.pick(T.scan(net, "fwd", a, from, n, b), b); if (!f) return;
    const back = T.scan(net, "rev", b, -f.t, n, a), j = T.journey(back, a, T.pick(back, a)); yield j;
    at = up ? j.leave0 + 1 : f.t - 1;
  }
}
/** T.options のうち、条件 ok に合う最初の便（t を渡したとき）か、最後の便 */
function pickRide(net, a, b, date, now, t, ok, round, end) {
  // 途中の停留所から乗る計算の便は、出発地の停留所で乗る形に直すと、歩く分だけ出発が遅くなることがある
  const foot = Math.max(...T.exits(a).values()), up = t != null; if (up) t -= foot;
  const d = rides(net, a, b, 1, t), known = []; let over = false, best = null;
  const more = () => { if (over) return null; const x = d.next(); if (x.done) { over = true; return null; } known.push(x.value); return x.value; };
  const take = (j) => { for (const k of tidy([j], a, b, date, now)) if (ok(k) && (!best || (up ? k.leave < best.leave || (k.leave === best.leave && k.reach < best.reach) : k.leave > best.leave || (k.leave === best.leave && k.reach > best.reach)))) best = k; };
  const done = (j) => (up ? j.reach > end || (best && j.leave0 > best.leave + round) : best && j.leave0 + foot < best.leave);
  for (let j; (j = more()); ) { if (done(j)) break; take(j); }
  for (const j of rides(net, a, b, 3, t)) {
    if (done(j)) break;
    if (j.rides < 2) continue;
    // 乗り換えのない便が、15 分以内の遅れで着くときは、乗り換える行き方を出さない
    while (!over && known.length && (up ? known.at(-1).reach <= j.reach + 15 : known.at(-1).leave0 + foot >= j.leave)) more();
    if (!known.some((k) => k.leave >= j.leave && k.reach <= j.reach + 15)) take(j);
  }
  return best;
}
let spots = { key: "" }; // 一覧の計算の結果（並べ替えや絞り込みのたびに、計算し直さないため）
/** 予約なしで日帰りできる停留所。停留所を選んだ後の画面（trip と plan）と同じ決まりで、案内する行きの便と、帰りの最終便を求める */
function dayTrips(date, a, t) {
  const today = date === t.date, start = today ? t.min : 0, key = [date, a, start].join();
  if (spots.key === key) return spots.res;
  const net = T.network(date, false), fwd = T.scan(net, "fwd", a, start, 3), one = T.scan(net, "fwd", a, start, 1), rev = T.scan(net, "rev", a, -5e8, 3), home = T.exits(a), res = [];
  const early = (j) => today && goBy(j, date) < t.min;
  // 時刻 at までに着く行き方のうち、いちばん遅く出発するもの
  const latest = (i, at, rides) => { const back = T.scan(net, "rev", i, -at, rides, a), p = T.pick(back, a); return p && T.journey(back, a, p); };
  // 出発地を通ったあと、近くの別の停留所にも停車する便（循環する便）。先に出発するので、あとから出て先に着く便より前に案内する
  const rounds = new Map();
  net.run.forEach(([n, shift], run) => {
    const [pi, , t0, fi] = D.trips[n], q = D.patterns[pi], at = (k) => t0 + D.profiles[fi][2 * k + 1] + shift;
    q[3].forEach((x, k) => {
      if (D.stops[x][2] !== a || q[4][k] !== "0" || at(k) < start) return;
      for (let m = k + 1; m < q[3].length - 1; m++) {
        const v = home.has(q[3][m]) ? at(m) - home.get(q[3][m]) : -1, id = `${at(k)},${v}`; if (v <= at(k)) continue;
        rounds.has(id) ? rounds.get(id)[2].add(run) : rounds.set(id, [at(k), v, new Set([run])]);
      }
    });
  });
  // 行き方 p の、最初に乗る便
  const firstRun = (q, p) => { let s = p.s, i = 0; for (let k = p.k; k > 0; k--) { i = q.ride[k][2 * s]; s = q.from[k - 1][net.fwd.from[i]]; } return net.fwd.run[i]; };
  const round = Math.max(0, ...[...rounds.values()].map(([u, v]) => v - u));
  const again = [...rounds.values()].sort((x, y) => x[0] - y[0]).map(([u, v, runs]) => ({ u, runs, scans: [T.scan(net, "fwd", a, v, 1), T.scan(net, "fwd", a, v, 3)], one: T.scan(net, "fwd", a, u, 1) }));
  D.places.forEach((_, i) => {
    const x = i === a ? null : T.pick(fwd, i), y = x && T.pick(rev, i);
    if (!y || -y.t < x.t) return;
    const z = T.journey(rev, i, y), L = tidy([z], i, a, date, t).at(-1), f = T.journey(fwd, i, x);
    // 歩ける近さの停留所、循環する便で乗り換える帰り、公式の時刻表と一致しない便は、選んだ後の画面と同じ計算をそのまま行う
    let whole = !L || (z.rides > 1 && z.leave0 > z.leave) || [...T.exits(i).keys()].some((s) => home.has(s)) || realDep(f, date) != null, go = null;
    if (!whole) {
      const d = T.pick(one, i); let j = f;
      if (f.rides > 1 && d) {
        // 乗り換えのない便が、15 分以内の遅れで着くか、先に出発するときは、その便を案内する
        if (T.journey(one, i, d).reach <= f.reach + 15) j = T.journey(one, i, d);
        else if (-y.t >= d.t) { const p = latest(i, d.t, 1), q = latest(i, x.t, 3); if (p && q && p.leave < q.leave) j = p; }
      }
      go = tidy([j], a, i, date, t).find((k) => !early(k)); whole = !go;
      let out = null; // 案内する行きの便を、いちばん遅く出発する乗り方に直したもの
      for (const w of go ? again : []) for (const q of w.scans) {
        if (w.u >= (out ? out.leave : go.arr)) break;
        const p = T.pick(q, i); let k = p && w.runs.has(firstRun(q, p)) && T.journey(q, i, p); if (!k || k.leave >= k.leave0) continue;
        out ||= latest(i, j.legs.at(-1).arr + T.exits(i).get(j.legs.at(-1).to), j.rides > 1 ? 3 : 1) || go; if (k.leave >= out.leave) continue;
        const n1 = latest(i, p.t, k.rides > 1 ? 3 : 1), l1 = n1 && n1.legs[0];
        if (n1 && n1.leave0 > k.leave0) { if (n1.leave >= Math.min(n1.leave0, out.leave) || ![...w.runs].some((x) => net.run[x][0] === l1.trip && net.run[x][1] === l1.shift)) continue; k = n1; }
        const d = k.rides > 1 && T.pick(w.one, i); if (d && T.journey(w.one, i, d).reach <= k.reach + 15) continue;
        const e = tidy([k], a, i, date, t).find((n) => !early(n) && T.stay(n, L) != null); if (e && e.leave < out.leave) go = out = e;
      }
    }
    if (whole) {
      const last = pickRide(net, i, a, date, t, null, () => true), k = last && pickRide(net, a, i, date, t, start, (j) => !early(j) && T.stay(j, last) != null, round, last.leave + 5);
      if (k) res.push({ place: i, last: Math.min(last.dep, depOf(last, date)), stay: T.stay(k, last) });
    } else if (T.stay(go, L) != null) res.push({ place: i, last: Math.min(L.dep, depOf(L, date)), stay: T.stay(go, L) });
  });
  spots = { key, res }; return res;
}
function renderMap() {
  const msg = $("map-msg"), list = $("map-list");
  $("stay").innerHTML = STAYS.map(([v, n]) => `<option value="${v}"${v === state.stay ? " selected" : ""}>${n}</option>`).join("");
  $("kind").innerHTML = KINDS.map(([n], k) => `<option value="${k}"${k === state.kind ? " selected" : ""}>${n}</option>`).join("");
  $("sort").innerHTML = SORTS.map((n, k) => `<option value="${k}"${k === state.sort ? " selected" : ""}>${n}</option>`).join("");
  const none = state.from < 0; mapMin = now().min;
  $("map").hidden = $("legend").hidden = $("list-head").hidden = $("sort-box").hidden = none; $("map-more").hidden = true;
  if (none) { msg.innerHTML = "<p>出発地を指定すると、日帰りできる行き先を表示します。</p>"; list.innerHTML = $("map-hint").textContent = ""; return; }
  $("legend").innerHTML = "<span>滞在可能時間：</span>" + LEGEND.filter(([v]) => v >= state.stay).map(([, n, c]) => `<span><i class="${c}"></i>${n}</span>`).join("") + `<span><i class="ring"></i>観光地・温泉・市場</span><span class="src">地図：<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>、<a href="https://leafletjs.com/" target="_blank" rel="noopener">Leaflet</a></span>`;
  const t = now(), start = state.date === t.date ? t.min : 0, re = KINDS[state.kind][1];
  const home = D.places[state.from].p;
  const km = (p) => Math.hypot((p[0] - home[0]) * 111.3, (p[1] - home[1]) * 92.9);
  const date = state.date, i0 = T.dayIndex(date), stops = D.cautions.filter((c) => isStop(c) && c.days.includes(i0));
  let ok = dayTrips(date, state.from, t).filter((x) => x.stay >= state.stay && (!re || re.test(D.places[x.place].n)));
  // 市町村の案内で運休の日は、その事業者の便で往復する停留所を除く
  let cut = [];
  if (stops.length) {
    const served = new Set(D.patterns.filter((p) => stops.some((c) => c.op === D.routes[p[0]][0])).flatMap((p) => p[3].map((s) => D.stops[s][2])));
    const was = ok.length;
    ok = ok.filter((x) => { if (!served.has(state.from) && !served.has(x.place)) return true; const r = T.roundTrip(date, state.from, x.place), go = r.out.find((j) => j.leave >= start && T.stay(j, r.last) != null); return !suspended(r, go || null, date); });
    if (ok.length < was) cut = stops;
  }
  const miss = missing(date), old = date < t.date;
  const close = (x) => km(D.places[x.place].p) < 1;
  const key = (x) => (state.sort === 0 ? (SIGHTS.test(D.places[x.place].n) ? 0 : close(x) ? 2 : 1) : state.sort === 2 ? -Math.floor(x.stay / 30) : 0);
  ok.sort((x, y) => key(x) - key(y) || km(D.places[x.place].p) - km(D.places[y.place].p));
  msg.innerHTML = `${old ? oldNote(t) : ""}<h2 class="flow"><span>日帰りできる停留所</span><span class="nb">${ok.length}か所</span></h2><p>${jday(state.date)}${start ? `${clock(start)}以降` : ""}に${esc(full(state.from))}を出発し、${span(state.stay)}以上滞在する場合の結果です。行きか帰りに予約が必要な停留所は、含めていません。停留所を指定して検索すると、予約が必要な便も確認できます。</p>${miss.length ? missNote(miss) : ""}${cut.map((c) => `<div class="note strong"><h2>${ph(`${short(D.ops[c.op])}の案内では、|この日は|運休です`)}</h2><p>${esc(D.ops[c.op].feed)}で往復する停留所は、含めていません。</p></div>`).join("")}${isYearEnd(date) ? `<div class="note strong"><h2>${ph("年末年始は、|運休や|時刻の変更が|多い時期です")}</h2><p>表示している時刻は、公式の年末年始の案内と照合していません。お出かけの前に、必ず事業者にご確認ください。</p></div>` : HOLIDAYS.includes(date) ? `<div class="note"><h2>祝日です</h2><p>祝日は、平日と異なる時刻で運行する場合があります。</p></div>` : ""}`;
  const count = (g) => ok.filter((x) => key(x) === g).length;
  const n = more ? ok.length : Math.min(NEAREST, ok.length);
  $("map-hint").textContent = !ok.length ? "予約なしで日帰りでき、条件に一致する停留所はありません。滞在時間を短くするか、別の日付を指定してください。" : `時刻は概算です。停留所を選択すると、分単位の時刻と、公式の時刻表との照合の状態を表示します。距離は、${label(state.from)}からの直線距離です。`;
  $("list-head").hidden = $("sort-box").hidden = !ok.length; $("map-more").hidden = n >= ok.length; $("map-more").textContent = `残りの${ok.length - n}か所を表示`;
  // 観光地など、直線で 1km 以上離れた停留所、近くの停留所の順に分ける
  const groups = state.sort === 0 && !re ? [["観光地・温泉・市場（近い順）", 0], ["その他の停留所（近い順）", 1], [`${esc(label(state.from))}から直線で1km未満の停留所（近い順）`, 2]].map(([n, g]) => { const k = ok.findIndex((x) => key(x) === g); return [k, n, count(g)]; }).filter(([k]) => k >= 0) : [];
  if (groups.length > 1) msg.innerHTML += `<p>内訳：${groups.map(([, n, c]) => `<span class="ib">${n.replace("（近い順）", "")} ${c}か所</span>`).join("、")}</p>`;
  const head = (k) => { const g = groups.find(([x]) => x === k); return g ? `<li class="head flow"><span>${g[1]}</span><span>${g[2]}か所</span></li>` : ""; };
  list.innerHTML = ok.slice(0, n).map((x, k) => `${head(k)}<li><button type="button" data-go="${x.place}"><i class="${level(x.stay)}"></i><span><u>${nm(D.places[x.place].n)}</u><small>${esc(town(x.place))} <span class="nb">直線${far(km(D.places[x.place].p))}</span></small></span><b>${rough(x.stay)}</b><b>${about10(x.last)}</b></button></li>`).join("");
  if (!window.L || !ok.length) { $("map").hidden = $("legend").hidden = true; return; }
  if (!map) {
    map = window.L.map("map", { preferCanvas: true, attributionControl: false }); // 出典は、点や名称を隠さないように、地図の下に書く
    window.L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", { maxZoom: 18, opacity: 0.6 }).addTo(map);
    layer = window.L.layerGroup().addTo(map);
    // 広い範囲を見ているときは点を小さくし、地名を隠さない
    map.on("zoomend", () => { layer.eachLayer((c) => c.options.dot && c.setRadius(dot())); names(); });
    map.on("moveend", names);
  }
  map.invalidateSize(); layer.clearLayers(); sights = [];
  const css = getComputedStyle(document.documentElement), ink = css.getPropertyValue("--color-ink").trim(), edge = css.getPropertyValue("--color-accent").trim();
  const seen = (x) => SIGHTS.test(D.places[x.place].n);
  for (const x of [...ok.filter((x) => !seen(x)).reverse(), ...ok.filter(seen).reverse()]) {
    const p = D.places[x.place], box = document.createElement("div");
    box.innerHTML = `<b>${esc(full(x.place))}</b><br>滞在可能時間：${rough(x.stay)}<br>帰りの最終便：${about10(x.last)}<br><a href="#" data-go="${x.place}">時刻表を表示</a>`;
    box.querySelector("a").onclick = (e) => { e.preventDefault(); goTo(x.place); };
    // 観光地・温泉・市場は、二重の丸と名称で、ほかの停留所と見分けられるようにする
    if (seen(x)) { window.L.circleMarker(p.p, { radius: 8, color: ink, weight: 2, fillColor: "#fff", fillOpacity: 1 }).bindPopup(box).addTo(layer); sights.unshift(p); }
    window.L.circleMarker(p.p, { dot: !seen(x), radius: seen(x) ? 5 : dot(), color: edge, weight: 1, fillColor: color(x.stay), fillOpacity: 1 }).bindPopup(box).addTo(layer);
  }
  window.L.circleMarker(home, { radius: 9, color: ink, weight: 4, fillColor: "#fff", fillOpacity: 1 }).bindTooltip(label(state.from), { permanent: true, direction: "left", offset: [-10, 0] }).addTo(layer);
  const pts = [home, ...ok.map((x) => D.places[x.place].p)];
  map.fitBounds(window.L.latLngBounds(pts).pad(0.04), { maxZoom: 13 });
  layer.eachLayer((c) => c.options.dot && c.setRadius(dot())); names();
}
/** 地図に観光地などの名称を出す。ほかの名称や出発地と重なるものは出さない */
let sights = [], tags;
function names() {
  tags ||= window.L.layerGroup().addTo(map); tags.clearLayers();
  const size = map.getSize(), at = (p) => map.latLngToContainerPoint(p), h = at(D.places[state.from].p), hw = label(state.from).length * 14 + 34, used = [[h.x - hw, h.y - 16, h.x + 12, h.y + 16], [0, 0, 56, 90]], rings = sights.map((p) => [p, at(p.p)]);
  for (const p of sights) {
    const c = at(p.p), w = p.n.length * 14 + 6;
    for (const [x, y, dir] of [[c.x + 10, c.y, "right"], [c.x - 10 - w, c.y, "left"], [c.x - w / 2, c.y + 19, "bottom"], [c.x - w / 2, c.y - 19, "top"]]) {
      const b = [x, y - 10, x + w, y + 10];
      if (b[0] < 0 || b[1] < 0 || b[2] > size.x || b[3] > size.y || [...used, ...rings.filter(([q]) => q !== p).map(([, r]) => [r.x - 11, r.y - 11, r.x + 11, r.y + 11])].some((u) => b[0] < u[2] && b[2] > u[0] && b[1] < u[3] && b[3] > u[1])) continue;
      used.push(b); window.L.tooltip({ permanent: true, direction: dir, offset: { right: [10, 0], left: [-10, 0], bottom: [0, 9], top: [0, -9] }[dir], className: "tag" }).setLatLng(p.p).setContent(esc(p.n)).addTo(tags); break;
    }
  }
}
function goTo(i) { state.to = i; if (located === "to") located = ""; $("to").value = label(i); view = "trip"; mode = "go"; changed(); scrollTo({ top: 0 }); }

/* ---------- データの説明 ---------- */
function about() {
  $("about-body").innerHTML = `
  <h3>計算の方法</h3><p>乗り換えは2回までです。乗り換えには、徒歩の時間のほかに5分以上の余裕を設けています（事業者が待ち合わせを指定している乗り継ぎを除く）。300メートル以内にある停留所の間は、徒歩で移動する経路も計算しています。乗り継ぎの便は、待ち合わせをせずに発車することがあります。行き先を探す画面の距離は直線距離で、時刻は概算です。予約が必要な便は最終便に含めず、分けて表示しています。</p>
  <h3>対象外の交通機関</h3><p>JR と土佐くろしお鉄道の列車、タクシー、停留所のない区域型の予約バスは対象外です。${D.excluded.map((x) => `${esc(x[0])}の${esc(x[1])}（${esc(x[2])}）`).join("、")}も除外しています。遅延と当日の運休は反映されません。</p>
  <h3>公式の時刻表に合わせて修正した箇所</h3>${D.fixes.map((x) => `<p>${jday(x.date)}${x.since ? "から" : ""}の${esc(x.name)}：${esc(x.why)}。<a href="${link(x.url)}" target="_blank" rel="noopener">${page(x.url)}</a></p>`).join("")}
  <h3>公式の時刻表・案内と一致せず、注意を表示している箇所</h3>${D.cautions.map((c) => `<p>${esc(D.ops[c.op].name)}（${esc(c.when)}）：${esc(c.text)}<a href="${link(c.url)}" target="_blank" rel="noopener">${page(c.url)}</a></p>`).join("")}
  <h3 id="checks">公式の時刻表との照合</h3><p>事業者や市町村が公開している時刻表と、このアプリの時刻を照合した結果です。照合した日より後の変更は、反映されていない場合があります。</p>
  ${[...new Set([2, 1, 0].flatMap((k) => D.ops.filter((o) => o.check[0] === k).map(checkText).sort()))].map((x) => { const g = D.ops.filter((o) => checkText(o) === x), k = g[0].check[0]; return `<p><span class="check chk c${k}">${x}</span>（${g.length}件）</p><ul class="checks">${g.map((o) => `<li>${esc(o.name)}（${esc(o.feed)}）${k ? `<br>照合した日：${jday(o.check[1])}<br>照合の範囲：${esc(o.check[2])}${differ(o)}` : ""}</li>`).join("")}</ul>`; }).join("")}
  <h3>時刻のデータ</h3><p><a href="https://gtfs-data.jp/" target="_blank" rel="noopener">GTFS データリポジトリ</a>で公開されている次の ${D.ops.length} 件（クリエイティブ・コモンズ 表示 4.0 国際）を加工して作成しました。取得日：${ymd(D.built)}</p>
  <table>${D.ops.map((o) => `<tr><td>${esc(o.name)}<br><a href="${link(o.page)}" target="_blank" rel="noopener">${esc(o.feed)}</a></td><td><a href="${link(o.licenseUrl)}" target="_blank" rel="noopener">${esc(o.license)}</a><br>${ymd(o.from)}から${ymd(o.to)}まで${o.trips ? "" : "<br>この期間の運行日が登録されていないため、表示されません"}</td></tr>`).join("")}</table>
  <h3>地図と市町村名</h3><p>地図は国土地理院の地理院タイルです。市町村名は「国土数値情報（行政区域データ）」（国土交通省、CC BY 4.0）を加工して付与しました。地図の表示には Leaflet（BSD 2-Clause）を使用しています。</p>
  <h3>記録する情報</h3><p>選択した停留所は、この端末の中だけに保存します。現在地は近くの停留所を検索するときだけ使用し、外部には送信しません。</p>`;
}

/* ---------- 始める ---------- */
async function start() {
  try { const r = await fetch("data/kochi.json?v=4"); D = amend(await r.json()); T = new Timetable(D); }
  catch {
    draw(`<section class="intro"><h2>${ph("時刻表のデータを|読み込めませんでした")}</h2><p>通信環境を確認し、再度読み込んでください。</p><button type="button" class="btn" id="reload">再度読み込む</button></section>`);
    $("reload").onclick = () => location.reload(); return;
  }
  prepare();

  $("modes-head").textContent = "利用する場面を選択してください";
  document.querySelectorAll("[disabled]").forEach((x) => (x.disabled = false));
  const boxes = { from: combo("from", "from"), to: combo("to", "to") };
  const q = new URLSearchParams(location.hash.slice(1)), t = now();
  let saved = ""; try { saved = localStorage.getItem("kaeri-from") || ""; } catch { /* 読めない設定のとき */ }
  state.from = decode(q.get("from") || saved); restored = !q.get("from") && state.from >= 0; state.to = decode(q.get("to"));
  // 名称だけのアドレスで、同じ名称の停留所が 2 か所以上あるときは、候補から選んでもらう
  const vague = (k) => { const n = (q.get(k) || "").split("~")[0]; return state[k] < 0 && (alike.get(hira(n)) || []).length > 1 ? n : label(state[k]); };
  const asked = q.get("date") || "", ms = Date.parse(asked + "T00:00:00Z"); // 2 月 30 日のような、存在しない日付は使わない
  state.date = /^\d{4}-\d\d-\d\d$/.test(asked) && ms === ms && plus(asked, 0) === asked ? asked : t.date;
  if (q.get("view") === "map") view = "map";
  // 状況は端末に残さない。アドレスに書いてあるときだけ使い、前からあるアドレス（状況が無く、停留所がある）は「これから出かける」とみなす
  mode = ["go", "back"].includes(q.get("mode")) ? q.get("mode") : q.get("from") || q.get("to") ? "go" : "";
  $("from").value = vague("from"); $("to").value = vague("to");
  $("date").min = D.base; $("date").max = plus(D.base, D.days - 1);

  $("form").addEventListener("submit", (e) => e.preventDefault());
  $("today").onclick = () => { state.date = now().date; changed(); };
  $("tomorrow").onclick = () => { state.date = plus(now().date, 1); changed(); };
  $("date").onchange = (e) => { if (e.target.value) { state.date = e.target.value; changed(); } };
  $("date").onclick = (e) => { try { e.target.showPicker(); } catch { /* 日付の一覧を自分で開けないブラウザーでは、入力欄の動きに任せる */ } };
  $("stay").onchange = (e) => { state.stay = +e.target.value; more = false; render(); };
  $("sort").onchange = (e) => { state.sort = +e.target.value; more = false; render(); };
  $("kind").onchange = (e) => { state.kind = +e.target.value; more = false; render(); };
  document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => { if (view === "map" && b.dataset.view === "trip") mode = "go"; view = b.dataset.view; save(); render(); }));
  document.querySelectorAll("#modes button").forEach((b) => (b.onclick = () => {
    if (mode === b.dataset.mode) return;
    // 現在地から選んだ停留所は、「外出先から帰る」では乗車する停留所にする。ほかの停留所は、帰りの向きを変えずに欄の名前だけが変わる
    if (b.dataset.mode === "back" && located === "from") { [state.from, state.to] = [state.to, state.from]; [$("from").value, $("to").value] = [$("to").value, $("from").value]; located = "to"; }
    mode = b.dataset.mode; changed();
  }));
  const here = (key) => {
    if (!navigator.geolocation) { $("msg").textContent = "この端末では、現在地を利用できません。停留所の名称を入力してください。"; return; }
    $("msg").textContent = "現在地の近くの停留所を検索しています。";
    navigator.geolocation.getCurrentPosition((g) => {
      const c = [g.coords.latitude, g.coords.longitude], m = (p) => Math.hypot((p[0] - c[0]) * 111320, (p[1] - c[1]) * 92900);
      const near = D.places.map((p, i) => [m(p.p), i]).sort((x, y) => x[0] - y[0]).slice(0, 8);
      $("msg").textContent = near[0][0] > 5000 ? "現在地の近くに停留所がありません。高知県外にいる場合は、停留所の名称を入力してください。" : "";
      if (near[0][0] <= 5000) { $(key).focus(); boxes[key].show(near.map((x) => x[1]), near.map((x) => (x[0] < 1000 ? `約${Math.round(x[0] / 10) * 10}m` : `約${(x[0] / 1000).toFixed(1)}km`))); }
    }, () => { $("msg").textContent = "現在地を取得できませんでした。停留所の名称を入力してください。"; }, { timeout: 10000, maximumAge: 60000 });
  };
  document.querySelectorAll("[data-here]").forEach((x) => (x.onclick = () => here(x.dataset.here)));
  $("trip").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const d = b.dataset;
    if (d.a) { located = ""; mode ||= "go"; state.from = +d.a; state.to = +d.b; $("from").value = label(state.from); $("to").value = label(state.to); changed(); }
    else if (d.pick) { if (located === d.key) located = ""; state[d.key] = +d.pick; $(d.key).value = label(+d.pick); changed(); }
    else if (d.out) { outPick = d.out; if (made) keep("out", outPick, made.r.out, made.r.outBooking, made.r.heldOut); render(); $("trip").querySelector(`[data-out="${d.out}"]`)?.focus({ preventScroll: true }); }
    else if (d.close) { const key = d.close === "out" ? outPick : backPick; d.close === "out" ? (outPick = null) : (backPick = null); render(); $("trip").querySelector(`[data-${d.close}="${key}"]`)?.focus({ preventScroll: true }); }
    else if (d.back) { backPick = backPick === d.back ? null : d.back; if (made) keep("back", backPick, made.r.back, made.r.backBooking, made.r.heldBack); render(); $("trip").querySelector(`[data-back="${d.back}"]`)?.focus({ preventScroll: true }); }
    else if (d.open) { opened.add(d.open); render(); }
    else if (d.date) { state.date = d.date; changed(); scrollTo({ top: 0 }); }
    else if (d.act === "ics") ics(); else if (d.act === "share") share(); else if (d.act === "print") printAll();
    else if (d.act === "checks") { $("about").open = true; $("checks").scrollIntoView(); }
  });
  $("map-view").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.id === "map-more") { more = true; render(); } else if (b.dataset.go) goTo(+b.dataset.go); else if (b.dataset.date) { state.date = b.dataset.date; changed(); }
  });
  about(); render();
  clearInterval(timer);
  // 開いたまま日付が変わったときは、「本日」を新しい日付に切り替える
  let day = now().date;
  const tick = () => {
    if (document.hidden) return;
    const d = now().date;
    if (d !== day) { const was = day; day = d; if (state.date === was && T.inRange(d)) { state.date = d; changed(); } else render(); return; }
    // 本日以外の日付でも、予約の締め切りを過ぎると内容が変わる。停留所の入力の途中では、書き換えない
    if (typing() || fault) return;
    if (view === "trip") renderTrip();
    // 行き先の一覧は、10 分ごとに、これから出発できる便で作り直す
    if (view === "map" && state.date === d && state.from >= 0 && now().min - mapMin >= 10) renderMap();
  };
  timer = setInterval(tick, 30000); document.addEventListener("visibilitychange", tick); addEventListener("pageshow", (e) => e.persisted && tick());
  if ("serviceWorker" in navigator && isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
}
// 開いたままのタブで、停留所や状況の違うアドレス（共有されたリンクなど）を開いたときは、読み直してその内容を出す。前の画面を残さない
addEventListener("hashchange", () => location.reload());
if (location.search) history.replaceState(null, "", location.pathname + location.hash);
start();
