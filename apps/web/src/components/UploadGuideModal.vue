<template>
  <dialog ref="dlgRef" class="native-dialog reader-wide" closedby="any" aria-labelledby="upload-dlg-title" @close="onClose">
    <div class="dlg-head">
      <h1 id="upload-dlg-title">📤 多机器上传码管理 & Node.js 增量同步客户端</h1>
      <button type="button" class="btn btn-sm" @click="close">✕ 关闭</button>
    </div>

    <div class="dlg-body" style="display:flex;flex-direction:column;gap:14px;">
      <div class="callout callout-blue" style="margin:0;">
        <strong>🛡️ 多机隔离 & 防串台保护机制：</strong>
        你可以为每台电脑分别创建独立的<strong>机器识别码</strong>与<strong>专属上报 URL</strong>（每台机器独立维护增量水位线，互不干扰）。
        首次在某台机器运行后，系统自动绑定该机器的<strong>硬件指纹</strong>（macOS <code>IOPlatformUUID</code> / Linux <code>machine-id</code> / Windows <code>MachineGuid</code>）；若不小心把 A 机器的 URL 拿到 B 机器运行，服务端会立即返回 <code>409</code> 拦截并明确报出冲突机器名，防止数据与水位线串台。
      </div>

      <!-- Download Node.js Client -->
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 14px;background:#f8fafc;border:1px solid var(--border);border-radius:10px;">
        <div>
          <div style="font-weight:700;font-size:13.5px;">第一步：下载零依赖跨平台 Node.js 原生增量客户端（支持 macOS / Windows / Linux，需 Node ≥ 22.5）</div>
          <div style="font-size:12px;color:var(--subtle);">内置交互式引导向导：每次运行自动引导确认<strong>时间段（默认上次上传~今天，首次近 1 个月）</strong>、<strong>上传平台</strong>（Codex / Antigravity / Claude Code / Cursor / Trae / WorkBuddy / DeepSeek / 豆包工作 / Orca）与<strong>本地项目/文件夹</strong>，并自动记忆配置；不改选择时一路回车即可确认上传（无人值守可加 <code>--yes</code>）。</div>
        </div>
        <a :href="agentDownloadUrl" download="my-ai-life-sync-agent.mjs" class="btn btn-sync" style="text-decoration:none;">
          ⬇️ 下载 my-ai-life-sync-agent.mjs
        </a>
      </div>

      <!-- Sync Agent Usage, Privacy Protection & Local Coach Skill Guide -->
      <div style="padding:10px 14px;background:#f8fafc;border:1px solid var(--border);border-radius:10px;font-size:12px;line-height:1.65;color:var(--muted);">
        <div style="font-weight:800;font-size:13px;color:var(--text);margin-bottom:4px;">📖 隐私脱敏保护、AI 教练 Skill 与增量防重说明</div>
        <div>• <strong>🛡️ 全量隐私与密钥自动脱敏</strong>：上传前在本地自动识别并掩码各类 AI/云厂商 API Key、数据库连接串密码、JWT、私钥块、命令行口令及手机号/身份证/银行卡/邮箱/内网 IP，明文绝不离机。</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span>• <strong>🤖 个人 AI 教练自助分析</strong>：执行 <code>node my-ai-life-sync-agent.mjs install-skill</code> 一键安装 Skill 后，可在本地 Codex / Claude / Antigravity 中直接拉取本人高摩擦会话并回写优化建议。</span>
          <button type="button" class="btn btn-sm" @click="doCopy('node my-ai-life-sync-agent.mjs install-skill', '已复制 AI 教练 Skill 安装命令')">⌨️ 复制 Skill 安装命令</button>
        </div>
        <div>• <strong>本地已推送账本（<code>~/.my-ai-life-pushed-ledger.json</code>）</strong>：每次推送成功后自动记住已推条目，下次跳过重复项；若后台清理后需强制重传，请加 <code>--force</code>（或 <code>--rebuild</code>）。</div>
      </div>

      <div v-if="modalError" class="callout" style="margin:0;padding:8px 12px;background:#fff1f2;border:1px solid #fecdd3;color:#be123c;font-size:12.5px;">
        ⚠️ {{ modalError }}
      </div>

      <!-- Optional Upload Date Range Picker -->
      <div style="display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;padding:10px 14px;background:#f0fdfa;border:1px solid #99f6e4;border-radius:10px;">
        <div class="field" style="min-width:155px;">
          <label>📅 上传起始日期（可选 --since）</label>
          <input v-model="sinceDate" type="date" class="ctrl" />
        </div>
        <div class="field" style="min-width:155px;">
          <label>📅 上传结束日期（可选 --until）</label>
          <input v-model="untilDate" type="date" class="ctrl" />
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;padding-bottom:2px;">
          <button type="button" class="btn btn-sm" @click="applyPresetDays(7)">最近 7 天</button>
          <button type="button" class="btn btn-sm" @click="applyPresetMonth">本月</button>
          <button type="button" class="btn btn-sm" @click="sinceDate = ''; untilDate = ''">不限（默认增量）</button>
        </div>
        <span style="font-size:11.5px;color:#115e59;margin-left:auto;">
          下方「⌨️ 复制命令」会自动带上所选时间段参数
        </span>
      </div>

      <!-- Add New Machine Form -->
      <form
        style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;padding:12px 14px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;"
        @submit.prevent="addDevice"
      >
        <div class="field" style="flex:1;min-width:190px;">
          <label>新增机器识别码 *（2~32位英文/数字/短横线，不含空格）</label>
          <input v-model="newMachineCode" class="ctrl" required placeholder="如：office-mac / home-imac / linux-dev" />
        </div>
        <div class="field" style="flex:1;min-width:190px;">
          <label>设备备注（可选）</label>
          <input v-model="newLabel" class="ctrl" placeholder="如：公司 MacBook Pro M4" />
        </div>
        <button type="submit" class="btn btn-primary" :disabled="creating">
          {{ creating ? '创建中...' : '+ 生成专属上传码与 URL' }}
        </button>
      </form>

      <!-- Devices List -->
      <div>
        <div style="font-size:13px;font-weight:800;margin-bottom:8px;">
          💻 我的已配置机器列表（共 {{ devices.length }} 台）
        </div>
        <div v-if="loading" class="empty-state">⏳ 正在加载设备列表...</div>
        <div v-else style="display:flex;flex-direction:column;gap:10px;">
          <div
            v-for="d in devices"
            :key="d.id"
            style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:#fff;display:flex;flex-direction:column;gap:8px;"
          >
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                <span class="badge b-codex" style="font-size:12px;">💻 {{ d.machineCode }}</span>
                <strong style="font-size:13.5px;">{{ d.label || d.machineCode }}</strong>
                <span v-if="d.boundFingerprint" class="badge b-good" :title="`硬件指纹: ${d.boundFingerprint}`">
                  🔒 已绑定：{{ d.boundHostname || '未知主机' }} ({{ d.boundPlatform || '-' }})
                </span>
                <span v-else class="badge b-warn">⏳ 待首次上传自动绑定本机指纹</span>
              </div>
              <div style="font-size:11.5px;color:var(--subtle);">
                已上传 {{ d.uploadCount }} 次
                <template v-if="d.lastUploadAt"> · 最近 {{ d.lastUploadAt }}</template>
              </div>
            </div>

            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <input :value="resolvePublicIngestUrl(d.ingestUrl)" class="ctrl" readonly style="flex:1;min-width:260px;font-family:monospace;font-size:11.5px;background:#f8fafc;" />
              <button type="button" class="btn btn-sm btn-primary" @click="doCopy(resolvePublicIngestUrl(d.ingestUrl), `已复制 ${d.machineCode} 上报 URL`)">📋 复制 URL</button>
              <button
                type="button"
                class="btn btn-sm"
                @click="doCopy(buildSyncCommand(d), `已复制 ${d.machineCode} 运行命令`)"
              >
                ⌨️ 复制命令
              </button>
              <button type="button" class="btn btn-sm" :disabled="Boolean(busyDeviceId)" @click="rotateDev(d)">🔄 重置 Token</button>
              <button
                v-if="d.boundFingerprint"
                type="button"
                class="btn btn-sm"
                :disabled="Boolean(busyDeviceId)"
                title="更换新电脑时可先解绑原硬件指纹，下次运行自动绑定新电脑"
                @click="unbindDev(d)"
              >
                🔓 解绑指纹
              </button>
              <button v-if="devices.length > 1" type="button" class="btn btn-sm btn-danger" :disabled="Boolean(busyDeviceId)" @click="removeDev(d)">🗑️ 删除</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="dlg-foot">
      <button type="button" class="btn btn-primary" @click="close">完成</button>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { UserIngestDevice } from '@my-ai-life/shared';
