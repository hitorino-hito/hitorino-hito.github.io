// 時刻表から「行き」と「帰り」を計算する。画面とは分けてあり、Node の試験からも同じものを使う。
// 時刻はすべて「その運行日の 0 時からの分」。24 時を過ぎる便は 1440 以上になる。

export const TRANSFER_MIN = 5; // 乗り継ぎに見ておく余裕（歩く時間は別に足す）
export const MAX_RIDES = 3; // 乗る回数の上限（乗り換え 2 回まで）
const INF = 1e9;

export class Timetable {
  constructor(data) {
    this.d = data;
    this.near = data.stops.map((_, i) => [[i, 0]]);
    for (const [a, b, m] of data.walks) {
      this.near[a].push([b, m]);
      this.near[b].push([a, m]);
    }
    // 事業者が待ち合わせを指定した乗り継ぎでは、余裕の 5 分を足さない
    const n = data.stops.length, timed = new Set((data.timed || []).map(([a, b]) => a * n + b));
    this.slack = (a, b) => (timed.size && timed.has(a * n + b) ? 0 : TRANSFER_MIN);
    this.cache = new Map();
  }

  /** 日付（YYYY-MM-DD）を、データの最初の日からの日数にする */
  dayIndex(iso) {
    return Math.round((Date.parse(iso + "T00:00:00Z") - Date.parse(this.d.base + "T00:00:00Z")) / 864e5);
  }

  inRange(iso) {
    const i = this.dayIndex(iso);
    return i >= 0 && i < this.d.days;
  }

  runs(trip, day) {
    return day >= 0 && day < this.d.days && this.d.services[this.d.trips[trip][1]][day] === "1";
  }

  /** その日に動く便を、停留所から次の停留所までの区間に分けて、発車の順に並べる。
   *  booking=false のときは、予約が要る停留所からは乗れないものとする。
   *  前の日の便のうち 24 時を過ぎて走る分も入れる。 */
  network(iso, booking, asOf = null) {
    // 予約の締め切りは何日も先の日には関係しないので、近い日だけ「今」を見る
    if (asOf && (!booking || this.dayIndex(iso) - this.dayIndex(asOf.date) > 7)) asOf = null;
    const key = iso + booking + (asOf ? asOf.date + asOf.min : "");
    if (this.cache.has(key)) return this.cache.get(key);
    const day = this.dayIndex(iso);
    const { trips, patterns, profiles } = this.d;
    const run = []; // [便の番号, ずらす分]
    trips.forEach((t, i) => {
      if (this.runs(i, day)) run.push([i, 0]);
      const prof = profiles[t[3]];
      if (this.runs(i, day - 1) && t[2] + prof[prof.length - 1] >= 1440) run.push([i, -1440]);
    });
    const fwd = [], rev = [];
    run.forEach(([ti, shift], r) => {
      const [pi, , start, fi] = trips[ti];
      const [, , , st, pick, drop, book] = patterns[pi];
      const p = profiles[fi];
      for (let k = 0; k + 1 < st.length; k++) {
        const dep = start + p[2 * k + 1] + shift, arr = start + p[2 * k + 2] + shift;
        if (dep < 0) continue; // 0 時より前に出た区間は、前の日の分
        const can = pick[k] !== "1" && (pick[k] !== "2" || (booking && !this.tooLate(iso, dep, book && book[k] >= 0 ? this.d.bookings[book[k]] : null, asOf)));
        const off = drop[k + 1] !== "1" && (booking || drop[k + 1] !== "2");
        fwd.push([dep, arr, st[k], st[k + 1], r, k, can, off]);
        // 時間を裏返した網。これを同じ手順で解くと「いちばん遅い発車」が出る
        rev.push([-arr, -dep, st[k + 1], st[k], r, -k, off, can]);
      }
    });
    const cmp = (a, b) => a[0] - b[0] || a[4] - b[4] || a[5] - b[5];
    fwd.sort(cmp); rev.sort(cmp);
    const net = { run, fwd: pack(fwd), rev: pack(rev) };
    if (this.cache.size > 5) this.cache.clear();
    this.cache.set(key, net);
    return net;
  }

  /** 予約の締め切りを過ぎているか。asOf は今の日付と分。期限がデータに無いときは、過ぎていないものとする */
  tooLate(iso, dep, rule, asOf) {
    if (!asOf || !rule) return false;
    const now = (this.dayIndex(asOf.date) - this.dayIndex(iso)) * 1440 + asOf.min;
    if (rule.type === 1) return now > dep - rule.min;
    if (rule.type !== 2) return false;
    const [h, m] = (rule.time || "24:00").split(":").map(Number);
    return now > h * 60 + m - rule.day * 1440;
  }

