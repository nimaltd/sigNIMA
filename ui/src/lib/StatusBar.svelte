<script lang="ts">
  import { look, stateText } from "./state";
  import type { Tab } from "./tabs.svelte";

  type AppInfo = { version: string; os: string; arch: string };

  let { tab, info }: { tab: Tab | undefined; info: AppInfo | undefined } = $props();
</script>

<footer class="status">
  {#if tab}
    <span class="state {look(tab)}" title={stateText(tab)}>{stateText(tab)}</span>
  {:else}
    <span>No tab open</span>
  {/if}
  <span class="spacer"></span>
  {#if info}
    <span>sigNIMA v{info.version}</span>
    <span class="divider"></span>
    <span>{info.os} {info.arch}</span>
  {/if}
</footer>

<style>
  .status {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 24px;
    padding: 0 12px;
    overflow: hidden;
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    background: var(--panel);
    border-top: 1px solid var(--border);
  }

  .state {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .state.connected {
    color: var(--ok);
  }

  .state.waiting {
    color: var(--warn);
  }

  .state.problem {
    color: var(--bad);
  }

  .number {
    min-width: 9ch;
    font-variant-numeric: tabular-nums;
  }

  .spacer {
    flex: 1;
  }

  .divider {
    flex-shrink: 0;
    width: 1px;
    height: 12px;
    background: var(--border);
  }
</style>
