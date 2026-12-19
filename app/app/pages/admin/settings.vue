<script setup lang="ts">
import { onBeforeRouteLeave } from 'vue-router'
import { useConfirmDialog } from '~/composables/useConfirmDialog'

definePageMeta({
  middleware: ['admin'],
})

interface RolePriorityItem {
  id: string
  name: string
  description: string | null
  priority: number
  kind: 'activity' | 'account'
}

interface FeatureConfig {
  enabled: boolean
  view: boolean
  create: boolean
  edit: boolean
  delete: boolean
  [action: string]: boolean
}

interface SiteSettings {
  site_name: string
  site_description: string
  event_name: string
  event_year: number
  app_version: string
  release_notes: string
  timezone: string
  logo_url: string
  favicon_url: string
  social_links: {
    instagram: string
    x: string
    tiktok: string
    youtube: string
    github: string
    discord: string
  }
  site_visibility?: 'public' | 'private'
  maintenance_mode?: boolean
  maintenance_message?: string
  login_enabled?: boolean
  require_login?: boolean
  feature_settings: Record<string, FeatureConfig>
  ai_approval_settings: Record<string, boolean>
  notification_settings: {
    enabled: boolean
    categories: Record<string, boolean>
    return_due_all_users: true
    deadline_reminders: { tasks: number[]; submissions: number[] }
    daily_schedule: { enabled: boolean; time: string }
  }
  operation_settings: {
    calendar_default_view: 'month' | 'list'
    task_default_status: 'todo' | 'in_progress' | 'review' | 'done'
    upload_max_file_size_mb: number
    receipt_storage: { folder_id: string | null; category: string }
  }
  security_settings: {
    session_duration_hours: number
    login_attempt_limit: number
    login_lock_minutes: number
    force_password_change: boolean
  }
}

interface UserOption {
  id: string
  student_number: string
  name: string
  nickname: string | null
}

interface SettingLog {
  id: string
  setting_key: string
  old_value: string | null
  new_value: string
  changed_at: string
  changed_by_name: string | null
  changed_by_nickname: string | null
}

const api = useApi()
const { confirm } = useConfirmDialog()
const featureOptions = [
  { key: 'tasks', title: 'タスク' },
  { key: 'calendar', title: 'カレンダー' },
  { key: 'news', title: 'お知らせ' },
  { key: 'scripts', title: '台本' },
  { key: 'accounting', title: '会計' },
  { key: 'equipment', title: '備品・小道具' },
  { key: 'attendance', title: '出欠' },
  { key: 'surveys', title: 'アンケート' },
  { key: 'files', title: 'ファイル' },
  { key: 'submissions', title: '提出物' },
  { key: 'decisions', title: '意思決定' },
  { key: 'minutes', title: '議事録' },
  { key: 'tool_rental', title: '工具貸出' },
  { key: 'wishlist', title: 'ほしい物リスト' },
  { key: 'milk_collection', title: '牛乳パック回収' },
  { key: 'members', title: 'メンバー管理' },
]
const aiApprovalOptions = [
  { key: 'tasks', title: 'タスク' },
  { key: 'calendar', title: 'カレンダー' },
  { key: 'scripts', title: '台本' },
  { key: 'minutes', title: '議事録' },
  { key: 'ai_analysis', title: 'AIによる分析・提案' },
  { key: 'news', title: 'お知らせ' },
  { key: 'accounting', title: '会計' },
  { key: 'equipment', title: '備品・小道具' },
  { key: 'attendance', title: '出欠' },
  { key: 'surveys', title: 'アンケート' },
  { key: 'files', title: 'ファイル' },
  { key: 'submissions', title: '提出物' },
  { key: 'decisions', title: '意思決定' },
  { key: 'tool_rental', title: '工具貸出' },
  { key: 'wishlist', title: 'ほしい物リスト' },
  { key: 'milk_collection', title: '牛乳パック回収' },
  { key: 'members', title: 'メンバー管理' },
  { key: 'account_admin', title: 'アカウント管理' },
]
function defaultAiApprovalSettings(): Record<string, boolean> {
  return {
  tasks: false,
  calendar: false,
  scripts: false,
  minutes: false,
  ai_analysis: false,
  news: true,
  accounting: true,
  equipment: true,
  attendance: true,
  surveys: true,
  files: true,
  submissions: true,
  decisions: true,
  tool_rental: true,
  wishlist: true,
  milk_collection: true,
  members: true,
  account_admin: true,
}
}
const deadlineReminderOptions = [
  { minutes: 10080, title: '7日前' },
  { minutes: 4320, title: '3日前' },
  { minutes: 1440, title: '24時間前' },
  { minutes: 720, title: '12時間前' },
  { minutes: 180, title: '3時間前' },
  { minutes: 30, title: '30分前' },
  { minutes: 15, title: '15分前' },
  { minutes: 10, title: '10分前' },
  { minutes: 5, title: '5分前' },
]
const notificationOptions = [
  { key: 'news', title: 'お知らせ' },
  { key: 'tasks', title: 'タスク' },
  { key: 'calendar', title: 'カレンダー' },
  { key: 'attendance', title: '出欠関連' },
  { key: 'submissions', title: '提出期限' },
  { key: 'tool_rental', title: '返却期限' },
  { key: 'surveys', title: 'アンケート' },
  { key: 'decisions', title: '意思決定' },
  { key: 'equipment', title: '備品' },
  { key: 'accounting', title: '会計' },
  { key: 'files', title: 'ファイル' },
  { key: 'milk_collection', title: '牛乳パック回収' },
  { key: 'wishlist', title: 'ほしい物リスト' },
  { key: 'account_admin', title: 'アカウント管理' },
]
function defaultFeatureSettings(): Record<string, FeatureConfig> {
  return Object.fromEntries(featureOptions.map(({ key }) => [key, {
    enabled: true, view: true, create: true, edit: true, delete: true,
  }]))
}

function featureConfig(key: string): FeatureConfig {
  return settings.feature_settings[key] ?? (settings.feature_settings[key] = {
    enabled: true, view: true, create: true, edit: true, delete: true,
  })
}

