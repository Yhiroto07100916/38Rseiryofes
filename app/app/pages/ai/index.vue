<template>
  <v-container class="ai-page py-5">
    <div class="d-flex align-center justify-space-between flex-wrap ga-3 mb-5">
      <div class="d-flex align-center ga-3">
        <v-avatar color="primary" variant="tonal" rounded="lg" size="48">
          <v-icon icon="mdi-robot-outline" size="26" />
        </v-avatar>
        <div>
          <h1 class="text-h5 font-weight-bold">AI運営パートナー</h1>
          <p class="text-body-2 text-medium-emphasis mt-1">
            38Rの準備状況を整理し、次の一手を一緒に考えます。
          </p>
        </div>
      </div>
      <v-btn
        color="primary"
        variant="flat"
        prepend-icon="mdi-plus"
        rounded="lg"
        @click="startNewConversation"
      >
        新しい会話
      </v-btn>
    </div>

    <v-alert
      type="info"
      variant="tonal"
      density="comfortable"
      class="mb-4"
    >
      現在は読み取り専用です。AIがタスクや予定を勝手に変更することはありません。
      利用上限は1人1日5回、クラス全体で1日50回です。
    </v-alert>

    <v-row>
      <v-col cols="12" md="4">
        <v-card rounded="xl" variant="outlined" class="conversation-panel">
          <v-card-title class="text-subtitle-1 font-weight-bold">
            会話履歴
          </v-card-title>
          <v-divider />
          <v-list v-if="conversations.length" density="comfortable" class="py-1">
            <v-list-item
              v-for="conversation in conversations"
              :key="conversation.id"
              :active="activeConversationId === conversation.id"
              rounded="lg"
              @click="openConversation(conversation.id)"
            >
              <v-list-item-title class="text-body-2 font-weight-medium">
                {{ conversation.title }}
              </v-list-item-title>
              <v-list-item-subtitle class="text-caption">
                {{ conversation.last_message || '会話を開始しました' }}
              </v-list-item-subtitle>
              <template #append>
                <v-btn
                  icon="mdi-delete-outline"
                  size="small"
                  variant="text"
                  color="secondary"
                  :disabled="deleting"
                  aria-label="会話を削除"
                  title="会話を削除"
                  @click.stop="requestDeleteConversation(conversation)"
                />
              </template>
            </v-list-item>
          </v-list>
          <div v-else class="pa-5 text-body-2 text-medium-emphasis text-center">
            まだ会話はありません。
          </div>
        </v-card>
      </v-col>

      <v-col cols="12" md="8">
        <v-card rounded="xl" variant="outlined" class="chat-panel">
          <div class="chat-messages pa-4" ref="messageContainer">
            <div v-if="!messages.length" class="empty-state">
              <v-avatar color="primary" variant="tonal" size="64">
                <v-icon icon="mdi-robot-outline" size="34" />
              </v-avatar>
              <div class="text-h6 font-weight-bold mt-4">
                何から確認しよう？
              </div>
              <p class="text-body-2 text-medium-emphasis mt-2">
                タスク・予定・お知らせ・議事録・提出物・会計のうち、閲覧権限がある情報をもとに回答します。
              </p>
              <div class="d-flex flex-wrap justify-center ga-2 mt-4">
                <v-chip
                  v-for="prompt in suggestedPrompts"
                  :key="prompt"
                  variant="outlined"
                  color="primary"
                  @click="draft = prompt"
                >
                  {{ prompt }}
                </v-chip>
              </div>
            </div>

            <div
              v-for="message in messages"
              :key="message.id"
              class="message-row"
              :class="message.role === 'user' ? 'message-row-user' : 'message-row-assistant'"
            >
              <v-avatar
                v-if="message.role === 'assistant'"
                color="primary"
                variant="tonal"
                size="32"
              >
                <v-icon icon="mdi-robot-outline" size="18" />
              </v-avatar>
              <div class="message-content">
                <div class="text-caption text-medium-emphasis mb-1">
                  {{ message.role === 'user' ? 'あなた' : 'AI運営パートナー' }}
                </div>
                <v-card
                  rounded="lg"
                  :color="message.role === 'user' ? 'primary' : undefined"
                  :variant="message.role === 'user' ? 'flat' : 'tonal'"
                  class="message-bubble"
                >
                  <div
                    class="message-text pa-3"
                    :class="message.role === 'user' ? 'text-white' : ''"
                  >
                    {{ message.content }}
                  </div>
                </v-card>
              </div>
              <v-avatar
                v-if="message.role === 'user'"
                color="secondary"
                variant="tonal"
                size="32"
              >
                <v-icon icon="mdi-account" size="18" />
              </v-avatar>
            </div>

            <div v-if="loading" class="message-row message-row-assistant">
              <v-avatar color="primary" variant="tonal" size="32">
                <v-icon icon="mdi-robot-outline" size="18" />
              </v-avatar>
              <v-card rounded="lg" variant="tonal" class="pa-3">
                <v-progress-circular indeterminate size="18" width="2" />
                <span class="text-body-2 ml-2">考えています…</span>
              </v-card>
            </div>
          </div>

          <div v-if="sources.length" class="px-4 pb-3">
            <div class="text-caption text-medium-emphasis mb-2">今回参照した情報</div>
            <div class="d-flex flex-wrap ga-2">
              <v-chip
                v-for="source in sources"
                :key="source.type"
                :to="source.href"
                :prepend-icon="source.type === 'tasks' ? 'mdi-format-list-checks' : source.type === 'calendar' ? 'mdi-calendar-month' : source.type === 'minutes' ? 'mdi-notebook-outline' : source.type === 'submissions' ? 'mdi-file-document-check-outline' : source.type === 'accounting' ? 'mdi-cash-multiple' : 'mdi-bullhorn'"
                variant="outlined"
                size="small"
              >
                {{ source.label }}（{{ source.count }}件）
              </v-chip>
            </div>
          </div>

          <div v-if="recommendations.length" class="px-4 pb-4">
            <div class="text-subtitle-2 font-weight-bold mb-3">
              次に取り組むとよいこと
            </div>
            <v-row dense>
              <v-col
                v-for="recommendation in recommendations"
                :key="recommendation.id"
                cols="12"
                sm="6"
              >
                <v-card rounded="lg" variant="outlined" height="100%">
                  <v-card-item>
                    <template #prepend>
                      <v-chip
                        size="small"
                        :color="recommendation.priority === 'high' ? 'error' : recommendation.priority === 'medium' ? 'warning' : 'secondary'"
                        variant="tonal"
                      >
                        {{ recommendation.priority === 'high' ? '優先' : recommendation.priority === 'medium' ? '次点' : '確認' }}
                      </v-chip>
                    </template>
                    <v-card-title class="text-body-1 text-wrap">
                      {{ recommendation.title }}
                    </v-card-title>
                  </v-card-item>
                  <v-card-text class="pt-0">
                    <div class="text-body-2 mb-3">{{ recommendation.reason }}</div>
                    <div class="text-caption text-medium-emphasis mb-1">根拠</div>
                    <div class="text-body-2 mb-3">{{ recommendation.evidence }}</div>
                    <div class="text-caption text-medium-emphasis mb-1">次の行動</div>
                    <div class="text-body-2">{{ recommendation.action }}</div>
                  </v-card-text>
                </v-card>
              </v-col>
            </v-row>
            <div class="text-caption text-medium-emphasis mt-2">
              閲覧可能なデータから作った確認候補です。実際の担当・期限・対応状況を確認してから進めてください。
            </div>
          </div>

          <v-divider />
          <div class="pa-3">
            <v-alert
              v-if="errorMessage"
              type="error"
              variant="tonal"
              density="compact"
              class="mb-3"
            >
              {{ errorMessage }}
            </v-alert>
            <div class="d-flex align-end ga-2">
              <v-textarea
                v-model="draft"
                placeholder="準備状況について聞いてみよう…"
                rows="2"
                max-rows="5"
                auto-grow
                hide-details
                variant="outlined"
                rounded="lg"
                :disabled="loading"
                @keydown.ctrl.enter.prevent="sendMessage"
                @keydown.meta.enter.prevent="sendMessage"
              />
              <v-btn
                color="primary"
                icon="mdi-send"
                size="large"
                rounded="lg"
                :disabled="!draft.trim() || loading"
                :loading="loading"
                aria-label="送信"
                @click="sendMessage"
              />
            </div>
            <div class="text-caption text-medium-emphasis mt-2">
              Enterで改行・⌘EnterまたはCtrl+Enterで送信
            </div>
          </div>
        </v-card>
      </v-col>
    </v-row>

    <v-dialog v-model="deleteDialog" max-width="420" :persistent="deleting">
      <v-card rounded="xl">
        <v-card-title class="text-h6">会話を削除しますか？</v-card-title>
        <v-card-text>
          「{{ conversationToDelete?.title }}」と、この会話のメッセージを削除します。
          削除した会話は元に戻せません。
        </v-card-text>
        <v-card-actions class="px-5 pb-4">
          <v-spacer />
          <v-btn
            variant="text"
            :disabled="deleting"
            @click="deleteDialog = false"
          >
            キャンセル
          </v-btn>
          <v-btn
            color="error"
            variant="flat"
            :loading="deleting"
            @click="deleteConversation"
          >
            削除する
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'

