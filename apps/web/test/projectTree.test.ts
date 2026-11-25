// 左侧项目树展开态的回归用例。
//
// 重点钉的是「删当前项目」这条：currentId 一旦被切到别的项目，effect 会把新 currentId 加回集合，
// 表面上集合还有内容，看不出被删那个 id 还挂在里面。所以用例不只断言「新项目被追加」，
// 还要逐个断言「被删的 id 不在集合里」「集合长度没有膨胀」——只看前者会放过这个缺陷。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  afterDeleteProject,
  toggleExpanded,
  withExpanded,
  withoutExpanded,
} from '../src/lib/projectTree.ts'

const A = 'proj-a'
const B = 'proj-b'
const C = 'proj-c'

test('展开一个项目不影响已展开的：切项目只追加', () => {
  assert.deepEqual(withExpanded([A], B), [A, B])
  assert.deepEqual(withExpanded([A, B], C), [A, B, C])
})

test('重复加入同一 id 不产生重复项', () => {
  const once = withExpanded([A, B], B)
  assert.deepEqual(once, [A, B])
  assert.equal(once.length, 2)
})

test('每次返回新数组，不改动传入的引用', () => {
  // state 里放的是同一个数组引用，原地 push 会让 React 判成「没变」而不重渲染
  const prev = [A]
  const next = withExpanded(prev, B)
  assert.deepEqual(prev, [A])
  assert.notEqual(next, prev)
})

test('toggle 只增删自己那一项', () => {
  assert.deepEqual(toggleExpanded([A, B], C), [A, B, C])
  assert.deepEqual(toggleExpanded([A, B], A), [B])
  // 收起别人后再 toggle，仍是各自独立
  assert.deepEqual(toggleExpanded(toggleExpanded([A, B], A), B), [])
})

test('删非当前项目：只移除它，其他项目的展开态原样保留', () => {
  const next = afterDeleteProject([A, B, C], B)
  assert.deepEqual(next, [A, C])
})

test('删当前项目：被删 id 不在集合里，切到的新 currentId 追加后也不重复', () => {
  // 删 B（当前项目）→ useProject 把 currentId 切到 A → effect 用 withExpanded 追加 A
  const afterRemove = afterDeleteProject([A, B], B)
  assert.deepEqual(afterRemove, [A], '被删的 B 必须离开集合')
  assert.ok(!afterRemove.includes(B), 'B 残留会让同 id 项目重新出现时自己展开')

  const afterSwitch = withExpanded(afterRemove, A)
  assert.deepEqual(afterSwitch, [A], 'A 本来就在集合里，追加不得多出一项')
  assert.equal(afterSwitch.length, 1, '集合长度不膨胀是这条用例的主断言')
})

test('反例自证：漏掉移除这一步，用例能抓住', () => {
  // 只在切项目时追加、不做 afterDeleteProject —— 即修复前的行为
  const broken = withExpanded([A, B], A)
  assert.deepEqual(broken, [A, B])
  assert.ok(broken.includes(B), '这正是缺陷形态：集合里躺着已删除项目的 id')
  // 同一份数据走正确路径，B 必须消失
  assert.ok(!afterDeleteProject([A, B], B).includes(B))
})

test('删完最后一个项目：集合里不该留下任何旧 id', () => {
  // useProject 在删空时会新建一个 uid 项目并把 currentId 指过去
  const fresh = 'proj-uid-new'
  const next = withExpanded(afterDeleteProject([A], A), fresh)
  assert.deepEqual(next, [fresh])
})

test('集合顺序稳定：追加在尾部，移除不打乱其余项', () => {
  assert.deepEqual(withoutExpanded([A, B, C], B), [A, C])
  assert.deepEqual(withExpanded(withoutExpanded([A, B, C], A), A), [B, C, A])
})
