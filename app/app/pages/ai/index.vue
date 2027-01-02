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
      AIが自動でデータを変更することはありません。タスク変更や予定作成は、提案内容を確認して「承認して実行」を押した場合のみ反映されます。
      利用上限は1人1日5回、クラス全体で1日50回です。
    </v-alert>

    <v-card rounded="xl" variant="outlined" class="mb-4">
      <v-card-title class="d-flex align-center justify-space-between flex-wrap ga-2">
        <span class="text-subtitle-1 font-weight-bold">保存した記憶</span>
        <div class="d-flex align-center ga-2">
          <v-chip size="small" variant="tonal">{{ memories.length }} / 30</v-chip>
          <v-switch
            :model-value="memoryEnabled"
            color="primary"
            density="compact"
            hide-details
            :disabled="memoryBusy || memoriesLoading"
            label="AIでの利用"
            @update:model-value="setMemoryEnabled"
          />
        </div>
      </v-card-title>
      <v-card-text>
        <p class="text-body-2 text-medium-emphasis mb-3">
          ここに自分で入力して保存した情報だけを、今後の会話で参照する機能です。利用を一時停止しても記憶自体は残ります。パスワードや個人情報など、機微な内容は保存しないでください。
          <span v-if="!memoryEnabled" class="d-block font-weight-medium mt-1">現在、保存した記憶はAIの回答に利用されません。</span>
        </p>
        <v-textarea
          v-model="memoryDraft"
          label="記憶する内容"
          placeholder="例：回答は日本語で、手順を省略せずに説明してほしい"
          rows="2"
          auto-grow
          :counter="500"
          maxlength="500"
          variant="outlined"
          density="comfortable"
          :disabled="memoryBusy || memories.length >= 30"
        />
        <div v-if="memorySourceMessageId" class="d-flex align-center flex-wrap ga-2 mb-2">
          <v-chip size="small" color="info" variant="tonal" prepend-icon="mdi-link">会話メッセージを出典として保存</v-chip>
          <v-btn size="x-small" variant="text" @click="memorySourceMessageId = null">出典を解除</v-btn>
        </div>
        <div class="d-flex flex-wrap align-center ga-2">
          <v-select
            v-model="memoryCategory"
            :items="memoryCategoryOptions"
            item-title="title"
            item-value="value"
            label="分類"
            variant="outlined"
            density="comfortable"
            hide-details
            max-width="220"
            :disabled="memoryBusy || memories.length >= 30"
          />
          <v-btn color="primary" variant="flat" :loading="memoryBusy" :disabled="!memoryDraft.trim() || memories.length >= 30" @click="saveMemory">
            記憶を保存
          </v-btn>
          <v-btn variant="text" :loading="memoriesLoading" @click="loadMemories">
            更新
          </v-btn>
          <v-btn
            v-if="memories.length"
            color="error"
            variant="text"
            :disabled="memoryBusy"
            @click="deleteAllMemories"
          >
            全件削除
          </v-btn>
        </div>
        <v-alert v-if="memoryError" type="error" variant="tonal" density="compact" class="mt-3">{{ memoryError }}</v-alert>
        <v-list v-if="memories.length" class="mt-3 pa-0" lines="two">
          <v-list-item v-for="memory in memories" :key="memory.id" rounded="lg">
            <v-list-item-title class="text-body-2 text-wrap">{{ memory.content }}</v-list-item-title>
            <v-list-item-subtitle>
              {{ memoryCategoryLabel(memory.category) }} · 更新 {{ formatOperationExpiry(memory.updated_at) }}
              <v-btn
                v-if="memory.source_conversation_id"
                size="x-small"
                variant="text"
                color="primary"
                prepend-icon="mdi-open-in-new"
                class="ml-1"
                @click.stop="openConversation(memory.source_conversation_id, memory.source_message_id)"
              >
                出典の会話を開く
              </v-btn>
            </v-list-item-subtitle>
            <template #append>
              <div class="d-flex ga-1">
                <v-btn icon="mdi-pencil-outline" size="small" variant="text" aria-label="記憶を編集" @click="editMemory(memory)" />
                <v-btn icon="mdi-delete-outline" size="small" variant="text" color="error" aria-label="記憶を削除" @click="requestDeleteMemory(memory)" />
              </div>
            </template>
          </v-list-item>
        </v-list>
        <div v-else-if="!memoriesLoading" class="text-body-2 text-medium-emphasis py-3 text-center">
          保存した記憶はありません。
        </div>
      </v-card-text>
    </v-card>

    <v-card rounded="xl" variant="outlined" class="mb-4">
      <v-card-title class="d-flex align-center justify-space-between flex-wrap ga-2">
        <span class="text-subtitle-1 font-weight-bold">AI操作の提案・承認</span>
        <v-chip size="small" color="info" variant="tonal">承認必須</v-chip>
      </v-card-title>
      <v-card-text>
        <p class="text-body-2 text-medium-emphasis mb-3">
          進捗・直接担当者・期限の変更に加え、カレンダー予定の新規作成を提案できます。提案の作成だけではデータは変更されず、承認後にのみ反映されます（有効期限15分）。
        </p>
        <v-row dense align="center">
          <v-col cols="12">
            <v-select
              v-model="operationType"
              :items="operationTypeOptions"
              item-title="title"
              item-value="value"
              label="変更内容"
              variant="outlined"
              density="comfortable"
              hide-details
              :disabled="operationBusy"
            />
          </v-col>
          <v-col cols="12" md="6">
            <v-select
              v-model="operationTaskId"
              :items="taskOptions"
              item-title="label"
              item-value="id"
              label="対象タスク"
              placeholder="タスクを選択"
              variant="outlined"
              density="comfortable"
              hide-details
              :loading="tasksLoading"
              :disabled="operationBusy || !taskOptions.length"
            />
          </v-col>
          <v-col v-if="operationType === 'task.status.update'" cols="12" md="4">
            <v-select
              v-model="operationTargetStatus"
              :items="taskStatusOptions"
              item-title="title"
              item-value="value"
              label="変更後の進捗"
              variant="outlined"
              density="comfortable"
              hide-details
              :disabled="operationBusy"
            />
          </v-col>
          <v-col v-if="operationType === 'task.deadline.update'" cols="12" md="4">
            <v-text-field
              v-model="operationDueAt"
              type="date"
              label="変更後の期限"
              variant="outlined"
              density="comfortable"
              hide-details
              :disabled="operationBusy"
            />
          </v-col>
          <v-col v-if="operationType === 'task.assignees.update'" cols="12" md="4">
            <v-select
              v-model="operationAssigneeUserIds"
              :items="assignableUsers"
              item-title="label"
              item-value="id"
              label="変更後の直接担当者"
              placeholder="選択した担当者に置き換え"
              hint="選択した人だけを直接担当者に設定します。担当ロールは維持されます。"
              persistent-hint
              variant="outlined"
              density="comfortable"
              hide-details
              multiple
              chips
              closable-chips
              :loading="assigneesLoading"
              :disabled="operationBusy || !assignableUsers.length"
            />
          </v-col>
          <v-col cols="12" md="2">
            <v-btn
              block
              color="primary"
              variant="flat"
              :disabled="!operationTaskId || operationBusy"
              :loading="creatingOperation"
              @click="createOperation"
            >
              提案を作成
            </v-btn>
          </v-col>
        </v-row>
        <v-alert v-if="operationError" type="error" variant="tonal" density="compact" class="mt-3">
          {{ operationError }}
        </v-alert>
        <div class="d-flex align-center justify-space-between mt-5 mb-2">
          <span class="text-subtitle-2 font-weight-bold">操作履歴・承認待ち</span>
          <v-btn size="small" variant="text" prepend-icon="mdi-refresh" :loading="operationsLoading" @click="loadOperations">
            更新
          </v-btn>
        </div>
        <div v-if="!operations.length" class="text-body-2 text-medium-emphasis py-2">
          操作の提案はまだありません。
        </div>
        <v-card
          v-for="operation in operations"
          :key="operation.id"
          variant="tonal"
          rounded="lg"
          class="mb-2"
        >
          <v-card-text class="d-flex align-center justify-space-between flex-wrap ga-3">
            <div>
              <div class="text-body-2 font-weight-medium">
                {{ operationTitle(operation) }}
              </div>
              <div class="text-caption text-medium-emphasis">
                {{ operationSummary(operation) }}
                · {{ operationStatusLabel(operation.status) }}
                · {{ operation.is_mine === false ? '別の運営メンバーからの承認依頼' : '自分の提案' }}
              </div>
              <div v-if="operation.failure_reason" class="text-caption text-error mt-1">
                {{ operation.failure_reason }}
              </div>
              <div v-if="operation.status === 'pending'" class="text-caption text-medium-emphasis mt-1">
                有効期限：{{ formatOperationExpiry(operation.expires_at) }}
              </div>
              <v-btn
                class="mt-2"
                size="small"
                variant="text"
                color="primary"
                :prepend-icon="expandedOperationId === operation.id ? 'mdi-chevron-up' : 'mdi-history'"
                :loading="operationEventsLoading[operation.id]"
                @click="toggleOperationEvents(operation)"
              >
                {{ expandedOperationId === operation.id ? '履歴を閉じる' : '操作履歴を見る' }}
              </v-btn>
            </div>
            <div v-if="operation.status === 'pending'" class="d-flex ga-2">
              <v-btn v-if="operation.can_approve !== false" size="small" color="primary" variant="flat" :disabled="operationBusy" @click="requestApproveOperation(operation)">
                承認して実行
              </v-btn>
              <v-btn v-if="operation.is_mine !== false" size="small" color="secondary" variant="text" :disabled="operationBusy" @click="rejectOperation(operation)">
                却下
              </v-btn>
            </div>
          </v-card-text>
          <v-expand-transition>
            <div v-if="expandedOperationId === operation.id">
              <v-divider />
              <v-card-text class="pt-3">
                <div v-if="!operationEvents[operation.id]?.length" class="text-caption text-medium-emphasis">
                  履歴はまだありません。
                </div>
                <v-timeline v-else density="compact" side="end" truncate-line="both">
                  <v-timeline-item
                    v-for="event in operationEvents[operation.id]"
                    :key="event.id"
                    :dot-color="operationEventColor(event.event_type)"
                    size="x-small"
                  >
                    <div class="text-body-2 font-weight-medium">
                      {{ operationEventLabel(event.event_type) }}
                    </div>
                    <div class="text-caption text-medium-emphasis">
                      {{ event.actor_nickname || event.actor_name || 'システム' }}
                      · {{ formatOperationExpiry(event.created_at) }}
                    </div>
                    <div v-if="operationEventDetail(event)" class="text-caption mt-1">
                      {{ operationEventDetail(event) }}
                    </div>
                  </v-timeline-item>
                </v-timeline>
              </v-card-text>
            </div>
          </v-expand-transition>
        </v-card>
      </v-card-text>
    </v-card>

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
              :id="messageElementId(message.id)"
              :class="[message.role === 'user' ? 'message-row-user' : 'message-row-assistant', { 'message-row-highlighted': highlightedMessageId === message.id }]"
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
                <v-btn
                  v-if="message.role === 'assistant' && voiceOutputSupported"
                  size="x-small"
                  variant="text"
                  color="secondary"
                  :prepend-icon="speakingMessageId === message.id ? 'mdi-stop' : 'mdi-volume-high'"
                  class="mt-1"
                  @click="speakMessage(message)"
                >
                  {{ speakingMessageId === message.id ? '読み上げを停止' : '回答を読み上げ' }}
                </v-btn>
                <v-btn
                  v-if="message.role === 'assistant' && activeConversationId"
                  size="x-small"
                  variant="text"
                  color="primary"
                  prepend-icon="mdi-brain"
                  class="mt-1"
                  @click="prepareMemoryFromMessage(message)"
                >
                  この回答を記憶に保存
                </v-btn>
                <v-card
                  v-if="message.role === 'assistant' && message.operation_proposal"
                  variant="outlined"
                  rounded="lg"
                  class="mt-2"
                >
                  <v-card-text class="py-3">
                    <div class="d-flex align-center ga-2 mb-2">
                      <v-icon icon="mdi-file-edit-outline" color="primary" />
                      <span class="text-subtitle-2 font-weight-bold">{{ message.operation_proposal.type === 'script.structure.create' ? '台本構成の追加提案' : message.operation_proposal.type === 'script.structure.update' ? '台本構成の変更提案' : message.operation_proposal.type === 'script.structure.delete' ? '台本構成の削除提案' : message.operation_proposal.type === 'accounting.receipt.delete' ? '購入記録削除の提案' : message.operation_proposal.type === 'accounting.receipt.update' ? '購入記録変更の提案' : message.operation_proposal.type === 'accounting.reimbursement.update' ? '立替精算の状態変更提案' : message.operation_proposal.type === 'accounting.receipt.create' ? '購入記録作成の提案' : message.operation_proposal.type === 'minutes.update' ? '議事録変更の提案' : message.operation_proposal.type === 'minutes.delete' ? '議事録削除の提案' : message.operation_proposal.type === 'script.block.update' ? '台詞・演出の変更提案' : message.operation_proposal.type === 'script.create' ? '台本作成の提案' : message.operation_proposal.type === 'script.update' ? '台本変更の提案' : message.operation_proposal.type === 'script.delete' ? '台本削除の提案' : message.operation_proposal.type === 'news.update' ? 'お知らせ変更の提案' : message.operation_proposal.type === 'news.delete' ? 'お知らせ削除の提案' : message.operation_proposal.type === 'submission.status.update' ? '提出物状態変更の提案' : message.operation_proposal.type === 'decision.update' ? '意思決定変更の提案' : message.operation_proposal.type === 'decision.delete' ? '意思決定削除の提案' : message.operation_proposal.type === 'file.move' ? 'ファイル移動の提案' : message.operation_proposal.type === 'file.rename' ? 'ファイル名変更の提案' : message.operation_proposal.type === 'file.archive' ? 'ファイルアーカイブの提案' : message.operation_proposal.type === 'file.restore' ? 'ファイル復元の提案' : message.operation_proposal.type === 'survey.update' ? 'アンケート変更の提案' : message.operation_proposal.type === 'survey.delete' ? 'アンケート削除の提案' : message.operation_proposal.type === 'survey.create' ? 'アンケート作成の提案' : message.operation_proposal.type === 'decision.create' ? '意思決定登録の提案' : message.operation_proposal.type === 'minutes.create' ? '議事録作成の提案' : message.operation_proposal.type === 'calendar.event.create' ? 'カレンダー予定作成の提案' : message.operation_proposal.type === 'calendar.attendance.update' ? '自分の出欠変更の提案' : message.operation_proposal.type === 'calendar.event.update' ? 'カレンダー予定変更の提案' : message.operation_proposal.type === 'calendar.event.delete' ? 'カレンダー予定削除の提案' : message.operation_proposal.type === 'news.create' ? 'お知らせ作成の提案' : message.operation_proposal.type === 'task.create' ? 'タスク作成の提案' : message.operation_proposal.type === 'task.delete' ? 'タスク削除の提案' : message.operation_proposal.type === 'task.roles.update' ? '担当ロール変更の提案' : message.operation_proposal.type === 'task.priority.update' ? 'タスク優先度変更の提案' : 'タスク変更の提案' }}</span>
                      <v-spacer />
                      <v-chip size="x-small" color="info" variant="tonal">承認必須</v-chip>
                    </div>
                    <div class="text-body-2 font-weight-medium">{{ message.operation_proposal.type === 'script.structure.create' ? message.operation_proposal.script_title + ' · ' + message.operation_proposal.entity_name : message.operation_proposal.type === 'script.structure.update' ? message.operation_proposal.script_title + ' · ' + message.operation_proposal.current_name : message.operation_proposal.type === 'script.structure.delete' ? message.operation_proposal.script_title + ' · ' + message.operation_proposal.entity_name : message.operation_proposal.type === 'accounting.receipt.delete' ? message.operation_proposal.store_name : message.operation_proposal.type === 'accounting.receipt.update' ? message.operation_proposal.current_store_name : message.operation_proposal.type === 'accounting.reimbursement.update' ? message.operation_proposal.store_name : message.operation_proposal.type === 'accounting.receipt.create' ? message.operation_proposal.store_name : message.operation_proposal.type === 'minutes.update' || message.operation_proposal.type === 'minutes.delete' ? message.operation_proposal.minute_title : message.operation_proposal.type === 'script.block.update' ? message.operation_proposal.script_title + ' · ' + message.operation_proposal.scene_title : message.operation_proposal.type === 'script.update' || message.operation_proposal.type === 'script.delete' ? message.operation_proposal.script_title : message.operation_proposal.type === 'script.create' ? message.operation_proposal.title : message.operation_proposal.type === 'news.update' || message.operation_proposal.type === 'news.delete' ? message.operation_proposal.news_title : message.operation_proposal.type === 'submission.status.update' ? message.operation_proposal.submission_title : message.operation_proposal.type === 'decision.update' || message.operation_proposal.type === 'decision.delete' ? message.operation_proposal.decision_title : message.operation_proposal.type === 'survey.create' || message.operation_proposal.type === 'minutes.create' || message.operation_proposal.type === 'calendar.event.create' || message.operation_proposal.type === 'news.create' || message.operation_proposal.type === 'task.create' || message.operation_proposal.type === 'decision.create' ? message.operation_proposal.title : message.operation_proposal.type === 'calendar.event.update' || message.operation_proposal.type === 'calendar.event.delete' || message.operation_proposal.type === 'calendar.attendance.update' ? message.operation_proposal.event_title : message.operation_proposal.task_title }}</div>
                    <div class="text-body-2 mt-1">
                      {{ proposalSummary(message.operation_proposal) }}
                    </div>
                    <div v-if="message.operation_proposal.type === 'decision.create'" class="text-caption text-medium-emphasis mt-1">
                      <div>決定日：{{ new Date(message.operation_proposal.decided_at).toLocaleString('ja-JP') }}</div>
                      <div>内容：{{ message.operation_proposal.content }}</div>
                      <div v-if="message.operation_proposal.rationale">理由：{{ message.operation_proposal.rationale }}</div>
                      <div v-if="message.operation_proposal.decision_maker">決定者：{{ message.operation_proposal.decision_maker }}</div>
                      <div v-if="message.operation_proposal.meeting_name">会議：{{ message.operation_proposal.meeting_name }}</div>
                    </div>
                    <div v-if="message.operation_proposal.type === 'survey.create'" class="text-caption text-medium-emphasis mt-1">
                      <div>回答方式：{{ message.operation_proposal.response_type === 'free_text' ? '自由記述' : message.operation_proposal.response_type === 'multiple_choice' ? '複数選択' : '単一選択' }}</div>
                      <div>匿名回答：{{ message.operation_proposal.is_anonymous ? 'あり' : 'なし' }}</div>
                      <div>選択肢：{{ message.operation_proposal.options.length ? message.operation_proposal.options.join(' / ') : 'なし（自由記述）' }}</div>
                      <div>状態：下書き（公開されません）</div>
                    </div>
                    <div v-if="message.operation_proposal.type === 'decision.update'" class="text-caption text-medium-emphasis mt-1">
                      <div>タイトル：{{ message.operation_proposal.current_title }} → {{ message.operation_proposal.target_title }}</div>
                      <div>決定日：{{ new Date(message.operation_proposal.current_decided_at).toLocaleString('ja-JP') }} → {{ new Date(message.operation_proposal.target_decided_at).toLocaleString('ja-JP') }}</div>
                      <div v-if="message.operation_proposal.current_content !== message.operation_proposal.target_content">内容を変更</div>
                      <div v-if="message.operation_proposal.current_rationale !== message.operation_proposal.target_rationale">理由を変更</div>
                      <div v-if="message.operation_proposal.current_decision_maker !== message.operation_proposal.target_decision_maker">決定者を変更</div>
                      <div v-if="message.operation_proposal.current_meeting_name !== message.operation_proposal.target_meeting_name">会議名を変更</div>
                      <div v-if="message.operation_proposal.current_minute_id !== message.operation_proposal.target_minute_id">関連議事録を変更</div>
                      <div v-if="message.operation_proposal.current_survey_id !== message.operation_proposal.target_survey_id">関連アンケートを変更</div>
                      <div v-if="JSON.stringify(message.operation_proposal.current_task_ids) !== JSON.stringify(message.operation_proposal.target_task_ids)">関連タスク {{ message.operation_proposal.current_task_ids.length }}件 → {{ message.operation_proposal.target_task_ids.length }}件</div>
                      <div v-if="JSON.stringify(message.operation_proposal.current_file_ids) !== JSON.stringify(message.operation_proposal.target_file_ids)">関連ファイル {{ message.operation_proposal.current_file_ids.length }}件 → {{ message.operation_proposal.target_file_ids.length }}件</div>
                    </div>
                    <div v-if="message.operation_proposal.type === 'accounting.receipt.update'" class="text-caption text-medium-emphasis mt-1">
                      <div>店舗：{{ message.operation_proposal.current_store_name }} → {{ message.operation_proposal.target_store_name }}</div>
                      <div>購入日：{{ message.operation_proposal.purchased_at }}</div>
                      <div>支払方法：{{ message.operation_proposal.payment_method === 'advance' ? '立替払い（本人）' : '予算払い' }}</div>
                      <div>商品：{{ message.operation_proposal.items.map(item => item.name + ' × ' + item.quantity).join('、') }}</div>
                    </div>
                    <div v-if="message.operation_proposal.type === 'accounting.reimbursement.update'" class="text-caption text-medium-emphasis mt-1">
                      <div>金額：{{ message.operation_proposal.amount.toLocaleString('ja-JP') }}円</div>
                      <div>状態：未精算 → {{ message.operation_proposal.target_status === 'paid' ? '支払済み' : '取消' }}</div>
                      <div v-if="message.operation_proposal.note">備考：{{ message.operation_proposal.note }}</div>
                    </div>
                    <div v-if="message.operation_proposal.type === 'accounting.receipt.create'" class="text-caption text-medium-emphasis mt-1">
                      <div>購入日：{{ message.operation_proposal.purchased_at }}</div>
                      <div>商品：{{ message.operation_proposal.items.map(item => item.name + ' × ' + item.quantity).join('、') }}</div>
                      <div>合計：{{ message.operation_proposal.items.reduce((sum, item) => sum + Math.round(item.unit_price * item.quantity * (1 - item.discount_rate / 100) * (item.price_type === 'tax_excluded' ? 1 + item.tax_rate / 100 : 1)), 0).toLocaleString('ja-JP') }}円</div>
                    </div>
                    <div v-if="message.operation_proposal.type === 'script.block.update'" class="text-caption text-medium-emphasis mt-1">
                      <div>変更前：{{ message.operation_proposal.current_content }}</div>
                      <div class="mt-1">変更後：{{ message.operation_proposal.target_content }}</div>
                    </div>
                    <div v-if="message.operation_proposal.type === 'script.create' && message.operation_proposal.description" class="text-caption text-medium-emphasis mt-1">
                      内容：{{ message.operation_proposal.description }}
                    </div>
                    <div v-if="message.operation_proposal.type === 'script.update'" class="text-caption text-medium-emphasis mt-1">
                      <div>変更後タイトル：{{ message.operation_proposal.target_title }}</div>
                      <div>説明：{{ message.operation_proposal.target_description || 'なし' }}</div>
                    </div>
                    <div v-if="message.operation_proposal.type === 'news.create'" class="text-caption text-medium-emphasis mt-1">
                      <div>投稿者：{{ message.operation_proposal.author || '自分のプロフィール名' }}</div>
                      <div>{{ message.operation_proposal.is_important ? '重要なお知らせ' : '通常のお知らせ' }}</div>
                      <div class="mt-1 text-body-2">{{ message.operation_proposal.detail }}</div>
                    </div>
                    <div v-if="message.operation_proposal.type === 'task.create' && message.operation_proposal.description" class="text-caption text-medium-emphasis mt-1">
                      内容：{{ message.operation_proposal.description }}
                    </div>
                    <div v-if="message.operation_proposal.type === 'calendar.event.create'" class="text-caption text-medium-emphasis mt-1">
                      <div>{{ message.operation_proposal.is_all_day ? '終日予定' : '時間指定' }}</div>
                      <div v-if="message.operation_proposal.location">場所：{{ message.operation_proposal.location }}</div>
                      <div v-if="message.operation_proposal.description">内容：{{ message.operation_proposal.description }}</div>
                    </div>
                    <div class="text-caption text-medium-emphasis mt-1">{{ message.operation_proposal.reason }}</div>
                    <v-btn
                      v-if="!message.operation_created"
                      class="mt-3"
                      size="small"
                      color="primary"
                      variant="flat"
                      :loading="creatingOperation"
                      :disabled="creatingOperation || operationBusy"
                      @click="createOperationFromMessage(message)"
                    >
                      この内容で操作提案を作成
                    </v-btn>
                    <div v-else class="d-flex align-center flex-wrap ga-2 mt-3">
                      <v-chip
                        size="small"
                        :color="message.operation_status === 'executed' ? 'success' : message.operation_status === 'failed' || message.operation_status === 'expired' ? 'error' : message.operation_status === 'rejected' ? 'secondary' : 'info'"
                        variant="tonal"
                      >
                        {{ operationStatusLabel(message.operation_status ?? 'pending') }}
                      </v-chip>
                      <template v-if="message.operation_status === 'pending' && operationForMessage(message)">
                        <v-btn
                          size="small"
                          color="primary"
                          variant="flat"
                          :disabled="operationBusy"
                          @click="requestApproveMessage(message)"
                        >
                          承認して実行
                        </v-btn>
                        <v-btn
                          size="small"
                          color="secondary"
                          variant="text"
                          :disabled="operationBusy"
                          @click="rejectOperationFromMessage(message)"
                        >
                          却下
                        </v-btn>
                      </template>
                      <span
                        v-if="message.operation_status === 'executed'"
                        class="text-caption text-medium-emphasis"
                      >
                        タスクに反映しました。
                      </span>
                    </div>
                  </v-card-text>
                </v-card>
                <v-card
                  v-if="message.role === 'assistant' && message.memory_conflict_proposal"
                  variant="outlined"
                  rounded="lg"
                  class="mt-2"
                >
                  <v-card-text class="py-3">
                    <div class="d-flex align-center ga-2 mb-2">
                      <v-icon icon="mdi-sync-alert" color="warning" />
                      <span class="text-subtitle-2 font-weight-bold">保存した記憶の更新確認</span>
                      <v-spacer />
                      <v-chip size="x-small" color="warning" variant="tonal">確認が必要</v-chip>
                    </div>
                    <div class="text-caption text-medium-emphasis">現在保存されている内容</div>
                    <div class="text-body-2 mb-2">{{ message.memory_conflict_proposal.existing_content }}</div>
                    <div class="text-caption text-medium-emphasis">更新候補</div>
                    <div class="text-body-2 font-weight-medium mb-2">{{ message.memory_conflict_proposal.proposed_content }}</div>
                    <div class="text-caption text-medium-emphasis">{{ message.memory_conflict_proposal.reason }}</div>
                    <div class="d-flex flex-wrap ga-2 mt-3">
                      <v-btn
                        size="small"
                        color="primary"
                        variant="flat"
                        :loading="memoryBusy"
                        :disabled="memoryBusy"
                        @click="approveMemoryConflict(message)"
                      >
                        この内容で記憶を更新
                      </v-btn>
                      <v-btn
                        size="small"
                        variant="text"
                        :disabled="memoryBusy"
                        @click="dismissMemoryConflict(message)"
                      >
                        今の記憶を残す
                      </v-btn>
                    </div>
                  </v-card-text>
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

          <div v-if="sources.length || memoryReferenceCount > 0" class="px-4 pb-3">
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
              <v-chip v-if="memoryReferenceCount > 0" size="small" color="secondary" variant="tonal" prepend-icon="mdi-brain">
                保存した記憶を{{ memoryReferenceCount }}件参照
              </v-chip>
            </div>
          </div>

          <div
            v-if="sources.some(source => source.items?.length)"
            class="px-4 pb-3"
          >
            <div class="text-caption text-medium-emphasis mb-2">個別の参照先</div>
            <div
              v-for="source in sources.filter(source => source.items?.length)"
              :key="source.type"
              class="mb-2"
            >
              <div class="text-caption text-medium-emphasis mb-1">{{ source.label }}</div>
              <div class="d-flex flex-wrap ga-2">
                <v-chip
                  v-for="item in source.items ?? []"
                  :key="item.id"
                  :to="item.href"
                  size="small"
                  variant="tonal"
                  prepend-icon="mdi-open-in-new"
                  class="text-truncate"
                >
                  {{ item.title }}
                </v-chip>
              </div>
              <div v-if="source.items_truncated" class="text-caption text-medium-emphasis mt-1">
                個別リンクは一部のみ表示しています。
              </div>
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
                    <div class="text-body-2 mb-3">{{ recommendation.action }}</div>
                    <div v-if="recommendation.evidence_records?.length || recommendation.evidence_note" class="mb-3">
                      <div class="text-caption text-medium-emphasis mb-1">対象レコード</div>
                      <v-list density="compact" class="pa-0 bg-transparent">
                        <v-list-item
                          v-for="record in recommendation.evidence_records"
                          :key="record.id"
                          :to="record.href"
                          rounded="lg"
                          class="px-2"
                          prepend-icon="mdi-open-in-new"
                        >
                          <v-list-item-title class="text-body-2 text-wrap">{{ record.title }}</v-list-item-title>
                          <v-list-item-subtitle v-if="record.detail" class="text-caption text-wrap">{{ record.detail }}</v-list-item-subtitle>
                        </v-list-item>
                      </v-list>
                      <div v-if="recommendation.evidence_note" class="text-caption text-medium-emphasis mt-1">
                        {{ recommendation.evidence_note }}
                      </div>
                    </div>
                    <div
                      v-if="sourcesForRecommendation(recommendation).length"
                      class="d-flex flex-wrap align-center ga-1"
                    >
                      <span class="text-caption text-medium-emphasis mr-1">参照先</span>
                      <v-chip
                        v-for="source in sourcesForRecommendation(recommendation)"
                        :key="source.type"
                        :to="source.href"
                        size="x-small"
                        variant="tonal"
                        prepend-icon="mdi-open-in-new"
                      >
                        {{ source.label }}
                      </v-chip>
                    </div>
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
                v-if="voiceInputSupported"
                :color="isListening ? 'error' : 'secondary'"
                :icon="isListening ? 'mdi-stop' : 'mdi-microphone'"
                size="large"
                variant="tonal"
                rounded="lg"
                :disabled="loading"
                :aria-label="isListening ? '音声入力を停止' : '音声入力を開始'"
                @click="toggleVoiceInput"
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
              <span v-if="voiceInputChecked && !voiceInputSupported"> · このブラウザは音声入力に対応していません</span>
              <span v-else-if="voiceInputSupported"> · 音声認識はブラウザ・OSの機能を使用します</span>
            </div>
          </div>
        </v-card>
      </v-col>
    </v-row>

    <v-dialog v-model="approveOperationDialog" max-width="440" :persistent="operationBusy">
      <v-card rounded="xl">
        <v-card-title class="text-h6">{{ selectedOperation?.type === 'news.update' ? 'お知らせを変更しますか？' : selectedOperation?.type === 'news.delete' ? 'お知らせを削除しますか？' : selectedOperation?.type === 'submission.status.update' ? '提出物の状態を変更しますか？' : selectedOperation?.type === 'minutes.create' ? '議事録を作成しますか？' : selectedOperation?.type === 'calendar.event.create' ? '予定を作成しますか？' : selectedOperation?.type === 'calendar.attendance.update' ? '出欠を変更しますか？' : selectedOperation?.type === 'calendar.event.update' ? '予定を変更しますか？' : selectedOperation?.type === 'calendar.event.delete' ? '予定を削除しますか？' : selectedOperation?.type === 'news.create' ? 'お知らせを作成しますか？' : selectedOperation?.type === 'task.create' ? 'タスクを作成しますか？' : selectedOperation?.type === 'task.delete' ? 'タスクを削除しますか？' : selectedOperation?.type === 'task.roles.update' ? '担当ロールを変更しますか？' : selectedOperation?.type === 'task.priority.update' ? 'タスクの優先度を変更しますか？' : 'タスクの変更を実行しますか？' }}</v-card-title>
        <v-card-text>
          <div class="font-weight-medium mb-2">{{ selectedOperation ? operationTitle(selectedOperation) : '' }}</div>
          {{ selectedOperation ? operationSummary(selectedOperation) : '' }}
          <div v-if="selectedOperation?.type === 'news.create'" class="text-body-2 mt-2">
            <div>投稿者：{{ selectedOperation.payload.author }}</div>
            <div>{{ selectedOperation.payload.is_important === 1 ? '重要なお知らせ' : '通常のお知らせ' }}</div>
            <div class="mt-2 whitespace-pre-wrap">{{ selectedOperation.payload.detail }}</div>
          </div>
          <div v-if="selectedOperation?.type === 'task.create' && typeof selectedOperation.payload.description === 'string'" class="text-body-2 mt-2">
            内容：{{ selectedOperation.payload.description }}
          </div>
          <div v-if="selectedOperation?.type === 'calendar.event.create'" class="text-body-2 mt-2">
            <div>{{ selectedOperation.payload.is_all_day ? '終日予定' : '時間指定' }}</div>
            <div v-if="selectedOperation.payload.location">場所：{{ selectedOperation.payload.location }}</div>
            <div v-if="selectedOperation.payload.description">内容：{{ selectedOperation.payload.description }}</div>
          </div>
          {{ selectedOperation?.type === 'news.update' ? 'この操作は既存のお知らせのタイトル・本文・作成者・重要度を変更します。' : selectedOperation?.type === 'news.delete' ? 'この操作は既存のお知らせを削除します。削除後は元に戻せません。' : selectedOperation?.type === 'submission.status.update' ? 'この操作は提出物の状態を既存のワークフローに沿って変更し、履歴を記録します。' : selectedOperation?.type === 'minutes.create' ? 'この操作は議事録を新規作成します。内容を確認してから承認してください。' : selectedOperation?.type === 'calendar.event.create' ? 'この操作はカレンダーに新しい予定を作成します。' : selectedOperation?.type === 'calendar.attendance.update' ? 'この操作はあなた自身の出欠回答だけを変更します。' : selectedOperation?.type === 'calendar.event.update' ? 'この操作は既存の予定の内容を変更します。' : selectedOperation?.type === 'calendar.event.delete' ? 'この操作は既存の予定を削除します。削除後は元に戻せません。' : selectedOperation?.type === 'news.create' ? 'この操作はお知らせを新規作成し、閲覧権限のある利用者へ通知します。' : selectedOperation?.type === 'task.create' ? 'この操作は新しいタスクを作成します。' : selectedOperation?.type === 'task.delete' ? 'この操作はタスクと関連情報を削除します。削除後は元に戻せません。' : selectedOperation?.type === 'task.roles.update' ? 'この操作はタスクに割り当てられた担当ロールを置き換えます。' : selectedOperation?.type === 'task.priority.update' ? 'この操作はタスクの優先度を変更します。' : 'この操作は実際のタスクに反映されます。' }}
        </v-card-text>
        <v-card-actions class="px-5 pb-4">
          <v-spacer />
          <v-btn variant="text" :disabled="operationBusy" @click="approveOperationDialog = false">キャンセル</v-btn>
          <v-btn color="primary" variant="flat" :loading="operationBusy" @click="approveOperation">承認して実行</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog v-model="memoryEditDialog" max-width="520" :persistent="memoryBusy">
      <v-card rounded="xl">
        <v-card-title class="text-h6">保存した記憶を編集</v-card-title>
        <v-card-text>
          <v-textarea v-model="memoryEditDraft" label="記憶する内容" rows="3" auto-grow maxlength="500" :counter="500" variant="outlined" />
          <v-select v-model="memoryEditCategory" :items="memoryCategoryOptions" item-title="title" item-value="value" label="分類" variant="outlined" />
        </v-card-text>
        <v-card-actions class="px-5 pb-4">
          <v-spacer />
          <v-btn variant="text" :disabled="memoryBusy" @click="memoryEditDialog = false">キャンセル</v-btn>
          <v-btn color="primary" variant="flat" :loading="memoryBusy" :disabled="!memoryEditDraft.trim()" @click="saveMemoryEdit">保存</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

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
import { jstDateKey } from '~/utils/jst'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'

