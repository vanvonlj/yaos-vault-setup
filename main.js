const { Modal, Notice, Platform, Plugin } = require("obsidian");

const profileHash = "7ef062693114270513166fe76ff127171fbd6f4f72ce74f26c3f90707aee5b8d";
const profileParts = 23;

class ApplyModal extends Modal {
  constructor(app, apply) {
    super(app);
    this.apply = apply;
  }

  onOpen() {
    this.contentEl.createEl("h2", { text: "Apply vault setup?" });
    this.contentEl.createEl("p", {
      text: "Install the pc-omarchy theme and compatible community plugins. Existing files with different contents will be preserved.",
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

    const sets = [profile.theme, ...profile.plugins.filter(plugin => !Platform.isMobile || !plugin.desktopOnly)];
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

    await this.app.plugins.loadManifests();
    for (const { set } of missing) {
      if (set.id) await this.app.plugins.enablePluginAndSave(set.id);
    }
    if (!skipped.includes(profile.theme.name)) await this.app.customCss.setTheme(profile.theme.name);
    new Notice(skipped.length ? `Applied setup. Left existing versions of ${skipped.join(", ")} alone.` : "Vault setup applied.", 8000);
  }
};