import { api, apiUrl, resolvePublicIngestUrl } from '../api/client';
import { attachDialogLightDismissFallback, copyToClipboard, errMsg, recentCnDateRange, todayCnDate } from '../utils/format';

const agentDownloadUrl = apiUrl('/api/agent/download');

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'toast', msg: string): void;
}>();

const dlgRef = ref<HTMLDialogElement | null>(null);
const loading = ref(false);
const creating = ref(false);
const busyDeviceId = ref('');
const modalError = ref('');
const devices = ref<UserIngestDevice[]>([]);
const newMachineCode = ref('');
const newLabel = ref('');
const sinceDate = ref('');
const untilDate = ref('');
let reqSeq = 0;

function applyPresetDays(days: number) {
  const { start, end } = recentCnDateRange(days);
  sinceDate.value = start;
  untilDate.value = end;
}

function applyPresetMonth() {
  const today = todayCnDate();
  sinceDate.value = `${today.slice(0, 8)}01`;
  untilDate.value = today;
}

function buildSyncCommand(d: UserIngestDevice): string {
  const parts = [`node my-ai-life-sync-agent.mjs --url "${resolvePublicIngestUrl(d.ingestUrl)}"`];
  if (sinceDate.value) parts.push(`--since ${sinceDate.value}`);
  if (untilDate.value) parts.push(`--until ${untilDate.value}`);
  return parts.join(' ');
}

