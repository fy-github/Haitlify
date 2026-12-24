import type { BackendProject } from './platformBackendRepository'

export function uniqueWorkspaceProjects(projects: readonly BackendProject[]) {
  // Local records only carry names. A duplicate name cannot establish ownership.
  const unique = new Map<string, BackendProject | null>()
  for (const project of projects) {
    if (typeof project.name !== 'string' || !project.name.trim()) continue
    const valid = Number.isSafeInteger(project.id) && project.id > 0
    unique.set(project.name, !valid || unique.has(project.name) ? null : project)
  }
  return unique
}