interface AiMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  created_at?: string
}

interface AiConversation {
  id: string
  title: string
  created_at: string
  updated_at: string
  last_message: string | null
}

interface AiSource {
  type: 'tasks' | 'calendar' | 'news' | 'minutes' | 'submissions' | 'accounting'
  label: string
  href: string
  count: number
}

interface AiRecommendation {
  id: string
  priority: 'high' | 'medium' | 'low'
  title: string
  reason: string
  evidence: string
  action: string
  source_types: AiSource['type'][]
}

const { apiFetch } = useApi()
const conversations = ref<AiConversation[]>([])
const activeConversationId = ref<string | null>(null)
const messages = ref<AiMessage[]>([])
const sources = ref<AiSource[]>([])
const recommendations = ref<AiRecommendation[]>([])
const draft = ref('')
const loading = ref(false)
const errorMessage = ref('')
const messageContainer = ref<HTMLElement | null>(null)
const deleteDialog = ref(false)
const deleting = ref(false)
const conversationToDelete = ref<AiConversation | null>(null)

const suggestedPrompts = [
  '今の準備状況をまとめて',
  '準備状況のリスクを分析して',
  '期限超過・未割当のタスクを整理して',
  '担当の偏りがないか確認して',
  '今後30日間の予定を整理して',
  '議事録から決定事項と未対応事項を整理して',
  '提出物の期限・進捗を確認して',
  'タスク・予定・提出物を横断して、今優先すべきことを整理して',
  '会計の収支・予算超過・未精算の立替を確認して',
]

