import type { ConversionPlan } from '../domain/automationConversion'

export interface AutomationConversionDialogModel {
  automationGenerateVisible: boolean
  canEdit: boolean
  conversionPlan?: ConversionPlan
  confirmGenerateAutomationFromLibrary: (ids: string[]) => void
}
