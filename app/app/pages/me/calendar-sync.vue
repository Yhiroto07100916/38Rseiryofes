<script setup lang="ts">
type CalendarSyncSettings = {
  enabled: boolean
  include_events: boolean
  include_tasks: boolean
  include_submissions: boolean
  include_completed_tasks: boolean
  task_sync_scope: "all" | "assigned"
  submission_sync_scope: "all" | "assigned"
  has_token: boolean
}

const api = useApi()
const loading = ref(true)
const saving = ref(false)
const issuing = ref(false)
const revoking = ref(false)
const errorMessage = ref("")
const successMessage = ref("")
const feedUrl = ref("")
const settings = ref<CalendarSyncSettings>({
  enabled: false,
  include_events: true,
  include_tasks: true,
  include_submissions: false,
  include_completed_tasks: false,
  task_sync_scope: "assigned",
  submission_sync_scope: "assigned",
  has_token: false,
})

async function loadSettings() {
  loading.value = true
  errorMessage.value = ""
  try {
    const response = await api.apiFetch<{ settings: CalendarSyncSettings }>(
      "/api/calendar-sync/settings",
    )
    settings.value = response.settings
  } catch (error: any) {
    errorMessage.value = error?.data?.error || "同期設定を読み込めませんでした。"
  } finally {
    loading.value = false
  }
}

async function saveSettings() {
  saving.value = true
  errorMessage.value = ""
  successMessage.value = ""
  try {
    const response = await api.apiFetch<{ settings: Omit<CalendarSyncSettings, "has_token"> }>(
      "/api/calendar-sync/settings",
      { method: "PUT", body: settings.value },
    )
    settings.value = { ...settings.value, ...response.settings }
    successMessage.value = "同期設定を保存しました。"
  } catch (error: any) {
    errorMessage.value = error?.data?.error || "同期設定を保存できませんでした。"
  } finally {
    saving.value = false
  }
}

async function issueFeedUrl() {
  issuing.value = true
  errorMessage.value = ""
  successMessage.value = ""
  try {
    await api.apiFetch("/api/calendar-sync/settings", {
      method: "PUT",
      body: settings.value,
    })
    const response = await api.apiFetch<{ feed_url: string; webcal_url: string }>(
      "/api/calendar-sync/token",
      { method: "POST" },
    )
    feedUrl.value = response.feed_url
    settings.value.has_token = true
    successMessage.value = "購読URLを発行しました。iPhoneのカレンダーに追加してください。"
  } catch (error: any) {
    errorMessage.value = error?.data?.error || "購読URLを発行できませんでした。"
  } finally {
    issuing.value = false
  }
}

async function revokeFeedUrl() {
  revoking.value = true
  errorMessage.value = ""
  successMessage.value = ""
  try {
    await api.apiFetch("/api/calendar-sync/token", { method: "DELETE" })
    settings.value.has_token = false
    settings.value.enabled = false
    feedUrl.value = ""
    successMessage.value = "購読URLを無効化しました。"
  } catch (error: any) {
    errorMessage.value = error?.data?.error || "購読URLを無効化できませんでした。"
  } finally {
    revoking.value = false
  }
}

async function copyFeedUrl() {
  if (!feedUrl.value) return
  try {
    await navigator.clipboard.writeText(feedUrl.value)
    successMessage.value = "購読URLをコピーしました。"
  } catch {
    errorMessage.value = "コピーできませんでした。URLを長押ししてコピーしてください。"
  }
}

onMounted(loadSettings)
</script>