interface SpeechRecognitionAlternativeLike { transcript: string }
interface SpeechRecognitionResultLike extends ArrayLike<SpeechRecognitionAlternativeLike> { isFinal: boolean }
interface SpeechRecognitionEventLike { resultIndex: number; results: ArrayLike<SpeechRecognitionResultLike> }
interface SpeechRecognitionLike {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: (() => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
}
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike
type SpeechRecognitionWindow = Window & { SpeechRecognition?: SpeechRecognitionConstructor; webkitSpeechRecognition?: SpeechRecognitionConstructor }

type AiOperationProposal =
  | {
      type: 'decision.update'
      decision_id: string
      decision_title: string
      current_title: string
      target_title: string
      current_content: string
      target_content: string
      current_rationale: string | null
      target_rationale: string | null
      current_decided_at: string
      target_decided_at: string
      current_decision_maker: string | null
      target_decision_maker: string | null
      current_meeting_name: string | null
      target_meeting_name: string | null
      current_minute_id: string | null
      target_minute_id: string | null
      current_survey_id: string | null
      target_survey_id: string | null
      current_task_ids: string[]
      target_task_ids: string[]
      current_file_ids: string[]
      target_file_ids: string[]
      reason: string
    }
  | {
      type: 'decision.delete'
      decision_id: string
      decision_title: string
      reason: string
    }
  | {
      type: 'file.move'
      file_id: string
      file_name: string
      folder_id: string
      folder_name: string
      reason: string
    }
  | {
      type: 'file.rename'
      file_id: string
      file_name: string
      target_name: string
      reason: string
    }
  | {
      type: 'file.archive' | 'file.restore'
      file_id: string
      file_name: string
      category: string
      action: 'archive' | 'restore'
      reason: string
    }
  | {
      type: 'survey.update'
      survey_id: string
      survey_title: string
      target_title: string
      target_description: string | null
      target_is_anonymous: boolean
      target_starts_at: string | null
      target_deadline_at: string | null
      reason: string
    }
  | {
      type: 'survey.delete'
      survey_id: string
      survey_title: string
      reason: string
    }
  | {
      type: 'survey.create'
      title: string
      description: string | null
      response_type: 'single_choice' | 'multiple_choice' | 'free_text'
      is_anonymous: boolean
      starts_at: string | null
      deadline_at: string | null
      options: string[]
      reason: string
    }
  | {
      type: 'decision.create'
      title: string
      content: string
      rationale: string | null
      decided_at: string
      decision_maker: string | null
      meeting_name: string | null
      reason: string
    }
  | {
      type: 'script.structure.create'
      script_id: string
      script_title: string
      entity_type: 'act' | 'scene' | 'character' | 'cast'
      parent_id: string | null
      entity_name: string
      user_id: string | null
      description: string | null
      reason: string
    }
  | {
      type: 'script.structure.update'
      script_id: string
      script_title: string
      entity_type: 'act' | 'scene' | 'character' | 'cast'
      entity_id: string
      parent_id: string | null
      current_name: string
      target_name: string
      target_user_id: string | null
      current_description: string | null
      target_description: string | null
      reason: string
    }
  | {
      type: 'script.structure.delete'
      script_id: string
      script_title: string
      entity_type: 'act' | 'scene' | 'character' | 'cast'
      entity_id: string
      parent_id: string | null
      entity_name: string
      description: string | null
      reason: string
    }
  | {
      type: 'accounting.receipt.delete'
      receipt_id: string
      store_name: string
      purchased_at: string
      total_amount: number
      reason: string
    }
  | {
      type: 'accounting.receipt.update'
      receipt_id: string
      current_store_name: string
      target_store_name: string
      purchased_at: string
      description: string | null
      items: Array<{ budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: 'tax_included' | 'tax_excluded' | 'unknown' }>
      reason: string
    }
  | {
      type: 'script.block.update'
      script_id: string
      script_title: string
      scene_id: string
      scene_title: string
      block_id: string
      current_content: string
      target_content: string
      reason: string
    }
  | {
      type: 'accounting.reimbursement.update'
      reimbursement_id: string
      store_name: string
      amount: number
      current_status: string
      target_status: 'paid' | 'cancelled'
      note: string | null
      reason: string
    }
  | {
      type: 'accounting.receipt.create'
      purchased_at: string
      store_name: string
      payment_method: 'budget' | 'advance'
      description: string | null
      items: Array<{ budget_item_id: string | null; name: string; unit_price: number; quantity: number; discount_rate: number; tax_rate: number; price_type: 'tax_included' | 'tax_excluded' | 'unknown' }>
      reason: string
    }
  | {
      type: 'script.create'
      title: string
      description: string | null
      reason: string
    }
  | {
      type: 'script.update'
      script_id: string
      script_title: string
      target_title: string
      target_description: string | null
      reason: string
    }
  | {
      type: 'script.delete'
      script_id: string
      script_title: string
      reason: string
    }
  | {
      type: 'minutes.update'
      minute_id: string
      minute_title: string
      current_title: string
      target_title: string
      current_meeting_at: string
      target_meeting_at: string
      current_location: string | null
      target_location: string | null
      current_attendees: string
      target_attendees: string
      current_absentees: string
      target_absentees: string
      current_agenda: string
      target_agenda: string
      current_discussion: string
      target_discussion: string
      current_decisions: string
      target_decisions: string
      current_next_meeting_at: string | null
      target_next_meeting_at: string | null
      reason: string
    }
  | {
      type: 'minutes.delete'
      minute_id: string
      minute_title: string
      reason: string
    }
  | {
      type: 'news.update'
      news_id: string
      news_title: string
      current_title: string
      target_title: string
      current_detail: string
      target_detail: string
      current_author: string
      target_author: string
      current_is_important: number
      target_is_important: number
      reason: string
    }
  | {
      type: 'news.delete'
      news_id: string
      news_title: string
      reason: string
    }
  | {
      type: 'submission.status.update'
      submission_id: string
      submission_title: string
      current_status: string
      action: 'ready_to_submit' | 'start_review' | 'request_changes' | 'complete' | 'cancel'
      note: string
      reason: string
    }
  | {
      type: 'minutes.create'
      title: string
      meeting_at: string
      location: string | null
      attendees: string
      absentees: string
      agenda: string
      discussion: string
      decisions: string
      next_meeting_at: string | null
      reason: string
    }
  | {
      type: 'calendar.attendance.update'
      event_id: string
      event_title: string
      current_status: string | null
      target_status: 'attending' | 'not_attending' | 'undecided'
      reason: string
    }
  | {
      type: 'calendar.event.update'
      event_id: string
      event_title: string
      current_title: string
      target_title: string
      current_starts_at: string
      target_starts_at: string
      current_ends_at: string | null
      target_ends_at: string | null
      current_is_all_day: boolean
      target_is_all_day: boolean
      current_description: string | null
      target_description: string | null
      current_location: string | null
      target_location: string | null
      reason: string
    }
  | {
      type: 'calendar.event.delete'
      event_id: string
      event_title: string
      reason: string
    }
  | {
      type: 'task.roles.update'
      task_id: string
      task_title: string
      current_assignee_role_ids: string[]
      current_assignee_role_names: string[]
      target_assignee_role_ids: string[]
      target_assignee_role_names: string[]
      reason: string
    }
  | {
      type: 'task.delete'
      task_id: string
      task_title: string
      reason: string
    }
  | {
      type: 'task.create'
      title: string
      description: string | null
      scope: 'class' | 'class_representative'
      priority: 'low' | 'medium' | 'high' | 'urgent'
      due_at: string | null
      reason: string
    }
  | {
      type: 'task.status.update'
      task_id: string
      task_title: string
      current_status: string
      target_status: string
      reason: string
    }
  | {
      type: 'task.priority.update'
      task_id: string
      task_title: string
      current_priority: 'low' | 'medium' | 'high' | 'urgent'
      target_priority: 'low' | 'medium' | 'high' | 'urgent'
      reason: string
    }
  | {
      type: 'task.deadline.update'
      task_id: string
      task_title: string
      current_due_at: string | null
      target_due_at: string | null
      reason: string
    }
  | {
      type: 'task.assignees.update'
      task_id: string
      task_title: string
      current_assignee_user_ids: string[]
      target_assignee_user_ids: string[]
      target_assignee_names: string[]
      reason: string
    }
  | {
      type: 'news.create'
      title: string
      detail: string
      author: string | null
      is_important: boolean
      reason: string
    }
  | {
      type: 'calendar.event.create'
      title: string
      starts_at: string
      ends_at: string | null
      is_all_day: boolean
      location: string | null
      description: string | null
      category_id: string | null
      reason: string
    }

interface AiMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  created_at?: string
  operation_proposal?: AiOperationProposal | null
  operation_created?: boolean
  operation_id?: string
  operation_status?: AiOperation['status']
  memory_conflict_proposal?: AiMemoryConflictProposal | null
}

