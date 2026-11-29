<template>
  <v-container class="calendar-page py-4">
    <div class="d-flex align-center ga-3 mb-6">
      <v-avatar color="primary" variant="tonal" rounded="lg">
        <v-icon icon="mdi-calendar-month" />
      </v-avatar>

      <div class="calendar-header d-flex align-center justify-space-between flex-grow-1">
        <h1 class="text-h5 font-weight-bold">カレンダー</h1>

        <v-select
          v-model="calendarView"
          :items="[{ title: '月表示', value: 'month' }, { title: '予定一覧', value: 'list' }]"
          density="compact"
          hide-details
          variant="outlined"
          aria-label="カレンダー表示"
          style="max-width: 130px"
        />

        <v-btn
          icon="mdi-plus"
          color="primary"
          size="large"
          elevation="2"
          @click="openCreateDialog(selectedDate)"
        />
      </div>
    </div>

    <v-card
      class="calendar-card mt-4"
      rounded="xl"
      elevation="1"
    >
      <div class="calendar-toolbar">
        <v-btn
          icon="mdi-chevron-left"
          variant="text"
          @click="changeMonth(-1)"
        />

        <div class="calendar-title">
          <span>{{ currentYear }}年</span>
          <strong>{{ currentMonth + 1 }}月</strong>
        </div>

        <v-btn
          icon="mdi-chevron-right"
          variant="text"
          @click="changeMonth(1)"
        />

        <v-btn
          variant="outlined"
          size="small"
          class="ml-2"
          @click="goToday"
        >
          今日へ
        </v-btn>
      </div>

      <v-progress-linear
        v-if="loading"
        indeterminate
        color="primary"
        height="2"
      />

      <template v-if="calendarView === 'month'">
        <div class="calendar-weekdays">
          <div
            v-for="day in weekDays"
            :key="day.label"
            class="weekday"
            :class="day.class"
          >
            {{ day.label }}
          </div>
        </div>

        <div class="calendar-month-grid">
          <div
            v-for="week in calendarWeeks"
            :key="week.days[0]?.key"
            class="calendar-week-row"
          >
            <div class="calendar-date-grid">
              <button
                v-for="day in week.days"
                :key="day.key"
                type="button"
                class="calendar-date-cell"
                :class="{
                  'is-other-month': !day.isCurrentMonth,
                  'is-today': day.isToday,
                  'is-selected': day.key === selectedDate,
                }"
                :aria-label="`${day.key}を選択`"
                @click="selectDate(day.key)"
              >
                <span>{{ day.date.getUTCDate() }}</span>
              </button>
            </div>

            <div
              v-if="week.days.some(day => day.key === selectedDate)"
              class="calendar-selected-outline"
              :style="{
                left: `${(week.days.findIndex(day => day.key === selectedDate) * 100) / 7}%`,
                width: `${100 / 7}%`,
              }"
              aria-hidden="true"
            />

            <div
              v-if="week.bars.length > 0"
              class="week-multiday-bars"
              :style="{ '--multi-day-lanes': week.laneCount }"
            >
              <div
                v-for="bar in week.bars"
                :key="`${bar.event.id}-${week.days[0]?.key}`"
                class="multiday-event-bar"
                :class="{
                  'is-start': bar.isStart,
                  'is-end': bar.isEnd,
                }"
                :style="{
                  gridColumn: `${bar.startColumn} / span ${bar.columnSpan}`,
                  gridRow: bar.lane + 1,
                  backgroundColor: bar.event.color || 'rgb(var(--v-theme-primary))',
                }"
                :title="`${bar.event.title}（作成者：${bar.event.created_by_nickname || bar.event.created_by_name || '不明'}。クリックした日付を選択）`"
                role="button"
                tabindex="0"
                @click.stop="selectDateFromBar($event, bar, week.days)"
                @keydown.enter.stop="selectDate(week.days[bar.startColumn - 1]?.key || '')"
                @keydown.space.prevent.stop="selectDate(week.days[bar.startColumn - 1]?.key || '')"
              >
                <span>{{ bar.event.title }}</span>
              </div>
            </div>

            <div class="calendar-grid">
              <div
                v-for="day in week.days"
                :key="day.key"
                class="calendar-day"
                :class="{
                  'is-other-month': !day.isCurrentMonth,
                  'is-selected': day.key === selectedDate,
                }"
                @click="selectDate(day.key)"
              >
                <div class="day-events">
                  <div
                    v-for="event in day.singleDayEvents.slice(0, 2)"
                    :key="event.id"
                    class="event-chip"
                    :class="{ 'is-all-day': event.is_all_day }"
                    :style="
                      event.is_all_day
                        ? { backgroundColor: event.color || 'rgb(var(--v-theme-primary))' }
                        : event.color
                          ? { borderLeftColor: event.color }
                          : undefined
                    "
                    :title="`${event.title}（作成者：${event.created_by_nickname || event.created_by_name || '不明'}）`"
                    :aria-label="`${event.title}。作成者：${event.created_by_nickname || event.created_by_name || '不明'}`"
                  >
                    <span class="event-title">{{ event.title }}</span>
                  </div>

                  <div
                    v-for="task in day.taskDeadlines.slice(0, Math.max(0, 2 - day.singleDayEvents.length))"
                    :key="`task-${task.id}`"
                    class="task-deadline-chip"
                    :class="{ 'is-urgent': task.priority === 'urgent' }"
                    :title="task.title"
                  >
                    <span class="task-deadline-label">
                      {{ task.priority === 'urgent' ? '緊急' : '高' }}
                    </span>
                    <span class="task-deadline-title">
                      {{ task.title }}
                    </span>
                  </div>

                  <button
                    v-if="
                      Math.max(0, day.singleDayEvents.length - 2) +
                      Math.max(0, day.taskDeadlines.length - Math.max(0, 2 - day.singleDayEvents.length)) +
                      (week.overflowByDate[day.key] || 0) > 0
                    "
                    type="button"
                    class="more-events"
                    @click.stop="selectDate(day.key)"
                  >
                    +{{
                      Math.max(0, day.singleDayEvents.length - 2) +
                      Math.max(0, day.taskDeadlines.length - Math.max(0, 2 - day.singleDayEvents.length)) +
                      (week.overflowByDate[day.key] || 0)
                    }}件
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
      <v-list v-else-if="events.length > 0" lines="two" class="py-0">
        <v-list-item
          v-for="event in events"
          :key="event.id"
          :title="event.title"
          :subtitle="`${formatEventDate(event.starts_at)} ・ ${formatEventRange(event)} ・ 作成者：${event.created_by_nickname || event.created_by_name || '不明'}`"
          prepend-icon="mdi-calendar-clock"
          @click="openEvent(event)"
        />
      </v-list>
      <div v-else class="empty-events py-8 text-center text-medium-emphasis">
        予定はありません。
      </div>
    </v-card>

    <v-card
      class="selected-day-card mt-4"
      rounded="xl"
      elevation="1"
    >
      <div class="selected-day-header">
        <div>
          <div class="text-body-2 text-medium-emphasis">
            選択中の日付
          </div>
          <div class="text-h6 font-weight-bold">
            {{ formatSelectedDate }}
          </div>
        </div>

        <v-btn
          color="primary"
          variant="tonal"
          prepend-icon="mdi-plus"
          @click="openCreateDialog(selectedDate)"
        >
          予定を追加
        </v-btn>
      </div>

      <v-divider />

      <div
        v-if="
          selectedEvents.length === 0 &&
          selectedTaskDeadlines.length === 0
        "
        class="empty-events"
      >
        <v-icon size="36" color="grey">
          mdi-calendar-blank-outline
        </v-icon>
        <div class="mt-2 text-body-2 text-medium-emphasis">
          この日の予定はありません
        </div>
      </div>

      <div v-if="selectedEvents.length > 0" class="event-list">
        <button
          v-for="event in selectedEvents"
          :key="event.id"
          type="button"
          class="event-list-item"
          @click="openEvent(event)"
        >
          <div
            class="event-color"
            :style="{
              backgroundColor: event.color || '#1976D2',
            }"
          />

          <div class="event-list-content">
            <div class="font-weight-medium">
              {{ event.title }}
            </div>

            <div class="text-body-2 text-medium-emphasis mt-1">
              {{ formatEventRange(event) }}
            </div>

            <div class="text-caption text-medium-emphasis mt-1">
              作成者：{{ event.created_by_nickname || event.created_by_name || '不明' }}
            </div>

            <div
              v-if="event.location"
              class="text-body-2 text-medium-emphasis mt-1"
            >
              <v-icon size="16">mdi-map-marker-outline</v-icon>
              {{ event.location }}
            </div>
          </div>

          <v-icon color="grey">
            mdi-chevron-right
          </v-icon>
        </button>
      </div>

      <div
        v-if="selectedTaskDeadlines.length > 0"
        class="task-deadline-list"
      >
        <div class="task-deadline-list-title">
          <v-icon size="18">mdi-format-list-checks</v-icon>
          重要タスクの期限
        </div>

        <button
          v-for="task in selectedTaskDeadlines"
          :key="task.id"
          type="button"
          class="task-deadline-list-item"
          :class="{
            'is-urgent': task.priority === 'urgent',
          }"
          @click="openTask(task)"
        >
          <div class="task-deadline-list-priority">
            {{ task.priority === 'urgent' ? '緊急' : '高' }}
          </div>

          <div class="task-deadline-list-content">
            <div class="font-weight-medium">
              {{ task.title }}
            </div>

            <div
              v-if="task.due_at"
              class="text-body-2 text-medium-emphasis mt-1"
            >
              期限 {{ formatTaskDeadline(task.due_at) }}
            </div>
          </div>

          <v-icon color="grey" size="20">
            mdi-chevron-right
          </v-icon>
        </button>
      </div>
    </v-card>

    <v-dialog
      v-model="eventDialog"
      :fullscreen="mobile"
      max-width="520"
    >
      <v-card rounded="xl">
        <v-card-title class="d-flex align-center">
          <span>{{ editingEvent ? '予定を編集' : '予定を追加' }}</span>
          <v-spacer />
          <v-btn
            icon="mdi-close"
            variant="text"
            @click="eventDialog = false"
          />
        </v-card-title>

        <v-card-text>
          <v-text-field
            v-model="eventForm.title"
            label="予定名"
            variant="outlined"
            autofocus
            required
          />

          <v-textarea
            v-model="eventForm.description"
            label="詳細"
            variant="outlined"
            rows="3"
            class="mt-2"
          />

          <v-checkbox
            v-model="eventForm.is_all_day"
            label="終日の予定"
            hide-details
            class="mt-1"
          />

          <CommonJstDateTimePicker v-model="eventForm.starts_at" label="開始" class="mt-2" />

          <CommonJstDateTimePicker v-model="eventForm.ends_at" label="終了" class="mt-2" />

          <v-text-field
            v-model="eventForm.location"
            label="場所"
            variant="outlined"
            prepend-inner-icon="mdi-map-marker-outline"
            class="mt-2"
          />

          <v-select
            v-model="eventForm.category_id"
            :items="categories"
            item-title="name"
            item-value="id"
            label="カテゴリ"
            variant="outlined"
            class="mt-4"
            :disabled="categories.length === 0"
          >
            <template #item="{ props, item }">
              <v-list-item
                v-bind="props"
                :title="item.name"
              >
                <template #prepend>
                  <span
                    class="category-color"
                    :style="{ backgroundColor: item.color }"
                  />
                </template>
              </v-list-item>
            </template>

            <template #selection="{ item }">
              <div class="d-flex align-center">
                <span
                  class="category-color mr-2"
                  :style="{ backgroundColor: item.color }"
                />
                {{ item.name }}
              </div>
            </template>
          </v-select>
        </v-card-text>

        <v-card-actions class="px-4 pb-4">
          <v-btn
            v-if="editingEvent"
            color="error"
            variant="text"
            :loading="saving"
            @click="deleteEvent"
          >
            削除
          </v-btn>

          <v-spacer />

          <v-btn
            variant="text"
            @click="eventDialog = false"
          >
            キャンセル
          </v-btn>

          <v-btn
            color="primary"
            variant="flat"
            :loading="saving"
            :disabled="!eventForm.title.trim() || !eventForm.starts_at"
            @click="saveEvent"
          >
            {{ editingEvent ? '保存' : '追加' }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<script setup lang="ts">
import {
  formatJstDateTimeLocal,
  jstDateKey,
  jstDateTimeLocalToIso,
} from '~/utils/jst'

definePageMeta({
  permissions: ['schedule.view'],
  middleware: 'auth',
})

import { useDisplay } from 'vuetify'
import type {
  CalendarCategory,
  CalendarEvent,
  Task,
} from '~/composables/useApi'

const {
  getCalendarEvents,
  getCalendarCategories,
  createCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
  getTasks,
} = useApi()

const { mobile } = useDisplay()
const router = useRouter()
const siteStatus = useSiteStatus()
const calendarView = ref<"month" | "list">(siteStatus.value?.calendar_default_view ?? "month")
const getSiteTimeZone = () => siteStatus.value?.timezone || "Asia/Tokyo"

const now = parseDateKey(jstDateKey(new Date(), getSiteTimeZone()))

const currentDate = ref(
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
)

const selectedDate = ref(formatDateKey(now))

const events = ref<CalendarEvent[]>([])
const tasks = ref<Task[]>([])
const categories = ref<CalendarCategory[]>([])
const loading = ref(false)
const saving = ref(false)

const eventDialog = ref(false)
const editingEvent = ref<CalendarEvent | null>(null)

const eventForm = reactive({
  title: '',
  description: '',
  starts_at: '',
  ends_at: '',
  is_all_day: false,
  location: '',
  category_id: '',
})

const weekDays = [
  { label: '日', class: 'sunday' },
  { label: '月', class: '' },
  { label: '火', class: '' },
  { label: '水', class: '' },
  { label: '木', class: '' },
  { label: '金', class: '' },
  { label: '土', class: 'saturday' },
]

const currentYear = computed(() => currentDate.value.getUTCFullYear())
const currentMonth = computed(() => currentDate.value.getUTCMonth())

const calendarDays = computed(() => {
  const firstDay = new Date(Date.UTC(
    currentYear.value,
    currentMonth.value,
    1,
  ))

  const start = new Date(firstDay)
  start.setUTCDate(start.getUTCDate() - start.getUTCDay())

  const days = []

  for (let i = 0; i < 42; i++) {
    const date = new Date(start)
    date.setUTCDate(start.getUTCDate() + i)

    const key = formatDateKey(date)

    const dayEvents = getEventsForDate(key)

    days.push({
      date,
      key,
      isCurrentMonth: date.getUTCMonth() === currentMonth.value,
      isToday: key === formatDateKey(now),
      events: dayEvents,
      singleDayEvents: dayEvents.filter(
        (event) =>
          !isMultiDayEvent(event) &&
          !groupedAllDayEventIds.value.has(event.id),
      ),
      taskDeadlines: getTaskDeadlinesForDate(key),
    })
  }

  return days
})

interface CalendarWeekBar {
  event: CalendarEvent
  startColumn: number
  columnSpan: number
  lane: number
  isStart: boolean
  isEnd: boolean
}

interface CalendarEventSeries {
  event: CalendarEvent
  startKey: string
  endKey: string
  eventIds: string[]
}

/**
 * 同じ終日予定が日ごとに別レコードとして登録されている場合も、
 * 日付・タイトル・カテゴリ・色が連続して一致するものは表示上ひとつの帯にまとめる。
 * 元データは変更せず、選択日の予定一覧では各レコードをそのまま扱う。
 */
const consecutiveAllDaySeries = computed<CalendarEventSeries[]>(() => {
  const bySignature = new Map<string, Array<{ event: CalendarEvent; dateKey: string }>>()

  for (const event of events.value) {
    if (event.is_all_day !== 1 || isMultiDayEvent(event)) continue

    const dateKey = jstDateKey(new Date(event.starts_at), getSiteTimeZone())
    const signature = [
      event.title.trim(),
      event.category_id ?? '',
      event.color ?? event.category_color ?? '',
    ].join('\\u0000')

    const items = bySignature.get(signature) ?? []
    items.push({ event, dateKey })
    bySignature.set(signature, items)
  }

  const series: CalendarEventSeries[] = []

  for (const items of bySignature.values()) {
    items.sort((a, b) => a.dateKey.localeCompare(b.dateKey))

    let run: typeof items = []

    const flush = () => {
      if (run.length >= 2) {
        series.push({
          event: run[0]!.event,
          startKey: run[0]!.dateKey,
          endKey: run[run.length - 1]!.dateKey,
          eventIds: run.map((item) => item.event.id),
        })
      }
      run = []
    }

    for (const item of items) {
      const previous = run[run.length - 1]
      if (previous) {
        const nextDate = parseDateKey(previous.dateKey)
        nextDate.setUTCDate(nextDate.getUTCDate() + 1)
        if (formatDateKey(nextDate) !== item.dateKey) flush()
      }
      run.push(item)
    }

    flush()
  }

  return series
})

const groupedAllDayEventIds = computed(
  () => new Set(consecutiveAllDaySeries.value.flatMap((series) => series.eventIds)),
)

const calendarWeeks = computed(() => {
  const weeks = []

  for (let offset = 0; offset < calendarDays.value.length; offset += 7) {
    const days = calendarDays.value.slice(offset, offset + 7)
    const weekStart = days[0]?.key
    const weekEnd = days[6]?.key

    if (!weekStart || !weekEnd) continue

    const barEvents = [
      ...events.value
        .filter(isMultiDayEvent)
        .map((event) => ({
          event,
          eventStart: jstDateKey(new Date(event.starts_at), getSiteTimeZone()),
          eventEnd: jstDateKey(
            new Date(event.ends_at || event.starts_at),
            getSiteTimeZone(),
          ),
        })),
      ...consecutiveAllDaySeries.value.map((series) => ({
        event: series.event,
        eventStart: series.startKey,
        eventEnd: series.endKey,
      })),
    ]

    const candidates = barEvents
      .map(({ event, eventStart, eventEnd }) => {
        if (eventEnd < weekStart || eventStart > weekEnd) return null

        const segmentStart = eventStart < weekStart ? weekStart : eventStart
        const segmentEnd = eventEnd > weekEnd ? weekEnd : eventEnd
        const startColumn = days.findIndex((day) => day.key === segmentStart)
        const endColumn = days.findIndex((day) => day.key === segmentEnd)

        if (startColumn < 0 || endColumn < startColumn) return null

        return {
          event,
          startColumn,
          endColumn,
          columnSpan: endColumn - startColumn + 1,
          isStart: eventStart >= weekStart,
          isEnd: eventEnd <= weekEnd,
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) =>
        a.startColumn - b.startColumn ||
        b.columnSpan - a.columnSpan ||
        a.event.starts_at.localeCompare(b.event.starts_at),
      )

    const MAX_MULTI_DAY_LANES = 2
    const occupied: boolean[][] = []
    const bars: CalendarWeekBar[] = []
    const overflowByDate: Record<string, number> = {}

    for (const candidate of candidates) {
      let lane = 0

      while (occupied[lane]?.slice(
        candidate.startColumn,
        candidate.endColumn + 1,
      ).some(Boolean)) {
        lane += 1
      }

      if (!occupied[lane]) occupied[lane] = []
      for (let column = candidate.startColumn; column <= candidate.endColumn; column += 1) {
        occupied[lane]![column] = true
      }

      if (lane < MAX_MULTI_DAY_LANES) {
        bars.push({
          event: candidate.event,
          startColumn: candidate.startColumn + 1,
          columnSpan: candidate.columnSpan,
          lane,
          isStart: candidate.isStart,
          isEnd: candidate.isEnd,
        })
      } else {
        for (let column = candidate.startColumn; column <= candidate.endColumn; column += 1) {
          const dateKey = days[column]?.key
          if (dateKey) overflowByDate[dateKey] = (overflowByDate[dateKey] || 0) + 1
        }
      }
    }

    weeks.push({
      days,
      bars,
      laneCount: Math.min(occupied.length, MAX_MULTI_DAY_LANES),
      overflowByDate,
    })
  }

  return weeks
})

const selectedEvents = computed(() => {
  return getEventsForDate(selectedDate.value)
})

const selectedTaskDeadlines = computed(() => {
  return getTaskDeadlinesForDate(selectedDate.value)
})

const formatSelectedDate = computed(() => {
  const date = new Date(
    jstDateTimeLocalToIso(`${selectedDate.value}T12:00`, getSiteTimeZone()),
  )

  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: getSiteTimeZone(),
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(date)
})

function formatDateKey(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

function parseDateKey(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)

  if (!match) {
    throw new Error('Invalid date key')
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error('Invalid calendar date')
  }

  return date
}

function getMonthRange() {
  const from = new Date(Date.UTC(
    currentYear.value,
    currentMonth.value,
    1,
  ))
  from.setUTCDate(from.getUTCDate() - 7)

  const to = new Date(Date.UTC(
    currentYear.value,
    currentMonth.value + 1,
    0,
  ))
  to.setUTCDate(to.getUTCDate() + 7)

  return {
    from: jstDateTimeLocalToIso(`${formatDateKey(from)}T00:00`, getSiteTimeZone()),
    to: jstDateTimeLocalToIso(`${formatDateKey(to)}T00:00`, getSiteTimeZone()),
  }
}

function isMultiDayEvent(event: CalendarEvent): boolean {
  const startKey = jstDateKey(new Date(event.starts_at), getSiteTimeZone())
  const endKey = jstDateKey(
    new Date(event.ends_at || event.starts_at),
    getSiteTimeZone(),
  )

  return startKey !== endKey
}

function getEventsForDate(dateKey: string): CalendarEvent[] {
  const dayStart = new Date(jstDateTimeLocalToIso(`${dateKey}T00:00`, getSiteTimeZone()))
  const nextDate = parseDateKey(dateKey)
  nextDate.setUTCDate(nextDate.getUTCDate() + 1)
  const dayEnd = new Date(
    new Date(jstDateTimeLocalToIso(`${formatDateKey(nextDate)}T00:00`, getSiteTimeZone())).getTime() - 1,
  )

  return events.value
    .filter((event) => {
      const start = new Date(event.starts_at)
      const end = event.ends_at
        ? new Date(event.ends_at)
        : start

      return start <= dayEnd && end >= dayStart
    })
    .sort((a, b) => {
      return new Date(a.starts_at).getTime() -
        new Date(b.starts_at).getTime()
    })
}

function getTaskDeadlinesForDate(dateKey: string): Task[] {
  const dayStart = new Date(jstDateTimeLocalToIso(`${dateKey}T00:00`, getSiteTimeZone()))
  const nextDate = parseDateKey(dateKey)
  nextDate.setUTCDate(nextDate.getUTCDate() + 1)
  const dayEnd = new Date(
    new Date(jstDateTimeLocalToIso(`${formatDateKey(nextDate)}T00:00`, getSiteTimeZone())).getTime() - 1,
  )

  return tasks.value
    .filter((task) => {
      if (
        (task.priority !== 'high' &&
          task.priority !== 'urgent') ||
        !task.due_at
      ) {
        return false
      }

      const dueAt = new Date(task.due_at)

      return dueAt >= dayStart && dueAt <= dayEnd
    })
    .sort((a, b) => {
      return new Date(a.due_at!).getTime() -
        new Date(b.due_at!).getTime()
    })
}

function formatTaskDeadline(value: string): string {
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: siteStatus.value?.timezone || 'Asia/Tokyo',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value))
}