const defaultSettings = (): SiteSettings => ({
  site_name: '',
  site_description: '',
  event_name: '',
  event_year: new Date().getFullYear(),
  app_version: 'v1.0.0',
  release_notes: '初期リリース',
  timezone: 'Asia/Tokyo',
  logo_url: '',
  favicon_url: '',
  social_links: {
    instagram: '',
    x: '',
    tiktok: '',
    youtube: '',
    github: '',
    discord: '',
  },
  site_visibility: 'public',
  maintenance_mode: false,
  maintenance_message: '現在メンテナンス中です。しばらくお待ちください。',
  login_enabled: true,
  require_login: true,
  feature_settings: defaultFeatureSettings(),
  ai_approval_settings: defaultAiApprovalSettings(),
  notification_settings: {
    enabled: true,
    categories: Object.fromEntries(notificationOptions.map(({ key }) => [key, true])),
    return_due_all_users: true,
    deadline_reminders: {
      tasks: [4320, 1440, 180, 30],
      submissions: [10080, 4320, 1440, 180, 30],
    },
    daily_schedule: { enabled: false, time: '08:00' },
  },
  operation_settings: {
    calendar_default_view: 'month',
    task_default_status: 'todo',
    upload_max_file_size_mb: 25,
    receipt_storage: { folder_id: null, category: 'receipts' },
  },
  security_settings: {
    session_duration_hours: 168,
    login_attempt_limit: 5,
    login_lock_minutes: 15,
    force_password_change: false,
  },
})
const settings = reactive<SiteSettings>(defaultSettings())
const initialSnapshot = ref('')
const importantAdmins = ref<UserOption[]>([])
const users = ref<UserOption[]>([])
const settingLogs = ref<SettingLog[]>([])
const systemInfo = ref<{
  api_status: string
  database_status: string
  app_version: string
  release_notes: string
  deployment_id: string
  deployment_tag: string | null
  checked_at: string
} | null>(null)
const selectedUserId = ref('')
const assignDialogOpen = ref(false)
const loading = ref(true)
const saving = ref(false)
const assigning = ref(false)
const isImportantSettingsAdmin = ref(false)
const snackbar = useSnackbar()
const receiptStorageFolders = ref<Array<{ id: string; path: string; name: string }>>([])
const receiptStorageCategories = ref<Array<{ slug: string; name: string }>>([])
const activityRoles = ref<RolePriorityItem[]>([])
const accountRoles = ref<RolePriorityItem[]>([])
const rolePriorityLoading = ref(false)
const rolePrioritySaving = ref(false)
const initialRoleSnapshot = ref('')
const rolePriorityItems = computed(() => [
  ...activityRoles.value,
  ...accountRoles.value,
].sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name, 'ja') || a.kind.localeCompare(b.kind)))
const rolePriorityOptions = computed(() => Array.from(
  { length: Math.max(20, rolePriorityItems.value.length) },
  (_, index) => ({ title: `${index + 1}位`, value: index + 1 }),
))

const hasUnsavedChanges = computed(() =>
  initialSnapshot.value !== JSON.stringify(settings) ||
  (initialRoleSnapshot.value !== '' && initialRoleSnapshot.value !== JSON.stringify({ activity: activityRoles.value, account: accountRoles.value })),
)
const availableUsers = computed(() => {
  const assigned = new Set(importantAdmins.value.map((user) => user.id))
  return users.value.filter((user) => !assigned.has(user.id))
})


function displayUser(user: UserOption) {
  const displayName = user.nickname || user.name
  return `${displayName}（${user.student_number}）`
}

function formatSettingLogKey(key: string) {
  if (key === 'ai_approval_settings') return 'AI操作の承認ルール'
  const accountRolePriorityPrefix = 'account_role_priority:'
  if (key.startsWith(accountRolePriorityPrefix)) {
    return `アカウントロール優先順位：${key.slice(accountRolePriorityPrefix.length)}`
  }
  return key
}

async function loadSettings() {
  loading.value = true

  try {
    const response = await api.apiFetch<{ settings: Partial<SiteSettings> }>(
      '/api/admin/settings',
    )
    Object.assign(settings, response.settings)
    settings.social_links = {
      ...defaultSettings().social_links,
      ...(response.settings.social_links ?? {}),
    }
    const featureDefaults = defaultFeatureSettings()
    const storedFeatures = response.settings.feature_settings ?? {}
    settings.feature_settings = Object.fromEntries(
      Object.entries({ ...featureDefaults, ...storedFeatures }).map(([key, config]) => [
        key,
        {
          ...(featureDefaults[key] ?? {
            enabled: true, view: true, create: true, edit: true, delete: true,
          }),
          ...config,
        },
      ]),
    )
    settings.ai_approval_settings = {
      ...defaultAiApprovalSettings(),
      ...(response.settings.ai_approval_settings ?? {}),
    }
    const defaultNotificationSettings = defaultSettings().notification_settings
    settings.notification_settings = {
      ...defaultNotificationSettings,
      ...(response.settings.notification_settings ?? {}),
      categories: {
        ...defaultNotificationSettings.categories,
        ...(response.settings.notification_settings?.categories ?? {}),
      },
      deadline_reminders: {
        tasks: response.settings.notification_settings?.deadline_reminders?.tasks ??
          defaultNotificationSettings.deadline_reminders.tasks,
        submissions: response.settings.notification_settings?.deadline_reminders?.submissions ??
          defaultNotificationSettings.deadline_reminders.submissions,
      },
      daily_schedule: {
        ...defaultNotificationSettings.daily_schedule,
        ...(response.settings.notification_settings?.daily_schedule ?? {}),
      },
      return_due_all_users: true,
    }
    settings.operation_settings = {
      ...defaultSettings().operation_settings,
      ...(response.settings.operation_settings ?? {}),
      receipt_storage: {
        ...defaultSettings().operation_settings.receipt_storage,
        ...(response.settings.operation_settings?.receipt_storage ?? {}),
      },
    }
    try {
      const [folderResponse, categoryResponse] = await Promise.all([
        api.apiFetch<{ folders: Array<{ id: string; path: string; name: string }> }>('/api/file-folders?all=true'),
        api.apiFetch<{ categories: Array<{ slug: string; name: string; is_active?: number }> }>('/api/files/categories'),
      ])
      receiptStorageFolders.value = folderResponse.folders ?? []
      receiptStorageCategories.value = (categoryResponse.categories ?? []).filter(category => category.is_active !== 0)
    } catch (storageError) {
      console.warn('レシート保存先の候補を取得できませんでした。', storageError)
      receiptStorageFolders.value = []
      receiptStorageCategories.value = []
    }
    settings.security_settings = {
      ...defaultSettings().security_settings,
      ...(response.settings.security_settings ?? {}),
    }
    initialSnapshot.value = JSON.stringify(settings)
    const logResponse = await api.apiFetch<{ logs: SettingLog[] }>(
      '/api/admin/settings/logs',
    )
    settingLogs.value = logResponse.logs
    try {
      systemInfo.value = await api.apiFetch<{
        api_status: string
        database_status: string
        app_version: string
        release_notes: string
        deployment_id: string
        deployment_tag: string | null
        checked_at: string
      }>('/api/admin/settings/system-info')
    } catch (systemError) {
      console.warn('システム情報を取得できませんでした。', systemError)
      systemInfo.value = null
    }

    try {
      const adminResponse = await api.apiFetch<{ users: UserOption[] }>(
        '/api/admin/settings/roles',
      )
      isImportantSettingsAdmin.value = true
      importantAdmins.value = adminResponse.users
    } catch {
      isImportantSettingsAdmin.value = false
    }

    if (isImportantSettingsAdmin.value) {
      try {
        const candidateResponse = await api.apiFetch<{ users: UserOption[] }>(
          '/api/admin/settings/roles/candidates',
        )
        users.value = candidateResponse.users
      } catch (error) {
        console.error(error)
        snackbar.error('重要設定管理者の候補一覧を取得できませんでした。')
      }
    }
  } catch (error) {
    console.error(error)
    snackbar.error('サイト設定を取得できませんでした。')
  } finally {
    loading.value = false
  }
}


