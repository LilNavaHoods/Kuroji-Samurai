'use client';

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type MouseEvent,
  type PointerEvent,
  type WheelEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  Camera,
  Check,
  Download,
  ExternalLink,
  FileJson,
  FileText,
  Folder,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { RenderMode } from '@/src/graphics/Renderer';
import type { GrainradSettings } from '@/src/graphics/grainradPresets';
import {
  clearAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from '@/lib/googleDriveAuth';
import {
  DriveApiError,
  createDriveFile,
  createKurojiPresetJson,
  deleteDriveFile,
  downloadDriveFileText,
  formatDriveFileSize,
  listDriveFiles,
  parseKurojiDrivePresetPayload,
  updateDriveFileContent,
  type DriveFileItem,
} from '@/lib/googleDriveClient';

export interface GoogleDriveDrawerProps {
  open: boolean;
  grainradSettings: GrainradSettings;
  renderMode: RenderMode;
  onApplyPreset: (settings: GrainradSettings, renderMode?: RenderMode) => void;
  onClose: () => void;
}

type PendingConfirmation =
  | {
      type: 'delete';
      file: DriveFileItem;
    }
  | {
      type: 'overwrite';
      file: DriveFileItem;
      presetJson: string;
    };

const stopMousePropagation = (event: MouseEvent<HTMLElement>): void => {
  event.stopPropagation();
};

const stopPointerPropagation = (event: PointerEvent<HTMLElement>): void => {
  event.stopPropagation();
};

const stopWheelPropagation = (event: WheelEvent<HTMLElement>): void => {
  event.stopPropagation();
};

function isJsonDriveFile(file: DriveFileItem): boolean {
  return (
    file.mimeType === 'application/json' ||
    file.name.toLowerCase().endsWith('.json')
  );
}

function formatModifiedDate(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function renderDriveFileIcon(file: DriveFileItem) {
  if (file.mimeType === 'application/vnd.google-apps.folder') {
    return <Folder className="w-3.5 h-3.5 text-[#e7e2d7]/70 shrink-0" />;
  }
  if (isJsonDriveFile(file)) {
    return <FileJson className="w-3.5 h-3.5 text-[#94ebb8] shrink-0" />;
  }
  if (file.mimeType.startsWith('image/')) {
    return <ImageIcon className="w-3.5 h-3.5 text-[#7dd3fc] shrink-0" />;
  }
  return <FileText className="w-3.5 h-3.5 text-[#e7e2d7]/60 shrink-0" />;
}

export default function GoogleDriveDrawer({
  open,
  grainradSettings,
  renderMode,
  onApplyPreset,
  onClose,
}: GoogleDriveDrawerProps) {
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [presetsOnly, setPresetsOnly] = useState(false);
  const [presetFileName, setPresetFileName] = useState('kuroji-dark-fantasy.json');

  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);

  useEffect(() => {
    if (!open || !pendingConfirm) return;
    const onEscape = (event: KeyboardEvent): void => {
      if (event.code !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setPendingConfirm(null);
    };
    window.addEventListener('keydown', onEscape, true);
    return () => {
      window.removeEventListener('keydown', onEscape, true);
    };
  }, [open, pendingConfirm]);

  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setToken(accessToken);
        setNeedsAuth(false);
        setIsCheckingAuth(false);
      },
      () => {
        setUser(null);
        setToken(null);
        setFiles([]);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return unsubscribe;
  }, []);

  const handleApiError = useCallback((err: unknown, fallbackMessage: string) => {
    if (err instanceof DriveApiError && err.status === 401) {
      clearAccessToken();
      setToken(null);
      setNeedsAuth(true);
      setAuthNotice(
        'Sua sessão do Google Drive expirou. Entre novamente com sua conta Google.'
      );
      return;
    }
    const message = err instanceof Error ? err.message : fallbackMessage;
    setDriveError(message);
  }, []);

  const fetchFiles = useCallback(
    async (accessToken: string, query: string, onlyPresets: boolean) => {
      setIsLoadingFiles(true);
      setDriveError(null);
      try {
        const items = await listDriveFiles(accessToken, {
          search: query,
          presetsOnly: onlyPresets,
          pageSize: 30,
        });
        setFiles(items);
      } catch (err) {
        handleApiError(err, 'Não foi possível listar os arquivos do Google Drive.');
      } finally {
        setIsLoadingFiles(false);
      }
    },
    [handleApiError]
  );

  useEffect(() => {
    if (!open || needsAuth || !token) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void fetchFiles(token, activeQuery, presetsOnly);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, needsAuth, token, activeQuery, presetsOnly, fetchFiles]);

  const handleLogin = async (): Promise<void> => {
    setIsLoggingIn(true);
    setAuthNotice(null);
    setDriveError(null);
    try {
      const result = await googleSignIn();
      if (result) {
        setToken(result.accessToken);
        setUser(result.user);
        setNeedsAuth(false);
        setStatusMessage('Conectado ao Google Drive.');
      }
    } catch {
      setAuthNotice(
        'O login foi cancelado ou bloqueado pelo navegador. Permita pop-ups e tente novamente.'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async (): Promise<void> => {
    await logout();
    setToken(null);
    setUser(null);
    setFiles([]);
    setNeedsAuth(true);
    setPendingConfirm(null);
    setStatusMessage(null);
    setDriveError(null);
  };

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setActiveQuery(searchInput.trim());
  };

  const handleSavePresetClick = async (): Promise<void> => {
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    const trimmed = presetFileName.trim();
    const safeName = trimmed
      ? trimmed.toLowerCase().endsWith('.json')
        ? trimmed
        : `${trimmed}.json`
      : `kuroji-${grainradSettings.presetId}.json`;

    const presetJson = createKurojiPresetJson(grainradSettings, renderMode);

    // Check if an existing Drive file matches this name; require explicit confirmation before overwriting
    const existing = files.find(
      (item) => item.name.toLowerCase() === safeName.toLowerCase()
    );
    if (existing) {
      setPendingConfirm({
        type: 'overwrite',
        file: existing,
        presetJson,
      });
      return;
    }

    setBusyActionId('save-preset');
    setDriveError(null);
    setStatusMessage(null);
    try {
      const created = await createDriveFile(token, {
        name: safeName,
        mimeType: 'application/json',
        content: presetJson,
      });
      setStatusMessage(`Preset "${created.name}" salvo no Google Drive.`);
      await fetchFiles(token, activeQuery, presetsOnly);
    } catch (err) {
      handleApiError(err, 'Falha ao salvar preset no Google Drive.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleCapturePngToDrive = async (): Promise<void> => {
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="ascii-webgl-canvas"]'
    );
    if (!canvas) {
      setDriveError('Canvas 3D indisponível para captura.');
      return;
    }

    setBusyActionId('capture-png');
    setDriveError(null);
    setStatusMessage(null);
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png')
      );
      if (!blob) {
        throw new Error('Não foi possível gerar a imagem PNG do viewport.');
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const created = await createDriveFile(token, {
        name: `kuroji-ascii-${stamp}.png`,
        mimeType: 'image/png',
        content: blob,
      });
      setStatusMessage(`Captura "${created.name}" enviada ao Google Drive.`);
      await fetchFiles(token, activeQuery, presetsOnly);
    } catch (err) {
      handleApiError(err, 'Falha ao enviar captura PNG para o Google Drive.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleLoadPresetFile = async (file: DriveFileItem): Promise<void> => {
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setBusyActionId(`load-${file.id}`);
    setDriveError(null);
    setStatusMessage(null);
    try {
      const rawText = await downloadDriveFileText(token, file.id);
      const parsed = parseKurojiDrivePresetPayload(rawText);
      if (!parsed) {
        setDriveError(
          `O arquivo "${file.name}" não contém um preset Grainrad válido.`
        );
        return;
      }
      onApplyPreset(parsed.settings, parsed.renderMode);
      setStatusMessage(`Preset "${file.name}" aplicado ao motor Grainrad.`);
    } catch (err) {
      handleApiError(err, `Falha ao carregar "${file.name}".`);
    } finally {
      setBusyActionId(null);
    }
  };

  const requestOverwriteExistingFile = (file: DriveFileItem): void => {
    const presetJson = createKurojiPresetJson(grainradSettings, renderMode);
    setPendingConfirm({
      type: 'overwrite',
      file,
      presetJson,
    });
  };

  const requestDeleteFile = (file: DriveFileItem): void => {
    setPendingConfirm({
      type: 'delete',
      file,
    });
  };

  const handleConfirmPendingAction = async (): Promise<void> => {
    if (!pendingConfirm || !token) return;
    const action = pendingConfirm;
    setPendingConfirm(null);
    setBusyActionId(`${action.type}-${action.file.id}`);
    setDriveError(null);
    setStatusMessage(null);

    try {
      if (action.type === 'delete') {
        await deleteDriveFile(token, action.file.id);
        setStatusMessage(`Arquivo "${action.file.name}" excluído do Google Drive.`);
      } else {
        const updated = await updateDriveFileContent(token, action.file.id, {
          name: action.file.name,
          mimeType: 'application/json',
          content: action.presetJson,
        });
        setStatusMessage(`Arquivo "${updated.name}" atualizado no Google Drive.`);
      }
      await fetchFiles(token, activeQuery, presetsOnly);
    } catch (err) {
      handleApiError(
        err,
        action.type === 'delete'
          ? `Falha ao excluir "${action.file.name}".`
          : `Falha ao atualizar "${action.file.name}".`
      );
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <motion.aside
          key="google-drive-drawer"
          initial={{ x: 380, opacity: 0.9 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 380, opacity: 0.9 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          data-studio-ui="true"
          data-testid="google-drive-drawer"
          aria-label="Google Drive"
          onMouseDown={stopMousePropagation}
          onPointerDown={stopPointerPropagation}
          onWheel={stopWheelPropagation}
          className="fixed top-0 right-0 bottom-0 z-50 w-[376px] max-w-[calc(100vw-12px)] bg-[#090b0e] border-l border-[#e7e2d7]/15 text-[#e7e2d7] shadow-[-12px_0_36px_rgba(0,0,0,0.68)] flex flex-col select-none"
        >
          {/* Header */}
          <header className="px-4 py-3 border-b border-[#e7e2d7]/15 flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <HardDrive className="w-3.5 h-3.5 text-[#7dd3fc] shrink-0" />
                <h2 className="text-[12px] font-semibold tracking-[0.14em] uppercase text-[#e7e2d7] truncate">
                  Google Drive
                </h2>
              </div>
              <p className="text-[10px] font-mono text-[#e7e2d7]/50 mt-0.5 truncate">
                {!needsAuth && user?.email
                  ? user.email
                  : 'Presets Grainrad & Capturas ASCII'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {!needsAuth && token ? (
                <>
                  <button
                    type="button"
                    onClick={() => void fetchFiles(token, activeQuery, presetsOnly)}
                    disabled={isLoadingFiles}
                    aria-label="Atualizar arquivos do Google Drive"
                    className="p-1.5 border border-[#e7e2d7]/15 bg-[#e7e2d7]/5 hover:bg-[#e7e2d7]/12 text-[#e7e2d7]/80 hover:text-[#e7e2d7] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isLoadingFiles ? 'animate-spin' : ''}`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    aria-label="Desconectar conta Google"
                    data-testid="google-drive-signout-btn"
                    className="p-1.5 border border-[#e7e2d7]/15 bg-[#e7e2d7]/5 hover:bg-[#f56b7a]/20 hover:border-[#f56b7a]/45 text-[#e7e2d7]/80 hover:text-[#f56b7a] transition-colors cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                  </button>
                </>
              ) : null}
              <button
                type="button"
                onClick={onClose}
                aria-label="Fechar painel Google Drive"
                data-testid="google-drive-close-btn"
                className="p-1.5 border border-[#e7e2d7]/15 bg-[#e7e2d7]/5 hover:bg-[#e7e2d7]/12 hover:border-[#e7e2d7]/35 text-[#e7e2d7]/80 hover:text-[#e7e2d7] transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </header>

          {/* Body */}
          <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-4 relative">
            {isCheckingAuth ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 py-12 text-[#e7e2d7]/65">
                <Loader2 className="w-5 h-5 animate-spin text-[#e7e2d7]/80" />
                <span className="text-[11px] font-mono tracking-wider">
                  Verificando sessão Google...
                </span>
              </div>
            ) : needsAuth ? (
              <div
                data-testid="google-drive-connect-screen"
                className="flex-1 flex flex-col justify-center gap-5 py-4"
              >
                <div className="space-y-2">
                  <span className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-[0.16em] text-[#7dd3fc]">
                    <HardDrive className="w-3 h-3" />
                    Integração Google Drive
                  </span>
                  <h3 className="text-[16px] font-semibold tracking-tight text-[#e7e2d7] leading-snug">
                    Conecte seu Google Drive ao Kuroji
                  </h3>
                  <p className="text-[12px] text-[#e7e2d7]/65 leading-relaxed">
                    Entre com sua conta Google para acessar seus arquivos reais do
                    Google Drive com segurança e sincronizar seu fluxo de criação 3D
                    ASCII.
                  </p>
                </div>

                <ul className="space-y-2 text-[11px] text-[#e7e2d7]/80 border border-[#e7e2d7]/12 bg-[#0d1116]/75 p-3">
                  <li className="flex items-start gap-2">
                    <Check className="w-3.5 h-3.5 text-[#94ebb8] shrink-0 mt-0.5" />
                    <span>
                      Navegue, pesquise e gerencie arquivos diretamente no Google Drive.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="w-3.5 h-3.5 text-[#94ebb8] shrink-0 mt-0.5" />
                    <span>
                      Salve e carregue presets JSON do Estúdio Grainrad em tempo real.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="w-3.5 h-3.5 text-[#94ebb8] shrink-0 mt-0.5" />
                    <span>
                      Envie capturas PNG do viewport 3D ASCII diretamente para a nuvem.
                    </span>
                  </li>
                </ul>

                {authNotice ? (
                  <div className="px-3 py-2 border border-[#fabd6b]/40 bg-[#fabd6b]/10 text-[11px] text-[#fabd6b] leading-snug">
                    {authNotice}
                  </div>
                ) : null}

                {/* Official-style Sign in with Google button */}
                <button
                  type="button"
                  disabled={isLoggingIn}
                  onClick={() => void handleLogin()}
                  data-testid="google-drive-signin-btn"
                  className="w-full h-10 px-4 bg-white hover:bg-[#f8f9fa] active:bg-[#eeeeee] text-[#1f1f1f] border border-[#747775] rounded-[4px] flex items-center justify-center gap-3 text-[13px] font-medium tracking-wide transition-colors cursor-pointer disabled:opacity-65 shadow-sm"
                >
                  {isLoggingIn ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#1f1f1f]" />
                  ) : (
                    <span className="w-[18px] h-[18px] shrink-0 block" aria-hidden="true">
                      <svg
                        version="1.1"
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 48 48"
                        className="w-full h-full block"
                      >
                        <path
                          fill="#EA4335"
                          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                        />
                        <path
                          fill="#4285F4"
                          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                        />
                        <path
                          fill="#34A853"
                          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                        />
                        <path fill="none" d="M0 0h48v48H0z" />
                      </svg>
                    </span>
                  )}
                  <span>
                    {isLoggingIn ? 'Conectando...' : 'Sign in with Google'}
                  </span>
                </button>

                <p className="text-[10px] text-[#e7e2d7]/45 text-center leading-relaxed">
                  O token de acesso é mantido apenas em memória durante a sessão atual
                  e limpo ao sair.
                </p>
              </div>
            ) : (
              <>
                {/* Quick Actions: Save Preset JSON + Capture PNG */}
                <section className="space-y-2.5 border border-[#e7e2d7]/12 bg-[#0d1116]/75 p-3">
                  <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#e7e2d7]/55">
                    Exportar do Kuroji para o Drive
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={presetFileName}
                      onChange={(event) => setPresetFileName(event.target.value)}
                      placeholder="nome-do-preset.json"
                      aria-label="Nome do arquivo de preset"
                      className="flex-1 min-w-0 px-2.5 py-1.5 text-[11px] bg-[#06080b] border border-[#e7e2d7]/18 text-[#e7e2d7] placeholder:text-[#e7e2d7]/35 focus:outline-none focus:border-[#e7e2d7]/50"
                    />
                    <button
                      type="button"
                      disabled={busyActionId !== null}
                      onClick={() => void handleSavePresetClick()}
                      className="px-2.5 py-1.5 border border-[#e7e2d7]/28 bg-[#e7e2d7]/10 hover:bg-[#e7e2d7]/18 text-[11px] text-[#e7e2d7] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {busyActionId === 'save-preset' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>Salvar Preset</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={busyActionId !== null}
                    onClick={() => void handleCapturePngToDrive()}
                    className="w-full px-2.5 py-1.5 border border-[#7dd3fc]/30 bg-[#7dd3fc]/10 hover:bg-[#7dd3fc]/18 text-[11px] text-[#e7e2d7] flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {busyActionId === 'capture-png' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Camera className="w-3.5 h-3.5 text-[#7dd3fc]" />
                    )}
                    <span>Enviar Captura PNG do Viewport</span>
                  </button>
                </section>

                {/* Status / Error banners */}
                {statusMessage ? (
                  <div className="px-3 py-2 border border-[#94ebb8]/35 bg-[#94ebb8]/10 text-[11px] text-[#94ebb8] leading-snug">
                    {statusMessage}
                  </div>
                ) : null}

                {driveError ? (
                  <div className="px-3 py-2 border border-[#f56b7a]/40 bg-[#f56b7a]/10 text-[11px] text-[#f56b7a] flex items-center justify-between gap-2">
                    <span className="leading-snug">{driveError}</span>
                    {token ? (
                      <button
                        type="button"
                        onClick={() => void fetchFiles(token, activeQuery, presetsOnly)}
                        className="px-2 py-1 border border-[#f56b7a]/45 text-[10px] hover:bg-[#f56b7a]/15 shrink-0 cursor-pointer"
                      >
                        Tentar
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {/* Search & Filter */}
                <section className="space-y-2">
                  <form onSubmit={handleSearchSubmit} className="flex items-center gap-1.5">
                    <div className="relative flex-1 min-w-0">
                      <Search className="w-3.5 h-3.5 text-[#e7e2d7]/40 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={searchInput}
                        onChange={(event) => setSearchInput(event.target.value)}
                        placeholder="Buscar no Google Drive..."
                        aria-label="Buscar arquivos no Google Drive"
                        className="w-full pl-8 pr-2.5 py-1.5 text-[11px] bg-[#06080b] border border-[#e7e2d7]/18 text-[#e7e2d7] placeholder:text-[#e7e2d7]/35 focus:outline-none focus:border-[#e7e2d7]/50"
                      />
                    </div>
                    <button
                      type="submit"
                      className="px-2.5 py-1.5 border border-[#e7e2d7]/20 bg-[#e7e2d7]/8 hover:bg-[#e7e2d7]/15 text-[11px] text-[#e7e2d7] cursor-pointer shrink-0"
                    >
                      Buscar
                    </button>
                  </form>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPresetsOnly(false)}
                      className={`py-1.5 text-[10.5px] border transition-colors cursor-pointer ${
                        !presetsOnly
                          ? 'border-[#e7e2d7]/65 bg-[#e7e2d7]/12 text-[#e7e2d7]'
                          : 'border-[#e7e2d7]/14 bg-[#0d1116]/70 text-[#e7e2d7]/60 hover:text-[#e7e2d7]'
                      }`}
                    >
                      Todos os arquivos
                    </button>
                    <button
                      type="button"
                      onClick={() => setPresetsOnly(true)}
                      className={`py-1.5 text-[10.5px] border transition-colors cursor-pointer ${
                        presetsOnly
                          ? 'border-[#e7e2d7]/65 bg-[#e7e2d7]/12 text-[#e7e2d7]'
                          : 'border-[#e7e2d7]/14 bg-[#0d1116]/70 text-[#e7e2d7]/60 hover:text-[#e7e2d7]'
                      }`}
                    >
                      Presets JSON
                    </button>
                  </div>
                </section>

                {/* Live Drive Files List */}
                <section className="space-y-1.5 flex-1">
                  <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-[0.14em] text-[#e7e2d7]/45">
                    <span>Arquivos no Drive</span>
                    <span>{isLoadingFiles ? '...' : `${files.length} itens`}</span>
                  </div>

                  {isLoadingFiles ? (
                    <div className="space-y-2 py-1">
                      {[0, 1, 2, 3].map((idx) => (
                        <div
                          key={idx}
                          className="h-14 border border-[#e7e2d7]/10 bg-[#e7e2d7]/5 animate-pulse"
                        />
                      ))}
                    </div>
                  ) : files.length === 0 ? (
                    <div className="border border-[#e7e2d7]/12 bg-[#0d1116]/60 px-3 py-6 text-center space-y-1">
                      <p className="text-[11px] text-[#e7e2d7]/70">
                        Nenhum arquivo encontrado no Google Drive.
                      </p>
                      <p className="text-[10px] text-[#e7e2d7]/45">
                        Ajuste sua busca ou salve um preset Grainrad acima.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {files.map((file) => {
                        const isJson = isJsonDriveFile(file);
                        const isRowBusy =
                          busyActionId === `load-${file.id}` ||
                          busyActionId === `delete-${file.id}` ||
                          busyActionId === `overwrite-${file.id}`;
                        return (
                          <div
                            key={file.id}
                            className="border border-[#e7e2d7]/12 bg-[#0d1116]/75 hover:border-[#e7e2d7]/28 p-2.5 space-y-2 transition-colors"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-start gap-2 min-w-0">
                                <div className="mt-0.5">{renderDriveFileIcon(file)}</div>
                                <div className="min-w-0">
                                  <div className="text-[11px] font-medium text-[#e7e2d7] truncate">
                                    {file.name}
                                  </div>
                                  <div className="text-[9.5px] font-mono text-[#e7e2d7]/45 flex items-center gap-2 mt-0.5">
                                    <span>{formatDriveFileSize(file.size)}</span>
                                    {file.modifiedTime ? (
                                      <span>· {formatModifiedDate(file.modifiedTime)}</span>
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                              {file.webViewLink ? (
                                <a
                                  href={file.webViewLink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={`Abrir ${file.name} no Google Drive`}
                                  className="p-1 text-[#e7e2d7]/45 hover:text-[#e7e2d7] transition-colors shrink-0"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              ) : null}
                            </div>

                            <div className="flex items-center justify-end gap-1.5">
                              {isJson ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={isRowBusy || busyActionId !== null}
                                    onClick={() => void handleLoadPresetFile(file)}
                                    className="px-2 py-1 border border-[#94ebb8]/35 bg-[#94ebb8]/10 hover:bg-[#94ebb8]/20 text-[10px] text-[#94ebb8] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  >
                                    <Download className="w-3 h-3" />
                                    <span>Carregar</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isRowBusy || busyActionId !== null}
                                    onClick={() => requestOverwriteExistingFile(file)}
                                    className="px-2 py-1 border border-[#e7e2d7]/20 bg-[#e7e2d7]/6 hover:bg-[#e7e2d7]/14 text-[10px] text-[#e7e2d7]/80 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  >
                                    <Upload className="w-3 h-3" />
                                    <span>Sobrescrever</span>
                                  </button>
                                </>
                              ) : null}
                              <button
                                type="button"
                                disabled={isRowBusy || busyActionId !== null}
                                onClick={() => requestDeleteFile(file)}
                                className="px-2 py-1 border border-[#f56b7a]/30 bg-[#f56b7a]/8 hover:bg-[#f56b7a]/20 text-[10px] text-[#f56b7a] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Excluir</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            )}

            {/* Explicit Confirmation Modal for Destructive / Mutating Drive Actions */}
            {pendingConfirm ? (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="drive-confirm-title"
                className="fixed inset-0 z-60 bg-black/80 flex items-center justify-center p-4"
                onMouseDown={stopMousePropagation}
                onPointerDown={stopPointerPropagation}
                onWheel={stopWheelPropagation}
              >
                <div className="w-full max-w-[330px] bg-[#0b0e13] border border-[#e7e2d7]/25 p-4 space-y-3 shadow-2xl">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-[#fabd6b] shrink-0 mt-0.5" />
                    <div className="space-y-1 min-w-0">
                      <h3
                        id="drive-confirm-title"
                        className="text-[12px] font-semibold text-[#e7e2d7]"
                      >
                        {pendingConfirm.type === 'delete'
                          ? 'Excluir arquivo do Google Drive?'
                          : 'Sobrescrever arquivo existente?'}
                      </h3>
                      <p className="text-[11px] text-[#e7e2d7]/70 leading-relaxed break-words">
                        {pendingConfirm.type === 'delete'
                          ? `Tem certeza que deseja excluir permanentemente "${pendingConfirm.file.name}" do seu Google Drive? Esta ação não pode ser desfeita.`
                          : `Deseja substituir o conteúdo de "${pendingConfirm.file.name}" no Google Drive pelas configurações atuais do Estúdio Grainrad?`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setPendingConfirm(null)}
                      className="px-3 py-1.5 border border-[#e7e2d7]/20 text-[11px] text-[#e7e2d7]/80 hover:bg-[#e7e2d7]/10 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleConfirmPendingAction()}
                      className={`px-3 py-1.5 border text-[11px] font-medium cursor-pointer ${
                        pendingConfirm.type === 'delete'
                          ? 'border-[#f56b7a]/60 bg-[#f56b7a]/20 hover:bg-[#f56b7a]/30 text-[#f56b7a]'
                          : 'border-[#fabd6b]/60 bg-[#fabd6b]/20 hover:bg-[#fabd6b]/30 text-[#fabd6b]'
                      }`}
                    >
                      {pendingConfirm.type === 'delete'
                        ? 'Confirmar exclusão'
                        : 'Confirmar atualização'}
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
