import type { CurlContext } from '../domain/curlPreview'
import type { ExecutableRequest } from '../domain/apiExecution'

export interface CurlPreviewDrawerModel {
  curlVisible: boolean
  curlContext?: CurlContext
  copyCurl: (text: string) => Promise<void>
  executableRequest: ExecutableRequest | undefined
  curlText: string
}