interface AiMemoryConflictProposal {
  memory_id: string
  existing_content: string
  proposed_content: string
  expected_updated_at: string
  reason: string
}

interface AiMemory {
  id: string
  content: string
  category: 'preference' | 'project_context' | 'decision' | 'other'
  source_conversation_id: string | null
  source_message_id: string | null
  created_at: string
  updated_at: string
}

interface AiConversation {
  id: string
  title: string
  created_at: string
  updated_at: string
  last_message: string | null
}

interface AiSourceItem {
  id: string
  title: string
  href: string
}

interface AiSource {
  type: 'tasks' | 'calendar' | 'news' | 'minutes' | 'submissions' | 'accounting'
  label: string
  href: string
  count: number
  items?: AiSourceItem[]
  items_truncated?: boolean
}

interface AiRecommendationEvidence {
  id: string
  title: string
  href: string
  detail: string
}

interface AiRecommendation {
  id: string
  priority: 'high' | 'medium' | 'low'
  title: string
  reason: string
  evidence: string
  action: string
  source_types: AiSource['type'][]
  evidence_records?: AiRecommendationEvidence[]
  evidence_note?: string
}

interface AiTaskOption {
  id: string
  title: string
  status: string
}

interface AiAssigneeOption {
  id: string
  label: string
}

