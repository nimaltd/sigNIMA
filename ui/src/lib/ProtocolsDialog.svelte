<script lang="ts">
  import { onMount } from "svelte";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { ADDONS_REPO, groupOf } from "./addons";
  import { type Row, addons } from "./addons.svelte";
  import { catalog } from "./decode/catalog.svelte";
  import Modal from "./Modal.svelte";

  // Decode > Protocols: the protocols from sigNIMA-addon, each with the version
  // installed and the newest on GitHub, to install, update or take out. A file
  // of the user's own with the same id comes first, and is said so.

  let { onclose }: { onclose: () => void } = $props();

  onMount(() => {
    void addons.load();
    if (!addons.checking) void addons.check();
  });

  /** The protocols a file of the user's folder takes the place of. */
  const replaced = $derived(new Set(catalog.decoders.filter((decoder) => decoder.replaced).map((decoder) => decoder.id)));

  function stateText(row: Row): string {
    const kind = row.standing.kind;
    if (kind === "current") return `${row.installed}, the newest`;
    if (kind === "update") return `${row.installed}, ${row.standing.to} is out`;
    if (kind === "needs") {
      const needs = `${row.protocol.version} needs sigNIMA ${row.standing.signima}`;
      return row.installed ? `${row.installed}; ${needs}` : needs;
    }
    return row.removed ? "Taken out" : "Not installed";
  }
</script>

<Modal title="Protocols" {onclose} onsubmit={onclose}>
  <p class="dlg-hint">
    From sigNIMA-addon on GitHub: a new protocol, or a fix to one, comes here with no new sigNIMA. They are kept in
    <span class="mono">{addons.folder}</span>, and a file of yours with the same id comes first.
  </p>

  <div class="dlg-list list">
    {#each addons.rows as row, index (row.protocol.id)}
      {#if index === 0 || groupOf(addons.rows[index - 1].protocol) !== groupOf(row.protocol)}
        <div class="group">{groupOf(row.protocol)}</div>
      {/if}
      <div class="dlg-row row">
        <div class="what">
          <span class="name">{row.protocol.name}</span>
          <span class="dlg-muted text">{row.protocol.description}</span>
          {#if replaced.has(row.protocol.id)}
            <span class="dlg-badge" title="A file of your decoders folder has this id, and is used instead">yours first</span>
          {/if}
        </div>
        <span class="state" class:new={row.standing.kind === "update"} class:dlg-muted={row.standing.kind !== "update"}>
          {stateText(row)}
        </span>
        <span class="act">
          {#if addons.busy === row.protocol.id}
            <span class="dlg-muted">...</span>
          {:else if row.standing.kind === "update"}
            <button class="btn small primary" disabled={addons.busy !== null} onclick={() => void addons.install(row.protocol)}>Update</button>
          {:else if row.standing.kind === "available"}
            <button class="btn small" disabled={addons.busy !== null} onclick={() => void addons.install(row.protocol)}>Install</button>
          {:else if row.installed}
            <button class="btn small" disabled={addons.busy !== null} onclick={() => void addons.remove(row.protocol.id)}>Take out</button>
          {/if}
        </span>
      </div>
    {:else}
      <div class="dlg-empty">{addons.checking ? "Reading sigNIMA-addon..." : "No protocols"}</div>
    {/each}
  </div>

  <p class="dlg-hint">
    {#if addons.checking}
      Reading sigNIMA-addon on GitHub...
    {:else if addons.online}
      {[
        addons.updates === 0 ? "All installed are the newest." : `${addons.updates} to update.`,
        addons.available > 0 ? `${addons.available} not installed.` : "",
      ]
        .filter(Boolean)
        .join(" ")}
    {:else}
      Not read from GitHub yet: these are the ones the installer holds.
    {/if}
    <button class="link" onclick={() => void openUrl(ADDONS_REPO)}>sigNIMA-addon on GitHub</button>
  </p>
  {#if addons.problem}
    <p class="dlg-error">{addons.problem}</p>
  {/if}

  {#snippet buttons()}
    <button class="btn" disabled={addons.checking} onclick={() => void addons.check()}>Look again</button>
    <button class="btn" disabled={addons.updates === 0 || addons.busy !== null} onclick={() => void addons.updateAll()}>Update all</button>
    <button
      class="btn"
      title="Installs every protocol not installed, those taken out too, and every update"
      disabled={addons.available + addons.updates === 0 || addons.busy !== null}
      onclick={() => void addons.installAll()}
    >
      Install all
    </button>
    <button class="btn primary" onclick={onclose}>Close</button>
  {/snippet}
</Modal>

<style>
  .group {
    padding: 6px 10px 2px;
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .list {
    max-height: 320px;
    margin-top: 10px;
  }

  .row {
    grid-template-columns: minmax(0, 1fr) auto 86px;
  }

  .what {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 10px;
    min-width: 0;
  }

  .name {
    font-weight: 600;
  }

  .text {
    font-size: 12px;
  }

  .state {
    font-size: 12px;
    white-space: nowrap;
  }

  .state.new {
    color: var(--accent);
  }

  .act {
    display: flex;
    justify-content: flex-end;
  }

  p {
    margin: 0 0 6px;
    line-height: 1.5;
  }

  .link {
    margin-left: 6px;
    padding: 0;
    font: inherit;
    color: var(--accent);
    background: none;
    border: 0;
    cursor: pointer;
  }

  .link:hover {
    text-decoration: underline;
  }
</style>
