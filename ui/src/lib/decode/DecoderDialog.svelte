<script lang="ts">
  import { untrack } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import Modal from "../Modal.svelte";
  import { type DecoderMeta, catalog } from "./catalog.svelte";
  import type { DecoderUse } from "./decoding.svelte";

  // Adds a decoder to a tab, or changes one: which decoder, the channel each of
  // its pins reads, and its options. The folder's decoders are here as soon as
  // they are saved, and a file that is not a decoder is listed with why.
  let {
    channels,
    uses,
    editing,
    onsave,
    onclose,
  }: {
    /** The capture's channel names. */
    channels: string[];
    /** The decoders on the tab already, for one on top of another. */
    uses: DecoderUse[];
    /** The decoder being changed, or null to add one. */
    editing: { index: number; use: DecoderUse } | null;
    onsave: (use: DecoderUse) => void;
    onclose: () => void;
  } = $props();

  // The decoder it opens on; picking another one changes it from then on.
  let chosenId = $state(untrack(() => editing?.use.id ?? catalog.decoders[0]?.id ?? ""));
  const chosen = $derived(catalog.find(chosenId));
  let pins: Record<string, number | null> = $state({});
  let options: Record<string, unknown> = $state({});
  let on: number | null = $state(null);
  let error = $state("");

  /** Guesses a pin's channel by its name: RX for rx, SCL for scl. */
  function guess(pin: { id: string; name: string }, taken: Set<number>): number | null {
    const wanted = [pin.id, pin.name].map((name) => name.toLowerCase());
    const found = channels.findIndex(
      (name, index) => !taken.has(index) && wanted.some((word) => name.toLowerCase().includes(word)),
    );
    return found >= 0 ? found : null;
  }

  /** Fills the form for a decoder: what is being changed, or guesses and defaults. */
  function fill(meta: DecoderMeta | undefined) {
    if (!meta) return;
    const same = editing && editing.use.id === meta.id ? editing.use : null;
    const taken = new Set<number>();
    const next: Record<string, number | null> = {};
    meta.channels.forEach((pin, index) => {
      const channel = same?.channels[pin.id] ?? guess(pin, taken) ?? (taken.has(index) ? null : index);
      next[pin.id] = channel ?? null;
      if (channel !== null && channel !== undefined) taken.add(channel);
    });
    for (const pin of meta.optional) {
      const channel = same ? (same.channels[pin.id] ?? null) : guess(pin, taken);
      next[pin.id] = channel;
      if (channel !== null) taken.add(channel);
    }
    pins = next;
    options = Object.fromEntries(
      Object.entries(meta.options).map(([id, option]) => [id, same?.options[id] ?? option.default]),
    );
    const below = uses.findIndex((use, index) => use.id === meta.on && index !== editing?.index);
    on = same?.on ?? (below >= 0 ? below : null);
  }

  $effect(() => {
    fill(chosen);
  });

  const bases = $derived(
    chosen?.on ? uses.map((use, index) => ({ use, index })).filter(({ use, index }) => use.id === chosen.on && index !== editing?.index) : [],
  );

  function save() {
    const meta = chosen;
    if (!meta) {
      error = "Pick a decoder.";
      return;
    }
    const picked: Record<string, number> = {};
    for (const pin of meta.channels) {
      const channel = pins[pin.id];
      if (channel === null || channel === undefined) {
        error = `Pick the channel ${pin.name} reads.`;
        return;
      }
      picked[pin.id] = channel;
    }
    for (const pin of meta.optional) {
      const channel = pins[pin.id];
      if (channel !== null && channel !== undefined) picked[pin.id] = channel;
    }
    if (meta.on && on === null) {
      error = `${meta.name} reads what ${meta.on} found: add ${meta.on} first.`;
      return;
    }
    onsave({ id: meta.id, channels: picked, options: { ...options }, ...(meta.on && on !== null ? { on } : {}) });
  }

  const grouped = $derived([
    { title: "Built in", list: catalog.decoders.filter((decoder) => decoder.builtIn) },
    { title: "Your decoders folder", list: catalog.decoders.filter((decoder) => !decoder.builtIn) },
  ]);
</script>

