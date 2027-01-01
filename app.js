(() => {
  const STORAGE_KEY = "contatti_emergenza_pn_comina_v1";
  const UPDATE_DATE_KEY = "contatti_emergenza_pn_comina_updated_v1";
  const APP_BUILD = "2027-01-01-v6";
  const OBF_MAGIC = "EPN_OBF_V1";
  const OBF_KEY = "PN_COMINA_OBF_2027";
  const isReadOnly = document.documentElement.dataset.mode === "readonly";

  let contatti = loadContatti();
  let selectedGroup = "";
  let activeQuery = "";
  let editingIndex = null;

  const $ = (id) => document.getElementById(id);
  const searchInputs = [...document.querySelectorAll(".sync-search")];
  const clearBtns = [...document.querySelectorAll(".sync-clear")];
  const chipContainers = [...document.querySelectorAll(".sync-chips")];
  const groupSelect = $("groupSelect");
  const listTitle = $("listTitle");
  const gruppiList = $("gruppiList");
  const listEl = $("list");
  const statsEl = $("stats");
  const savedBadge = $("savedBadge");
  const toastEl = $("toast");
  const ioDropdown = $("ioDropdown");
  const ioToggleBtn = $("ioToggleBtn");
  const importInput = $("importInput");
  const updateMonthSelect = $("updateMonthSelect");
  const updateYearSelect = $("updateYearSelect");

  let toastTimer = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escapeRegExp(str) {
    return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function normalizeText(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9@._+\-\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function bytesToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function xorWithKey(bytes, saltBytes) {
    const keyBytes = new TextEncoder().encode(OBF_KEY);
    const out = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      const k = keyBytes[i % keyBytes.length] ^ saltBytes[i % saltBytes.length];
      out[i] = bytes[i] ^ k;
    }
    return out;
  }

  function obfuscateBackupPayload(payloadObj) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const plain = new TextEncoder().encode(JSON.stringify(payloadObj));
    const masked = xorWithKey(plain, salt);
    return {
      format: OBF_MAGIC,
      salt: bytesToBase64(salt),
      data: bytesToBase64(masked)
    };
  }

  function deobfuscateBackupPayload(obfObj) {
    if (obfObj?.format !== OBF_MAGIC) throw new Error("Formato non riconosciuto");
    const salt = base64ToBytes(obfObj.salt);
    const masked = base64ToBytes(obfObj.data);
    const plain = xorWithKey(masked, salt);
    return JSON.parse(new TextDecoder().decode(plain));
  }

  function extractContactsList(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.contatti)) return parsed.contatti;
    return null;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[data-dynamic-src="${src}"]`)) { resolve(); return; }
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.dataset.dynamicSrc = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Errore caricamento " + src));
      document.head.appendChild(s);
    });
  }

  async function ensurePdfLibraries() {
    if (window.jspdf?.jsPDF && typeof window.jspdf.jsPDF.API?.autoTable === "function") return true;
    try {
      if (!window.jspdf?.jsPDF) {
        await loadScript("https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js");
      }
      if (typeof window.jspdf?.jsPDF?.API?.autoTable !== "function") {
        await loadScript("https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js");
      }
      return Boolean(window.jspdf?.jsPDF && typeof window.jspdf.jsPDF.API?.autoTable === "function");
    } catch {
      return false;
    }
  }

  function scoreContact(contact, rawQuery) {
    const q = normalizeText(rawQuery);
    if (!q) return 0;
    const terms = q.split(" ").filter(Boolean);
    const nameNorm = normalizeText(contact.nome);
    const groupNorm = normalizeText(contact.gruppo);
    const hayNorm = normalizeText([
      contact.nome, contact.gruppo, contact.indirizzo,
      contact.tel, contact.cel, contact.email, contact.famiglia, contact.emergenza
    ].join(" "));

    let score = 0;
    for (const term of terms) {
      if (term.length === 1) {
        const re = new RegExp(`(^|\\s)${escapeRegExp(term)}`, "i");
        if (!re.test(hayNorm)) return -1;
        score += re.test(nameNorm) ? 5 : 1;
      } else {
        if (!hayNorm.includes(term)) return -1;
        if (nameNorm.includes(term)) score += 10;
        else if (groupNorm.includes(term)) score += 6;
        else score += 3;
      }
    }
    return score;
  }

  function highlightText(text, rawQuery) {
    const raw = String(text || "");
    const terms = normalizeText(rawQuery).split(" ").filter((t) => t.length >= 2);
    if (!terms.length || !raw) return escapeHtml(raw);
    const pattern = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
    const parts = raw.split(pattern);
    return parts.map((part, i) => (i % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part))).join("");
  }

  function splitSurnameGiven(fullName) {
    const clean = String(fullName || "").trim().replace(/\s+/g, " ");
    if (!clean) return { surname: "", given: "", sortKey: "" };
    const parts = clean.split(" ");
    if (parts.length === 1) return { surname: parts[0], given: "", sortKey: parts[0].toLowerCase() };

    const particles = new Set([
      "de", "del", "della", "delle", "dello", "dei", "degli",
      "di", "da", "dal", "dalla", "lo", "la", "le", "van", "von"
    ]);
    let idx = parts.length - 1;
    while (idx > 1 && particles.has(parts[idx - 1].toLowerCase())) idx--;

    const surname = parts.slice(idx).join(" ");
    const given = parts.slice(0, idx).join(" ");
    return { surname, given, sortKey: `${surname} ${given}`.toLowerCase() };
  }

  function getGroupSurname(group) {
    const clean = String(group || "").trim().replace(/\s+/g, " ");
    if (!clean) return "Senza gruppo";
    return splitSurnameGiven(clean).surname || clean;
  }

  function loadContatti() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const list = extractContactsList(parsed);
        if (list) return list;
      }
    } catch {}
    return [];
  }

  function saveContatti(msg = "Salvato in locale") {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(contatti));
    if (savedBadge) savedBadge.textContent = msg;
    showToast(msg);
    refreshKpis();
    refreshGroups();
    render();
  }

  function refreshKpis() {
    const totalEl = $("kpiTotal");
    const groupsEl = $("kpiGroups");
    const emergEl = $("kpiEmergency");
    if (totalEl) totalEl.textContent = String(contatti.length);
    if (groupsEl) {
      const set = new Set(contatti.map((c) => (c.gruppo || "").trim()).filter(Boolean));
      groupsEl.textContent = String(set.size);
    }
    if (emergEl) {
      const count = contatti.filter((c) => (c.emergenza || "").trim().length > 0).length;
      emergEl.textContent = String(count);
    }
  }

  function updateNetworkIndicator() {
    const online = navigator.onLine;
    document.querySelectorAll(".net-dot").forEach((dot) => dot.classList.toggle("offline", !online));
    document.querySelectorAll(".net-label").forEach((el) => { el.textContent = online ? "Online" : "Offline"; });
  }

  function getUpdateLabel() {
    if (isReadOnly) return $("updateFixedLabel")?.textContent?.trim() || "Gennaio 2027";
    const m = updateMonthSelect?.options[updateMonthSelect.selectedIndex]?.text || updateMonthSelect?.value || "";
    const y = updateYearSelect?.value || "";
    return `${m} ${y}`.trim();
  }

  function initUpdateSelectors() {
    if (!updateMonthSelect || !updateYearSelect) return;
    const now = new Date();
    const currentYear = now.getFullYear();
    const years = [];
    for (let y = currentYear + 1; y >= 2023; y--) years.push(String(y));
    updateYearSelect.innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join("");

    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(UPDATE_DATE_KEY) || "null"); } catch {}

    updateMonthSelect.value = saved?.month || String(now.getMonth() + 1).padStart(2, "0");
    updateYearSelect.value = saved?.year || String(currentYear);

    const persist = () => localStorage.setItem(UPDATE_DATE_KEY, JSON.stringify({
      month: updateMonthSelect.value,
      year: updateYearSelect.value
    }));
    updateMonthSelect.addEventListener("change", persist);
    updateYearSelect.addEventListener("change", persist);
  }

  function showView(view) {
    document.documentElement.classList.toggle("view-list", view === "list");
    window.scrollTo({ top: 0, behavior: "auto" });
    if (view === "list") render();
  }

  function setDropdownOpen(open) {
    if (!ioDropdown || !ioToggleBtn) return;
    ioDropdown.classList.toggle("open", open);
    ioToggleBtn.setAttribute("aria-expanded", String(open));
  }

  async function copyToClipboard(text, label) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} copiato`);
    } catch {
      prompt(`Copia ${label.toLowerCase()}:`, text);
    }
  }

  function formatContactShareText(c) {
    return [
      `${c.nome || "Contatto"} (${c.gruppo || "Senza gruppo"})`,
      c.cel ? `Cel: ${c.cel}` : "",
      c.tel ? `Tel: ${c.tel}` : "",
      c.email ? `Email: ${c.email}` : "",
      c.indirizzo ? `Indirizzo: ${c.indirizzo}` : "",
      c.famiglia ? `Famiglia: ${c.famiglia}` : "",
      c.emergenza ? `Emergenza: ${c.emergenza}` : ""
    ].filter(Boolean).join("\n");
  }

  function refreshGroups() {
    const counts = new Map();
    contatti.forEach((c) => {
      if (c.gruppo) counts.set(c.gruppo, (counts.get(c.gruppo) || 0) + 1);
    });
    const groups = [...counts.keys()].sort((a, b) => a.localeCompare(b, "it", { sensitivity: "base" }));
    if (selectedGroup && !groups.includes(selectedGroup)) selectedGroup = "";

    groupSelect.innerHTML = [
      `<option value="">Tutti i gruppi (${contatti.length})</option>`,
      ...groups.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)} (${counts.get(g)})</option>`)
    ].join("");
    groupSelect.value = selectedGroup;

    const chipsHtml = [
      `<button type="button" class="chip ${selectedGroup === "" ? "active" : ""}" data-group="">Tutti</button>`,
      ...groups.map((g) => `<button type="button" class="chip ${selectedGroup === g ? "active" : ""}" data-group="${escapeHtml(g)}">${escapeHtml(g)}</button>`)
    ].join("");

    chipContainers.forEach((box) => {
      box.innerHTML = chipsHtml;
      box.querySelectorAll(".chip").forEach((btn) => {
        btn.addEventListener("click", () => {
          selectedGroup = btn.dataset.group || "";
          refreshGroups();
          render();
        });
      });
    });

    if (gruppiList) {
      gruppiList.innerHTML = groups.map((g) => `<option value="${escapeHtml(g)}"></option>`).join("");
    }
    listTitle.textContent = selectedGroup ? `Gruppo ${selectedGroup}` : "Elenco contatti";
  }

  function syncSearchValues(val) {
    searchInputs.forEach((inp) => { if (inp.value !== val) inp.value = val; });
    clearBtns.forEach((btn) => btn.classList.toggle("visible", val.length > 0));
  }

  function runSearch(inp) {
    const q = (inp?.value || "").trim();
    syncSearchValues(q);
    activeQuery = q;
    showView("list");
  }

  function render() {
    const normalizedQuery = normalizeText(activeQuery);
    const filtered = contatti
      .map((c, idx) => ({ c, idx, score: scoreContact(c, normalizedQuery) }))
      .filter(({ c, score }) => (!selectedGroup || c.gruppo === selectedGroup) && score >= 0);

    if (normalizedQuery) {
      filtered.sort((a, b) => b.score - a.score || splitSurnameGiven(a.c.nome).sortKey.localeCompare(splitSurnameGiven(b.c.nome).sortKey, "it", { sensitivity: "base" }));
    }

    statsEl.textContent = activeQuery
      ? `${filtered.length} risultati per "${activeQuery}" (su ${contatti.length})`
      : `${filtered.length} contatti su ${contatti.length}`;

    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty">${
        contatti.length === 0
          ? (isReadOnly ? "Nessun contatto in locale. Usa «Importa backup» in basso." : "Nessun contatto salvato. Usa «+ Nuovo contatto» o importa un backup.")
          : "Nessun contatto corrisponde ai filtri."
      }</div>`;
      return;
    }

    listEl.innerHTML = filtered.map(({ c, idx }) => {
      const mapsUrl = c.indirizzo ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.indirizzo)}` : "";
      const editBtn = !isReadOnly ? `<button type="button" class="btn-sm" data-edit="${idx}">Modifica</button>` : "";
      const primaryPhone = c.cel || c.tel || "";
      const hasEmergency = Boolean((c.emergenza || "").trim());

      return `
        <article class="card ${hasEmergency ? "has-emergency" : ""}">
          <div class="card-head">
            <div class="name">${highlightText(c.nome, activeQuery)}</div>
            <div class="card-actions">
              <span class="badge">${highlightText(c.gruppo || "Senza gruppo", activeQuery)}</span>
              ${editBtn}
            </div>
          </div>
          ${c.indirizzo ? `<div class="row"><span class="label">Indirizzo</span><a href="${mapsUrl}" target="_blank" rel="noopener">${highlightText(c.indirizzo, activeQuery)}</a></div>` : ""}
          ${(c.cel || c.tel) ? `
            <div class="row">
              <span class="label">Telefono</span>
              <div class="phones">
                ${c.cel ? `<a class="phone-btn" href="tel:${escapeHtml(c.cel)}">Cel ${highlightText(c.cel, activeQuery)}</a>` : ""}
                ${c.tel ? `<a class="phone-btn" href="tel:${escapeHtml(c.tel)}">Tel ${highlightText(c.tel, activeQuery)}</a>` : ""}
                <button type="button" class="copy-btn" data-copy="${escapeHtml(primaryPhone)}" data-copy-label="Telefono">Copia</button>
              </div>
            </div>` : ""}
          ${c.email ? `
            <div class="row">
              <span class="label">Email</span>
              <div class="inline-actions">
                <a href="mailto:${escapeHtml(c.email)}">${highlightText(c.email, activeQuery)}</a>
                <button type="button" class="copy-btn" data-copy="${escapeHtml(c.email)}" data-copy-label="Email">Copia</button>
              </div>
            </div>` : ""}
          ${c.famiglia ? `<div class="row"><span class="label">Famiglia</span><span>${highlightText(c.famiglia, activeQuery)}</span></div>` : ""}
          ${hasEmergency ? `<div class="emergency-box"><div class="label">Emergenza</div><div>${highlightText(c.emergenza, activeQuery)}</div></div>` : ""}
          <div class="card-footer">
            <span class="label">${hasEmergency ? "Emergenza presente" : "Scheda contatto"}</span>
            <button type="button" class="btn-sm" data-share-contact="${idx}">Condividi scheda</button>
          </div>
        </article>
      `;
    }).join("");

    listEl.querySelectorAll("[data-copy]").forEach((btn) => {
      btn.addEventListener("click", () => copyToClipboard(btn.dataset.copy, btn.dataset.copyLabel));
    });

    listEl.querySelectorAll("[data-share-contact]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const c = contatti[Number(btn.dataset.shareContact)];
        if (!c) return;
        const text = formatContactShareText(c);
        if (navigator.share) {
          try { await navigator.share({ title: c.nome || "Contatto", text }); return; }
          catch (err) { if (err?.name === "AbortError") return; }
        }
        await copyToClipboard(text, "Scheda");
      });
    });

    if (!isReadOnly) {
      listEl.querySelectorAll("[data-edit]").forEach((btn) => {
        btn.addEventListener("click", () => openEdit(Number(btn.dataset.edit)));
      });
    }
  }

  searchInputs.forEach((inp) => {
    inp.addEventListener("input", () => {
      syncSearchValues(inp.value);
      if (document.documentElement.classList.contains("view-list")) {
        activeQuery = inp.value.trim();
        render();
      }
    });
  });

  clearBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      syncSearchValues("");
      activeQuery = "";
      if (document.documentElement.classList.contains("view-list")) render();
    });
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      const target = document.documentElement.classList.contains("view-list") ? $("listSearchInput") : $("homeSearchInput");
      target?.focus();
    } else if (e.key === "Escape") {
      setDropdownOpen(false);
    }
  });

  $("homeSearchForm")?.addEventListener("submit", (e) => { e.preventDefault(); runSearch($("homeSearchInput")); });
  $("listSearchForm")?.addEventListener("submit", (e) => { e.preventDefault(); runSearch($("listSearchInput")); });
  groupSelect?.addEventListener("change", () => { selectedGroup = groupSelect.value || ""; refreshGroups(); showView("list"); });
  $("openAllBtn")?.addEventListener("click", () => { selectedGroup = ""; activeQuery = ""; syncSearchValues(""); refreshGroups(); showView("list"); });
  $("backHomeBtn")?.addEventListener("click", () => showView("home"));

  ioToggleBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setDropdownOpen(!ioDropdown.classList.contains("open"));
  });
  document.addEventListener("click", (e) => {
    if (ioDropdown && !ioDropdown.contains(e.target)) setDropdownOpen(false);
  });

  $("importBtn")?.addEventListener("click", (e) => { e.stopPropagation(); importInput?.click(); });
  importInput?.addEventListener("change", async (e) => {
    setDropdownOpen(false);
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const source = parsed && parsed.format === OBF_MAGIC
        ? deobfuscateBackupPayload(parsed)
        : parsed;

      const list = extractContactsList(source);
      if (!list) throw new Error("Struttura non valida");

      contatti = list;
      saveContatti("Backup importato!");
      showView("list");
    } catch {
      showToast("File JSON non valido");
    }
  });

  let openEdit = () => {};
  if (!isReadOnly) {
    const editDialog = $("editDialog");
    const editForm = $("editForm");
    const deleteBtn = $("deleteBtn");

    openEdit = (index) => {
      setDropdownOpen(false);
      editingIndex = index;
      if (index === null) {
        $("modalTitle").textContent = "Nuovo contatto";
        editForm.reset();
        if (selectedGroup) $("fGruppo").value = selectedGroup;
        deleteBtn.style.visibility = "hidden";
      } else {
        const c = contatti[index];
        $("modalTitle").textContent = "Modifica contatto";
        $("fNome").value = c.nome || "";
        $("fGruppo").value = c.gruppo || "";
        $("fIndirizzo").value = c.indirizzo || "";
        $("fCel").value = c.cel || "";
        $("fTel").value = c.tel || "";
        $("fEmail").value = c.email || "";
        $("fFamiglia").value = c.famiglia || "";
        $("fEmergenza").value = c.emergenza || "";
        deleteBtn.style.visibility = "visible";
      }
      editDialog.showModal();
    };

    $("addBtn")?.addEventListener("click", () => openEdit(null));
    $("closeModalBtn")?.addEventListener("click", () => editDialog.close());
    $("cancelBtn")?.addEventListener("click", () => editDialog.close());

    editForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      const updated = {
        nome: $("fNome").value.trim(),
        gruppo: $("fGruppo").value.trim(),
        indirizzo: $("fIndirizzo").value.trim(),
        cel: $("fCel").value.trim(),
        tel: $("fTel").value.trim(),
        email: $("fEmail").value.trim(),
        famiglia: $("fFamiglia").value.trim(),
        emergenza: $("fEmergenza").value.trim()
      };
      if (editingIndex === null) contatti.unshift(updated);
      else contatti[editingIndex] = updated;
      editDialog.close();
      saveContatti("Contatto salvato!");
    });

    deleteBtn?.addEventListener("click", () => {
      if (editingIndex === null) return;
      if (confirm(`Vuoi eliminare "${contatti[editingIndex].nome}"?`)) {
        contatti.splice(editingIndex, 1);
        editDialog.close();
        saveContatti("Contatto eliminato!");
      }
    });

    $("exportBtn")?.addEventListener("click", () => {
      setDropdownOpen(false);
      try {
        const payload = {
          app: "Contatti di emergenza – Pordenone Comina",
          versione: 1,
          aggiornato: getUpdateLabel(),
          contatti
        };
        const obfuscated = obfuscateBackupPayload(payload);
        const blob = new Blob([JSON.stringify(obfuscated, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "contatti-emergenza-backup.obf.json";
        a.click();
        URL.revokeObjectURL(url);
        showToast("Backup esportato");
      } catch {
        showToast("Errore durante l'esportazione");
      }
    });

    $("exportPdfBtn")?.addEventListener("click", async () => {
      setDropdownOpen(false);
      if (!contatti.length) {
        showToast("Nessun contatto da esportare");
        return;
      }

      const ready = await ensurePdfLibraries();
      if (!ready) {
        showView("list");
        setTimeout(() => window.print(), 120);
        return;
      }

      const jsPDFCtor = window.jspdf.jsPDF;
      const doc = new jsPDFCtor({ orientation: "landscape", unit: "mm", format: "a4" });

      const groupsMap = new Map();
      contatti.forEach((c) => {
        const rawGroup = String(c.gruppo || "").trim() || "Senza gruppo";
        if (!groupsMap.has(rawGroup)) groupsMap.set(rawGroup, []);
        groupsMap.get(rawGroup).push(c);
      });

      const sortedGroups = [...groupsMap.keys()].sort((a, b) =>
        getGroupSurname(a).localeCompare(getGroupSurname(b), "it", { sensitivity: "base" })
      );

      const body = [];
      for (const groupName of sortedGroups) {
        const groupSurname = getGroupSurname(groupName);
        const members = [...groupsMap.get(groupName)].sort((a, b) =>
          splitSurnameGiven(a.nome).sortKey.localeCompare(splitSurnameGiven(b.nome).sortKey, "it", { sensitivity: "base" })
        );

        body.push([{
          content: `Gruppo ${groupSurname} (${members.length})`,
          colSpan: 8,
          styles: {
            fillColor: [219, 234, 254],
            textColor: [29, 78, 216],
            fontStyle: "bold",
            fontSize: 8.5,
            cellPadding: { top: 2.2, bottom: 1.8, left: 2.5, right: 2.5 }
          }
        }]);

        for (const c of members) {
          const { surname, given } = splitSurnameGiven(c.nome);
          const formattedName = given ? `${surname}, ${given}` : (surname || c.nome || "");
          body.push([
            formattedName,
            groupSurname,
            c.cel || "",
            c.tel || "",
            c.email || "",
            c.indirizzo || "",
            c.famiglia || "",
            c.emergenza || ""
          ]);
        }
      }

      const title = `Contatti di emergenza · Pordenone Comina (${getUpdateLabel()})`;
      doc.setFontSize(12);
      doc.text(title, 8, 12);
      doc.autoTable({
        startY: 16,
        margin: { left: 8, right: 8 },
        head: [["Cognome, Nome", "Gruppo", "Cel", "Tel", "Email", "Indirizzo", "Famiglia", "Emergenza"]],
        body,
        styles: { fontSize: 7.2, cellPadding: 1.6, overflow: "linebreak", valign: "top" },
        didParseCell: (data) => {
          if (data.section === "body" && data.column.index === 1) {
            data.cell.styles.textColor = [29, 78, 216];
            data.cell.styles.fontStyle = "bold";
          }
        },
        didDrawPage: (data) => {
          const pageCount = doc.internal.getNumberOfPages();
          doc.setFontSize(8);
          doc.setTextColor(100, 116, 139);
          doc.text(`Pagina ${data.pageNumber} di ${pageCount}`, doc.internal.pageSize.getWidth() - 8, doc.internal.pageSize.getHeight() - 6, { align: "right" });
        }
      });
      doc.save("contatti-emergenza-pordenone-comina.pdf");
      showToast("PDF generato");
    });

    $("shareReadOnlyBtn")?.addEventListener("click", async () => {
      setDropdownOpen(false);
      const shareUrl = new URL("./readonly.html", window.location.href).toString();
      if (navigator.share) {
        try { await navigator.share({ title: "Contatti di emergenza – Pordenone Comina", url: shareUrl }); return; }
        catch (err) { if (err?.name === "AbortError") return; }
      }
      await copyToClipboard(shareUrl, "Link sola lettura");
    });

    $("resetBtn")?.addEventListener("click", () => {
      setDropdownOpen(false);
      if (confirm("Vuoi svuotare l'elenco salvato in locale su questo dispositivo?")) {
        localStorage.removeItem(STORAGE_KEY);
        contatti = [];
        selectedGroup = "";
        activeQuery = "";
        syncSearchValues("");
        refreshKpis();
        refreshGroups();
        render();
        showToast("Elenco locale svuotato");
      }
    });
  }

  window.addEventListener("online", updateNetworkIndicator);
  window.addEventListener("offline", updateNetworkIndicator);

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register(`./sw.js?v=${APP_BUILD}`).catch(() => {});
    });
  }

  updateNetworkIndicator();
  initUpdateSelectors();
  refreshKpis();
  refreshGroups();
  render();
})();