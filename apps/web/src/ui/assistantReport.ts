import type { InjectionKey, Ref } from 'vue'

// Only the visible report's aggregate counts may be inserted into a draft.
export const assistantReportKey: InjectionKey<Ref<{ project: string; text: string } | null>> = Symbol('assistantReport')
