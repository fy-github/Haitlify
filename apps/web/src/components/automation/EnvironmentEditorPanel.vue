<script setup lang="ts">
import { computed, nextTick, ref, watch, toRefs } from 'vue'
import type { EnvironmentEditorPanelModel } from '../../ui/environmentEditorModel'
import { Plus, Search, Trash2, ArrowUp, ArrowDown, ClipboardList, ShieldCheck, Globe, Workflow, ChevronRight } from '@lucide/vue'
import EnvironmentEditorSurface from './EnvironmentEditorSurface.vue'
import type { WebAutomationAction } from '../../domain/webAutomationCase'
import type { WebAutomationStep } from '../../domain/webAutomationCase'
import { parseCurlEnvironmentImport } from '../../domain/executionEnvironmentRepository'
import type { SavedExecutionEnvironment } from '../../domain/executionEnvironmentRepository'
import type { ExecutionEnvironmentLibrary } from '../../domain/executionEnvironmentRepository'
import type { NavKey } from '../../domain/appNavigation'
import type { EnvironmentKind } from '../../ui/appPorts'
import type { AuthStatus } from '../../ui/useAppSession'
const props = defineProps<{ model: EnvironmentEditorPanelModel }>()
const { authStatus, environmentDraftDirty, environmentVisible, activeNav, environmentEditorKind, addExecutionEnvironment, currentEnvironmentLibrary, editingEnvironment, openEnvironmentEditor, editingWebNetworkPolicyMode, editingWebAllowedRequestOriginsText, webLoginDiscoveryLoading, canEdit, startWebLoginDiscovery, webEnvironmentVerifying, verifyEditingWebEnvironmentLogin, addWebLogoutStep, updateWebLogoutStepAction, webLogoutActionOptions, webLogoutTargetPlaceholder, moveWebLogoutStep, removeWebLogoutStep, webEnvironmentVerification, clearWebLoginSession, curlImportText, importCurlToEnvironment, addEnvironmentEntry, deleteEnvironmentEntry, deleteExecutionEnvironment, cancelEnvironmentEditing, saveEditingEnvironment } = toRefs(props.model)

