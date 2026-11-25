// 左侧项目树的展开态：一个项目 id 的集合，不是「当前展开的那一个」。
//
// 为什么不是单值：多项目下的常见动作是对照两个项目的同一视图（这个项目的连线表对着那个项目的
// 连线表看）。单值意味着展开 B 必然收起 A，用户就在「看一眼」和「切回来」之间反复点。
//
// 这三件事单独抽出来是为了能被测试直接钉住——它们只有数组进出、没有 React 与 DOM，
// 行为一旦退化（比如删项目忘了移除 id）能在 `npm test` 里立刻报出来，
// 而不是等到某天重新导入一个撞 id 的 YAML 时莫名其妙自己展开。

/** 加入集合。已存在就不动：重复加入会产出重复 id，渲染时同一个项目抽出两块子项 */
export function withExpanded(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? [...ids] : [...ids, id]
}

/** 移出集合。不在集合里也返回新数组，调用方可以无条件 setState */
export function withoutExpanded(ids: readonly string[], id: string): string[] {
  return ids.filter((x) => x !== id)
}

/** 切换自己那一项，不影响其他项——这是「展开一个不收起别的」的全部实现 */
export function toggleExpanded(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? withoutExpanded(ids, id) : withExpanded(ids, id)
}

/**
 * 删除项目后的集合：只负责把被删的 id 移出去，新 currentId 由切项目的 effect 追加。
 *
 * 必须移除，不能只靠「列表里已经不渲染它了」：集合是独立于 projectList 的状态，
 * 里面留一个不存在的 id 不会立刻显形，但重新导入同 id 的 YAML（或 uid 撞上）时，
 * 那个项目会一出现就是展开的——用户没点过箭头，却看到四个子项摊开。
 *
 * 删除当前项目最容易漏这一步：此时 currentId 会切到别的项目，effect 顺手把新 currentId
 * 加回集合，于是「旧 currentId 还在集合里」被这次追加掩盖了——集合看着是「有内容」的，
 * 只有比对长度或逐个 id 才看得出来多了一个。
 */
export function afterDeleteProject(ids: readonly string[], removedId: string): string[] {
  return withoutExpanded(ids, removedId)
}
