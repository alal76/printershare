<!-- Beta test version v1.3.0 -->
<template>
  <AppShell title="Scan">
    <div class="max-w-2xl space-y-6">
      <!-- One-tap presets -->
      <Card>
        <ScanPresets />
      </Card>

      <!-- Controls -->
      <Card>
        <ScanControls />
      </Card>

      <!-- Background OCR / clean-up jobs -->
      <ProcessingJobs />

      <!-- File list -->
      <section>
        <div class="flex items-center justify-between mb-3">
          <h2 class="text-sm font-semibold text-gray-500 uppercase tracking-wide">
            Scanned Files
          </h2>
          <Button
            variant="ghost"
            size="sm"
            @click="scanStore.fetchFiles()"
          >
            <RefreshCwIcon class="w-3.5 h-3.5" />
          </Button>
        </div>
        <FileList />
      </section>

      <ScannerButtons />
    </div>
  </AppShell>
</template>

<script setup lang="ts">
/**
 * Scan page (route `/scan`). Composes `<ScanPresets>` (one-tap presets +
 * editor), `<ScanControls>` (scan options, multi-page batching, two-pass
 * duplex, OCR/clean-up), `<ProcessingJobs>` (background post-processing),
 * `<FileList>` (saved scans) and `<ScannerButtons>` (scanbd mapping).
 * Loads the file list via the scan store (`GET /api/v1/scans`) on mount
 * and on "Refresh".
 */
import { onMounted }     from 'vue'
import { RefreshCwIcon } from 'lucide-vue-next'
import AppShell  from '@/components/layout/AppShell.vue'
import Card      from '@/components/ui/Card.vue'
import Button    from '@/components/ui/Button.vue'
import ScanControls from '@/components/scan/ScanControls.vue'
import FileList  from '@/components/scan/FileList.vue'
import ScanPresets from '@/components/scan/ScanPresets.vue'
import ProcessingJobs from '@/components/scan/ProcessingJobs.vue'
import ScannerButtons from '@/components/scan/ScannerButtons.vue'
import { useScanStore }  from '@/stores/scan'

const scanStore = useScanStore()
onMounted(() => scanStore.fetchFiles())
</script>