<template>
  <v-container class="py-6 px-4" style="max-width: 760px">
    <div class="d-flex align-center mb-5 ga-3">
      <v-btn icon="mdi-arrow-left" variant="text" to="/me" aria-label="マイページへ戻る" />
      <div>
        <h1 class="text-h5 font-weight-bold">カレンダー連携</h1>
        <div class="text-body-2 text-medium-emphasis">iPhone標準カレンダーと38Rの情報を同期します。</div>
      </div>
    </div>

    <v-alert v-if="errorMessage" type="error" variant="tonal" class="mb-4">
      {{ errorMessage }}
    </v-alert>
    <v-alert v-if="successMessage" type="success" variant="tonal" class="mb-4">
      {{ successMessage }}
    </v-alert>

    <v-card rounded="xl" elevation="1" class="mb-4">
      <v-card-title class="px-5 pt-5">
        <v-icon icon="mdi-calendar-sync" class="mr-2" />
        同期する情報
      </v-card-title>
      <v-card-text class="px-5 pb-5">
        <v-progress-linear v-if="loading" indeterminate class="mb-4" />
        <template v-else>
          <v-switch
            v-model="settings.enabled"
            color="primary"
            label="カレンダー連携を有効にする"
            hide-details
            inset
            class="mb-3"
          />
          <v-divider class="mb-3" />
          <v-switch
            v-model="settings.include_events"
            color="primary"
            label="星陵祭の予定"
            :disabled="!settings.enabled"
            hide-details
          />
          <v-switch
            v-model="settings.include_tasks"
            color="primary"
            label="タスクの期限"
            :disabled="!settings.enabled"
            hide-details
          />
          <v-select
            v-model="settings.task_sync_scope"
            :items="[
              { title: 'すべてのタスク', value: 'all' },
              { title: '自分が担当するタスクだけ', value: 'assigned' },
            ]"
            label="タスクの同期範囲"
            variant="outlined"
            density="comfortable"
            :disabled="!settings.enabled || !settings.include_tasks"
            hide-details
            class="mt-2 mb-4"
          />
          <v-switch
            v-model="settings.include_submissions"
            color="primary"
            label="提出物の期限"
            :disabled="!settings.enabled"
            hide-details
          />
          <v-select
            v-model="settings.submission_sync_scope"
            :items="[
              { title: 'すべての提出物', value: 'all' },
              { title: '自分の役割に割り当てられた提出物だけ', value: 'assigned' },
            ]"
            label="提出物の同期範囲"
            variant="outlined"
            density="comfortable"
            :disabled="!settings.enabled || !settings.include_submissions"
            hide-details
            class="mt-2 mb-4"
          />
          <v-switch
            v-model="settings.include_completed_tasks"
            color="primary"
            label="完了済みタスクも表示する"
            :disabled="!settings.enabled || !settings.include_tasks"
            hide-details
            class="mb-4"
          />
          <v-btn
            color="primary"
            block
            rounded="lg"
            :loading="saving"
            :disabled="loading"
            @click="saveSettings"
          >
            設定を保存
          </v-btn>
        </template>
      </v-card-text>
    </v-card>

    <v-card rounded="xl" elevation="1" class="mb-4">
      <v-card-title class="px-5 pt-5">
        <v-icon icon="mdi-link-variant" class="mr-2" />
        iPhoneへの登録
      </v-card-title>
      <v-card-text class="px-5 pb-5">
        <p class="text-body-2 text-medium-emphasis mb-4">
          購読URLを一度iPhoneのカレンダーに登録すると、38R側の変更がiPhone側の定期取得時に反映されます。
          反映タイミングはiPhone側が管理するため、リアルタイムではありません。
        </p>
        <v-alert v-if="settings.has_token && !feedUrl" type="info" variant="tonal" class="mb-4">
          購読URLは発行済みです。URLを紛失した場合は再発行できますが、以前のURLは使えなくなります。
        </v-alert>
        <v-text-field
          v-if="feedUrl"
          :model-value="feedUrl"
          label="購読URL"
          readonly
          variant="outlined"
          hide-details
          class="mb-3"
        />
        <div v-if="feedUrl" class="d-flex flex-wrap ga-2 mb-4">
          <v-btn color="primary" prepend-icon="mdi-content-copy" variant="tonal" @click="copyFeedUrl">
            URLをコピー
          </v-btn>
          <v-btn :href="feedUrl.replace(/^https:/, 'webcal:')" color="primary" prepend-icon="mdi-calendar-plus" variant="flat">
            カレンダーに追加
          </v-btn>
        </div>
        <v-btn
          block
          rounded="lg"
          variant="outlined"
          :loading="issuing"
          :disabled="!settings.enabled"
          @click="issueFeedUrl"
        >
          {{ settings.has_token ? "購読URLを再発行" : "購読URLを発行" }}
        </v-btn>
        <v-btn
          v-if="settings.has_token"
          block
          rounded="lg"
          color="error"
          variant="text"
          class="mt-2"
          :loading="revoking"
          @click="revokeFeedUrl"
        >
          連携を解除してURLを無効化
        </v-btn>
      </v-card-text>
    </v-card>

    <v-card rounded="xl" variant="tonal">
      <v-card-text class="pa-5">
        <div class="font-weight-bold mb-2">手動で更新したい場合</div>
        <p class="text-body-2 mb-0">
          iPhoneのカレンダーアプリで「カレンダー」一覧を開き、購読カレンダーを更新してください。
          更新操作の表示や取得タイミングはiOSのバージョンによって異なります。
          38R側の情報はフィードへのアクセス時点で最新になります。
        </p>
        <v-divider class="my-3" />
        <div class="text-caption text-medium-emphasis">
          この連携は一方向です。iPhone側で予定を編集・削除しても、38Rには反映されません。
          購読URLを知っている人はフィードを閲覧できるため、URLを第三者に共有しないでください。連携を解除した場合、iPhone側に残った購読カレンダーも必要に応じて削除してください。
        </div>
      </v-card-text>
    </v-card>
  </v-container>
</template>
