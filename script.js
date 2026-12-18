// ============================================================================
// CONFIGURAÇÕES GERAIS
// ============================================================================
const ADMIN_PASSWORD = "admin123"; // Altere a senha aqui se desejar
const STORAGE_VIDEOS_KEY = "portal_reforma_videos_v1";
const STORAGE_WATCHED_KEY = "portal_reforma_watched_v1";
const DB_NAME = "PortalReformaOBS_DB";
const DB_STORE = "video_blobs";

// Estado da aplicação
let videos = [];
let watchedIds = new Set();
let isAdmin = false;
let activeModule = "todos";
let activeStatus = "todos";
let searchQuery = "";
let currentPlayingVideo = null;
let activeObjectUrl = null;

// Dados temporários do upload de vídeo do OBS no formulário
let pendingFile = null;
let pendingThumbnail = "";
let pendingDuration = "";

// ============================================================================
// INDEXEDDB — ARMAZENAMENTO DOS ARQUIVOS DE VÍDEO DO OBS STUDIO
// ============================================================================
function openVideoDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveVideoBlob(id, file) {
  const db = await openVideoDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).put(file, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getVideoBlob(id) {
  const db = await openVideoDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readonly");
    const req = tx.objectStore(DB_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function deleteVideoBlob(id) {
  const db = await openVideoDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ============================================================================
// UTILITÁRIOS (THUMBNAIL, DURAÇÃO, TIMESTAMPS, TOAST)
// ============================================================================
function formatDuration(seconds) {
  if (!seconds || isNaN(seconds)) return "";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function extractVideoMetadata(file) {
  return new Promise((resolve) => {
    const tempUrl = URL.createObjectURL(file);
    const vid = document.createElement("video");
    vid.preload = "metadata";
    vid.muted = true;
    vid.src = tempUrl;

    vid.onloadedmetadata = () => {
      const durationStr = formatDuration(vid.duration);
      const seekTime = Math.min(2, vid.duration / 4 || 0);
      vid.currentTime = seekTime;

      vid.onseeked = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = 480;
          canvas.height = 270;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
          const thumb = canvas.toDataURL("image/jpeg", 0.72);
          URL.revokeObjectURL(tempUrl);
          resolve({ thumbnail: thumb, duration: durationStr });
        } catch {
          URL.revokeObjectURL(tempUrl);
          resolve({ thumbnail: "", duration: durationStr });
        }
      };
    };

    vid.onerror = () => {
      URL.revokeObjectURL(tempUrl);
      resolve({ thumbnail: "", duration: "" });
    };
  });
}

function parseChapters(text) {
  if (!text) return [];
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—]?\s*(.*)$/);
      if (!match) return null;
      const parts = match[1].split(":").map(Number);
      let seconds = 0;
      if (parts.length === 3) {
        seconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
      } else {
        seconds = parts[0] * 60 + parts[1];
      }
      return { timeLabel: match[1], seconds, title: match[2] || "Capítulo" };
    })
    .filter(Boolean);
}