const inline = computed(() => activeNav.value === 'environments')
const showImport = ref(false)
const importTop = ref(0)
const editor = ref<HTMLElement>()
watch([editor, inline], ([host, isInline], _, onCleanup) => {
  if (!isInline || !host || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(() => {
    const input = document.activeElement
    if (input instanceof HTMLInputElement && host.contains(input)) {
      input.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
  })
  observer.observe(host)
  onCleanup(() => observer.disconnect())
})
watch(showImport, (visible, _, onCleanup) => {
  const page = editor.value?.closest('.environment-page')
  if (!visible || !page) return
  const align = () => { importTop.value = page.getBoundingClientRect().top }
  align()
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(align)
  observer.observe(page)
  onCleanup(() => observer.disconnect())
})
const preview = computed(() => showImport.value && curlImportText.value.trim()
  ? parseCurlEnvironmentImport(curlImportText.value, { target: 'api' }) : null)
function closeImport() {
  showImport.value = false
  curlImportText.value = ''
}
watch([activeNav, environmentEditorKind, () => editingEnvironment.value.id], closeImport)
async function appendEntry() {
  addEnvironmentEntry.value('header')
  await nextTick()
  const names = editor.value?.querySelectorAll<HTMLInputElement>('.entry-name input')
  const input = names?.[names.length - 1]
  input?.focus({ preventScroll: true })
  input?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
}
function applyImport() {
  if (!preview.value?.entries.length) return
  importCurlToEnvironment.value()
  closeImport()
}
</script>

<template>
<EnvironmentEditorSurface
      v-if="authStatus === 'authenticated'"
      v-model="environmentVisible"
      :inline="activeNav === 'environments'"
      :web="environmentEditorKind === 'web'"
      :title="environmentEditorKind === 'web' ? 'Web 运行环境配置' : 'API 运行环境配置'"
    >
      <div class="environment-drawer">
        <aside class="environment-list">
          <div class="environment-list-head">
            <strong>环境</strong>
            <el-button type="primary" @click="addExecutionEnvironment()">
              <Plus :size="14" />
              新增
            </el-button>
          </div>
          <button
            v-for="environment in currentEnvironmentLibrary.environments"
            :key="environment.id"
            class="environment-list-item"
            :class="{ active: editingEnvironment.id === environment.id }"
            @click="openEnvironmentEditor(environment.id)"
          >
            <span>{{ environment.name }}</span>
            <code>{{ environment.baseUrl || '未配置 Base URL' }}</code>
          </button>
        </aside>

        <section ref="editor" class="environment-editor" :key="editingEnvironment.id">
          <strong v-if="inline" class="env-heading">基本信息</strong>
          <template v-if="environmentEditorKind === 'web' && editingEnvironment.web">
            <section class="environment-section environment-section--runtime">
              <header v-if="!inline" class="environment-section__head">
                <div>
                  <strong>运行参数</strong>
                  <span>浏览器、视口与执行等待策略</span>
                </div>
              </header>
              <div class="environment-form-grid web-environment-grid">
                <label>
                  <span>环境名称</span>
                  <el-input v-model="editingEnvironment.name" placeholder="Web 测试环境" />
                </label>
                <label class="environment-form-wide">
                  <span>Web 访问入口</span>
                  <el-input v-model="editingEnvironment.baseUrl" placeholder="https://haitlify.example.com" />
                </label>
                <strong v-if="inline" class="env-heading runtime-heading">运行参数</strong>
                <label>
                   <span>浏览器</span>
                   <el-select v-model="editingEnvironment.web.browser">
                     <el-option label="跟随用例" value="follow-case" />
                     <el-option label="Chromium" value="chromium" />
                    <el-option label="Google Chrome" value="chrome" />
                    <el-option label="Microsoft Edge" value="msedge" />
                    <el-option label="Firefox" value="firefox" />
                    <el-option label="WebKit" value="webkit" />
                  </el-select>
                </label>
                <label>
                  <span>视口</span>
                  <el-input v-model="editingEnvironment.web.viewport" placeholder="1440x900" />
                </label>
                <label>
                  <span>等待页面状态</span>
                  <el-select v-model="editingEnvironment.web.waitUntil">
                    <el-option label="load" value="load" />
                    <el-option label="domcontentloaded" value="domcontentloaded" />
                    <el-option label="networkidle" value="networkidle" />
                  </el-select>
                </label>
                <label>
                  <span>默认等待超时（ms）</span>
                  <el-input-number v-model="editingEnvironment.web.defaultTimeoutMs" :min="1000" :step="1000" controls-position="right" />
                </label>
                <label>
                  <span>页面加载超时（ms）</span>
                  <el-input-number v-model="editingEnvironment.web.navigationTimeoutMs" :min="1000" :step="1000" controls-position="right" />
                </label>
                <label>
                  <span>失败重试次数</span>
                  <el-input-number v-model="editingEnvironment.web.retryCount" :min="0" :max="10" controls-position="right" />
                </label>
                <label class="runtime-switch">
                  <span>Headless</span>
                  <el-switch v-model="editingEnvironment.web.headless" active-text="开启" inactive-text="关闭" />
                </label>
                <label class="runtime-switch">
                  <span>视频录制</span>
                  <el-switch v-model="editingEnvironment.web.videoRecording" active-text="开启" inactive-text="关闭" />
                </label>
                <label>
                  <span>截图策略</span>
                  <el-select v-model="editingEnvironment.web.screenshotStrategy">
                    <el-option label="不截图" value="none" />
                    <el-option label="失败截图" value="on_failure" />
                    <el-option label="每步截图" value="always" />
                  </el-select>
                </label>
              </div>
              <details :open="!inline" class="env-fold">
                <summary><ShieldCheck :size="16" />网络放行策略<small>{{ editingWebNetworkPolicyMode === 'blocklist' ? '黑名单' : '白名单' }}</small><ChevronRight :size="15" /></summary>
                <div class="environment-form-grid web-environment-grid">
                <label class="environment-form-wide">
                  <span>网络放行策略</span>
                  <el-select v-model="editingWebNetworkPolicyMode" class="environment-policy-select">
                    <el-option label="黑名单（默认：只拦截名单内的请求，其余放行）" value="blocklist" />
                    <el-option label="白名单（只放行名单内的请求，其余拦截）" value="allowlist" />
                  </el-select>
                </label>
                <label class="environment-form-wide">
                  <span>{{ editingWebNetworkPolicyMode === 'blocklist' ? '拦截名单（每行一个）' : '放行名单（每行一个）' }}</span>
                  <el-input
                    v-model="editingWebAllowedRequestOriginsText"
                    type="textarea"
                    :rows="3"
                    :placeholder="editingWebNetworkPolicyMode === 'blocklist'
                      ? 'https://ads.example.com\nhttps://api.example.com/internal/write（带路径 = 只拦这一条）'
                      : 'https://auth.example.com\nhttps://api.example.com/v4/uc/n/auth/login（带路径 = 精确放行，含 POST）'"
                  />
                  <small class="environment-form-hint">{{ editingWebNetworkPolicyMode === 'blocklist'
                    ? '取证默认不拦截任何请求；仅拦截下列条目（Origin 拦整个来源，带路径 URL 只拦该请求）。适合可信的测试环境。'
                    : '仅放行下列条目（Origin 放行页面资源与 GET 请求；带路径的完整 URL 精确放行，含 POST），其余请求一律拦截，失败信息会点名被拦来源。' }}</small>
                </label>
                </div>
              </details>
            </section>

            <div class="environment-section environment-section--lifecycle">
              <details :open="!inline" class="env-fold">
                <summary><Globe :size="16" />自动登录<small>{{ editingEnvironment.web.login.enabled ? '开启' : '关闭' }}</small><ChevronRight :size="15" /></summary>
              <div class="environment-entries-head">
                <strong>{{ inline ? '启用自动登录' : '自动登录' }}</strong>
                <div class="environment-inline-actions">
                  <el-switch v-model="editingEnvironment.web.login.enabled" active-text="开启" inactive-text="关闭" />
                  <el-button
                    :loading="webLoginDiscoveryLoading"
                    :disabled="!canEdit"
                    @click="startWebLoginDiscovery"
                  >
                    <Search :size="15" />
                    快速识别登录
                  </el-button>
                  <el-button
                    type="primary"
                    plain
                    :loading="webEnvironmentVerifying"
                    @click="verifyEditingWebEnvironmentLogin"
                  >
                    验证登录
                  </el-button>
                </div>
              </div>

              <div class="environment-login-tip">
                <span>用于真实浏览器先执行登录，再进入 Web 用例步骤。</span>
              </div>

              <div v-if="editingEnvironment.web.login.enabled" class="environment-form-grid web-environment-grid">
                <label class="environment-form-wide">
                  <span>登录页地址</span>
                  <el-input v-model="editingEnvironment.web.login.loginUrl" placeholder="/#/login 或 https://haitlify.example.com/#/login" />
                </label>
                <label>
                  <span>登录账号</span>
                  <el-input v-model="editingEnvironment.web.login.username" placeholder="admin" />
                </label>
                <label>
                  <span>登录密码</span>
                  <el-input v-model="editingEnvironment.web.login.password" show-password placeholder="请输入登录密码" />
                </label>
                <label>
                  <span>账号输入框定位器</span>
                  <el-input v-model="editingEnvironment.web.login.usernameLocator" placeholder="css=input[name='username']" />
                </label>
                <label>
                  <span>密码输入框定位器</span>
                  <el-input v-model="editingEnvironment.web.login.passwordLocator" placeholder="css=input[type='password']" />
                </label>
                <label class="environment-form-wide">
                  <span>登录按钮定位器</span>
                  <el-input v-model="editingEnvironment.web.login.submitLocator" placeholder="role=button[name='登录']" />
                </label>
                <label>
                  <span>成功判定方式</span>
                  <el-select v-model="editingEnvironment.web.login.successType">
                    <el-option label="URL 命中" value="url" />
                    <el-option label="元素可见" value="visible" />
                  </el-select>
                </label>
                <label class="environment-form-wide">
                  <span>成功判定目标</span>
                  <el-input
                    v-model="editingEnvironment.web.login.successTarget"
                    :placeholder="editingEnvironment.web.login.successType === 'url' ? '/user-center' : 'text=用户中心'"
                  />
                </label>
              </div>

              </details>
              <details :open="!inline" class="env-fold">
                <summary><Workflow :size="16" />退出登录后置条件<small>{{ editingEnvironment.web.logout.enabled ? '开启' : '关闭' }}</small><ChevronRight :size="15" /></summary>

              <div class="environment-entries-head">
                <div>
                  <strong>退出登录后置条件</strong>
                  <div class="environment-login-tip">每个浏览器完成全部用例后执行一次。</div>
                </div>
                <div class="environment-inline-actions">
                  <el-switch v-model="editingEnvironment.web.logout.enabled" active-text="开启" inactive-text="关闭" />
                  <el-button
                    :disabled="!editingEnvironment.web.logout.enabled"
                    @click="addWebLogoutStep"
                  >
                    <Plus :size="15" />
                    添加步骤
                  </el-button>
                </div>
              </div>

              <div
                v-if="editingEnvironment.web.logout.enabled"
                class="web-logout-step-list"
              >
                <div
                  v-for="(step, index) in editingEnvironment.web.logout.steps"
                  :key="step.id"
                  class="web-logout-step-row"
                >
                  <span class="web-logout-step-index">{{ index + 1 }}</span>
                  <el-input
                    v-model="step.name"
                    class="web-logout-step-name"
                    aria-label="后置步骤名称"
                    placeholder="步骤名称"
                  />
                  <el-select
                    v-model="step.action"
                    class="web-logout-step-action"
                    aria-label="后置步骤动作"
                    @change="(action: WebAutomationAction) => updateWebLogoutStepAction(step, action)"
                  >
                    <el-option
                      v-for="option in webLogoutActionOptions"
                      :key="option.value"
                      :label="option.label"
                      :value="option.value"
                    />
                  </el-select>
                  <el-input
                    v-model="step.target"
                    class="web-logout-step-target"
                    aria-label="后置步骤目标"
                    :placeholder="webLogoutTargetPlaceholder(step)"
                  />
                  <div class="web-logout-step-actions">
                    <el-button
                      text
                      title="上移"
                      aria-label="上移后置步骤"
                      :disabled="index === 0"
                      @click="moveWebLogoutStep(index, -1)"
                    >
                      <ArrowUp :size="15" />
                    </el-button>
                    <el-button
                      text
                      title="下移"
                      aria-label="下移后置步骤"
                      :disabled="index === editingEnvironment.web.logout.steps.length - 1"
                      @click="moveWebLogoutStep(index, 1)"
                    >
                      <ArrowDown :size="15" />
                    </el-button>
                    <el-button
                      text
                      type="danger"
                      title="删除"
                      aria-label="删除后置步骤"
                      @click="removeWebLogoutStep(index)"
                    >
                      <Trash2 :size="15" />
                    </el-button>
                  </div>
                </div>
                <el-empty
                  v-if="editingEnvironment.web.logout.steps.length === 0"
                  :image-size="48"
                  description="请添加退出登录步骤"
                />
              </div>

              </details>
              <div
                v-if="webEnvironmentVerification"
                class="environment-verification"
                :data-status="webEnvironmentVerification.status"
              >
                <strong>{{ webEnvironmentVerification.message }}</strong>
                <span v-if="webEnvironmentVerification.detail">{{ webEnvironmentVerification.detail }}</span>
              </div>

              <div
                v-if="editingEnvironment.web && editingEnvironment.web.sessionId"
                class="environment-verification"
                data-status="success"
              >
                <strong>已保存登录会话</strong>
                <span>{{ editingEnvironment.web.sessionId.slice(0, 18) }}…（编译取证优先复用；约 10 分钟有效，过期后自动回退到自动登录）</span>
                <el-button text type="danger" size="small" @click="clearWebLoginSession()">清除会话</el-button>
              </div>
            </div>

          </template>

          <template v-else>
            <div class="environment-form-grid">
              <label>
                <span>环境名称</span>
                <el-input v-model="editingEnvironment.name" placeholder="测试环境" />
              </label>
              <label>
                <span>Base URL</span>
                <el-input v-model="editingEnvironment.baseUrl" placeholder="https://api.example.com" />
              </label>
              <label>
                <span>认证方式</span>
                <el-select v-model="editingEnvironment.auth.type">
                  <el-option label="无" value="none" />
                  <el-option label="Bearer Token" value="bearer" />
                  <el-option label="自定义 Header" value="custom" />
                </el-select>
              </label>
              <label v-if="editingEnvironment.auth.type === 'bearer'">
                <span>Bearer Token</span>
                <el-input v-model="editingEnvironment.auth.token" show-password placeholder="token" />
              </label>
              <label v-if="editingEnvironment.auth.type === 'custom'">
                <span>认证 Header</span>
                <el-input v-model="editingEnvironment.auth.headerName" placeholder="Authorization" />
              </label>
              <label v-if="editingEnvironment.auth.type === 'custom'">
                <span>认证值</span>
                <el-input v-model="editingEnvironment.auth.headerValue" show-password placeholder="Bearer token" />
              </label>
            </div>

            <div v-if="!inline" class="curl-import-box">
              <el-input
                v-model="curlImportText"
                type="textarea"
                :rows="3"
                placeholder="粘贴 curl 中的 -H 和 -b 行，自动解析为 Header / Cookie"
              />
              <el-button @click="importCurlToEnvironment">解析到环境</el-button>
            </div>

            <div class="environment-entries-head">
              <strong>环境参数 <small>{{ editingEnvironment.entries.length }}</small></strong>
              <div v-if="inline" class="entry-tools">
                <button type="button" :disabled="!canEdit" @click="showImport = true"><ClipboardList :size="15" />导入 cURL</button>
                <button type="button" :disabled="!canEdit" @click="appendEntry"><Plus :size="15" />新增参数</button>
              </div>
              <div v-else>
                <el-button @click="addEnvironmentEntry('header')">新增 Header</el-button>
                <el-button @click="addEnvironmentEntry('cookie')">新增 Cookie</el-button>
                <el-button @click="addEnvironmentEntry('variable')">新增变量</el-button>
              </div>
            </div>

            <el-table class="case-table" row-key="id" :data="editingEnvironment.entries" :height="inline ? undefined : 320" :border="!inline">
            <el-table-column label="启用" width="72">
              <template #default="{ row }">
                <el-switch v-model="row.enabled" />
              </template>
            </el-table-column>
            <el-table-column label="类型" width="120">
              <template #default="{ row }">
                <el-select v-model="row.type">
                  <el-option label="Header" value="header" />
                  <el-option label="Cookie" value="cookie" />
                  <el-option label="变量" value="variable" />
                </el-select>
              </template>
            </el-table-column>
            <el-table-column label="参数名" min-width="160">
              <template #default="{ row }">
                <el-input class="entry-name" v-model="row.name" placeholder="参数名" />
              </template>
            </el-table-column>
            <el-table-column label="参数值" min-width="174">
              <template #default="{ row }">
                <el-input v-model="row.value" placeholder="参数值" show-password />
              </template>
            </el-table-column>
            <el-table-column label="说明" min-width="130">
              <template #default="{ row }">
                <el-input v-model="row.description" placeholder="可选" />
              </template>
            </el-table-column>
            <el-table-column :label="inline ? '' : '操作'" width="62" fixed="right">
              <template #default="{ row }">
                <el-button link type="danger" aria-label="删除参数" @click="deleteEnvironmentEntry(row.id)"><Trash2 v-if="inline" :size="15" /><template v-else>删除</template></el-button>
              </template>
            </el-table-column>
            </el-table>
          </template>

          <div class="drawer-actions environment-drawer-actions">
            <el-button type="danger" plain @click="deleteExecutionEnvironment(editingEnvironment.id)">删除环境</el-button>
            <span v-if="inline" class="env-save-status" role="status">{{ environmentDraftDirty ? '未保存' : '' }}</span>
            <el-button @click="cancelEnvironmentEditing">取消</el-button>
            <el-button type="primary" @click="saveEditingEnvironment()">保存环境</el-button>
          </div>
        </section>
      </div>
    </EnvironmentEditorSurface>
    <el-drawer v-if="showImport" :model-value="showImport" append-to-body title="导入 cURL" class="env-import" :style="{ top: importTop + 'px', height: 'calc(100% - ' + importTop + 'px)' }" size="min(480px, 100vw)" @close="closeImport">
      <label>Header 与 Cookie
        <el-input v-model="curlImportText" type="textarea" :rows="6" placeholder="粘贴 cURL 或 -H、-b 参数" />
      </label>
      <template v-if="preview?.entries.length">
        <p>待追加 {{ preview.entries.length }} 项</p>
        <div v-for="(entry, index) in preview.entries" :key="index" class="import-row">
          {{ entry.name }}<small>{{ entry.type === 'cookie' ? 'Cookie' : 'Header' }}</small>
        </div>
        <p v-if="preview.baseUrl && preview.baseUrl !== editingEnvironment.baseUrl">将更新 Base URL 为 {{ preview.baseUrl }}</p>
        <p v-if="preview.auth.type !== 'none' || editingEnvironment.auth.type !== 'none'">将同步认证方式为 {{ preview.auth.type === 'none' ? '无' : preview.auth.type === 'bearer' ? 'Bearer Token' : '自定义 Header' }}</p>
      </template>
      <p v-else-if="preview">未识别到 Header 或 Cookie</p>
      <template #footer>
        <el-button @click="closeImport">取消</el-button>
        <el-button type="primary" :disabled="!canEdit || !preview?.entries.length" @click="applyImport">添加到参数表</el-button>
      </template>
    </el-drawer>
</template>

<style>
.env-fold > summary { display: none; }
.env-save-status { flex: 1; text-align: right; font-size: 12px; color: var(--text-secondary); }
.environment-inline-surface .el-switch__core { min-width: 32px; }
.environment-inline-surface .environment-section--runtime .runtime-switch {
  flex-direction: row-reverse;
  justify-content: flex-end;
  align-items: center;
  align-self: end;
  height: 35px;
}
.environment-inline-surface .runtime-switch .el-switch__label { display: none; }
.environment-inline-surface .environment-editor .environment-drawer-actions .el-button--danger { margin-inline: 0; }
.environment-inline-surface.environment-control-surface .environment-editor {
  display: flex;
  flex-direction: column;
  gap: 0;
  height: 100%;
  min-height: 0;
  overflow: auto;
  padding: 22px 28px 0;
  border: none;
  background: white;
  box-shadow: none;
  border-radius: 0;
  container: env-editor / inline-size;
  scrollbar-width: thin;
  scroll-padding-bottom: 74px;
}
.environment-inline-surface .environment-editor > * { flex: none; }
.environment-inline-surface .env-heading { font-size: 15px; margin-bottom: 15px; line-height: 22px; }
.environment-inline-surface .environment-section { display: block; padding: 0; border: none; background: transparent; }
.environment-inline-surface .environment-editor .environment-form-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.7fr) minmax(0, 1fr);
  gap: 16px 18px;
  align-items: start;
}
.environment-inline-surface .environment-editor .web-environment-grid { grid-template-columns: repeat(3,minmax(0,1fr)); }
.environment-inline-surface .environment-form-wide { grid-column: 1/-1; }
.environment-inline-surface .environment-section--runtime > .web-environment-grid > .environment-form-wide { grid-column: span 2; }
.environment-inline-surface .environment-form-grid label {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 7px;
  font: 12px/1.55 var(--font-sans);
  color: #566679;
}
.environment-inline-surface .environment-form-grid :is(.el-input-number,.el-select) { width: 100%; }
.environment-inline-surface .environment-editor :is(.el-input__wrapper,.el-select__wrapper,.el-textarea__inner),
.env-import .el-textarea__inner {
  border-radius: 8px;
  background: transparent;
  min-height: 35px;
  box-shadow: inset 0 0 0 1px #dce3e8;
  font-size: 13px;
}
.environment-inline-surface .environment-editor :is(.el-input__wrapper,.el-select__wrapper,.el-textarea__inner):focus-within,
.env-import .el-textarea__inner:focus { box-shadow: inset 0 0 0 1px #96abae; }
.environment-inline-surface .runtime-heading, .environment-inline-surface .environment-editor > .environment-entries-head {
  grid-column: 1/-1;
  border-top: 1px solid var(--env-line);
  margin: 8px 0 0;
  padding-top: 20px;
}
.environment-inline-surface .environment-editor > .environment-entries-head { margin: 24px 0 13px; font-size: 15px; }
.environment-inline-surface .environment-entries-head, .entry-tools, .entry-tools button, .import-row {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
}
.environment-inline-surface .environment-entries-head small, .env-fold summary small { font: 12px var(--font-sans); color: #718092; }
.entry-tools button { font: 12px var(--font-sans); padding: 0 11px; background: transparent; color: #435666; height: 32px; border: 0; border-radius: 17px; cursor: pointer; }
.entry-tools button:last-child { border: 1px solid #ccdcd9; color: #136c62; }
.entry-tools button:enabled:hover { background: #eff6f4; }
.entry-tools button:disabled { opacity: .5; cursor: default; }
.environment-inline-surface .case-table { --el-table-header-bg-color: #f5f7f9; --el-table-row-hover-bg-color: #f8fafb; font-size: 13px; margin-bottom: 20px; }
.environment-inline-surface .case-table th.el-table__cell { font: 500 12px var(--font-sans); color: #657485; background: #f5f7f9; }
.environment-inline-surface .case-table td.el-table__cell { padding-block: 6px; }
@container env-editor (min-width: 601px) {
  .environment-inline-surface .case-table .el-table__row:not(:hover) :is(.el-input__wrapper,.el-select__wrapper):not(:focus-within) { box-shadow: none; }
}
.environment-inline-surface .case-table .el-button.is-link { color: #84909d; }
.environment-inline-surface .case-table .el-button.is-link:hover { color: var(--el-color-danger); }
.environment-inline-surface .environment-section--runtime { margin-bottom: 0; }
.environment-inline-surface .environment-section--runtime .env-fold { margin-top: 22px; }
.environment-inline-surface .env-fold { border-top: 1px solid var(--env-line); }
.environment-inline-surface .env-fold > summary { display: flex; align-items: center; gap: 10px; height: 59px; cursor: pointer; font-weight: 550; }
.env-fold > summary::-webkit-details-marker { display: none; }
.env-fold > summary small { margin-left: auto; }
.env-fold > summary svg { color: #637687; }
.env-fold[open] > summary svg:last-child { transform: rotate(90deg); }
.env-fold[open] > summary, .env-fold > summary:hover { color: var(--brand-primary); }
.environment-inline-surface .env-fold[open] { padding-bottom: 18px; }
.environment-inline-surface .env-fold .web-environment-grid { margin-top: 12px; }
.environment-inline-surface .environment-editor .environment-drawer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  position: sticky;
  bottom: 0;
  z-index: 5;
  margin: auto -28px 0;
  padding: 13px 28px;
  border-top: 1px solid var(--env-line);
  background: white;
}
.environment-inline-surface .environment-drawer-actions .el-button { margin: 0; }
.environment-inline-surface .environment-drawer-actions .el-button--danger { margin-right: auto; }
.env-import .el-textarea { margin-top: 8px; }
.el-drawer.env-import, .el-drawer.env-import .el-drawer__body { background: white; border-radius: 0; font-size: 13px; overflow-wrap: anywhere; }
.el-drawer.env-import .el-drawer__header { font-size: 15px; font-weight: 600; color: var(--text-primary); }
.el-drawer.env-import .el-drawer__footer { border-top: 1px solid #e6ebef; }
.el-drawer.env-import .el-drawer__footer .el-button { border-radius: 17px; }
.el-drawer.env-import .el-drawer__footer .el-button--primary { background: #54d9b5; color: #153d32; border-color: transparent; }
.environment-inline-surface .environment-editor .case-table .el-table__cell { background-color: white; }
.environment-inline-surface .environment-editor .case-table thead .el-table__cell { background-color: #f5f7f9; }
.environment-inline-surface .environment-editor .case-table tr:hover td.el-table__cell { background-color: #f8fafb; }
.environment-inline-surface .environment-editor .case-table .el-input__suffix { opacity: 0; }
.environment-inline-surface .case-table td:hover .el-input__suffix,
.environment-inline-surface .case-table td:focus-within .el-input__suffix { opacity: 1; }
@media (hover: none) {
  .environment-inline-surface .environment-editor .case-table .el-input__suffix { opacity: 1; }
}
@container env-editor (max-width: 600px) {
  .environment-inline-surface .case-table .el-table__header-wrapper,
  .environment-inline-surface .case-table colgroup,
  .environment-inline-surface .case-table .el-scrollbar__bar { display: none; }
  .environment-inline-surface .case-table .el-table__body-wrapper .el-scrollbar__view { display: block; width: 100%; }
  .environment-inline-surface .case-table table.el-table__body { display: block; width: 100% !important; }
  .environment-inline-surface .case-table tbody { display: block; }
  .environment-inline-surface .case-table .el-table__row {
    display: grid;
    grid-template-columns: 54px 1fr 46px;
    padding-block: 8px;
    border-top: 1px solid var(--env-line);
  }
  .environment-inline-surface .case-table td.el-table__cell { display: block; padding: 3px 0; border: none; }
  .environment-inline-surface .case-table td .cell { padding-inline: 4px; }
  .environment-inline-surface .case-table td:nth-child(n+3) { grid-column: 1/-1; }
  .environment-inline-surface .case-table td:last-child { grid-area: 1/3; position: static; text-align: right; }
  .environment-inline-surface .case-table td:last-child::before { display: none; }
  .environment-inline-surface .environment-editor .case-table .el-input__suffix { opacity: 1; }
}
.import-row { border-top: 1px solid #e6ebef; padding-block: 10px; }
@container env-editor (max-width: 680px) {
  .environment-inline-surface .environment-editor .environment-form-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .environment-inline-surface .environment-section--runtime > .web-environment-grid > .environment-form-wide { grid-column: auto; }
  .environment-inline-surface .environment-entries-head { flex-wrap: wrap; }
}
@container env-editor (max-width: 450px) {
  .environment-inline-surface .environment-editor .environment-form-grid { grid-template-columns: minmax(0,1fr); }
  .entry-tools button { padding: 0 7px; }
  .environment-inline-surface .environment-inline-actions { flex-wrap: wrap; }
}
@media (max-width: 1080px) {
  .environment-inline-surface.environment-control-surface .environment-editor { padding: 16px 14px 0; }
  .environment-inline-surface .environment-editor .environment-drawer-actions { margin-inline: -14px; padding: 10px 14px; }
}
@media (prefers-reduced-motion: no-preference) {
  .entry-tools button, .env-fold summary svg { transition: transform .14s, background .14s; }
  .entry-tools button:enabled:active { transform: scale(.97); }
}
</style>
