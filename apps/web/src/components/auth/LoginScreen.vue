<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { KeyRound, LogIn, User, Eye, EyeOff } from '@lucide/vue'
import { login, type AuthUser } from '../../domain/authRepository'
import { getAuthSessionEpoch } from '../../domain/http'

const emit = defineEmits<{
  authenticated: [user: AuthUser]
}>()

const username = ref('')
const password = ref('')
const errorMessage = ref('')
const submitting = ref(false)
const passwordVisible = ref(false)
const statusMessage = ref('')
let disposed = false
onBeforeUnmount(() => { disposed = true })

const submit = async (): Promise<void> => {
  if (disposed || submitting.value) return
  const trimmedUsername = username.value.trim()
  if (!trimmedUsername || !password.value) {
    errorMessage.value = '请输入用户名和密码'
    return
  }

  submitting.value = true
  errorMessage.value = ''
  statusMessage.value = ''
  // login() advances the session before dispatch; capture that request's epoch.
  const pending = login(trimmedUsername, password.value)
  const epoch = getAuthSessionEpoch()
  const isCurrent = () => !disposed && epoch === getAuthSessionEpoch()
  try {
    const user = await pending
    if (!isCurrent()) return
    emit('authenticated', user)
  } catch (error) {
    if (!isCurrent()) return
    errorMessage.value = describeLoginError(error)
  } finally {
    if (isCurrent()) submitting.value = false
  }
}

const describeLoginError = (error: unknown): string => {
  if (error instanceof TypeError) {
    return '无法连接服务器，请确认后端已启动'
  }
  if (error instanceof Error) {
    const reason = error.message.replace(/^Auth request failed: \d+\s*/, '')
    return reason || '登录失败，请重试'
  }
  return '登录失败，请重试'
}
</script>

<template>
  <main class="login-screen">
    <form class="login-card" @submit.prevent="submit">
      <div class="login-card__brand">
        <span class="login-card__mark" aria-hidden="true">h</span>
        <div class="login-card__brand-copy"><h1 class="login-card__title">欢迎回来</h1><p class="login-card__subtitle">登录后继续你的测试工作</p></div>
      </div>

      <label class="login-field">
        <span class="login-field__label">用户名</span>
        <span class="login-field__control">
          <User :size="16" aria-hidden="true" />
          <input
            v-model="username"
            type="text"
            name="username"
            autocomplete="username"
            :disabled="submitting"
            aria-label="用户名"
          />
        </span>
      </label>

      <label class="login-field">
        <span class="login-field__label">密码</span>
        <span class="login-field__control">
          <KeyRound :size="16" aria-hidden="true" />
          <input
            v-model="password"
            :type="passwordVisible ? 'text' : 'password'"
            name="password"
            autocomplete="current-password"
            :disabled="submitting"
            aria-label="密码"
          />
          <button type="button" class="login-field__password-toggle" :disabled="submitting" :aria-label="passwordVisible ? '隐藏密码' : '显示密码'" @click="passwordVisible = !passwordVisible">
            <EyeOff v-if="passwordVisible" :size="15" /><Eye v-else :size="15" />{{ passwordVisible ? '隐藏' : '显示' }}
          </button>
        </span>
        <div class="login-field__tools"><button type="button" @click="password = ''">清空</button><span>管理员账号</span></div>
      </label>

      <p v-if="errorMessage" class="login-card__error" role="alert">{{ errorMessage }}</p>

      <button type="submit" class="login-card__submit" :disabled="submitting">
        <LogIn :size="16" aria-hidden="true" />
        <span>{{ submitting ? '登录中…' : '登录' }}</span>
      </button>
      <p v-if="statusMessage" class="login-card__status">{{ statusMessage }}</p>
      <div class="login-card__meta"><span>本地工作区</span><span>·</span><span>安全连接</span></div>
    </form>
  </main>
</template>

<style scoped>
.login-screen{min-height:100vh;display:grid;place-items:center;padding:24px;background:#f7faf9;position:relative;overflow:hidden}.login-screen:before{content:"";position:absolute;width:660px;height:660px;border:1px solid #dcece7;border-radius:50%;box-shadow:0 0 0 34px #f0f8f6,0 0 0 80px #f5faf9;left:50%;top:50%;transform:translate(-50%,-50%);pointer-events:none}.login-card{position:relative;width:100%;max-width:410px;padding:30px;border-radius:18px;background:rgba(255,255,255,.96);border:1px solid #dce9e6;box-shadow:0 24px 70px #173f3a12;display:flex;flex-direction:column;gap:16px;animation:login-enter .35s ease-out}.login-card__brand{display:flex;align-items:center;gap:11px;margin-bottom:8px}.login-card__mark{width:39px;height:39px;display:grid;place-items:center;border-radius:12px;background:#54d9b5;color:#123d34;font-size:20px;font-weight:700}.login-card__brand-copy{min-width:0}.login-card__title{margin:0;font-size:21px;font-weight:600;color:#24313b}.login-card__subtitle{margin:2px 0 0;font-size:12px;color:#7b8a94}.login-field{display:flex;flex-direction:column;gap:6px}.login-field__label{font-size:12px;color:#536675}.login-field__control{height:43px;display:flex;align-items:center;gap:8px;padding:0 11px;border:1px solid #d5e1e0;border-radius:10px;color:#8a9aa2;transition:border-color .15s,box-shadow .15s}.login-field__control:focus-within{border-color:#71aa9f;box-shadow:0 0 0 3px #54d9b51c}.login-field__control input{flex:1;min-width:0;height:100%;padding:0;border:0;outline:0;background:transparent;color:#25323d;caret-color:#08776d}.login-field__password-toggle{display:inline-flex;align-items:center;gap:4px;height:27px;padding:0 8px;border:1px solid #d5e1e0;border-radius:7px;background:#f8fbfa;color:#48636a;font-size:12px}.login-field__password-toggle:hover{background:#eaf6f2;color:#08776d}.login-field__tools{display:flex;justify-content:space-between;align-items:center;font-size:11px;color:#8b989e}.login-field__tools button{padding:0;border:0;background:none;color:#08776d;font-size:12px}.login-card__error{margin:0;padding:9px 11px;border-radius:8px;background:#fff1ed;color:#b4483d;font-size:12px}.login-card__submit{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:43px;border:0;border-radius:10px;background:#173d38;color:#fff;font-size:13px;font-weight:600;cursor:pointer;transition:background .15s,transform .12s}.login-card__submit:hover:not(:disabled){background:#0d6b61}.login-card__submit:active:not(:disabled){transform:scale(.98)}.login-card__submit:disabled{opacity:.6;cursor:not-allowed}.login-card__status{text-align:center;margin:0;color:#6c8784;font-size:12px;min-height:18px}.login-card__meta{display:flex;justify-content:center;gap:7px;color:#9aa6ab;font-size:11px;margin-top:2px}.login-card:after{content:"HAITLIFY WORKSPACE";position:absolute;top:15px;right:18px;color:#a0b8b3;font:9px ui-monospace,monospace;letter-spacing:.08em}@keyframes login-enter{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}@media(max-width:700px){.login-screen{padding:16px}.login-screen:before{width:420px;height:420px}.login-card{padding:23px 19px;border-radius:16px}.login-card:after{display:none}.login-card__title{font-size:19px}}@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation:none!important;transition:none!important}}
</style>