async function loadConversations() {
  try {
    const response = await apiFetch<{ conversations: AiConversation[] }>('/api/ai/conversations')
    conversations.value = response.conversations
  } catch {
    errorMessage.value = '会話履歴を読み込めませんでした。ログイン状態を確認してください。'
  }
}

async function openConversation(conversationId: string) {
  if (loading.value) return
  errorMessage.value = ''
  sources.value = []
  recommendations.value = []
  try {
    const response = await apiFetch<{
      conversation: AiConversation
      messages: AiMessage[]
    }>(`/api/ai/conversations/${conversationId}`)
    activeConversationId.value = response.conversation.id
    messages.value = response.messages
    await scrollToBottom()
  } catch {
    errorMessage.value = 'この会話を読み込めませんでした。'
  }
}

function startNewConversation() {
  if (loading.value) return
  activeConversationId.value = null
  messages.value = []
  sources.value = []
  recommendations.value = []
  draft.value = ''
  errorMessage.value = ''
}

function requestDeleteConversation(conversation: AiConversation) {
  if (loading.value || deleting.value) return
  conversationToDelete.value = conversation
  deleteDialog.value = true
}

async function deleteConversation() {
  const conversation = conversationToDelete.value
  if (!conversation || deleting.value) return

  deleting.value = true
  errorMessage.value = ''
  try {
    await apiFetch(`/api/ai/conversations/${conversation.id}`, {
      method: 'DELETE',
    })
    conversations.value = conversations.value.filter(item => item.id !== conversation.id)

    if (activeConversationId.value === conversation.id) {
      activeConversationId.value = null
      messages.value = []
      sources.value = []
      recommendations.value = []
      draft.value = ''
    }

    deleteDialog.value = false
    conversationToDelete.value = null
  } catch {
    errorMessage.value = '会話を削除できませんでした。時間をおいて再度お試しください。'
    deleteDialog.value = false
    conversationToDelete.value = null
  } finally {
    deleting.value = false
  }
}