function openTask(task: Task) {
  const path =
    task.scope === 'class_representative'
      ? `/tasks/class-representative/${task.id}`
      : `/tasks/class/${task.id}`

  router.push(path)
}

async function loadCategories() {
  try {
    const response = await getCalendarCategories()
    categories.value = response.categories
  } catch (error) {
    console.error('Failed to load calendar categories:', error)
    categories.value = []
  }
}

async function loadEvents() {
  loading.value = true

  try {
    const { from, to } = getMonthRange()
    const response = await getCalendarEvents(from, to)

    events.value = response.events
  } catch (error) {
    console.error('Failed to load calendar events:', error)
    events.value = []
  } finally {
    loading.value = false
  }
}

async function loadTasks() {
  try {
    const response = await getTasks()

    tasks.value = response.tasks.filter(
      (task) =>
        (task.priority === 'high' ||
          task.priority === 'urgent') &&
        !!task.due_at,
    )
  } catch (error) {
    console.error('Failed to load calendar tasks:', error)
    tasks.value = []
  }
}

function changeMonth(offset: number) {
  const newMonthDate = new Date(Date.UTC(
    currentYear.value,
    currentMonth.value + offset,
    1,
  ))

  currentDate.value = newMonthDate
  selectedDate.value = formatDateKey(newMonthDate)

  loadEvents()
}