async function loadRolePriorities() {
  rolePriorityLoading.value = true
  try {
    const [activityResponse, accountResponse] = await Promise.all([
      api.apiFetch<{ roles: Array<Omit<RolePriorityItem, 'kind'>> }>('/api/roles'),
      api.apiFetch<{ account_roles: Array<Omit<RolePriorityItem, 'kind'>> }>('/api/account-roles'),
    ])
    activityRoles.value = activityResponse.roles.map(role => ({ ...role, kind: 'activity' }))
    accountRoles.value = accountResponse.account_roles.map(role => ({ ...role, kind: 'account' }))
    initialRoleSnapshot.value = JSON.stringify({ activity: activityRoles.value, account: accountRoles.value })
  } catch (error) {
    console.error(error)
    snackbar.error('ロールの優先順位を取得できませんでした。')
  } finally {
    rolePriorityLoading.value = false
  }
}

function setRolePriority(item: RolePriorityItem, rank: unknown) {
  const nextRank = Number(rank)
  if (!Number.isInteger(nextRank) || nextRank < 1 || rolePrioritySaving.value) return
  item.priority = nextRank * 10
}

function moveRolePriority(index: number, direction: -1 | 1) {
  const ordered = [...rolePriorityItems.value]
  const targetIndex = index + direction
  if (targetIndex < 0 || targetIndex >= ordered.length || rolePrioritySaving.value) return

  const current = ordered[index]
  const target = ordered[targetIndex]
  if (!current || !target || current.priority === target.priority) return

  const currentPriority = current.priority
  current.priority = target.priority
  target.priority = currentPriority
}

async function saveSettings() {
  if (saving.value || !hasUnsavedChanges.value) return
  saving.value = true

  const settingsChanged = initialSnapshot.value !== JSON.stringify(settings)
  const roleSnapshot = initialRoleSnapshot.value
    ? JSON.parse(initialRoleSnapshot.value) as { activity: RolePriorityItem[]; account: RolePriorityItem[] }
    : { activity: [], account: [] }
  const originalPriorities = new Map(
    [...roleSnapshot.activity, ...roleSnapshot.account].map(item => [`${item.kind}:${item.id}`, item.priority]),
  )
  const changedRoles = rolePriorityItems.value.filter(
    item => originalPriorities.get(`${item.kind}:${item.id}`) !== item.priority,
  )

  const payload: Partial<SiteSettings> = {
    site_name: settings.site_name.trim(),
    site_description: settings.site_description.trim(),
    event_name: settings.event_name.trim(),
    event_year: Number(settings.event_year),
    app_version: settings.app_version.trim(),
    release_notes: settings.release_notes.trim(),
    timezone: settings.timezone,
    logo_url: settings.logo_url.trim(),
    favicon_url: settings.favicon_url.trim(),
    social_links: settings.social_links,
    feature_settings: settings.feature_settings,
    ai_approval_settings: settings.ai_approval_settings,
    notification_settings: {
      ...settings.notification_settings,
      return_due_all_users: true,
    },
    operation_settings: settings.operation_settings,
  }

  if (isImportantSettingsAdmin.value) {
    payload.site_visibility = settings.site_visibility
    payload.maintenance_mode = settings.maintenance_mode
    payload.maintenance_message = settings.maintenance_message
    payload.login_enabled = settings.login_enabled
    payload.require_login = settings.require_login
    payload.security_settings = settings.security_settings
  }

  try {
    if (settingsChanged) {
      await api.apiFetch('/api/admin/settings', {
        method: 'PATCH',
        body: { settings: payload },
      })
      initialSnapshot.value = JSON.stringify(settings)
      try {
        await refreshSiteStatus({ force: true })
      } catch (statusError) {
        console.warn('サイト表示設定の再取得に失敗しました。', statusError)
      }
    }

    if (changedRoles.length > 0) {
      rolePrioritySaving.value = true
      for (const item of changedRoles) {
        await api.apiFetch(
          item.kind === 'activity' ? `/api/roles/${item.id}` : `/api/account-roles/${item.id}`,
          { method: 'PATCH', body: { priority: item.priority } },
        )
      }
      initialRoleSnapshot.value = JSON.stringify({ activity: activityRoles.value, account: accountRoles.value })
    }

    snackbar.success('サイト設定を保存しました。')
  } catch (error) {
    console.error(error)
    snackbar.error('設定の保存に失敗しました。未保存の変更は画面に保持されています。')
  } finally {
    rolePrioritySaving.value = false
    saving.value = false
  }
}

