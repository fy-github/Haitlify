<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { ArrowRight, Eye, EyeOff, LoaderCircle, LockKeyhole, UserRound, X } from '@lucide/vue'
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
const passwordInput = ref<HTMLInputElement>()
let disposed = false
onBeforeUnmount(() => { disposed = true })

const clearPassword = () => {
  password.value = ''
  passwordVisible.value = false
  errorMessage.value = ''
  passwordInput.value?.focus()
}

const submit = async (): Promise<void> => {
  if (disposed || submitting.value) return
  const trimmedUsername = username.value.trim()
  if (!trimmedUsername || !password.value) {
    errorMessage.value = '请输入用户名和密码'
    return
  }

  submitting.value = true
  errorMessage.value = ''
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
    <div class="login-wave" aria-hidden="true"></div>
    <div class="login-brand">
      <span aria-hidden="true">h</span>
      Haitlify
    </div>

    <form class="login-form" aria-labelledby="login-title" @submit.prevent="submit" @input="errorMessage = ''">
      <header>
        <h1 id="login-title">欢迎回来</h1>
        <p>登录 Haitlify AI 测试工作台</p>
      </header>

      <div class="login-field">
        <label for="login-username">用户名</label>
        <div class="login-field__control">
          <UserRound :size="18" aria-hidden="true" />
          <input
            id="login-username"
            v-model="username"
            name="username"
            type="text"
            autocomplete="username"
            placeholder="请输入用户名"
            :disabled="submitting"
          />
        </div>
      </div>

      <div class="login-field">
        <label for="login-password">密码</label>
        <div class="login-field__control">
          <LockKeyhole :size="18" aria-hidden="true" />
          <input
            id="login-password"
            ref="passwordInput"
            v-model="password"
            name="password"
            :type="passwordVisible ? 'text' : 'password'"
            autocomplete="current-password"
            placeholder="请输入密码"
            :disabled="submitting"
          />
          <button
            v-if="password"
            type="button"
            aria-label="清空密码"
            title="清空密码"
            :disabled="submitting"
            @click="clearPassword"
          >
            <X :size="17" aria-hidden="true" />
          </button>
          <button
            type="button"
            :aria-label="passwordVisible ? '隐藏密码' : '显示密码'"
            :title="passwordVisible ? '隐藏密码' : '显示密码'"
            :disabled="submitting"
            @click="passwordVisible = !passwordVisible"
          >
            <EyeOff v-if="passwordVisible" :size="19" aria-hidden="true" />
            <Eye v-else :size="19" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div class="login-feedback">
        <p v-if="errorMessage" role="alert">{{ errorMessage }}</p>
      </div>
      <button type="submit" class="login-submit" :disabled="submitting">
        {{ submitting ? '登录中…' : '登录' }}
        <LoaderCircle v-if="submitting" class="login-spinner" :size="18" aria-hidden="true" />
        <ArrowRight v-else :size="18" aria-hidden="true" />
      </button>
    </form>
  </main>
</template>

<style scoped>
.login-screen {
  position: relative;
  isolation: isolate;
  overflow: clip;
  display: grid;
  grid-template-columns: 1fr 1fr;
  min-height: 100vh;
  min-height: 100svh;
  padding: 16px;
  background: #092f35;
}

.login-wave,
.login-screen::after {
  position: absolute;
  z-index: -1;
  pointer-events: none;
}

.login-wave { inset: -8% 27% -8% -8%; }

.login-wave::before {
  content: "";
  display: block;
  height: 100%;
  background: url('./login-wave.webp') center / 100% 100% no-repeat;
}

.login-screen::after {
  content: "";
  inset: 0;
  background: linear-gradient(94deg,
    transparent 2%, #469e971e 12%, #72c6bc47 22%, #91d2c884 32%,
    #ade2d9b8 42%, #c4ede5dd 52%, #d8f2ebf7 60%, #e4f6f1 66%,
    #f4fbf9 86%, var(--surface-raised));
}

.login-brand {
  display: flex;
  align-items: center;
  align-self: stretch;
  align-content: flex-start;
  flex-wrap: wrap;
  gap: 11px;
  padding: clamp(28px, 3.5vw, 64px);
  color: var(--text-inverse);
  font-size: 26px;
  font-weight: 650;
  letter-spacing: -.04em;
}

.login-brand span {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 11px;
  background: #55d5b6;
  color: #173f36;
  font-weight: 700;
  font-style: italic;
  line-height: 1;
}

.login-form {
  width: min(380px, 82%);
  margin: auto;
  padding: 40px 0;
  color: var(--text-primary);
}

.login-form h1 {
  margin: 0;
  font-size: 32px;
  font-weight: var(--font-weight-semibold);
  line-height: 1.35;
  letter-spacing: -.03em;
}

.login-form header p {
  margin: 9px 0 38px;
  font-size: 15px;
  line-height: 1.6;
  color: var(--text-regular);
}

.login-field + .login-field { margin-top: 22px; }

.login-field label {
  display: block;
  margin-bottom: 9px;
  font-weight: var(--font-weight-medium);
  line-height: 20px;
}

.login-field__control {
  display: flex;
  align-items: center;
  height: 50px;
  padding: 0 5px 0 15px;
  color: var(--text-tertiary);
  background: var(--surface-raised);
  border: 1px solid #d5dce0;
  border-radius: 10px;
  transition: border-color .15s, color .15s;
}

.login-field__control:focus-within {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.login-field input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 10px;
  border: 0;
  outline: none;
  color: var(--text-primary);
  font: inherit;
  font-size: 15px;
  caret-color: var(--brand-primary);
}

.login-field input::placeholder { color: var(--text-placeholder); }

.login-form button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  border: 0;
  cursor: pointer;
  transition: background-color .15s, color .15s;
}

.login-field button {
  width: 38px;
  height: 38px;
  padding: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-tertiary);
}

