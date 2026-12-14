// node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../logic.js');

const t = (o) => ({ status: 'active', kind: 'task', ...o });

test('addMonths は月末を丸める', () => {
  assert.equal(L.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(L.addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(L.addDays('2026-12-31', 1), '2027-01-01');
});

test('suggestDay は翌日から3日で最少の日（同数なら早い日）', () => {
  const today = '2026-12-14';
  assert.equal(L.suggestDay([], today), '2026-12-15');
  const items = [t({ due: '2026-12-15' }), t({ plan_date: '2026-12-16' }), t({ due: '2026-12-17', status: 'done' })];
  assert.equal(L.suggestDay(items, today), '2026-12-17');
  // 当日分は数えない
  assert.equal(L.suggestDay([t({ due: '2026-12-14' })], today), '2026-12-15');
});

test('listView todo は期限の早い順、保留・削除は分かれる', () => {
  const items = [
    t({ id: 'a', due: '2026-12-20' }), t({ id: 'b', due: '2026-12-15' }), t({ id: 'c' }),
    t({ id: 'd', status: 'held' }), t({ id: 'e', status: 'deleted' }),
  ];
  assert.deepEqual(L.listView(items, 'todo').map((x) => x.id), ['b', 'a', 'c']);
  assert.deepEqual(L.listView(items, 'held').map((x) => x.id), ['d']);
  assert.deepEqual(L.listView(items, 'deleted').map((x) => x.id), ['e']);
});

test('overdue は期限切れの未完了だけ。stalePlaced は期限なしの過去配置', () => {
  const today = '2026-12-14';
  const items = [
    t({ id: 'a', due: '2026-12-13' }), t({ id: 'b', due: '2026-12-14' }),
    t({ id: 'c', due: '2026-12-01', status: 'done' }), t({ id: 'd', plan_date: '2026-12-10' }),
  ];
  assert.deepEqual(L.overdue(items, today).map((x) => x.id), ['a']);
  assert.deepEqual(L.stalePlaced(items, today).map((x) => x.id), ['d']);
});

test('nextDue は定期支出の次回日', () => {
  assert.equal(L.nextDue({ due: '2026-12-25', recur: 'monthly' }), '2027-01-25');
  assert.equal(L.nextDue({ due: '2026-12-25', recur: 'yearly' }), '2027-12-25');
  assert.equal(L.nextDue({ due: '2026-12-25', recur: 'days', recur_days: 10 }), '2027-01-04');
  assert.equal(L.nextDue({ due: '2026-12-25', recur: 'none' }), null);
});

test('expensesIn は期間内の支払い済み＋未払い', () => {
  const [f, to] = L.monthRange('2026-02');
  assert.equal(to, '2026-02-28');
  const items = [
    { kind: 'expense', status: 'paid', due: '2026-02-01', amount: 100 },
    { kind: 'expense', status: 'active', due: '2026-02-28', amount: 200 },
    { kind: 'expense', status: 'deleted', due: '2026-02-10', amount: 999 },
    { kind: 'expense', status: 'active', due: '2026-03-01', amount: 999 },
  ];
  assert.equal(L.expensesIn(items, f, to).reduce((s, x) => s + x.amount, 0), 300);
});

test('heldTooLong は保留3日以上で未通知のもの', () => {
  const now = Date.parse('2026-12-14T00:00:00Z');
  const items = [
    { status: 'held', held_at: '2026-12-10T00:00:00Z' },
    { status: 'held', held_at: '2026-12-12T00:00:00Z' },
    { status: 'held', held_at: '2026-12-01T00:00:00Z', hold_notified: true },
  ];
  assert.equal(L.heldTooLong(items, now).length, 1);
});

test('mergeRemote は新しい方を採る', () => {
  const local = { a: { id: 'a', title: 'L', updated_at: '2026-12-14T10:00:00Z' } };
  const m = L.mergeRemote(local, [
    { id: 'a', title: 'old', updated_at: '2026-12-14T09:00:00Z' },
    { id: 'b', title: 'new', updated_at: '2026-12-14T09:00:00Z' },
  ]);
  assert.equal(m.a.title, 'L');
  assert.equal(m.b.title, 'new');
});

test('orderTodo は手動の順を保ち、未並べ替えは期限順で差し込む', () => {
  const items = [
    t({ id: 'a', due: '2026-12-20', sort_order: 2 }),
    t({ id: 'b', due: '2026-12-15', sort_order: 1 }),
    t({ id: 'c', due: '2026-12-16', sort_order: 3 }),
    t({ id: 'n', due: '2026-12-18' }),
    t({ id: 'z' }),
  ];
  // 手動の順 b → a → c は崩さない。n は a(12/20) より前に入り、期限なし z は最後
  assert.deepEqual(L.listView(items, 'todo').map((x) => x.id), ['b', 'n', 'a', 'c', 'z']);
  assert.deepEqual(L.orderTodo([t({ id: 'x', sort_order: 2 }), t({ id: 'y', sort_order: 1 })]).map((x) => x.id), ['y', 'x']);
});