function openAssignDialog() {
  selectedUserId.value = ''
  assignDialogOpen.value = true
}

async function addImportantAdmin() {
  if (!selectedUserId.value) return

  const selectedUser = availableUsers.value.find((user) => user.id === selectedUserId.value)
  if (!selectedUser) return

  const confirmed = await confirm({
    title: '重要設定管理者に任命',
    message: `「${displayUser(selectedUser)}」を重要設定管理者に任命しますか？`,
    confirmText: '任命',
  })
  if (!confirmed) return

  assigning.value = true

  try {
    await api.apiFetch('/api/admin/settings/roles', {
      method: 'POST',
      body: { user_id: selectedUserId.value },
    })
    assignDialogOpen.value = false
    selectedUserId.value = ''
    await loadImportantAdmins()
    snackbar.success('重要設定管理者を追加しました。')
  } catch (error) {
    console.error(error)
    snackbar.error('重要設定管理者を追加できませんでした。')
  } finally {
    assigning.value = false
  }
}

async function removeImportantAdmin(user: UserOption) {
  if (importantAdmins.value.length <= 1) {
    snackbar.warning('重要設定管理者を0人にすることはできません。')
    return
  }

  const confirmed = await confirm({
    title: '重要設定管理者を解除',
    message: `「${displayUser(user)}」の重要設定管理者権限を解除しますか？`,
    confirmText: '解除',
    confirmColor: 'error',
  })
  if (!confirmed) return

  assigning.value = true

  try {
    await api.apiFetch(
      `/api/admin/settings/roles/${user.id}`,
      { method: 'DELETE' },
    )
    await loadImportantAdmins()
    snackbar.success('重要設定管理者を解除しました。')
  } catch (error) {
    console.error(error)
    snackbar.error('重要設定管理者を解除できませんでした。')
  } finally {
    assigning.value = false
  }
}


function resetSettings() {
  if (initialSnapshot.value) {
    Object.assign(settings, JSON.parse(initialSnapshot.value) as SiteSettings)
  }
  if (initialRoleSnapshot.value) {
    const snapshot = JSON.parse(initialRoleSnapshot.value) as {
      activity: RolePriorityItem[]
      account: RolePriorityItem[]
    }
    activityRoles.value = snapshot.activity.map(item => ({ ...item }))
    accountRoles.value = snapshot.account.map(item => ({ ...item }))
  }
}

async function forceLogoutAllSessions() {
  const confirmed = window.confirm('全ユーザーのログインセッションを無効化します。続行しますか？')
  if (!confirmed) return
  try {
    const result = await api.apiFetch<{ invalidated_sessions: number }>(
      '/api/admin/settings/force-logout',
      { method: 'POST' },
    )
    snackbar.success(`${result.invalidated_sessions}件のセッションを無効化しました。`)
  } catch (error) {
    console.error(error)
    snackbar.error('セッションの無効化に失敗しました。')
  }
}

async function loadImportantAdmins() {
  const response = await api.apiFetch<{ users: UserOption[] }>(
    '/api/admin/settings/roles',
  )
  importantAdmins.value = response.users
}

onBeforeRouteLeave(() => {
  if (hasUnsavedChanges.value && !window.confirm('未保存の変更があります。ページを移動しますか？')) {
    return false
  }
})

const handleBeforeUnload = (event: BeforeUnloadEvent) => {
  if (!hasUnsavedChanges.value) return
  event.preventDefault()
  event.returnValue = ''
}

onMounted(() => {
  loadSettings()
  loadRolePriorities()
  window.addEventListener('beforeunload', handleBeforeUnload)
})

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', handleBeforeUnload)
})
</script>

<style scoped>
.role-priority-select {
  width: 104px;
  min-width: 104px;
}
</style>