interface AiOperation {
  id: string
  type: 'task.create' | 'task.status.update' | 'task.assignees.update' | 'task.roles.update' | 'task.deadline.update' | 'task.priority.update' | 'task.delete' | 'calendar.event.create' | 'calendar.event.update' | 'calendar.event.delete' | 'calendar.attendance.update' | 'decision.create' | 'decision.update' | 'decision.delete' | 'survey.create' | 'survey.update' | 'survey.delete' | 'file.archive' | 'file.restore' | 'file.rename' | 'file.move' | 'minutes.create' | 'minutes.update' | 'minutes.delete' | 'submission.status.update' | 'news.create' | 'news.update' | 'news.delete' | 'script.create' | 'script.update' | 'script.delete' | 'script.block.update' | 'script.structure.create' | 'script.structure.update' | 'script.structure.delete' | 'accounting.receipt.create' | 'accounting.receipt.update' | 'accounting.receipt.delete' | 'accounting.reimbursement.update'
  task_id: string | null
  resource_id: string
  payload: Record<string, unknown>
  expected_state: Record<string, unknown>
  status: 'pending' | 'approved' | 'executed' | 'rejected' | 'expired' | 'failed'
  created_at: string
  expires_at: string
  source_message_id: string | null
  failure_reason: string | null
  is_mine?: boolean
  can_approve?: boolean
}

interface AiOperationEvent {
  id: string
  actor_id: string | null
  actor_name: string | null
  actor_nickname: string | null
  event_type: 'proposed' | 'approved' | 'executed' | 'rejected' | 'expired' | 'failed'
  details: Record<string, unknown>
  created_at: string
}