.login-field button:is(:hover, :focus-visible):enabled {
  color: var(--brand-primary);
  background: var(--brand-primary-subtle);
}

.login-feedback {
  display: flex;
  align-items: center;
  min-height: 36px;
}

.login-feedback p {
  margin: 0;
  padding: 6px 0;
  color: var(--status-danger-text);
  font-size: var(--font-size-sm);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.login-submit {
  width: 100%;
  height: 50px;
  gap: 9px;
  border-radius: 10px;
  background: var(--brand-primary);
  color: var(--brand-primary-contrast);
  font-size: var(--font-size-lg);
  font-weight: var(--font-weight-semibold);
}

.login-submit:is(:hover, :focus-visible):enabled { background: var(--brand-primary-hover); }
.login-submit:active:enabled { background: var(--brand-primary-active); }
.login-form button:disabled { opacity: .65; cursor: wait; }

@media (prefers-reduced-motion: no-preference) {
  /* Separate transforms keep both axes compositable. A quarter-cycle offset avoids a pause. */
  .login-wave { animation: login-drift 9s ease-in-out -4.5s infinite alternate; }
  .login-wave::before { animation: login-swell 9s ease-in-out infinite alternate; }

  @keyframes login-swell {
    from { transform: translateY(-3%) skewX(-2deg) scaleY(1.04); }
    to { transform: translateY(3%) skewX(2deg) scaleY(1.1); }
  }

  @keyframes login-drift {
    from { transform: translateX(-3%); }
    to { transform: translateX(3%); }
  }

  .login-spinner { animation: login-spin 1s linear infinite; }
  @keyframes login-spin { to { transform: rotate(1turn); } }
}

@media (max-width: 800px) {
  .login-screen {
    grid-template-columns: 100%;
    grid-template-rows: clamp(96px, 21svh, 190px) auto;
    padding: 12px;
  }

  .login-wave { inset: -5% -8% 51%; }

  .login-wave::before {
    background-size: cover;
    background-position: center 35%;
  }

  .login-screen::after {
    background: linear-gradient(174deg,
      transparent 1%, #55afa91c 9%, #8dd6ca6b 17%, #b7e7ddba 25%,
      #d6f2ecf2 34%, #e6f6f2 40%, #f6fbfa 66%, var(--surface-raised) 90%);
  }

  .login-brand {
    align-content: center;
    padding: 0 6%;
    font-size: 23px;
  }

  .login-form {
    width: min(380px, 88%);
    margin: clamp(36px, 8svh, 88px) auto auto;
    padding: 0 0 12px;
  }

  .login-form h1 { font-size: 28px; }
  .login-form header p { margin-bottom: 30px; }
  .login-field input { font-size: var(--font-size-lg); }
}
</style>