function convertGoogleDriveUrl(url) {
  const match = url.match(/drive\.google\.com\/file\/d\/([^/]+)/);
  if (match && match[1]) {
    return {
      isIframe: true,
      src: `https://drive.google.com/file/d/${match[1]}/preview`
    };
  }
  return { isIframe: false, src: url };
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.add("hidden"), 3000);
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ============================================================================
// PERSISTÊNCIA LOCAL (METADADOS E PROGRESSO)
// ============================================================================
function loadInitialData() {
  const savedVideos = localStorage.getItem(STORAGE_VIDEOS_KEY);
  const savedWatched = localStorage.getItem(STORAGE_WATCHED_KEY);

  if (savedVideos) {
    videos = JSON.parse(savedVideos);
  } else {
    // Exemplos iniciais para demonstrar o funcionamento
    videos = [
      {
        id: "demo-1",
        title: "Visão Geral: O que muda no Suporte na Virada da Reforma",
        module: "Visão Geral",
        sourceType: "path",
        sourceValue: "./videos/visao-geral-reforma.mp4",
        description:
          "Resumo prático das novas alíquotas de teste (IBS e CBS) e como orientar clientes nos primeiros chamados.",
        chaptersRaw: "00:00 - Introdução\n01:30 - Cronograma da transição\n04:00 - Principais dúvidas no suporte",
        thumbnail: "",
        duration: "06:15",
        createdAt: Date.now()
      },
      {
        id: "demo-2",
        title: "Emissão de NF-e com novos campos de IBS e CBS no ERP",
        module: "Notas Fiscais",
        sourceType: "path",
        sourceValue: "./videos/nfe-ibs-cbs.mp4",
        description:
          "Gravação de tela (OBS) mostrando o preenchimento dos novos grupos tributários e validação de rejeições comuns.",
        chaptersRaw: "00:00 - Parametrização fiscal\n02:10 - Teste de emissão\n05:00 - Tratando rejeições da SEFAZ",
        thumbnail: "",
        duration: "08:40",
        createdAt: Date.now() - 1000
      }
    ];
    saveVideosList();
  }

  if (savedWatched) {
    watchedIds = new Set(JSON.parse(savedWatched));
  }
}

function saveVideosList() {
  localStorage.setItem(STORAGE_VIDEOS_KEY, JSON.stringify(videos));
}

function saveWatchedList() {
  localStorage.setItem(STORAGE_WATCHED_KEY, JSON.stringify([...watchedIds]));
}

// ============================================================================
// RENDERIZAÇÃO DA INTERFACE
// ============================================================================
function updateProgress() {
  const total = videos.length;
  const done = videos.filter((v) => watchedIds.has(v.id)).length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  document.getElementById("progress-text").textContent = `${pct}% (${done}/${total})`;
  document.getElementById("progress-fill").style.width = `${pct}%`;
}

function getSourceLabel(type) {
  if (type === "local") return "OBS Local";
  if (type === "path") return "Servidor / Rede";
  return "Link / Nuvem";
}

function renderVideos() {
  const grid = document.getElementById("video-grid");
  const emptyState = document.getElementById("empty-state");

  const filtered = videos.filter((v) => {
    const matchModule = activeModule === "todos" || v.module === activeModule;
    const isWatched = watchedIds.has(v.id);
    const matchStatus =
      activeStatus === "todos" ||
      (activeStatus === "assistidos" && isWatched) ||
      (activeStatus === "pendentes" && !isWatched);

    const q = searchQuery.toLowerCase();
    const matchSearch =
      !q ||
      v.title.toLowerCase().includes(q) ||
      (v.description || "").toLowerCase().includes(q) ||
      v.module.toLowerCase().includes(q);

    return matchModule && matchStatus && matchSearch;
  });

  grid.innerHTML = "";

  if (filtered.length === 0) {
    emptyState.classList.remove("hidden");
  } else {
    emptyState.classList.add("hidden");
  }

  filtered.forEach((video) => {
    const isWatched = watchedIds.has(video.id);
    const card = document.createElement("article");
    card.className = "video-card";

    card.innerHTML = `
      <div class="card-thumb" data-play="${video.id}">
        ${
          video.thumbnail
            ? `<img src="${video.thumbnail}" alt="${escapeHtml(video.title)}" />`
            : `<div class="thumb-placeholder">Gravação OBS Studio<br><small>${escapeHtml(video.module)}</small></div>`
        }
        <div class="play-overlay">▶</div>
        ${isWatched ? `<span class="watched-pill">✓ Assistido</span>` : ""}
        ${video.duration ? `<span class="duration-badge">${escapeHtml(video.duration)}</span>` : ""}
      </div>

      <div class="card-body">
        <div class="card-meta">
          <span class="badge">${escapeHtml(video.module)}</span>
          <span class="source-tag">${getSourceLabel(video.sourceType)}</span>
        </div>
        <h3 class="card-title" data-play="${video.id}">${escapeHtml(video.title)}</h3>
        <p class="card-desc">${escapeHtml(video.description || "Sem descrição informada.")}</p>
      </div>

      <div class="card-footer">
        <button class="btn btn-sm ${isWatched ? "btn-secondary" : "btn-primary"}" data-play="${video.id}">
          ${isWatched ? "Rever Vídeo" : "Assistir Agora"}
        </button>

        <div class="admin-card-actions ${isAdmin ? "" : "hidden"}">
          <button class="btn-text" data-edit="${video.id}">Editar</button>
          <button class="btn-text danger" data-delete="${video.id}">Excluir</button>
        </div>
      </div>
    `;

    grid.appendChild(card);
  });

  updateProgress();
}