function goToday() {
  const today = parseDateKey(jstDateKey(new Date(), getSiteTimeZone()))

  currentDate.value = new Date(Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    1,
  ))

  selectedDate.value = formatDateKey(today)

  loadEvents()
}

function selectDateFromBar(
  pointerEvent: MouseEvent,
  bar: CalendarWeekBar,
  days: Array<{ key: string }>,
) {
  const element = pointerEvent.currentTarget
  if (!(element instanceof HTMLElement)) return

  const bounds = element.getBoundingClientRect()
  if (bounds.width <= 0) return

  // 帯の横方向のクリック位置から、該当する日付列を求める。
  const relativeX = Math.min(
    Math.max(pointerEvent.clientX - bounds.left, 0),
    bounds.width - 1,
  )
  const columnOffset = Math.min(
    bar.columnSpan - 1,
    Math.floor((relativeX / bounds.width) * bar.columnSpan),
  )
  const day = days[bar.startColumn - 1 + columnOffset]

  if (day) selectDate(day.key)
}

function selectDate(dateKey: string) {
  if (!dateKey) return
  selectedDate.value = dateKey

  const date = parseDateKey(dateKey)

  if (date.getUTCMonth() !== currentMonth.value ||
      date.getUTCFullYear() !== currentYear.value) {
    currentDate.value = new Date(Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      1,
    ))

    loadEvents()
  }
}

