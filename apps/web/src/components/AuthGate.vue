<template>
  <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:linear-gradient(135deg,#0f172a 0%,#1e293b 55%,#1e1b4b 100%);">
    <div style="width:min(430px,94vw);background:#fff;border-radius:16px;padding:28px 26px;box-shadow:0 24px 60px rgba(0,0,0,0.35);">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;">
        <span class="brand-dot" style="width:12px;height:12px;"></span>
        <h1 style="margin:0;font-size:20px;font-weight:800;color:#0f172a;">My AI Life · AI 学习分享平台</h1>
      </div>
      <p style="margin:0 0 18px;font-size:12.5px;color:#64748b;">
        记录个人多智能体开发复盘、沉淀提示词收藏，并与团队互相分享 AI 实战经验。
      </p>

      <div class="main-tabs" style="width:100%;justify-content:center;margin-bottom:18px;">
        <button class="main-tab" style="flex:1;justify-content:center;" :class="{ active: mode === 'login' }" @click="switchMode('login')">
          登录账号
        </button>
        <button class="main-tab" style="flex:1;justify-content:center;" :class="{ active: mode === 'register' }" @click="switchMode('register')">
          新用户注册
        </button>
      </div>

      <div v-if="errorMsg" style="background:#fff1f2;border:1px solid #fecdd3;color:#be123c;padding:9px 12px;border-radius:8px;font-size:12.5px;margin-bottom:12px;">
        {{ errorMsg }}
      </div>
      <div v-if="successMsg" style="background:#ecfdf5;border:1px solid #6ee7b7;color:#065f46;padding:9px 12px;border-radius:8px;font-size:12.5px;margin-bottom:12px;">
        {{ successMsg }}
      </div>

      <form class="form-grid" @submit.prevent="submit">
        <div class="field">
          <label>用户名（小写字母 / 数字 / 下划线）</label>
          <input v-model="username" class="ctrl" required autocomplete="username" placeholder="如：admin / zhangsan" />
        </div>

        <div v-if="mode === 'register'" class="field">
          <label>显示姓名</label>
          <input v-model="displayName" class="ctrl" required placeholder="如：张三" />
        </div>

        <div class="field">
          <label>密码（至少 6 位）</label>
          <input
            v-model="password"
            class="ctrl"
            type="password"
            required
            :autocomplete="mode === 'register' ? 'new-password' : 'current-password'"
            placeholder="请输入密码"
          />
        </div>

        <button type="submit" class="btn btn-primary" style="justify-content:center;padding:9px 14px;font-size:13.5px;margin-top:6px;" :disabled="submitting">
          {{ submitting ? '提交中...' : mode === 'login' ? '立即登录' : '提交注册申请（需管理员审批）' }}
        </button>
      </form>

      <div style="margin-top:16px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:11.5px;color:#64748b;line-height:1.6;">
        <div>🔒 注册后默认进入「待审核」状态，需管理员在后台确认后方可登录。</div>
        <div>🤝 登录后默认仅自己可见；主动勾选分享同事后，对方才能查看你的 AI 使用记录。</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import type { AuthUser } from '@my-ai-life/shared';
import { api, setStoredToken } from '../api/client';
import { errMsg } from '../utils/format';

const emit = defineEmits<{
  (e: 'authenticated', user: AuthUser): void;
}>();

const mode = ref<'login' | 'register'>('login');
const username = ref('');
const displayName = ref('');
const password = ref('');
const submitting = ref(false);
const errorMsg = ref('');
const successMsg = ref('');

function switchMode(m: 'login' | 'register') {
  mode.value = m;
  errorMsg.value = '';
  successMsg.value = '';
}

async function submit() {
  if (submitting.value) return;
  errorMsg.value = '';
  successMsg.value = '';
  submitting.value = true;
  try {
    if (mode.value === 'login') {
      const res = await api.login({ username: username.value, password: password.value });
      setStoredToken(res.token);
      emit('authenticated', res.user);
    } else {
      const res = await api.register({
        username: username.value,
        displayName: displayName.value,
        password: password.value,
      });
      successMsg.value = res.message || '注册申请已提交，请联系管理员审批通过后再登录';
      mode.value = 'login';
      password.value = '';
    }
  } catch (err) {
    errorMsg.value = errMsg(err);
  } finally {
    submitting.value = false;
  }
}
</script>
