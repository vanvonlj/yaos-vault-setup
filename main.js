const { Modal, Notice, Platform, Plugin } = require("obsidian");

const profileHash = "7ef062693114270513166fe76ff127171fbd6f4f72ce74f26c3f90707aee5b8d";
const profileParts = 23;
const folderIconsHash = "f6f0fd666f611cada2307ceb816ed7082211a37f139acc62eb344576e5955ebd";
const snippetsHash = "a3290c202c840b6b740188b25412af7dca94123b1de316049605deff5cd69af2";

class ApplyModal extends Modal {
  constructor(app, apply) {
    super(app);
    this.apply = apply;
  }

  onOpen() {
    this.contentEl.createEl("h2", { text: "Apply vault setup?" });
    this.contentEl.createEl("p", {
      text: "Install the pc-omarchy theme, CSS snippets, folder icons, and compatible community plugins. Existing files with different contents will be preserved.",
    });
    const button = this.contentEl.createEl("button", { text: "Install" });
    button.onclick = async () => {
      button.disabled = true;
      try {
        await this.apply();
        this.close();
      } catch (error) {
        new Notice(error.message, 8000);
        button.disabled = false;
      }
    };
  }
}

module.exports = class VaultSetup extends Plugin {
  onload() {
    const style = document.createElement("style");
    style.textContent = '.nav-folder:has(> .nav-folder-title[data-path="Vault Setup Profile"]) { display: none; }';
    document.head.appendChild(style);
    this.register(() => style.remove());
    this.addCommand({
      id: "apply",
      name: "Apply vault setup",
      callback: () => new ApplyModal(this.app, () => this.apply()).open(),
    });
  }

  async apply() {
    const { vault } = this.app;
    const chunks = [];
    for (let i = 1; i <= profileParts; i++) {
      const note = vault.getAbstractFileByPath(`Vault Setup Profile/Part ${i}.md`);
      if (!note || note.extension !== "md") throw new Error("Wait for YAOS to sync every setup profile part.");
      const chunk = (await vault.read(note)).trim();
      if (chunk.length > 1_000_000 || !/^[A-Za-z0-9+/=]+$/.test(chunk)) {
        throw new Error("Invalid setup profile part.");
      }
      chunks.push(chunk);
    }

    const compressed = Uint8Array.from(atob(chunks.join("")), char => char.charCodeAt(0));
    const hash = await crypto.subtle.digest("SHA-256", compressed);
    const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    if (digest !== profileHash) throw new Error("Setup profile does not match the trusted pc-omarchy export.");
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
    const profile = await new Response(stream).json();

    const snippetsNote = vault.getAbstractFileByPath("Vault Setup Profile/CSS Snippets.md");
    if (!snippetsNote || snippetsNote.extension !== "md") throw new Error("Wait for YAOS to sync the CSS snippets profile.");
    const snippetsPayload = (await vault.read(snippetsNote)).trim();
    if (snippetsPayload.length > 1_000_000) throw new Error("Invalid CSS snippets profile.");
    const snippetsDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(snippetsPayload));
    const snippetsHex = Array.from(new Uint8Array(snippetsDigest), byte => byte.toString(16).padStart(2, "0")).join("");
    if (snippetsHex !== snippetsHash) throw new Error("CSS snippets do not match the trusted pc-omarchy export.");

    const snippets = JSON.parse(snippetsPayload).map(({name, enabled, css}) => ({
      name,
      folder: "snippets",
      files: {[`${name}.css`]: css},
      snippetEnabled: enabled,
    }));
    const iconNote = vault.getAbstractFileByPath("Vault Setup Profile/Folder Icons.md");
    if (!iconNote || iconNote.extension !== "md") throw new Error("Wait for YAOS to sync the folder icons profile.");
    const iconPayload = (await vault.read(iconNote)).trim();
    if (iconPayload.length > 10_000) throw new Error("Invalid folder icons profile.");
    const iconHash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(iconPayload));
    const iconHex = Array.from(new Uint8Array(iconHash), byte => byte.toString(16).padStart(2, "0")).join("");
    if (iconHex !== folderIconsHash) throw new Error("Folder icons do not match the trusted pc-omarchy export.");
    const folderIcons = JSON.parse(iconPayload);
    const sets = [profile.theme, ...profile.plugins.filter(plugin => !Platform.isMobile || !plugin.desktopOnly), ...snippets];
    const missing = [];
    const skipped = [];
    for (const set of sets) {
      const additions = [];
      let differs = false;
      const folder = `${vault.configDir}/${set.folder}`;
      for (const [file, encoded] of Object.entries(set.files)) {
        const path = `${folder}/${file}`;
        const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
        if (await vault.adapter.exists(path)) {
          const current = new Uint8Array(await vault.adapter.readBinary(path));
          if (current.length !== bytes.length || current.some((byte, index) => byte !== bytes[index])) differs = true;
        } else {
          additions.push({ path, bytes });
        }
      }
      if (differs) skipped.push(set.name);
      else missing.push({ set, folder, additions });
    }

    for (const { set, folder, additions } of missing) {
      const parent = `${vault.configDir}/${set.folder.split("/")[0]}`;
      if (!await vault.adapter.exists(parent)) await vault.adapter.mkdir(parent);
      if (!await vault.adapter.exists(folder)) await vault.adapter.mkdir(folder);
      for (const { path, bytes } of additions) await vault.adapter.writeBinary(path, bytes.buffer);
    }

    const iconizeId = "obsidian-icon-folder";
    const iconizeFolder = `${vault.configDir}/plugins/${iconizeId}`;
    const iconizePath = `${iconizeFolder}/data.json`;
    const plugins = this.app.plugins;
    let restartIconize = false;
    if (await vault.adapter.exists(`${iconizeFolder}/manifest.json`)) {
      const activeIconize = plugins.plugins?.[iconizeId];
      const current = activeIconize?.getData?.() ?? (await vault.adapter.exists(iconizePath)
        ? JSON.parse(await vault.adapter.read(iconizePath))
        : {});
      const merged = {...folderIcons.assignments, ...current, settings: current.settings ?? {}};
      if (merged.Pocket === "TiMicrophone2") merged.Pocket = "LiMic";
      if (merged.Pocket?.iconName === "TiMicrophone2") {
        merged.Pocket = {...merged.Pocket, iconName: "LiMic"};
      }
      if (Object.keys(merged).some(key => merged[key] !== current[key])) {
        if (activeIconize) {
          await plugins.disablePlugin(iconizeId);
          restartIconize = true;
        }
        try {
          await vault.adapter.write(iconizePath, JSON.stringify(merged, null, 2));
        } finally {
          if (restartIconize) await plugins.enablePlugin(iconizeId);
        }
      }
    }

    await plugins.loadManifests();
    for (const { set } of missing) {
      if (set.id && !(set.id === iconizeId && restartIconize)) await plugins.enablePluginAndSave(set.id);
    }
    if (!skipped.includes(profile.theme.name)) await this.app.customCss.setTheme(profile.theme.name);
    await this.app.customCss.loadSnippets();
    for (const { set } of missing) {
      if (set.snippetEnabled !== undefined) this.app.customCss.setCssEnabledStatus(set.name, set.snippetEnabled);
    }
    new Notice(skipped.length ? `Applied setup. Left existing versions of ${skipped.join(", ")} alone. Reopen Obsidian to refresh folder icons.` : "Vault setup applied. Reopen Obsidian to refresh folder icons.", 8000);
  }
};