const { apiFetch } = useApi()
const conversations = ref<AiConversation[]>([])
const memories = ref<AiMemory[]>([])
const memoryEnabled = ref(true)
const memoryReferenceCount = ref(0)
const memoriesLoading = ref(false)
const memoryBusy = ref(false)
const memoryDraft = ref('')
const memorySourceMessageId = ref<string | null>(null)
const memoryCategory = ref<AiMemory['category']>('other')
const memoryError = ref('')
const editingMemory = ref<AiMemory | null>(null)
const memoryEditDialog = ref(false)
const memoryEditDraft = ref('')
const memoryEditCategory = ref<AiMemory['category']>('other')
const memoryCategoryOptions = [
  { title: '好み・回答設定', value: 'preference' },
  { title: 'プロジェクト情報', value: 'project_context' },
  { title: '決定事項', value: 'decision' },
  { title: 'その他', value: 'other' },
]

const activeConversationId = ref<string | null>(null)
const messages = ref<AiMessage[]>([])
const highlightedMessageId = ref<string | null>(null)
const sources = ref<AiSource[]>([])
const recommendations = ref<AiRecommendation[]>([])

function sourcesForRecommendation(recommendation: AiRecommendation): AiSource[] {
  return sources.value.filter(source => recommendation.source_types.includes(source.type))
}
const draft = ref('')
const voiceInputChecked = ref(false)
const voiceInputSupported = ref(false)
const voiceOutputSupported = ref(false)
const isListening = ref(false)
const speakingMessageId = ref<string | null>(null)
let speechRecognition: SpeechRecognitionLike | null = null
const loading = ref(false)
const errorMessage = ref('')
const messageContainer = ref<HTMLElement | null>(null)
const deleteDialog = ref(false)
const deleting = ref(false)
const conversationToDelete = ref<AiConversation | null>(null)
const tasks = ref<AiTaskOption[]>([])
const assignableUsers = ref<AiAssigneeOption[]>([])
const operations = ref<AiOperation[]>([])
const operationEvents = ref<Record<string, AiOperationEvent[]>>({})
const operationEventsLoading = ref<Record<string, boolean>>({})
const expandedOperationId = ref<string | null>(null)
const operationTaskId = ref<string | null>(null)
const operationTargetStatus = ref('in_progress')
const operationType = ref<'task.status.update' | 'task.assignees.update' | 'task.deadline.update' | 'task.delete'>('task.status.update')
const operationDueAt = ref('')
const operationAssigneeUserIds = ref<string[]>([])
const tasksLoading = ref(false)
const assigneesLoading = ref(false)
const operationsLoading = ref(false)
const creatingOperation = ref(false)
const operationBusy = ref(false)
const operationError = ref('')
const approveOperationDialog = ref(false)
const selectedOperation = ref<AiOperation | null>(null)

const taskOptions = computed(() => tasks.value.map(task => ({
  id: task.id,
  label: `${task.title} · ${statusLabel(task.status)}`,
})))
const taskStatusOptions = [
  { title: '未着手', value: 'todo' },
  { title: '進行中', value: 'in_progress' },
  { title: '確認待ち', value: 'review' },
  { title: '完了', value: 'done' },
]
const operationTypeOptions = [
  { title: '進捗を変更', value: 'task.status.update' },
  { title: '担当者を変更', value: 'task.assignees.update' },
  { title: '期限を変更', value: 'task.deadline.update' },
  { title: 'タスクを削除', value: 'task.delete' },
]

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

function statusLabel(status: string) {
  return ({
    todo: '未着手',
    in_progress: '進行中',
    review: '確認待ち',
    done: '完了',
  } as Record<string, string>)[status] ?? status
}

function operationStatusLabel(status: AiOperation['status']) {
  return ({
    pending: '承認待ち',
    approved: '承認済み・実行待ち',
    executed: '実行済み',
    rejected: '却下',
    expired: '期限切れ',
    failed: '実行失敗',
  })[status]
}

function taskTitle(taskId: string) {
  return tasks.value.find(task => task.id === taskId)?.title ?? `タスク（${taskId.slice(0, 8)}）`
}

function operationTitle(operation: AiOperation) {
  if (operation.type === 'file.rename' || operation.type === 'file.move') return typeof operation.expected_state.original_name === 'string' ? operation.expected_state.original_name : 'ファイル'
  if (operation.type === 'file.archive' || operation.type === 'file.restore') return typeof operation.expected_state.original_name === 'string' ? operation.expected_state.original_name : 'ファイル'
  if (operation.type === 'survey.update') return typeof operation.expected_state.title === 'string' ? operation.expected_state.title : 'アンケート'
  if (operation.type === 'survey.delete') return typeof operation.expected_state.title === 'string' ? operation.expected_state.title : 'アンケート'
  if (operation.type === 'survey.create') return typeof operation.payload.title === 'string' ? operation.payload.title : 'アンケート'
  if (operation.type === 'decision.create' || operation.type === 'decision.update') return typeof operation.payload.title === 'string' ? operation.payload.title : '意思決定'
  if (operation.type === 'decision.delete') return typeof operation.expected_state.title === 'string' ? operation.expected_state.title : '意思決定'
  if (operation.type === 'accounting.receipt.create' || operation.type === 'accounting.receipt.update') return typeof operation.payload.store_name === 'string' ? operation.payload.store_name : '購入記録'
  if (operation.type === 'accounting.receipt.delete') return typeof operation.expected_state.store_name === 'string' ? operation.expected_state.store_name : '購入記録'
  if (operation.type === 'accounting.reimbursement.update') return typeof operation.expected_state.store_name === 'string' ? operation.expected_state.store_name : '立替精算'
  if (operation.type === 'minutes.update') return typeof operation.payload.title === 'string' ? operation.payload.title : '議事録'
  if (operation.type === 'minutes.delete') return typeof operation.expected_state.title === 'string' ? operation.expected_state.title : '議事録'
  if (operation.type === 'script.structure.create' || operation.type === 'script.structure.update') return typeof operation.payload.title === 'string' ? operation.payload.title : '台本構成'
  if (operation.type === 'script.structure.delete') return typeof operation.expected_state.name === 'string' ? operation.expected_state.name : '台本構成'
  if (operation.type === 'script.block.update') return '台本ブロック'
  if (operation.type === 'script.create' || operation.type === 'script.update') return typeof operation.payload.title === 'string' ? operation.payload.title : '台本'
  if (operation.type === 'script.delete') return typeof operation.expected_state.title === 'string' ? operation.expected_state.title : '台本'
  if (operation.type === 'news.update') return typeof operation.payload.title === 'string' ? operation.payload.title : 'お知らせ'
  if (operation.type === 'news.delete') return typeof operation.expected_state.title === 'string' ? operation.expected_state.title : 'お知らせ'
  if (operation.type === 'submission.status.update') return typeof operation.expected_state.title === 'string' ? operation.expected_state.title : '提出物'
  if (operation.type === 'minutes.create') return typeof operation.payload.title === 'string' ? operation.payload.title : '議事録'
  if (operation.type === 'calendar.attendance.update') return typeof operation.expected_state.event_title === 'string' ? operation.expected_state.event_title : '予定'
  if (operation.type === 'calendar.event.update') return typeof operation.payload.title === 'string' ? operation.payload.title : '予定'
  if (operation.type === 'calendar.event.delete') return typeof operation.expected_state.title === 'string' ? operation.expected_state.title : '予定'
  if (operation.type === 'calendar.event.create') {
    return typeof operation.payload.title === 'string' ? operation.payload.title : '新しい予定'
  }
  if (operation.type === 'news.create') {
    return typeof operation.payload.title === 'string' ? operation.payload.title : '新しいお知らせ'
  }
  if (operation.type === 'task.create') {
    return typeof operation.payload.title === 'string' ? operation.payload.title : '新しいタスク'
  }
  return operation.task_id ? taskTitle(operation.task_id) : '対象'
}

function assigneeNames(ids: unknown) {
  if (!Array.isArray(ids)) return '未設定'
  if (!ids.length) return '未設定'
  return ids.map(id => assignableUsers.value.find(user => user.id === id)?.label ?? String(id).slice(0, 8)).join('、')
}

function priorityLabel(value: string) {
  return ({ low: '低', medium: '中', high: '高', urgent: '最優先' } as Record<string, string>)[value] ?? value
}

function deadlineLabel(value: unknown) {
  if (typeof value !== 'string' || !value) return '期限なし'
  try {
    return jstDateKey(value)
  } catch {
    return value.slice(0, 10)
  }
}