async function scrollToBottom() {
  await nextTick()
  if (messageContainer.value) {
    messageContainer.value.scrollTop = messageContainer.value.scrollHeight
  }
}

async function sendMessage() {
  const message = draft.value.trim()
  if (!message || loading.value) return

  const temporaryId = `pending-${Date.now()}`
  messages.value.push({
    id: temporaryId,
    role: 'user',
    content: message,
  })
  draft.value = ''
  errorMessage.value = ''
  loading.value = true
  await scrollToBottom()

  try {
    const response = await apiFetch<{
      conversation_id: string
      message: AiMessage
      sources: AiSource[]
      recommendations: AiRecommendation[]
    }>('/api/ai/chat', {
      method: 'POST',
      body: {
        conversation_id: activeConversationId.value,
        message,
      },
    })
    activeConversationId.value = response.conversation_id
    messages.value = messages.value.filter(item => item.id !== temporaryId)
    messages.value.push(
      { id: `user-${temporaryId}`, role: 'user', content: message },
      response.message,
    )
    sources.value = response.sources
    recommendations.value = response.recommendations ?? []
    await loadConversations()
    await scrollToBottom()
  } catch (error: unknown) {
    messages.value = messages.value.filter(item => item.id !== temporaryId)
    recommendations.value = []
    const status = typeof error === 'object' && error !== null && 'statusCode' in error
      ? Number((error as { statusCode?: unknown }).statusCode)
      : 0
    errorMessage.value = status === 429
      ? '本日のAI利用枠に達しました。日本時間の午前9時以降にもう一度お試しください。'
      : 'AIから応答を取得できませんでした。少し時間をおいて再度お試しください。'
    draft.value = message
  } finally {
    loading.value = false
    await scrollToBottom()
  }
}

onMounted(() => {
  void loadConversations()
})
</script>

<style scoped>
.ai-page {
  max-width: 1180px;
}

.conversation-panel,
.chat-panel {
  overflow: hidden;
}

.conversation-panel {
  min-height: 260px;
}

.chat-panel {
  display: flex;
  min-height: min(72vh, 760px);
  flex-direction: column;
}

.chat-messages {
  display: flex;
  min-height: 300px;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 18px;
  overflow-y: auto;
}

.empty-state {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 12px;
  text-align: center;
}

.message-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.message-row-user {
  justify-content: flex-end;
}

.message-row-assistant {
  justify-content: flex-start;
}

.message-content {
  max-width: min(88%, 680px);
  min-width: 0;
}

.message-bubble {
  overflow-wrap: anywhere;
}

.message-text {
  white-space: pre-wrap;
  line-height: 1.7;
}

@media (max-width: 600px) {
  .chat-panel {
    min-height: 65vh;
  }

  .chat-messages {
    min-height: 280px;
    padding: 12px !important;
  }

  .message-content {
    max-width: 86%;
  }
}
</style>