function toDateTimeLocal(value: string | Date): string {
  return formatJstDateTimeLocal(value, getSiteTimeZone())
}

function openCreateDialog(dateKey: string) {
  editingEvent.value = null

  eventForm.title = ''
  eventForm.description = ''
  eventForm.starts_at = `${dateKey}T18:00`
  eventForm.ends_at = `${dateKey}T19:00`
  eventForm.is_all_day = false
  eventForm.location = ''
  eventForm.category_id = categories.value[0]?.id ?? ''

  eventDialog.value = true
}

function openEvent(event: CalendarEvent) {
  router.push(`/calendar/${event.id}`)
}

function toISOStringFromLocal(value: string): string {
  return jstDateTimeLocalToIso(value, getSiteTimeZone())
}

async function saveEvent() {
  if (!eventForm.title.trim() || !eventForm.starts_at) {
    return
  }

  saving.value = true

  try {
    const body = {
      title: eventForm.title.trim(),
      description: eventForm.description.trim() || null,
      starts_at: toISOStringFromLocal(eventForm.starts_at),
      ends_at: eventForm.ends_at
        ? toISOStringFromLocal(eventForm.ends_at)
        : null,
      is_all_day: eventForm.is_all_day,
      location: eventForm.location.trim() || null,
      category_id: eventForm.category_id || null,
    }

    if (editingEvent.value) {
      await updateCalendarEvent(
        editingEvent.value.id,
        body,
      )
    } else {
      await createCalendarEvent(body)
    }

    eventDialog.value = false
    await loadEvents()
  } catch (error) {
    console.error('Failed to save calendar event:', error)
  } finally {
    saving.value = false
  }
}