function proposalSummary(proposal: AiOperationProposal) {
  if (proposal.type === 'decision.update') return '意思決定の内容を変更します。'
  if (proposal.type === 'decision.delete') return '意思決定を削除します。関連リンクも解除される可能性があります。削除後は元に戻せません。'
  if (proposal.type === 'file.move') return `「${proposal.file_name}」を「${proposal.folder_name}」フォルダへ移動します。`
  if (proposal.type === 'file.rename') return `ファイル名を「${proposal.file_name}」から「${proposal.target_name}」に変更します。拡張子は維持されます。`
  if (proposal.type === 'file.archive') return '添付・関連付けのないファイルをアーカイブします。ファイル本体は削除されません。'
  if (proposal.type === 'file.restore') return 'アーカイブ済みファイルを復元します。'
  if (proposal.type === 'survey.update') return `アンケート「${proposal.survey_title}」を更新します。変更後のタイトル：${proposal.target_title}。匿名回答：${proposal.target_is_anonymous ? '有効' : '無効'}。`
  if (proposal.type === 'survey.delete') return '未公開の下書きアンケートを削除します。回答済み・公開済みのアンケートは対象外です。'
  if (proposal.type === 'survey.create') return 'アンケートを下書きとして作成します。公開はされません。'
  if (proposal.type === 'decision.create') return '意思決定を登録します。決定日：' + new Date(proposal.decided_at).toLocaleString('ja-JP')
  if (proposal.type === 'minutes.update') return '議事録の内容を変更します。'
  if (proposal.type === 'minutes.delete') return 'この議事録を削除します。削除後は元に戻せません。'
  if (proposal.type === 'script.structure.create') return (proposal.entity_type === 'act' ? '章' : proposal.entity_type === 'scene' ? 'シーン' : proposal.entity_type === 'character' ? '登場人物' : '配役') + '「' + proposal.entity_name + '」を追加します。'
  if (proposal.type === 'script.structure.update') return (proposal.entity_type === 'act' ? '章' : proposal.entity_type === 'scene' ? 'シーン' : proposal.entity_type === 'character' ? '登場人物' : '配役') + '「' + proposal.current_name + '」を「' + proposal.target_name + '」に変更します。'
  if (proposal.type === 'script.structure.delete') return (proposal.entity_type === 'act' ? '章' : proposal.entity_type === 'scene' ? 'シーン' : proposal.entity_type === 'character' ? '登場人物' : '配役') + '「' + proposal.entity_name + '」を削除します。配下のデータや割当も削除される可能性があります。'
  if (proposal.type === 'script.block.update') return '台本ブロックの内容を変更します。'
  if (proposal.type === 'script.create') return '台本を新規作成します。'
  if (proposal.type === 'script.update') return '台本のタイトル・説明を変更します。'
  if (proposal.type === 'script.delete') return 'この台本を削除します。関連する章・シーン・配役なども削除される可能性があります。'
  if (proposal.type === 'accounting.receipt.delete') return '購入記録を削除します。削除後は元に戻せません。'
  if (proposal.type === 'accounting.receipt.update') return '購入記録の内容・明細を更新します。'
  if (proposal.type === 'accounting.reimbursement.update') return proposal.amount.toLocaleString('ja-JP') + '円 · ' + (proposal.target_status === 'paid' ? '支払済み' : '取消')
  if (proposal.type === 'accounting.receipt.create') return proposal.purchased_at + ' · ' + proposal.items.length + '点 · ' + (proposal.payment_method === 'advance' ? '立替払い（本人）' : '予算払い')
  if (proposal.type === 'minutes.update') {
    const changes: string[] = []
    if (proposal.current_title !== proposal.target_title) changes.push('タイトル')
    if (proposal.current_meeting_at !== proposal.target_meeting_at) changes.push('会議日時')
    if (proposal.current_location !== proposal.target_location) changes.push('場所')
    if (proposal.current_attendees !== proposal.target_attendees) changes.push('出席者')
    if (proposal.current_absentees !== proposal.target_absentees) changes.push('欠席者')
    if (proposal.current_agenda !== proposal.target_agenda) changes.push('議題')
    if (proposal.current_discussion !== proposal.target_discussion) changes.push('議論内容')
    if (proposal.current_decisions !== proposal.target_decisions) changes.push('決定事項')
    if (proposal.current_next_meeting_at !== proposal.target_next_meeting_at) changes.push('次回日時')
    return '議事録の変更項目：' + changes.join('・')
  }
  if (proposal.type === 'news.update') {
    const changes: string[] = []
    if (proposal.current_title !== proposal.target_title) changes.push('タイトル')
    if (proposal.current_detail !== proposal.target_detail) changes.push('本文')
    if (proposal.current_author !== proposal.target_author) changes.push('作成者')
    if (proposal.current_is_important !== proposal.target_is_important) changes.push('重要度')
    return 'お知らせの変更項目：' + changes.join('・')
  }
  if (proposal.type === 'news.delete') return 'このお知らせを削除します。削除後は元に戻せません。'
  if (proposal.type === 'submission.status.update') {
    const labels: Record<string, string> = { ready_to_submit: '提出待ち', start_review: '確認開始', request_changes: '修正依頼', complete: '完了', cancel: '取消' }
    const statuses: Record<string, string> = { preparing: '準備中', ready_to_submit: '提出待ち', submitted: '提出済み', under_review: '確認中', changes_requested: '修正依頼', resubmitted: '再提出', completed: '完了', cancelled: '取消' }
    return `提出物の状態：${statuses[proposal.current_status] ?? proposal.current_status} → ${labels[proposal.action]}${proposal.note ? ' · ' + proposal.note : ''}`
  }
  if (proposal.type === 'minutes.create') return '議事録を新規作成します。会議日時：' + new Date(proposal.meeting_at).toLocaleString('ja-JP')
  if (proposal.type === 'task.roles.update') {
    return `担当ロール：${proposal.current_assignee_role_names.join('・') || '未設定'} → ${proposal.target_assignee_role_names.join('・')}`
  }
  if (proposal.type === 'calendar.attendance.update') {
    const labels: Record<string, string> = { attending: '参加', not_attending: '不参加', undecided: '未定' }
    return `自分の出欠：${labels[proposal.current_status ?? ''] ?? '未回答'} → ${labels[proposal.target_status]}`
  }
  if (proposal.type === 'calendar.event.update') {
    const changes: string[] = []
    if (proposal.current_title !== proposal.target_title) changes.push('タイトル')
    if (proposal.current_starts_at !== proposal.target_starts_at) changes.push('開始日時')
    if (proposal.current_ends_at !== proposal.target_ends_at) changes.push('終了日時')
    if (proposal.current_is_all_day !== proposal.target_is_all_day) changes.push('終日設定')
    if (proposal.current_location !== proposal.target_location) changes.push('場所')
    if (proposal.current_description !== proposal.target_description) changes.push('説明')
    return '変更項目：' + changes.join('・')
  }
  if (proposal.type === 'calendar.event.delete') return 'この予定を削除します。削除後は元に戻せません。'
  if (proposal.type === 'task.delete') return 'このタスクを削除します。削除後は元に戻せません。'
  if (proposal.type === 'news.create') {
    return `${proposal.is_important ? '重要' : '通常'} · 投稿者：${proposal.author || '自分のプロフィール名'}`
  }
  if (proposal.type === 'task.create') {
    return `${proposal.scope === 'class_representative' ? '代表者向け' : 'クラス全体'} · 優先度：${priorityLabel(proposal.priority)} · 期限：${deadlineLabel(proposal.due_at)}`
  }
  if (proposal.type === 'calendar.event.create') {
    const start = new Date(proposal.starts_at).toLocaleString('ja-JP')
    const end = proposal.ends_at ? new Date(proposal.ends_at).toLocaleString('ja-JP') : '終了時刻未設定'
    return start + ' ～ ' + end + (proposal.is_all_day ? '（終日）' : '') + (proposal.location ? ' · ' + proposal.location : '')
  }
  if (proposal.type === 'task.status.update') {
    return `${statusLabel(proposal.current_status)} → ${statusLabel(proposal.target_status)}`
  }
  if (proposal.type === 'task.priority.update') {
    return `優先度：${priorityLabel(proposal.current_priority)} → ${priorityLabel(proposal.target_priority)}`
  }
  if (proposal.type === 'task.deadline.update') {
    return `期限：${deadlineLabel(proposal.current_due_at)} → ${deadlineLabel(proposal.target_due_at)}`
  }
  return `担当者：${assigneeNames(proposal.current_assignee_user_ids)} → ${proposal.target_assignee_names.join('、')}`
}

function operationSummary(operation: AiOperation) {
  if (operation.type === 'file.move') return 'ファイルをフォルダへ移動'
  if (operation.type === 'file.rename') return 'ファイル名を変更'
  if (operation.type === 'file.archive') return 'ファイルをアーカイブ'
  if (operation.type === 'file.restore') return 'ファイルを復元'
  if (operation.type === 'survey.update') return 'アンケートを更新'
  if (operation.type === 'survey.delete') return 'アンケート下書きを削除'
  if (operation.type === 'survey.create') return 'アンケートを下書き作成'
  if (operation.type === 'decision.create') return '意思決定を新規登録'
  if (operation.type === 'decision.update') return '意思決定を更新'
  if (operation.type === 'decision.delete') return '意思決定を削除'
  if (operation.type === 'script.structure.create') return '台本の章・シーン・配役を追加'
  if (operation.type === 'script.structure.update') return '台本の章・シーン・配役を更新'
  if (operation.type === 'script.structure.delete') return '台本の章・シーン・配役を削除'
  if (operation.type === 'script.block.update') return '台本の台詞・演出ブロックを更新'
  if (operation.type === 'script.create') return '台本を新規作成'
  if (operation.type === 'script.update') return '台本のタイトル・説明を更新'
  if (operation.type === 'script.delete') return '台本を削除'
  if (operation.type === 'minutes.update') return '議事録を更新'
  if (operation.type === 'minutes.delete') return '議事録を削除'
  if (operation.type === 'accounting.receipt.delete') return '購入記録を削除'
  if (operation.type === 'accounting.receipt.update') return '購入記録の内容・明細を更新'
  if (operation.type === 'accounting.receipt.create') return '購入記録を新規作成 · ' + String(operation.payload.purchased_at ?? '')
  if (operation.type === 'accounting.reimbursement.update') return '立替精算を' + (operation.payload.status === 'paid' ? '支払済み' : '取消') + 'に変更'
  if (operation.type === 'news.update') return 'お知らせを更新'
  if (operation.type === 'news.delete') return 'お知らせを削除'
  if (operation.type === 'submission.status.update') {
    const labels: Record<string, string> = { ready_to_submit: '提出待ち', start_review: '確認開始', request_changes: '修正依頼', complete: '完了', cancel: '取消' }
    return `提出物の状態を${labels[String(operation.payload.action)] ?? '変更'}`
  }
  if (operation.type === 'minutes.create') return '議事録を新規作成 · ' + String(operation.payload.meeting_at ?? '')
  if (operation.type === 'task.roles.update') {
    const current = Array.isArray(operation.expected_state.assignee_role_names) ? operation.expected_state.assignee_role_names.join('・') : '未設定'
    const target = Array.isArray(operation.payload.assignee_role_names) ? operation.payload.assignee_role_names.join('・') : '未設定'
    return `担当ロール：${current || '未設定'} → ${target || '未設定'}`
  }
  if (operation.type === 'calendar.attendance.update') {
    const labels: Record<string, string> = { attending: '参加', not_attending: '不参加', undecided: '未定' }
    return `自分の出欠：${labels[String(operation.expected_state.status ?? '')] ?? '未回答'} → ${labels[String(operation.payload.status ?? '')] ?? '未設定'}`
  }
  if (operation.type === 'calendar.event.update') {
    const before = operation.expected_state
    const after = operation.payload
    const changes: string[] = []
    if (before.title !== after.title) changes.push('タイトル')
    if (before.starts_at !== after.starts_at) changes.push('開始日時')
    if (before.ends_at !== after.ends_at) changes.push('終了日時')
    if (before.is_all_day !== after.is_all_day) changes.push('終日設定')
    if (before.location !== after.location) changes.push('場所')
    if (before.description !== after.description) changes.push('説明')
    return '変更項目：' + changes.join('・')
  }
  if (operation.type === 'calendar.event.delete') return 'この予定を削除します。削除後は元に戻せません。'
  if (operation.type === 'task.delete') return 'このタスクを削除します。削除後は元に戻せません。'
  if (operation.type === 'news.create') {
    return `${operation.payload.is_important === 1 ? '重要' : '通常'} · 投稿者：${String(operation.payload.author ?? '')}`
  }
  if (operation.type === 'task.create') {
    const scope = operation.payload.scope === 'class_representative' ? '代表者向け' : 'クラス全体'
    return `${scope} · 優先度：${priorityLabel(String(operation.payload.priority ?? 'medium'))} · 期限：${deadlineLabel(operation.payload.due_at)}`
  }
  if (operation.type === 'calendar.event.create') {
    const start = typeof operation.payload.starts_at === 'string' ? new Date(operation.payload.starts_at).toLocaleString('ja-JP') : ''
    const end = typeof operation.payload.ends_at === 'string' ? new Date(operation.payload.ends_at).toLocaleString('ja-JP') : '終了時刻未設定'
    const location = typeof operation.payload.location === 'string' ? ' · ' + operation.payload.location : ''
    return start + ' ～ ' + end + location
  }
  if (operation.type === 'task.status.update') {
    return `${statusLabel(String(operation.expected_state.status))} → ${statusLabel(String(operation.payload.status))}`
  }
  if (operation.type === 'task.priority.update') {
    return `優先度：${priorityLabel(String(operation.expected_state.priority))} → ${priorityLabel(String(operation.payload.priority))}`
  }
  if (operation.type === 'task.deadline.update') {
    return `期限：${deadlineLabel(operation.expected_state.due_at)} → ${deadlineLabel(operation.payload.due_at)}`
  }
  return `担当者：${assigneeNames(operation.expected_state.assignee_user_ids)} → ${assigneeNames(operation.payload.assignee_user_ids)}`
}

function formatOperationExpiry(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('ja-JP')
}

function operationEventLabel(type: AiOperationEvent['event_type']) {
  return ({
    proposed: '操作提案を作成',
    approved: '承認',
    executed: '変更を実行',
    rejected: '提案を却下',
    expired: '承認期限切れ',
    failed: '実行失敗',
  })[type]
}

function operationEventColor(type: AiOperationEvent['event_type']) {
  return ({
    proposed: 'info',
    approved: 'primary',
    executed: 'success',
    rejected: 'secondary',
    expired: 'warning',
    failed: 'error',
  })[type]
}

