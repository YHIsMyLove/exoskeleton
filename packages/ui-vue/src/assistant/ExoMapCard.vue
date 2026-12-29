<script setup lang="ts">
/**
 * 生成式 UI 的 Map 组件覆写：复用官方 Map schema，不依赖 maplibre/Cesium。
 * 纯 DOM 展示地理标记；点击标记选中并派发 exo:map-focus 事件，由宿主（demo 的 Cesium）决定是否定位。
 */
export interface MapMarker {
  label: string;
  lat: number;
  lng: number;
  category?: string;
  icon?: string;
}

const props = withDefaults(
  defineProps<{
    markers?: MapMarker[];
    route?: boolean;
    selected?: string;
    height?: number;
    zoom?: number;
    center?: { lat: number; lng: number };
  }>(),
  {
    markers: () => [],
    route: false,
    height: 240,
  },
);

const emit = defineEmits<(event: "update:selected", value: string) => void>();

const focus = (label: string, lat: number, lng: number): void => {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("exo:map-focus", { detail: { label, lat, lng } }));
  }
};

const pick = (marker: MapMarker): void => {
  emit("update:selected", marker.label);
  focus(marker.label, marker.lat, marker.lng);
};

const pickCenter = (): void => {
  const center = props.center;
  if (center) focus("center", center.lat, center.lng);
};
</script>

<template>
  <div class="exo-map-card" data-testid="exo-map-card" :style="{ minHeight: `${props.height}px` }">
    <ul v-if="props.markers.length > 0" class="exo-map-card__list">
      <li v-for="marker in props.markers" :key="marker.label">
        <button
          type="button"
          class="exo-map-card__item"
          :aria-pressed="props.selected === marker.label"
          data-testid="exo-map-marker"
          @click="pick(marker)"
        >
          <span class="exo-map-card__label">{{ marker.label }}</span>
          <span class="exo-map-card__coord">
            {{ marker.lat.toFixed(4) }}, {{ marker.lng.toFixed(4)
            }}<template v-if="marker.category"> · {{ marker.category }}</template>
          </span>
        </button>
      </li>
    </ul>
    <p v-else class="exo-map-card__empty" data-testid="exo-map-empty">暂无地理标记</p>
    <button
      v-if="props.center"
      type="button"
      class="exo-map-card__focus"
      data-testid="exo-map-center"
      @click="pickCenter"
    >
      定位到 {{ props.center.lat.toFixed(4) }}, {{ props.center.lng.toFixed(4) }}
    </button>
  </div>
</template>

<style scoped>
.exo-map-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  background: var(--exo-color-surface);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-map-card__list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0;
  margin: 0;
  list-style: none;
}

.exo-map-card__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 4px 8px;
  color: var(--exo-color-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-map-card__item[aria-pressed="true"] {
  border-color: var(--exo-color-primary);
  background: var(--exo-color-warning-bg);
}

.exo-map-card__label {
  font-size: 12px;
  font-weight: 600;
}

.exo-map-card__coord {
  color: var(--exo-color-muted);
  font-size: 11px;
}

.exo-map-card__empty {
  margin: 0;
  color: var(--exo-color-faint);
  font-size: 12px;
}

.exo-map-card__focus {
  align-self: flex-start;
  padding: 2px 8px;
  color: var(--exo-color-primary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  background: transparent;
  border: 1px dashed var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}
</style>