<Modal title={editing ? "Change decoder" : "Add decoder"} {onclose} onsubmit={save}>
  {#if !editing}
    <div class="dlg-list" role="listbox" aria-label="Decoders">
      {#each grouped as group (group.title)}
        {#if group.list.length > 0}
          <div class="group">{group.title}</div>
          {#each group.list as decoder (decoder.id)}
            <button
              class="dlg-row decoder"
              class:chosen={decoder.id === chosenId}
              role="option"
              aria-selected={decoder.id === chosenId}
              onclick={() => (chosenId = decoder.id)}
              ondblclick={save}
            >
              <span class="name">{decoder.name}</span>
              <span class="dlg-muted">{decoder.description}</span>
              <span class="dlg-muted file">{decoder.replaced ? `${decoder.file}, in place of the built-in one` : decoder.file}</span>
            </button>
          {/each}
        {/if}
      {/each}
    </div>
  {/if}

  {#if chosen}
    {#if chosen.channels.length + chosen.optional.length > 0}
      <h2 class="dlg-section">Channels</h2>
      <div class="dlg-grid">
        {#each [...chosen.channels, ...chosen.optional] as pin (pin.id)}
          {@const optional = chosen.optional.includes(pin)}
          <label class="dlg-label">
            {pin.name}{optional ? " (if connected)" : ""}
            <select class="field" bind:value={pins[pin.id]}>
              {#if optional || pins[pin.id] === null}<option value={null}>{optional ? "Not connected" : "Pick one"}</option>{/if}
              {#each channels as name, index (index)}
                <option value={index}>{name}</option>
              {/each}
            </select>
          </label>
        {/each}
      </div>
    {/if}

    {#if chosen.on}
      <h2 class="dlg-section">On top of</h2>
      {#if bases.length > 0}
        <select class="field" bind:value={on}>
          {#each bases as { index } (index)}
            <option value={index}>{chosen.on} #{index + 1}</option>
          {/each}
        </select>
      {:else}
        <p class="dlg-hint">It reads what {chosen.on} found: add {chosen.on} to the tab first.</p>
      {/if}
    {/if}

    {#if Object.keys(chosen.options).length > 0}
      <h2 class="dlg-section">Options</h2>
      <div class="dlg-grid">
        {#each Object.entries(chosen.options) as [id, option] (id)}
          <label class="dlg-label">
            {option.name}
            {#if option.values}
              <select class="field" bind:value={options[id]}>
                {#each option.values as value (value)}
                  <option {value}>{value}</option>
                {/each}
              </select>
            {:else if typeof option.default === "boolean"}
              <input type="checkbox" checked={options[id] === true} onchange={(event) => (options[id] = event.currentTarget.checked)} />
            {:else if typeof option.default === "number"}
              <input class="field mono" type="number" bind:value={options[id]} />
            {:else}
              <input class="field mono" bind:value={options[id]} />
            {/if}
          </label>
        {/each}
      </div>
    {/if}
  {/if}

  {#if catalog.broken.length > 0}
    <h2 class="dlg-section">Not decoders</h2>
    <ul class="broken">
      {#each catalog.broken as file (file.file)}
        <li><span class="mono">{file.file}</span>: {file.problem}</li>
      {/each}
    </ul>
  {/if}

  <p class="dlg-hint">
    Your own decoders go in <span class="mono">{catalog.folder}</span>, and show here as soon as they are saved.
    <button class="link" onclick={() => void invoke("decoders_open_folder")}>Open the folder</button> ·
    <button class="link" onclick={() => void invoke("decoders_new")}>New decoder</button> ·
    <button class="link" onclick={() => void invoke("decoders_new", { packet: true })}>New packet description</button>
  </p>

  {#if error}
    <p class="dlg-error">{error}</p>
  {/if}

  {#snippet buttons()}
    <button class="btn" onclick={onclose}>Cancel</button>
    <button class="btn primary" onclick={save}>{editing ? "Save" : "Add"}</button>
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

  .decoder {
    grid-template-columns: 12ch minmax(0, 1fr) auto;
  }

  .name {
    font-weight: 600;
  }

  .file {
    font-size: 11px;
  }

  .broken {
    margin: 0;
    padding-left: 18px;
    color: var(--bad);
    font-size: 12px;
  }

  .link {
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