function operationEventDetail(event: AiOperationEvent) {
  const details = event.details
  if (typeof details.event_title === 'string') {
    if (details.action === 'delete') return details.event_title + ' · 予定を削除'
    if (typeof details.from_status === 'string' || typeof details.to_status === 'string') {
      return details.event_title + ' · 出欠：' + String(details.from_status ?? '未回答') + ' → ' + String(details.to_status ?? '')
    }
    if (typeof details.before === 'object' && details.before !== null && typeof details.after === 'object' && details.after !== null) {
      const before = details.before as Record<string, unknown>
      const after = details.after as Record<string, unknown>
      return details.event_title + ' · ' + String(before.starts_at ?? '') + ' → ' + String(after.starts_at ?? '')
    }
  }
  if (typeof details.news_title === 'string' && typeof details.action === 'string') {
    return details.news_title + ' · ' + (details.action === 'news.delete' ? 'お知らせを削除' : 'お知らせを更新')
  }
  if (typeof details.submission_title === 'string' && typeof details.action === 'string') {
    const actions: Record<string, string> = { ready_to_submit: '提出待ち', start_review: '確認開始', request_changes: '修正依頼', complete: '完了', cancel: '取消' }
    return details.submission_title + ' · ' + String(details.from_status ?? '') + ' → ' + (actions[details.action] ?? details.action)
  }
  if (typeof details.title === 'string' && typeof details.meeting_at === 'string') return details.title + ' · ' + details.meeting_at
  if (typeof details.task_title === 'string' && details.action === 'delete') return details.task_title + ' · タスクを削除'
  if (typeof details.task_title === 'string' && Array.isArray(details.to_assignee_role_names)) {
    const from = Array.isArray(details.from_assignee_role_names) ? details.from_assignee_role_names.join('・') : '未設定'
    const to = details.to_assignee_role_names.join('・') || '未設定'
    return details.task_title + ' · 担当ロール：' + from + ' → ' + to
  }
  if (event.event_type === 'proposed' || event.event_type === 'executed') {
    if (typeof details.title === 'string' && typeof details.starts_at === 'string') {
      const start = new Date(details.starts_at).toLocaleString('ja-JP')
      const end = typeof details.ends_at === 'string' ? new Date(details.ends_at).toLocaleString('ja-JP') : '終了時刻未設定'
      return details.title + ' · ' + start + ' ～ ' + end
    }
    if (typeof details.from_status === 'string' && typeof details.to_status === 'string') {
      return `${statusLabel(details.from_status)} → ${statusLabel(details.to_status)}`
    }
    if ('from_due_at' in details || 'to_due_at' in details) {
      return `期限：${deadlineLabel(details.from_due_at)} → ${deadlineLabel(details.to_due_at)}`
    }
    if (Array.isArray(details.from_assignee_user_ids) || Array.isArray(details.to_assignee_user_ids)) {
      return `担当者：${assigneeNames(details.from_assignee_user_ids)} → ${assigneeNames(details.to_assignee_user_ids)}`
    }
  }
  if (event.event_type === 'failed' && typeof details.reason === 'string') return details.reason
  return ''
}

async function loadOperationEvents(operationId: string) {
  operationEventsLoading.value[operationId] = true
  try {
    const response = await apiFetch<{ events: AiOperationEvent[] }>(`/api/ai/operations/${operationId}/events`)
    operationEvents.value[operationId] = response.events
  } catch {
    operationError.value = '操作履歴を取得できませんでした。'
  } finally {
    operationEventsLoading.value[operationId] = false
  }
}

async function toggleOperationEvents(operation: AiOperation) {
  if (expandedOperationId.value === operation.id) {
    expandedOperationId.value = null
    return
  }
  expandedOperationId.value = operation.id
  if (!operationEvents.value[operation.id]) await loadOperationEvents(operation.id)
}

async function refreshOperationEvents(operationId: string) {
  delete operationEvents.value[operationId]
  if (expandedOperationId.value === operationId) await loadOperationEvents(operationId)
}

async function loadTasks() {
  tasksLoading.value = true
  try {
    const response = await apiFetch<{ tasks: AiTaskOption[] }>('/api/tasks')
    tasks.value = response.tasks
  } catch {
    tasks.value = []
  } finally {
    tasksLoading.value = false
  }
}

async function loadAssignableUsers() {
  assigneesLoading.value = true
  try {
    const response = await apiFetch<{ users: Array<{ id: string; name: string; nickname: string | null }> }>('/api/tasks/assignment-users')
    assignableUsers.value = response.users.map(user => ({
      id: user.id,
      label: user.nickname ? `${user.name}（${user.nickname}）` : user.name,
    }))
  } catch {
    assignableUsers.value = []
  } finally {
    assigneesLoading.value = false
  }
}

async function loadOperations() {
  operationsLoading.value = true
  try {
    const response = await apiFetch<{ operations: AiOperation[] }>('/api/ai/operations')
    operations.value = response.operations
    syncMessageOperationStatuses()
  } catch {
    operationError.value = '操作履歴を読み込めませんでした。対象操作の権限を確認してください。'
  } finally {
    operationsLoading.value = false
  }
}

function operationForMessage(message: AiMessage) {
  if (!message.operation_id) return null
  return operations.value.find(operation => operation.id === message.operation_id) ?? null
}

function syncMessageOperationStatuses() {
  for (const message of messages.value) {
    if (message.operation_proposal && !message.operation_id) {
      const linkedOperation = operations.value.find(operation => operation.source_message_id === message.id)
      if (linkedOperation) {
        message.operation_id = linkedOperation.id
        message.operation_created = true
      }
    }
    if (!message.operation_id) continue
    const operation = operationForMessage(message)
    if (operation) message.operation_status = operation.status
  }
}

function requestApproveMessage(message: AiMessage) {
  const operation = operationForMessage(message)
  if (operation) requestApproveOperation(operation)
}

async function rejectOperationFromMessage(message: AiMessage) {
  const operation = operationForMessage(message)
  if (operation) await rejectOperation(operation)
}

async function createOperationFromMessage(message: AiMessage) {
  const proposal = message.operation_proposal
  if (!proposal || creatingOperation.value || message.operation_created) return
  creatingOperation.value = true
  operationError.value = ''
  try {
    const response = await apiFetch<{ operation: { id: string; status: AiOperation['status'] } }>('/api/ai/operations', {
      method: 'POST',
      body: {
        type: proposal.type,
        ...(proposal.type === 'file.move' ? {
          file_id: proposal.file_id,
          folder_id: proposal.folder_id,
        } : proposal.type === 'file.rename' ? {
          file_id: proposal.file_id,
          target_name: proposal.target_name,
        } : proposal.type === 'file.archive' || proposal.type === 'file.restore' ? {
          file_id: proposal.file_id,
        } : proposal.type === 'survey.update' ? {
          survey_id: proposal.survey_id,
          target_title: proposal.target_title,
          target_description: proposal.target_description,
          target_is_anonymous: proposal.target_is_anonymous,
          target_starts_at: proposal.target_starts_at,
          target_deadline_at: proposal.target_deadline_at,
        } : proposal.type === 'survey.delete' ? {
          survey_id: proposal.survey_id,
        } : proposal.type === 'survey.create' ? {
          title: proposal.title,
          description: proposal.description,
          response_type: proposal.response_type,
          is_anonymous: proposal.is_anonymous,
          starts_at: proposal.starts_at,
          deadline_at: proposal.deadline_at,
          options: proposal.options,
        } : proposal.type === 'decision.update' ? {
          decision_id: proposal.decision_id,
          title: proposal.target_title,
          content: proposal.target_content,
          rationale: proposal.target_rationale,
          decided_at: proposal.target_decided_at,
          decision_maker: proposal.target_decision_maker,
          meeting_name: proposal.target_meeting_name,
          minute_id: proposal.target_minute_id,
          survey_id: proposal.target_survey_id,
          task_ids: proposal.target_task_ids,
          file_ids: proposal.target_file_ids,
        } : proposal.type === 'decision.delete' ? {
          decision_id: proposal.decision_id,
        } : proposal.type === 'decision.create' ? {
          title: proposal.title,
          content: proposal.content,
          rationale: proposal.rationale,
          decided_at: proposal.decided_at,
          decision_maker: proposal.decision_maker,
          meeting_name: proposal.meeting_name,
        } : proposal.type === 'script.structure.create' ? {
          script_id: proposal.script_id,
          entity_type: proposal.entity_type,
          parent_id: proposal.parent_id,
          title: proposal.entity_name,
          user_id: proposal.user_id,
          description: proposal.description,
        } : proposal.type === 'script.structure.update' ? {
          script_id: proposal.script_id,
          entity_type: proposal.entity_type,
          entity_id: proposal.entity_id,
          title: proposal.target_name,
          user_id: proposal.target_user_id,
          description: proposal.target_description,
        } : proposal.type === 'script.structure.delete' ? {
          script_id: proposal.script_id,
          entity_type: proposal.entity_type,
          entity_id: proposal.entity_id,
        } : proposal.type === 'accounting.receipt.update' ? {
          receipt_id: proposal.receipt_id,
          purchased_at: proposal.purchased_at,
          store_name: proposal.target_store_name,
          description: proposal.description,
          items: proposal.items,
        } : proposal.type === 'accounting.reimbursement.update' ? {
          reimbursement_id: proposal.reimbursement_id,
          status: proposal.target_status,
          note: proposal.note,
        } : proposal.type === 'accounting.receipt.create' ? {
          purchased_at: proposal.purchased_at,
          store_name: proposal.store_name,
          payment_method: proposal.payment_method,
          description: proposal.description,
          items: proposal.items,
        } : proposal.type === 'minutes.update' ? {
          minute_id: proposal.minute_id,
          title: proposal.target_title,
          meeting_at: proposal.target_meeting_at,
          location: proposal.target_location,
          attendees: proposal.target_attendees,
          absentees: proposal.target_absentees,
          agenda: proposal.target_agenda,
          discussion: proposal.target_discussion,
          decisions: proposal.target_decisions,
          next_meeting_at: proposal.target_next_meeting_at,
        } : proposal.type === 'minutes.delete' ? {
          minute_id: proposal.minute_id,
        } : proposal.type === 'script.block.update' ? {
          script_id: proposal.script_id,
          scene_id: proposal.scene_id,
          block_id: proposal.block_id,
          content: proposal.target_content,
        } : proposal.type === 'script.create' ? {
          title: proposal.title,
          description: proposal.description,
        } : proposal.type === 'script.update' ? {
          script_id: proposal.script_id,
          title: proposal.target_title,
          description: proposal.target_description,
        } : proposal.type === 'script.delete' ? {
          script_id: proposal.script_id,
        } : proposal.type === 'news.update' ? {
          news_id: proposal.news_id,
          title: proposal.target_title,
          detail: proposal.target_detail,
          author: proposal.target_author,
          is_important: proposal.target_is_important,
        } : proposal.type === 'news.delete' ? {
          news_id: proposal.news_id,
        } : proposal.type === 'submission.status.update' ? {
          submission_id: proposal.submission_id,
          action: proposal.action,
          note: proposal.note,
        } : proposal.type === 'minutes.create' ? {
          title: proposal.title,
          meeting_at: proposal.meeting_at,
          location: proposal.location,
          attendees: proposal.attendees,
          absentees: proposal.absentees,
          agenda: proposal.agenda,
          discussion: proposal.discussion,
          decisions: proposal.decisions,
          next_meeting_at: proposal.next_meeting_at,
        } : proposal.type === 'calendar.attendance.update' ? {
          event_id: proposal.event_id,
          status: proposal.target_status,
        } : proposal.type === 'calendar.event.update' ? {
          event_id: proposal.event_id,
          title: proposal.target_title,
          starts_at: proposal.target_starts_at,
          ends_at: proposal.target_ends_at,
          is_all_day: proposal.target_is_all_day,
          description: proposal.target_description,
          location: proposal.target_location,
        } : proposal.type === 'calendar.event.delete' ? {
          event_id: proposal.event_id,
        } : proposal.type === 'calendar.event.create' ? {
          title: proposal.title,
          starts_at: proposal.starts_at,
          ends_at: proposal.ends_at,
          is_all_day: proposal.is_all_day,
          location: proposal.location,
          description: proposal.description,
          category_id: proposal.category_id,
        } : proposal.type === 'news.create' ? {
          title: proposal.title,
          detail: proposal.detail,
          author: proposal.author,
          is_important: proposal.is_important,
        } : proposal.type === 'task.create' ? {
          title: proposal.title,
          description: proposal.description,
          scope: proposal.scope,
          priority: proposal.priority,
          due_at: proposal.due_at,
        } : {
          task_id: proposal.task_id,
          ...(proposal.type === 'task.status.update' ? { status: proposal.target_status } : {}),
          ...(proposal.type === 'task.deadline.update' ? { due_at: proposal.target_due_at } : {}),
          ...(proposal.type === 'task.priority.update' ? { priority: proposal.target_priority } : {}),
          ...(proposal.type === 'task.assignees.update' ? { assignee_user_ids: proposal.target_assignee_user_ids } : {}),
          ...(proposal.type === 'task.roles.update' ? { assignee_role_ids: proposal.target_assignee_role_ids } : {}),
        }),
        source_message_id: message.id,
      },
    })
    message.operation_id = response.operation.id
    message.operation_status = response.operation.status
    message.operation_created = true
    await loadOperations()
  } catch (error: unknown) {
    operationError.value = error instanceof Error ? error.message : 'AIの操作提案を作成できませんでした。'
  } finally {
    creatingOperation.value = false
  }
}