<template>
  <v-container class="admin-settings-page py-8" max-width="1000">
    <div class="d-flex align-center mb-6">
      <LayoutBackButton />
    </div>

    <div class="page-header">
      <div class="page-eyebrow">SYSTEM CONFIGURATION</div>
      <h1 class="page-title">サイト設定</h1>
      <p class="page-description">
        38Rサイト全体の基本情報と運用設定を管理します。
      </p>
    </div>

    <div v-if="loading" class="d-flex justify-center py-16">
      <v-progress-circular indeterminate color="primary" />
    </div>

    <template v-else>
      <v-card rounded="xl" variant="outlined" class="mt-6">
        <v-card-item>
          <template #prepend>
            <v-icon icon="mdi-web" size="30" color="primary" />
          </template>
          <v-card-title>基本設定</v-card-title>
          <v-card-subtitle>サイトの表示名や対象年度を設定します。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-text-field
            v-model="settings.site_name"
            label="サイト名"
            maxlength="80"
            counter
          />
          <v-textarea
            v-model="settings.site_description"
            label="サイト説明"
            maxlength="300"
            rows="2"
            auto-grow
            counter
          />
          <v-row>
            <v-col cols="12" sm="8">
              <v-text-field
                v-model="settings.event_name"
                label="行事名"
                maxlength="80"
              />
            </v-col>
            <v-col cols="12" sm="4">
              <v-text-field
                v-model.number="settings.event_year"
                label="対象年度"
                type="number"
                min="2020"
                max="2100"
              />
            </v-col>
          </v-row>
          <v-text-field v-model="settings.timezone" label="タイムゾーン" hint="例: Asia/Tokyo" persistent-hint />
          <v-text-field v-model="settings.logo_url" label="ロゴ画像URL" placeholder="https://..." />
          <v-text-field v-model="settings.favicon_url" label="favicon URL" placeholder="https://..." />
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend><v-icon icon="mdi-share-variant-outline" size="30" color="primary" /></template>
          <v-card-title>SNS・外部リンク</v-card-title>
          <v-card-subtitle>ドロワー下部に表示するSNSなどのURLを設定します。空欄のリンクは表示されません。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-text-field v-model="settings.social_links.instagram" label="Instagram URL" placeholder="https://www.instagram.com/..." prepend-inner-icon="mdi-instagram" />
          <v-text-field v-model="settings.social_links.x" label="X URL" placeholder="https://x.com/..." prepend-inner-icon="mdi-alpha-x" />
          <v-text-field v-model="settings.social_links.tiktok" label="TikTok URL" placeholder="https://www.tiktok.com/@..." prepend-inner-icon="mdi-music-note" />
          <v-text-field v-model="settings.social_links.youtube" label="YouTube URL" placeholder="https://www.youtube.com/@..." prepend-inner-icon="mdi-youtube" />
          <v-text-field v-model="settings.social_links.github" label="GitHub URL" placeholder="https://github.com/..." prepend-inner-icon="mdi-github" />
          <v-text-field v-model="settings.social_links.discord" label="Discord URL" placeholder="https://discord.gg/...">
            <template #prepend-inner>
              <svg
                class="settings-discord-icon"
                viewBox="0 0 24 24"
                role="img"
                aria-label="Discord"
              >
                <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3936-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
              </svg>
            </template>
          </v-text-field>
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend><v-icon icon="mdi-sort-numeric-ascending" size="30" color="primary" /></template>
          <v-card-title>ロールの優先順位</v-card-title>
          <v-card-subtitle>活動ロールとアカウントロールをまとめて設定します。同じ順位に複数のロールを設定できます。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-4">
            <div class="text-body-2 text-medium-emphasis">
              順位が小さいほど優先されます。同じ順位のロール間で権限が競合した場合は allow が優先されます。順位欄から直接指定するか、矢印で順位を入れ替えられます。
            </div>
            <v-btn size="small" variant="text" prepend-icon="mdi-refresh" :loading="rolePriorityLoading" :disabled="rolePrioritySaving" @click="loadRolePriorities">
              再読み込み
            </v-btn>
          </div>
          <div v-if="rolePriorityLoading && rolePriorityItems.length === 0" class="d-flex justify-center py-8">
            <v-progress-circular indeterminate color="primary" />
          </div>
          <div v-else-if="rolePriorityItems.length === 0" class="text-center text-medium-emphasis py-8">
            ロールがありません。
          </div>
          <v-list v-else lines="two" rounded="lg" border>
            <v-list-item
              v-for="(item, index) in rolePriorityItems"
              :key="`${item.kind}-${item.id}`"
              :title="item.name"
              :subtitle="item.description || (item.kind === 'activity' ? '活動ロール' : 'アカウントロール')"
            >
              <template #prepend>
                <v-avatar color="primary" variant="tonal" size="38">
                  <span class="font-weight-bold">{{ Math.round(item.priority / 10) }}</span>
                </v-avatar>
              </template>
              <template #append>
                <div class="d-flex align-center ga-1">
                  <v-chip size="small" variant="tonal" class="mr-1">{{ item.kind === 'activity' ? '活動' : 'アカウント' }}</v-chip>
                  <v-select
                    :model-value="Math.round(item.priority / 10)"
                    :items="rolePriorityOptions"
                    label="順位"
                    density="compact"
                    variant="outlined"
                    hide-details
                    class="role-priority-select"
                    :disabled="rolePrioritySaving || rolePriorityLoading"
                    @update:model-value="setRolePriority(item, $event)"
                  />
                  <v-btn icon="mdi-chevron-up" size="small" variant="text" :disabled="index === 0 || rolePrioritySaving || rolePriorityItems[index - 1]?.priority === item.priority" :aria-label="`${item.name}を上へ`" @click="moveRolePriority(index, -1)" />
                  <v-btn icon="mdi-chevron-down" size="small" variant="text" :disabled="index === rolePriorityItems.length - 1 || rolePrioritySaving || rolePriorityItems[index + 1]?.priority === item.priority" :aria-label="`${item.name}を下へ`" @click="moveRolePriority(index, 1)" />
                </div>
              </template>
            </v-list-item>
          </v-list>
          <div v-if="rolePrioritySaving" class="d-flex align-center justify-center ga-2 mt-3 text-body-2 text-medium-emphasis">
            <v-progress-circular indeterminate size="16" width="2" />
            優先順位を保存しています…
          </div>
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend><v-icon icon="mdi-puzzle-outline" size="30" color="primary" /></template>
          <v-card-title>機能管理</v-card-title>
          <v-card-subtitle>機能自体と操作単位の制御を設定します。既存のユーザー権限を付与するものではありません。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-row>
            <v-col v-for="feature in featureOptions" :key="feature.key" cols="12" md="6">
              <v-card variant="tonal" rounded="lg" class="pa-3 h-100">
                <div class="d-flex align-center justify-space-between mb-2">
                  <span class="font-weight-bold">{{ feature.title }}</span>
                  <v-switch v-model="featureConfig(feature.key).enabled" color="primary" label="有効" hide-details inset />
                </div>
                <v-divider class="mb-2" />
                <div class="d-flex flex-wrap ga-3">
                  <v-checkbox v-for="action in ['view', 'create', 'edit', 'delete']" :key="action"
                    v-model="featureConfig(feature.key)[action]" :label="{ view: '閲覧', create: '作成', edit: '編集', delete: '削除' }[action]"
                    density="compact" hide-details :disabled="!featureConfig(feature.key).enabled" />
                </div>
              </v-card>
            </v-col>
          </v-row>
          <v-alert type="info" variant="tonal" density="compact" class="mt-3">
            機能設定は既存のアカウント権限・活動ロールによる認可に追加されます。機能が有効でも、個別のAPI権限がなければ操作できません。
          </v-alert>
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend><v-icon icon="mdi-bell-cog-outline" size="30" color="primary" /></template>
          <v-card-title>通知設定</v-card-title>
          <v-card-subtitle>サイト全体のプッシュ通知と通知カテゴリを管理します。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-switch v-model="settings.notification_settings.enabled" color="primary" label="プッシュ通知全体を有効にする" hide-details />
          <v-row class="mt-2">
            <v-col v-for="item in notificationOptions" :key="item.key" cols="12" sm="6" md="4">
              <v-switch v-model="settings.notification_settings.categories[item.key]" :label="item.title"
                color="primary" hide-details :disabled="!settings.notification_settings.enabled" />
            </v-col>
          </v-row>
          <v-alert type="info" variant="tonal" density="compact" class="mt-3">
            返却期限通知の送信対象は全員です。この設定から個人単位の対象へ変更することはできません。
          </v-alert>

          <v-divider class="my-5" />
          <div class="text-subtitle-1 font-weight-bold mb-1">締め切り通知タイミング</div>
          <div class="text-body-2 text-medium-emphasis mb-3">
            タスク・提出物ごとに複数のタイミングを選択できます。選択をすべて外すと、締め切り前通知は送信されません。
          </div>
          <v-row>
            <v-col cols="12" md="6">
              <div class="font-weight-medium mb-2">タスク</div>
              <v-checkbox
                v-for="item in deadlineReminderOptions"
                :key="'task-' + item.minutes"
                v-model="settings.notification_settings.deadline_reminders.tasks"
                :value="item.minutes"
                :label="item.title"
                density="compact"
                hide-details
              />
            </v-col>
            <v-col cols="12" md="6">
              <div class="font-weight-medium mb-2">提出物</div>
              <v-checkbox
                v-for="item in deadlineReminderOptions"
                :key="'submission-' + item.minutes"
                v-model="settings.notification_settings.deadline_reminders.submissions"
                :value="item.minutes"
                :label="item.title"
                density="compact"
                hide-details
              />
            </v-col>
          </v-row>

          <v-divider class="my-5" />
          <div class="text-subtitle-1 font-weight-bold mb-1">毎日の予定通知</div>
          <div class="text-body-2 text-medium-emphasis mb-3">
            カレンダー閲覧権限を持つユーザーに、その日の予定をまとめて通知します。予定がない日は通知しません。
          </div>
          <v-switch
            v-model="settings.notification_settings.daily_schedule.enabled"
            color="primary"
            label="毎日の予定通知を有効にする"
            hide-details
          />
          <v-text-field
            v-model="settings.notification_settings.daily_schedule.time"
            type="time"
            label="通知時刻（日本時間）"
            hint="初期設定は毎日 08:00 です。"
            persistent-hint
            :disabled="!settings.notification_settings.daily_schedule.enabled"
            class="mt-3"
            max-width="240"
          />
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend><v-icon icon="mdi-shield-check-outline" size="30" color="primary" /></template>
          <v-card-title>AI操作の承認ルール</v-card-title>
          <v-card-subtitle>機能カテゴリ単位で重要度を設定します。重要な操作は提案者以外の運営メンバー1名、通常の操作は提案者本人の承認で実行できます。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-row>
            <v-col v-for="item in aiApprovalOptions" :key="item.key" cols="12" sm="6">
              <v-select
                v-model="settings.ai_approval_settings[item.key]"
                :items="[
                  { title: '通常（提案者本人の承認）', value: false },
                  { title: '重要（別の運営メンバー1名の承認）', value: true },
                ]"
                :label="item.title"
                variant="outlined"
                density="comfortable"
                hide-details
              />
            </v-col>
          </v-row>
          <v-alert type="info" variant="tonal" density="compact" class="mt-3">
            閲覧などの読み取り専用操作には承認は不要です。初期設定はタスク・カレンダー・台本・議事録・AI分析を通常、それ以外を重要とします。
          </v-alert>
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend><v-icon icon="mdi-tune" size="30" color="primary" /></template>
          <v-card-title>運用設定</v-card-title>
          <v-card-subtitle>カレンダー・タスクの初期状態とアップロード制限を管理します。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-select v-model="settings.operation_settings.calendar_default_view" label="カレンダー初期表示"
            :items="[{ title: '月表示', value: 'month' }, { title: '予定一覧', value: 'list' }]" />
          <v-select v-model="settings.operation_settings.task_default_status" label="新規タスクの初期状態"
            :items="[{ title: '未着手', value: 'todo' }, { title: '進行中', value: 'in_progress' }, { title: '確認待ち', value: 'review' }, { title: '完了', value: 'done' }]" />
          <v-text-field v-model.number="settings.operation_settings.upload_max_file_size_mb" type="number" min="1" max="100" label="アップロード上限（MB）" />
          <v-alert type="info" variant="tonal" density="compact">
            アップロード上限は1〜100MBです。Cloudflare側のリクエスト上限を超えるファイルは別途制限されます。
          </v-alert>
        </v-card-text>
      </v-card>

      <v-card v-if="isImportantSettingsAdmin" rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend><v-icon icon="mdi-shield-key-outline" size="30" color="primary" /></template>
          <v-card-title>セキュリティ設定</v-card-title>
          <v-card-subtitle>認証とセッションに関する重要設定です。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-select v-model.number="settings.security_settings.session_duration_hours" label="セッション有効期間"
            :items="[{ title: '1時間', value: 1 }, { title: '12時間', value: 12 }, { title: '1日', value: 24 }, { title: '3日', value: 72 }, { title: '7日', value: 168 }, { title: '14日', value: 336 }, { title: '30日', value: 720 }]" />
          <v-text-field v-model.number="settings.security_settings.login_attempt_limit" type="number" min="3" max="20" label="ログイン試行上限（回）" />
          <v-text-field v-model.number="settings.security_settings.login_lock_minutes" type="number" min="1" max="1440" label="一時ロック時間（分）" />
          <v-switch v-model="settings.security_settings.force_password_change" color="warning" label="全ユーザーに次回ログイン時のパスワード変更を要求" hide-details />
          <v-divider class="my-4" />
          <div class="d-flex flex-column flex-sm-row align-sm-center justify-space-between ga-3">
            <div>
              <div class="font-weight-bold">全ユーザーのセッション無効化</div>
              <div class="text-body-2 text-medium-emphasis">全員が次回アクセス時に再ログインする必要があります。</div>
            </div>
            <v-btn color="error" variant="tonal" prepend-icon="mdi-logout" @click="forceLogoutAllSessions">全セッションを無効化</v-btn>
          </div>
          <v-alert type="warning" variant="tonal" density="compact" class="mt-4">
            セッション期間は次回ログイン時から適用されます。パスワード変更強制は既存ユーザーの変更状態を確認して適用します。
          </v-alert>
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend>
            <v-icon icon="mdi-shield-lock-outline" size="30" color="primary" />
          </template>
          <v-card-title>公開・アクセス設定</v-card-title>
          <v-card-subtitle>公開状態やログイン制御を管理します。</v-card-subtitle>
          <template #append>
            <v-chip
              :color="isImportantSettingsAdmin ? 'success' : 'default'"
              variant="tonal"
              size="small"
            >
              {{ isImportantSettingsAdmin ? '重要設定管理者' : '閲覧・変更制限' }}
            </v-chip>
          </template>
        </v-card-item>
        <v-divider />
        <v-card-text v-if="isImportantSettingsAdmin" class="pa-5">
          <v-select
            v-model="settings.site_visibility"
            label="サイト公開状態"
            :items="[
              { title: '公開', value: 'public' },
              { title: '非公開', value: 'private' },
            ]"
          />
          <v-switch
            v-model="settings.maintenance_mode"
            color="warning"
            label="メンテナンスモード"
            hide-details
          />
          <v-textarea
            v-model="settings.maintenance_message"
            label="メンテナンス時の表示文"
            rows="2"
            auto-grow
            class="mt-4"
          />
          <v-switch
            v-model="settings.login_enabled"
            color="primary"
            label="ログイン機能を有効にする"
            hide-details
          />
          <v-alert type="info" variant="tonal" density="compact" class="mt-3">
            無効にすると一般ユーザーの新規ログインを停止します。管理者は設定を復旧できるよう、引き続きログインできます。
          </v-alert>
          <v-switch
            v-model="settings.require_login"
            color="primary"
            label="サイト利用時にログインを必須にする"
            hide-details
            class="mt-2"
          />
          <v-alert type="info" variant="tonal" class="mt-4">
            公開状態は未ログイン利用者のAPIアクセスを制限し、メンテナンス中は管理者以外のAPIアクセスを停止します。ログイン必須設定はサイト全体の画面遷移に反映されます。
          </v-alert>
        </v-card-text>
        <v-card-text v-else class="text-medium-emphasis">
          重要設定管理者のみ変更できます。一般管理者は基本設定を変更できます。
        </v-card-text>
      </v-card>

      <v-card
        v-if="isImportantSettingsAdmin"
        rounded="xl"
        variant="outlined"
        class="mt-5"
      >
        <v-card-item>
          <template #prepend>
            <v-icon icon="mdi-account-key-outline" size="30" color="primary" />
          </template>
          <v-card-title>重要設定管理者</v-card-title>
          <v-card-subtitle>
            重要なサイト設定を変更できるユーザーを管理します。
          </v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-alert type="warning" variant="tonal" class="mb-4">
            重要設定管理者は、他の重要設定管理者を任命・解除できます。最低1人は必ず残す必要があります。
          </v-alert>
          <v-btn
            block
            color="primary"
            prepend-icon="mdi-account-plus"
            class="mb-4"
            :disabled="availableUsers.length === 0 || assigning"
            @click="openAssignDialog"
          >
            重要設定管理者を追加
          </v-btn>
          <v-alert
            v-if="availableUsers.length === 0"
            type="info"
            variant="tonal"
            density="compact"
            class="mb-4"
          >
            任命できるユーザーがいません。
          </v-alert>
          <v-dialog
            v-model="assignDialogOpen"
            max-width="440"
            persistent
          >
            <v-card rounded="xl">
              <v-card-title class="pa-6 pb-2">
                重要設定管理者を追加
              </v-card-title>
              <v-card-text class="px-6">
                <v-select
                  v-model="selectedUserId"
                  :items="availableUsers.map((user) => ({ title: displayUser(user), value: user.id }))"
                  label="任命するユーザー"
                  variant="outlined"
                  rounded="lg"
                  density="comfortable"
                  hide-details
                  :disabled="assigning"
                />
              </v-card-text>
              <v-card-actions class="px-6 pb-6">
                <v-spacer />
                <v-btn
                  variant="text"
                  :disabled="assigning"
                  @click="assignDialogOpen = false"
                >
                  キャンセル
                </v-btn>
                <v-btn
                  color="primary"
                  :loading="assigning"
                  :disabled="!selectedUserId"
                  @click="addImportantAdmin"
                >
                  次へ
                </v-btn>
              </v-card-actions>
            </v-card>
          </v-dialog>
          <v-list lines="two">
            <v-list-item
              v-for="user in importantAdmins"
              :key="user.id"
            >
              <v-list-item-title>{{ user.nickname || user.name }}</v-list-item-title>
              <v-list-item-subtitle>{{ user.student_number }}</v-list-item-subtitle>
              <template #append>
                <v-btn
                  icon="mdi-account-remove-outline"
                  color="error"
                  variant="text"
                  :disabled="assigning || importantAdmins.length <= 1"
                  :aria-label="`${displayUser(user)} の権限を解除`"
                  @click="removeImportantAdmin(user)"
                />
              </template>
            </v-list-item>
          </v-list>
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend>
            <v-icon icon="mdi-receipt-text-outline" size="30" color="primary" />
          </template>
          <v-card-title>レシート保存設定</v-card-title>
          <v-card-subtitle>会計に添付するレシート画像の保存先とファイルカテゴリを指定します。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-select
            v-model="settings.operation_settings.receipt_storage.folder_id"
            :items="receiptStorageFolders.map(folder => ({ title: folder.path || folder.name, value: folder.id }))"
            label="保存先フォルダ"
            variant="outlined"
            clearable
            hint="未選択の場合はルート直下に保存します。"
            persistent-hint
          />
          <v-select
            v-model="settings.operation_settings.receipt_storage.category"
            :items="receiptStorageCategories.map(category => ({ title: category.name, value: category.slug }))"
            label="ファイルカテゴリ"
            variant="outlined"
            class="mt-3"
            :disabled="receiptStorageCategories.length === 0"
          />
          <v-alert v-if="receiptStorageCategories.length === 0" type="warning" variant="tonal" density="compact" class="mt-2">
            ファイルカテゴリを取得できません。ファイル管理のカテゴリ設定と閲覧権限を確認してください。
          </v-alert>
          <div class="text-caption text-medium-emphasis mt-2">
            設定保存後に新しく登録するレシート画像から適用されます。既存ファイルの保存先・カテゴリは変更しません。
          </div>
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend>
            <v-icon icon="mdi-tag-multiple-outline" size="30" color="primary" />
          </template>
          <v-card-title>リリース管理</v-card-title>
          <v-card-subtitle>ユーザー向けのアプリバージョンと今回の更新内容を管理します。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <v-text-field
            v-model="settings.app_version"
            label="アプリケーションバージョン"
            placeholder="v1.2.0"
            hint="セマンティックバージョニング（例: v1.2.0）"
            persistent-hint
          />
          <v-textarea
            v-model="settings.release_notes"
            label="今回のリリース内容"
            placeholder="追加した機能や修正内容"
            rows="3"
            auto-grow
            maxlength="500"
            counter
          />
          <v-alert type="info" variant="tonal" density="compact">
            バージョンと更新内容は設定保存時に記録されます。変更履歴から過去のリリース情報も確認できます。
          </v-alert>
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend><v-icon icon="mdi-server-network" size="30" color="primary" /></template>
          <v-card-title>システム情報</v-card-title>
          <v-card-subtitle>API・データベースの稼働状況とバージョンを表示します。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <v-card-text class="pa-5">
          <div v-if="systemInfo" class="d-flex flex-wrap ga-4">
            <v-chip :color="systemInfo.api_status === 'ok' ? 'success' : 'error'" variant="tonal">
              API: {{ systemInfo.api_status === 'ok' ? '正常' : '異常' }}
            </v-chip>
            <v-chip :color="systemInfo.database_status === 'ok' ? 'success' : 'error'" variant="tonal">
              DB: {{ systemInfo.database_status === 'ok' ? '正常' : '異常' }}
            </v-chip>
            <div class="d-flex flex-column">
              <span class="text-body-2 font-weight-medium">アプリ: {{ systemInfo.app_version }}</span>
              <span class="text-caption text-medium-emphasis">デプロイID: {{ systemInfo.deployment_id }}</span>
              <span v-if="systemInfo.deployment_tag" class="text-caption text-medium-emphasis">デプロイタグ: {{ systemInfo.deployment_tag }}</span>
            </div>
            <span v-if="systemInfo.release_notes" class="text-body-2 align-self-center">{{ systemInfo.release_notes }}</span>
          </div>
          <div v-else class="text-body-2 text-medium-emphasis">システム情報を取得できませんでした。</div>
          <div v-if="systemInfo" class="text-caption text-medium-emphasis mt-3">
            確認日時: {{ new Date(systemInfo.checked_at).toLocaleString('ja-JP') }}
          </div>
        </v-card-text>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend>
            <v-icon icon="mdi-history" size="30" color="primary" />
          </template>
          <v-card-title>設定変更履歴</v-card-title>
          <v-card-subtitle>直近100件の設定変更を表示します。</v-card-subtitle>
        </v-card-item>
        <v-divider />
        <div class="setting-logs-scroll">
          <v-table density="comfortable" class="setting-logs-table">
            <thead>
              <tr>
                <th>変更日時</th>
                <th>設定項目</th>
                <th>変更者</th>
                <th>変更後の値</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="log in settingLogs" :key="log.id">
                <td class="text-no-wrap">{{ new Date(log.changed_at + 'Z').toLocaleString('ja-JP') }}</td>
                <td><code>{{ formatSettingLogKey(log.setting_key) }}</code></td>
                <td>{{ log.changed_by_nickname || log.changed_by_name || '不明' }}</td>
                <td>
                  <div class="setting-log-value">{{ log.new_value }}</div>
                </td>
              </tr>
              <tr v-if="settingLogs.length === 0">
                <td colspan="4" class="text-center text-medium-emphasis py-6">
                  変更履歴はありません。
                </td>
              </tr>
            </tbody>
          </v-table>
        </div>
      </v-card>

      <v-card rounded="xl" variant="outlined" class="mt-5">
        <v-card-item>
          <template #prepend>
            <v-icon icon="mdi-tune-variant" size="30" color="primary" />
          </template>
          <v-card-title>機能別権限</v-card-title>
          <v-card-subtitle>
            閲覧・作成・編集・削除の権限は既存の権限管理で設定します。
          </v-card-subtitle>
          <template #append>
            <v-btn
              to="/admin/permissions"
              variant="tonal"
              color="primary"
              append-icon="mdi-open-in-new"
            >
              権限管理を開く
            </v-btn>
          </template>
        </v-card-item>
      </v-card>

      <div class="d-flex justify-end mt-6 ga-2">
        <v-btn variant="text" :disabled="saving || !hasUnsavedChanges" @click="resetSettings">変更を破棄</v-btn>
        <v-btn
          color="primary"
          size="large"
          rounded="xl"
          prepend-icon="mdi-content-save"
          :loading="saving"
          :disabled="!hasUnsavedChanges"
          @click="saveSettings"
        >
          設定を保存
        </v-btn>
      </div>
    </template>
  </v-container>
