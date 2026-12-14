// task の業務ロジック（DOM に依存しない。ブラウザと node のテストの両方から読む）
(function (root) {
  const pad = (n) => String(n).padStart(2, '0');

  // 端末のローカル日付を 'YYYY-MM-DD' で返す
  function ymd(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function parseYmd(s) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function addDays(s, n) {
    const d = parseYmd(s);
    d.setDate(d.getDate() + n);
    return ymd(d);
  }
  // 月末を越える日付（1/31 の翌月）は月末に丸める
  function addMonths(s, n) {
    const d = parseYmd(s);
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
    return ymd(d);
  }

  // その日に「入っている予定」とみなす日付。取り組む日が優先、無ければ期限
  function dayOf(it) {
    return it.plan_date || it.due || null;
  }
  const isLive = (it) => it.status === 'active';

  function countByDay(items) {
    const m = {};
    for (const it of items) {
      if (!isLive(it)) continue;
      const d = dayOf(it);
      if (d) m[d] = (m[d] || 0) + 1;
    }
    return m;
  }

  // 翌日から 3 日間で予定数が最少の日。同数なら早い日
  function suggestDay(items, today) {
    const c = countByDay(items);
    let best = null;
    for (let i = 1; i <= 3; i++) {
      const d = addDays(today, i);
      if (best === null || (c[d] || 0) < (c[best] || 0)) best = d;
    }
    return best;
  }

  function sortKey(it) {
    return (it.due || it.plan_date || '9999-12-31') + ' ' + (it.plan_time || '99:99');
  }
  function byDue(a, b) {
    const ka = sortKey(a), kb = sortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : (a.created_at || '').localeCompare(b.created_at || '');
  }

  function listView(items, view) {
    const st = { todo: 'active', held: 'held', deleted: 'deleted' }[view];
    if (view === 'todo') return orderTodo(items.filter((it) => it.status === 'active'));
    if (st) return items.filter((it) => it.status === st).sort(byDue);
    if (view === 'done') {
      return items
        .filter((it) => it.status === 'done' || it.status === 'paid')
        .sort((a, b) => (b.completed_at || '').localeCompare(a.completed_at || ''));
    }
    return [];
  }

  // ToDo の並び: 長押しで並べ替えたもの（sort_order あり）はその順を保ち、
  // まだ並べ替えていないものは期限順で間に差し込む（整列済みの 2 列をマージする）
  function orderTodo(list) {
    const manual = list.filter((it) => it.sort_order != null).sort((a, b) => a.sort_order - b.sort_order);
    const auto = list.filter((it) => it.sort_order == null).sort(byDue);
    const out = [];
    let i = 0, j = 0;
    while (i < manual.length || j < auto.length) {
      if (j >= auto.length || (i < manual.length && byDue(auto[j], manual[i]) >= 0)) out.push(manual[i++]);
      else out.push(auto[j++]);
    }
    return out;
  }

  // リスケが必要なもの: 期限を過ぎても終わっていないもの
  function overdue(items, today) {
    return items.filter((it) => isLive(it) && it.due && it.due < today).sort(byDue);
  }
  // 期限の無い自動配置タスクで、取り組む日を過ぎたもの（黙って配置し直す）
  function stalePlaced(items, today) {
    return items.filter((it) => isLive(it) && !it.due && it.plan_date && it.plan_date < today);
  }

  function nextDue(it) {
    if (!it.due) return null;
    if (it.recur === 'monthly') return addMonths(it.due, 1);
    if (it.recur === 'yearly') return addMonths(it.due, 12);
    if (it.recur === 'days' && it.recur_days > 0) return addDays(it.due, it.recur_days);
    return null;
  }

  // 期間内（due が [from, to]）の支出。支払い済み＋未払い
  function expensesIn(items, from, to) {
    return items.filter(
      (it) => it.kind === 'expense' && it.due && it.due >= from && it.due <= to &&
        ['active', 'paid', 'held'].includes(it.status)
    );
  }
  function monthRange(ym) {
    const [y, m] = ym.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    return [`${ym}-01`, `${ym}-${pad(last)}`];
  }

  function heldTooLong(items, nowMs) {
    return items.filter(
      (it) => it.status === 'held' && it.held_at && !it.hold_notified &&
        nowMs - Date.parse(it.held_at) >= 3 * 86400000
    );
  }

  // 差分同期のマージ: 新しい updated_at を勝たせる
  function mergeRemote(local, remote) {
    const out = { ...local };
    for (const r of remote) {
      const l = out[r.id];
      if (!l || (r.updated_at || '') >= (l.updated_at || '')) out[r.id] = r;
    }
    return out;
  }

  const api = {
    ymd, parseYmd, addDays, addMonths, dayOf, countByDay, suggestDay, byDue, listView, orderTodo,
    overdue, stalePlaced, nextDue, expensesIn, monthRange, heldTooLong, mergeRemote,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TaskLogic = api;
})(typeof self !== 'undefined' ? self : this);
