<!-- Beta test version v1.3.0 -->
<!--
  BottomNav — phone navigation (below md): the four main pages plus a
  "More" button that opens a sheet with Sharing, Drivers & setup, Help,
  Documents and Settings, so every page is reachable on a phone.
  No props, no API calls.
-->
<template>
  <div>
    <div
      v-if="moreOpen"
      class="fixed inset-0 z-40 bg-black/30"
      data-testid="more-backdrop"
      @click="moreOpen = false"
    ></div>
    <div
      v-if="moreOpen"
      id="more-sheet"
      class="fixed left-0 right-0 bottom-14 z-50 bg-white rounded-t-2xl border-t border-gray-100 p-2 pb-safe shadow-lg"
      role="menu"
      data-testid="more-sheet"
    >
      <RouterLink
        v-for="link in secondaryLinks"
        :key="link.to"
        :to="link.to"
        role="menuitem"
        class="flex items-center gap-3 px-4 py-3 rounded-xl text-sm"
        :class="isActivePath(route.path, link.to) ? 'bg-primary-50 text-primary-700' : 'text-gray-700'"
        @click="moreOpen = false"
      >
        <component
          :is="link.icon"
          class="w-5 h-5"
        />
        {{ link.label }}
      </RouterLink>
    </div>

    <nav
      class="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-100 pb-safe z-50"
      aria-label="Main navigation"
      data-testid="nav-bottom"
    >
      <div class="flex items-center justify-around">
        <RouterLink
          v-for="link in primaryLinks"
          :key="link.to"
          :to="link.to"
          class="flex flex-col items-center gap-0.5 py-2 px-3 text-[10px] font-medium transition-colors"
          :class="isActivePath(route.path, link.to) ? 'text-primary-600' : 'text-gray-500'"
        >
          <component
            :is="link.icon"
            class="w-5 h-5"
          />
          {{ link.short }}
        </RouterLink>
        <button
          type="button"
          class="flex flex-col items-center gap-0.5 py-2 px-3 text-[10px] font-medium transition-colors"
          :class="moreOpen || moreActive ? 'text-primary-600' : 'text-gray-500'"
          :aria-expanded="moreOpen"
          aria-controls="more-sheet"
          data-testid="more-button"
          @click="moreOpen = !moreOpen"
        >
          <MoreHorizontalIcon class="w-5 h-5" />
          More
        </button>
      </div>
    </nav>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import { MoreHorizontalIcon } from 'lucide-vue-next'
import { primaryLinks, secondaryLinks, isActivePath } from './navLinks'

const route = useRoute()
const moreOpen = ref(false)
const moreActive = computed(() => secondaryLinks.some(l => isActivePath(route.path, l.to)))
watch(() => route.path, () => { moreOpen.value = false })
</script>