  /** ある場所から time 以降に出たとき、全停留所へいちばん早く着く時刻を、乗る回数ごとに求める */
  scan(net, dir, place, time, rides, target) {
    const c = net[dir], n = this.d.stops.length, near = this.near;
    const arr = [], ride = [], board = [], from = [], on = [];
    for (let k = 0; k <= rides; k++) {
      arr.push(new Int32Array(n).fill(INF)); board.push(new Int32Array(n).fill(INF));
      ride.push(new Int32Array(2 * n).fill(-1)); from.push(new Int32Array(n).fill(-1));
      on.push(new Int32Array(net.run.length).fill(-1));
    }
    const home = this.d.places[place].s;
    for (const s of home) for (const [q, w] of near[s]) {
      const t = time + (this.d.stops[q][2] === place ? 0 : w);
      if (t < board[0][q]) { board[0][q] = t; from[0][q] = s; }
    }
    const goal = target == null ? null : this.exits(target);
    let best = INF, i = lower(c.dep, time);
    for (; i < c.n; i++) {
      if (c.dep[i] > best) break;
      const r = c.run[i];
      let again = false; // 同じ分に着いて同じ分に出る待ち合わせがあれば、その分の区間をもう一度見る
      for (let k = 1; k <= rides; k++) {
        if (on[k][r] < 0) {
          if (!c.can[i] || board[k - 1][c.from[i]] > c.dep[i]) continue;
          on[k][r] = i;
        }
        const to = c.to[i], a = c.arr[i];
        if (c.off[i] && a < arr[k][to]) {
          arr[k][to] = a; ride[k][2 * to] = on[k][r]; ride[k][2 * to + 1] = i;
          if (goal && goal.has(to)) best = Math.min(best, a + goal.get(to));
          if (k < rides) for (const [q, w] of near[to]) {
            const t = a + w + (dir === "fwd" ? this.slack(to, q) : this.slack(q, to));
            if (t < board[k][q]) { board[k][q] = t; from[k][q] = to; again ||= t === c.dep[i]; }
          }
        }
      }
      if (again) i = lower(c.dep, c.dep[i]) - 1;
    }
    return { arr, ride, from, dir, net, place };
  }

  /** 場所の停留所と、そこから歩ける停留所（歩く分つき） */
  exits(place) {
    const m = new Map();
    for (const s of this.d.places[place].s) for (const [q, w] of this.near[s]) {
      const v = this.d.stops[q][2] === place ? 0 : w;
      if (!m.has(q) || v < m.get(q)) m.set(q, v);
    }
    return m;
  }

  /** scan の結果から、その場所に着く最良の時刻と、いちばん乗り換えの少ない行き方を選ぶ */
  pick(res, place) {
    let best = null;
    const ex = this.exits(place);
    for (let k = 1; k < res.arr.length; k++) for (const [s, w] of ex) {
      const t = res.arr[k][s] + w;
      if (res.arr[k][s] < INF && (!best || t < best.t || (t === best.t && k === best.k && w < best.w))) best = { t, k, s, w };
    }
    return best;
  }

  /** 選んだ行き方を、乗る便と歩く区間の並びにする */
  journey(res, place, b) {
    const c = res.net[res.dir], legs = [];
    let s = b.s;
    for (let k = b.k; k > 0; k--) {
      const i = res.ride[k][2 * s], j = res.ride[k][2 * s + 1];
      const [ti, shift] = res.net.run[c.run[i]];
      const leg = res.dir === "fwd"
        ? { trip: ti, shift, from: c.from[i], to: c.to[j], dep: c.dep[i], arr: c.arr[j], k0: c.k[i], k1: c.k[j] + 1 }
        : { trip: ti, shift, from: c.to[j], to: c.from[i], dep: -c.arr[j], arr: -c.dep[i], k0: -c.k[j], k1: -c.k[i] + 1 };
      legs.push(leg);
      s = res.from[k - 1][c.from[i]];
    }
    if (res.dir === "fwd") legs.reverse();
    const a = res.dir === "fwd" ? res.place : place, z = res.dir === "fwd" ? place : res.place;
    // 同じ便が選んだ場所の停留所にも止まるなら、歩かずにそこで乗り降りする
    const first = legs[0], last = legs[legs.length - 1], leave0 = first.dep - this.exits(a).get(first.from);
    this.shift(first, a, -1); this.shift(last, z, 1);
    const w0 = this.exits(a).get(first.from), w1 = this.exits(z).get(last.to);
    return { legs, walkIn: w0, walkOut: w1, dep: first.dep, arr: last.arr, leave: first.dep - w0, reach: last.arr + w1,
      leave0, rides: legs.length, booking: legs.some((l) => this.needsBooking(l)) };
  }