// ============================================================================
// PLAYER DE VÍDEO
// ============================================================================
async function openPlayer(videoId) {
  const video = videos.find((v) => v.id === videoId);
  if (!video) return;

  currentPlayingVideo = video;
  cleanupActiveObjectUrl();

  const videoEl = document.getElementById("video-element");
  const iframeEl = document.getElementById("iframe-element");
  const extraControls = document.getElementById("player-extra-controls");

  videoEl.pause();
  videoEl.removeAttribute("src");
  videoEl.load();
  iframeEl.src = "";

  document.getElementById("player-module").textContent = video.module;
  document.getElementById("player-title").textContent = video.title;
  document.getElementById("player-desc").textContent =
    video.description || "Nenhuma observação adicional cadastrada para este treinamento.";

  let useIframe = false;

  if (video.sourceType === "local") {
    const blob = await getVideoBlob(video.id);
    if (!blob) {
      showToast("Arquivo local não encontrado neste navegador. Reenvie pelo painel Admin.");
      return;
    }
    activeObjectUrl = URL.createObjectURL(blob);
    videoEl.src = activeObjectUrl;
  } else if (video.sourceType === "path") {
    videoEl.src = video.sourceValue;
  } else {
    const parsed = convertGoogleDriveUrl(video.sourceValue);
    if (parsed.isIframe) {
      useIframe = true;
      iframeEl.src = parsed.src;
    } else {
      videoEl.src = parsed.src;
    }
  }

  if (useIframe) {
    videoEl.classList.add("hidden");
    iframeEl.classList.remove("hidden");
    extraControls.querySelectorAll(".control-group").forEach((g) => g.classList.add("hidden"));
  } else {
    iframeEl.classList.add("hidden");
    videoEl.classList.remove("hidden");
    extraControls.querySelectorAll(".control-group").forEach((g) => g.classList.remove("hidden"));
    resetSpeedButtons();
  }

  // Renderizar Capítulos
  const chapters = parseChapters(video.chaptersRaw);
  const chaptersPanel = document.getElementById("player-chapters-panel");
  const chaptersList = document.getElementById("player-chapters-list");
  const layout = document.querySelector(".player-layout");

  chaptersList.innerHTML = "";
  if (chapters.length > 0 && !useIframe) {
    chaptersPanel.classList.remove("hidden");
    layout.classList.remove("no-chapters");
    chapters.forEach((ch) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <button type="button" class="chapter-btn" data-seek="${ch.seconds}">
          <span class="chapter-time">${escapeHtml(ch.timeLabel)}</span>
          <span>${escapeHtml(ch.title)}</span>
        </button>
      `;
      chaptersList.appendChild(li);
    });
  } else {
    chaptersPanel.classList.add("hidden");
    layout.classList.add("no-chapters");
  }

  updateWatchedButtonUI();
  openModal("modal-player");
}

function updateWatchedButtonUI() {
  if (!currentPlayingVideo) return;
  const btn = document.getElementById("btn-toggle-watched");
  const isWatched = watchedIds.has(currentPlayingVideo.id);
  btn.textContent = isWatched ? "✓ Assistido (Desmarcar)" : "Marcar como Assistido";
  btn.className = isWatched ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm";
}

function resetSpeedButtons() {
  const videoEl = document.getElementById("video-element");
  videoEl.playbackRate = 1;
  document.querySelectorAll(".btn-speed").forEach((b) => {
    b.classList.toggle("active", b.dataset.speed === "1");
  });
}

function cleanupActiveObjectUrl() {
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
}

// ============================================================================
// FORMULÁRIO ADMIN (NOVO / EDITAR VÍDEO)
// ============================================================================
function toggleSourceFields(type) {
  document.getElementById("source-local-group").classList.toggle("hidden", type !== "local");
  document.getElementById("source-path-group").classList.toggle("hidden", type !== "path");
  document.getElementById("source-url-group").classList.toggle("hidden", type !== "url");
}

function resetVideoForm() {
  document.getElementById("form-video").reset();
  document.getElementById("video-id").value = "";
  document.getElementById("form-modal-title").textContent = "Novo Vídeo Explicativo";
  document.getElementById("preview-meta").classList.add("hidden");
  document.getElementById("dropzone-text").textContent =
    "Clique aqui ou arraste o vídeo (.mp4, .webm, .mov)";
  pendingFile = null;
  pendingThumbnail = "";
  pendingDuration = "";
  toggleSourceFields("local");
}

function openEditVideo(videoId) {
  const video = videos.find((v) => v.id === videoId);
  if (!video) return;

  resetVideoForm();
  document.getElementById("form-modal-title").textContent = "Editar Vídeo";
  document.getElementById("video-id").value = video.id;
  document.getElementById("video-title").value = video.title;
  document.getElementById("video-module").value = video.module;
  document.getElementById("video-source-type").value = video.sourceType;
  document.getElementById("video-desc").value = video.description || "";
  document.getElementById("video-chapters").value = video.chaptersRaw || "";
  toggleSourceFields(video.sourceType);

  if (video.sourceType === "path") {
    document.getElementById("video-path").value = video.sourceValue || "";
  } else if (video.sourceType === "url") {
    document.getElementById("video-url").value = video.sourceValue || "";
  } else if (video.sourceType === "local") {
    pendingThumbnail = video.thumbnail || "";
    pendingDuration = video.duration || "";
    document.getElementById("dropzone-text").textContent =
      "Arquivo já salvo. Clique ou arraste outro apenas se quiser substituir.";
  }

  openModal("modal-video-form");
}

async function handleSelectedFile(file) {
  if (!file || !file.type.startsWith("video/")) {
    showToast("Selecione um arquivo de vídeo válido (.mp4, .webm, .mov).");
    return;
  }

  pendingFile = file;
  document.getElementById("dropzone-text").textContent = "Processando vídeo do OBS...";

  const meta = await extractVideoMetadata(file);
  pendingThumbnail = meta.thumbnail;
  pendingDuration = meta.duration;

  document.getElementById("dropzone-text").textContent = "Vídeo selecionado! Clique para trocar.";
  document.getElementById("preview-filename").textContent = file.name;
  document.getElementById("preview-duration").textContent = meta.duration
    ? `Duração detectada: ${meta.duration}`
    : "Vídeo pronto para salvar";

  const thumbImg = document.getElementById("preview-thumb");
  if (meta.thumbnail) {
    thumbImg.src = meta.thumbnail;
    thumbImg.classList.remove("hidden");
  } else {
    thumbImg.classList.add("hidden");
  }

  document.getElementById("preview-meta").classList.remove("hidden");
}

// ============================================================================
// MODAIS E EVENTOS
// ============================================================================
function openModal(id) {
  document.getElementById(id).classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id).classList.add("hidden");
  if (id === "modal-player") {
    const videoEl = document.getElementById("video-element");
    const iframeEl = document.getElementById("iframe-element");
    videoEl.pause();
    videoEl.removeAttribute("src");
    videoEl.load();
    iframeEl.src = "";
    cleanupActiveObjectUrl();
    currentPlayingVideo = null;
  }
}

function setAdminMode(active) {
  isAdmin = active;
  document.getElementById("admin-bar").classList.toggle("hidden", !active);
  document.getElementById("btn-admin-toggle").textContent = active
    ? "Admin Logado"
    : "Área do Admin";
  renderVideos();
}

function bindEvents() {
  // Fechar modais
  document.querySelectorAll(".close-modal").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.close));
  });

  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });

  // Botão Área do Admin
  document.getElementById("btn-admin-toggle").addEventListener("click", () => {
    if (isAdmin) {
      showToast("Você já está no modo Administrador.");
      return;
    }
    document.getElementById("admin-password").value = "";
    document.getElementById("login-error").classList.add("hidden");
    openModal("modal-login");
    setTimeout(() => document.getElementById("admin-password").focus(), 50);
  });

  // Login Admin
  document.getElementById("form-login").addEventListener("submit", (e) => {
    e.preventDefault();
    const pwd = document.getElementById("admin-password").value;
    if (pwd === ADMIN_PASSWORD) {
      setAdminMode(true);
      closeModal("modal-login");
      showToast("Modo Administrador ativado!");
    } else {
      document.getElementById("login-error").classList.remove("hidden");
    }
  });

  // Logout Admin
  document.getElementById("btn-admin-logout").addEventListener("click", () => {
    setAdminMode(false);
    showToast("Você saiu do modo Administrador.");
  });

  // Novo Vídeo
  document.getElementById("btn-new-video").addEventListener("click", () => {
    resetVideoForm();
    openModal("modal-video-form");
  });

  // Trocar origem do vídeo
  document.getElementById("video-source-type").addEventListener("change", (e) => {
    toggleSourceFields(e.target.value);
  });

  // Dropzone de upload OBS
  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("video-file");

  dropzone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => {
    if (e.target.files[0]) handleSelectedFile(e.target.files[0]);
  });

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    if (e.dataTransfer.files[0]) handleSelectedFile(e.dataTransfer.files[0]);
  });

  // Salvar Vídeo (Novo ou Edição)
  document.getElementById("form-video").addEventListener("submit", async (e) => {
    e.preventDefault();

    const existingId = document.getElementById("video-id").value;
    const title = document.getElementById("video-title").value.trim();
    const module = document.getElementById("video-module").value;
    const sourceType = document.getElementById("video-source-type").value;
    const description = document.getElementById("video-desc").value.trim();
    const chaptersRaw = document.getElementById("video-chapters").value.trim();

    let sourceValue = "";
    if (sourceType === "path") {
      sourceValue = document.getElementById("video-path").value.trim();
      if (!sourceValue) return showToast("Informe o caminho do vídeo na pasta/servidor.");
    } else if (sourceType === "url") {
      sourceValue = document.getElementById("video-url").value.trim();
      if (!sourceValue) return showToast("Informe o link do vídeo.");
    } else if (sourceType === "local") {
      if (!existingId && !pendingFile) {
        return showToast("Selecione um arquivo de vídeo gravado no OBS.");
      }
    }

    const id = existingId || "vid-" + Date.now();

    if (sourceType === "local" && pendingFile) {
      try {
        await saveVideoBlob(id, pendingFile);
      } catch (err) {
        console.error(err);
        return showToast("Erro ao salvar vídeo no navegador (verifique o espaço em disco).");
      }
    }

    const existingVideo = videos.find((v) => v.id === existingId);

    const videoObj = {
      id,
      title,
      module,
      sourceType,
      sourceValue,
      description,
      chaptersRaw,
      thumbnail: pendingThumbnail || (existingVideo ? existingVideo.thumbnail : ""),
      duration: pendingDuration || (existingVideo ? existingVideo.duration : ""),
      createdAt: existingVideo ? existingVideo.createdAt : Date.now()
    };

    if (existingId) {
      videos = videos.map((v) => (v.id === existingId ? videoObj : v));
      showToast("Vídeo atualizado com sucesso!");
    } else {
      videos.unshift(videoObj);
      showToast("Vídeo cadastrado com sucesso!");
    }

    saveVideosList();
    renderVideos();
    closeModal("modal-video-form");
  });

  // Delegação de eventos no Grid (Play, Editar, Excluir)
  document.getElementById("video-grid").addEventListener("click", async (e) => {
    const playEl = e.target.closest("[data-play]");
    if (playEl) {
      openPlayer(playEl.dataset.play);
      return;
    }

    const editEl = e.target.closest("[data-edit]");
    if (editEl) {
      openEditVideo(editEl.dataset.edit);
      return;
    }

    const delEl = e.target.closest("[data-delete]");
    if (delEl) {
      const id = delEl.dataset.delete;
      if (!confirm("Tem certeza que deseja excluir este vídeo?")) return;
      videos = videos.filter((v) => v.id !== id);
      watchedIds.delete(id);
      await deleteVideoBlob(id).catch(() => {});
      saveVideosList();
      saveWatchedList();
      renderVideos();
      showToast("Vídeo excluído.");
    }
  });

  // Busca e Filtros
  document.getElementById("search-input").addEventListener("input", (e) => {
    searchQuery = e.target.value;
    renderVideos();
  });

  document.getElementById("module-filters").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    document.querySelectorAll("#module-filters .chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    activeModule = chip.dataset.module;
    renderVideos();
  });

  document.getElementById("status-filter").addEventListener("change", (e) => {
    activeStatus = e.target.value;
    renderVideos();
  });

  // Controles do Player
  const videoEl = document.getElementById("video-element");

  document.getElementById("btn-back-10").addEventListener("click", () => {
    videoEl.currentTime = Math.max(0, videoEl.currentTime - 10);
  });

  document.getElementById("btn-fwd-10").addEventListener("click", () => {
    videoEl.currentTime = Math.min(videoEl.duration || Infinity, videoEl.currentTime + 10);
  });

  document.getElementById("btn-pip").addEventListener("click", async () => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await videoEl.requestPictureInPicture();
      } else {
        showToast("Picture-in-Picture não suportado neste navegador.");
      }
    } catch {
      showToast("Inicie o vídeo antes de fixar na tela.");
    }
  });

  document.querySelectorAll(".btn-speed").forEach((btn) => {
    btn.addEventListener("click", () => {
      videoEl.playbackRate = Number(btn.dataset.speed);
      document.querySelectorAll(".btn-speed").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    });
  });

  // Clique nos capítulos
  document.getElementById("player-chapters-list").addEventListener("click", (e) => {
    const btn = e.target.closest(".chapter-btn");
    if (!btn) return;
    videoEl.currentTime = Number(btn.dataset.seek);
    videoEl.play().catch(() => {});
  });

  // Marcar / Desmarcar como assistido
  document.getElementById("btn-toggle-watched").addEventListener("click", () => {
    if (!currentPlayingVideo) return;
    if (watchedIds.has(currentPlayingVideo.id)) {
      watchedIds.delete(currentPlayingVideo.id);
    } else {
      watchedIds.add(currentPlayingVideo.id);
    }
    saveWatchedList();
    updateWatchedButtonUI();
    renderVideos();
  });

  // Marca automaticamente ao terminar de assistir
  videoEl.addEventListener("ended", () => {
    if (currentPlayingVideo && !watchedIds.has(currentPlayingVideo.id)) {
      watchedIds.add(currentPlayingVideo.id);
      saveWatchedList();
      updateWatchedButtonUI();
      renderVideos();
      showToast("Treinamento concluído e marcado como assistido!");
    }
  });

  // Exportar JSON
  document.getElementById("btn-export-json").addEventListener("click", () => {
    const dataStr = JSON.stringify(videos, null, 2);
    const blob = new Blob([dataStr], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "catalogo-reforma-tributaria.json";
    a.click();
    URL.revokeObjectURL(url);
    showToast("Catálogo exportado!");
  });

  // Importar JSON
  document.getElementById("input-import-json").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(reader.result);
        if (!Array.isArray(imported)) throw new Error();
        videos = imported;
        saveVideosList();
        renderVideos();
        showToast("Catálogo importado com sucesso!");
      } catch {
        showToast("Arquivo JSON inválido.");
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  });
}

// ============================================================================
// INICIALIZAÇÃO
// ============================================================================
document.addEventListener("DOMContentLoaded", () => {
  loadInitialData();
  bindEvents();
  renderVideos();
});
