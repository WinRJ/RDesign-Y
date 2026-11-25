// 多项目状态：项目列表 + 当前项目，localStorage 自动持久化
//
// 存储两个键：`rdesign.projects.v1` 存全部项目（一个对象，按 id 索引），
// `rdesign.current.v1` 只存当前项目 id。分开存是为了切换项目时不必重写整份数据。
//
// 迁移策略是「只补字段、不删数据」：老版本没有 regions/azs 时补默认层级，
// 机柜没有 az 就挂到第一个 AZ。宁可给出一个可编辑的默认值，也不能让用户打开就白屏。
// 写入失败（隐私模式、配额满）只忽略，不阻断编辑——数据还在内存里，用户仍能下载 YAML 保底。

import { useCallback, useEffect, useState } from 'react'
import type { Project } from '@rdesign/core'
import { sampleProject, uid } from '@rdesign/core'

const PROJECTS_KEY = 'rdesign.projects.v1'
const CURRENT_KEY = 'rdesign.current.v1'

interface ProjectsState {
  projects: Record<string, Project>
  currentId: string
}

function createEmptyProject(name: string): Project {
  // 带一个默认 Region / AZ：机柜必须挂在 AZ 上，空着会让每台机柜都报「引用了不存在的 AZ」，
  // 而新建项目的人第一步就是建机柜——先给一个可改的默认层级，比让人先去建 AZ 更顺。
  return {
    version: 1,
    name,
    regions: [{ id: 'region-default', name: '默认 Region' }],
    azs: [{ id: 'az-default', name: '默认 AZ', region: 'region-default' }],
    racks: [],
    devices: [],
    links: [],
    networks: [],
  }
}

function loadInitial(): ProjectsState {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY)
    const currentId = localStorage.getItem(CURRENT_KEY)
    if (raw) {
      const projects = JSON.parse(raw) as Record<string, Project>
      // 迁移旧数据：补充 Region/AZ 层级字段
      for (const p of Object.values(projects)) {
        if (!Array.isArray(p.regions)) p.regions = [{ id: 'region-default', name: '默认 Region' }]
        if (!Array.isArray(p.azs)) p.azs = [{ id: 'az-default', name: '默认 AZ', region: p.regions[0]?.id ?? 'region-default' }]
        for (const r of p.racks) {
          if (!r.az) r.az = p.azs[0]?.id ?? 'az-default'
        }
        // 网段表是后加的字段：旧数据补空数组，让表单能直接添加，而不是 undefined.map 崩掉
        if (!Array.isArray(p.networks)) p.networks = []
      }
      const ids = Object.keys(projects)
      if (ids.length > 0) {
        return { projects, currentId: currentId && projects[currentId] ? currentId : ids[0] }
      }
    }
  } catch {
    // 本地数据损坏则回退示例
  }
  const id = uid('proj')
  return { projects: { [id]: sampleProject() }, currentId: id }
}

/** 项目状态的唯一入口：读 localStorage → 迁移 → 提供增删改与持久化 */
export function useProject() {
  const [state, setState] = useState<ProjectsState>(loadInitial)
  const { projects, currentId } = state
  const project = projects[currentId] ?? sampleProject()

  useEffect(() => {
    try {
      localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects))
      localStorage.setItem(CURRENT_KEY, currentId)
    } catch {
      // 存储失败不阻断编辑
    }
  }, [projects, currentId])

  const setProject = useCallback((p: Project) => {
    setState((s) => ({ ...s, projects: { ...s.projects, [s.currentId]: p } }))
  }, [])

  const createProject = useCallback((name: string) => {
    const id = uid('proj')
    setState((s) => ({
      projects: { ...s.projects, [id]: createEmptyProject(name) },
      currentId: id,
    }))
  }, [])

  const switchProject = useCallback((id: string) => {
    setState((s) => (s.projects[id] ? { ...s, currentId: id } : s))
  }, [])

  const deleteProject = useCallback((id: string) => {
    setState((s) => {
      const next = { ...s.projects }
      delete next[id]
      const ids = Object.keys(next)
      if (ids.length === 0) {
        const newId = uid('proj')
        return { projects: { [newId]: createEmptyProject('未命名项目') }, currentId: newId }
      }
      return { projects: next, currentId: s.currentId === id ? ids[0] : s.currentId }
    })
  }, [])

  const saveProject = useCallback(() => {
    try {
      localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects))
      localStorage.setItem(CURRENT_KEY, currentId)
      return true
    } catch {
      return false
    }
  }, [projects, currentId])

  const resetSample = useCallback(() => setProject(sampleProject()), [setProject])

  const updateDevicePos = useCallback((id: string, x: number, y: number) => {
    setProject({ ...project, devices: project.devices.map((d) => (d.id === id ? { ...d, pos: { x, y } } : d)) })
  }, [project, setProject])

  // name 给左侧列表显示；project 是引用，供删除确认框报「将删除 N 台设备、M 条链路」。
  // 只读使用，不复制整份数据——复制一份就多一处会过期的副本。
  const projectList = Object.entries(projects).map(([id, p]) => ({ id, name: p.name, project: p }))

  return {
    project,
    projectList,
    currentId,
    setProject,
    createProject,
    switchProject,
    deleteProject,
    saveProject,
    resetSample,
    updateDevicePos,
  }
}