  shift(leg, place, way) {
    const [pi, , start, fi] = this.d.trips[leg.trip], [, , , st, pick, drop] = this.d.patterns[pi], p = this.d.profiles[fi];
    const at = way < 0 ? leg.from : leg.to;
    if (this.d.stops[at][2] === place) return;
    for (let k = way < 0 ? leg.k0 - 1 : leg.k1 + 1; k >= 0 && k < st.length; k += way) {
      if (this.d.stops[st[k]][2] !== place) continue;
      if (way < 0) {
        const t = start + p[2 * k + 1] + leg.shift;
        if (pick[k] !== "0" || t < 0) return;
        leg.k0 = k; leg.from = st[k]; leg.dep = t;
      } else {
        if (drop[k] !== "0") return;
        leg.k1 = k; leg.to = st[k]; leg.arr = start + p[2 * k] + leg.shift;
      }
      return;
    }
  }

  needsBooking(leg) {
    const p = this.d.patterns[this.d.trips[leg.trip][0]];
    return p[4][leg.k0] === "2" || p[5][leg.k1] === "2";
  }

  bookingRule(leg) {
    const p = this.d.patterns[this.d.trips[leg.trip][0]];
    const i = p[6] ? p[6][leg.k0] : -1;
    return i >= 0 ? this.d.bookings[i] : null;
  }

  /** 2 つの場所のあいだの行き方を、発車の早い順に全部出す（後から出て先に着くものがある行き方は除く） */
  profile(iso, a, b, booking, rides = MAX_RIDES, asOf = null) {
    const net = this.network(iso, booking, asOf), out = [];
    let t = 0;
    for (let guard = 0; guard < 400; guard++) {
      const f = this.pick(this.scan(net, "fwd", a, t, rides, b), b);
      if (!f) break;
      const back = this.scan(net, "rev", b, -f.t, rides, a);
      const p = this.pick(back, a);
      const j = this.journey(back, a, p);
      const prev = out.at(-1);
      if (!prev || prev.leave !== j.leave || prev.reach !== j.reach) out.push(j);
      t = j.leave0 + 1;
    }
    return out;
  }

  /** 画面に出す行き方。乗り換えなしで行けるなら、少し早く着くだけの乗り換えは出さない */
  options(iso, a, b, booking, asOf = null) {
    const direct = this.profile(iso, a, b, booking, 1, asOf);
    const all = this.profile(iso, a, b, booking, MAX_RIDES, asOf);
    const keep = all.filter((j) => j.rides > 1 && !direct.some((d) => d.leave >= j.leave && d.reach <= j.reach + 15));
    return [...direct, ...keep].sort((x, y) => x.leave - y.leave || x.reach - y.reach);
  }

  /** 行きと帰りをまとめる。予約の要る便は、要らない便とは分けて返す。asOf を渡すと、予約の締め切りを過ぎた便を除く */
  roundTrip(iso, a, b, asOf = null) {
    const out = this.options(iso, a, b, false), back = this.options(iso, b, a, false);
    const last = back.at(-1) || null;
    const lastDirect = back.filter((j) => j.rides === 1).at(-1) || null;
    const outB = this.options(iso, a, b, true, asOf).filter((j) => j.booking);
    const backB = this.options(iso, b, a, true, asOf).filter((j) => j.booking);
    return { out, back, last, lastDirect, outBooking: outB, backBooking: backB,
      lastBooking: backB.filter((j) => !last || j.leave > last.leave).at(-1) || null };
  }

  /** ある行きで着いたあと、行き先にいられる分。帰れないときは null */
  stay(out, last) {
    return last && last.leave >= out.reach ? last.leave - out.reach : null;
  }

  /** 出発地から、その日のうちに行って帰れる場所をすべて調べる（予約の要る便は使わない） */
  reachable(iso, a, from = 0) {
    const net = this.network(iso, false);
    const go = this.scan(net, "fwd", a, from, MAX_RIDES), back = this.scan(net, "rev", a, -INF / 2, MAX_RIDES);
    const res = [];
    this.d.places.forEach((_, i) => {
      if (i === a) return;
      const x = this.pick(go, i), y = this.pick(back, i);
      if (!x) return;
      const last = y ? -y.t : null;
      res.push({ place: i, reach: x.t, last, stay: last != null && last >= x.t ? last - x.t : null, rides: Math.max(x.k, y ? y.k : 0) });
    });
    return res;
  }
}

function pack(a) {
  const n = a.length, o = { n };
  ["dep", "arr", "from", "to", "run", "k"].forEach((name, c) => { o[name] = Int32Array.from(a, (x) => x[c]); });
  o.can = Uint8Array.from(a, (x) => +x[6]); o.off = Uint8Array.from(a, (x) => +x[7]);
  return o;
}

function lower(v, x) {
  let a = 0, b = v.length;
  while (a < b) { const m = (a + b) >> 1; if (v[m] < x) a = m + 1; else b = m; }
  return a;
}

export const clock = (m) => (m >= 1440 ? "翌" : "") + Math.floor((m % 1440) / 60) + ":" + String(m % 60).padStart(2, "0");
export const span = (m) => (m >= 60 ? Math.floor(m / 60) + "時間" : "") + (m % 60 || m < 60 ? (m % 60) + "分" : "");