</template>

<style scoped>
.settings-discord-icon {
  width: 20px;
  height: 20px;
  fill: currentColor;
}

.admin-settings-page {
  min-height: 100%;
}
.page-eyebrow {
  color: rgb(var(--v-theme-primary));
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.16em;
}
.page-title {
  margin-top: 4px;
  font-size: clamp(2rem, 5vw, 3rem);
  line-height: 1.1;
  font-weight: 800;
}
 .page-description {
  margin-top: 12px;
  color: rgba(var(--v-theme-on-surface), 0.68);
}
.setting-logs-scroll {
  max-width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}

.setting-logs-table :deep(.v-table__wrapper > table) {
  min-width: 760px;
  width: 100%;
  table-layout: fixed;
}

.setting-logs-table :deep(th:nth-child(1)),
.setting-logs-table :deep(td:nth-child(1)) {
  width: 190px;
}

.setting-logs-table :deep(th:nth-child(2)),
.setting-logs-table :deep(td:nth-child(2)) {
  width: 160px;
}

.setting-logs-table :deep(th:nth-child(3)),
.setting-logs-table :deep(td:nth-child(3)) {
  width: 140px;
}

.setting-logs-table :deep(th:nth-child(4)),
.setting-logs-table :deep(td:nth-child(4)) {
  width: 270px;
}

.setting-log-value {
  max-height: 120px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