let cleanupFallback = () => {};

async function loadDevices() {
  const seq = ++reqSeq;
  loading.value = true;
  modalError.value = '';
  try {
    const res = await api.getDevices();
    if (seq !== reqSeq) return;
    devices.value = res.devices;
  } catch (err) {
    if (seq !== reqSeq) return;
    modalError.value = `加载设备失败：${errMsg(err)}`;
    emit('toast', modalError.value);
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

function syncOpen(isOpen: boolean) {
  const el = dlgRef.value;
  if (isOpen) {
    if (el && !el.open) el.showModal();
    loadDevices();
  } else if (el && el.open) {
    el.close();
  }
}

onMounted(() => {
  if (dlgRef.value) cleanupFallback = attachDialogLightDismissFallback(dlgRef.value);
  if (props.open) syncOpen(true);
});
onBeforeUnmount(() => cleanupFallback());

watch(() => props.open, syncOpen);

async function addDevice() {
  if (creating.value || !newMachineCode.value.trim()) return;
  creating.value = true;
  modalError.value = '';
  try {
    await api.createDevice({ machineCode: newMachineCode.value, label: newLabel.value });
    newMachineCode.value = '';
    newLabel.value = '';
    emit('toast', '✅ 已生成新的专属机器上传码与上报 URL');
    await loadDevices();
  } catch (err) {
    modalError.value = `创建失败：${errMsg(err)}`;
    emit('toast', modalError.value);
  } finally {
    creating.value = false;
  }
}

async function rotateDev(d: UserIngestDevice) {
  if (busyDeviceId.value) return;
  busyDeviceId.value = d.id;
  try {
    await api.rotateDeviceToken(d.id);
    emit('toast', `🔄 已重置「${d.machineCode}」的上传 Token`);
    await loadDevices();
  } catch (err) {
    emit('toast', `重置失败：${errMsg(err)}`);
  } finally {
    busyDeviceId.value = '';
  }
}

async function unbindDev(d: UserIngestDevice) {
  if (busyDeviceId.value) return;
  busyDeviceId.value = d.id;
  try {
    await api.unbindDevice(d.id);
    emit('toast', `🔓 已解绑「${d.machineCode}」的硬件指纹，下次运行将自动绑定新机器`);
    await loadDevices();
  } catch (err) {
    emit('toast', `解绑失败：${errMsg(err)}`);
  } finally {
    busyDeviceId.value = '';
  }
}

async function removeDev(d: UserIngestDevice) {
  if (busyDeviceId.value) return;
  busyDeviceId.value = d.id;
  try {
    await api.deleteDevice(d.id);
    emit('toast', `🗑️ 已删除机器「${d.machineCode}」上传码`);
    await loadDevices();
  } catch (err) {
    emit('toast', `删除失败：${errMsg(err)}`);
  } finally {
    busyDeviceId.value = '';
  }
}

function close() {
  dlgRef.value?.close();
}
function onClose() {
  if (dlgRef.value) dlgRef.value.returnValue = '';
  emit('close');
}

async function doCopy(text: string, msg: string) {
  const ok = await copyToClipboard(text);
  emit('toast', ok ? msg : '复制失败');
}
</script>