async function deleteEvent() {
  if (!editingEvent.value) {
    return
  }

  saving.value = true

  try {
    await deleteCalendarEvent(editingEvent.value.id)

    eventDialog.value = false
    await loadEvents()
  } catch (error) {
    console.error('Failed to delete calendar event:', error)
  } finally {
    saving.value = false
  }
}

function formatEventDate(value: string): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: siteStatus.value?.timezone || "Asia/Tokyo",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  }).format(new Date(value))
}

function formatEventTime(event: CalendarEvent): string {
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: siteStatus.value?.timezone || 'Asia/Tokyo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(event.starts_at))
}

function formatEventRange(event: CalendarEvent): string {
  if (event.is_all_day) {
    return '終日'
  }

  const start = new Date(event.starts_at)

  const startText = new Intl.DateTimeFormat('ja-JP', {
    timeZone: siteStatus.value?.timezone || 'Asia/Tokyo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(start)

  if (!event.ends_at) {
    return startText
  }

  const endText = new Intl.DateTimeFormat('ja-JP', {
    timeZone: siteStatus.value?.timezone || 'Asia/Tokyo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(event.ends_at))

  return `${startText}〜${endText}`
}

onMounted(async () => {
  await Promise.all([
    loadCategories(),
    loadTasks(),
  ])

  if (!eventForm.category_id) {
    const firstCategory = categories.value[0]

    if (firstCategory) {
      eventForm.category_id = firstCategory.id
    }
  }

  await loadEvents()
})
</script>

<style scoped>
.calendar-page {
  max-width: 1200px;
}

.calendar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.calendar-card {
  overflow: hidden;
}

.calendar-toolbar {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 8px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.08);
}

.calendar-title {
  min-width: 130px;
  text-align: center;
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 6px;
}

.calendar-title span {
  font-size: 14px;
  color: rgba(0, 0, 0, 0.6);
}

.calendar-title strong {
  font-size: 22px;
}

.calendar-weekdays {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  border-bottom: 1px solid rgba(0, 0, 0, 0.08);
}

.weekday {
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  padding: 8px 0;
}

.weekday.sunday {
  color: #d32f2f;
}

.weekday.saturday {
  color: #1976d2;
}

.calendar-month-grid {
  display: flex;
  flex-direction: column;
}

.calendar-week-row {
  position: relative;
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  grid-template-rows: 34px auto minmax(76px, auto);
  border-bottom: 1px solid rgba(0, 0, 0, 0.1);
  background: white;
}

.calendar-date-grid,
.calendar-grid {
  display: contents;
}

.calendar-date-cell {
  grid-row: 1;
  min-width: 0;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 4px 10px;
  appearance: none;
  -webkit-appearance: none;
  border: 0;
  border-right: 1px solid rgba(0, 0, 0, 0.07);
  border-radius: 0;
  box-shadow: none;
  background: white;
  color: rgba(0, 0, 0, 0.78);
  text-align: left;
  cursor: pointer;
}

.calendar-date-cell:nth-child(7n) {
  border-right: none;
}

.calendar-date-cell.is-other-month {
  background: rgba(0, 0, 0, 0.025);
  color: rgba(0, 0, 0, 0.3);
}

.calendar-date-cell span {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  font-size: 13px;
}

.calendar-date-cell.is-today span {
  background: rgb(var(--v-theme-primary));
  color: white;
  font-weight: 700;
}

.calendar-selected-outline {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 2;
  margin: 0;
  border: 2px solid rgba(18, 58, 92, 0.28);
  pointer-events: none;
}

.week-multiday-bars {
  position: relative;
  z-index: 3;
  grid-column: 1 / -1;
  grid-row: 2;
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  grid-auto-rows: 16px;
  row-gap: 2px;
  padding: 4px 2px;
  background:
    repeating-linear-gradient(
      to right,
      transparent 0,
      transparent calc(14.285714% - 1px),
      rgba(0, 0, 0, 0.07) calc(14.285714% - 1px),
      rgba(0, 0, 0, 0.07) 14.285714%
    ),
    white;
}

.multiday-event-bar {
  position: relative;
  z-index: 1;
  min-width: 0;
  height: 16px;
  cursor: pointer;
  touch-action: manipulation;
  overflow: visible;
  padding: 1px 5px;
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  line-height: 14px;
  white-space: nowrap;
  text-overflow: ellipsis;
  border-radius: 0;
}

/* 見た目の帯より少し広い透明なタップ領域を確保する */
.multiday-event-bar::before {
  content: "";
  position: absolute;
  inset: -4px -1px;
  border-radius: 3px;
  cursor: pointer;
}

.multiday-event-bar > span {
  position: relative;
  z-index: 1;
  pointer-events: none;
}

.multiday-event-bar.is-start {
  border-top-left-radius: 4px;
  border-bottom-left-radius: 4px;
}

.multiday-event-bar.is-end {
  border-top-right-radius: 4px;
  border-bottom-right-radius: 4px;
}

.calendar-day {
  grid-row: 3;
  min-width: 0;
  min-height: 76px;
  padding: 6px 6px 8px;
  border-right: 1px solid rgba(0, 0, 0, 0.07);
  border-bottom: 0;
  background: white;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s;
}

.calendar-day:nth-child(7n) {
  border-right: none;
}

.calendar-day:hover {
  background: rgba(18, 58, 92, 0.04);
}

.calendar-day.is-other-month {
  background: rgba(0, 0, 0, 0.025);
}

.day-events {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.event-chip {
  min-width: 0;
  overflow: hidden;
  border-left: 3px solid rgb(var(--v-theme-primary));
  background: rgba(18, 58, 92, 0.07);
  border-radius: 3px;
  padding: 2px 4px;
  line-height: 1.25;
}

.event-chip.is-all-day {
  border-left: none;
  color: white;
}

.event-chip.is-all-day .event-title {
  color: white;
}

.event-time {
  font-size: 9px;
  color: rgba(0, 0, 0, 0.55);
  margin-right: 3px;
}

.event-title {
  font-size: 10px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-deadline-chip {
  min-width: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  gap: 3px;
  border-left: 3px solid rgb(var(--v-theme-warning));
  background: rgba(251, 140, 0, 0.08);
  border-radius: 3px;
  padding: 2px 4px;
  line-height: 1.25;
}

.task-deadline-chip.is-urgent {
  border-left-color: rgb(var(--v-theme-error));
  background: rgba(229, 57, 53, 0.08);
}

.task-deadline-label {
  flex-shrink: 0;
  font-size: 8px;
  font-weight: 700;
}

.task-deadline-title {
  min-width: 0;
  overflow: hidden;
  font-size: 10px;
  font-weight: 500;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.task-deadline-list {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
}

.task-deadline-list-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  padding: 0 16px;
  font-size: 13px;
  font-weight: 600;
}

.task-deadline-list-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 10px 16px;
  border: none;
  border-left: 5px solid rgb(var(--v-theme-warning));
  border-bottom: 1px solid rgba(0, 0, 0, 0.07);
  background: white;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
}

.task-deadline-list-item.is-urgent {
  border-left-color: rgb(var(--v-theme-error));
}

.task-deadline-list-item:hover {
  background: rgba(18, 58, 92, 0.04);
}

.task-deadline-list-item:last-child {
  border-bottom: none;
}

.task-deadline-list-priority {
  flex: 0 0 34px;
  font-size: 10px;
  font-weight: 700;
  text-align: center;
}

.task-deadline-list-content {
  flex: 1;
  min-width: 0;
}

@media (max-width: 600px) {
  .task-deadline-list {
    margin-top: 12px;
    padding-top: 12px;
  }

  .task-deadline-list-title {
    padding: 0 16px;
  }

  .task-deadline-list-item {
    padding: 10px 16px;
  }

  .task-deadline-list-priority {
    flex-basis: 32px;
  }
}

@media (max-width: 600px) {
  .task-deadline-chip {
    padding: 2px;
    border-left-width: 2px;
  }

  .task-deadline-label {
    font-size: 7px;
  }

  .task-deadline-title {
    font-size: 9px;
  }
}

.more-events {
  align-self: flex-start;
  border: 0;
  padding: 1px 3px;
  background: transparent;
  color: rgba(0, 0, 0, 0.6);
  font-size: 10px;
  line-height: 1.3;
  text-align: left;
  cursor: pointer;
}

.more-events:hover {
  color: rgb(var(--v-theme-primary));
  text-decoration: underline;
}

.selected-day-card {
  overflow: hidden;
}

.selected-day-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px;
}

.empty-events {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 16px;
  text-align: center;
}

.event-list {
  display: flex;
  flex-direction: column;
}

.event-list-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  background: white;
  text-align: left;
  border-bottom: 1px solid rgba(0, 0, 0, 0.07);
  cursor: pointer;
}

.event-list-item:last-child {
  border-bottom: none;
}

.event-list-item:hover {
  background: rgba(18, 58, 92, 0.04);
}

.category-color {
  width: 14px;
  height: 14px;
  min-width: 14px;
  border-radius: 50%;
  display: inline-block;
}

.event-color {
  width: 5px;
  min-width: 5px;
  align-self: stretch;
  border-radius: 4px;
}

.event-list-content {
  flex: 1;
  min-width: 0;
}

@media (max-width: 600px) {
  .calendar-page {
    padding-left: 8px;
    padding-right: 8px;
  }

  .calendar-header {
    padding: 0 4px;
  }

  .calendar-week-row {
    grid-template-rows: 30px auto minmax(68px, auto);
  }

  .calendar-date-cell {
    height: 30px;
    padding: 2px 4px;
  }

  .calendar-date-cell span {
    width: 22px;
    height: 22px;
    font-size: 11px;
  }

  .calendar-day {
    min-height: 68px;
    padding: 3px 2px;
  }

  .week-multiday-bars {
    grid-auto-rows: 15px;
    row-gap: 2px;
    padding: 2px 1px 3px;
  }

  .multiday-event-bar {
    height: 15px;
    padding: 1px 2px;
    font-size: 8px;
    line-height: 13px;
  }

  .event-chip {
    padding: 2px;
    border-left-width: 2px;
  }

  .event-time {
    display: none;
  }

  .event-title {
    font-size: 9px;
  }

  .more-events {
    font-size: 9px;
  }

  .selected-day-header {
    align-items: flex-start;
  }

  .selected-day-header .v-btn {
    flex-shrink: 0;
  }
}
</style>
