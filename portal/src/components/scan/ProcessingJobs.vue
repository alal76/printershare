<template>
  <section
    v-if="recent.length"
    aria-label="Processing"
    class="space-y-2"
  >
    <h2 class="text-sm font-semibold text-gray-500 uppercase tracking-wide">
      Processing
    </h2>
    <ul class="divide-y divide-gray-100 rounded-xl border border-gray-100 bg-white">
      <li
        v-for="job in recent"
        :key="job.id"
        class="px-4 py-2.5 text-sm flex items-start gap-3"
        :data-testid="`job-${job.status}`"
      >
        <span
          class="mt-0.5 inline-block text-xs font-medium rounded-full px-2 py-0.5"
          :class="badgeClass(job.status)"
        >{{ label(job.status) }}</span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-gray-900">{{ job.file }}</span>
          <span class="block text-xs text-gray-500">{{ detail(job) }}</span>
        </span>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
/**
 * Recent post-processing jobs (OCR, clean-up, blank-page removal, button
 * deliveries) from `GET /api/v1/scans/jobs`, newest first, at most 5.
 * The list is polled by the scan store while jobs are active. No props.
 */
import { computed, onMounted, onUnmounted } from 'vue'
import { useScanStore, type ScanJob } from '@/stores/scan'

const scanStore = useScanStore()
const recent = computed(() => scanStore.jobs.slice(0, 5))

const LABELS: Record<ScanJob['status'], string> = {
  queued: 'Queued', running: 'Working', done: 'Done', skipped: 'Skipped', failed: 'Failed',
}
function label(s: ScanJob['status']) { return LABELS[s] ?? s }

function badgeClass(s: ScanJob['status']) {
  if (s === 'failed') return 'bg-red-50 text-red-700'
  if (s === 'done') return 'bg-green-50 text-green-700'
  if (s === 'running' || s === 'queued') return 'bg-primary-50 text-primary-700'
  return 'bg-gray-100 text-gray-600'
}

const STEP_NAMES: Record<string, string> = { ocr: 'OCR', deskew: 'straightened', rotate: 'rotated', blank: 'blank check', deliver: 'delivered' }

/** One-line summary: steps, removed pages, destination, warnings or the error. */
function detail(job: ScanJob): string {
  if (job.status === 'failed') return `${job.error ?? 'Failed'} — the original scan was kept.`
  if (job.status === 'queued') return 'Waiting…'
  if (job.status === 'running') return 'Processing…'
  const parts = job.steps.map(s => STEP_NAMES[s] ?? s)
  if (job.removedPages.length) parts.push(`removed blank page${job.removedPages.length > 1 ? 's' : ''} ${job.removedPages.join(', ')}`)
  if (job.destination) parts.push(`→ ${job.destination}`)
  if (job.warnings.length) parts.push(job.warnings.join('; '))
  return parts.join(' · ') || 'Nothing to do'
}

onMounted(async () => {
  await scanStore.fetchJobs()
  if (scanStore.jobs.some(j => j.status === 'queued' || j.status === 'running')) void scanStore.pollJobs()
})
onUnmounted(() => scanStore.stopPolling())
</script>