async function createOperation() {
  if (!operationTaskId.value || creatingOperation.value) return
  if (operationType.value === 'task.assignees.update' && !operationAssigneeUserIds.value.length) {
    operationError.value = '変更後の担当者を1人以上選択してください。'
    return
  }
  if (operationType.value === 'task.deadline.update' && !operationDueAt.value) {
    operationError.value = '変更後の期限を選択してください。'
    return
  }
  creatingOperation.value = true
  operationError.value = ''
  try {
    const body: Record<string, unknown> = {
      type: operationType.value,
      task_id: operationTaskId.value,
    }
    if (operationType.value === 'task.status.update') body.status = operationTargetStatus.value
    if (operationType.value === 'task.deadline.update') body.due_at = operationDueAt.value
    if (operationType.value === 'task.assignees.update') body.assignee_user_ids = operationAssigneeUserIds.value
    await apiFetch('/api/ai/operations', { method: 'POST', body })
    await loadOperations()
  } catch (error: unknown) {
    operationError.value = error instanceof Error ? error.message : '操作の提案を作成できませんでした。'
  } finally {
    creatingOperation.value = false
  }
}

function requestApproveOperation(operation: AiOperation) {
  selectedOperation.value = operation
  approveOperationDialog.value = true
}

async function approveOperation() {
  const operation = selectedOperation.value
  if (!operation || operationBusy.value) return
  operationBusy.value = true
  operationError.value = ''
  try {
    await apiFetch(`/api/ai/operations/${operation.id}/approve`, { method: 'POST' })
    approveOperationDialog.value = false
    selectedOperation.value = null
    await Promise.all([loadOperations(), loadTasks()])
    await refreshOperationEvents(operation.id)
  } catch (error: unknown) {
    operationError.value = error instanceof Error ? error.message : '承認・実行に失敗しました。最新のタスク状態を確認してください。'
  } finally {
    operationBusy.value = false
  }
}

async function rejectOperation(operation: AiOperation) {
  if (operationBusy.value) return
  operationBusy.value = true
  operationError.value = ''
  try {
    await apiFetch(`/api/ai/operations/${operation.id}/reject`, { method: 'POST' })
    await loadOperations()
    await refreshOperationEvents(operation.id)
  } catch (error: unknown) {
    operationError.value = error instanceof Error ? error.message : '提案を却下できませんでした。'
  } finally {
    operationBusy.value = false
  }
}

async function approveMemoryConflict(message: AiMessage) {
  const proposal = message.memory_conflict_proposal
  if (!proposal || memoryBusy.value) return
  const memory = memories.value.find(item => item.id === proposal.memory_id)
  if (!memory) {
    memoryError.value = '対象の記憶が見つかりません。記憶一覧を更新してください。'
    await loadMemories()
    return
  }
  memoryBusy.value = true
  memoryError.value = ''
  try {
    const response = await apiFetch<{ memory: AiMemory }>('/api/ai/memories/' + proposal.memory_id, {
      method: 'PUT',
      body: {
        content: proposal.proposed_content,
        category: memory.category,
        expected_updated_at: proposal.expected_updated_at,
      },
    })
    memories.value = memories.value.map(item => item.id === response.memory.id ? response.memory : item)
    message.memory_conflict_proposal = null
  } catch (error: unknown) {
    const status = typeof error === 'object' && error !== null && 'statusCode' in error
      ? Number((error as { statusCode?: unknown }).statusCode)
      : 0
    memoryError.value = status === 409
      ? 'この記憶は別の操作で更新されています。最新の内容を確認してください。'
      : '記憶を更新できませんでした。'
    if (status === 409) await loadMemories()
  } finally {
    memoryBusy.value = false
  }
}

function dismissMemoryConflict(message: AiMessage) {
  message.memory_conflict_proposal = null
}

function memoryCategoryLabel(category: AiMemory['category']) {
  return memoryCategoryOptions.find(item => item.value === category)?.title ?? 'その他'
}

async function loadMemories() {
  memoriesLoading.value = true
  memoryError.value = ''
  try {
    const response = await apiFetch<{ memories: AiMemory[]; enabled?: boolean }>('/api/ai/memories')
    memories.value = response.memories
    memoryEnabled.value = response.enabled !== false
  } catch {
    memoryError.value = '保存した記憶を読み込めませんでした。'
  } finally {
    memoriesLoading.value = false
  }
}

function prepareMemoryFromMessage(message: AiMessage) {
  memoryDraft.value = message.content.slice(0, 500)
  memoryCategory.value = 'project_context'
  memorySourceMessageId.value = message.id
  memoryError.value = ''
}

async function saveMemory() {
  const content = memoryDraft.value.trim()
  if (!content || memoryBusy.value || memories.value.length >= 30) return
  memoryBusy.value = true
  memoryError.value = ''
  try {
    await apiFetch('/api/ai/memories', {
      method: 'POST',
      body: {
        content,
        category: memoryCategory.value,
        source_conversation_id: activeConversationId.value,
        source_message_id: memorySourceMessageId.value,
      },
    })
    memoryDraft.value = ''
    memorySourceMessageId.value = null
    await loadMemories()
  } catch (error: unknown) {
    memoryError.value = error instanceof Error ? error.message : '記憶を保存できませんでした。'
  } finally {
    memoryBusy.value = false
  }
}

function editMemory(memory: AiMemory) {
  editingMemory.value = memory
  memoryEditDraft.value = memory.content
  memoryEditCategory.value = memory.category
  memoryEditDialog.value = true
}

async function saveMemoryEdit() {
  const memory = editingMemory.value
  const content = memoryEditDraft.value.trim()
  if (!memory || !content || memoryBusy.value) return
  memoryBusy.value = true
  memoryError.value = ''
  try {
    await apiFetch('/api/ai/memories/' + memory.id, {
      method: 'PUT',
      body: { content, category: memoryEditCategory.value },
    })
    memoryEditDialog.value = false
    editingMemory.value = null
    await loadMemories()
  } catch (error: unknown) {
    memoryError.value = error instanceof Error ? error.message : '記憶を更新できませんでした。'
  } finally {
    memoryBusy.value = false
  }
}

async function setMemoryEnabled(value: boolean | null) {
  if (typeof value !== 'boolean' || memoryBusy.value) return
  const previous = memoryEnabled.value
  memoryEnabled.value = value
  memoryBusy.value = true
  memoryError.value = ''
  try {
    const response = await apiFetch<{ enabled: boolean }>('/api/ai/memories', {
      method: 'PUT',
      body: { enabled: value },
    })
    memoryEnabled.value = response.enabled
  } catch {
    memoryEnabled.value = previous
    memoryError.value = '記憶の利用設定を変更できませんでした。'
  } finally {
    memoryBusy.value = false
  }
}

async function deleteAllMemories() {
  if (memoryBusy.value || !memories.value.length) return
  if (!window.confirm('保存した記憶をすべて削除しますか？この操作は元に戻せません。')) return
  memoryBusy.value = true
  memoryError.value = ''
  try {
    await apiFetch('/api/ai/memories', { method: 'DELETE' })
    memories.value = []
  } catch {
    memoryError.value = '記憶を全件削除できませんでした。'
  } finally {
    memoryBusy.value = false
  }
}

async function requestDeleteMemory(memory: AiMemory) {
  if (!window.confirm('この記憶を削除しますか？')) return
  memoryBusy.value = true
  memoryError.value = ''
  try {
    await apiFetch('/api/ai/memories/' + memory.id, { method: 'DELETE' })
    memories.value = memories.value.filter(item => item.id !== memory.id)
  } catch (error: unknown) {
    memoryError.value = error instanceof Error ? error.message : '記憶を削除できませんでした。'
  } finally {
    memoryBusy.value = false
  }
}

async function loadConversations() {
  try {
    const response = await apiFetch<{ conversations: AiConversation[] }>('/api/ai/conversations')
    conversations.value = response.conversations
  } catch {
    errorMessage.value = '会話履歴を読み込めませんでした。ログイン状態を確認してください。'
  }
}

function messageElementId(messageId: string) {
  return `ai-message-${messageId}`
}

async function openConversation(conversationId: string, sourceMessageId?: string | null) {
  if (loading.value) return
  errorMessage.value = ''
  sources.value = []
  recommendations.value = []
  memoryReferenceCount.value = 0
  highlightedMessageId.value = null
  try {
    const query = sourceMessageId ? `?message_id=${encodeURIComponent(sourceMessageId)}` : ''
    const response = await apiFetch<{
      conversation: AiConversation
      messages: AiMessage[]
      focused_message_id?: string | null
    }>(`/api/ai/conversations/${conversationId}${query}`)
    activeConversationId.value = response.conversation.id
    messages.value = response.messages
    syncMessageOperationStatuses()
    if (sourceMessageId && response.focused_message_id === sourceMessageId) {
      highlightedMessageId.value = sourceMessageId
      await nextTick()
      document.getElementById(messageElementId(sourceMessageId))?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } else {
      await scrollToBottom()
    }
  } catch {
    errorMessage.value = 'この会話を読み込めませんでした。'
  }
}

function startNewConversation() {
  if (loading.value) return
  highlightedMessageId.value = null
  activeConversationId.value = null
  messages.value = []
  sources.value = []
  recommendations.value = []
  memoryReferenceCount.value = 0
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

function startVoiceInput() {
  if (!voiceInputSupported.value || loading.value) return
  const speechWindow = window as SpeechRecognitionWindow
  const Recognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition
  if (!Recognition) {
    voiceInputSupported.value = false
    return
  }
  try {
    speechRecognition?.stop()
    const recognition = new Recognition()
    recognition.lang = 'ja-JP'
    recognition.interimResults = false
    recognition.continuous = false
    recognition.onresult = (event) => {
      const transcripts: string[] = []
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]
        if (result?.isFinal && result[0]?.transcript) transcripts.push(result[0].transcript.trim())
      }
      if (transcripts.length) draft.value = [draft.value.trim(), transcripts.join(' ')].filter(Boolean).join(' ')
    }
    recognition.onerror = () => {
      errorMessage.value = '音声入力を利用できませんでした。マイクの許可とブラウザ設定を確認してください。'
      isListening.value = false
    }
    recognition.onend = () => {
      isListening.value = false
      if (speechRecognition === recognition) speechRecognition = null
    }
    speechRecognition = recognition
    isListening.value = true
    recognition.start()
  } catch {
    isListening.value = false
    speechRecognition = null
    errorMessage.value = '音声入力を開始できませんでした。'
  }
}

function stopVoiceInput() {
  try { speechRecognition?.stop() } catch { /* recognition may already be stopped */ }
  speechRecognition = null
  isListening.value = false
}

function toggleVoiceInput() {
  if (isListening.value) stopVoiceInput()
  else startVoiceInput()
}

function stopSpeaking() {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel()
  speakingMessageId.value = null
}

function speakMessage(message: AiMessage) {
  if (!voiceOutputSupported.value || message.role !== 'assistant' || !message.content.trim()) return
  if (speakingMessageId.value === message.id) {
    stopSpeaking()
    return
  }
  stopSpeaking()
  const utterance = new SpeechSynthesisUtterance(message.content)
  utterance.lang = 'ja-JP'
  utterance.onstart = () => { speakingMessageId.value = message.id }
  utterance.onend = () => { if (speakingMessageId.value === message.id) speakingMessageId.value = null }
  utterance.onerror = () => { if (speakingMessageId.value === message.id) speakingMessageId.value = null }
  window.speechSynthesis.speak(utterance)
}

onMounted(() => {
  const speechWindow = window as SpeechRecognitionWindow
  voiceInputSupported.value = Boolean(speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition)
  voiceOutputSupported.value = 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'
  voiceInputChecked.value = true
})

onUnmounted(() => {
  stopVoiceInput()
  stopSpeaking()
})

async function sendMessage() {
  const message = draft.value.trim()
  if (!message || loading.value) return
  stopVoiceInput()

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
      memories_used?: number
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
    memoryReferenceCount.value = response.memories_used ?? 0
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
  void loadMemories()
  void loadConversations()
  void loadTasks()
  void loadAssignableUsers()
  void loadOperations()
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

.message-row-highlighted .message-bubble {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 3px;
  transition: outline-color 0.2s ease;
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
